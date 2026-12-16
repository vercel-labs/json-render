import React from "react";
import satori, { type SatoriOptions } from "satori";
import type { Spec, UIElement } from "@json-render/core";
import {
  resolveElementProps,
  resolveRepeatItemStatePath,
  resolveRepeatStatePath,
  evaluateVisibility,
  getByPath,
  TextBudget,
  chargeResolvedValue,
  type PropResolutionContext,
} from "@json-render/core";
import { standardComponents } from "./components/standard";
import type { ComponentRegistry } from "./types";

export { standardComponents };

export interface RenderOptions {
  registry?: ComponentRegistry;
  includeStandard?: boolean;
  state?: Record<string, unknown>;
  fonts?: SatoriOptions["fonts"];
  /** Override the Frame width. When omitted, uses the Frame component's width prop. */
  width?: number;
  /** Override the Frame height. When omitted, uses the Frame component's height prop. */
  height?: number;
  /** Maximum number of rendered elements, including repeat instances. */
  maxNodes?: number;
}

const noopEmit = () => {};

interface RenderBudget {
  remaining: number;
  limit: number;
}

function takeNode(budget?: RenderBudget): void {
  if (!budget) return;
  if (budget.remaining <= 0) {
    throw new Error(`Image spec exceeds the maximum of ${budget.limit} nodes.`);
  }
  budget.remaining -= 1;
}

function renderElement(
  elementKey: string,
  spec: Spec,
  registry: ComponentRegistry,
  stateModel: Record<string, unknown>,
  textBudget: TextBudget,
  repeatItem?: unknown,
  repeatIndex?: number,
  repeatBasePath?: string,
  budget?: RenderBudget,
): React.ReactElement | null {
  const element = spec.elements[elementKey];
  if (!element) return null;
  takeNode(budget);

  const ctx: PropResolutionContext = {
    stateModel,
    repeatItem,
    repeatIndex,
    repeatBasePath,
    textBudget,
  };

  if (element.visible !== undefined) {
    if (!evaluateVisibility(element.visible, ctx)) {
      return null;
    }
  }

  chargeResolvedValue(element.props as Record<string, unknown>, textBudget);
  const resolvedProps = resolveElementProps(
    element.props as Record<string, unknown>,
    ctx,
  );
  chargeResolvedValue(resolvedProps, textBudget);
  const resolvedElement: UIElement = { ...element, props: resolvedProps };

  const Component = registry[resolvedElement.type];
  if (!Component) return null;

  if (resolvedElement.repeat) {
    const repeat = resolvedElement.repeat;
    const statePath = resolveRepeatStatePath(repeat.statePath, repeatBasePath);
    if (statePath === undefined) {
      console.warn(
        "[json-render/image] $item in repeat.statePath used outside of a repeat scope",
      );
      return null;
    }

    const rawItems = getByPath(stateModel, statePath);
    const items = Array.isArray(rawItems) ? rawItems : [];

    const fragments = items.map((item, index) => {
      takeNode(budget);
      if (index > 0) {
        chargeResolvedValue(resolvedProps, textBudget);
      }
      let key = String(index);
      if (
        repeat.key &&
        typeof item === "object" &&
        item !== null &&
        Object.hasOwn(item, repeat.key)
      ) {
        const rawKey = (item as Record<string, unknown>)[repeat.key];
        if (
          typeof rawKey === "string" ||
          typeof rawKey === "number" ||
          typeof rawKey === "boolean"
        ) {
          chargeResolvedValue(rawKey, textBudget);
          key = String(rawKey);
        }
      }
      const childPath = resolveRepeatItemStatePath(statePath, index);
      const children = resolvedElement.children?.map((childKey) =>
        renderElement(
          childKey,
          spec,
          registry,
          stateModel,
          textBudget,
          item,
          index,
          childPath,
          budget,
        ),
      );

      return (
        <Component key={key} element={resolvedElement} emit={noopEmit}>
          {children}
        </Component>
      );
    });

    return <>{fragments}</>;
  }

  const children = resolvedElement.children?.map((childKey) =>
    renderElement(
      childKey,
      spec,
      registry,
      stateModel,
      textBudget,
      repeatItem,
      repeatIndex,
      repeatBasePath,
      budget,
    ),
  );

  return (
    <Component key={elementKey} element={resolvedElement} emit={noopEmit}>
      {children && children.length > 0 ? children : undefined}
    </Component>
  );
}

interface ImageDimensions {
  width: number;
  height: number;
}

function resolveState(
  spec: Spec,
  options: RenderOptions = {},
): Record<string, unknown> {
  return {
    ...spec.state,
    ...options.state,
  };
}

function getDimensions(
  spec: Spec,
  options: RenderOptions = {},
  state: Record<string, unknown> = resolveState(spec, options),
  textBudget: TextBudget = new TextBudget(),
): ImageDimensions {
  if (options.width && options.height) {
    return { width: options.width, height: options.height };
  }

  const rootElement = spec.elements[spec.root];
  const props = resolveElementProps(
    (rootElement?.props as Record<string, unknown> | undefined) ?? {},
    { stateModel: state, textBudget },
  );

  return {
    width: options.width ?? (props.width as number) ?? 1200,
    height: options.height ?? (props.height as number) ?? 630,
  };
}

function buildTree(
  spec: Spec,
  options: RenderOptions = {},
  state: Record<string, unknown> = resolveState(spec, options),
  textBudget: TextBudget = new TextBudget(),
): React.ReactElement {
  const { registry: customRegistry, includeStandard = true } = options;

  const registry: ComponentRegistry = {
    ...(includeStandard ? standardComponents : {}),
    ...customRegistry,
  };
  const budget =
    options.maxNodes === undefined
      ? undefined
      : { remaining: options.maxNodes, limit: options.maxNodes };

  const root = renderElement(
    spec.root,
    spec,
    registry,
    state,
    textBudget,
    undefined,
    undefined,
    undefined,
    budget,
  );
  return root ?? <></>;
}

/**
 * Render a json-render spec to an SVG string.
 *
 * Uses Satori to convert the spec's component tree into SVG.
 * No additional dependencies are needed beyond satori.
 */
export async function renderToSvg(
  spec: Spec,
  options: RenderOptions = {},
): Promise<string> {
  const state = resolveState(spec, options);
  const textBudget = new TextBudget({ maxResolvedEntries: 50_000 });
  const tree = buildTree(spec, options, state, textBudget);
  const { width, height } = getDimensions(spec, options, state, textBudget);

  return satori(tree as React.ReactNode, {
    width,
    height,
    fonts: options.fonts ?? [],
  });
}

/**
 * Render a json-render spec to a PNG buffer.
 *
 * Requires `@resvg/resvg-js` to be installed as a peer dependency.
 * The SVG is first generated via Satori, then rasterized to PNG.
 */
export async function renderToPng(
  spec: Spec,
  options: RenderOptions = {},
): Promise<Uint8Array> {
  const svg = await renderToSvg(spec, options);

  let Resvg: typeof import("@resvg/resvg-js").Resvg;
  try {
    const mod = await import("@resvg/resvg-js");
    Resvg = mod.Resvg;
  } catch {
    throw new Error(
      "@resvg/resvg-js is required for PNG output. Install it with: npm install @resvg/resvg-js",
    );
  }

  const resvg = new Resvg(svg);
  const pngData = resvg.render();
  return pngData.asPng();
}
