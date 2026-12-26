import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  defineWebMcpTool,
  getModelContext,
  isWebMcpSupported,
  registerWebMcpTool,
  registerWebMcpTools,
  type WebMcpDocumentTarget,
  type WebMcpModelContext,
  type WebMcpNativeRegisterToolOptions,
  type WebMcpNativeTool,
} from "./webmcp.js";

function createFakeModelContext(overrides?: Partial<WebMcpModelContext>) {
  const registered = new Map<string, WebMcpNativeTool>();
  const registerCalls: Array<{
    tool: WebMcpNativeTool;
    options?: WebMcpNativeRegisterToolOptions;
  }> = [];
  const waited: Promise<unknown>[] = [];

  const modelContext: WebMcpModelContext = {
    registerTool(
      tool: WebMcpNativeTool,
      options?: WebMcpNativeRegisterToolOptions,
    ) {
      registerCalls.push({ tool, options });
      if (registered.has(tool.name)) {
        return Promise.reject(
          new DOMException("Duplicate tool", "InvalidStateError"),
        );
      }
      if (options?.signal?.aborted) {
        return Promise.reject(options.signal.reason);
      }
      registered.set(tool.name, tool);
      return new Promise<undefined>((resolve, reject) => {
        const onAbort = () => {
          registered.delete(tool.name);
          reject(options?.signal?.reason);
        };
        options?.signal?.addEventListener("abort", onAbort, { once: true });
        queueMicrotask(() => {
          if (!options?.signal?.aborted) {
            resolve(undefined);
          }
        });
      });
    },
    waitForToolsUntil(promise: Promise<unknown>) {
      waited.push(promise);
    },
    ...overrides,
  };

  const doc: WebMcpDocumentTarget = { modelContext };
  return { doc, modelContext, registered, registerCalls, waited };
}

