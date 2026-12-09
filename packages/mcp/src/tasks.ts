import { z } from "zod";
import {
  McpServer,
  MissingRequiredClientCapabilityError,
  ProtocolError,
  ProtocolErrorCode,
  type CallToolResult,
  type ClientCapabilities,
  type JSONRPCRequest,
  type Result,
  type ServerContext,
} from "@modelcontextprotocol/server";

/** Extension identifier for MCP Tasks (SEP-2663). */
export const TASKS_EXTENSION_ID = "io.modelcontextprotocol/tasks";

/** Task lifecycle status per the 2026-07-28 Tasks extension. */
export type TaskStatus =
  | "working"
  | "input_required"
  | "completed"
  | "failed"
  | "cancelled";

/** Allowed task lifecycle transitions. Terminal states cannot transition. */
export const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  working: ["working", "input_required", "completed", "failed", "cancelled"],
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
};

/** Return true when a task status is terminal (`completed`, `failed`, or `cancelled`). */
export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TASK_TRANSITIONS[status].length === 0;
}

/** Task payload defined by the 2026-07-28 Tasks extension. */
export interface Task {
  taskId: string;
  status: TaskStatus;
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
}

/** JSON-RPC error carried by a failed task. */
export interface TaskJsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface WorkingTask extends Task {
  status: "working";
}

export interface InputRequiredTask extends Task {
  status: "input_required";
  inputRequests: Record<string, unknown>;
}

export interface CompletedTask extends Task {
  status: "completed";
  result: CallToolResult;
}

export interface FailedTask extends Task {
  status: "failed";
  error: TaskJsonRpcError;
}

export interface CancelledTask extends Task {
  status: "cancelled";
}

/** The status-specific response shape returned by `tasks/get`. */
export type DetailedTask =
  | WorkingTask
  | InputRequiredTask
  | CompletedTask
  | FailedTask
  | CancelledTask;

/** Model-facing result that creates a task instead of completing a call. */
export type CreateTaskResult = Task & { resultType: "task" };

/** Configuration for `createTaskStore`. */
export interface TaskStoreOptions {
  /** Default TTL in ms when the caller omits `ttlMs`. Defaults to `300_000`. */
  defaultTtlMs?: number;
  /** Minimum finite TTL in ms. Defaults to `1_000`. */
  minTtlMs?: number;
  /** Maximum finite TTL in ms. Defaults to `3_600_000`. */
  maxTtlMs?: number;
  /** Default suggested poll interval in ms. Defaults to `1_000`. */
  defaultPollIntervalMs?: number;
  /** Maximum simultaneous active (non-terminal) tasks. Defaults to `64`. */
  maxActiveTasks?: number;
  /** Page size for `listTasks`. Defaults to `64`. */
  pageSize?: number;
}

/** Options accepted by `ManagedTaskStore.createTask`. */
export interface CreateTaskOptions {
  ttlMs?: number | null;
  pollIntervalMs?: number;
}

