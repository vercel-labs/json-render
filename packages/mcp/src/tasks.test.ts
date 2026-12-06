import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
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
          },
          "Waiting for name",
        );
        const answer = answers.name as { content?: { name?: string } };
        return {
          content: [
            { type: "text", text: `Hello ${answer.content?.name ?? ""}` },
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
      expect((await store.getTask(askId))?.status).toBe("input_required");
      expect(store.getInputRequests(askId)).toHaveProperty("name");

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

      await new Promise((r) => setTimeout(r, 20));
      const finalTask = await store.getTask(askId);
      expect(finalTask?.status).toBe("completed");
      const result = (await store.getTaskResult(askId)) as {
        content: { text: string }[];
      };
      expect(result.content[0]!.text).toBe("Hello Ada");
      await askStream.return(undefined);
    } finally {
      await close();
    }
  });
});
