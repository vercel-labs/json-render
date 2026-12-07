import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTaskStore } from "@modelcontextprotocol/sdk/experimental/tasks";
import {
  InMemoryTaskMessageQueue,
  takeResult,
} from "@modelcontextprotocol/sdk/experimental/tasks";
import {
  createTaskStore,
  isTerminalTaskStatus,
  registerTasksUpdateHandler,
  registerTaskTool,
} from "./tasks";

async function createPair(
  store = createTaskStore({ defaultPollIntervalMs: 10 }),
) {
  const server = new McpServer(
    { name: "tasks-test", version: "1.0.0" },
    {
      taskStore: store,
      taskMessageQueue: new InMemoryTaskMessageQueue(),
      capabilities: {
        tasks: {
          list: {},
          cancel: {},
          requests: { tools: { call: {} } },
        },
      },
    },
  );
  const client = new Client({ name: "client", version: "1.0.0" });
  const connect = async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
  };
  const close = async () => {
    store.cleanup();
    await Promise.allSettled([client.close(), server.close()]);
  };
  return { server, client, store, connect, close };
}

describe("@json-render/mcp/tasks", () => {
  it("enforces explicit task transitions, terminal immutability, TTL, and concurrency limits", async () => {
    const store = createTaskStore({ maxActiveTasks: 1, minTtlMs: 25 });
    try {
      expect(isTerminalTaskStatus("working")).toBe(false);
      expect(isTerminalTaskStatus("input_required")).toBe(false);
      expect(isTerminalTaskStatus("completed")).toBe(true);
      expect(isTerminalTaskStatus("failed")).toBe(true);
      expect(isTerminalTaskStatus("cancelled")).toBe(true);

      const req = { method: "tools/call", params: {} };
      const t1 = await store.createTask({ ttl: 1_000 }, 1, req);
      expect(t1.status).toBe("working");
      await expect(store.createTask({}, 2, req)).rejects.toThrow(/limit/);

      await store.storeTaskResult(t1.taskId, "completed", {
        content: [{ type: "text", text: "done" }],
      });
      await expect(
        store.updateTaskStatus(t1.taskId, "working"),
      ).rejects.toThrow(/Invalid task status transition/);
      await expect(
        store.storeTaskResult(t1.taskId, "failed", {}),
      ).rejects.toThrow(/Invalid task status transition/);

      const t2 = await store.createTask({ ttl: 25 }, 3, req);
      await new Promise((r) => setTimeout(r, 50));
      expect(await store.getTask(t2.taskId)).toBeNull();
    } finally {
      store.cleanup();
    }
  });

  it("runs task tools end-to-end via callToolStream, tool errors, and non-task fallback", async () => {
    const { server, client, store, connect, close } = await createPair();
    registerTaskTool(
      server,
      "compute",
      {
        description: "Async compute",
        inputSchema: { value: z.number(), failTool: z.boolean().optional() },
        taskSupport: "optional",
        taskStore: store,
      },
      async ({ value, failTool }, ctx) => {
        await ctx.updateStatus("crunching");
        await new Promise((r) => setTimeout(r, 15));
        return failTool
          ? { isError: true, content: [{ type: "text", text: "bad input" }] }
          : { content: [{ type: "text", text: String(value * 2) }] };
      },
    );
    await connect();
    try {
      const ok = await takeResult(
        client.experimental.tasks.callToolStream({
          name: "compute",
          arguments: { value: 21 },
        }),
      );
      expect((ok.content[0] as { text: string }).text).toBe("42");

      const toolErr = await takeResult(
        client.experimental.tasks.callToolStream({
          name: "compute",
          arguments: { value: 1, failTool: true },
        }),
      );
      expect(toolErr.isError).toBe(true);

      const sync = await client.callTool({
        name: "compute",
        arguments: { value: 5 },
      });
      expect((sync.content as { text: string }[])[0]!.text).toBe("10");

      const listed = await client.experimental.tasks.listTasks();
      expect(listed.tasks.length).toBeGreaterThanOrEqual(2);
    } finally {
      await close();
    }
  });

  it("propagates tasks/cancel to AbortSignal and supports input_required via tasks/update", async () => {
    const { server, client, store, connect, close } = await createPair();
    registerTasksUpdateHandler(server, store);

    let aborted = false;
    registerTaskTool(
      server,
      "slow",
      { taskSupport: "required", taskStore: store },
      async (_args, ctx) =>
        new Promise((resolve) => {
          ctx.signal.addEventListener("abort", () => {
            aborted = true;
            resolve({ content: [{ type: "text", text: "stopped" }] });
          });
        }),
    );

    registerTaskTool(
      server,
      "ask",
      { taskSupport: "required", taskStore: store },
      async (_args, ctx) => {
        const answers = await ctx.requestInput(
          {
            name: {
              method: "elicitation/create",
              params: {
                mode: "form",
                message: "Your name?",
                requestedSchema: {
                  type: "object",
                  properties: { name: { type: "string" } },
                },
              },
            },
            role: {
              method: "elicitation/create",
              params: {
                mode: "form",
                message: "Your role?",
                requestedSchema: {
                  type: "object",
                  properties: { role: { type: "string" } },
                },
              },
            },
          },
          "Waiting for name and role",
        );
        const name = answers.name as { content?: { name?: string } };
        const role = answers.role as { content?: { role?: string } };
        return {
          content: [
            {
              type: "text",
              text: `Hello ${name.content?.name ?? ""} (${role.content?.role ?? ""})`,
            },
          ],
        };
      },
    );

    await connect();
    try {
      await client.listTools();
      const slowStream = client.experimental.tasks.callToolStream({
        name: "slow",
        arguments: {},
      });
      const first = await slowStream.next();
      expect(first.value?.type).toBe("taskCreated");
      const taskId =
        first.value?.type === "taskCreated" ? first.value.task.taskId : "";
      const cancelled = await client.experimental.tasks.cancelTask(taskId);
      expect(cancelled.status).toBe("cancelled");
      expect(aborted).toBe(true);
      await slowStream.return(undefined);

      const askStream = client.experimental.tasks.callToolStream({
        name: "ask",
        arguments: {},
      });
      const created = await askStream.next();
      const askId =
        created.value?.type === "taskCreated" ? created.value.task.taskId : "";
      await new Promise((r) => setTimeout(r, 15));

      const sep2663TaskSchema = z
        .object({
          status: z.string(),
          inputRequests: z.record(z.string(), z.unknown()).optional(),
        })
        .passthrough();

      const waiting = await client.request(
        { method: "tasks/get", params: { taskId: askId } },
        sep2663TaskSchema,
      );
      expect(waiting.status).toBe("input_required");
      expect(waiting.inputRequests).toHaveProperty("name");
      expect(waiting.inputRequests).toHaveProperty("role");

      await client.request(
        {
          method: "tasks/update",
          params: {
            taskId: askId,
            inputResponses: {
              name: { action: "accept", content: { name: "Ada" } },
            },
          },
        },
        z.object({ resultType: z.literal("complete") }),
      );

      const partial = await client.request(
        { method: "tasks/get", params: { taskId: askId } },
        sep2663TaskSchema,
      );
      expect(partial.status).toBe("input_required");
      expect(partial.inputRequests).not.toHaveProperty("name");
      expect(partial.inputRequests).toHaveProperty("role");

      await client.request(
        {
          method: "tasks/update",
          params: {
            taskId: askId,
            inputResponses: {
              role: { action: "accept", content: { role: "admin" } },
            },
          },
        },
        z.object({ resultType: z.literal("complete") }),
      );

      await new Promise((r) => setTimeout(r, 20));
      const finalTask = await store.getTask(askId);
      expect(finalTask?.status).toBe("completed");
      const result = (await store.getTaskResult(askId)) as {
        content: { text: string }[];
      };
      expect(result.content[0]!.text).toBe("Hello Ada (admin)");
      await askStream.return(undefined);
    } finally {
      await close();
    }
  });

  it("isolates tasks across sessions and handles expiry while running without unhandled rejections", async () => {
    const store = createTaskStore({ minTtlMs: 25, defaultTtlMs: 25 });
    const req = { method: "tools/call", params: {} };
    try {
      const aTask = await store.createTask({ ttl: 10_000 }, "1", req, "sess-a");
      const bTask = await store.createTask({ ttl: 10_000 }, "2", req, "sess-b");
      const inputPromise = store.requestInput(
        aTask.taskId,
        { ok: { prompt: "confirm" } },
        "Confirm",
        "sess-a",
      );

      expect(
        (await store.listTasks(undefined, "sess-b")).tasks.map((t) => t.taskId),
      ).toEqual([bTask.taskId]);
      expect(await store.getTask(aTask.taskId, "sess-b")).toBeNull();
      expect(() =>
        store.submitInput(aTask.taskId, { ok: true }, "sess-b"),
      ).toThrow(/Task not found/);
      await expect(
        store.cancelTask(aTask.taskId, "steal", "sess-b"),
      ).rejects.toThrow(/Task not found/);

      store.submitInput(aTask.taskId, { ok: true }, "sess-a");
      expect(await inputPromise).toEqual({ ok: true });

      const t1 = await store.createTask({ ttl: 10_000 }, "3", req, "sess-a");
      const firstReq = store.requestInput(
        t1.taskId,
        { a: { prompt: "A" } },
        "A",
        "sess-a",
      );
      await expect(
        store.requestInput(t1.taskId, { b: { prompt: "B" } }, "B", "sess-a"),
      ).rejects.toThrow(/already has pending input/);
      expect(store.getInputRequests(t1.taskId, "sess-a")).toHaveProperty("a");
      await store.updateTaskStatus(t1.taskId, "failed", "boom", "sess-a");
      await expect(firstReq).rejects.toThrow(/boom/);

      const t2 = await store.createTask({ ttl: 10_000 }, "4", req, "sess-a");
      const secondReq = store.requestInput(
        t2.taskId,
        { c: { prompt: "C" } },
        "C",
        "sess-a",
      );
      await store.updateTaskStatus(t2.taskId, "completed", "done", "sess-a");
      await expect(secondReq).rejects.toThrow(/done/);
    } finally {
      store.cleanup();
    }

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    const pair = await createPair(
      createTaskStore({
        minTtlMs: 20,
        defaultTtlMs: 20,
        defaultPollIntervalMs: 10,
      }),
    );
    registerTaskTool(
      pair.server,
      "expire",
      { taskSupport: "required", taskStore: pair.store, ttl: 20 },
      async (_args, ctx) => {
        await new Promise<void>((resolve) => {
          ctx.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        throw new Error("boom after expiry");
      },
    );
    await pair.connect();
    try {
      await pair.client.listTools();
      const stream = pair.client.experimental.tasks.callToolStream({
        name: "expire",
        arguments: {},
      });
      await stream.next();
      await new Promise((r) => setTimeout(r, 60));
      await stream.return(undefined);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await pair.close();
    }
  });

  it("aborts task runs on tasks/cancel even when options.taskStore is omitted", async () => {
    for (const store of [createTaskStore(), new InMemoryTaskStore()]) {
      const server = new McpServer(
        { name: "cancel-no-opt", version: "1.0.0" },
        {
          capabilities: {
            tasks: { list: {}, cancel: {}, requests: { tools: { call: {} } } },
          },
          taskStore: store,
        },
      );
      let aborted = false;
      registerTaskTool(
        server,
        "slow",
        { taskSupport: "optional" },
        async (_args, ctx) =>
          new Promise((resolve) => {
            ctx.signal.addEventListener("abort", () => {
              aborted = true;
              resolve({ content: [{ type: "text", text: "stopped" }] });
            });
          }),
      );
      const client = new Client({ name: "client", version: "1.0.0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(b), client.connect(a)]);
      try {
        await client.listTools();
        const stream = client.experimental.tasks.callToolStream({
          name: "slow",
          arguments: {},
        });
        const created = await stream.next();
        const taskId =
          created.value?.type === "taskCreated"
            ? created.value.task.taskId
            : "";
        const cancelled = await client.experimental.tasks.cancelTask(taskId);
        expect(cancelled.status).toBe("cancelled");
        expect(aborted).toBe(true);
        await stream.return(undefined);

        aborted = false;
        const ac = new AbortController();
        const plainCall = client
          .callTool({ name: "slow", arguments: {} }, undefined, {
            signal: ac.signal,
          })
          .catch(() => null);
        await new Promise((r) => setTimeout(r, 15));
        ac.abort();
        await plainCall;
        await new Promise((r) => setTimeout(r, 20));
        expect(aborted).toBe(true);
      } finally {
        store.cleanup();
        await Promise.allSettled([client.close(), server.close()]);
      }
    }
  });
});
