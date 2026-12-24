import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/svelte";
import { shadcnComponentDefinitions } from "../src/catalog.js";
import LayoutHarness from "./test-fixtures/LayoutHarness.test.svelte";

afterEach(() => {
  cleanup();
});

function renderClasses(
  component: "Card" | "Grid" | "Stack",
  props: Record<string, unknown>,
): string[] {
  const { container } = render(LayoutHarness, { props: { component, props } });
  const className = container.firstElementChild?.getAttribute("class") ?? "";
  cleanup();
  return className.split(/\s+/).filter(Boolean);
}

const gridColClasses: Record<number, string[]> = {
  1: ["grid-cols-1"],
  2: ["grid-cols-1", "sm:grid-cols-2"],
  3: ["grid-cols-1", "sm:grid-cols-2", "lg:grid-cols-3"],
  4: ["grid-cols-1", "sm:grid-cols-2", "lg:grid-cols-4"],
  5: ["grid-cols-1", "sm:grid-cols-2", "md:grid-cols-3", "lg:grid-cols-5"],
  6: ["grid-cols-1", "sm:grid-cols-2", "md:grid-cols-3", "lg:grid-cols-6"],
};

describe("shadcn-svelte Grid and Stack layout", () => {
  it("steps Grid columns responsively for 1 through 6", () => {
    for (const [columns, expected] of Object.entries(gridColClasses)) {
      const classes = renderClasses("Grid", {
        columns: Number(columns),
        gap: "md",
      });
      expect(classes.filter((name) => name.includes("grid-cols"))).toEqual(
        expected,
      );
    }
  });

  it("lets Grid and Stack children shrink without overriding explicit min-w", () => {
    for (const [component, props] of [
      ["Grid", { columns: 3, gap: "md" }],
      [
        "Stack",
        {
          direction: "horizontal",
          gap: "md",
          align: "start",
          justify: "start",
        },
      ],
    ] as const) {
      const classes = renderClasses(component, props);
      expect(classes).toContain("min-w-0");
      expect(classes).toContain("[:where(&)>*]:min-w-0");
      expect(classes).not.toContain("[&>*]:min-w-0");
    }
  });

  it("stretches children of a vertical Stack unless align is set", () => {
    expect(renderClasses("Stack", {})).toContain("items-stretch");
    for (const props of [{ align: "start" }, { direction: "horizontal" }]) {
      const classes = renderClasses("Stack", props);
      expect(classes).toContain("items-start");
      expect(classes).not.toContain("items-stretch");
    }
  });

  it("maps the xl gap on Grid and Stack", () => {
    expect(renderClasses("Grid", { columns: 2, gap: "xl" })).toContain("gap-6");
    expect(
      renderClasses("Stack", {
        direction: "vertical",
        gap: "xl",
        align: "start",
        justify: "start",
      }),
    ).toContain("gap-6");
  });

  it("accepts and forwards className on Grid, Stack, and Card", () => {
    const cases = [
      [
        "Grid",
        { columns: 2, gap: "md", className: "custom-grid" },
        "custom-grid",
      ],
      [
        "Stack",
        {
          direction: "vertical",
          gap: "md",
          align: "start",
          justify: "start",
          className: "custom-stack",
        },
        "custom-stack",
      ],
      [
        "Card",
        {
          title: "Overview",
          description: null,
          maxWidth: null,
          centered: null,
          className: "custom-card",
        },
        "custom-card",
      ],
    ] as const;

    for (const [component, props, expectedClass] of cases) {
      expect(
        shadcnComponentDefinitions[component].props.safeParse(props).success,
      ).toBe(true);
      expect(renderClasses(component, props)).toContain(expectedClass);
    }
  });
});