interface PendingInput {
  remaining: Record<string, unknown>;
  collected: Record<string, unknown>;
  resolve: (responses: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

type TaskEntryState =
  | { status: "working" }
  | { status: "input_required"; pendingInput: PendingInput }
  | { status: "completed"; result: CallToolResult }
  | { status: "failed"; error: TaskJsonRpcError }
  | { status: "cancelled" };

interface StoredTask {
  taskId: string;
  sessionId?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
  statusMessage?: string;
  state: TaskEntryState;
  controller: AbortController;
  issuedInputKeys: Set<string>;
  timer?: ReturnType<typeof setTimeout>;
}

/** Task store that owns the explicit lifecycle state machine, TTL expiry, session isolation, abort propagation, and input updates. */
export interface ManagedTaskStore {
  /** Create a task in the `working` state and start its TTL timer. */
  createTask(options?: CreateTaskOptions, sessionId?: string): Promise<Task>;
  /** Return the status-specific task shape, or `null` when the task is unknown to the session. */
  getTask(taskId: string, sessionId?: string): Promise<DetailedTask | null>;
  /** Apply a status-only transition (`working` or `cancelled`). */
  updateTaskStatus(
    taskId: string,
    status: TaskStatus,
    statusMessage?: string,
    sessionId?: string,
  ): Promise<void>;
  /** Finish a task with a `CallToolResult`, including `isError: true` results. */
  completeTask(
    taskId: string,
    result: CallToolResult,
    statusMessage?: string,
    sessionId?: string,
  ): Promise<void>;
  /** Finish a task with a JSON-RPC error. */
  failTask(
    taskId: string,
    error: TaskJsonRpcError,
    statusMessage?: string,
    sessionId?: string,
  ): Promise<void>;
  /** Page through tasks visible to a session. */
  listTasks(
    cursor?: string,
    sessionId?: string,
  ): Promise<{ tasks: DetailedTask[]; nextCursor?: string }>;
  /** Return the AbortSignal for a task, aborted on cancellation or expiry. */
  getSignal(taskId: string): AbortSignal | undefined;
  /** Return outstanding input requests while a task is `input_required`. */
  getInputRequests(
    taskId: string,
    sessionId?: string,
  ): Record<string, unknown> | undefined;
  /** Move a task to `input_required` and resolve once every request key is answered. */
  requestInput(
    taskId: string,
    requests: Record<string, unknown>,
    statusMessage?: string,
    sessionId?: string,
  ): Promise<Record<string, unknown>>;
  /** Accept partial or repeated input responses, ignoring keys that are no longer outstanding. */
  submitInput(
    taskId: string,
    responses: Record<string, unknown>,
    sessionId?: string,
  ): void;
  /** Cancel a non-terminal task, abort its signal, and reject pending input. */
  cancelTask(
    taskId: string,
    reason?: string,
    sessionId?: string,
  ): Promise<DetailedTask>;
  /** Reserve an execution slot against `maxActiveTasks` for synchronous tool runs and return its release callback. */
  acquireSlot(): () => void;
  /** Dispose timers and abort active tasks without leaving unhandled rejections. */
  cleanup(): void;
}

function now(): string {
  return new Date().toISOString();
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  const candidate: unknown = timer;
  if (
    typeof candidate === "object" &&
    candidate !== null &&
    "unref" in candidate &&
    typeof candidate.unref === "function"
  ) {
    (candidate as { unref: () => void }).unref();
  }
}

function assertTransition(from: TaskStatus, to: TaskStatus): void {
  if (!TASK_TRANSITIONS[from].includes(to)) {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      `Invalid task status transition: ${from} -> ${to}`,
    );
  }
}

function taskFields(entry: StoredTask): Omit<Task, "status"> {
  return {
    taskId: entry.taskId,
    ...(entry.statusMessage === undefined
      ? {}
      : { statusMessage: entry.statusMessage }),
    createdAt: entry.createdAt,
    lastUpdatedAt: entry.lastUpdatedAt,
    ttlMs: entry.ttlMs,
    ...(entry.pollIntervalMs === undefined
      ? {}
      : { pollIntervalMs: entry.pollIntervalMs }),
  };
}

function toDetailedTask(entry: StoredTask): DetailedTask {
  const base = taskFields(entry);
  switch (entry.state.status) {
    case "working":
      return { ...base, status: "working" };
    case "input_required":
      return {
        ...base,
        status: "input_required",
        inputRequests: { ...entry.state.pendingInput.remaining },
      };
    case "completed":
      return { ...base, status: "completed", result: entry.state.result };
    case "failed":
      return { ...base, status: "failed", error: entry.state.error };
    case "cancelled":
      return { ...base, status: "cancelled" };
  }
}

/**
 * Create an in-memory task store backed by an explicit state machine with
 * bounded concurrency, TTL expiry, cooperative cancellation, and input
 * resume support.
 */
export function createTaskStore(
  options: TaskStoreOptions = {},
): ManagedTaskStore {
  const defaultTtlMs = options.defaultTtlMs ?? 300_000;
  const minTtlMs = options.minTtlMs ?? 1_000;
  const maxTtlMs = options.maxTtlMs ?? 3_600_000;
  const defaultPollIntervalMs = options.defaultPollIntervalMs ?? 1_000;
  const maxActiveTasks = options.maxActiveTasks ?? 64;
  const pageSize = options.pageSize ?? 64;

  const entries = new Map<string, StoredTask>();

  const clampTtl = (ttl: number | null | undefined): number | null => {
    if (ttl === null) return null;
    if (ttl === undefined) return defaultTtlMs;
    if (!Number.isFinite(ttl) || ttl <= 0) return minTtlMs;
    return Math.min(maxTtlMs, Math.max(minTtlMs, Math.trunc(ttl)));
  };

  const matchesSession = (entry: StoredTask, sessionId?: string): boolean =>
    entry.sessionId === sessionId;

  const requireEntry = (taskId: string, sessionId?: string): StoredTask => {
    const entry = entries.get(taskId);
    if (entry === undefined || !matchesSession(entry, sessionId)) {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `Task not found: ${taskId}`,
      );
    }
    return entry;
  };

