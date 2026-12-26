import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
  InMemoryTransport,
  McpServer,
  createMcpHandler,
} from "@modelcontextprotocol/server";
import {
  createEventHub,
  ERROR_EVENT_NOT_FOUND,
  ERROR_EVENT_UNSUPPORTED,
  EVENTS_EXTENSION_ID,
  META_SUBSCRIPTION_ID,
  registerEventsExtension,
  type EventHub,
} from "./events";

const AnyResult = z.object({}).passthrough();

async function createPair(
  hub = createEventHub({ maxBufferedEvents: 3, minHeartbeatMs: 20 }),
) {
  const server = new McpServer({ name: "events-test", version: "1.0.0" });
  registerEventsExtension(server, hub);
  const client = new Client({ name: "client", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return {
    hub,
    server,
    client,
    close: async () => {
      await hub.close();
      await Promise.allSettled([client.close(), server.close()]);
    },
  };
}

async function connectHttp(createServer: () => McpServer) {
  const handler = createMcpHandler(createServer);
  const client = new Client(
    { name: "client", version: "1.0.0" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  const transport = new StreamableHTTPClientTransport(
    new URL("http://localhost/mcp"),
    { fetch: (url, init) => handler.fetch(new Request(url, init)) },
  );
  await client.connect(transport);
  return {
    client,
    close: async () => {
      await client.close();
      await handler.close();
    },
  };
}

async function exerciseEventsRoutes(
  client: Client,
  hub: EventHub,
): Promise<void> {
  const discovered = client.getDiscoverResult();
  expect(discovered?.supportedVersions).toContain("2026-07-28");
  expect(discovered?.cacheScope).toBe("private");
  expect(discovered?.capabilities.extensions?.[EVENTS_EXTENSION_ID]).toEqual({
    listChanged: false,
  });

  const listed = (await client.request(
    { method: "events/list", params: {} },
    AnyResult,
  )) as { events: { name: string }[] };
  expect(listed.events.map((e) => e.name)).toContain("status.changed");

  const init = (await client.request(
    { method: "events/poll", params: { name: "status.changed" } },
    AnyResult,
  )) as { cursor: string };

  hub.emit("status.changed", { ready: true }, { eventId: "modern-1" });

  const polled = (await client.request(
    {
      method: "events/poll",
      params: { name: "status.changed", cursor: init.cursor },
    },
    AnyResult,
  )) as { events: { eventId: string }[] };
  expect(polled.events.map((e) => e.eventId)).toEqual(["modern-1"]);

  const received: { method: string; params: Record<string, unknown> }[] = [];
  for (const method of [
    "notifications/events/active",
    "notifications/events/event",
    "notifications/events/heartbeat",
    "notifications/events/terminated",
  ]) {
    client.setNotificationHandler(
      method,
      { params: z.record(z.string(), z.unknown()) },
      (params) => {
        received.push({ method, params });
      },
    );
  }

  const streamPromise = client.request(
    {
      method: "events/stream",
      params: { name: "status.changed", heartbeatMs: 25 },
    },
    AnyResult,
  );
  await new Promise((r) => setTimeout(r, 20));
  hub.emit("status.changed", { ready: true }, { eventId: "modern-2" });
  await new Promise((r) => setTimeout(r, 40));
  await hub.removeEvent("status.changed");
  await streamPromise;

  expect(received.some((m) => m.method === "notifications/events/event")).toBe(
    true,
  );
  expect(received.at(-1)?.method).toBe("notifications/events/terminated");
}

describe("@json-render/mcp/events", () => {
  it("lists events, polls with argument filtering, pagination, truncation, and errors", async () => {
    const hub = createEventHub({
      maxBufferedEvents: 2,
      defaultNextPollMs: 500,
    });
    hub.registerEvent({
      name: "item.changed",
      description: "Item updated",
      delivery: ["poll", "push"],
      inputSchema: z.object({ kind: z.string().optional() }),
      payloadSchema: z.object({ kind: z.string(), id: z.string() }),
      match: (args, data) => !args.kind || args.kind === data.kind,
    });
    hub.registerEvent({
      name: "push.only",
      description: "Push only",
      delivery: ["push"],
    });

    const { client, close } = await createPair(hub);
    try {
      const listed = (await client.request(
        { method: "events/list", params: {} },
        AnyResult,
      )) as { events: { name: string }[] };
      expect(listed.events.map((e) => e.name)).toEqual([
        "item.changed",
        "push.only",
      ]);

      const init = (await client.request(
        {
          method: "events/poll",
          params: {
            name: "item.changed",
            arguments: { kind: "doc" },
          },
        },
        AnyResult,
      )) as { events: unknown[]; cursor: string; truncated: boolean };
      expect(init.events).toEqual([]);
      expect(init.truncated).toBe(false);

      hub.emit(
        "item.changed",
        { kind: "doc", id: "old" },
        {
          eventId: "e-old",
          timestamp: new Date(Date.now() - 60_000).toISOString(),
        },
      );
      const aged = hub.poll({
        name: "item.changed",
        arguments: { kind: "doc" },
        cursor: init.cursor,
        maxAgeMs: 5_000,
      });
      expect(aged.events).toEqual([]);
      expect(aged.truncated).toBe(true);

      hub.emit("item.changed", { kind: "doc", id: "1" }, { eventId: "e1" });
      hub.emit("item.changed", { kind: "img", id: "2" }, { eventId: "e2" });
      hub.emit("item.changed", { kind: "doc", id: "3" }, { eventId: "e3" });

      const truncatedPoll = (await client.request(
        {
          method: "events/poll",
          params: {
            name: "item.changed",
            arguments: { kind: "doc" },
            cursor: init.cursor,
            maxEvents: 1,
          },
        },
        AnyResult,
      )) as {
        events: { eventId: string }[];
        truncated: boolean;
        hasMore: boolean;
      };
      expect(truncatedPoll.truncated).toBe(true);
      expect(truncatedPoll.events.map((e) => e.eventId)).toEqual(["e3"]);

      await expect(
        client.request(
          { method: "events/poll", params: { name: "missing", cursor: null } },
          AnyResult,
        ),
      ).rejects.toMatchObject({ code: ERROR_EVENT_NOT_FOUND });

      await expect(
        client.request(
          {
            method: "events/poll",
            params: { name: "push.only", cursor: null },
          },
          AnyResult,
        ),
      ).rejects.toMatchObject({ code: ERROR_EVENT_UNSUPPORTED });
    } finally {
      await close();
    }
  });

  it("streams active, live events, heartbeats, and termination notifications over events/stream", async () => {
    const hub = createEventHub({ minHeartbeatMs: 25, defaultHeartbeatMs: 25 });
    hub.registerEvent({
      name: "status.changed",
      description: "Status changed",
      delivery: ["push"],
    });

    const { client, close } = await createPair(hub);
    const received: { method: string; params: Record<string, unknown> }[] = [];
    for (const method of [
      "notifications/events/active",
      "notifications/events/event",
      "notifications/events/heartbeat",
      "notifications/events/terminated",
    ]) {
      client.setNotificationHandler(
        method,
        { params: z.record(z.string(), z.unknown()) },
        (params) => {
          received.push({ method, params });
        },
      );
    }

    try {
      const streamPromise = client.request(
        {
          method: "events/stream",
          params: { name: "status.changed", heartbeatMs: 25 },
        },
        AnyResult,
      );

      await new Promise((r) => setTimeout(r, 15));
      hub.emit("status.changed", { ready: true }, { eventId: "ev-1" });
      await new Promise((r) => setTimeout(r, 45));
      await hub.removeEvent("status.changed");
      await streamPromise;

      const methods = received.map((m) => m.method);
      expect(methods[0]).toBe("notifications/events/active");
      expect(methods).toContain("notifications/events/event");
      expect(methods).toContain("notifications/events/heartbeat");
      expect(methods[methods.length - 1]).toBe(
        "notifications/events/terminated",
      );
      for (const msg of received) {
        const meta = msg.params._meta as Record<string, unknown>;
        expect(meta[META_SUBSCRIPTION_ID]).toBeDefined();
      }
    } finally {
      await close();
    }
  });

  it("preserves ordering across opening/replay and never leaks heartbeat timers on replay abort", async () => {
    const hub = createEventHub({ minHeartbeatMs: 15, defaultHeartbeatMs: 15 });
    hub.registerEvent({
      name: "ordered",
      description: "Ordered stream",
      delivery: ["poll", "push"],
    });

    const startCursor = hub.poll({ name: "ordered", cursor: null }).cursor;
    hub.emit("ordered", { n: 1 }, { eventId: "e1" });

    let releaseActive!: () => void;
    let releaseReplay!: () => void;
    const delivered: string[] = [];
    const controller = new AbortController();

    const streamDone = hub.openStream(
      { name: "ordered", cursor: startCursor, heartbeatMs: 15 },
      {
        subscriptionId: "sub-1",
        send: async (method, params) => {
          if (method === "notifications/events/active") {
            await new Promise<void>((r) => {
              releaseActive = r;
            });
            return;
          }
          if (method === "notifications/events/event") {
            const id = String(params.eventId);
            delivered.push(id);
            if (id === "e1") {
              await new Promise<void>((r) => {
                releaseReplay = r;
              });
            }
          }
        },
      },
      controller.signal,
    );

    hub.emit("ordered", { n: 2 }, { eventId: "e2" });
    releaseActive();
    await new Promise((r) => setTimeout(r, 10));
    hub.emit("ordered", { n: 3 }, { eventId: "e3" });
    releaseReplay();
    await new Promise((r) => setTimeout(r, 20));
    controller.abort();
    await streamDone;
    expect(delivered).toEqual(["e1", "e2", "e3"]);

    let releaseFinalReplay!: () => void;
    let heartbeatsAfterAbort = 0;
    const abortController = new AbortController();
    const abortStream = hub.openStream(
      { name: "ordered", cursor: startCursor, heartbeatMs: 15 },
      {
        subscriptionId: "sub-2",
        send: async (method, params) => {
          if (
            method === "notifications/events/event" &&
            params.eventId === "e3"
          ) {
            await new Promise<void>((r) => {
              releaseFinalReplay = r;
            });
          }
          if (method === "notifications/events/heartbeat") {
            heartbeatsAfterAbort += 1;
          }
        },
      },
      abortController.signal,
    );

    await new Promise((r) => setTimeout(r, 15));
    abortController.abort();
    releaseFinalReplay();
    await abortStream;
    await new Promise((r) => setTimeout(r, 60));
    expect(heartbeatsAfterAbort).toBe(0);
    await hub.close();
  });

  it("terminates slow consumers on queue overflow and closes stalled sinks on send timeout", async () => {
    const hub = createEventHub({
      maxConcurrentStreams: 1,
      maxStreamQueueSize: 2,
      streamSendTimeoutMs: 40,
      minHeartbeatMs: 500,
    });
    hub.registerEvent({
      name: "burst",
      description: "Burst event",
      delivery: ["push"],
    });

    const terminatedErrors: unknown[] = [];
    const overflowDone = hub.openStream(
      { name: "burst" },
      {
        subscriptionId: "slow-1",
        send: async (method, params) => {
          if (method === "notifications/events/terminated") {
            terminatedErrors.push(params.error);
            return;
          }
          if (method === "notifications/events/event") {
            await new Promise<void>(() => {});
          }
        },
      },
      new AbortController().signal,
    );

    await new Promise((r) => setTimeout(r, 10));
    hub.emit("burst", { i: 1 });
    hub.emit("burst", { i: 2 });
    hub.emit("burst", { i: 3 });
    hub.emit("burst", { i: 4 });
    await overflowDone;
    expect(terminatedErrors).toEqual([
      expect.objectContaining({ code: -32025 }),
    ]);

    const timeoutDone = hub.openStream(
      { name: "burst" },
      {
        subscriptionId: "stalled-2",
        send: () => new Promise<void>(() => {}),
      },
      new AbortController().signal,
    );
    await timeoutDone;
    await hub.close();
  });

  it("delivers a full 256-event replay backlog plus live emits arriving during the opening handshake", async () => {
    const hub = createEventHub();
    hub.registerEvent({
      name: "backlog",
      description: "Full backlog test",
      delivery: ["poll", "push"],
    });

    const initialCursor = hub.poll({ name: "backlog", cursor: null }).cursor;
    for (let i = 1; i <= 256; i += 1) {
      hub.emit("backlog", { i }, { eventId: `e${i}` });
    }

    let releaseActive!: () => void;
    const delivered: string[] = [];
    const terminated: unknown[] = [];
    const controller = new AbortController();

    const streamDone = hub.openStream(
      { name: "backlog", cursor: initialCursor, heartbeatMs: 60_000 },
      {
        subscriptionId: "full-replay",
        send: async (method, params) => {
          if (method === "notifications/events/active") {
            await new Promise<void>((r) => {
              releaseActive = r;
            });
            return;
          }
          if (method === "notifications/events/terminated") {
            terminated.push(params.error);
            return;
          }
          if (method === "notifications/events/event") {
            delivered.push(String(params.eventId));
            if (delivered.length === 257) {
              controller.abort();
            }
          }
        },
      },
      controller.signal,
    );

    hub.emit("backlog", { i: 257 }, { eventId: "e257" });
    releaseActive();
    await streamDone;

    expect(terminated).toEqual([]);
    expect(delivered).toHaveLength(257);
    expect(delivered[0]).toBe("e1");
    expect(delivered[255]).toBe("e256");
    expect(delivered[256]).toBe("e257");
    await hub.close();
  });

  it("advertises listChanged: false even when local hub listChanged listeners are enabled", async () => {
    const hub = createEventHub({ listChanged: true });
    let localChanges = 0;
    hub.onListChanged(() => {
      localChanges += 1;
    });
    hub.registerEvent({ name: "ping", description: "Ping" });
    const { client, close } = await createPair(hub);
    try {
      expect(localChanges).toBe(1);
      expect(client.getServerCapabilities()?.extensions).toEqual({
        [EVENTS_EXTENSION_ID]: { listChanged: false },
      });
    } finally {
      await close();
    }
  });

  it("serves discover and events routes through createMcpHandler on 2026-07-28", async () => {
    const hub = createEventHub({
      listChanged: true,
      minHeartbeatMs: 20,
      defaultHeartbeatMs: 20,
    });
    hub.registerEvent({
      name: "status.changed",
      description: "Status changed",
      delivery: ["poll", "push"],
    });
    const { client, close } = await connectHttp(() => {
      const server = new McpServer({ name: "cap-test", version: "1.0.0" });
      registerEventsExtension(server, hub);
      return server;
    });
    try {
      expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
      await exerciseEventsRoutes(client, hub);
    } finally {
      await close();
      await hub.close();
    }
  });
});
