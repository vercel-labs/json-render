import type { Component, Snippet } from "svelte";
import {
  evaluateStaticSpec,
  StaticEvalError,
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
export { toServerElementInfo } from "@json-render/core";

/** Props passed to a server component. */
export interface ServerComponentProps<P = Record<string, unknown>>
  extends CoreServerComponentProps<P> {
  children?: Snippet;
  renderSlot?: Snippet<[string]>;
}

/** A component that renders static spec content. */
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

/** Fallback component rendered in place of an error node. */
export type ServerFallback =
  | Component<{ issue: StaticEvalIssue }>
  | null
  | undefined;

/** Options for rendering a spec on the server. */
export type ServerRenderOptions = Omit<StaticEvalOptions, "hasComponent"> & {
  components: ServerRegistry;
  onError?: (issue: StaticEvalIssue) => ServerFallback;
};

/** Props for the {@link ServerRenderer} component. */
export type ServerRendererProps = ServerRenderOptions & { spec: Spec };

/** A resolved node, with an error node carrying its rendered fallback. */
export type ResolvedServerNode = ResolvedNode & { fallback?: ServerFallback };

function applyFallbacks(
  node: ResolvedNode,
  onError: ServerRenderOptions["onError"],
): void {
  if (node.status === "error") {
    if (!onError) throw new StaticEvalError(node.issue);
    (node as ResolvedServerNode).fallback = onError(node.issue);
    return;
  }
  for (const child of node.children ?? []) applyFallbacks(child, onError);
  for (const child of Object.values(node.slots ?? {}).flat())
    applyFallbacks(child, onError);
}

/** Resolve a spec into a server render tree, applying error fallbacks. */
export function resolveServerTree(
  spec: Spec,
  options: ServerRenderOptions,
): ResolvedServerNode | null {
  const { components, onError, ...evalOptions } = options;
  const result = evaluateStaticSpec(spec, {
    ...evalOptions,
    hasComponent: (type) => Object.hasOwn(components, type),
  });
  if (result.status === "fatal") throw new StaticEvalError(result.issue);
  if (result.root !== null) applyFallbacks(result.root, onError);
  return result.root;
}

/** Render a spec on the server using static evaluation. */
export { default as ServerRenderer } from "./ServerRenderer.svelte";