describe("@json-render/mcp/webmcp", () => {
  it("reports unsupported cleanly when document.modelContext is absent", async () => {
    const emptyDoc: WebMcpDocumentTarget = {};
    expect(isWebMcpSupported(emptyDoc)).toBe(false);
    expect(getModelContext(emptyDoc)).toBeNull();

    const handle = registerWebMcpTool(
      {
        name: "read_state",
        description: "Read current app state",
        execute: () => ({ ok: true }),
      },
      { document: emptyDoc },
    );

    expect(handle.state).toBe("unsupported");
    await expect(handle.ready).resolves.toBeUndefined();
    handle.unregister();
    expect(handle.state).toBe("unsupported");
  });

  it("registers Zod-typed tools, supports async refinements, rejects arrays, and unregisters via AbortSignal", async () => {
    const { doc, registered } = createFakeModelContext();
    expect(isWebMcpSupported(doc)).toBe(true);

    const handle = registerWebMcpTool(
      {
        name: "add_todo",
        title: "Add Todo",
        description: "Append a todo item to the rendered list",
        inputSchema: z
          .object({
            title: z.string().min(1),
            priority: z.enum(["low", "high"]).default("low"),
          })
          .refine(async (val) => val.title !== "blocked", {
            message: "title is blocked",
          }),
        annotations: { consequentialHint: false },
        execute: ({ title, priority }) => ({
          added: true,
          title,
          priority,
        }),
      },
      { document: doc },
    );

    expect(handle.state).toBe("registering");
    await handle.ready;
    expect(handle.state).toBe("registered");

    const native = registered.get("add_todo");
    expect(native).toBeDefined();
    expect(native?.inputSchema).toMatchObject({
      type: "object",
      required: ["title"],
    });
    expect(native?.inputSchema?.$schema).toBeUndefined();

    const execController = new AbortController();
    const ok = await native!.execute(
      { title: "Ship WebMCP" },
      { signal: execController.signal },
    );
    expect(ok).toEqual({
      added: true,
      title: "Ship WebMCP",
      priority: "low",
    });

    await expect(
      native!.execute({ title: "blocked" }, { signal: execController.signal }),
    ).rejects.toThrow(/title is blocked/);

    await expect(
      native!.execute(["not", "an", "object"], {
        signal: execController.signal,
      }),
    ).rejects.toThrow(/Invalid input for tool "add_todo"/);

    handle.unregister();
    expect(handle.state).toBe("unregistered");
    expect(registered.has("add_todo")).toBe(false);
  });

  it("skips queued native registration when unregistered synchronously", async () => {
    const { doc, registered, registerCalls } = createFakeModelContext();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      const handle = registerWebMcpTool(
        {
          name: "strict_mode_tool",
          description: "Unregistered before ready settles",
          execute: () => ({ ok: true }),
        },
        { document: doc },
      );

      handle.unregister();
      await expect(handle.ready).resolves.toBeUndefined();
      await new Promise((r) => setTimeout(r, 10));
      expect(handle.state).toBe("unregistered");
      expect(registered.has("strict_mode_tool")).toBe(false);
      expect(registerCalls).toHaveLength(0);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("defensively snapshots exposedTo origins and validates trustworthy origins", async () => {
    const { doc, registerCalls } = createFakeModelContext();
    const exposedTo = [
      "https://trusted.example.com/path?x=1",
      "http://127.0.0.2:3000",
    ];
    const handle = registerWebMcpTool(
      {
        name: "scoped_tool",
        description: "Exposed to trusted origins",
        exposedTo,
        execute: () => ({ ok: true }),
      },
      { document: doc },
    );

    exposedTo.push("http://evil.example.com");
    await handle.ready;
    expect(registerCalls[0]?.options?.exposedTo).toEqual([
      "https://trusted.example.com",
      "http://127.0.0.2:3000",
    ]);

    expect(() =>
      registerWebMcpTool(
        {
          name: "bad_origin",
          description: "Insecure origin rejected",
          exposedTo: ["http://untrusted.example.com"],
          execute: () => null,
        },
        { document: doc },
      ),
    ).toThrow(/potentially trustworthy origin/);
  });

  it("validates batches atomically and rolls back siblings on failure or waitForToolsUntil throw", async () => {
    const { doc, registered, registerCalls } = createFakeModelContext();

    expect(() =>
      registerWebMcpTools(
        [
          defineWebMcpTool({
            name: "good_first",
            description: "Valid tool",
            execute: () => null,
          }),
          defineWebMcpTool({
            name: "bad_second",
            description: "Invalid schema",
            inputSchema: "not-an-object" as unknown as Record<string, unknown>,
            execute: () => null,
          }),
        ],
        { document: doc },
      ),
    ).toThrow(/must be a Zod schema or object/);
    await new Promise((r) => setTimeout(r, 10));
    expect(registerCalls).toHaveLength(0);
    expect(registered.size).toBe(0);

    const failingCtx = createFakeModelContext({
      registerTool(tool, options) {
        if (tool.name === "second_fails") {
          return Promise.reject(new DOMException("Boom", "InvalidStateError"));
        }
        return doc.modelContext!.registerTool(tool, options);
      },
    });
    const batch = registerWebMcpTools(
      [
        defineWebMcpTool({
          name: "first_ok",
          description: "Registers first",
          execute: () => null,
        }),
        defineWebMcpTool({
          name: "second_fails",
          description: "Rejects during registerTool",
          execute: () => null,
        }),
      ],
      { document: failingCtx.doc },
    );
    await expect(batch.ready).rejects.toThrow(/Boom/);
    expect(batch.state).toBe("error");
    expect(registered.has("first_ok")).toBe(false);

    const throwingWait = createFakeModelContext({
      waitForToolsUntil() {
        throw new DOMException("Inactive document", "InvalidStateError");
      },
    });
    const waitBatch = registerWebMcpTools(
      [
        defineWebMcpTool({
          name: "rolled_back",
          description: "Rolled back when waitForToolsUntil throws",
          execute: () => null,
        }),
      ],
      { document: throwingWait.doc },
    );
    await expect(waitBatch.ready).rejects.toThrow(/Inactive document/);
    expect(waitBatch.state).toBe("error");
    expect(throwingWait.registered.size).toBe(0);
  });

  it("batches registration cleanly with waitForToolsUntil and external AbortSignal", async () => {
    const { doc, registered, waited } = createFakeModelContext();

    const external = new AbortController();
    const spy = vi.fn(() => ({ count: 2 }));
    const toolset = registerWebMcpTools(
      [
        defineWebMcpTool({
          name: "get_state",
          description: "Inspect state",
          annotations: { readOnlyHint: true },
          execute: spy,
        }),
        defineWebMcpTool({
          name: "build_ui",
          description: "Render a json-render UI spec",
          inputSchema: z.object({ root: z.string() }),
          execute: (input) => ({ rendered: input.root }),
        }),
      ],
      {
        document: doc,
        signal: external.signal,
        exposedTo: ["https://trusted.example.com", "http://localhost:3000"],
      },
    );

    expect(waited).toHaveLength(1);
    await toolset.ready;
    expect(toolset.state).toBe("registered");
    expect(toolset.names).toEqual(["get_state", "build_ui"]);
    expect(registered.size).toBe(2);

    external.abort();
    expect(toolset.state).toBe("unregistered");
    expect(registered.size).toBe(0);
  });
});
