import { describe, it, expect } from "vitest";
import React from "react";
import { render, renderHook, screen } from "@testing-library/react";
import { z } from "zod";
import {
  defineDirective,
  resolvePropValue,
  type DirectiveDefinition,
  type VisibilityCondition,
} from "@json-render/core";
import { VisibilityProvider, useVisibility, useIsVisible } from "./visibility";
import { StateProvider } from "./state";
import {
  JSONUIProvider,
  Renderer,
  type ComponentRenderProps,
} from "../renderer";

const createWrapper =
  (data: Record<string, unknown> = {}) =>
  ({ children }: { children: React.ReactNode }) => (
    <StateProvider initialState={data}>
      <VisibilityProvider>{children}</VisibilityProvider>
    </StateProvider>
  );

describe("useVisibility", () => {
  it("provides isVisible function", () => {
    const { result } = renderHook(() => useVisibility(), {
      wrapper: createWrapper(),
    });

    expect(typeof result.current.isVisible).toBe("function");
  });

  it("provides visibility context", () => {
    const { result } = renderHook(() => useVisibility(), {
      wrapper: createWrapper({ test: true }),
    });

    expect(result.current.ctx.stateModel).toEqual({ test: true });
  });
});

describe("useIsVisible", () => {
  it("returns true for undefined condition", () => {
    const { result } = renderHook(() => useIsVisible(undefined), {
      wrapper: createWrapper(),
    });

    expect(result.current).toBe(true);
  });

  it("returns true for true condition", () => {
    const { result } = renderHook(() => useIsVisible(true), {
      wrapper: createWrapper(),
    });

    expect(result.current).toBe(true);
  });

  it("returns false for false condition", () => {
    const { result } = renderHook(() => useIsVisible(false), {
      wrapper: createWrapper(),
    });

    expect(result.current).toBe(false);
  });

  it("evaluates $state conditions against data", () => {
    const { result: trueResult } = renderHook(
      () => useIsVisible({ $state: "/isVisible" }),
      { wrapper: createWrapper({ isVisible: true }) },
    );
    expect(trueResult.current).toBe(true);

    const { result: falseResult } = renderHook(
      () => useIsVisible({ $state: "/isVisible" }),
      { wrapper: createWrapper({ isVisible: false }) },
    );
    expect(falseResult.current).toBe(false);
  });

  it("evaluates equality conditions", () => {
    const { result } = renderHook(
      () => useIsVisible({ $state: "/count", eq: 1 }),
      { wrapper: createWrapper({ count: 1 }) },
    );

    expect(result.current).toBe(true);
  });

  it("evaluates array conditions (implicit AND)", () => {
    const { result } = renderHook(
      () =>
        useIsVisible([
          { $state: "/user/isAdmin" },
          { $state: "/count", eq: 5 },
        ]),
      { wrapper: createWrapper({ user: { isAdmin: true }, count: 5 }) },
    );

    expect(result.current).toBe(true);
  });
});

function Text({ element }: ComponentRenderProps<{ text: unknown }>) {
  return <span data-testid="text">{String(element.props.text)}</span>;
}

function Probe({ condition }: { condition: VisibilityCondition }) {
  const visible = useIsVisible(condition);
  return <span data-testid="probe">{String(visible)}</span>;
}

const registry = { Text };

function renderWithCondition(
  condition: VisibilityCondition,
  options: {
    functions?: Record<string, (args: Record<string, unknown>) => unknown>;
    directives?: DirectiveDefinition[];
  } = {},
) {
  return render(
    <JSONUIProvider registry={registry} initialState={{ n: 2 }} {...options}>
      <Probe condition={condition} />
      <Renderer
        spec={{
          root: "text",
          elements: {
            text: {
              type: "Text",
              props: { text: "shown" },
              visible: condition,
              children: [],
            },
          },
        }}
        registry={registry}
      />
    </JSONUIProvider>,
  );
}

describe("useIsVisible agrees with the renderer", () => {
  it("resolves a registered $computed in a $value condition", () => {
    const condition: VisibilityCondition = {
      $value: { $computed: "double", args: { n: { $state: "/n" } } },
      eq: 4,
    };

    renderWithCondition(condition, {
      functions: { double: (args) => Number(args.n) * 2 },
    });

    expect(screen.getByTestId("probe").textContent).toBe("true");
    expect(screen.queryByTestId("text")).not.toBeNull();
  });

  it("resolves a registered directive in a $value condition", () => {
    const double = defineDirective({
      name: "$double",
      schema: z.object({ $double: z.unknown() }),
      resolve: (value, ctx) =>
        Number(
          resolvePropValue((value as Record<string, unknown>).$double, ctx),
        ) * 2,
    });
    const condition: VisibilityCondition = {
      $value: { $double: { $state: "/n" } },
      eq: 4,
    };

    renderWithCondition(condition, { directives: [double] });

    expect(screen.getByTestId("probe").textContent).toBe("true");
    expect(screen.queryByTestId("text")).not.toBeNull();
  });
});
