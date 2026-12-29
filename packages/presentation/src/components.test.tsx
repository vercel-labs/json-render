import { describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStateStore, defineCatalog, type Spec } from "@json-render/core";
import {
  JSONUIProvider,
  Renderer,
  defineRegistry,
  useStateValue,
} from "@json-render/react";
import { schema } from "@json-render/react/schema";
import { z } from "zod";
import { presentationComponentDefinitions } from "./catalog";
import { presentationComponents } from "./components";

const catalog = defineCatalog(schema, {
  components: {
    ...presentationComponentDefinitions,
    Text: { props: z.object({ text: z.string() }), description: "Text" },
    FocusProbe: { props: z.object({}), description: "Shows /focus" },
  },
  actions: {},
});
function FocusProbe() {
  const focus = useStateValue<string>("/focus");
  return <output aria-label="stage focus">{focus ?? "none"}</output>;
}
const { registry } = defineRegistry(catalog, {
  components: {
    ...presentationComponents,
    Text: ({ props }) => <p>{props.text}</p>,
    FocusProbe: () => <FocusProbe />,
  },
});

const enter = (focus: string) => ({
  enter: { action: "setState", params: { statePath: "/focus", value: focus } },
});

function deck(stage = false): Spec {
  return {
    root: "deck",
    elements: {
      deck: {
        type: "Presentation",
        props: {
          scene: { $bindState: "/scene" },
          label: "Walkthrough",
          transitionMs: 0,
        },
        children: ["problem", "product", "people"],
        ...(stage ? { slots: { stage: ["probe"] } } : {}),
      },
      probe: { type: "FocusProbe", props: {} },
      problem: {
        type: "Scene",
        props: { title: "Where help is missing", summary: null },
        children: ["t1"],
        on: enter("problem"),
      },
      t1: { type: "Text", props: { text: "Avoidable suffering" } },
      product: {
        type: "Scene",
        props: {
          title: "Actionable intelligence",
          summary: "Repair and advocacy",
        },
        children: [],
        on: enter("product"),
      },
      people: {
        type: "Scene",
        props: { title: "Organization", summary: null },
        children: [],
        on: enter("people"),
      },
    },
  };
}

function setup(
  spec = deck(),
  state: Record<string, unknown> = { scene: null },
) {
  const store = createStateStore(state);
  render(
    <JSONUIProvider store={store} registry={registry}>
      <Renderer spec={spec} registry={registry} />
    </JSONUIProvider>,
  );
  return { store, root: screen.getByRole("region", { name: "Walkthrough" }) };
}
const visibleScene = () =>
  document
    .querySelector("[data-scene-active] > section[data-scene]")
    ?.getAttribute("data-scene");

describe("Presentation", () => {
  it("shows the first scene, announces it, and fires its enter event", () => {
    const { store } = setup();
    expect(visibleScene()).toBe("problem");
    expect(
      screen.getByText("Scene 1 of 3: Where help is missing"),
    ).toBeTruthy();
    expect(store.get("/focus")).toBe("problem");
  });

  it("moves with the keyboard and writes the scene back to bound state", () => {
    const { store, root } = setup();
    fireEvent.keyDown(root, { key: "ArrowRight" });
    expect(store.get("/scene")).toBe("product");
    expect(visibleScene()).toBe("product");
    expect(store.get("/focus")).toBe("product");
    fireEvent.keyDown(root, { key: "End" });
    expect(store.get("/scene")).toBe("people");
    fireEvent.keyDown(root, { key: "ArrowRight" });
    expect(store.get("/scene")).toBe("people");
    fireEvent.keyDown(root, { key: "Home" });
    expect(store.get("/scene")).toBe("problem");
  });

  it("opens a scene from the overview", () => {
    const { store, root } = setup();
    fireEvent.keyDown(root, { key: "o" });
    fireEvent.click(screen.getByRole("button", { name: /Organization/ }));
    expect(store.get("/scene")).toBe("people");
    expect(screen.queryByRole("navigation", { name: "Scenes" })).toBeNull();
  });

  it("starts at a scene set in state, which is how deep links work", () => {
    setup(deck(), { scene: "product" });
    expect(visibleScene()).toBe("product");
    expect(screen.getByText("2 of 3")).toBeTruthy();
  });

  it("keeps the stage across scenes and lets scenes drive it through actions", () => {
    const { root } = setup(deck(true));
    const stage = screen.getByRole("status", { name: "stage focus" });
    expect(stage.textContent).toBe("problem");
    fireEvent.keyDown(root, { key: "PageDown" });
    expect(screen.getByRole("status", { name: "stage focus" })).toBe(stage);
    expect(stage.textContent).toBe("product");
  });

  it("gives a stage a default height when none is set, and lets plain scenes fit their content", () => {
    const { root } = setup(deck(true));
    expect(root.style.height).toBe("560px");
    cleanup();
    expect(setup(deck()).root.style.height).toBe("");
  });

  it("fades between scenes instead of switching instantly", () => {
    const spec = deck();
    spec.elements.deck!.props = {
      ...spec.elements.deck!.props,
      transitionMs: 300,
    };
    const { root } = setup(spec);
    const wrapper = (key: string) =>
      document.querySelector<HTMLElement>(`section[data-scene="${key}"]`)!
        .parentElement!;
    fireEvent.keyDown(root, { key: "ArrowRight" });
    const leaving = wrapper("problem");
    expect(leaving.hidden).toBe(false);
    expect(leaving.style.opacity).toBe("0");
    expect(leaving.style.transition).toContain("opacity 300ms");
    expect(leaving.style.transition).toContain("visibility 0s linear 300ms");
    expect(leaving.getAttribute("aria-hidden")).toBe("true");
    expect(wrapper("product").style.opacity).toBe("1");
  });

  it("makes a leaving scene inert while it fades out", () => {
    const spec = deck();
    spec.elements.deck!.props = {
      ...spec.elements.deck!.props,
      transitionMs: 300,
    };
    const { root } = setup(spec);
    const wrapper = (key: string) =>
      document.querySelector<HTMLElement>(`section[data-scene="${key}"]`)!
        .parentElement!;
    expect(wrapper("problem").hasAttribute("inert")).toBe(false);
    fireEvent.keyDown(root, { key: "ArrowRight" });
    expect(wrapper("problem").hasAttribute("inert")).toBe(true);
    expect(wrapper("product").hasAttribute("inert")).toBe(false);
  });

  it("rejects out-of-range sizes", () => {
    const spec = deck();
    spec.elements.deck!.props = {
      scene: null,
      label: null,
      height: 99999,
      controls: null,
      transitionMs: null,
    };
    expect(catalog.validate(spec).success).toBe(false);
  });
});
