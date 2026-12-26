import { z } from "zod";

const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;
const IPV4_LOOPBACK_PATTERN = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** Optional behavior hints defined by the W3C WebMCP `ToolAnnotations` dictionary. */
export interface WebMcpToolAnnotations {
  readOnlyHint?: boolean;
  untrustedContentHint?: boolean;
  consequentialHint?: boolean;
  debugging?: boolean;
}

/** Options passed by the browser to a WebMCP tool's `execute` callback. */
export interface WebMcpToolExecuteOptions {
  signal: AbortSignal;
}

/** Native `ModelContextTool` dictionary passed to `document.modelContext.registerTool`. */
export interface WebMcpNativeTool {
  name: string;
  title?: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: WebMcpToolAnnotations;
  execute: (
    inputObject: unknown,
    options: WebMcpToolExecuteOptions,
  ) => Promise<unknown>;
}

/** Native options dictionary for `document.modelContext.registerTool`. */
export interface WebMcpNativeRegisterToolOptions {
  signal?: AbortSignal;
  exposedTo?: readonly string[];
}

/** Minimal W3C `Document.modelContext` (`ModelContext`) registration interface. */
export interface WebMcpModelContext {
  registerTool(
    tool: WebMcpNativeTool,
    options?: WebMcpNativeRegisterToolOptions,
  ): Promise<undefined | void>;
  waitForToolsUntil?(promise: Promise<unknown>): void;
}

/** Document-like target that may expose `modelContext`. */
export type WebMcpDocumentTarget =
  | { readonly modelContext?: WebMcpModelContext | null }
  | { readonly nodeType: number };

/** Explicit lifecycle state of a WebMCP tool or toolset registration. */
export type WebMcpRegistrationState =
  | "unsupported"
  | "registering"
  | "registered"
  | "unregistered"
  | "error";

/** Schema accepted for WebMCP tool input or output definitions. */
export type WebMcpSchema<T = Record<string, unknown>> =
  | z.ZodType<T>
  | Record<string, unknown>;

/**
 * Agnostic tool definition accepted by `registerWebMcpTool` and `registerWebMcpTools`.
 * Zod `inputSchema` definitions are converted to JSON Schema and validated at runtime;
 * plain JSON Schema objects are forwarded as metadata only.
 */
export interface WebMcpToolDefinition<
  TInput = Record<string, unknown>,
  TOutput = unknown,
> {
  name: string;
  title?: string;
  description: string;
  inputSchema?: WebMcpSchema<TInput>;
  outputSchema?: WebMcpSchema<TOutput>;
  annotations?: WebMcpToolAnnotations;
  exposedTo?: readonly string[];
  execute: (
    input: TInput,
    options: WebMcpToolExecuteOptions,
  ) => Promise<TOutput> | TOutput;
}

/** Options for registering one or more WebMCP tools. */
export interface RegisterWebMcpOptions {
  /** Override the target `Document` (defaults to global `document`). */
  document?: WebMcpDocumentTarget | null;
  /** External `AbortSignal` that unregisters the tool(s) when aborted. */
  signal?: AbortSignal;
  /** Additional potentially trustworthy origins allowed to access the tool(s). */
  exposedTo?: readonly string[];
}

/** Lifecycle handle returned by `registerWebMcpTool`. */
export interface WebMcpToolHandle {
  readonly name: string;
  readonly state: WebMcpRegistrationState;
  readonly ready: Promise<void>;
  unregister(): void;
}

/** Lifecycle handle returned by `registerWebMcpTools`. */
export interface WebMcpToolsetHandle {
  readonly names: readonly string[];
  readonly state: WebMcpRegistrationState;
  readonly ready: Promise<void>;
  unregister(): void;
}

interface PreparedTool {
  readonly name: string;
  readonly nativeTool: WebMcpNativeTool;
  readonly exposedTo: readonly string[] | undefined;
}

const VALID_TRANSITIONS: Readonly<
  Record<WebMcpRegistrationState, ReadonlySet<WebMcpRegistrationState>>
