import React from "react";
import { render } from "@react-email/render";
import type {
  ComputedFunction,
  DirectiveDefinition,
  DirectiveRegistry,
  Spec,
  UIElement,
} from "@json-render/core";
import {
  resolveElementProps,
  resolveRepeatItemStatePath,
  resolveRepeatStatePath,
  evaluateVisibility,
  getByPath,
  createDirectiveRegistry,
  type PropResolutionContext,
} from "@json-render/core";
import { standardComponents } from "./components/standard";
import { standardComponentDefinitions } from "./catalog";

// Re-export the standard components for use in custom registries
export { standardComponents };

export type RenderComponentRegistry = Record<string, React.ComponentType<any>>;

export interface RenderOptions {
  registry?: RenderComponentRegistry;
  includeStandard?: boolean;
  state?: Record<string, unknown>;
  /** Named functions for `$computed` expressions in props */
  functions?: Record<string, ComputedFunction>;
  /** Custom directives for user-defined `$`-prefixed dynamic values */
  directives?: DirectiveDefinition[];
}

/** Context every element in one render pass resolves props against. */
interface RenderContext {
  stateModel: Record<string, unknown>;
  functions?: Record<string, ComputedFunction>;
  directives?: DirectiveRegistry;
}

/** Standard components that render only their props and drop children. */
const standardLeafTypes = new Set(
  Object.entries(standardComponentDefinitions)
    .filter(([, definition]) => definition.slots.length === 0)
    .map(([type]) => type),
);

const noopEmit = () => {};

function renderElement(
  elementKey: string,
  spec: Spec,
  registry: RenderComponentRegistry,
  base: RenderContext,
  repeatItem?: unknown,
  repeatIndex?: number,
  repeatBasePath?: string,
): React.ReactElement | null {
  const element = spec.elements[elementKey];
  if (!element) return null;

  const ctx: PropResolutionContext = {
    ...base,
    repeatItem,
    repeatIndex,
    repeatBasePath,
  };

  if (element.visible !== undefined) {
    if (!evaluateVisibility(element.visible, ctx)) {
      return null;
    }
  }

  // Look the component up before resolving props so an unknown component never
  // runs `$computed` callbacks or directive resolvers for content that is
  // thrown away. Own-property lookups keep prototype names such as `toString`
  // and `constructor` from being treated as components.
  const Component = Object.hasOwn(registry, element.type)
    ? registry[element.type]
    : undefined;
  if (!Component) {
    console.warn(
      `[json-render/react-email] Unknown component type "${element.type}" for element "${elementKey}"; skipping it`,
    );
    return null;
  }

  // Standard leaf components render only their props, so their children are
  // dropped. A custom override may render children, so only warn and skip the
  // child traversal when the element uses the standard component.
  const isStandardLeaf =
    Component === standardComponents[element.type] &&
    standardLeafTypes.has(element.type) &&
    (element.children?.length ?? 0) > 0;
  if (isStandardLeaf) {
    const count = element.children!.length;
    console.warn(
      `[json-render/react-email] "${element.type}" does not render children; ${count} child element${count === 1 ? "" : "s"} of "${elementKey}" will be dropped`,
    );
  }

  const resolvedProps = resolveElementProps(
    element.props as Record<string, unknown>,
    ctx,
  );
  const resolvedElement: UIElement = { ...element, props: resolvedProps };
  const resolvedChildren = isStandardLeaf
    ? undefined
    : resolvedElement.children;

  if (resolvedElement.repeat) {
    const repeat = resolvedElement.repeat;
    const statePath = resolveRepeatStatePath(repeat.statePath, repeatBasePath);
    if (statePath === undefined) {
      console.warn(
        "[json-render/react-email] $item in repeat.statePath used outside of a repeat scope",
      );
      return null;
    }

    const items =
      (getByPath(base.stateModel, statePath) as unknown[] | undefined) ?? [];

    const fragments = items.map((item, index) => {
      const repeatKey = repeat.key;
      const key =
        repeatKey && typeof item === "object" && item !== null
          ? String((item as Record<string, unknown>)[repeatKey] ?? index)
          : String(index);

      const childPath = resolveRepeatItemStatePath(statePath, index);
      const children = resolvedChildren?.map((childKey) =>
        renderElement(childKey, spec, registry, base, item, index, childPath),
      );

      return (
        <Component key={key} element={resolvedElement} emit={noopEmit}>
          {children}
        </Component>
      );
    });

    return <React.Fragment key={elementKey}>{fragments}</React.Fragment>;
  }

  const children = resolvedChildren?.map((childKey) =>
    renderElement(
      childKey,
      spec,
      registry,
      base,
      repeatItem,
      repeatIndex,
      repeatBasePath,
    ),
  );

  return (
    <Component key={elementKey} element={resolvedElement} emit={noopEmit}>
      {children && children.length > 0 ? children : undefined}
    </Component>
  );
}

function buildDocument(
  spec: Spec,
  options: RenderOptions = {},
): React.ReactElement {
  const {
    registry: customRegistry,
    includeStandard = true,
    state = {},
    functions,
    directives,
  } = options;

  const mergedState: Record<string, unknown> = {
    ...spec.state,
    ...state,
  };

  // Only own callable entries may answer `$computed` lookups. Copying them onto
  // a null-prototype object keeps inherited `Object.prototype` keys such as
  // `toString` and `constructor` from resolving as computed functions.
  const normalizedFunctions = functions
    ? (Object.assign(
        Object.create(null),
        Object.fromEntries(
          Object.entries(functions).filter(
            ([, fn]) => typeof fn === "function",
          ),
        ),
      ) as Record<string, ComputedFunction>)
    : undefined;

  const registry: RenderComponentRegistry = {
    ...(includeStandard ? standardComponents : {}),
    ...customRegistry,
  };

  const root = renderElement(spec.root, spec, registry, {
    stateModel: mergedState,
    functions: normalizedFunctions,
    directives: directives ? createDirectiveRegistry(directives) : undefined,
  });
  if (!root && !spec.elements[spec.root]) {
    console.warn(
      `[json-render/react-email] Root element "${spec.root}" not found in spec.elements`,
    );
  }
  return root ?? <></>;
}

/**
 * Render a json-render spec to an HTML email string.
 *
 * This is a standalone server-side function that resolves the spec tree
 * without React hooks or contexts, making it safe to import in Next.js
 * route handlers and other server-only environments.
 */
export async function renderToHtml(
  spec: Spec,
  options?: RenderOptions,
): Promise<string> {
  const document = buildDocument(spec, options);
  return render(document);
}

/**
 * Render a json-render spec to a plain text email string.
 */
export async function renderToPlainText(
  spec: Spec,
  options?: RenderOptions,
): Promise<string> {
  const document = buildDocument(spec, options);
  return render(document, { plainText: true });
}
