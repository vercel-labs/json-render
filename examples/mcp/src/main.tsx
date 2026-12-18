import "./globals.css";
import {
  Component,
  useState,
  useEffect,
  useCallback,
  useMemo,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { useJsonRenderApp } from "@json-render/mcp/app";
import { JSONUIProvider, Renderer, defineRegistry } from "@json-render/react";
import { shadcnComponents } from "@json-render/shadcn";
import type { Spec } from "@json-render/core";
import { catalog } from "./catalog";

const { registry } = defineRegistry(catalog, {
  components: {
    ...shadcnComponents,
    Avatar: ({ props }: { props: Record<string, unknown> }) => {
      const name = (props.name as string) || (props.alt as string) || "?";
      const src = props.src as string | undefined;
      const initials = name
        .split(" ")
        .map((n) => n[0])
        .join("")
        .slice(0, 2)
        .toUpperCase();
      const size = props.size === "lg" ? 48 : props.size === "sm" ? 32 : 40;
      const [imgFailed, setImgFailed] = useState(false);
      const onError = useCallback(() => setImgFailed(true), []);
      const showImg = src && !imgFailed;

      return (
        <div
          style={{
            width: size,
            height: size,
            borderRadius: "50%",
            overflow: "hidden",
            backgroundColor: "var(--color-background-tertiary, #27272a)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          {showImg ? (
            <img
              src={src}
              alt={name}
              referrerPolicy="no-referrer"
              crossOrigin="anonymous"
              width={size}
              height={size}
              onError={onError}
              style={{ objectFit: "cover", width: size, height: size }}
            />
          ) : (
            <span
              style={{
                fontSize: size * 0.4,
                color: "var(--color-text-secondary, #a1a1aa)",
              }}
            >
              {initials}
            </span>
          )}
        </div>
      );
    },
  },
});

class ErrorBoundary extends Component<
  { children: ReactNode; resetKey?: unknown },
  { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidUpdate(prevProps: { children: ReactNode; resetKey?: unknown }) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey)
      this.setState({ error: null });
  }
  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            padding: 16,
            color: "#dc2626",
            fontFamily: "monospace",
            fontSize: 13,
          }}
        >
          Error: {this.state.error.message}
        </div>
      );
    }
    return this.props.children;
  }
}

function forceFullWidth(spec: Spec): Spec {
  if (!spec.elements) return spec;
  const elements = { ...spec.elements };
  for (const [key, el] of Object.entries(elements)) {
    if (el && typeof el === "object" && el.type === "Card" && el.props) {
      elements[key] = {
        ...el,
        props: { ...el.props, maxWidth: "full", centered: false },
      };
    }
  }
  return { ...spec, elements };
}

function applyHostContext(ctx: {
  theme?: string;
  styles?: { variables?: Record<string, string> };
}) {
  if (ctx.theme) {
    document.documentElement.setAttribute("data-theme", ctx.theme);
    document.documentElement.style.colorScheme = ctx.theme;
  }
  if (ctx.styles?.variables) {
    const root = document.documentElement;
    for (const [key, value] of Object.entries(ctx.styles.variables)) {
      root.style.setProperty(key, value);
    }
  }
}

function McpAppView() {
  const {
    spec,
    partialSpec,
    loading,
    connecting,
    streaming,
    error,
    app,
    connected,
  } = useJsonRenderApp({ name: "json-render", version: "1.0.0" });

  useEffect(() => {
    if (!app) return;
    const apply = applyHostContext as (ctx: unknown) => void;
    app.onhostcontextchanged = apply;
    if (connected) {
      const ctx = app.getHostContext?.();
      if (ctx) apply(ctx);
      if (!ctx?.theme) {
        const theme = matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light";
        document.documentElement.setAttribute("data-theme", theme);
        document.documentElement.style.colorScheme = theme;
      }
    }
    return () => {
      app.onhostcontextchanged = undefined;
    };
  }, [app, connected]);

  const sourceSpec = spec ?? partialSpec;
  const activeSpec = useMemo(
    () => (sourceSpec ? forceFullWidth(sourceSpec) : null),
    [sourceSpec],
  );
  const errorBanner = error ? (
    <div
      style={{
        padding: 16,
        color: "#dc2626",
        fontFamily: "monospace",
        fontSize: 13,
      }}
    >
      {error.message}
    </div>
  ) : null;

  if (!activeSpec) {
    return (
      errorBanner ?? (
        <div
          style={{
            padding: 16,
            color: "#6b7280",
            fontFamily: "sans-serif",
            fontSize: 14,
          }}
        >
          {connecting || loading || streaming
            ? "Loading..."
            : "No UI to display."}
        </div>
      )
    );
  }

  return (
    <>
      {errorBanner}
      <ErrorBoundary resetKey={activeSpec}>
        <JSONUIProvider
          key={spec ? "committed" : "preview"}
          registry={registry}
          initialState={activeSpec.state ?? {}}
        >
          <div className="w-full">
            <Renderer
              spec={activeSpec}
              registry={registry}
              loading={!spec && streaming}
            />
          </div>
        </JSONUIProvider>
      </ErrorBoundary>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <McpAppView />
  </ErrorBoundary>,
);
