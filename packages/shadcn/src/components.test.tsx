import { describe, expect, it } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StateProvider, ValidationProvider } from "@json-render/react";
import type { EventHandle } from "@json-render/react";

import { shadcnComponents } from "./components";
import { shadcnComponentDefinitions, type ShadcnProps } from "./catalog";

const noop = () => {};

function eventHandle(): EventHandle {
  return { emit: noop, shouldPreventDefault: false, bound: false };
}

type ComponentFn<P> = (props: {
  props: P;
  children?: ReactNode;
  emit: (event: string) => void;
  on: (event: string) => EventHandle;
}) => ReactNode;

function classNameOf<P>(component: ComponentFn<P>, props: P): string {
  const element = component({
    props,
    emit: noop,
    on: eventHandle,
  }) as ReactElement<{ className?: string }>;
  return element.props.className ?? "";
}

function gridClassName(props: Partial<ShadcnProps<"Grid">>): string {
  return classNameOf(shadcnComponents.Grid, {
    columns: null,
    gap: null,
    className: null,
    ...props,
  });
}

function stackClassName(props: Partial<ShadcnProps<"Stack">>): string {
  return classNameOf(shadcnComponents.Stack, {
    direction: null,
    gap: null,
    align: null,
    justify: null,
    className: null,
    ...props,
  });
}

function tokens(className: string): string[] {
  return className.split(/\s+/).filter(Boolean);
}

const STATIC_GRID_COL = /^(sm:|md:|lg:|xl:|2xl:)?grid-cols-\d+$/;

function gridColClasses(props: Partial<ShadcnProps<"Grid">>): string[] {
  return tokens(gridClassName(props)).filter((token) =>
    STATIC_GRID_COL.test(token),
  );
}

describe("Grid", () => {
  it("keeps a single column static", () => {
    expect(gridColClasses({ columns: 1 })).toEqual(["grid-cols-1"]);
  });

  it("collapses two columns to one on mobile", () => {
    expect(gridColClasses({ columns: 2 })).toEqual([
      "grid-cols-1",
      "sm:grid-cols-2",
    ]);
  });

  it("steps three columns up at sm and lg", () => {
    expect(gridColClasses({ columns: 3 })).toEqual([
      "grid-cols-1",
      "sm:grid-cols-2",
      "lg:grid-cols-3",
    ]);
  });

  it("steps four columns up at sm and lg", () => {
    expect(gridColClasses({ columns: 4 })).toEqual([
      "grid-cols-1",
      "sm:grid-cols-2",
      "lg:grid-cols-4",
    ]);
  });

  it("steps five columns up through md and lg", () => {
    expect(gridColClasses({ columns: 5 })).toEqual([
      "grid-cols-1",
      "sm:grid-cols-2",
      "md:grid-cols-3",
      "lg:grid-cols-5",
    ]);
  });

  it("steps six columns up through md and lg", () => {
    expect(gridColClasses({ columns: 6 })).toEqual([
      "grid-cols-1",
      "sm:grid-cols-2",
      "md:grid-cols-3",
      "lg:grid-cols-6",
    ]);
  });

  it("defaults to a single column", () => {
    expect(gridColClasses({})).toEqual(["grid-cols-1"]);
  });

  it("clamps out-of-range column counts to the static scale", () => {
    expect(gridColClasses({ columns: 0 })).toEqual(["grid-cols-1"]);
    expect(gridColClasses({ columns: -3 })).toEqual(["grid-cols-1"]);
    expect(gridColClasses({ columns: 9 })).toEqual(
      gridColClasses({ columns: 6 }),
    );
  });

  it("only emits full static Tailwind class strings", () => {
    for (const columns of [1, 2, 3, 4, 5, 6]) {
      const className = gridClassName({ columns });
      expect(className).not.toContain("${");
      for (const token of tokens(className)) {
        if (token.includes("grid-cols")) {
          expect(STATIC_GRID_COL.test(token)).toBe(true);
        }
      }
    }
  });

  it("adds min-w-0 to the grid and its items", () => {
    const classes = tokens(gridClassName({ columns: 3 }));
    expect(classes).toContain("min-w-0");
    expect(classes).toContain("[:where(&)>*]:min-w-0");
    expect(classes).not.toContain("[&>*]:min-w-0");
  });

  it("keeps gap and custom classes", () => {
    const classes = tokens(
      gridClassName({ columns: 2, gap: "lg", className: "my-grid" }),
    );
    expect(classes).toContain("gap-4");
    expect(classes).toContain("my-grid");
  });
});

