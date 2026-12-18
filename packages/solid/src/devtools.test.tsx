import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { onCleanup } from "solid-js";
import {
  createStateStore,
  markDevtoolsActive,
  type Spec,
} from "@json-render/core";
import {
  JSONUIProvider,
  Renderer,
  type ComponentRegistry,
  type ComponentRenderProps,
} from "./renderer";
import { useStateStore } from "./contexts/state";

const registry: ComponentRegistry = {
  Text: (props: ComponentRenderProps<{ text: string }>) => (
    <p>{props.element.props.text}</p>
  ),
};

const spec: Spec = {
  root: "text",
  elements: { text: { type: "Text", props: { text: "Visible" } } },
};

let release: (() => void) | undefined;

afterEach(() => {
  cleanup();
  release?.();
  release = undefined;
});

describe("Renderer devtools wrappers", () => {
  it("omits the wrapper while devtools is inactive", () => {
    const { container } = render(() => (
      <JSONUIProvider registry={registry}>
        <Renderer spec={spec} registry={registry} />
      </JSONUIProvider>
    ));
    expect(container.innerHTML).toBe("<p>Visible</p>");
  });

  it("keeps content inside data-jr-key when pre-activated", () => {
    release = markDevtoolsActive();
    const { container } = render(() => (
      <JSONUIProvider registry={registry}>
        <Renderer spec={spec} registry={registry} />
      </JSONUIProvider>
    ));
    const wrapper = container.querySelector<HTMLElement>('[data-jr-key="text"]');
    expect(wrapper?.style.display).toBe("contents");
    expect(wrapper?.querySelector("p")?.textContent).toBe("Visible");
  });

  it("preserves content across activation and deactivation", () => {
    const { container } = render(() => (
      <JSONUIProvider registry={registry}>
        <Renderer spec={spec} registry={registry} />
      </JSONUIProvider>
    ));
    release = markDevtoolsActive();
    expect(
      container.querySelector('[data-jr-key="text"] p')?.textContent,
    ).toBe("Visible");
    release();
    expect(container.innerHTML).toBe("<p>Visible</p>");
  });

  it("keeps nested reactivity with one live instance across transitions", async () => {
    const store = createStateStore({ text: "Initial" });
    let mounts = 0;
    let cleanups = 0;
    const nested: ComponentRegistry = {
      ...registry,
      Stack: (props) => <section>{props.children}</section>,
      Input: (props: ComponentRenderProps<{ value: string }>) => {
        const state = useStateStore();
        mounts++;
        onCleanup(() => cleanups++);
        return (
          <input
            value={props.element.props.value}
            onInput={(event) => {
              state.set(props.bindings!.value!, event.currentTarget.value);
              props.emit("change");
            }}
          />
        );
      },
    };
    const nestedSpec: Spec = {
      root: "stack",
      elements: {
        stack: { type: "Stack", props: {}, children: ["text", "input"] },
        text: { type: "Text", props: { text: { $state: "/text" } } },
        input: {
          type: "Input",
          props: { value: { $bindState: "/text" } },
          on: {
            change: {
              action: "setState",
              params: { statePath: "/changed", value: true },
            },
          },
        },
      },
    };
    const { container } = render(() => (
      <JSONUIProvider registry={nested} store={store}>
        <Renderer spec={nestedSpec} registry={nested} />
      </JSONUIProvider>
    ));

    for (const active of [true, false, true]) {
      if (active) release = markDevtoolsActive();
      else release?.();

      expect(container.querySelectorAll("[data-jr-key]").length).toBe(
        active ? 3 : 0,
      );
      store.set("/text", "Updated");
      expect(container.querySelector("section p")?.textContent).toBe("Updated");
      store.set("/changed", false);
      fireEvent.input(container.querySelector("input")!, {
        target: { value: "Edited" },
      });
      await waitFor(() => expect(store.get("/changed")).toBe(true));
      expect(container.querySelector("section p")?.textContent).toBe("Edited");
      expect(mounts - cleanups).toBe(1);
    }
  });
});
