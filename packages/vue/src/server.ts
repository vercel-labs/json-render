import {
  defineComponent,
  Fragment,
  h,
  type Component,
  type PropType,
  type VNodeChild,
} from "vue";
import {
  evaluateStaticSpec,
  StaticEvalError,
  toServerElementInfo,
  type Catalog,
  type ComputedFunction,
  type DirectiveDefinition,
  type InferCatalogComponents,
  type InferComponentProps,
  type ResolvedNode,
  type ServerComponentProps,
  type Spec,
  type StateModel,
  type StaticEvalCatalog,
  type StaticEvalIssue,
  type StaticEvalOptions,
} from "@json-render/core";

export type { ServerComponentProps, ServerElementInfo } from "@json-render/core";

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
  onError?: (issue: StaticEvalIssue) => VNodeChild;
};

/** Props for the {@link ServerRenderer} component. */
export type ServerRendererProps = ServerRenderOptions & { spec: Spec };

type SlotMap = Record<string, () => VNodeChild[]>;

const VUE_RESERVED_SLOTS = new Set(["_", "_ctx", "$stable"]);

function hasUnsafeVueProp(value: unknown, seen: WeakSet<object>): boolean {
  if (typeof value === "function") return true;
  if (typeof value !== "object" || value === null) return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasUnsafeVueProp(item, seen));
  }
  if (
    Object.hasOwn(value, "__v_isVNode") ||
    Object.hasOwn(value, "innerHTML") ||
    Object.hasOwn(value, "shapeFlag") ||
    (Object.hasOwn(value, "type") &&
      Object.hasOwn(value, "props") &&
      Object.hasOwn(value, "children"))
  ) {
    return true;
  }
  return Object.values(value).some((child) => hasUnsafeVueProp(child, seen));
}

function materialize(
  node: ResolvedNode,
  components: ServerRegistry,
  onError: ServerRenderOptions["onError"],
): VNodeChild {
  const report = (issue: StaticEvalIssue): VNodeChild => {
    if (!onError) throw new StaticEvalError(issue);
    const fallback = onError(issue);
    return fallback == null ? null : h(Fragment, { key: node.key }, [fallback]);
  };
  if (node.status === "error") return report(node.issue);
  if (
    Object.values(node.props).some((value) =>
      hasUnsafeVueProp(value, new WeakSet()),
    )
  ) {
    return report({
      code: "invalid_props",
      message:
        "Props cannot contain Vue VNode objects, innerHTML, or functions",
      elementKey: node.elementKey,
      elementType: node.type,
    });
  }
  const Component = components[node.type]!;
  let slots: SlotMap | undefined;
  if (node.children !== undefined || node.slots !== undefined) {
    slots = {};
    if (node.children !== undefined) {
      const rendered = node.children.map((next) =>
        materialize(next, components, onError),
      );
      slots.default = () => rendered;
    }
    for (const [name, children] of Object.entries(node.slots ?? {})) {
      if (VUE_RESERVED_SLOTS.has(name)) {
        return report({
          code: "invalid_slot",
          message: `Reserved Vue slot "${name}"`,
          elementKey: node.elementKey,
          elementType: node.type,
        });
      }
      const rendered = children.map((next) =>
        materialize(next, components, onError),
      );
      slots[name] = () => rendered;
    }
  }
  const vnodeProps = {
    key: node.key,
    props: node.props,
    element: toServerElementInfo(node),
  };
  return slots ? h(Component, vnodeProps, slots) : h(Component, vnodeProps);
}

/** Render a spec to Vue nodes using static evaluation. */
export function renderSpec(
  spec: Spec,
  options: ServerRenderOptions,
): VNodeChild {
  const { components, onError, ...evalOptions } = options;
  const result = evaluateStaticSpec(spec, {
    ...evalOptions,
    hasComponent: (type) => Object.hasOwn(components, type),
  });
  if (result.status === "fatal") throw new StaticEvalError(result.issue);
  if (result.root === null) return null;
  return materialize(result.root, components, onError);
}

/** Render a spec as a server component. */
export const ServerRenderer = defineComponent({
  name: "JsonRenderServer",
  props: {
    spec: { type: Object as PropType<Spec>, required: true },
    components: { type: Object as PropType<ServerRegistry>, required: true },
    catalog: { type: Object as PropType<StaticEvalCatalog> },
    state: { type: Object as PropType<StateModel> },
    functions: { type: Object as PropType<Record<string, ComputedFunction>> },
    directives: { type: Array as PropType<DirectiveDefinition[]> },
    clientFeatures: { type: String as PropType<"error" | "strip"> },
    maxDepth: { type: Number },
    maxNodes: { type: Number },
    maxValues: { type: Number },
    onError: { type: Function as PropType<ServerRenderOptions["onError"]> },
  },
  setup(props) {
    return () => {
      const { spec, ...options } = props;
      return renderSpec(spec, options);
    };
  },
});
