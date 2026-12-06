import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  createEventHub,
  ERROR_EVENT_NOT_FOUND,
  ERROR_EVENT_UNSUPPORTED,
  EVENTS_EXTENSION_ID,
  META_SUBSCRIPTION_ID,
  registerEventsExtension,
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
        z.object({
          method: z.literal(method),
          params: z.record(z.string(), z.unknown()),
        }),
        (n) => {
          received.push({ method, params: n.params });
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

  it("advertises SEP-3415 capability under capabilities.extensions on initialize", async () => {
    const hub = createEventHub({ listChanged: true });
    const server = new McpServer({ name: "cap-test", version: "1.0.0" });
    registerEventsExtension(server, hub);
    const client = new Client({ name: "client", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const sent: unknown[] = [];
    const origSend = b.send.bind(b);
    b.send = async (msg, opts) => {
      sent.push(msg);
      return origSend(msg, opts);
    };
    await Promise.all([server.connect(b), client.connect(a)]);
    try {
      const initResult = sent.find(
        (m) =>
          typeof m === "object" &&
          m !== null &&
          "result" in m &&
          typeof (m as { result?: { capabilities?: unknown } }).result
            ?.capabilities === "object",
      ) as
        | {
            result: {
              capabilities: {
                extensions?: Record<string, unknown>;
                experimental?: Record<string, unknown>;
              };
            };
          }
        | undefined;
      expect(initResult?.result.capabilities.extensions).toEqual({
        [EVENTS_EXTENSION_ID]: { listChanged: true },
      });
      expect(
        initResult?.result.capabilities.experimental?.[EVENTS_EXTENSION_ID],
      ).toBeUndefined();

      const discovered = (await client.request(
        { method: "server/discover", params: {} },
        AnyResult,
      )) as {
        resultType: string;
        supportedVersions: string[];
        cacheScope?: string;
        capabilities: { extensions?: Record<string, unknown> };
      };
      expect(discovered.resultType).toBe("complete");
      expect(discovered.supportedVersions).toContain("2026-07-28");
      expect(discovered.cacheScope).toBe("private");
      expect(discovered.capabilities.extensions).toEqual({
        [EVENTS_EXTENSION_ID]: { listChanged: true },
      });

      const acked: unknown[] = [];
      const listChangedEvents: unknown[] = [];
      client.setNotificationHandler(
        z.object({
          method: z.literal("notifications/subscriptions/acknowledged"),
          params: z.record(z.string(), z.unknown()),
        }),
        (n) => {
          acked.push(n.params);
        },
      );
      client.setNotificationHandler(
        z.object({
          method: z.literal("notifications/events/list_changed"),
          params: z.record(z.string(), z.unknown()),
        }),
        (n) => {
          listChangedEvents.push(n.params);
        },
      );
      const listenAbort = new AbortController();
      const listenPromise = client
        .request(
          {
            method: "subscriptions/listen",
            params: { notifications: { eventsListChanged: true } },
          },
          AnyResult,
          { signal: listenAbort.signal },
        )
        .catch(() => null);
      await new Promise((r) => setTimeout(r, 15));
      hub.registerEvent({ name: "dynamic.ev", description: "Dynamic" });
      await hub.removeEvent("dynamic.ev");
      await new Promise((r) => setTimeout(r, 15));
      listenAbort.abort();
      await listenPromise;
      expect(acked).toEqual([
        expect.objectContaining({
          notifications: { eventsListChanged: true },
        }),
      ]);
      expect(listChangedEvents.length).toBeGreaterThanOrEqual(2);
    } finally {
      await hub.close();
      await Promise.allSettled([client.close(), server.close()]);
    }
  });

  it("reports maxAgeMs truncation on stream active and preserves delivery across event re-registration", async () => {
    const hub = createEventHub({ minHeartbeatMs: 500 });
    hub.registerEvent({
      name: "updates",
      description: "Updates v1",
      delivery: ["poll", "push"],
    });
    const baseCursor = hub.poll({ name: "updates", cursor: null }).cursor;
    hub.emit(
      "updates",
      { seq: 1 },
      {
        eventId: "old-1",
        timestamp: new Date(Date.now() - 60_000).toISOString(),
      },
    );
    hub.emit("updates", { seq: 2 }, { eventId: "fresh-2" });

    let activeParams: Record<string, unknown> | undefined;
    const delivered: string[] = [];
    const controller = new AbortController();
    const stream = hub.openStream(
      { name: "updates", cursor: baseCursor, maxAgeMs: 5_000 },
      {
        subscriptionId: "sub-rereg",
        send: async (method, params) => {
          if (method === "notifications/events/active") activeParams = params;
          if (method === "notifications/events/event") {
            delivered.push(String(params.eventId));
          }
        },
      },
      controller.signal,
    );

    await new Promise((r) => setTimeout(r, 15));
    expect(activeParams?.truncated).toBe(true);
    expect(activeParams?.cursor).not.toBe(baseCursor);
    expect(delivered).toEqual(["fresh-2"]);

    hub.registerEvent({
      name: "updates",
      description: "Updates v2",
      delivery: ["poll", "push"],
    });
    const stalePoll = hub.poll({ name: "updates", cursor: baseCursor });
    expect(stalePoll.truncated).toBe(true);
    for (let i = 1; i <= 5; i++) {
      hub.emit("updates", { seq: i }, { eventId: `after-${i}` });
    }
    await new Promise((r) => setTimeout(r, 15));
    controller.abort();
    await stream;
    expect(delivered).toEqual([
      "fresh-2",
      "after-1",
      "after-2",
      "after-3",
      "after-4",
      "after-5",
    ]);
    await hub.close();
  });
});
