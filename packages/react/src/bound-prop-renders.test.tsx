import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  createStateStore,
  type Spec,
  type StateStore,
} from "@json-render/core";
import {
  JSONUIProvider,
  Renderer,
  type ComponentRegistry,
  type ComponentRenderProps,
} from "./renderer";
import { useBoundProp } from "./hooks";

describe("bound input render isolation", () => {
  it("does not rerender an unrelated bound input during a field edit", () => {
    const renderedFields = vi.fn();
    const registry: ComponentRegistry = {
      Form: ({ children }: ComponentRenderProps) => <>{children}</>,
      Field: ({
        element: { props },
        bindings,
      }: ComponentRenderProps<{ name: string; value: string }>) => {
        const [value, setValue] = useBoundProp<string>(
          props.value,
          bindings?.value,
        );
        renderedFields(props.name);
        return (
          <input
            aria-label={props.name}
            value={value ?? ""}
            onChange={(event) => setValue(event.currentTarget.value)}
          />
        );
      },
    };
    const spec: Spec = {
      root: "form",
      elements: {
        form: { type: "Form", props: {}, children: ["first", "second"] },
        first: {
          type: "Field",
          props: { name: "First", value: { $bindState: "/first" } },
        },
        second: {
          type: "Field",
          props: { name: "Second", value: { $bindState: "/second" } },
        },
      },
    };
    const renderForm = (store: StateStore) => (
      <JSONUIProvider store={store} registry={registry}>
        <Renderer spec={spec} registry={registry} />
      </JSONUIProvider>
    );

    const store = createStateStore({ first: "Alice", second: "Bob" });
    const { rerender } = render(renderForm(store));
    const first = screen.getByRole<HTMLInputElement>("textbox", {
      name: "First",
    });
    const second = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Second",
    });

    renderedFields.mockClear();
    fireEvent.change(first, { target: { value: "Carol" } });
    expect(first.value).toBe("Carol");
    expect(second.value).toBe("Bob");
    expect(store.get("/first")).toBe("Carol");
    expect(renderedFields.mock.calls).toEqual([["First"]]);

    const replacement = createStateStore(store.getSnapshot());
    rerender(renderForm(replacement));
    renderedFields.mockClear();
    fireEvent.change(first, { target: { value: "Dana" } });
    expect(first.value).toBe("Dana");
    expect(store.get("/first")).toBe("Carol");
    expect(replacement.get("/first")).toBe("Dana");
    expect(renderedFields.mock.calls).toEqual([["First"]]);
  });

  it("writes through the nearest provider for nested providers", () => {
    const registry: ComponentRegistry = {
      Field: ({
        element: { props },
        bindings,
      }: ComponentRenderProps<{ name: string; value: string }>) => {
        const [value, setValue] = useBoundProp<string>(
          props.value,
          bindings?.value,
        );
        return (
          <input
            aria-label={props.name}
            value={value ?? ""}
            onChange={(event) => setValue(event.currentTarget.value)}
          />
        );
      },
    };
    const spec: Spec = {
      root: "field",
      elements: {
        field: {
          type: "Field",
          props: { name: "Nested", value: { $bindState: "/name" } },
        },
      },
    };
    const outer = createStateStore({ name: "Outer" });
    const inner = createStateStore({ name: "Inner" });

    render(
      <JSONUIProvider store={outer} registry={registry}>
        <JSONUIProvider store={inner} registry={registry}>
          <Renderer spec={spec} registry={registry} />
        </JSONUIProvider>
      </JSONUIProvider>,
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Nested" }), {
      target: { value: "Typed" },
    });
    expect(inner.get("/name")).toBe("Typed");
    expect(outer.get("/name")).toBe("Outer");
  });

  it("throws when used outside a state provider", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    function Standalone() {
      useBoundProp("value", "/name");
      return null;
    }

    expect(() => render(<Standalone />)).toThrow(/StateProvider/);
    spy.mockRestore();
  });
});