> = {
  unsupported: new Set(),
  registering: new Set(["registered", "unregistered", "error"]),
  registered: new Set(["unregistered"]),
  unregistered: new Set(),
  error: new Set(),
};

function isZodSchema(value: unknown): value is z.ZodType {
  return (
    typeof value === "object" &&
    value !== null &&
    "_zod" in value &&
    typeof (value as { safeParseAsync?: unknown }).safeParseAsync === "function"
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTrustworthyOrigin(input: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return null;
  }
  if (!parsed.origin || parsed.origin === "null") {
    return null;
  }
  let originUrl: URL;
  try {
    originUrl = new URL(parsed.origin);
  } catch {
    return null;
  }
  if (originUrl.protocol === "https:" || originUrl.protocol === "wss:") {
    return parsed.origin;
  }
  if (originUrl.protocol === "http:" || originUrl.protocol === "ws:") {
    const host = originUrl.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host === "[::1]" ||
      host === "::1" ||
      IPV4_LOOPBACK_PATTERN.test(host)
    ) {
      return parsed.origin;
    }
  }
  return null;
}

function normalizeSchema(
  schema: WebMcpSchema<unknown> | undefined,
  io: "input" | "output",
): Record<string, unknown> | undefined {
  if (schema === undefined) return undefined;
  if (isZodSchema(schema)) {
    const converted = z.toJSONSchema(schema, { target: "draft-7", io });
    if (isPlainRecord(converted)) {
      const { $schema: _ignored, ...rest } = converted;
      return rest;
    }
    return undefined;
  }
  if (!isPlainRecord(schema)) {
    throw new TypeError("WebMCP tool schema must be a Zod schema or object");
  }
  return schema;
}

function prepareTool(
  tool: WebMcpToolDefinition<unknown, unknown>,
  fallbackExposedTo: readonly string[] | undefined,
): PreparedTool {
  if (!TOOL_NAME_PATTERN.test(tool.name)) {
    throw new Error(
      `Invalid WebMCP tool name "${tool.name}": must be 1-128 ASCII alphanumeric, "_", "-", or "." characters`,
    );
  }
  if (tool.description.trim().length === 0) {
    throw new Error(
      `Invalid WebMCP tool "${tool.name}": description must be non-empty`,
    );
  }

  const rawExposedTo = tool.exposedTo ?? fallbackExposedTo;
  let exposedTo: readonly string[] | undefined;
  if (rawExposedTo && rawExposedTo.length > 0) {
    const normalized: string[] = [];
    for (const origin of rawExposedTo) {
      const trusted = parseTrustworthyOrigin(origin);
      if (!trusted) {
        throw new Error(
          `Invalid WebMCP exposedTo origin "${origin}": must be a potentially trustworthy origin`,
        );
      }
      normalized.push(trusted);
    }
    exposedTo = Object.freeze(normalized);
  }

  const inputJsonSchema = normalizeSchema(tool.inputSchema, "input");
  const outputJsonSchema = normalizeSchema(tool.outputSchema, "output");
  const zodInput = isZodSchema(tool.inputSchema) ? tool.inputSchema : null;
  const annotations = tool.annotations ? { ...tool.annotations } : undefined;
  const executeFn = tool.execute;

  const nativeTool: WebMcpNativeTool = {
    name: tool.name,
    ...(tool.title !== undefined ? { title: tool.title } : {}),
    description: tool.description,
    ...(inputJsonSchema !== undefined ? { inputSchema: inputJsonSchema } : {}),
    ...(outputJsonSchema !== undefined
      ? { outputSchema: outputJsonSchema }
      : {}),
    ...(annotations !== undefined ? { annotations } : {}),
    execute: async (inputObject, execOptions) => {
      const signal = execOptions?.signal ?? new AbortController().signal;
      if (signal.aborted) {
        throw (
          signal.reason ??
          new DOMException("WebMCP tool execution aborted", "AbortError")
        );
      }

      const candidate = inputObject === undefined ? {} : inputObject;
      let parsedInput: unknown;
      if (zodInput) {
        const result = await zodInput.safeParseAsync(candidate);
        if (!result.success) {
          const summary = result.error.issues
            .map((issue) =>
              issue.path.length > 0
                ? `${issue.path.join(".")}: ${issue.message}`
                : issue.message,
            )
            .join("; ");
          throw new Error(`Invalid input for tool "${tool.name}": ${summary}`);
        }
        parsedInput = result.data;
      } else {
        if (
          typeof candidate !== "object" ||
          candidate === null ||
          Array.isArray(candidate)
        ) {
          throw new Error(
            `Invalid input for tool "${tool.name}": expected a JSON object`,
          );
        }
        parsedInput = candidate;
      }

      if (signal.aborted) {
        throw (
          signal.reason ??
          new DOMException("WebMCP tool execution aborted", "AbortError")
        );
      }
      return await executeFn(parsedInput, { signal });
    },
  };

  return { name: tool.name, nativeTool, exposedTo };
}

