import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ErrorCode,
  McpError,
  type ServerCapabilities,
} from "@modelcontextprotocol/sdk/types.js";

/** Extension identifier and JSON-RPC error codes defined by SEP-3415. */
export const EVENTS_EXTENSION_ID = "io.modelcontextprotocol/events";
export const META_SUBSCRIPTION_ID = "io.modelcontextprotocol/subscriptionId";
export const ERROR_EVENT_NOT_FOUND = -32023;
export const ERROR_EVENT_RESOURCE_EXHAUSTED = -32025;
export const ERROR_EVENT_UNSUPPORTED = -32026;

/** Supported delivery modes for an event type. */
export type EventDeliveryMode = "poll" | "push";

/** Public event descriptor returned by `events/list`. */
export interface EventTypeDescriptor {
  name: string;
  description: string;
  delivery: EventDeliveryMode[];
  inputSchema: Record<string, unknown>;
  payloadSchema: Record<string, unknown>;
}

/** One event occurrence delivered over poll or push. */
export interface EventOccurrence {
  eventId: string;
  name: string;
  timestamp: string;
  data: Record<string, unknown>;
  cursor?: string | null;
}

/** Definition used to register an event type on an `EventHub`. */
export interface EventDefinition<
  TArgs extends Record<string, unknown> = Record<string, unknown>,
  TData extends Record<string, unknown> = Record<string, unknown>,
> {
  name: string;
  description: string;
  delivery?: EventDeliveryMode[];
  inputSchema?: z.ZodObject | Record<string, unknown>;
  payloadSchema?: z.ZodType | Record<string, unknown>;
  match?: (args: TArgs, data: TData) => boolean;
}

/** Options for `createEventHub`. */
export interface EventHubOptions {
  /** Max events retained per event type for cursor replay. Defaults to `256`. */
  maxBufferedEvents?: number;
  /** Default recommended poll interval in ms. Defaults to `1_000`. */
  defaultNextPollMs?: number;
  /** Default batch cap for `events/poll`. Defaults to `64`. */
  defaultMaxEvents?: number;
  /** Default heartbeat interval for `events/stream` in ms. Defaults to `30_000`. */
  defaultHeartbeatMs?: number;
  /** Minimum heartbeat interval in ms. Defaults to `1_000`. */
  minHeartbeatMs?: number;
  /** Maximum heartbeat interval in ms. Defaults to `300_000`. */
  maxHeartbeatMs?: number;
  /** Max concurrent push streams. Defaults to `32`. */
  maxConcurrentStreams?: number;
  /** Max queued outbound events per push stream before terminating slow consumers. Defaults to `maxBufferedEvents`. */
  maxStreamQueueSize?: number;
  /** Max time in ms to wait for a single stream notification send before closing the stalled stream. Defaults to `30_000`. */
  streamSendTimeoutMs?: number;
  /** Page size for `events/list`. Defaults to `64`. */
  pageSize?: number;
  /** Whether the server advertises `listChanged` on the Events capability. */
  listChanged?: boolean;
}

/** Explicit lifecycle states for a push `events/stream` subscription. */
export type EventStreamPhase =
  | "opening"
  | "replaying"
  | "active"
  | "closing"
  | "closed";

/** Notification sink passed to `EventHub.openStream`. */
export interface EventStreamSink {
  subscriptionId: string | number;
  send: (method: string, params: Record<string, unknown>) => Promise<void>;
}

interface BufferedEntry {
  seq: number;
  atMs: number;
  occurrence: Omit<EventOccurrence, "cursor">;
}

interface StreamSubscriber {
  id: string | number;
  eventName: string;
  args: Record<string, unknown>;
  phase: EventStreamPhase;
  lastSeq: number;
  enqueuedMaxSeq: number;
  pendingQueue: BufferedEntry[];
  pumping: boolean;
  heartbeatMs: number;
  timer?: ReturnType<typeof setInterval>;
  sink: EventStreamSink;
  pump: () => void;
  finish: () => void;
  close: (error?: {
    code: number;
    message: string;
    data?: unknown;
  }) => Promise<void>;
}

interface RegisteredEvent {
  descriptor: EventTypeDescriptor;
  inputZod?: z.ZodObject;
  match?: (
    args: Record<string, unknown>,
    data: Record<string, unknown>,
  ) => boolean;
  buffer: BufferedEntry[];
  headSeq: number;
  minRetainedSeq: number;
}