  let synchronousSlots = 0;

  const activeCount = (): number => {
    let count = synchronousSlots;
    for (const entry of entries.values()) {
      if (!isTerminalTaskStatus(entry.state.status)) count += 1;
    }
    return count;
  };

  const expire = (entry: StoredTask): void => {
    if (!isTerminalTaskStatus(entry.state.status)) {
      if (entry.state.status === "input_required") {
        entry.state.pendingInput.reject(new Error("Task expired"));
      }
      entry.state = { status: "cancelled" };
      entry.lastUpdatedAt = now();
    }
    entry.controller.abort(new Error("Task expired"));
  };

  const scheduleExpiry = (entry: StoredTask): void => {
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.timer = undefined;
    if (entry.ttlMs === null) return;
    const timer = setTimeout(() => {
      entry.timer = undefined;
      expire(entry);
      entries.delete(entry.taskId);
    }, entry.ttlMs);
    unrefTimer(timer);
    entry.timer = timer;
  };

  const applyStatusMessage = (
    entry: StoredTask,
    statusMessage?: string,
  ): void => {
    if (statusMessage !== undefined) entry.statusMessage = statusMessage;
  };

  const transition = (
    entry: StoredTask,
    next: TaskEntryState,
    statusMessage?: string,
  ): void => {
    assertTransition(entry.state.status, next.status);
    applyStatusMessage(entry, statusMessage);
    if (
      isTerminalTaskStatus(next.status) &&
      entry.state.status === "input_required"
    ) {
      entry.state.pendingInput.reject(
        new Error(entry.statusMessage ?? `Task transitioned to ${next.status}`),
      );
    }
    entry.state = next;
    entry.lastUpdatedAt = now();
    if (next.status === "cancelled") {
      entry.controller.abort(
        new Error(entry.statusMessage ?? "Task cancelled"),
      );
    }
    if (isTerminalTaskStatus(next.status)) scheduleExpiry(entry);
  };

