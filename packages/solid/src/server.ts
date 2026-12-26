import { createComponent, type Component, type JSX } from "solid-js";
import {
  evaluateStaticSpec,
  StaticEvalError,
  toServerElementInfo,
  type Catalog,
  type InferCatalogComponents,
  type InferComponentProps,
  type ResolvedNode,
  type ServerComponentProps as CoreServerComponentProps,
  type Spec,
  type StaticEvalIssue,
  type StaticEvalOptions,
} from "@json-render/core";

export type { ServerElementInfo } from "@json-render/core";

/** Props passed to a server component. */
export interface ServerComponentProps<P = Record<string, unknown>>
  extends CoreServerComponentProps<P> {
  children?: JSX.Element;
  slots?: Record<string, JSX.Element>;
}

/** A component that renders static spec content on the server. */
export type ServerComponent<P = Record<string, unknown>> = Component<
  ServerComponentProps<P>
>;

/** A catalog-shaped map of server components. */
export type ServerComponents<C extends Catalog> = {
  [K in keyof InferCatalogComponents<C>]: ServerComponent<
    InferComponentProps<C, K>
  >;
};

/** A registry of server components keyed by type name. */
export type ServerRegistry = Readonly<Record<string, ServerComponent<any>>>;

/** Options for rendering a spec on the server. */
export type ServerRenderOptions = Omit<StaticEvalOptions, "hasComponent"> & {
  components: ServerRegistry;
  onError?: (issue: StaticEvalIssue) => JSX.Element;
};

/** Props for the {@link ServerRenderer} component. */
export type ServerRendererProps = ServerRenderOptions & { spec: Spec };

const UNSAFE_SOLID_HTML = /[<>&"'`]/;

function isSafeSolidRawField(value: unknown): boolean {
  if (
    value === null ||
    value === undefined ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return true;
  }
  return typeof value === "string" && !UNSAFE_SOLID_HTML.test(value);
}

function hasUnsafeSolidProp(value: unknown, seen: WeakSet<object>): boolean {
  if (typeof value === "function") return true;
  if (typeof value !== "object" || value === null) return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasUnsafeSolidProp(item, seen));
  }
  if (
    Object.hasOwn(value, "t") &&
    !isSafeSolidRawField((value as { t: unknown }).t)
  ) {
    return true;
  }
  return Object.values(value).some((child) => hasUnsafeSolidProp(child, seen));
}

function resolveErrors(
  node: ResolvedNode,
  onError: ServerRenderOptions["onError"],
  fallbacks: Map<ResolvedNode, JSX.Element>,
): void {
  if (node.status === "error") {
    if (!onError) throw new StaticEvalError(node.issue);
    fallbacks.set(node, onError(node.issue) ?? null);
    return;
  }
  if (
    Object.values(node.props).some((value) =>
      hasUnsafeSolidProp(value, new WeakSet()),
    )
  ) {
    const issue: StaticEvalIssue = {
      code: "invalid_props",
      message: "Props cannot contain Solid SSR raw nodes or functions",
      elementKey: node.elementKey,
      elementType: node.type,
    };
    if (!onError) throw new StaticEvalError(issue);
    fallbacks.set(node, onError(issue) ?? null);
    return;
  }
  for (const child of node.children ?? []) {
    resolveErrors(child, onError, fallbacks);
  }
  for (const list of Object.values(node.slots ?? {})) {
    for (const child of list) resolveErrors(child, onError, fallbacks);
  }
}

function materialize(
  node: ResolvedNode,
  components: ServerRegistry,
  fallbacks: Map<ResolvedNode, JSX.Element>,
): JSX.Element {
  if (node.status === "error" || fallbacks.has(node)) {
    return fallbacks.get(node) ?? null;
  }
  const componentProps: ServerComponentProps<Record<string, unknown>> = {
    props: node.props,
    element: toServerElementInfo(node),
  };
  if (node.children !== undefined) {
    const kids = node.children;
    Object.defineProperty(componentProps, "children", {
      enumerable: true,
      get: () => kids.map((child) => materialize(child, components, fallbacks)),
    });
  }
  if (node.slots !== undefined) {
    const rawSlots = node.slots;
    Object.defineProperty(componentProps, "slots", {
      enumerable: true,
      get: () => {
        const slotMap: Record<string, JSX.Element> = {};
        for (const [name, list] of Object.entries(rawSlots)) {
          Object.defineProperty(slotMap, name, {
            enumerable: true,
            get: () =>
              list.map((child) => materialize(child, components, fallbacks)),
          });
        }
        return slotMap;
      },
    });
  }
  return createComponent(components[node.type]!, componentProps);
}

/** Render a spec to Solid elements using static evaluation. */
export function renderSpec(
  spec: Spec,
  options: ServerRenderOptions,
): JSX.Element {
  const { components, onError, ...evalOptions } = options;
  const result = evaluateStaticSpec(spec, {
    ...evalOptions,
    hasComponent: (type) => Object.hasOwn(components, type),
  });
  if (result.status === "fatal") throw new StaticEvalError(result.issue);
  if (result.root === null) return null;
  const fallbacks = new Map<ResolvedNode, JSX.Element>();
  resolveErrors(result.root, onError, fallbacks);
  return materialize(result.root, components, fallbacks);
}

/** Render a spec as a server component. */
export function ServerRenderer(props: ServerRendererProps): JSX.Element {
  const { spec, ...options } = props;
  return renderSpec(spec, options);
}
