import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createStateStore, defineCatalog, type Spec } from "@json-render/core";
import { JSONUIProvider, Renderer, defineRegistry } from "@json-render/react";
import { schema } from "@json-render/react/schema";
import { z } from "zod";
import { spatialComponentDefinitions } from "./catalog";
import { spatialComponents } from "./components";
import { cameraTransform, fitRect } from "./camera";

const catalog = defineCatalog(schema, {
  components: {
    ...spatialComponentDefinitions,
    Text: { props: z.object({ text: z.string() }), description: "Text" },
    Field: { props: z.object({ label: z.string() }), description: "Input" },
  },
  actions: {},
});
const { registry } = defineRegistry(catalog, {
  components: {
    ...spatialComponents,
    Text: ({ props }) => <p>{props.text}</p>,
    Field: ({ props }) => <input aria-label={props.label} />,
  },
});

const viewport = { width: 800, height: 480 };
const originalRect = HTMLElement.prototype.getBoundingClientRect;
beforeEach(() => {
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const isView = this.hasAttribute("data-spatial-view");
    const w = isView ? viewport.width : 0;
    const h = isView ? viewport.height : 0;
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

const spec = (focus: unknown = { $bindState: "/focus" }): Spec => ({
  root: "view",
  elements: {
    view: {
      type: "SpatialView",
      props: { focus, transitionMs: 0, label: "Map" },
      children: ["left", "right"],
    },
    left: {
      type: "SpatialItem",
      props: { x: 0, y: 0, width: 100, height: 100, label: "Left" },
      children: ["leftText", "leftField"],
      on: {
        press: {
          action: "setState",
          params: { statePath: "/pressed", value: "left" },
        },
      },
    },
    leftText: { type: "Text", props: { text: "Left content" } },
    leftField: { type: "Field", props: { label: "Note" } },
    right: {
      type: "SpatialItem",
      props: { x: 1000, y: 0, width: 100, height: 100, label: "Right" },
      children: [],
    },
  },
});

function setup(
  initial: Record<string, unknown> = { focus: null },
  s: Spec = spec(),
) {
  const store = createStateStore(initial);
  render(
    <JSONUIProvider store={store} registry={registry}>
      <Renderer spec={s} registry={registry} />
    </JSONUIProvider>,
  );
  const world = () =>
    document.querySelector<HTMLElement>("[data-spatial-world]")!;
  const view = screen.getByRole("group", { name: "Map" });
  return { store, world, view };
}

const expected = (rect: {
  x: number;
  y: number;
  width: number;
  height: number;
}) => cameraTransform(fitRect(rect, viewport, 24), viewport);

describe("SpatialView", () => {
  it("renders catalog components inside items and fits every item when nothing is focused", () => {
    const { world } = setup();
    expect(screen.getByText("Left content")).toBeTruthy();
    expect(world().style.transform).toBe(
      expected({ x: 0, y: 0, width: 1100, height: 100 }),
    );
  });

  it("fits the focused item and writes the selection back to bound state", () => {
    const { store, world } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Right" }));
    expect(store.get("/focus")).toBe("right");
    expect(world().style.transform).toBe(
      expected({ x: 1000, y: 0, width: 100, height: 100 }),
    );
  });

  it("follows focus set from state, which is how deep links work", () => {
    const { store, world } = setup();
    act(() => store.set("/focus", "left"));
    expect(world().style.transform).toBe(
      expected({ x: 0, y: 0, width: 100, height: 100 }),
    );
  });

  it("emits press through the item's on binding", () => {
    const { store } = setup();
    fireEvent.click(screen.getByText("Left content"));
    expect(store.get("/pressed")).toBe("left");
    expect(store.get("/focus")).toBe("left");
  });

  it("clears focus with Escape and zooms with the keyboard", () => {
    const { store, world, view } = setup({ focus: "right" });
    fireEvent.keyDown(view, { key: "Escape" });
    expect(store.get("/focus")).toBeNull();
    const before = world().style.transform;
    fireEvent.keyDown(view, { key: "+" });
    expect(world().style.transform).not.toBe(before);
    fireEvent.keyDown(view, { key: "0" });
    expect(world().style.transform).toBe(
      expected({ x: 0, y: 0, width: 1100, height: 100 }),
    );
  });

  it("works without a binding, keeping focus locally", () => {
    const { world } = setup({}, spec(null));
    fireEvent.keyDown(screen.getByRole("button", { name: "Left" }), {
      key: "Enter",
    });
    expect(world().style.transform).toBe(
      expected({ x: 0, y: 0, width: 100, height: 100 }),
    );
  });

  it("selects with Enter after a pointer drag, while the click that ends the drag selects nothing", () => {
    const { store, view } = setup();
    const right = screen.getByRole("button", { name: "Right" });
    fireEvent.pointerDown(view, {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerMove(view, { pointerId: 1, clientX: 60, clientY: 10 });
    fireEvent.pointerUp(view, { pointerId: 1 });
    fireEvent.click(right);
    expect(store.get("/focus")).toBeNull();
    fireEvent.keyDown(right, { key: "Enter" });
    expect(store.get("/focus")).toBe("right");
  });

  it("moves the camera to a new focus after the user panned", () => {
    const { store, world, view } = setup({ focus: "left" });
    fireEvent.keyDown(view, { key: "ArrowRight" });
    act(() => store.set("/focus", "right"));
    expect(world().style.transform).toBe(
      expected({ x: 1000, y: 0, width: 100, height: 100 }),
    );
  });

  it("leaves keys typed into a field inside an item to the field", () => {
    const { world } = setup();
    const before = world().style.transform;
    const field = screen.getByRole("textbox", { name: "Note" });
    for (const key of ["0", "+", "-", "=", "Escape"]) {
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      });
      field.dispatchEvent(event);
      expect(event.defaultPrevented, key).toBe(false);
    }
    expect(world().style.transform).toBe(before);
  });
});

describe("catalog limits", () => {
  it("rejects sizes and coordinates outside the allowed range", () => {
    const bad = spec();
    bad.elements.right!.props = {
      x: 1e9,
      y: 0,
      width: 1e9,
      height: 100,
      label: null,
      appearance: null,
    };
    const result = catalog.validate(bad);
    expect(result.success).toBe(false);
  });
});