  return {
    async createTask(
      taskOptions: CreateTaskOptions = {},
      sessionId?: string,
    ): Promise<Task> {
      if (activeCount() >= maxActiveTasks) {
        throw new ProtocolError(
          ProtocolErrorCode.InternalError,
          `Active task limit reached (${maxActiveTasks})`,
        );
      }
      const timestamp = now();
      const entry: StoredTask = {
        taskId: crypto.randomUUID(),
        sessionId,
        createdAt: timestamp,
        lastUpdatedAt: timestamp,
        ttlMs: clampTtl(taskOptions.ttlMs),
        pollIntervalMs: taskOptions.pollIntervalMs ?? defaultPollIntervalMs,
        state: { status: "working" },
        controller: new AbortController(),
        issuedInputKeys: new Set(),
      };
      entries.set(entry.taskId, entry);
      scheduleExpiry(entry);
      return { ...taskFields(entry), status: "working" };
    },

    async getTask(
      taskId: string,
      sessionId?: string,
    ): Promise<DetailedTask | null> {
      const entry = entries.get(taskId);
      if (entry === undefined || !matchesSession(entry, sessionId)) return null;
      return toDetailedTask(entry);
    },

    async updateTaskStatus(
      taskId: string,
      status: TaskStatus,
      statusMessage?: string,
      sessionId?: string,
    ): Promise<void> {
      const entry = requireEntry(taskId, sessionId);
      switch (status) {
        case "working":
          if (entry.state.status === "input_required") {
            throw new ProtocolError(
              ProtocolErrorCode.InvalidParams,
              `Use submitInput to resume task ${taskId} from input_required`,
            );
          }
          transition(entry, { status }, statusMessage);
          return;
        case "cancelled":
          transition(entry, { status }, statusMessage);
          return;
        case "input_required":
          if (entry.state.status === "input_required") return;
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            `Use requestInput to move task ${taskId} to input_required`,
          );
        case "completed":
        case "failed":
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            `Use ${status === "completed" ? "completeTask" : "failTask"} to finish task ${taskId}`,
          );
      }
    },

    async completeTask(
      taskId: string,
      result: CallToolResult,
      statusMessage?: string,
      sessionId?: string,
    ): Promise<void> {
      const entry = requireEntry(taskId, sessionId);
      transition(entry, { status: "completed", result }, statusMessage);
    },

    async failTask(
      taskId: string,
      error: TaskJsonRpcError,
      statusMessage?: string,
      sessionId?: string,
    ): Promise<void> {
      const entry = requireEntry(taskId, sessionId);
      transition(entry, { status: "failed", error }, statusMessage);
    },

    async listTasks(
      cursor?: string,
      sessionId?: string,
    ): Promise<{ tasks: DetailedTask[]; nextCursor?: string }> {
      const ids = [...entries.values()]
        .filter((entry) => matchesSession(entry, sessionId))
        .map((entry) => entry.taskId);
      let start = 0;
      if (cursor !== undefined) {
        const index = ids.indexOf(cursor);
        if (index === -1) {
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            `Invalid cursor: ${cursor}`,
          );
        }
        start = index + 1;
      }
      const pageIds = ids.slice(start, start + pageSize);
      const tasks = pageIds.map((id) =>
        toDetailedTask(requireEntry(id, sessionId)),
      );
      const lastId = pageIds[pageIds.length - 1];
      const nextCursor =
        lastId !== undefined && start + pageSize < ids.length
          ? lastId
          : undefined;
      return {
        tasks,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      };
    },

    getSignal(taskId: string): AbortSignal | undefined {
      return entries.get(taskId)?.controller.signal;
    },

    getInputRequests(
      taskId: string,
      sessionId?: string,
    ): Record<string, unknown> | undefined {
      const entry = entries.get(taskId);
      if (
        entry === undefined ||
        !matchesSession(entry, sessionId) ||
        entry.state.status !== "input_required"
      ) {
        return undefined;
      }
      return { ...entry.state.pendingInput.remaining };
    },

    requestInput(
      taskId: string,
      requests: Record<string, unknown>,
      statusMessage?: string,
      sessionId?: string,
    ): Promise<Record<string, unknown>> {
      try {
        const entry = requireEntry(taskId, sessionId);
        if (entry.state.status === "input_required") {
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            `Task ${taskId} already has pending input requests`,
          );
        }
        assertTransition(entry.state.status, "input_required");
        const keys = Object.keys(requests);
        if (keys.length === 0) return Promise.resolve({});
        for (const key of keys) {
          if (entry.issuedInputKeys.has(key)) {
            throw new ProtocolError(
              ProtocolErrorCode.InvalidParams,
              `Duplicate input request key "${key}" for task ${taskId}`,
            );
          }
        }
        for (const key of keys) entry.issuedInputKeys.add(key);
        let resolvePending: (
          responses: Record<string, unknown>,
        ) => void = () => {};
        let rejectPending: (error: Error) => void = () => {};
        const pending = new Promise<Record<string, unknown>>(
          (resolve, reject) => {
            resolvePending = resolve;
            rejectPending = reject;
          },
        );
        pending.catch(() => {});
        applyStatusMessage(entry, statusMessage);
        entry.state = {
          status: "input_required",
          pendingInput: {
            remaining: { ...requests },
            collected: {},
            resolve: resolvePending,
            reject: rejectPending,
          },
        };
        entry.lastUpdatedAt = now();
        return pending;
      } catch (error) {
        const rejected = Promise.reject(error);
        rejected.catch(() => {});
        return rejected;
      }
    },

    submitInput(
      taskId: string,
      responses: Record<string, unknown>,
      sessionId?: string,
    ): void {
      const entry = requireEntry(taskId, sessionId);
      if (entry.state.status !== "input_required") return;
      const pending = entry.state.pendingInput;
      let matched = false;
      for (const key of Object.keys(pending.remaining)) {
        if (Object.prototype.hasOwnProperty.call(responses, key)) {
          pending.collected[key] = responses[key];
          delete pending.remaining[key];
          matched = true;
        }
      }
      if (!matched) return;
      entry.lastUpdatedAt = now();
      if (Object.keys(pending.remaining).length > 0) return;
      transition(entry, { status: "working" });
      pending.resolve({ ...pending.collected });
    },

    async cancelTask(
      taskId: string,
      reason?: string,
      sessionId?: string,
    ): Promise<DetailedTask> {
      const entry = requireEntry(taskId, sessionId);
      transition(entry, { status: "cancelled" }, reason ?? "Task cancelled");
      return toDetailedTask(entry);
    },

    acquireSlot(): () => void {
      if (activeCount() >= maxActiveTasks) {
        throw new ProtocolError(
          ProtocolErrorCode.InternalError,
          `Active task limit reached (${maxActiveTasks})`,
        );
      }
      synchronousSlots += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        synchronousSlots = Math.max(0, synchronousSlots - 1);
      };
    },

    cleanup(): void {
      for (const entry of entries.values()) {
        if (entry.timer !== undefined) clearTimeout(entry.timer);
        entry.timer = undefined;
        if (entry.state.status === "input_required") {
          entry.state.pendingInput.reject(new Error("Task store closed"));
        }
        if (!isTerminalTaskStatus(entry.state.status)) {
          entry.controller.abort(new Error("Task store closed"));
        }
      }
      entries.clear();
    },
  };
}

