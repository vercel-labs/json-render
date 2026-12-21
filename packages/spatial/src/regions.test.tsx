import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createStateStore, defineCatalog, type Spec } from "@json-render/core";
import { JSONUIProvider, Renderer, defineRegistry } from "@json-render/react";
import { schema } from "@json-render/react/schema";
import { z } from "zod";
import { spatialComponentDefinitions } from "./catalog";
import { MAX_DEPTH, spatialComponents } from "./components";

const catalog = defineCatalog(schema, {
  components: {
    ...spatialComponentDefinitions,
    Text: { props: z.object({ text: z.string() }), description: "Text" },
  },
  actions: {},
});
const { registry } = defineRegistry(catalog, {
  components: {
    ...spatialComponents,
    Text: ({ props }) => <p>{props.text}</p>,
  },
});

const originalRect = HTMLElement.prototype.getBoundingClientRect;
beforeEach(() => {
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const v = this.hasAttribute("data-spatial-view");
    const w = v ? 800 : 0;
    const h = v ? 480 : 0;
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: w,
      height: h,
      right: w,
      bottom: h,
      toJSON: () => ({}),
    } as DOMRect;
  };
});
afterEach(() => {
  HTMLElement.prototype.getBoundingClientRect = originalRect;
});

function nested(): Spec {
  return {
    root: "view",
    elements: {
      view: {
        type: "SpatialView",
        props: {
          focus: { $bindState: "/focus" },
          transitionMs: 0,
          label: "Map",
        },
        children: ["proposal"],
      },
      proposal: {
        type: "SpatialRegion",
        props: {
          title: "Proposal",
          summary: null,
          layout: "row",
          x: 0,
          y: 0,
          width: 2000,
          height: 1000,
        },
        children: ["people", "plan"],
      },
      people: {
        type: "SpatialRegion",
        props: { title: "People", summary: "Who is involved", detailAt: 500 },
        children: ["founder"],
      },
      founder: {
        type: "SpatialItem",
        props: { label: "Founder" },
        children: ["founderText"],
      },
      founderText: { type: "Text", props: { text: "Robotics engineer" } },
      plan: {
        type: "SpatialRegion",
        props: {
          title: "Plan",
          summary: "Phases",
          detailAt: 500,
          placement: { phase: { x: 10, y: 10, width: 50, height: 40 } },
        },
        children: ["phase"],
      },
      phase: {
        type: "SpatialItem",
        props: { label: "Phase one" },
        children: [],
      },
    },
  };
}

function setup(spec = nested()) {
  const store = createStateStore({ focus: null });
  render(
    <JSONUIProvider store={store} registry={registry}>
      <Renderer spec={spec} registry={registry} />
    </JSONUIProvider>,
  );
  return { store, view: screen.getByRole("group", { name: "Map" }) };
}

