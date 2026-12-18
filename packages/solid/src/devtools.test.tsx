import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { createStateStore, markDevtoolsActive, type Spec } from "@json-render/core";
import {
  JSONUIProvider,
  Renderer,
  type ComponentRegistry,
  type ComponentRenderProps,
} from "./renderer";
import { useStateStore } from "./contexts/state";

const registry: ComponentRegistry = {
  Text: (props: ComponentRenderProps<{ text: string }>) => <p>{props.element.props.text}</p>,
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
    expect(container.querySelector('[data-jr-key="text"] p')?.textContent).toBe("Visible");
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
          on: { change: { action: "setState", params: { statePath: "/changed", value: true } } },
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
      expect(container.querySelectorAll("[data-jr-key]").length).toBe(active ? 3 : 0);
      store.set("/text", "Updated");
      expect(container.querySelector("section p")?.textContent).toBe("Updated");
      store.set("/changed", false);
      fireEvent.input(container.querySelector("input")!, { target: { value: "Edited" } });
      await waitFor(() => expect(store.get("/changed")).toBe(true));
      expect(container.querySelector("section p")?.textContent).toBe("Edited");
      expect(mounts - cleanups).toBe(1);
    }
  });

  it("keeps node connected and focused during onMount fragment update when pre-activated", () => {
    release = markDevtoolsActive();
    let connectedOnMount = false;
    let mountedEl: HTMLInputElement | undefined;
    const focusRegistry: ComponentRegistry = {
      FocusBox: () => {
        const [extra, setExtra] = createSignal(false);
        let input!: HTMLInputElement;
        onMount(() => {
          connectedOnMount = input.isConnected;
          mountedEl = input;
          input.focus();
          setExtra(true);
        });
        return (
          <>
            <input ref={input} />
            <Show when={extra()}>
              <em>ready</em>
            </Show>
          </>
        );
      },
    };
    const focusSpec: Spec = {
      root: "box",
      elements: { box: { type: "FocusBox", props: {} } },
    };
    const { container } = render(() => (
      <JSONUIProvider registry={focusRegistry} store={createStateStore({})}>
        <Renderer spec={focusSpec} registry={focusRegistry} />
      </JSONUIProvider>
    ));

    expect(connectedOnMount).toBe(true);
    expect(document.activeElement).toBe(mountedEl);
    expect(container.querySelector('[data-jr-key="box"] input')).toBe(mountedEl);
    expect(container.querySelector('[data-jr-key="box"] em')?.textContent).toBe("ready");
  });

  it("preserves local signal state and sibling nodes across devtools toggles", () => {
    let counterMounts = 0;
    let counterCleanups = 0;
    const counterRegistry: ComponentRegistry = {
      ...registry,
      Stack: (props) => <section>{props.children}</section>,
      Counter: () => {
        counterMounts++;
        onCleanup(() => counterCleanups++);
        const [count, setCount] = createSignal(0);
        return (
          <button type="button" onClick={() => setCount((c) => c + 1)}>
            {count()}
          </button>
        );
      },
    };
    const counterSpec: Spec = {
      root: "stack",
      elements: {
        stack: { type: "Stack", props: {}, children: ["text", "counter"] },
        text: { type: "Text", props: { text: "Sibling" } },
        counter: { type: "Counter", props: {} },
      },
    };
    const { container } = render(() => (
      <JSONUIProvider registry={counterRegistry} store={createStateStore({})}>
        <Renderer spec={counterSpec} registry={counterRegistry} />
      </JSONUIProvider>
    ));

    const button = container.querySelector("button")!;
    const mountsBeforeToggle = counterMounts;
    const cleanupsBeforeToggle = counterCleanups;
    fireEvent.click(button);
    expect(button.textContent).toBe("1");

    release = markDevtoolsActive();
    expect(container.querySelector('[data-jr-key="text"] p')?.textContent).toBe("Sibling");
    expect(container.querySelector('[data-jr-key="counter"] button')).toBe(button);
    expect(button.textContent).toBe("1");

    release();
    expect(container.querySelector("section p")?.textContent).toBe("Sibling");
    expect(container.querySelector("section button")).toBe(button);
    expect(button.textContent).toBe("1");

    release = markDevtoolsActive();
    expect(container.querySelector('[data-jr-key="counter"] button')).toBe(button);
    expect(button.textContent).toBe("1");
    expect(counterMounts).toBe(mountsBeforeToggle);
    expect(counterCleanups).toBe(cleanupsBeforeToggle);
  });
});