/** Context passed to a background task runner. */
export interface TaskExecutionContext {
  taskId: string;
  signal: AbortSignal;
  updateStatus: (statusMessage: string) => Promise<void>;
  requestInput: (
    requests: Record<string, unknown>,
    statusMessage?: string,
  ) => Promise<Record<string, unknown>>;
}

type TaskToolInputSchema =
  | Record<string, z.ZodType>
  | z.ZodObject<z.ZodRawShape>;

/** Options for `registerTaskTool`. */
export interface RegisterTaskToolOptions<
  TShape extends TaskToolInputSchema | undefined = undefined,
> {
  title?: string;
  description?: string;
  inputSchema?: TShape;
  taskSupport?: "optional" | "required";
  ttlMs?: number | null;
  pollIntervalMs?: number;
  taskStore?: ManagedTaskStore;
}

type TaskToolArguments<TShape> = TShape extends z.ZodType
  ? z.output<TShape>
  : TShape extends Record<string, z.ZodType>
    ? { [K in keyof TShape]: z.output<TShape[K]> }
    : Record<string, never>;

function normalizeInputSchema(
  schema: TaskToolInputSchema | undefined,
): z.ZodObject<z.ZodRawShape> | undefined {
  if (schema === undefined) return undefined;
  return schema instanceof z.ZodObject ? schema : z.object(schema);
}

interface RegisteredTaskTool {
  name: string;
  taskSupport: "optional" | "required";
  ttlMs?: number | null;
  pollIntervalMs?: number;
  inputSchema?: z.ZodObject<z.ZodRawShape>;
  run: (
    args: unknown,
    context: TaskExecutionContext,
  ) => Promise<CallToolResult>;
}

