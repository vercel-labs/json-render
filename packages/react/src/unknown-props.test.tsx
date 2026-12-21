import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { defineCatalog, type Spec } from "@json-render/core";
import { z } from "zod";
import {
  defineRegistry,
  JSONUIProvider,
  Renderer,
  type ComponentRegistry,
} from "./renderer";
import { schema } from "./schema";

const catalog = defineCatalog(schema, {
  components: {
    Alert: {
      props: z.object({
        title: z.string().optional(),
        description: z.string().optional(),
        tone: z.string().optional(),
      }),
      slots: [],
    },
  },
  actions: {},
});
const { registry } = defineRegistry(catalog, {
  components: {
    Alert: ({ props, children }) => (
      <div data-testid="alert">
        {props.title}
        {props.description}
        {props.tone}
        {children}
      </div>
    ),
  },
});

function mount(
  registry: ComponentRegistry,
  props: Record<string, unknown>,
  state?: Record<string, unknown>,
) {
  const spec: Spec = {
    root: "a",
    state,
    elements: { a: { type: "Alert", props } },
  };
  return render(
    <JSONUIProvider registry={registry} initialState={state}>
      <Renderer spec={spec} registry={registry} />
    </JSONUIProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("unknown prop warnings", () => {
  it("warns once with component type, unknown key, and valid keys", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mount(registry, { description: "x", variant: "info" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '[json-render] Unknown prop "variant" on component "Alert". Valid props: title, description, tone',
    );
  });

  it("does not repeat warnings for the same type and key", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mount(registry, { detail: 1 });
    mount(registry, { detail: 2 });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("scopes warning deduplication per registry when component names collide", () => {
    const altCatalog = defineCatalog(schema, {
      components: {
        Alert: {
          props: z.object({
            heading: z.string().optional(),
            body: z.string().optional(),
          }),
          slots: [],
        },
      },
      actions: {},
    });
    const { registry: altRegistry } = defineRegistry(altCatalog, {
      components: { Alert: () => null },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mount(registry, { sharedBadProp: 1 });
    mount(altRegistry, { sharedBadProp: 2 });
    mount(altRegistry, { sharedBadProp: 3 });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenNthCalledWith(
      1,
      '[json-render] Unknown prop "sharedBadProp" on component "Alert". Valid props: title, description, tone',
    );
    expect(warn).toHaveBeenNthCalledWith(
      2,
      '[json-render] Unknown prop "sharedBadProp" on component "Alert". Valid props: heading, body',
    );
  });

  it("does not warn for valid props with dynamic expressions", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const props = {
      title: { $template: "${/name}" },
      description: { $state: "/description" },
      tone: {
        $cond: { $state: "/dark", eq: true },
        $then: "dark",
        $else: "light",
      },
    };
    mount(registry, props, { name: "Hi", description: "There", dark: true });
    expect(screen.getByTestId("alert").textContent).toBe("HiTheredark");
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not warn in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mount(registry, { extra: true });
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not warn for passthrough schemas", () => {
    const loose = defineCatalog(schema, {
      components: {
        Alert: {
          props: z.object({ title: z.string().optional() }).passthrough(),
          slots: [],
        },
      },
      actions: {},
    });
    const { registry: looseRegistry } = defineRegistry(loose, {
      components: { Alert: () => null },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mount(looseRegistry, { customExtra: true });
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not warn or crash for a manual registry", () => {
    const manual: ComponentRegistry = { Alert: () => null };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mount(manual, { bogus: true });
    expect(warn).not.toHaveBeenCalled();
  });
});
