import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { z } from "zod";
import {
  defineDirective,
  resolvePropValue,
  type ComputedFunction,
  type DirectiveDefinition,
  type Spec,
  type UIElement,
  type VisibilityCondition,
} from "@json-render/core";
import { useIsVisible } from "./contexts/visibility";
import { JSONUIProvider, Renderer, type ComponentRenderProps } from "./renderer";
vi.mock("./components/standard", () => ({
  standardComponents: {},
  createStandardActionHandlers: () => ({}),
}));
vi.mock("./contexts/actions", () => ({
  ActionProvider: ({ children }: { children?: ReactNode }) => children,
  ConfirmDialog: () => null,
  useActions: () => ({
    execute: async () => {},
    pendingConfirmation: undefined,
    confirm: () => {},
    cancel: () => {},
  }),
}));
function Node({ element, children }: ComponentRenderProps) {
  return element.props.text === undefined ? <div>{children}</div> : <span>{String(element.props.text)}</span>;
}
function Probe({ condition }: { condition: VisibilityCondition }) {
  return <span data-probe={String(useIsVisible(condition))} />;
}
const registry = { Stack: Node, Text: Node };
const el = (type: string, props: Record<string, unknown> = {}, extra: Partial<UIElement> = {}): UIElement =>
  ({ ...extra, type, props, children: extra.children ?? [] });
const doubleDirective = defineDirective({
  name: "$double",
  schema: z.object({ $double: z.unknown() }),
  resolve: (value, ctx) => Number(resolvePropValue(value.$double, ctx)) * 2,
});
async function renderSpec(
  spec: Spec,
  opts: { functions?: Record<string, ComputedFunction>; directives?: DirectiveDefinition[]; extra?: ReactNode } = {},
) {
  const { renderToStaticMarkup } = (await import(
    "react-dom/server" as string
  )) as { renderToStaticMarkup: (node: ReactNode) => string };
  return renderToStaticMarkup(
    <JSONUIProvider registry={registry} initialState={spec.state} functions={opts.functions} directives={opts.directives}>
      {opts.extra}
      <Renderer spec={spec} registry={registry} includeStandard={false} />
    </JSONUIProvider>,
  );
}
describe("@json-render/react-native context parity", () => {
  it("resolves $computed and directives in props, visibility, and useIsVisible", async () => {
    const visible: VisibilityCondition = { $value: { $double: { $state: "/n" } }, eq: 4 };
    const probe: VisibilityCondition = [
      visible, { $value: { $computed: "double", args: { n: { $state: "/n" } } }, eq: 4 },
    ];
    const spec: Spec = {
      root: "stack",
      state: { n: 2 },
      elements: {
        stack: { type: "Stack", props: {}, children: ["computed", "directive", "hidden"] },
        computed: el("Text", { text: { $computed: "shout", args: { value: "hola" } } }),
        directive: el("Text", { text: { $double: { $state: "/n" } } }, { visible }),
        hidden: el("Text", { text: "hidden" }, { visible: { ...visible, eq: 5 } }),
      },
    };
    const html = await renderSpec(spec, {
      functions: {
        shout: (args) => `${String(args.value).toUpperCase()}!`,
        double: (args) => Number(args.n) * 2,
      },
      directives: [doubleDirective],
      extra: <Probe condition={probe} />,
    });
    expect(html).toContain("<span>HOLA!</span>");
    expect(html).toContain("<span>4</span>");
    expect(html).toContain('data-probe="true"');
    expect(html).not.toContain("hidden");
  });

  it("filters repeat items while preserving original indices", async () => {
    const spec: Spec = {
      root: "list",
      state: {
        tasks: [
          { id: "1", title: "Auth", status: "todo" },
          { id: "2", title: "Push", status: "done" },
          { id: "3", title: "Dark", status: "todo" },
        ],
      },
      elements: {
        list: el("Stack", {}, {
          repeat: { statePath: "/tasks", key: "id" },
          visible: { $item: "status", eq: "todo" },
          children: ["row"],
        }),
        row: el("Text", {
          text: { $computed: "label", args: { index: { $index: true }, title: { $item: "title" } } },
        }),
      },
    };
    const html = await renderSpec(spec, {
      functions: { label: (args) => `${String(args.index)}:${String(args.title)}` },
    });
    expect(html).toContain("<span>0:Auth</span>");
    expect(html).toContain("<span>2:Dark</span>");
    expect(html).not.toContain("Push");
  });
});