interface ServerTasksBinding {
  store: ManagedTaskStore;
  tools: Map<string, RegisteredTaskTool>;
  handlersInstalled: boolean;
  middlewareInstalled: boolean;
}

const serverTasksBindings = new WeakMap<McpServer, ServerTasksBinding>();

const CLIENT_CAPABILITIES_META_KEY =
  "io.modelcontextprotocol/clientCapabilities";

const TasksGetParams = z.object({ taskId: z.string() });
const TasksUpdateParams = z.object({ taskId: z.string() });
const TasksCancelParams = z.object({ taskId: z.string() });
const ToolCallParams = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

type TasksRequestNext = (
  request: JSONRPCRequest,
  ctx: ServerContext,
) => Promise<Result>;

type TasksMiddleware = (
  request: JSONRPCRequest,
  ctx: ServerContext,
  next: TasksRequestNext,
) => Promise<Result>;

function isClientCapabilities(value: unknown): value is ClientCapabilities {
  return typeof value === "object" && value !== null;
}

function readEnvelopeCapabilities(
  envelope: object,
): ClientCapabilities | undefined {
  const value = (envelope as Record<string, unknown>)[
    CLIENT_CAPABILITIES_META_KEY
  ];
  return isClientCapabilities(value) ? value : undefined;
}

function clientCapabilitiesFor(
  server: McpServer,
  ctx: ServerContext,
): ClientCapabilities | undefined {
  if (ctx.mcpReq.envelope !== undefined) {
    return readEnvelopeCapabilities(ctx.mcpReq.envelope);
  }
  return server.server.getClientCapabilities();
}

function supportsTasks(server: McpServer, ctx: ServerContext): boolean {
  return (
    clientCapabilitiesFor(server, ctx)?.extensions?.[TASKS_EXTENSION_ID] !==
    undefined
  );
}

function missingTasksCapability(): MissingRequiredClientCapabilityError {
  return new MissingRequiredClientCapabilityError({
    requiredCapabilities: { extensions: { [TASKS_EXTENSION_ID]: {} } },
  });
}

function requireTasksCapability(server: McpServer, ctx: ServerContext): void {
  if (!supportsTasks(server, ctx)) throw missingTasksCapability();
}

/**
 * Build the `tasks/get`, `tasks/update`, and `tasks/cancel` handlers. The SDK
 * lifts `inputResponses` out of request params, so `tasks/update` reads them
 * from `ctx.mcpReq.inputResponses`.
 */
function createTasksRequestHandlers(
  server: McpServer,
  store: ManagedTaskStore,
) {
  return {
    async get(params: { taskId: string }, ctx: ServerContext): Promise<Result> {
      requireTasksCapability(server, ctx);
      const task = await store.getTask(params.taskId, ctx.sessionId);
      if (task === null) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          `Task not found: ${params.taskId}`,
        );
      }
      return { ...task };
    },
    async update(
      params: { taskId: string },
      ctx: ServerContext,
    ): Promise<Result> {
      requireTasksCapability(server, ctx);
      const task = await store.getTask(params.taskId, ctx.sessionId);
      if (task === null) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          `Task not found: ${params.taskId}`,
        );
      }
      if (task.status === "input_required") {
        store.submitInput(
          params.taskId,
          ctx.mcpReq.inputResponses ?? {},
          ctx.sessionId,
        );
      }
      return {};
    },
    async cancel(
      params: { taskId: string },
      ctx: ServerContext,
    ): Promise<Result> {
      requireTasksCapability(server, ctx);
      const task = await store.getTask(params.taskId, ctx.sessionId);
      if (task === null) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          `Task not found: ${params.taskId}`,
        );
      }
      if (!isTerminalTaskStatus(task.status)) {
        await store.cancelTask(params.taskId, undefined, ctx.sessionId);
      }
      return {};
    },
  };
}

