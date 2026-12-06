import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  createEventHub,
  ERROR_EVENT_NOT_FOUND,
  ERROR_EVENT_UNSUPPORTED,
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
            cursor: null,
          },
        },
        AnyResult,
      )) as { events: unknown[]; cursor: string; truncated: boolean };
      expect(init.events).toEqual([]);
      expect(init.truncated).toBe(false);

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
          params: { name: "status.changed", cursor: null, heartbeatMs: 25 },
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
});