describe("Stack", () => {
  it("is a vertical flex column with min-w-0 by default", () => {
    const classes = tokens(stackClassName({}));
    expect(classes).toContain("flex");
    expect(classes).toContain("flex-col");
    expect(classes).toContain("min-w-0");
    expect(classes).toContain("[:where(&)>*]:min-w-0");
    expect(classes).not.toContain("[&>*]:min-w-0");
    expect(classes).toContain("gap-3");
    expect(classes).toContain("items-start");
  });

  it("wraps when horizontal", () => {
    const classes = tokens(stackClassName({ direction: "horizontal" }));
    expect(classes).toContain("flex-row");
    expect(classes).toContain("flex-wrap");
    expect(classes).not.toContain("flex-col");
  });

  it("keeps min-w-0 when horizontal", () => {
    const classes = tokens(stackClassName({ direction: "horizontal" }));
    expect(classes).toContain("min-w-0");
    expect(classes).toContain("[:where(&)>*]:min-w-0");
    expect(classes).not.toContain("[&>*]:min-w-0");
  });

  it("maps gap, align, justify and custom classes", () => {
    const classes = tokens(
      stackClassName({
        gap: "xl",
        align: "center",
        justify: "between",
        className: "my-stack",
      }),
    );
    expect(classes).toContain("gap-6");
    expect(classes).toContain("items-center");
    expect(classes).toContain("justify-between");
    expect(classes).toContain("my-stack");
  });

  it("renders children inside the container", () => {
    const child = <span data-testid="child" />;
    const element = shadcnComponents.Stack({
      props: {
        direction: null,
        gap: null,
        align: null,
        justify: null,
        className: null,
      },
      children: child,
      emit: noop,
      on: eventHandle,
    }) as ReactElement<{ children?: ReactNode }>;
    expect(element.props.children).toBe(child);
  });
});

type Specificity = [number, number, number];

/**
 * Tailwind expands `[:where(&)>*]:min-w-0` into `:where(.host) > *`, which has
 * zero specificity. A direct child's own utility (`.min-w-9`, `.sm\:min-w-\[320px\]`)
 * is one class selector, so it always wins the cascade and keeps the explicit
 * minimum width the component author intended.
 */
function childMinWidthRule(className: string): string {
  const token = tokens(className).find(
    (candidate) => candidate.includes("&") && candidate.endsWith(":min-w-0"),
  );
  expect(token).toBeDefined();
  const variant = /^\[(.+)\]:min-w-0$/.exec(token ?? "")?.[1];
  expect(variant).toBeDefined();
  return (variant ?? "").split("&").join(".host");
}

function specificity(selector: string): Specificity {
  // `:where(...)` never contributes specificity, so drop it entirely.
  const scoped = selector.replace(/:where\([^)]*\)/g, " ");
  const ids = scoped.match(/#[\w-]+/g)?.length ?? 0;
  const classes =
    (scoped.match(/\.[\w-]+/g)?.length ?? 0) +
    (scoped.match(/\[[^\]]*\]/g)?.length ?? 0);
  const types = scoped.match(/(?:^|[\s>+~])[a-z][\w-]*/g)?.length ?? 0;
  return [ids, classes, types];
}

function compareSpecificity(a: Specificity, b: Specificity): number {
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) {
      return left - right;
    }
  }
  return 0;
}

