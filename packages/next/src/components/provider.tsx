"use client";

import React, { createContext, useContext, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ComponentRegistry } from "@json-render/react";

/**
 * Context value holding the component registry, action handlers,
 * and the Next.js router navigate function.
 */
export interface NextAppContextValue {
  registry: ComponentRegistry;
  handlers?: Record<
    string,
    (params: Record<string, unknown>) => Promise<unknown> | unknown
  >;
  navigate: (href: string) => void;
}

const NextAppContext = createContext<NextAppContextValue | null>(null);

/**
 * Props for NextAppProvider.
 */
export interface NextAppProviderProps {
  /** Component registry for rendering */
  registry: ComponentRegistry;
  /** Action handlers */
  handlers?: Record<
    string,
    (params: Record<string, unknown>) => Promise<unknown> | unknown
  >;
  children: ReactNode;
}

/**
 * Provider that holds the component registry and action handlers
 * for the entire json-render Next.js application.
 *
 * Wrap your route layout with this provider:
 *
 * ```tsx
 * // app/[[...slug]]/layout.tsx
 * import { NextAppProvider } from "@json-render/next";
 * import { registry, handlers } from "@/lib/registry";
 *
 * export default function Layout({ children }) {
 *   return (
 *     <NextAppProvider registry={registry} handlers={handlers}>
 *       {children}
 *     </NextAppProvider>
 *   );
 * }
 * ```
 */
const SAFE_ROUTE_BASE = "https://json-render.invalid";

/**
 * Normalize an in-app route href to a safe same-origin path, rejecting
 * executable schemes, external origins, backslashes, and control characters.
 */
export function normalizeSafeRouteHref(href: unknown): string | null {
  if (typeof href !== "string") return null;
  const trimmed = href.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\\]/.test(trimmed)) return null;
  if (trimmed.startsWith("?") || trimmed.startsWith("#")) return trimmed;
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  try {
    const url = new URL(trimmed, SAFE_ROUTE_BASE);
    if (
      url.origin !== SAFE_ROUTE_BASE ||
      !url.pathname.startsWith("/") ||
      url.pathname.startsWith("//")
    ) {
      return null;
    }
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

export function NextAppProvider({
  registry,
  handlers,
  children,
}: NextAppProviderProps) {
  const router = useRouter();
  const navigate = React.useCallback(
    (href: string) => {
      const safeHref = normalizeSafeRouteHref(href);
      if (safeHref) router.push(safeHref);
    },
    [router],
  );

  const value = React.useMemo(
    () => ({ registry, handlers, navigate }),
    [registry, handlers, navigate],
  );

  return (
    <NextAppContext.Provider value={value}>{children}</NextAppContext.Provider>
  );
}

/**
 * Hook to access the NextApp context.
 * Must be used within a NextAppProvider.
 */
export function useNextApp(): NextAppContextValue {
  const ctx = useContext(NextAppContext);
  if (!ctx) {
    throw new Error(
      "[json-render/next] useNextApp must be used within a <NextAppProvider>. " +
        "Wrap your root layout with <NextAppProvider registry={...} handlers={...}>.",
    );
  }
  return ctx;
}
