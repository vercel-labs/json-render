import {
  createElement,
  Fragment,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  evaluateStaticSpec,
  StaticEvalError,
  type Catalog,
  type InferCatalogComponents,
  type InferComponentProps,
  type ResolvedNode,
  type Spec,
  type StaticEvalIssue,
  type StaticEvalOptions,
  type StaticEvalResult,
} from "@json-render/core";

/** Metadata about the spec element a server component renders. */
export interface ServerElementInfo {
  readonly key: string;
  readonly type: string;
  readonly repeatIndex?: number;
}

/** Props passed to a server component. */
export interface ServerComponentProps<P = Record<string, unknown>> {
  props: P;
  children?: ReactNode;
  slots?: Record<string, ReactNode>;
  /** The spec element this component renders. */
  element: ServerElementInfo;
}

/** A component that renders static spec content on the server. */
export type ServerComponent<P = Record<string, unknown>> = ComponentType<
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
  onError?: (issue: StaticEvalIssue) => ReactNode;
};

/** Props for the {@link ServerRenderer} component. */
export type ServerRendererProps = ServerRenderOptions & { spec: Spec };

function materialize(
  node: ResolvedNode,
  components: ServerRegistry,
  onError: ((issue: StaticEvalIssue) => ReactNode) | undefined,
): ReactNode {
  const report = (issue: StaticEvalIssue): ReactNode => {
    if (!onError) throw new StaticEvalError(issue);
    const fallback = onError(issue);
    return fallback === null || fallback === undefined
      ? null
      : createElement(Fragment, { key: node.key }, fallback);
  };
  if (node.status === "error") return report(node.issue);
  if (!Object.hasOwn(components, node.type)) {
    return report({
      code: "unknown_component",
      message: `Unknown "${node.type}"`,
      elementKey: node.elementKey,
      elementType: node.type,
    });
  }
  const Component = components[node.type]!;
  const slots =
    node.slots === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(node.slots).map(([name, children]) => [
            name,
            children.map((child) => materialize(child, components, onError)),
          ]),
        );
  const children =
    node.children === undefined
      ? undefined
      : node.children.map((child) => materialize(child, components, onError));
  const element: ServerElementInfo =
    node.repeatIndex === undefined
      ? { key: node.elementKey, type: node.type }
      : {
          key: node.elementKey,
          type: node.type,
          repeatIndex: node.repeatIndex,
        };
  const props = slots
    ? { key: node.key, props: node.props, element, slots }
    : { key: node.key, props: node.props, element };
  return children === undefined
    ? createElement(Component, props)
    : createElement(Component, props, children);
}

/** Materialize an already-evaluated static spec result into React nodes. */
export function materializeSpec(
  result: StaticEvalResult,
  options: Pick<ServerRenderOptions, "components" | "onError">,
): ReactNode {
  if (result.status === "fatal") throw new StaticEvalError(result.issue);
  if (result.root === null) return null;
  return materialize(result.root, options.components, options.onError);
}

/** Render a spec to React nodes using static evaluation. */
export function renderSpec(
  spec: Spec,
  options: ServerRenderOptions,
): ReactNode {
  const { components, onError, ...evalOptions } = options;
  const result = evaluateStaticSpec(spec, {
    ...evalOptions,
    hasComponent: (type) => Object.hasOwn(components, type),
  });
  return materializeSpec(result, { components, onError });
}

/** Render a spec as a server component. */
export function ServerRenderer(props: ServerRendererProps): ReactNode {
  const { spec, ...options } = props;
  return renderSpec(spec, options);
}
