import React from "react";
import {
  renderToBuffer as pdfRenderToBuffer,
  renderToStream as pdfRenderToStream,
  render as pdfRender,
} from "@react-pdf/renderer";
import type {
  ComputedFunction,
  DirectiveDefinition,
  DirectiveRegistry,
  Spec,
  UIElement,
} from "@json-render/core";
import {
  createDirectiveRegistry,
  resolveElementProps,
  resolveRepeatItemStatePath,
  resolveRepeatStatePath,
  evaluateVisibility,
  getByPath,
  type PropResolutionContext,
} from "@json-render/core";
import { standardComponents } from "./components/standard";
import {
  filterRepeatEntries,
  splitContainerRepeatVisibility,
} from "./repeat-visibility";

// Re-export the standard components for use in custom registries
export { standardComponents };

export type RenderComponentRegistry = Record<string, React.ComponentType<any>>;

export interface RenderOptions {
  registry?: RenderComponentRegistry;
  includeStandard?: boolean;
  state?: Record<string, unknown>;
  /** Named functions for `$computed` expressions. */
  functions?: Record<string, ComputedFunction>;
  /** Custom directives for user-defined `$`-prefixed values. */
  directives?: DirectiveDefinition[];
}

const noopEmit = () => {};

function renderElement(
  elementKey: string,
  spec: Spec,
  registry: RenderComponentRegistry,
  stateModel: Record<string, unknown>,
  functions: Record<string, ComputedFunction> | undefined,
  directives: DirectiveRegistry | undefined,
  repeatItem?: unknown,
  repeatIndex?: number,
  repeatBasePath?: string,
): React.ReactElement | null {
  const element = spec.elements[elementKey];
  if (!element) return null;

  const ctx: PropResolutionContext = {
    stateModel,
    functions,
    directives,
    repeatItem,
    repeatIndex,
    repeatBasePath,
  };

  const repeatVisibility = splitContainerRepeatVisibility(
    element,
    repeatBasePath !== undefined,
    ctx.directives,
  );
  if (repeatVisibility.container !== undefined) {
    if (!evaluateVisibility(repeatVisibility.container, ctx)) {
      return null;
    }
  }

  const resolvedProps = resolveElementProps(
    element.props as Record<string, unknown>,
    ctx,
  );
  const resolvedElement: UIElement = { ...element, props: resolvedProps };

  const Component = registry[resolvedElement.type];
  if (!Component) return null;

  if (resolvedElement.repeat) {
    const repeat = resolvedElement.repeat;
    const statePath = resolveRepeatStatePath(repeat.statePath, repeatBasePath);
    if (statePath === undefined) {
      console.warn(
        "[json-render/react-pdf] $item in repeat.statePath used outside of a repeat scope",
      );
      return null;
    }

    const items =
      (getByPath(stateModel, statePath) as unknown[] | undefined) ?? [];
    const entries = filterRepeatEntries(
      items,
      statePath,
      repeatVisibility.itemFilter,
      ctx,
    );

    const itemChildren = entries.map(({ item, index }) => {
      const key =
        repeat.key && typeof item === "object" && item !== null
          ? String((item as Record<string, unknown>)[repeat.key!] ?? index)
          : String(index);

      const childPath = resolveRepeatItemStatePath(statePath, index);
      const children = resolvedElement.children?.map((childKey) =>
        renderElement(
          childKey,
          spec,
          registry,
          stateModel,
          functions,
          directives,
          item,
          index,
          childPath,
        ),
      );

      return <React.Fragment key={key}>{children}</React.Fragment>;
    });

    return (
      <Component key={elementKey} element={resolvedElement} emit={noopEmit}>
        {itemChildren}
      </Component>
    );
  }

  const children = resolvedElement.children?.map((childKey) =>
    renderElement(
      childKey,
      spec,
      registry,
      stateModel,
      functions,
      directives,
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

  const registry: RenderComponentRegistry = {
    ...(includeStandard ? standardComponents : {}),
    ...customRegistry,
  };

  const directiveRegistry = directives
    ? createDirectiveRegistry(directives)
    : undefined;

  const root = renderElement(
    spec.root,
    spec,
    registry,
    mergedState,
    functions,
    directiveRegistry,
  );
  return root ?? <></>;
}

/**
 * Render a json-render spec to a PDF buffer.
 *
 * This is a standalone server-side function that resolves the spec tree
 * without React hooks or contexts, making it safe to import in Next.js
 * route handlers and other server-only environments.
 */
export async function renderToBuffer(
  spec: Spec,
  options?: RenderOptions,
): Promise<Uint8Array> {
  const document = buildDocument(spec, options);
  return pdfRenderToBuffer(document as any);
}

/**
 * Render a json-render spec to a PDF readable stream.
 */
export async function renderToStream(
  spec: Spec,
  options?: RenderOptions,
): Promise<ReadableStream> {
  const document = buildDocument(spec, options);
  return pdfRenderToStream(document as any);
}

/**
 * Render a json-render spec to a PDF file on disk.
 */
export async function renderToFile(
  spec: Spec,
  filePath: string,
  options?: RenderOptions,
): Promise<void> {
  const document = buildDocument(spec, options);
  await pdfRender(document as any, filePath);
}