function registerPreparedTool(
  prepared: PreparedTool,
  modelContext: WebMcpModelContext | null,
  externalSignal: AbortSignal | undefined,
): WebMcpToolHandle {
  if (!modelContext) {
    return {
      name: prepared.name,
      get state() {
        return "unsupported" as const;
      },
      ready: Promise.resolve(),
      unregister() {},
    };
  }

  let state: WebMcpRegistrationState = "registering";
  const transition = (next: WebMcpRegistrationState): boolean => {
    if (!VALID_TRANSITIONS[state].has(next)) return false;
    state = next;
    return true;
  };

  const controller = new AbortController();
  const cleanupExternal = () => {
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  };
  const unregister = () => {
    cleanupExternal();
    if (!transition("unregistered")) return;
    controller.abort(
      new DOMException("WebMCP tool unregistered", "AbortError"),
    );
  };
  const onExternalAbort = () => unregister();

  if (externalSignal) {
    if (externalSignal.aborted) {
      transition("unregistered");
      controller.abort(externalSignal.reason);
      return {
        name: prepared.name,
        get state() {
          return state;
        },
        ready: Promise.resolve(),
        unregister() {},
      };
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const nativeOptions: WebMcpNativeRegisterToolOptions = {
    signal: controller.signal,
    ...(prepared.exposedTo ? { exposedTo: [...prepared.exposedTo] } : {}),
  };

  const ready = Promise.resolve()
    .then(() => {
      if (state !== "registering" || controller.signal.aborted) {
        return undefined;
      }
      return modelContext.registerTool(prepared.nativeTool, nativeOptions);
    })
    .then(
      () => {
        if (state === "registering") {
          transition("registered");
        }
      },
      (err) => {
        if (state === "unregistered") return;
        cleanupExternal();
        transition("error");
        throw err;
      },
    );

  return {
    name: prepared.name,
    get state() {
      return state;
    },
    ready,
    unregister,
  };
}

/**
 * Identity helper that preserves strict input/output type inference for a
 * WebMCP tool definition when composing arrays for `registerWebMcpTools`.
 */
export function defineWebMcpTool<
  TInput = Record<string, unknown>,
  TOutput = unknown,
>(
  tool: WebMcpToolDefinition<TInput, TOutput>,
): WebMcpToolDefinition<TInput, TOutput> {
  return tool;
}

/** Return the active `Document.modelContext` when available, or `null` otherwise. */
export function getModelContext(
  doc?: WebMcpDocumentTarget | null,
): WebMcpModelContext | null {
  const target =
    doc !== undefined
      ? doc
      : typeof document !== "undefined"
        ? (document as unknown as WebMcpDocumentTarget)
        : null;
  if (!target || typeof target !== "object") return null;
  const ctx = (target as { readonly modelContext?: WebMcpModelContext | null })
    .modelContext;
  if (!ctx || typeof ctx.registerTool !== "function") return null;
  return ctx;
}

/** Return `true` when the browser exposes the W3C WebMCP `document.modelContext` API. */
export function isWebMcpSupported(doc?: WebMcpDocumentTarget | null): boolean {
  return getModelContext(doc) !== null;
}

/**
 * Register a single tool on `document.modelContext` with Zod schema conversion,
 * runtime validation for Zod `inputSchema`, and `AbortSignal`-based teardown.
 */
export function registerWebMcpTool<
  TInput = Record<string, unknown>,
  TOutput = unknown,
>(
  tool: WebMcpToolDefinition<TInput, TOutput>,
  options: RegisterWebMcpOptions = {},
): WebMcpToolHandle {
  const prepared = prepareTool(
    tool as WebMcpToolDefinition<unknown, unknown>,
    options.exposedTo,
  );
  return registerPreparedTool(
    prepared,
    getModelContext(options.document),
    options.signal,
  );
}

/**
 * Register a batch of WebMCP tools on `document.modelContext`, notify
 * `waitForToolsUntil` when supported, roll back all siblings on failure,
 * and return a single handle for teardown.
 */
export function registerWebMcpTools<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const TTools extends readonly WebMcpToolDefinition<any, any>[],
>(tools: TTools, options: RegisterWebMcpOptions = {}): WebMcpToolsetHandle {
  const seen = new Set<string>();
  const preparedList: PreparedTool[] = [];
  for (const tool of tools) {
    if (seen.has(tool.name)) {
      throw new Error(`Duplicate WebMCP tool name "${tool.name}"`);
    }
    seen.add(tool.name);
    preparedList.push(
      prepareTool(
        tool as WebMcpToolDefinition<unknown, unknown>,
        options.exposedTo,
      ),
    );
  }

  const modelContext = getModelContext(options.document);
  if (!modelContext) {
    return {
      names: Object.freeze(preparedList.map((p) => p.name)),
      get state() {
        return "unsupported" as const;
      },
      ready: Promise.resolve(),
      unregister() {},
    };
  }

  let state: WebMcpRegistrationState = "registering";
  const transition = (next: WebMcpRegistrationState): boolean => {
    if (!VALID_TRANSITIONS[state].has(next)) return false;
    state = next;
    return true;
  };

  const externalSignal = options.signal;
  const batchController = new AbortController();
  const cleanupExternal = () => {
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  };

  let handles: WebMcpToolHandle[] = [];
  const rollbackChildren = () => {
    batchController.abort(
      new DOMException("WebMCP toolset unregistered", "AbortError"),
    );
    for (const handle of handles) {
      handle.unregister();
    }
  };
  const unregister = () => {
    cleanupExternal();
    if (!transition("unregistered")) return;
    rollbackChildren();
  };
  const onExternalAbort = () => unregister();

  if (externalSignal) {
    if (externalSignal.aborted) {
      transition("unregistered");
      batchController.abort(externalSignal.reason);
      return {
        names: Object.freeze(preparedList.map((p) => p.name)),
        get state() {
          return state;
        },
        ready: Promise.resolve(),
        unregister() {},
      };
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  handles = preparedList.map((prepared) =>
    registerPreparedTool(prepared, modelContext, batchController.signal),
  );

  let firstFailure: { settled: boolean; reason: unknown } = {
    settled: false,
    reason: undefined,
  };
  const triggerFailClosed = (reason: unknown) => {
    if (state === "unregistered") return;
    if (!firstFailure.settled) {
      firstFailure = { settled: true, reason };
    }
    cleanupExternal();
    rollbackChildren();
  };

  const childSettled = handles.map((handle) =>
    handle.ready.catch((err) => {
      triggerFailClosed(err);
      throw err;
    }),
  );

  let waitError: unknown;
  let hasWaitError = false;
  const allSettledReady = Promise.allSettled(childSettled).then(() => {
    if (state === "unregistered") return;
    if (hasWaitError) {
      transition("error");
      throw waitError;
    }
    if (firstFailure.settled) {
      transition("error");
      throw firstFailure.reason;
    }
    transition("registered");
  });

  try {
    if (typeof modelContext.waitForToolsUntil === "function") {
      modelContext.waitForToolsUntil(allSettledReady.catch(() => undefined));
    }
  } catch (err) {
    hasWaitError = true;
    waitError = err;
    triggerFailClosed(err);
  }

  const ready = allSettledReady;

  return {
    names: Object.freeze(handles.map((h) => h.name)),
    get state() {
      return state;
    },
    ready,
    unregister,
  };
}
