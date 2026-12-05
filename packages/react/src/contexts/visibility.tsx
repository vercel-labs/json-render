"use client";

import React, {
  createContext,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import {
  evaluateVisibility,
  type ComputedFunction,
  type DirectiveRegistry,
  type VisibilityCondition,
  type VisibilityContext as CoreVisibilityContext,
} from "@json-render/core";
import { useStateStore } from "./state";

/**
 * Visibility context value
 */
export interface VisibilityContextValue {
  /** Evaluate a visibility condition */
  isVisible: (condition: VisibilityCondition | undefined) => boolean;
  /** The underlying visibility context */
  ctx: CoreVisibilityContext;
}

const VisibilityContext = createContext<VisibilityContextValue | null>(null);

/**
 * Props for VisibilityProvider
 */
export interface VisibilityProviderProps {
  children: ReactNode;
  /** Named functions for `$computed` expressions inside conditions. */
  functions?: Record<string, ComputedFunction>;
  /** Custom directives available to condition operands. */
  directives?: DirectiveRegistry;
}

/**
 * Provider for visibility evaluation
 */
export function VisibilityProvider({
  children,
  functions,
  directives,
}: VisibilityProviderProps): React.ReactElement {
  const { state } = useStateStore();

  // Conditions can read `$value` and directive operands, so this context
  // carries the same registries the renderer resolves props with.
  const ctx: CoreVisibilityContext = useMemo(
    () => ({
      stateModel: state,
      functions,
      directives,
    }),
    [state, functions, directives],
  );

  const isVisible = useMemo(
    () => (condition: VisibilityCondition | undefined) =>
      evaluateVisibility(condition, ctx),
    [ctx],
  );

  const value = useMemo<VisibilityContextValue>(
    () => ({ isVisible, ctx }),
    [isVisible, ctx],
  );

  return (
    <VisibilityContext.Provider value={value}>
      {children}
    </VisibilityContext.Provider>
  );
}

/**
 * Hook to access visibility evaluation
 */
export function useVisibility(): VisibilityContextValue {
  const ctx = useContext(VisibilityContext);
  if (!ctx) {
    throw new Error("useVisibility must be used within a VisibilityProvider");
  }
  return ctx;
}

/**
 * Hook to check if a condition is visible
 */
export function useIsVisible(
  condition: VisibilityCondition | undefined,
): boolean {
  const { isVisible } = useVisibility();
  return isVisible(condition);
}