/** Agnostic MCP Events broker supporting SEP-3415 `events/list`, `events/poll`, and `events/stream`. */
export interface EventHub {
  readonly listChanged: boolean;
  registerEvent<
    TArgs extends Record<string, unknown> = Record<string, unknown>,
    TData extends Record<string, unknown> = Record<string, unknown>,
  >(
    definition: EventDefinition<TArgs, TData>,
  ): void;
  removeEvent(name: string): Promise<void>;
  emit(
    name: string,
    data: Record<string, unknown>,
    options?: { eventId?: string; timestamp?: string },
  ): EventOccurrence;
  list(cursor?: string): {
    resultType: "complete";
    events: EventTypeDescriptor[];
    nextCursor?: string;
  };
  poll(params: {
    name: string;
    arguments?: Record<string, unknown>;
    cursor?: string | null;
    maxAgeMs?: number;
    maxEvents?: number;
  }): {
    resultType: "complete";
    events: EventOccurrence[];
    cursor: string;
    truncated: boolean;
    hasMore: boolean;
    nextPollMs: number;
  };
  openStream(
    params: {
      name: string;
      arguments?: Record<string, unknown>;
      cursor?: string | null;
      maxAgeMs?: number;
      heartbeatMs?: number;
    },
    sink: EventStreamSink,
    signal: AbortSignal,
  ): Promise<{
    resultType: "complete";
    _meta: Record<string, unknown>;
  }>;
  onListChanged(listener: () => void): () => void;
  close(): Promise<void>;
}

const CURSOR_PATTERN = /^([0-9a-f]{8}):(\d+)$/;

function randomEpoch(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function unrefTimer(timer: ReturnType<typeof setInterval>): void {
  if (
    typeof timer === "object" &&
    timer !== null &&
    "unref" in timer &&
    typeof (timer as { unref?: unknown }).unref === "function"
  ) {
    (timer as { unref: () => void }).unref();
  }
}

function toJsonSchema(
  schema: z.ZodType | Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!schema) return { type: "object", properties: {} };
  if (schema instanceof z.ZodType) {
    return z.toJSONSchema(schema, { target: "draft-7", io: "input" }) as Record<
      string,
      unknown
    >;
  }
  return schema;
}

/**
 * Create an agnostic MCP Events hub implementing SEP-3415 cursor-indexed poll
 * and push delivery with bounded buffering, heartbeats, and explicit stream
 * lifecycle teardown.
 */