function startTaskRun(
  store: ManagedTaskStore,
  tool: RegisteredTaskTool,
  task: Task,
  args: unknown,
  sessionId: string | undefined,
): void {
  const signal = store.getSignal(task.taskId) ?? new AbortController().signal;
  const context: TaskExecutionContext = {
    taskId: task.taskId,
    signal,
    updateStatus: (statusMessage) =>
      store.updateTaskStatus(task.taskId, "working", statusMessage, sessionId),
    requestInput: (requests, statusMessage) =>
      store.requestInput(task.taskId, requests, statusMessage, sessionId),
  };
  void (async () => {
    let result: CallToolResult;
    try {
      result = await tool.run(args, context);
    } catch (error) {
      await settleTaskFailure(
        store,
        task.taskId,
        sessionId,
        error,
        signal.aborted,
      );
      return;
    }
    const current = await store.getTask(task.taskId, sessionId);
    if (current === null || isTerminalTaskStatus(current.status)) return;
    await store
      .completeTask(task.taskId, result, undefined, sessionId)
      .catch(() => {});
  })();
}

async function settleTaskFailure(
  store: ManagedTaskStore,
  taskId: string,
  sessionId: string | undefined,
  error: unknown,
  aborted: boolean,
): Promise<void> {
  const current = await store.getTask(taskId, sessionId);
  if (current === null || isTerminalTaskStatus(current.status)) return;
  if (aborted) {
    await store.cancelTask(taskId, "Task cancelled", sessionId).catch(() => {});
    return;
  }
  if (error instanceof ProtocolError) {
    await store
      .failTask(
        taskId,
        {
          code: error.code,
          message: error.message,
          ...(error.data === undefined ? {} : { data: error.data }),
        },
        error.message,
        sessionId,
      )
      .catch(() => {});
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  await store
    .failTask(
      taskId,
      { code: ProtocolErrorCode.InternalError, message },
      message,
      sessionId,
    )
    .catch(() => {});
}

async function parseTaskArguments(
  schema: z.ZodObject<z.ZodRawShape> | undefined,
  args: Record<string, unknown> | undefined,
): Promise<{ ok: true; value: unknown } | { ok: false; message: string }> {
  if (schema === undefined) return { ok: true, value: args ?? {} };
  const parsed = await schema.safeParseAsync(args ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues.map((issue) => issue.message).join(", "),
    };
  }
  return { ok: true, value: parsed.data };
}

