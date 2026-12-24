import { useState, useReducer, useEffect, useCallback, useRef } from "react";
import type { Spec } from "@json-render/core";
import { App } from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/client";

/**
 * Options for the `useJsonRenderApp` hook.
 */
export interface UseJsonRenderAppOptions {
  /** App name shown during initialization. Defaults to `"json-render"`. */
  name?: string;
  /** App version. Defaults to `"1.0.0"`. */
  version?: string;
}

/**
 * Return value of `useJsonRenderApp`.
 */
export interface UseJsonRenderAppReturn {
  /** The current json-render spec from the last completed tool result. */
  spec: Spec | null;
  /** Latest spec from streaming tool input, cleared when the call completes, is cancelled, or the connection closes. */
  partialSpec: Spec | null;
  /** Whether partial tool input is currently being received. */
  streaming: boolean;
  /** Whether the app is still connecting to the host. */
  connecting: boolean;
  /** Whether the app is connected to the host. */
  connected: boolean;
  /** Connection or host transport error, if any. */
  error: Error | null;
  /** Whether the spec is still being received / parsed. */
  loading: boolean;
  /** The underlying MCP App instance. */
  app: App | null;
  /**
   * Call a tool on the MCP server and update the spec from the result.
   * Useful for refresh / drill-down interactions.
   */
  callServerTool: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<void>;
}

type ConnectionState =
  | { status: "connecting"; app: App | null }
  | { status: "connected"; app: App }
  | { status: "closed"; app: null }
  | { status: "error"; app: App | null; error: Error };

type ToolState =
  | {
      status: "loading";
      source: "host" | "client";
      spec: Spec | null;
      error: null;
    }
  | { status: "streaming"; spec: Spec | null; partialSpec: Spec; error: null }
  | { status: "idle"; spec: Spec | null; error: Error | null };

type ToolAction =
  | { type: "loading"; source: "host" | "client" }
  | { type: "stream"; partialSpec: Spec }
  | { type: "result"; spec: Spec | null }
  | { type: "host-cancel" }
  | { type: "error"; error: Error }
  | { type: "settle" };

function reduceToolState(state: ToolState, action: ToolAction): ToolState {
  switch (action.type) {
    case "loading":
      if (state.status === "loading" && state.source === action.source) {
        return state;
      }
      return {
        status: "loading",
        source: action.source,
        spec: state.spec,
        error: null,
      };
    case "stream":
      return {
        status: "streaming",
        spec: state.spec,
        partialSpec: action.partialSpec,
        error: null,
      };
    case "result":
      if (
        state.status === "idle" &&
        state.error === null &&
        (action.spec === null || action.spec === state.spec)
      ) {
        return state;
      }
      return { status: "idle", spec: action.spec ?? state.spec, error: null };
    case "host-cancel":
      if (
        state.status === "idle" ||
        (state.status === "loading" && state.source === "client")
      ) {
        return state;
      }
      return { status: "idle", spec: state.spec, error: null };
    case "error":
      if (state.status === "loading" && state.source === "client") return state;
      return { status: "idle", spec: state.spec, error: action.error };
    case "settle":
      if (state.status === "idle") return state;
      return { status: "idle", spec: state.spec, error: null };
  }
}

