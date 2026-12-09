import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  Client,
  InMemoryTransport,
  ProtocolError,
  ProtocolErrorCode,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
  McpServer,
  createMcpHandler,
  type McpHttpHandler,
} from "@modelcontextprotocol/server";
import {
  serveStdio,
  type StdioServerHandle,
} from "@modelcontextprotocol/server/stdio";
import {
  TASK_TRANSITIONS,
  TASKS_EXTENSION_ID,
  createTaskStore,
  isTerminalTaskStatus,
  registerTaskTool,
  registerTasksExtension,
  type ManagedTaskStore,
} from "./tasks";

const TASK_STATUS = z.enum([
  "working",
  "input_required",
  "completed",
  "failed",
  "cancelled",
]);

const DetailedTaskSchema = z.object({
  taskId: z.string(),
  status: TASK_STATUS,
  statusMessage: z.string().optional(),
  createdAt: z.string(),
  lastUpdatedAt: z.string(),
  ttlMs: z.number().nullable(),
  pollIntervalMs: z.number().optional(),
  inputRequests: z.record(z.string(), z.unknown()).optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

const CreatedTaskSchema = z.object({
  resultType: z.literal("task"),
  taskId: z.string(),
  status: TASK_STATUS,
  statusMessage: z.string().optional(),
  createdAt: z.string(),
  lastUpdatedAt: z.string(),
  ttlMs: z.number().nullable(),
  pollIntervalMs: z.number().optional(),
});

const EmptyResultSchema = z.object({});

const JsonRpcResultSchema = z.object({
  result: z.record(z.string(), z.unknown()),
});

const JsonRpcErrorSchema = z.object({
  error: z.object({
    code: z.number(),
    message: z.string(),
    data: z.unknown().optional(),
  }),
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resultOf(message: unknown): Record<string, unknown> {
  const parsed = JsonRpcResultSchema.safeParse(message);
  if (!parsed.success) {
    throw new Error(
      `expected a JSON-RPC result, received ${JSON.stringify(message)}`,
    );
  }
  return parsed.data.result;
}

function errorOf(message: unknown): { code: number; message: string } {
  return JsonRpcErrorSchema.parse(message).error;
}

function createSdkClient(withTasks: boolean): Client {
  return new Client(
    { name: "tasks-client", version: "1.0.0" },
    {
      ...(withTasks
        ? { capabilities: { extensions: { [TASKS_EXTENSION_ID]: {} } } }
        : {}),
      versionNegotiation: { mode: { pin: "2026-07-28" } },
    },
  );
}

interface ComputeOptions {
  preRegisterExtension?: boolean;
  aborted?: Set<string>;
}

function createComputeServer(
  store: ManagedTaskStore,
  options: ComputeOptions = {},
): McpServer {
  const aborted = options.aborted ?? new Set<string>();
  const server = new McpServer({ name: "tasks-server", version: "1.0.0" });
  if (options.preRegisterExtension) {
    registerTasksExtension(server, store);
  }
  const storeOptions = options.preRegisterExtension ? {} : { taskStore: store };

  registerTaskTool(
    server,
    "compute",
    {
      description: "Compute asynchronously",
      inputSchema: z.object({ value: z.number(), mode: z.string().optional() }),
      taskSupport: "required",
      ttlMs: 120_000,
      pollIntervalMs: 5,
      ...storeOptions,
    },
    async ({ value, mode }, context) => {
      switch (mode) {
        case "throw":
          throw new Error("boom");
        case "protocol":
          throw new ProtocolError(ProtocolErrorCode.InvalidParams, "bad mode");
        case "tool-error":
          return {
            isError: true,
            content: [{ type: "text", text: "bad input" }],
          };
        case "wait":
          await new Promise<void>((resolve) => {
            if (context.signal.aborted) {
              aborted.add(context.taskId);
              resolve();
              return;
            }
            context.signal.addEventListener(
              "abort",
              () => {
                aborted.add(context.taskId);
                resolve();
              },
              { once: true },
            );
          });
          return { content: [{ type: "text", text: "aborted" }] };
        case "input": {
          const responses = await context.requestInput({
            first: { purpose: "first" },
            second: { purpose: "second" },
          });
          return {
            content: [{ type: "text", text: JSON.stringify(responses) }],
          };
        }
        default:
          return {
            content: [{ type: "text", text: String(value * 2) }],
          };
      }
    },
  );

  registerTaskTool(
    server,
    "echo",
    {
      description: "Echo text",
      inputSchema: z.object({ text: z.string() }),
      ...storeOptions,
    },
    async ({ text }) => ({ content: [{ type: "text", text }] }),
  );

  return server;
}

async function readJsonRpcBody(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  const text = await response.text();
  if (contentType.includes("text/event-stream")) {
    const frames = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter((line) => line.length > 0);
    const last = frames[frames.length - 1];
    return last === undefined ? undefined : JSON.parse(last);
  }
  return JSON.parse(text);
}

async function rawCall(
  handler: McpHttpHandler,
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  const name = params.taskId ?? params.name ?? params.uri;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
  };
  if (typeof name === "string") headers["mcp-name"] = name;
  const response = await handler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": {
              name: "raw-client",
              version: "1.0.0",
            },
            "io.modelcontextprotocol/clientCapabilities": {
              extensions: { [TASKS_EXTENSION_ID]: {} },
            },
          },
        },
      }),
    }),
  );
  return readJsonRpcBody(response);
}

