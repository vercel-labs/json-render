import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { createStateStore, defineCatalog, type Spec } from "@json-render/core";
import { JSONUIProvider, Renderer, defineRegistry } from "@json-render/react";
import { schema } from "@json-render/react/schema";
import { z } from "zod";
import { visualizationComponentDefinitions } from "./catalog";
import { visualizationComponents } from "./components";

const catalog = defineCatalog(schema, {
  components: {
    ...visualizationComponentDefinitions,
    Text: { props: z.object({ text: z.string() }), description: "Text" },
  },
  actions: {},
});
const { registry } = defineRegistry(catalog, {
  components: {
    ...visualizationComponents,
    Text: ({ props }) => <span>{props.text}</span>,
  },
});

function renderSpec(spec: Spec, state: Record<string, unknown> = {}) {
  const store = createStateStore(state);
  render(
    <JSONUIProvider store={store} registry={registry}>
      <Renderer spec={spec} registry={registry} />
    </JSONUIProvider>,
  );
  return store;
}

const graph = (extra: Record<string, unknown> = {}): Spec => ({
  root: "g",
  elements: {
    g: {
      type: "Graph",
      props: {
        label: "Structure",
        layout: "grid",
        columns: 2,
        edges: [
          {
            source: "foundation",
            target: "coop",
            label: "protects",
            line: "dashed",
            emphasis: "normal",
          },
          {
            source: "members",
            target: "coop",
            label: "own",
            line: "solid",
            emphasis: "strong",
          },
        ],
        legend: [{ label: "Ownership", line: "solid", emphasis: "strong" }],
        ...extra,
      },
      children: ["foundation", "coop", "members"],
    },
    foundation: {
      type: "GraphNode",
      props: { label: "Foundation" },
      children: ["ft"],
    },
    ft: { type: "Text", props: { text: "Foundation" } },
    coop: {
      type: "GraphNode",
      props: { label: "Co-op", col: 1, row: 1 },
      children: [],
      on: {
        press: {
          action: "setState",
          params: { statePath: "/picked", value: "coop" },
        },
      },
    },
    members: {
      type: "GraphNode",
      props: { label: "Members", appearance: "dashed" },
      children: [],
    },
  },
});

afterEach(() => vi.restoreAllMocks());

describe("Graph", () => {
  it("renders nodes, labelled edges, a legend and the relationships as text", () => {
    renderSpec(graph());
    expect(screen.getByRole("figure", { name: "Structure" })).toBeTruthy();
    expect(screen.getByText("protects", { selector: "text" })).toBeTruthy();
    expect(screen.getByText("Ownership")).toBeTruthy();
    const sentences = [
      ...document.querySelectorAll("figure ul:last-child li"),
    ].map((li) => li.textContent);
    expect(sentences).toEqual([
      "Foundation protects Co-op",
      "Members own Co-op",
    ]);
  });

  it("places a node where it asks, and the rest in reading order", () => {
    renderSpec(graph());
    const coop = document.querySelector<HTMLElement>(
      '[data-graph-node="coop"]',
    )!;
    expect(coop.style.left).toBe(`${180 + 72}px`);
    expect(coop.style.top).toBe(`${72 + 64}px`);
    const members = document.querySelector<HTMLElement>(
      '[data-graph-node="members"]',
    )!;
    expect(members.style.left).toBe(`${180 + 72}px`);
    expect(members.style.top).toBe("0px");
  });

  it("makes a node a button only when its press event is bound", () => {
    const store = renderSpec(graph());
    expect(screen.queryByRole("button", { name: "Foundation" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Co-op" }));
    expect(store.get("/picked")).toBe("coop");
  });

  it("warns once about edges to missing nodes", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    renderSpec(
      graph({
        edges: [
          {
            source: "foundation",
            target: "ghost",
            label: null,
            line: null,
            emphasis: null,
          },
        ],
      }),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("foundation -> ghost"),
    );
  });
});

describe("Timeline", () => {
  it("is an ordered list that marks the current step and states each status in words", () => {
    renderSpec({
      root: "t",
      elements: {
        t: {
          type: "Timeline",
          props: { label: "Phases", orientation: "vertical" },
          children: ["m1", "m2"],
        },
        m1: {
          type: "Milestone",
          props: { title: "Discovery", label: "1", status: "done" },
          children: [],
        },
        m2: {
          type: "Milestone",
          props: { title: "Focus", label: "2", status: "current" },
          children: [],
        },
      },
    });
    const list = screen.getByRole("list", { name: "Phases" });
    expect(list.tagName).toBe("OL");
    expect(
      screen.getByText("Focus").closest("li")!.getAttribute("aria-current"),
    ).toBe("step");
    expect(screen.getByText("(Done)", { exact: false })).toBeTruthy();
    const connectors = [
      ...list.querySelectorAll("li > div[aria-hidden] > span"),
    ].length;
    expect(connectors).toBe(3); // two dots, one connector between them
  });
});

describe("catalog limits", () => {
  it("rejects oversized graphs and out-of-range positions", () => {
    const tooMany = graph({
      edges: Array.from({ length: 501 }, () => ({
        source: "a",
        target: "b",
        label: null,
        line: null,
        emphasis: null,
      })),
    });
    expect(catalog.validate(tooMany).success).toBe(false);
    const far = graph();
    far.elements.coop!.props = {
      label: "Co-op",
      col: 1000,
      row: 0,
      appearance: null,
    };
    expect(catalog.validate(far).success).toBe(false);
  });
});