type ToolResultContent = CallToolResult["content"][number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Read a spec from a tool result payload. Accepts the spec itself or a
 * `{ spec }` wrapper.
 */
function readSpec(value: unknown): Spec | null {
  const spec = isRecord(value) && "spec" in value ? value.spec : value;
  if (
    isRecord(spec) &&
    typeof spec.root === "string" &&
    isRecord(spec.elements)
  ) {
    return spec as unknown as Spec;
  }
  return null;
}

function isElementSpec(spec: Spec): boolean {
  return (
    Object.hasOwn(spec.elements, spec.root) &&
    Object.values(spec.elements).every(
      (element) =>
        isRecord(element) &&
        typeof element.type === "string" &&
        isRecord(element.props),
    )
  );
}

/**
 * Extract a spec from a tool result. A UI spec in the first text block wins so
 * a tool can keep sending its spec as JSON text, while `structuredContent`
 * from a successful result covers hosts that wrap the spec in structured data.
 * Text JSON that is not a UI spec never shadows a structured spec.
 */
function parseSpecFromToolResult(result: {
  content?: ToolResultContent[];
  structuredContent?: unknown;
  isError?: boolean;
}): Spec | null {
  const text = result.content?.find((item) => item.type === "text")?.text;
  if (text) {
    let parsed: Spec | null = null;
    try {
      parsed = readSpec(JSON.parse(text));
    } catch {
      parsed = null;
    }
    if (parsed && isElementSpec(parsed)) return parsed;
  }
  if (result.isError) return null;
  const spec = readSpec(result.structuredContent);
  if (!spec || !isElementSpec(spec)) {
    return null;
  }
  return spec;
}

/**
 * React hook that connects to the MCP host, listens for streaming tool input,
 * tool results, and tool cancellations, and maintains the current json-render spec.
 *
 * Follows the official MCP Apps pattern: create an `App` instance, register the
 * tool input, result, and cancellation handlers, then call `app.connect()` which
 * internally creates a PostMessageTransport to the host.
 */
export function useJsonRenderApp(
  options: UseJsonRenderAppOptions = {},
): UseJsonRenderAppReturn {
  const { name = "json-render", version = "1.0.0" } = options;

  const [tool, dispatchTool] = useReducer(reduceToolState, {
    status: "loading",
    source: "host",
    spec: null,
    error: null,
  });
  const [connection, setConnection] = useState<ConnectionState>({
    status: "connecting",
    app: null,
  });
  const connectionRef = useRef<ConnectionState>(connection);
  const toolGenerationRef = useRef(0);

  const updateConnection = useCallback((next: ConnectionState) => {
    connectionRef.current = next;
    setConnection(next);
  }, []);

  useEffect(() => {
    const app = new App({ name, version });
    let closed = false;
    toolGenerationRef.current += 1;
    updateConnection({ status: "connecting", app });
    dispatchTool({ type: "loading", source: "host" });

    app.ontoolinputpartial = (params) => {
      if (connectionRef.current.app !== app) return;
      const parsed = readSpec(params.arguments);
      if (!parsed) return;
      toolGenerationRef.current += 1;
      dispatchTool({ type: "stream", partialSpec: parsed });
    };

    app.ontoolinput = (params) => {
      if (connectionRef.current.app !== app) return;
      toolGenerationRef.current += 1;
      const parsed = readSpec(params.arguments);
      if (parsed) {
        dispatchTool({ type: "stream", partialSpec: parsed });
      } else {
        dispatchTool({ type: "loading", source: "host" });
      }
    };

    app.ontoolresult = (result) => {
      if (connectionRef.current.app !== app) return;
      toolGenerationRef.current += 1;
      const parsed = parseSpecFromToolResult(result);
      dispatchTool({ type: "result", spec: parsed });
    };

    app.ontoolcancelled = () => {
      if (connectionRef.current.app !== app) return;
      dispatchTool({ type: "host-cancel" });
    };

    app.onerror = (err: unknown) => {
      if (connectionRef.current.app !== app) return;
      dispatchTool({
        type: "error",
        error: err instanceof Error ? err : new Error(String(err)),
      });
    };

    app.onclose = () => {
      if (connectionRef.current.app !== app) return;
      closed = true;
      toolGenerationRef.current += 1;
      dispatchTool({ type: "settle" });
      if (connectionRef.current.status === "connected") {
        updateConnection({ status: "closed", app: null });
      }
    };

    app
      .connect()
      .then(() => {
        if (connectionRef.current.app !== app) return;
        if (closed) {
          updateConnection({ status: "closed", app: null });
          return;
        }
        updateConnection({ status: "connected", app });
      })
      .catch((err: unknown) => {
        if (connectionRef.current.app !== app) return;
        toolGenerationRef.current += 1;
        updateConnection({
          status: "error",
          app,
          error: err instanceof Error ? err : new Error(String(err)),
        });
        dispatchTool({ type: "settle" });
      });

    return () => {
      closed = true;
      connectionRef.current = { status: "connecting", app: null };
      app.close().catch(() => {});
    };
  }, [name, version, updateConnection]);

  const callServerTool = useCallback(
    async (toolName: string, args: Record<string, unknown> = {}) => {
      const app = connectionRef.current.app;
      if (!app) return;
      const generation = ++toolGenerationRef.current;
      dispatchTool({ type: "loading", source: "client" });
      let parsed: Spec | null = null;
      try {
        const result = await app.callServerTool({
          name: toolName,
          arguments: args,
        });
        parsed = parseSpecFromToolResult(result);
      } finally {
        if (
          connectionRef.current.app === app &&
          toolGenerationRef.current === generation
        ) {
          dispatchTool({ type: "result", spec: parsed });
        }
      }
    },
    [],
  );

  return {
    spec: tool.spec,
    partialSpec: tool.status === "streaming" ? tool.partialSpec : null,
    streaming: tool.status === "streaming",
    connecting: connection.status === "connecting",
    connected: connection.status === "connected",
    error: connection.status === "error" ? connection.error : tool.error,
    loading: tool.status !== "idle",
    app: connection.app,
    callServerTool,
  };
}
