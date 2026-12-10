import { useState, useEffect, useCallback, useRef } from "react";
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
  /** Latest spec from streaming tool input, before the tool result arrives. */
  partialSpec: Spec | null;
  /** Whether partial tool input is currently being received. */
  streaming: boolean;
  /** Whether the app is still connecting to the host. */
  connecting: boolean;
  /** Whether the app is connected to the host. */
  connected: boolean;
  /** Connection error, if any. */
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
  | { status: "error"; app: App | null; error: Error };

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
 * React hook that connects to the MCP host, listens for streaming tool input
 * and tool results, and maintains the current json-render spec.
 *
 * Follows the official MCP Apps pattern: create an `App` instance, register the
 * tool input and result handlers, then call `app.connect()` which internally
 * creates a PostMessageTransport to the host.
 */
export function useJsonRenderApp(
  options: UseJsonRenderAppOptions = {},
): UseJsonRenderAppReturn {
  const { name = "json-render", version = "1.0.0" } = options;

  const [spec, setSpec] = useState<Spec | null>(null);
  const [partialSpec, setPartialSpec] = useState<Spec | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [loading, setLoading] = useState(true);
  const [connection, setConnection] = useState<ConnectionState>({
    status: "connecting",
    app: null,
  });
  const connectionRef = useRef<ConnectionState>(connection);

  const updateConnection = useCallback((next: ConnectionState) => {
    connectionRef.current = next;
    setConnection(next);
  }, []);

  useEffect(() => {
    const app = new App({ name, version });
    updateConnection({ status: "connecting", app });

    app.ontoolinputpartial = (params) => {
      if (connectionRef.current.app !== app) return;
      const parsed = readSpec(params.arguments);
      if (!parsed) return;
      setPartialSpec(parsed);
      setStreaming(true);
      setLoading(true);
    };

    app.ontoolinput = (params) => {
      if (connectionRef.current.app !== app) return;
      const parsed = readSpec(params.arguments);
      if (!parsed) return;
      setPartialSpec(parsed);
      setStreaming(true);
    };

    app.ontoolresult = (result) => {
      if (connectionRef.current.app !== app) return;
      const parsed = parseSpecFromToolResult(result);
      setPartialSpec(null);
      setStreaming(false);
      setLoading(false);
      if (parsed) {
        setSpec(parsed);
      }
    };

    app
      .connect()
      .then(() => {
        if (connectionRef.current.app !== app) return;
        updateConnection({ status: "connected", app });
      })
      .catch((err: unknown) => {
        if (connectionRef.current.app !== app) return;
        updateConnection({
          status: "error",
          app,
          error: err instanceof Error ? err : new Error(String(err)),
        });
      });

    return () => {
      connectionRef.current = { status: "connecting", app: null };
      app.close().catch(() => {});
    };
  }, [name, version, updateConnection]);

  const callServerTool = useCallback(
    async (toolName: string, args: Record<string, unknown> = {}) => {
      const app = connectionRef.current.app;
      if (!app) return;
      setPartialSpec(null);
      setStreaming(false);
      setLoading(true);
      try {
        const result = await app.callServerTool({
          name: toolName,
          arguments: args,
        });
        const parsed = parseSpecFromToolResult(result);
        if (parsed) setSpec(parsed);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  return {
    spec,
    partialSpec,
    streaming,
    connecting: connection.status === "connecting",
    connected: connection.status === "connected",
    error: connection.status === "error" ? connection.error : null,
    loading,
    app: connection.app,
    callServerTool,
  };
}