describe("min-w-0 child cascade", () => {
  const containers = () =>
    [
      ["Grid", gridClassName({ columns: 3 })],
      ["Stack", stackClassName({ direction: "horizontal" })],
    ] as const;

  it("targets direct children with a zero-specificity rule", () => {
    for (const [, className] of containers()) {
      expect(childMinWidthRule(className)).toBe(":where(.host)>*");
    }
  });

  it("lets a child's explicit min-w-* win over the container rule", () => {
    // One class = (0,1,0), whether plain (`min-w-9`) or responsive
    // (`sm:min-w-[320px]`).
    const childUtility = specificity(".min-w-9");
    expect(childUtility).toEqual([0, 1, 0]);

    for (const [, className] of containers()) {
      const childRule = specificity(childMinWidthRule(className));
      expect(childRule).toEqual([0, 0, 0]);
      expect(compareSpecificity(childRule, childUtility)).toBeLessThan(0);
    }
  });

  it("would tie with the child utility without :where()", () => {
    // The previous `[&>*]:min-w-0` expands to `.host>*`, tying with the child
    // utility and letting stylesheet order decide, which is the regression.
    expect(
      compareSpecificity(specificity(".host>*"), specificity(".min-w-9")),
    ).toBe(0);
  });
});

const radioProps = {
  label: "Result",
  name: "result",
  options: ["Pass", "Fail"],
  value: null,
  checks: null,
  validateOn: null,
};

function renderRadio(props: Partial<ShadcnProps<"Radio">>) {
  return render(
    <StateProvider>
      <ValidationProvider>
        <shadcnComponents.Radio
          props={{ ...radioProps, ...props }}
          emit={noop}
          on={eventHandle}
        />
      </ValidationProvider>
    </StateProvider>,
  );
}

describe("Radio", () => {
  it("accepts specs without direction, keeps vertical layout, and preserves both-axis arrow navigation", async () => {
    expect(
      shadcnComponentDefinitions.Radio.props.safeParse(radioProps).success,
    ).toBe(true);
    renderRadio({});
    const group = screen.getByRole("radiogroup");
    expect(group.getAttribute("aria-orientation")).toBeNull();
    expect(group.className).toBe("grid gap-3");
    const [first, second] = screen.getAllByRole("radio");
    act(() => {
      first!.focus();
    });
    fireEvent.keyDown(first!, { key: "ArrowRight" });
    await waitFor(() => expect(document.activeElement).toBe(second));
    fireEvent.keyDown(second!, { key: "ArrowUp" });
    await waitFor(() => expect(document.activeElement).toBe(first));
  });

  it("renders options horizontally when direction is horizontal", () => {
    renderRadio({ direction: "horizontal" });
    const group = screen.getByRole("radiogroup");
    expect(group.getAttribute("aria-orientation")).toBe("horizontal");
    expect(group.className).toBe("flex flex-wrap items-center gap-4");
  });
});

const cardProps = {
  title: "Overview",
  description: null,
  maxWidth: null,
  centered: null,
  className: null,
};

function cardContentClassName(props: Partial<ShadcnProps<"Card">>) {
  const card = shadcnComponents.Card({
    props: { ...cardProps, ...props },
    emit: noop,
    on: eventHandle,
  }) as ReactElement<{ children: ReactNode[] }>;
  const content = card.props.children[1] as ReactElement<{
    className?: string;
  }>;
  return content.props.className ?? "";
}

describe("Card", () => {
  it("accepts specs without gap and maps the content gap", () => {
    expect(
      shadcnComponentDefinitions.Card.props.safeParse(cardProps).success,
    ).toBe(true);
    expect(cardContentClassName({})).toBe("flex flex-col gap-3");
    expect(cardContentClassName({ gap: "none" })).toBe("flex flex-col gap-0");
    expect(cardContentClassName({ gap: "sm" })).toBe("flex flex-col gap-1.5");
    expect(cardContentClassName({ gap: "lg" })).toBe("flex flex-col gap-5");
  });
});