describe("SpatialRegion", () => {
  it("shows only titles and summaries until a region is large enough on screen", () => {
    setup();
    expect(
      screen.getByRole("button", { name: "People. Who is involved" }),
    ).toBeTruthy();
    expect(screen.queryByText("Robotics engineer")).toBeNull();
  });

  it("shows a region's children once the view focuses it", () => {
    const { store } = setup();
    act(() => store.set("/focus", "people"));
    expect(screen.getByText("Robotics engineer")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "People. Who is involved" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("selects only the innermost element on click, and Escape moves focus to the parent", () => {
    const { store, view } = setup();
    act(() => store.set("/focus", "people"));
    fireEvent.click(screen.getByText("Robotics engineer"));
    expect(store.get("/focus")).toBe("founder");
    fireEvent.keyDown(view, { key: "Escape" });
    expect(store.get("/focus")).toBe("people");
    fireEvent.keyDown(view, { key: "Escape" });
    expect(store.get("/focus")).toBe("proposal");
    fireEvent.keyDown(view, { key: "Escape" });
    expect(store.get("/focus")).toBeNull();
  });

  it("uses an explicit placement for a child when one is given", () => {
    const { store } = setup();
    act(() => store.set("/focus", "plan"));
    const phase = document.querySelector<HTMLElement>(
      '[data-spatial-item="phase"]',
    )!;
    const cell = phase.closest<HTMLElement>("[data-spatial-cell]")!;
    expect(cell.style.left).toBe("10px");
    expect(cell.style.width).toBe("50px");
    expect(phase.style.width).toBe("50px");
  });

  it("puts a plain catalog component in its layout cell, not over the title", () => {
    const spec = nested();
    spec.elements.people!.children = ["note", "founder"];
    spec.elements.note = { type: "Text", props: { text: "A note" } };
    const { store } = setup(spec);
    act(() => store.set("/focus", "people"));
    const cell = screen
      .getByText("A note")
      .closest<HTMLElement>("[data-spatial-cell]");
    expect(cell?.style.position).toBe("absolute");
    const founderCell = screen
      .getByText("Robotics engineer")
      .closest<HTMLElement>("[data-spatial-cell]")!;
    expect(founderCell).not.toBe(cell);
  });

  it("Escape still reaches the parent after zooming out unmounts the focused child", () => {
    const { store, view } = setup();
    act(() => store.set("/focus", "people"));
    fireEvent.click(screen.getByText("Robotics engineer"));
    expect(store.get("/focus")).toBe("founder");
    for (let i = 0; i < 30 && screen.queryByText("Robotics engineer"); i++)
      fireEvent.keyDown(view, { key: "-" });
    expect(screen.queryByText("Robotics engineer")).toBeNull();
    fireEvent.keyDown(view, { key: "Escape" });
    expect(store.get("/focus")).toBe("people");
  });

  it("keeps text readable on screen, and drops labels of regions far bigger than the view", () => {
    const { store } = setup();
    act(() => store.set("/focus", "plan"));
    act(() => store.set("/focus", "phase"));
    const world = document.querySelector<HTMLElement>("[data-spatial-world]")!;
    const zoom = Number(world.style.transform.match(/scale\(([\d.]+)\)/)![1]);
    const label = (key: string) =>
      document.querySelector<HTMLElement>(
        `[data-spatial-region="${key}"] > [aria-hidden="true"]`,
      )!;
    expect(label("proposal").style.visibility).toBe("hidden");
    expect(label("plan").style.visibility).toBe("hidden");
    act(() => store.set("/focus", null));
    const titles = [
      ...document.querySelectorAll<HTMLElement>("[data-spatial-title]"),
    ];
    const zoomOut = Number(
      world.style.transform.match(/scale\(([\d.]+)\)/)![1],
    );
    for (const t of titles) {
      const px = parseFloat(t.style.fontSize) * zoomOut;
      expect(px).toBeGreaterThanOrEqual(12 - 1e-6);
      expect(px).toBeLessThanOrEqual(34 + 1e-6);
    }
    expect(zoom).toBeGreaterThan(zoomOut);
    expect(label("proposal").style.visibility).toBe("");
    // Outlines are an inset shadow 1px wide on screen (a border would be rounded up before the zoom scales it).
    const people = document.querySelector<HTMLElement>(
      '[data-spatial-region="people"]',
    )!;
    expect(people.style.border).toBe("");
    const width = parseFloat(
      people.style.boxShadow.match(
        /inset 0(?:px)? 0(?:px)? 0(?:px)? ([\d.]+)px/,
      )![1]!,
    );
    expect(width * zoomOut).toBeCloseTo(1);
  });

  it("stops rendering children past the maximum depth", () => {
    const elements: Spec["elements"] = {
      view: {
        type: "SpatialView",
        props: { transitionMs: 0, label: "Map" },
        children: ["r0"],
      },
    };
    for (let i = 0; i <= MAX_DEPTH + 2; i++) {
      elements[`r${i}`] = {
        type: "SpatialRegion",
        props: {
          title: `Level ${i}`,
          detailAt: 0,
          ...(i === 0 ? { x: 0, y: 0, width: 1000, height: 1000 } : {}),
        },
        children: [`r${i + 1}`],
      };
    }
    setup({ root: "view", elements });
    expect(document.querySelectorAll("[data-spatial-region]").length).toBe(
      MAX_DEPTH + 1,
    );
  });
});
