import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type {
  CreateTaskOptions,
  TaskStore,
} from "@modelcontextprotocol/sdk/experimental/tasks";
import {
  ErrorCode,
  McpError,
  type CallToolResult,
  type Request,
  type RequestId,
  type Result,
  type Task,
  type TaskStatus,
} from "@modelcontextprotocol/sdk/types.js";

/** Extension identifier for SEP-2663 MCP Tasks. */
export const TASKS_EXTENSION_ID = "io.modelcontextprotocol/tasks";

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

/** Configuration for `createTaskStore`. */
export interface TaskStoreOptions {
  /** Default TTL in ms when the requestor omits `ttl`. Defaults to `300_000`. */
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

interface PendingInput {
  remaining: Record<string, unknown>;
  collected: Record<string, unknown>;
  resolve: (responses: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

interface StoredTask {
  task: Task;
  sessionId?: string;
  result?: Result;
  controller: AbortController;
  pendingInput?: PendingInput;
  issuedInputKeys: Set<string>;
  timer?: ReturnType<typeof setTimeout>;
}

/** Task store implementing the MCP SDK `TaskStore` with explicit transitions, session isolation, abort propagation, and SEP-2663 input updates. */
export interface ManagedTaskStore extends TaskStore {
  /** Return the AbortSignal associated with a task, aborted when the task is cancelled or expires. */
  getSignal(taskId: string): AbortSignal | undefined;
  /** Return outstanding input requests when a task is in `input_required`. */
  getInputRequests(
    taskId: string,
    sessionId?: string,
  ): Record<string, unknown> | undefined;
  /** Transition a task to `input_required` and wait until all requests are answered via `submitInput` or the task is cancelled. */
  requestInput(
    taskId: string,
    requests: Record<string, unknown>,
    statusMessage?: string,
    sessionId?: string,
  ): Promise<Record<string, unknown>>;
  /** Deliver client responses to an `input_required` task (for `tasks/update`); transitions back to `working` once all outstanding requests are answered. */
  submitInput(
    taskId: string,
    responses: Record<string, unknown>,
    sessionId?: string,
  ): void;
  /** Cancel a non-terminal task and abort its signal. */
  cancelTask(
    taskId: string,
    reason?: string,
    sessionId?: string,
  ): Promise<Task>;
  /** Dispose all expiry timers and abort all active tasks. */
  cleanup(): void;
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (
    typeof timer === "object" &&
    timer !== null &&
    "unref" in timer &&
    typeof (timer as { unref?: unknown }).unref === "function"
  ) {
    (timer as { unref: () => void }).unref();
  }
}

function assertTransition(from: TaskStatus, to: TaskStatus): void {
  if (!TASK_TRANSITIONS[from].includes(to)) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Invalid task status transition: ${from} -> ${to}`,
    );
  }
}

/**
 * Create an in-memory MCP `TaskStore` backed by an explicit state machine with
 * bounded concurrency, TTL expiry, cooperative abort propagation, and
 * `input_required` pause/resume support.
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

  const rejectPendingInput = (entry: StoredTask, reason: string) => {
    if (!entry.pendingInput) return;
    const pending = entry.pendingInput;
    entry.pendingInput = undefined;
    pending.reject(new Error(reason));
  };

  const scheduleExpiry = (entry: StoredTask) => {
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.task.ttl === null) return;
    entry.timer = setTimeout(() => {
      entries.delete(entry.task.taskId);
      entry.controller.abort(new Error("Task expired"));
      rejectPendingInput(entry, "Task expired");
    }, entry.task.ttl);
    unrefTimer(entry.timer);
  };

  const matchesSession = (entry: StoredTask, sessionId?: string): boolean =>
    entry.sessionId === sessionId;

  const snapshotTask = (entry: StoredTask): Task =>
    entry.task.status === "input_required" && entry.pendingInput
      ? ({
          ...entry.task,
          inputRequests: { ...entry.pendingInput.remaining },
        } as Task)
      : { ...entry.task };

  const requireEntry = (taskId: string, sessionId?: string): StoredTask => {
    const entry = entries.get(taskId);
    if (!entry || !matchesSession(entry, sessionId)) {
      throw new McpError(ErrorCode.InvalidParams, `Task not found: ${taskId}`);
    }
    return entry;
  };

  const activeCount = () => {
    let count = 0;
    for (const entry of entries.values()) {
      if (!isTerminalTaskStatus(entry.task.status)) count += 1;
    }
    return count;
  };

  const store: ManagedTaskStore = {
    async createTask(
      taskParams: CreateTaskOptions,
      _requestId: RequestId,
      _request: Request,
      sessionId?: string,
    ): Promise<Task> {
      if (activeCount() >= maxActiveTasks) {
        throw new McpError(
          ErrorCode.InternalError,
          `Active task limit reached (${maxActiveTasks})`,
        );
      }
      const now = new Date().toISOString();
      const task: Task = {
        taskId: crypto.randomUUID(),
        status: "working",
        ttl: clampTtl(taskParams.ttl),
        createdAt: now,
        lastUpdatedAt: now,
        pollInterval: taskParams.pollInterval ?? defaultPollIntervalMs,
      };
      const entry: StoredTask = {
        task,
        sessionId,
        controller: new AbortController(),
        issuedInputKeys: new Set(),
      };
      entries.set(task.taskId, entry);
      scheduleExpiry(entry);
      return { ...task };
    },

    async getTask(taskId: string, sessionId?: string): Promise<Task | null> {
      const entry = entries.get(taskId);
      if (!entry || !matchesSession(entry, sessionId)) return null;
      return snapshotTask(entry);
    },

    async storeTaskResult(
      taskId: string,
      status: "completed" | "failed",
      result: Result,
      sessionId?: string,
    ): Promise<void> {
      const entry = requireEntry(taskId, sessionId);
      assertTransition(entry.task.status, status);
      entry.result = result;
      entry.task.status = status;
      entry.task.lastUpdatedAt = new Date().toISOString();
      rejectPendingInput(entry, `Task transitioned to ${status}`);
      scheduleExpiry(entry);
    },

    async getTaskResult(taskId: string, sessionId?: string): Promise<Result> {
      const entry = requireEntry(taskId, sessionId);
      if (!entry.result) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `Task ${taskId} has no stored result`,
        );
      }
      return entry.result;
    },

    async updateTaskStatus(
      taskId: string,
      status: TaskStatus,
      statusMessage?: string,
      sessionId?: string,
    ): Promise<void> {
      const entry = requireEntry(taskId, sessionId);
      assertTransition(entry.task.status, status);
      entry.task.status = status;
      if (statusMessage !== undefined) entry.task.statusMessage = statusMessage;
      entry.task.lastUpdatedAt = new Date().toISOString();
      if (status === "cancelled") {
        entry.controller.abort(new Error(statusMessage ?? "Task cancelled"));
      }
      if (isTerminalTaskStatus(status)) {
        rejectPendingInput(
          entry,
          statusMessage ?? `Task transitioned to ${status}`,
        );
        scheduleExpiry(entry);
      }
    },

    async listTasks(
      cursor?: string,
      sessionId?: string,
    ): Promise<{ tasks: Task[]; nextCursor?: string }> {
      const ids = [...entries.entries()]
        .filter(([, entry]) => matchesSession(entry, sessionId))
        .map(([id]) => id);
      let start = 0;
      if (cursor !== undefined) {
        const index = ids.indexOf(cursor);
        if (index === -1) {
          throw new McpError(
            ErrorCode.InvalidParams,
            `Invalid cursor: ${cursor}`,
          );
        }
        start = index + 1;
      }
      const pageIds = ids.slice(start, start + pageSize);
      const tasks = pageIds.map((id) => snapshotTask(entries.get(id)!));
      const nextCursor =
        start + pageSize < ids.length ? pageIds[pageIds.length - 1] : undefined;
      return { tasks, nextCursor };
    },

    getSignal(taskId: string): AbortSignal | undefined {
      return entries.get(taskId)?.controller.signal;
    },

    getInputRequests(
      taskId: string,
      sessionId?: string,
    ): Record<string, unknown> | undefined {
      const entry = entries.get(taskId);
      if (!entry || !matchesSession(entry, sessionId) || !entry.pendingInput) {
        return undefined;
      }
      return { ...entry.pendingInput.remaining };
    },

    async requestInput(
      taskId: string,
      requests: Record<string, unknown>,
      statusMessage?: string,
      sessionId?: string,
    ): Promise<Record<string, unknown>> {
      const entry = requireEntry(taskId, sessionId);
      assertTransition(entry.task.status, "input_required");
      if (entry.pendingInput) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `Task ${taskId} already has pending input requests`,
        );
      }
      const keys = Object.keys(requests);
      if (keys.length === 0) return {};
      for (const key of keys) {
        if (entry.issuedInputKeys.has(key)) {
          throw new McpError(
            ErrorCode.InvalidParams,
            `Duplicate input request key "${key}" for task ${taskId}`,
          );
        }
        entry.issuedInputKeys.add(key);
      }
      entry.task.status = "input_required";
      if (statusMessage !== undefined) entry.task.statusMessage = statusMessage;
      entry.task.lastUpdatedAt = new Date().toISOString();
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        entry.pendingInput = {
          remaining: { ...requests },
          collected: {},
          resolve,
          reject,
        };
      });
    },

    submitInput(
      taskId: string,
      responses: Record<string, unknown>,
      sessionId?: string,
    ): void {
      const entry = requireEntry(taskId, sessionId);
      if (entry.task.status !== "input_required" || !entry.pendingInput) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `Task ${taskId} is not awaiting input`,
        );
      }
      const pending = entry.pendingInput;
      let matched = false;
      for (const key of Object.keys(pending.remaining)) {
        if (Object.prototype.hasOwnProperty.call(responses, key)) {
          pending.collected[key] = responses[key];
          delete pending.remaining[key];
          matched = true;
        }
      }
      if (!matched) return;
      entry.task.lastUpdatedAt = new Date().toISOString();
      if (Object.keys(pending.remaining).length > 0) return;
      entry.pendingInput = undefined;
      entry.task.status = "working";
      pending.resolve({ ...pending.collected });
    },

    async cancelTask(
      taskId: string,
      reason?: string,
      sessionId?: string,
    ): Promise<Task> {
      await store.updateTaskStatus(
        taskId,
        "cancelled",
        reason ?? "Task cancelled",
        sessionId,
      );
      return snapshotTask(requireEntry(taskId, sessionId));
    },

    cleanup(): void {
      for (const entry of entries.values()) {
        if (entry.timer) clearTimeout(entry.timer);
        if (!isTerminalTaskStatus(entry.task.status)) {
          entry.controller.abort(new Error("Task store closed"));
          entry.pendingInput?.reject(new Error("Task store closed"));
        }
      }
      entries.clear();
    },
  };

  return store;
}

const TasksUpdateRequestSchema = z.object({
  method: z.literal("tasks/update"),
  params: z.object({
    taskId: z.string(),
    inputResponses: z.record(z.string(), z.unknown()),
  }),
});

/**
 * Register a SEP-2663 `tasks/update` request handler on an `McpServer` so
 * clients can deliver responses to `input_required` tasks.
 */
export function registerTasksUpdateHandler(
  server: McpServer,
  taskStore: ManagedTaskStore,
): void {
  server.server.setRequestHandler(
    TasksUpdateRequestSchema,
    async (request, extra) => {
      taskStore.submitInput(
        request.params.taskId,
        request.params.inputResponses,
        extra.sessionId,
      );
      return { resultType: "complete" };
    },
  );
}

/** Context passed to a background task tool runner. */
export interface TaskExecutionContext {
  taskId: string;
  signal: AbortSignal;
  updateStatus: (statusMessage: string) => Promise<void>;
  requestInput: (
    requests: Record<string, unknown>,
    statusMessage?: string,
  ) => Promise<Record<string, unknown>>;
}

/** Options for `registerTaskTool`. */
export interface RegisterTaskToolOptions<
  TShape extends Record<string, z.ZodType> | undefined = undefined,
> {
  title?: string;
  description?: string;
  inputSchema?: TShape;
  taskSupport?: "optional" | "required";
  ttl?: number | null;
  pollInterval?: number;
  taskStore?: ManagedTaskStore;
}

function isManagedTaskStore(store: unknown): store is ManagedTaskStore {
  return (
    typeof store === "object" &&
    store !== null &&
    typeof (store as ManagedTaskStore).getSignal === "function" &&
    typeof (store as ManagedTaskStore).requestInput === "function"
  );
}

const externalTaskControllers = new WeakMap<
  TaskStore,
  Map<string, AbortController>
>();

function trackExternalTaskStore(
  store: TaskStore,
): Map<string, AbortController> {
  const existing = externalTaskControllers.get(store);
  if (existing) return existing;
  const controllers = new Map<string, AbortController>();
  externalTaskControllers.set(store, controllers);
  const originalUpdate = store.updateTaskStatus.bind(store);
  store.updateTaskStatus = async (taskId, status, statusMessage, sessionId) => {
    await originalUpdate(taskId, status, statusMessage, sessionId);
    if (status === "cancelled") {
      const controller = controllers.get(taskId);
      if (controller) {
        controllers.delete(taskId);
        controller.abort(new Error(statusMessage ?? "Task cancelled"));
      }
    }
  };
  return controllers;
}

function getServerTaskStore(server: McpServer): TaskStore | undefined {
  const candidate = (server.server as unknown as { _taskStore?: unknown })
    ._taskStore;
  return typeof candidate === "object" &&
    candidate !== null &&
    typeof (candidate as TaskStore).updateTaskStatus === "function"
    ? (candidate as TaskStore)
    : undefined;
}

/**
 * Register a task-capable tool on any `McpServer` with automatic task creation,
 * status updates, cancellation propagation, and terminal-state error handling.
 */
export function registerTaskTool<
  TShape extends Record<string, z.ZodType> | undefined = undefined,
>(
  server: McpServer,
  name: string,
  options: RegisterTaskToolOptions<TShape>,
  run: (
    args: TShape extends Record<string, z.ZodType>
      ? { [K in keyof TShape]: z.output<TShape[K]> }
      : Record<string, never>,
    context: TaskExecutionContext,
  ) => Promise<CallToolResult>,
): void {
  const {
    title,
    description,
    inputSchema,
    taskSupport = "optional",
    ttl,
    pollInterval,
    taskStore: explicitStore,
  } = options;
  const serverStore = getServerTaskStore(server);
  const managedStore =
    explicitStore ??
    (isManagedTaskStore(serverStore) ? serverStore : undefined);
  const externalControllers =
    !managedStore && serverStore
      ? trackExternalTaskStore(serverStore)
      : undefined;

  const handler = {
    async createTask(
      argsOrExtra: unknown,
      maybeExtra?: unknown,
    ): Promise<{ task: Task }> {
      const hasArgs = inputSchema !== undefined;
      const args = (hasArgs ? argsOrExtra : {}) as never;
      const extra = (hasArgs ? maybeExtra : argsOrExtra) as {
        taskStore: {
          createTask(p: CreateTaskOptions): Promise<Task>;
          updateTaskStatus(
            id: string,
            s: TaskStatus,
            msg?: string,
          ): Promise<void>;
          storeTaskResult(
            id: string,
            s: "completed" | "failed",
            r: Result,
          ): Promise<void>;
          getTask(id: string): Promise<Task | null>;
        };
        taskRequestedTtl?: number | null;
        sessionId?: string;
        signal: AbortSignal;
      };

      const task = await extra.taskStore.createTask({
        ttl: extra.taskRequestedTtl ?? ttl,
        pollInterval,
      });
      const managedSignal = managedStore?.getSignal(task.taskId);
      const runController = new AbortController();
      let cancelWatcher: ReturnType<typeof setInterval> | undefined;
      const forwardAbort = (source: AbortSignal) => {
        if (!runController.signal.aborted) {
          runController.abort(source.reason ?? new Error("Task cancelled"));
        }
      };
      const onRequestAbort = () => {
        forwardAbort(extra.signal);
        void extra.taskStore
          .updateTaskStatus(task.taskId, "cancelled", "Request cancelled")
          .catch(() => {});
      };
      if (extra.signal.aborted) {
        onRequestAbort();
      } else {
        extra.signal.addEventListener("abort", onRequestAbort, { once: true });
      }
      const onManagedAbort = () => {
        if (managedSignal) forwardAbort(managedSignal);
      };
      if (managedSignal) {
        if (managedSignal.aborted) {
          onManagedAbort();
        } else {
          managedSignal.addEventListener("abort", onManagedAbort, {
            once: true,
          });
        }
      } else if (externalControllers) {
        externalControllers.set(task.taskId, runController);
      } else {
        const intervalMs = Math.max(
          20,
          Math.min(task.pollInterval ?? 1_000, 100),
        );
        cancelWatcher = setInterval(() => {
          void extra.taskStore
            .getTask(task.taskId)
            .then((current) => {
              if (!current || current.status === "cancelled") {
                runController.abort(
                  new Error(current?.statusMessage ?? "Task cancelled"),
                );
              }
            })
            .catch(() => {});
        }, intervalMs);
        unrefTimer(cancelWatcher as unknown as ReturnType<typeof setTimeout>);
      }
      const signal = runController.signal;
      const context: TaskExecutionContext = {
        taskId: task.taskId,
        signal,
        updateStatus: (msg) =>
          extra.taskStore.updateTaskStatus(task.taskId, "working", msg),
        requestInput: async (requests, msg) => {
          if (!managedStore) {
            throw new McpError(
              ErrorCode.InternalError,
              "requestInput requires a ManagedTaskStore",
            );
          }
          const responses = await managedStore.requestInput(
            task.taskId,
            requests,
            msg,
            extra.sessionId,
          );
          await extra.taskStore
            .updateTaskStatus(task.taskId, "working", msg)
            .catch(() => {});
          return responses;
        },
      };

      void (async () => {
        try {
          const result = await run(args, context);
          const current = await extra.taskStore
            .getTask(task.taskId)
            .catch(() => null);
          if (!current || isTerminalTaskStatus(current.status)) return;
          await extra.taskStore
            .storeTaskResult(task.taskId, "completed", result)
            .catch(() => {});
        } catch (error) {
          const current = await extra.taskStore
            .getTask(task.taskId)
            .catch(() => null);
          if (!current || isTerminalTaskStatus(current.status)) return;
          if (signal.aborted) {
            await extra.taskStore
              .updateTaskStatus(task.taskId, "cancelled", "Task cancelled")
              .catch(() => {});
            return;
          }
          const message =
            error instanceof Error ? error.message : String(error);
          await extra.taskStore
            .storeTaskResult(task.taskId, "failed", {
              content: [{ type: "text", text: message }],
              isError: true,
            })
            .catch(() => {});
        } finally {
          extra.signal.removeEventListener("abort", onRequestAbort);
          managedSignal?.removeEventListener("abort", onManagedAbort);
          if (cancelWatcher) clearInterval(cancelWatcher);
          externalControllers?.delete(task.taskId);
        }
      })();

      return { task };
    },
    async getTask(argsOrExtra: unknown, maybeExtra?: unknown) {
      const extra = (inputSchema !== undefined ? maybeExtra : argsOrExtra) as {
        taskId: string;
        taskStore: { getTask(id: string): Promise<Task | null> };
      };
      const task = await extra.taskStore.getTask(extra.taskId);
      if (!task) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `Task not found: ${extra.taskId}`,
        );
      }
      return task;
    },
    async getTaskResult(argsOrExtra: unknown, maybeExtra?: unknown) {
      const extra = (inputSchema !== undefined ? maybeExtra : argsOrExtra) as {
        taskId: string;
        taskStore: { getTaskResult(id: string): Promise<Result> };
      };
      return (await extra.taskStore.getTaskResult(
        extra.taskId,
      )) as CallToolResult;
    },
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (server.experimental.tasks.registerToolTask as any)(
    name,
    {
      title,
      description,
      ...(inputSchema ? { inputSchema } : {}),
      execution: { taskSupport },
    },
    handler,
  );
}