function isTerminalStatus(status: unknown): boolean {
  return (
    status === "completed" || status === "failed" || status === "cancelled"
  );
}

async function pollRawTask(
  handler: McpHttpHandler,
  taskId: string,
): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const task = resultOf(await rawCall(handler, "tasks/get", { taskId }));
    if (isTerminalStatus(task.status)) return task;
    await sleep(5);
  }
  throw new Error("task did not settle");
}

describe("@json-render/mcp/tasks", () => {
  const cleanup: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    for (const dispose of cleanup.splice(0).reverse()) {
      await dispose();
    }
  });

  it("defines the SEP-2663 task state machine", () => {
    expect(TASK_TRANSITIONS).toEqual({
      working: [
        "working",
        "input_required",
        "completed",
        "failed",
        "cancelled",
      ],
      input_required: [
        "working",
        "input_required",
        "completed",
        "failed",
        "cancelled",
      ],
      completed: [],
      failed: [],
      cancelled: [],
    });
    expect(isTerminalTaskStatus("working")).toBe(false);
    expect(isTerminalTaskStatus("input_required")).toBe(false);
    expect(isTerminalTaskStatus("completed")).toBe(true);
    expect(isTerminalTaskStatus("failed")).toBe(true);
    expect(isTerminalTaskStatus("cancelled")).toBe(true);
  });

  it("enforces terminal immutability and the active task limit", async () => {
    const store = createTaskStore({ maxActiveTasks: 1, minTtlMs: 25 });
    cleanup.push(() => store.cleanup());

    const task = await store.createTask({ ttlMs: 1_000 });
    expect(task.status).toBe("working");
    expect(task.ttlMs).toBe(1_000);
    await expect(store.createTask({})).rejects.toThrow(/limit/);

    await store.completeTask(
      task.taskId,
      {
        content: [{ type: "text", text: "done" }],
      },
      "finished cleanly",
    );
    const completed = await store.getTask(task.taskId);
    expect(completed?.status).toBe("completed");

    await expect(
      store.updateTaskStatus(task.taskId, "working", "overwritten"),
    ).rejects.toThrow(/Invalid task status transition/);
    await expect(
      store.completeTask(task.taskId, { content: [] }, "overwritten"),
    ).rejects.toThrow(/Invalid task status transition/);
    await expect(
      store.failTask(
        task.taskId,
        { code: -32603, message: "late" },
        "overwritten",
      ),
    ).rejects.toThrow(/Invalid task status transition/);
    await expect(store.cancelTask(task.taskId, "overwritten")).rejects.toThrow(
      /Invalid task status transition/,
    );
    await expect(store.requestInput(task.taskId, { next: {} })).rejects.toThrow(
      /Invalid task status transition/,
    );
    expect((await store.getTask(task.taskId))?.statusMessage).toBe(
      "finished cleanly",
    );
  });

  it("supports partial and repeated input updates through the state machine", async () => {
    const store = createTaskStore();
    cleanup.push(() => store.cleanup());

    const task = await store.createTask({ ttlMs: null });
    const waiting = store.requestInput(task.taskId, {
      first: { prompt: "one" },
      second: { prompt: "two" },
    });
    expect((await store.getTask(task.taskId))?.status).toBe("input_required");
    await expect(
      store.updateTaskStatus(task.taskId, "working"),
    ).rejects.toThrow(/submitInput/);
    expect(store.getInputRequests(task.taskId)).toEqual({
      first: { prompt: "one" },
      second: { prompt: "two" },
    });

    store.submitInput(task.taskId, {
      first: { answer: "1" },
      unknown: { answer: "?" },
    });
    expect((await store.getTask(task.taskId))?.status).toBe("input_required");
    expect(store.getInputRequests(task.taskId)).toEqual({
      second: { prompt: "two" },
    });

    store.submitInput(task.taskId, {
      second: { answer: "2" },
      first: { answer: "ignored" },
    });
    expect(await waiting).toEqual({
      first: { answer: "1" },
      second: { answer: "2" },
    });
    expect((await store.getTask(task.taskId))?.status).toBe("working");

    await store.completeTask(task.taskId, { content: [] });
    expect(() => store.submitInput(task.taskId, { first: {} })).not.toThrow();
    expect((await store.getTask(task.taskId))?.status).toBe("completed");
  });

  it("expires tasks without unhandled rejections", async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", onRejection);
    const store = createTaskStore({ minTtlMs: 20 });
    try {
      const task = await store.createTask({ ttlMs: 20 });
      void store.requestInput(task.taskId, { confirm: {} });
      await sleep(80);
      expect(await store.getTask(task.taskId)).toBeNull();
      await sleep(20);
      expect(rejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onRejection);
      store.cleanup();
    }
  });

  it("isolates tasks by session", async () => {
    const store = createTaskStore();
    cleanup.push(() => store.cleanup());

    const a = await store.createTask({}, "session-a");
    const b = await store.createTask({}, "session-b");
    expect(await store.getTask(a.taskId, "session-a")).not.toBeNull();
    expect(await store.getTask(a.taskId, "session-b")).toBeNull();
    expect(await store.getTask(a.taskId)).toBeNull();
    expect((await store.listTasks(undefined, "session-b")).tasks).toHaveLength(
      1,
    );
    expect(
      (await store.listTasks(undefined, "session-a")).tasks[0]?.taskId,
    ).toBe(a.taskId);
    expect(b.status).toBe("working");
    await expect(
      store.cancelTask(a.taskId, undefined, "session-b"),
    ).rejects.toThrow(/not found/);
  });

  it("serves SEP-2663 task flows over stateless HTTP with a shared store", async () => {
    const store = createTaskStore();
    const aborted = new Set<string>();
    const handler = createMcpHandler(() =>
      createComputeServer(store, { aborted }),
    );
    cleanup.push(() => store.cleanup());

    const discover = resultOf(await rawCall(handler, "server/discover", {}));
    expect(discover.capabilities).toMatchObject({
      extensions: { [TASKS_EXTENSION_ID]: {} },
    });

    const created = resultOf(
      await rawCall(handler, "tools/call", {
        name: "compute",
        arguments: { value: 21 },
      }),
    );
    expect(created.resultType).toBe("task");
    expect(created.status).toBe("working");
    expect(typeof created.taskId).toBe("string");
    expect(created.ttlMs).toBe(120_000);
    expect(created.pollIntervalMs).toBe(5);

    const completed = await pollRawTask(handler, String(created.taskId));
    expect(completed.resultType).toBe("complete");
    expect(completed.status).toBe("completed");
    expect(completed.result).toMatchObject({
      content: [{ type: "text", text: "42" }],
    });

    const invalid = resultOf(
      await rawCall(handler, "tools/call", {
        name: "compute",
        arguments: { value: "not-a-number" },
      }),
    );
    expect(invalid.resultType).toBe("complete");
    expect(invalid.isError).toBe(true);

    const toolErrorTask = resultOf(
      await rawCall(handler, "tools/call", {
        name: "compute",
        arguments: { value: 1, mode: "tool-error" },
      }),
    );
    const toolError = await pollRawTask(handler, String(toolErrorTask.taskId));
    expect(toolError.status).toBe("completed");
    expect(toolError.result).toMatchObject({ isError: true });

    const thrownTask = resultOf(
      await rawCall(handler, "tools/call", {
        name: "compute",
        arguments: { value: 1, mode: "throw" },
      }),
    );
    const thrown = await pollRawTask(handler, String(thrownTask.taskId));
    expect(thrown.status).toBe("failed");
    expect(thrown.error).toMatchObject({ code: -32603, message: "boom" });

    const protocolTask = resultOf(
      await rawCall(handler, "tools/call", {
        name: "compute",
        arguments: { value: 1, mode: "protocol" },
      }),
    );
    const protocol = await pollRawTask(handler, String(protocolTask.taskId));
    expect(protocol.status).toBe("failed");
    expect(protocol.error).toMatchObject({ code: -32602, message: "bad mode" });

    const inputTask = resultOf(
      await rawCall(handler, "tools/call", {
        name: "compute",
        arguments: { value: 1, mode: "input" },
      }),
    );
    const inputTaskId = String(inputTask.taskId);
    const waiting = resultOf(
      await rawCall(handler, "tasks/get", { taskId: inputTaskId }),
    );
    expect(waiting.status).toBe("input_required");
    expect(waiting.inputRequests).toMatchObject({
      first: { purpose: "first" },
      second: { purpose: "second" },
    });

    const partial = resultOf(
      await rawCall(handler, "tasks/update", {
        taskId: inputTaskId,
        inputResponses: { first: { answer: "a" }, unknown: { answer: "x" } },
      }),
    );
    expect(partial.resultType).toBe("complete");
    const afterPartial = resultOf(
      await rawCall(handler, "tasks/get", { taskId: inputTaskId }),
    );
    expect(afterPartial.status).toBe("input_required");
    expect(afterPartial.inputRequests).toEqual({
      second: { purpose: "second" },
    });

    const finalAck = resultOf(
      await rawCall(handler, "tasks/update", {
        taskId: inputTaskId,
        inputResponses: { second: { answer: "b" } },
      }),
    );
    expect(finalAck.resultType).toBe("complete");
    const inputCompleted = await pollRawTask(handler, inputTaskId);
    expect(inputCompleted.status).toBe("completed");
    expect(inputCompleted.result).toMatchObject({
      content: [
        {
          type: "text",
          text: '{"first":{"answer":"a"},"second":{"answer":"b"}}',
        },
      ],
    });

    const cancelTask = resultOf(
      await rawCall(handler, "tools/call", {
        name: "compute",
        arguments: { value: 1, mode: "wait" },
      }),
    );
    const cancelTaskId = String(cancelTask.taskId);
    const cancelAck = resultOf(
      await rawCall(handler, "tasks/cancel", { taskId: cancelTaskId }),
    );
    expect(cancelAck.resultType).toBe("complete");
    const cancelled = await pollRawTask(handler, cancelTaskId);
    expect(cancelled.status).toBe("cancelled");
    expect(aborted.has(cancelTaskId)).toBe(true);

    const missing = await rawCall(handler, "tasks/get", { taskId: "missing" });
    expect(errorOf(missing).code).toBe(-32602);
  });

  it("serves tasks through serveStdio with a custom in-memory transport", async () => {
    const store = createTaskStore();
    const aborted = new Set<string>();
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const handle: StdioServerHandle = serveStdio(
      () => createComputeServer(store, { preRegisterExtension: true, aborted }),
      { transport: serverTransport },
    );
    const pending = new Map<number, (message: unknown) => void>();
    let nextId = 1;
    clientTransport.onmessage = (message) => {
      if ("id" in message && typeof message.id === "number") {
        const resolve = pending.get(message.id);
        if (resolve) {
          pending.delete(message.id);
          resolve(message);
        }
      }
    };
    await clientTransport.start();
    cleanup.push(async () => {
      await clientTransport.close().catch(() => {});
      await handle.close();
      store.cleanup();
    });

    const sendStdio = (
      method: string,
      params: Record<string, unknown> = {},
    ): Promise<unknown> => {
      const id = nextId++;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        void clientTransport.send({
          jsonrpc: "2.0",
          id,
          method,
          params: {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientInfo": {
                name: "stdio-raw-client",
                version: "1.0.0",
              },
              "io.modelcontextprotocol/clientCapabilities": {
                extensions: { [TASKS_EXTENSION_ID]: {} },
              },
            },
          },
        });
      });
    };

    const pollStdioTask = async (
      taskId: string,
    ): Promise<z.output<typeof DetailedTaskSchema>> => {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const task = DetailedTaskSchema.parse(
          resultOf(await sendStdio("tasks/get", { taskId })),
        );
        if (isTerminalStatus(task.status)) return task;
        await sleep(5);
      }
      throw new Error("task did not settle");
    };

    const discover = resultOf(await sendStdio("server/discover"));
    expect(
      (
        discover.capabilities as {
          extensions?: Record<string, unknown>;
        }
      ).extensions?.[TASKS_EXTENSION_ID],
    ).toEqual({});

    const createdRaw = resultOf(
      await sendStdio("tools/call", {
        name: "echo",
        arguments: { text: "hi" },
      }),
    );
    expect("content" in createdRaw).toBe(false);
    const created = CreatedTaskSchema.parse(createdRaw);
    expect(created.resultType).toBe("task");
    expect(created.status).toBe("working");

    const completed = await pollStdioTask(created.taskId);
    expect(completed.status).toBe("completed");
    expect(completed.result).toMatchObject({
      content: [{ type: "text", text: "hi" }],
    });

    const inputTask = CreatedTaskSchema.parse(
      resultOf(
        await sendStdio("tools/call", {
          name: "compute",
          arguments: { value: 1, mode: "input" },
        }),
      ),
    );
    const waiting = DetailedTaskSchema.parse(
      resultOf(await sendStdio("tasks/get", { taskId: inputTask.taskId })),
    );
    expect(waiting.status).toBe("input_required");
    await sendStdio("tasks/update", {
      taskId: inputTask.taskId,
      inputResponses: {
        first: { answer: "a" },
        second: { answer: "b" },
      },
    });
    const resumed = await pollStdioTask(inputTask.taskId);
    expect(resumed.status).toBe("completed");
    expect(resumed.result).toMatchObject({
      content: [
        {
          type: "text",
          text: '{"first":{"answer":"a"},"second":{"answer":"b"}}',
        },
      ],
    });

    const cancelTask = CreatedTaskSchema.parse(
      resultOf(
        await sendStdio("tools/call", {
          name: "compute",
          arguments: { value: 1, mode: "wait" },
        }),
      ),
    );
    await sendStdio("tasks/cancel", { taskId: cancelTask.taskId });
    const cancelled = await pollStdioTask(cancelTask.taskId);
    expect(cancelled.status).toBe("cancelled");
    expect(aborted.has(cancelTask.taskId)).toBe(true);
  });

  it("rejects non-declaring clients and falls back to synchronous calls", async () => {
    const store = createTaskStore();
    const handler = createMcpHandler(() => createComputeServer(store));
    const client = createSdkClient(false);
    const transport = new StreamableHTTPClientTransport(
      new URL("http://localhost/mcp"),
      {
        fetch: (input, init) => handler.fetch(new Request(input, init)),
      },
    );
    cleanup.push(async () => {
      await client.close().catch(() => {});
      store.cleanup();
    });

    await client.connect(transport);

    await expect(
      client.callTool({ name: "compute", arguments: { value: 1 } }),
    ).rejects.toMatchObject({ code: -32021 });
    await expect(
      client.request(
        { method: "tasks/get", params: { taskId: "missing" } },
        EmptyResultSchema,
      ),
    ).rejects.toMatchObject({ code: -32021 });
    await expect(
      client.request(
        {
          method: "tasks/update",
          params: { taskId: "missing", inputResponses: {} },
        },
        EmptyResultSchema,
      ),
    ).rejects.toMatchObject({ code: -32021 });
    await expect(
      client.request(
        { method: "tasks/cancel", params: { taskId: "missing" } },
        EmptyResultSchema,
      ),
    ).rejects.toMatchObject({ code: -32021 });

    const syncResult = await client.callTool({
      name: "echo",
      arguments: { text: "hello" },
    });
    expect(syncResult).toMatchObject({
      content: [{ type: "text", text: "hello" }],
    });
  });

  it("enforces maxActiveTasks on synchronous fallback calls for optional tools", async () => {
    const store = createTaskStore({ maxActiveTasks: 1 });
    let releaseFirst: (() => void) | undefined;
    const firstEntered = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let unblockFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      unblockFirst = resolve;
    });
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: "limit-server", version: "1.0.0" });
      registerTaskTool(
        server,
        "slow_optional",
        {
          description: "Optional slow tool",
          taskSupport: "optional",
          taskStore: store,
        },
        async (args) => {
          const keys = Object.keys(args);
          releaseFirst?.();
          await firstGate;
          return { content: [{ type: "text", text: `done:${keys.length}` }] };
        },
      );
      return server;
    });
    const client = createSdkClient(false);
    const transport = new StreamableHTTPClientTransport(
      new URL("http://localhost/mcp"),
      {
        fetch: (input, init) => handler.fetch(new Request(input, init)),
      },
    );
    cleanup.push(async () => {
      unblockFirst?.();
      await client.close().catch(() => {});
      store.cleanup();
    });

    await client.connect(transport);

    const firstCall = client.callTool({
      name: "slow_optional",
      arguments: {},
    });
    await firstEntered;

    await expect(
      client.callTool({ name: "slow_optional", arguments: {} }),
    ).rejects.toMatchObject({ code: -32603 });
    await expect(store.createTask({})).rejects.toThrow(/limit/);

    unblockFirst?.();
    await expect(firstCall).resolves.toMatchObject({
      content: [{ type: "text", text: "done:0" }],
    });
    await expect(
      client.callTool({ name: "slow_optional", arguments: {} }),
    ).resolves.toMatchObject({
      content: [{ type: "text", text: "done:0" }],
    });
  });

  it("registers handlers idempotently for a single store", () => {
    const store = createTaskStore();
    const server = new McpServer({ name: "idempotent", version: "1.0.0" });
    cleanup.push(() => store.cleanup());

    registerTasksExtension(server, store);
    expect(() => registerTasksExtension(server, store)).not.toThrow();
    expect(() => registerTasksExtension(server, createTaskStore())).toThrow(
      /different task store/,
    );
    expect(
      server.server.getCapabilities().extensions?.[TASKS_EXTENSION_ID],
    ).toEqual({});
  });
});