export function createEventHub(options: EventHubOptions = {}): EventHub {
  const maxBuffered = Math.max(0, options.maxBufferedEvents ?? 256);
  const defaultNextPollMs = options.defaultNextPollMs ?? 1_000;
  const defaultMaxEvents = options.defaultMaxEvents ?? 64;
  const defaultHeartbeatMs = options.defaultHeartbeatMs ?? 30_000;
  const minHeartbeatMs = options.minHeartbeatMs ?? 1_000;
  const maxHeartbeatMs = options.maxHeartbeatMs ?? 300_000;
  const maxConcurrentStreams = options.maxConcurrentStreams ?? 32;
  const maxStreamQueueSize = Math.max(
    1,
    options.maxStreamQueueSize ?? maxBuffered,
  );
  const streamSendTimeoutMs = Math.max(
    1,
    options.streamSendTimeoutMs ?? 30_000,
  );
  const pageSize = options.pageSize ?? 64;
  const listChanged = options.listChanged ?? false;

  const epoch = randomEpoch();
  const events = new Map<string, RegisteredEvent>();
  const streams = new Set<StreamSubscriber>();
  const listChangedListeners = new Set<() => void>();

  const notifyListChanged = () => {
    if (!listChanged) return;
    for (const listener of [...listChangedListeners]) {
      try {
        listener();
      } catch {}
    }
  };

  const formatCursor = (seq: number) => `${epoch}:${seq}`;

  const requireEvent = (
    name: string,
    mode: EventDeliveryMode,
  ): RegisteredEvent => {
    const entry = events.get(name);
    if (!entry) {
      throw new McpError(ERROR_EVENT_NOT_FOUND, `Event not found: ${name}`, {
        kind: "event",
      });
    }
    if (!entry.descriptor.delivery.includes(mode)) {
      throw new McpError(
        ERROR_EVENT_UNSUPPORTED,
        `Event "${name}" does not support ${mode} delivery`,
        { feature: mode },
      );
    }
    return entry;
  };

  const parseArgs = (
    entry: RegisteredEvent,
    raw: Record<string, unknown> | undefined,
  ): Record<string, unknown> => {
    const args = raw ?? {};
    if (!entry.inputZod) return args;
    const parsed = entry.inputZod.safeParse(args);
    if (!parsed.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Invalid arguments for event "${entry.descriptor.name}": ${parsed.error.issues[0]?.message ?? "invalid"}`,
      );
    }
    return parsed.data as Record<string, unknown>;
  };

  const resolveCursorPosition = (
    entry: RegisteredEvent,
    cursor: string | null,
  ): { fromSeq: number; truncated: boolean } => {
    if (cursor === null) return { fromSeq: entry.headSeq, truncated: false };
    const retainedFloor = entry.buffer[0]?.seq ?? entry.minRetainedSeq;
    const match = CURSOR_PATTERN.exec(cursor);
    if (!match || match[1] !== epoch) {
      return { fromSeq: Math.max(retainedFloor - 1, 0), truncated: true };
    }
    const seq = Number(match[2]);
    if (seq > entry.headSeq || seq < retainedFloor - 1) {
      return { fromSeq: Math.max(retainedFloor - 1, 0), truncated: true };
    }
    return { fromSeq: seq, truncated: false };
  };

  const matchingAfter = (
    entry: RegisteredEvent,
    args: Record<string, unknown>,
    fromSeq: number,
    maxAgeMs?: number,
  ): {
    items: BufferedEntry[];
    ageTruncated: boolean;
    skippedMaxSeq: number;
  } => {
    const minAtMs =
      maxAgeMs !== undefined && maxAgeMs >= 0 ? Date.now() - maxAgeMs : 0;
    const items: BufferedEntry[] = [];
    let ageTruncated = false;
    let skippedMaxSeq = fromSeq;
    for (const item of entry.buffer) {
      if (item.seq <= fromSeq) continue;
      if (entry.match && !entry.match(args, item.occurrence.data)) continue;
      if (item.atMs < minAtMs) {
        ageTruncated = true;
        if (item.seq > skippedMaxSeq) skippedMaxSeq = item.seq;
        continue;
      }
      items.push(item);
    }
    return { items, ageTruncated, skippedMaxSeq };
  };

  const hub: EventHub = {
    listChanged,

    registerEvent(definition) {
      const delivery = definition.delivery ?? ["poll", "push"];
      if (delivery.length === 0) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `Event "${definition.name}" must declare at least one delivery mode`,
        );
      }
      const existing = events.get(definition.name);
      const inputZod =
        definition.inputSchema instanceof z.ZodObject
          ? definition.inputSchema
          : undefined;
      const nextHeadSeq = existing?.headSeq ?? 0;
      events.set(definition.name, {
        descriptor: {
          name: definition.name,
          description: definition.description,
          delivery: [...delivery],
          inputSchema: toJsonSchema(definition.inputSchema),
          payloadSchema: toJsonSchema(definition.payloadSchema),
        },
        inputZod,
        match: definition.match as RegisteredEvent["match"],
        buffer: [],
        headSeq: nextHeadSeq,
        minRetainedSeq: nextHeadSeq + 1,
      });
      if (existing) {
        const supportsPush = delivery.includes("push");
        for (const sub of [...streams]) {
          if (sub.eventName !== definition.name) continue;
          if (!supportsPush) {
            void sub.close({
              code: ERROR_EVENT_UNSUPPORTED,
              message: `Event "${definition.name}" no longer supports push delivery`,
              data: { feature: "push", reason: "schema_changed" },
            });
          } else if (inputZod && !inputZod.safeParse(sub.args).success) {
            void sub.close({
              code: ERROR_EVENT_UNSUPPORTED,
              message: `Event "${definition.name}" inputSchema changed incompatibly`,
              data: { feature: "inputSchema", reason: "schema_changed" },
            });
          }
        }
      }
      notifyListChanged();
    },

    async removeEvent(name) {
      const existed = events.delete(name);
      const closing: Promise<void>[] = [];
      for (const sub of [...streams]) {
        if (sub.eventName === name) {
          closing.push(
            sub.close({
              code: ERROR_EVENT_NOT_FOUND,
              message: `Event removed: ${name}`,
              data: { kind: "event" },
            }),
          );
        }
      }
      await Promise.allSettled(closing);
      if (existed) notifyListChanged();
    },

    emit(name, data, emitOptions) {
      const entry = events.get(name);
      if (!entry) {
        throw new McpError(ERROR_EVENT_NOT_FOUND, `Event not found: ${name}`, {
          kind: "event",
        });
      }
      entry.headSeq += 1;
      const seq = entry.headSeq;
      const parsedTimestamp =
        emitOptions?.timestamp !== undefined
          ? Date.parse(emitOptions.timestamp)
          : Number.NaN;
      const atMs = Number.isFinite(parsedTimestamp)
        ? parsedTimestamp
        : Date.now();
      const base: Omit<EventOccurrence, "cursor"> = {
        eventId: emitOptions?.eventId ?? crypto.randomUUID(),
        name,
        timestamp: emitOptions?.timestamp ?? new Date(atMs).toISOString(),
        data,
      };
      const buffered: BufferedEntry = { seq, atMs, occurrence: base };
      entry.buffer.push(buffered);
      if (entry.buffer.length > maxBuffered) {
        entry.buffer.splice(0, entry.buffer.length - maxBuffered);
        entry.minRetainedSeq = entry.buffer[0]?.seq ?? seq + 1;
      }
      const cursor = formatCursor(seq);
      for (const sub of [...streams]) {
        if (
          sub.eventName !== name ||
          (sub.phase !== "opening" &&
            sub.phase !== "replaying" &&
            sub.phase !== "active")
        ) {
          continue;
        }
        if (seq <= sub.enqueuedMaxSeq) continue;
        sub.enqueuedMaxSeq = seq;
        if (entry.match && !entry.match(sub.args, data)) continue;
        if (sub.pendingQueue.length >= maxStreamQueueSize) {
          void sub.close({
            code: ERROR_EVENT_RESOURCE_EXHAUSTED,
            message: `Event stream queue limit reached (${maxStreamQueueSize})`,
          });
          continue;
        }
        sub.pendingQueue.push(buffered);
        if (sub.phase === "active") sub.pump();
      }
      return { ...base, cursor };
    },

    list(cursor) {
      const descriptors = [...events.values()].map((e) => e.descriptor);
      let start = 0;
      if (cursor !== undefined) {
        const index = descriptors.findIndex((d) => d.name === cursor);
        if (index === -1) {
          throw new McpError(
            ErrorCode.InvalidParams,
            `Invalid cursor: ${cursor}`,
          );
        }
        start = index + 1;
      }
      const page = descriptors.slice(start, start + pageSize);
      const nextCursor =
        start + pageSize < descriptors.length
          ? page[page.length - 1]?.name
          : undefined;
      return {
        resultType: "complete",
        events: page,
        ...(nextCursor ? { nextCursor } : {}),
      };
    },

    poll(params) {
      const entry = requireEvent(params.name, "poll");
      const args = parseArgs(entry, params.arguments);
      const cursor = params.cursor ?? null;
      if (cursor === null) {
        return {
          resultType: "complete",
          events: [],
          cursor: formatCursor(entry.headSeq),
          truncated: false,
          hasMore: false,
          nextPollMs: defaultNextPollMs,
        };
      }
      const { fromSeq, truncated } = resolveCursorPosition(entry, cursor);
      const { items: matched, ageTruncated } = matchingAfter(
        entry,
        args,
        fromSeq,
        params.maxAgeMs,
      );
      const limit = Math.max(1, params.maxEvents ?? defaultMaxEvents);
      const batch = matched.slice(0, limit);
      const hasMore = matched.length > limit;
      const nextSeq = hasMore ? batch[batch.length - 1]!.seq : entry.headSeq;
      return {
        resultType: "complete",
        events: batch.map((b) => ({ ...b.occurrence })),
        cursor: formatCursor(nextSeq),
        truncated: truncated || ageTruncated,
        hasMore,
        nextPollMs: defaultNextPollMs,
      };
    },

    async openStream(params, sink, signal) {
      const entry = requireEvent(params.name, "push");
      const args = parseArgs(entry, params.arguments);
      if (streams.size >= maxConcurrentStreams) {
        throw new McpError(
          ERROR_EVENT_RESOURCE_EXHAUSTED,
          `Maximum concurrent event streams reached (${maxConcurrentStreams})`,
        );
      }
      const heartbeatMs = Math.min(
        maxHeartbeatMs,
        Math.max(minHeartbeatMs, params.heartbeatMs ?? defaultHeartbeatMs),
      );
      const cursor = params.cursor ?? null;
      const { fromSeq, truncated } = resolveCursorPosition(entry, cursor);
      const replay =
        cursor !== null
          ? matchingAfter(entry, args, fromSeq, params.maxAgeMs)
          : { items: [], ageTruncated: false, skippedMaxSeq: fromSeq };
      const initialMatched = replay.items;
      const queueTruncated = initialMatched.length > maxStreamQueueSize;
      const initialQueue = queueTruncated
        ? initialMatched.slice(-maxStreamQueueSize)
        : initialMatched;
      const initialTruncated =
        truncated || replay.ageTruncated || queueTruncated;
      const activeCursorSeq =
        queueTruncated && initialQueue[0]
          ? initialQueue[0].seq - 1
          : replay.ageTruncated
            ? initialQueue[0]
              ? Math.min(initialQueue[0].seq - 1, replay.skippedMaxSeq)
              : entry.headSeq
            : fromSeq;
      const meta = { [META_SUBSCRIPTION_ID]: sink.subscriptionId };

      const sendWithTimeout = (
        method: string,
        payload: Record<string, unknown>,
      ): Promise<void> =>
        new Promise<void>((resolveSend, rejectSend) => {
          const timer = setTimeout(() => {
            rejectSend(
              new McpError(
                ERROR_EVENT_RESOURCE_EXHAUSTED,
                `Event stream delivery timed out after ${streamSendTimeoutMs}ms`,
              ),
            );
          }, streamSendTimeoutMs);
          unrefTimer(timer as unknown as ReturnType<typeof setInterval>);
          sink.send(method, payload).then(
            () => {
              clearTimeout(timer);
              resolveSend();
            },
            (err) => {
              clearTimeout(timer);
              rejectSend(err);
            },
          );
        });

      return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve({ resultType: "complete", _meta: meta });
        };

        const onAbort = () => {
          void subscriber.close();
        };

        const subscriber: StreamSubscriber = {
          id: sink.subscriptionId,
          eventName: params.name,
          args,
          phase: "opening",
          lastSeq: activeCursorSeq,
          enqueuedMaxSeq: entry.headSeq,
          pendingQueue: initialQueue,
          pumping: false,
          heartbeatMs,
          sink,
          pump() {
            if (subscriber.pumping || subscriber.phase !== "active") return;
            subscriber.pumping = true;
            void (async () => {
              try {
                while (
                  subscriber.phase === "active" &&
                  subscriber.pendingQueue.length > 0
                ) {
                  const item = subscriber.pendingQueue.shift()!;
                  await sendWithTimeout("notifications/events/event", {
                    ...item.occurrence,
                    cursor: formatCursor(item.seq),
                    _meta: meta,
                  });
                  if (subscriber.phase !== "active") return;
                  subscriber.lastSeq = item.seq;
                }
              } catch {
                await subscriber.close();
              } finally {
                subscriber.pumping = false;
                if (
                  subscriber.phase === "active" &&
                  subscriber.pendingQueue.length > 0
                ) {
                  subscriber.pump();
                }
              }
            })();
          },
          finish,
          async close(error) {
            if (
              subscriber.phase === "closing" ||
              subscriber.phase === "closed"
            ) {
              return;
            }
            subscriber.phase = "closing";
            signal.removeEventListener("abort", onAbort);
            if (subscriber.timer) {
              clearInterval(subscriber.timer);
              subscriber.timer = undefined;
            }
            subscriber.pendingQueue.length = 0;
            streams.delete(subscriber);
            if (error) {
              await sendWithTimeout("notifications/events/terminated", {
                error,
                _meta: meta,
              }).catch(() => {});
            }
            subscriber.phase = "closed";
            finish();
          },
        };

        if (signal.aborted) {
          subscriber.phase = "closed";
          finish();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
        streams.add(subscriber);

        void (async () => {
          try {
            await sendWithTimeout("notifications/events/active", {
              cursor: formatCursor(activeCursorSeq),
              truncated: initialTruncated,
              heartbeatMs,
              _meta: meta,
            });
            if (subscriber.phase !== "opening" || signal.aborted) return;
            subscriber.phase = "replaying";

            while (subscriber.pendingQueue.length > 0) {
              if (subscriber.phase !== "replaying" || signal.aborted) return;
              const item = subscriber.pendingQueue.shift()!;
              await sendWithTimeout("notifications/events/event", {
                ...item.occurrence,
                cursor: formatCursor(item.seq),
                _meta: meta,
              });
              if (subscriber.phase !== "replaying" || signal.aborted) return;
              subscriber.lastSeq = item.seq;
            }

            if (subscriber.phase !== "replaying" || signal.aborted) return;
            subscriber.phase = "active";

            subscriber.timer = setInterval(() => {
              if (subscriber.phase !== "active") {
                if (subscriber.timer) {
                  clearInterval(subscriber.timer);
                  subscriber.timer = undefined;
                }
                return;
              }
              const current = events.get(params.name);
              const seq =
                current &&
                subscriber.pendingQueue.length === 0 &&
                !subscriber.pumping
                  ? current.headSeq
                  : subscriber.lastSeq;
              subscriber.lastSeq = seq;
              void sendWithTimeout("notifications/events/heartbeat", {
                cursor: formatCursor(seq),
                _meta: meta,
              }).catch(() => {
                void subscriber.close();
              });
            }, heartbeatMs);
            unrefTimer(subscriber.timer);

            if (subscriber.pendingQueue.length > 0) subscriber.pump();
          } catch {
            await subscriber.close();
          }
        })();
      });
    },

    onListChanged(listener) {
      listChangedListeners.add(listener);
      return () => {
        listChangedListeners.delete(listener);
      };
    },

    async close() {
      listChangedListeners.clear();
      await Promise.allSettled([...streams].map((sub) => sub.close()));
      streams.clear();
    },
  };

  return hub;
}

const ServerDiscoverRequestSchema = z.object({
  method: z.literal("server/discover"),
  params: z.object({}).passthrough().optional(),
});

const SubscriptionsListenRequestSchema = z.object({
  method: z.literal("subscriptions/listen"),
  params: z
    .object({
      notifications: z.record(z.string(), z.unknown()).optional(),
    })
    .passthrough()
    .optional(),
});

const EventsListRequestSchema = z.object({
  method: z.literal("events/list"),
  params: z.object({ cursor: z.string().optional() }).optional(),
});

const EventsPollRequestSchema = z.object({
  method: z.literal("events/poll"),
  params: z.object({
    name: z.string(),
    arguments: z.record(z.string(), z.unknown()).optional(),
    cursor: z.string().nullable().optional(),
    maxAgeMs: z.number().int().nonnegative().optional(),
    maxEvents: z.number().int().positive().optional(),
  }),
});

const EventsStreamRequestSchema = z.object({
  method: z.literal("events/stream"),
  params: z.object({
    name: z.string(),
    arguments: z.record(z.string(), z.unknown()).optional(),
    cursor: z.string().nullable().optional(),
    maxAgeMs: z.number().int().nonnegative().optional(),
    heartbeatMs: z.number().int().positive().optional(),
  }),
});

/**
 * Register SEP-3415 `events/list`, `events/poll`, and `events/stream` handlers
 * on any `McpServer` and advertise the Events extension capability.
 */
export function registerEventsExtension(
  server: McpServer,
  hub: EventHub,
): void {
  server.server.registerCapabilities({
    extensions: {
      [EVENTS_EXTENSION_ID]: { listChanged: hub.listChanged },
    },
  } as unknown as ServerCapabilities);

  let modernNegotiated = false;
  const activeListeners = new Set<symbol>();
  const MAX_LISTEN_STREAMS = 32;
  const LISTEN_ACK_TIMEOUT_MS = 10_000;
  const origConnect = server.server.connect.bind(server.server);
  server.server.connect = async (transport) => {
    modernNegotiated = false;
    const origSend = transport.send.bind(transport);
    transport.send = async (message, options) => {
      if (
        modernNegotiated &&
        typeof message === "object" &&
        message !== null &&
        "result" in message &&
        typeof message.result === "object" &&
        message.result !== null &&
        !("resultType" in message.result)
      ) {
        const res = message.result as Record<string, unknown>;
        const isCatalogList =
          "tools" in res ||
          "resources" in res ||
          "resourceTemplates" in res ||
          "prompts" in res;
        return origSend(
          {
            ...message,
            result: {
              resultType: "complete",
              ...(isCatalogList
                ? { ttlMs: 300_000, cacheScope: "private" }
                : {}),
              ...res,
            },
          },
          options,
        );
      }
      return origSend(message, options);
    };
    return origConnect(transport);
  };

  server.server.setRequestHandler(ServerDiscoverRequestSchema, async () => {
    modernNegotiated = true;
    const internal = server.server as unknown as {
      _serverInfo?: { name: string; version: string; title?: string };
      _instructions?: string;
      _capabilities?: Record<string, unknown>;
      getCapabilities?: () => Record<string, unknown>;
    };
    return {
      resultType: "complete",
      supportedVersions: ["2026-07-28"],
      ttlMs: 3_600_000,
      cacheScope: "private",
      capabilities:
        internal.getCapabilities?.() ?? internal._capabilities ?? {},
      ...(internal._instructions
        ? { instructions: internal._instructions }
        : {}),
      ...(internal._serverInfo
        ? {
            _meta: {
              "io.modelcontextprotocol/serverInfo": internal._serverInfo,
            },
          }
        : {}),
    };
  });

  server.server.setRequestHandler(
    SubscriptionsListenRequestSchema,
    async (req, extra) => {
      if (activeListeners.size >= MAX_LISTEN_STREAMS) {
        throw new McpError(
          ERROR_EVENT_RESOURCE_EXHAUSTED,
          `Maximum concurrent subscription listeners reached (${MAX_LISTEN_STREAMS})`,
        );
      }
      const token = Symbol("listen");
      activeListeners.add(token);
      const requested = req.params?.notifications ?? {};
      const watchEventsListChanged =
        hub.listChanged && requested.eventsListChanged === true;
      const honored: Record<string, unknown> = watchEventsListChanged
        ? { eventsListChanged: true }
        : {};
      const meta = { [META_SUBSCRIPTION_ID]: extra.requestId };
      let unsubscribeListChanged: (() => void) | undefined;
      try {
        await new Promise<void>((resolveAck, rejectAck) => {
          if (extra.signal.aborted) {
            rejectAck(new Error("Subscription cancelled"));
            return;
          }
          const onAbortAck = () => {
            clearTimeout(timer);
            rejectAck(new Error("Subscription cancelled"));
          };
          const timer = setTimeout(() => {
            extra.signal.removeEventListener("abort", onAbortAck);
            rejectAck(
              new McpError(
                ERROR_EVENT_RESOURCE_EXHAUSTED,
                `Subscription acknowledgement timed out after ${LISTEN_ACK_TIMEOUT_MS}ms`,
              ),
            );
          }, LISTEN_ACK_TIMEOUT_MS);
          unrefTimer(timer as unknown as ReturnType<typeof setInterval>);
          extra.signal.addEventListener("abort", onAbortAck, { once: true });
          extra
            .sendNotification({
              method: "notifications/subscriptions/acknowledged",
              params: { notifications: honored, _meta: meta },
            } as never)
            .then(
              () => {
                clearTimeout(timer);
                extra.signal.removeEventListener("abort", onAbortAck);
                resolveAck();
              },
              (err) => {
                clearTimeout(timer);
                extra.signal.removeEventListener("abort", onAbortAck);
                rejectAck(err);
              },
            );
        });

        await new Promise<void>((resolve) => {
          const done = () => {
            extra.signal.removeEventListener("abort", done);
            resolve();
          };
          if (extra.signal.aborted) {
            resolve();
            return;
          }
          if (watchEventsListChanged) {
            unsubscribeListChanged = hub.onListChanged(() => {
              void extra
                .sendNotification({
                  method: "notifications/events/list_changed",
                  params: { _meta: meta },
                } as never)
                .catch(done);
            });
          }
          extra.signal.addEventListener("abort", done, { once: true });
        });
      } catch {
        if (extra.signal.aborted) {
          return { resultType: "complete", _meta: meta };
        }
        throw new McpError(
          ERROR_EVENT_RESOURCE_EXHAUSTED,
          "Failed to acknowledge subscription listener",
        );
      } finally {
        unsubscribeListChanged?.();
        activeListeners.delete(token);
      }
      return { resultType: "complete", _meta: meta };
    },
  );

  server.server.setRequestHandler(EventsListRequestSchema, async (req) =>
    hub.list(req.params?.cursor),
  );

  server.server.setRequestHandler(EventsPollRequestSchema, async (req) =>
    hub.poll(req.params),
  );

  server.server.setRequestHandler(
    EventsStreamRequestSchema,
    async (req, extra) =>
      hub.openStream(
        req.params,
        {
          subscriptionId: extra.requestId,
          send: async (method, params) => {
            await extra.sendNotification({ method, params } as never);
          },
        },
        extra.signal,
      ),
  );
}