function createTasksMiddleware(
  server: McpServer,
  binding: ServerTasksBinding,
): TasksMiddleware {
  return async (request, ctx, next) => {
    const call = ToolCallParams.safeParse(request.params ?? {});
    if (!call.success) return next(request, ctx);
    const tool = binding.tools.get(call.data.name);
    if (tool === undefined) return next(request, ctx);
    if (!supportsTasks(server, ctx)) {
      if (tool.taskSupport === "required") throw missingTasksCapability();
      const release = binding.store.acquireSlot();
      try {
        return await next(request, ctx);
      } finally {
        release();
      }
    }
    const parsed = await parseTaskArguments(
      tool.inputSchema,
      call.data.arguments,
    );
    if (!parsed.ok) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Input validation error: Invalid arguments for tool ${tool.name}: ${parsed.message}`,
          },
        ],
      };
    }
    const task = await binding.store.createTask(
      { ttlMs: tool.ttlMs, pollIntervalMs: tool.pollIntervalMs },
      ctx.sessionId,
    );
    startTaskRun(binding.store, tool, task, parsed.value, ctx.sessionId);
    return { resultType: "task", ...task };
  };
}

function ensureBinding(
  server: McpServer,
  store: ManagedTaskStore,
): ServerTasksBinding {
  const existing = serverTasksBindings.get(server);
  if (existing !== undefined) {
    if (existing.store !== store) {
      throw new Error("MCP server is already bound to a different task store");
    }
    return existing;
  }
  const binding: ServerTasksBinding = {
    store,
    tools: new Map(),
    handlersInstalled: false,
    middlewareInstalled: false,
  };
  serverTasksBindings.set(server, binding);
  return binding;
}

interface ServerWithUse {
  use?: (method: string, middleware: TasksMiddleware) => void;
}

interface ServerWithRequestHandlers {
  _requestHandlers?: Map<
    string,
    (request: JSONRPCRequest, ctx: ServerContext) => Promise<Result>
  >;
}

function installToolCallMiddleware(
  server: McpServer,
  binding: ServerTasksBinding,
): void {
  if (binding.middlewareInstalled) return;
  const middleware = createTasksMiddleware(server, binding);
  const withUse = server.server as unknown as ServerWithUse;
  if (typeof withUse.use === "function") {
    withUse.use("tools/call", middleware);
    binding.middlewareInstalled = true;
    return;
  }
  const handlers = (server.server as unknown as ServerWithRequestHandlers)
    ._requestHandlers;
  const existing = handlers?.get("tools/call");
  if (handlers === undefined || existing === undefined) return;
  handlers.set("tools/call", (request, ctx) =>
    middleware(request, ctx, existing),
  );
  binding.middlewareInstalled = true;
}

function installTasksHandlers(
  server: McpServer,
  binding: ServerTasksBinding,
): void {
  if (binding.handlersInstalled) return;
  if (
    server.server.getCapabilities().extensions?.[TASKS_EXTENSION_ID] ===
    undefined
  ) {
    server.server.registerCapabilities({
      extensions: { [TASKS_EXTENSION_ID]: {} },
    });
  }
  const handlers = createTasksRequestHandlers(server, binding.store);
  server.server.setRequestHandler(
    "tasks/get",
    { params: TasksGetParams },
    handlers.get,
  );
  server.server.setRequestHandler(
    "tasks/update",
    { params: TasksUpdateParams },
    handlers.update,
  );
  server.server.setRequestHandler(
    "tasks/cancel",
    { params: TasksCancelParams },
    handlers.cancel,
  );
  binding.handlersInstalled = true;
}

/** Advertise the Tasks capability and register its `tasks/*` handlers on a server. */
export function registerTasksExtension(
  server: McpServer,
  taskStore: ManagedTaskStore,
): void {
  const binding = ensureBinding(server, taskStore);
  installTasksHandlers(server, binding);
}

/**
 * Register a task-capable tool. Calls run as durable tasks when the client
 * advertises the Tasks extension, and run synchronously otherwise unless
 * `taskSupport` is `"required"`.
 */
export function registerTaskTool<
  TShape extends TaskToolInputSchema | undefined = undefined,
>(
  server: McpServer,
  name: string,
  options: RegisterTaskToolOptions<TShape>,
  run: (
    args: TaskToolArguments<TShape>,
    context: TaskExecutionContext,
  ) => Promise<CallToolResult>,
): void {
  const {
    title,
    description,
    inputSchema,
    taskSupport = "optional",
    ttlMs,
    pollIntervalMs,
    taskStore,
  } = options;
  const store =
    taskStore ?? serverTasksBindings.get(server)?.store ?? createTaskStore();
  const binding = ensureBinding(server, store);
  installTasksHandlers(server, binding);

  const zodSchema = normalizeInputSchema(inputSchema);

  const invoke = (
    args: unknown,
    context: TaskExecutionContext,
  ): Promise<CallToolResult> => run(args as TaskToolArguments<TShape>, context);

  binding.tools.set(name, {
    name,
    taskSupport,
    ttlMs,
    pollIntervalMs,
    inputSchema: zodSchema,
    run: invoke,
  });

  const config = {
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
  };
  if (zodSchema === undefined) {
    server.registerTool(name, config, async (ctx: ServerContext) =>
      invoke(undefined, createSynchronousContext(ctx)),
    );
  } else {
    server.registerTool(
      name,
      { ...config, inputSchema: zodSchema },
      async (args: unknown, ctx: ServerContext) =>
        invoke(args, createSynchronousContext(ctx)),
    );
  }
  installToolCallMiddleware(server, binding);
}

function createSynchronousContext(ctx: ServerContext): TaskExecutionContext {
  return {
    taskId: "",
    signal: ctx.mcpReq.signal,
    updateStatus: async () => {},
    requestInput: async () => {
      throw new ProtocolError(
        ProtocolErrorCode.InternalError,
        "requestInput is only available for task-backed tool calls",
      );
    },
  };
}
