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

/**
 * Extra options forwarded to Satori, such as `embedFont` or
 * `loadAdditionalAsset`. `width`, `height`, and `fonts` come from the
 * top-level `RenderOptions`.
 */
export type SatoriExtraOptions = Omit<
  SatoriOptions,
  "width" | "height" | "fonts"
>;

/** Result of building a spec's React element tree. */
export interface BuildTreeResult {
  tree: React.ReactElement;
  rootProps?: Record<string, unknown>;
}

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
  validateProps?: (
    type: string,
    props: Record<string, unknown>,
  ) => Record<string, unknown> | Promise<Record<string, unknown>>;
  validateDimensions?: (dimensions: { width: number; height: number }) => void;
  satori?: SatoriExtraOptions;
}

const noopEmit = () => {};
const DEFAULT_MAX_RESOLVED_ENTRIES = 50_000;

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

async function renderElement(
  elementKey: string,
  spec: Spec,
  registry: ComponentRegistry,
  stateModel: Record<string, unknown>,
  textBudget: TextBudget,
  validateProps: RenderOptions["validateProps"],
  repeatItem?: unknown,
  repeatIndex?: number,
  repeatBasePath?: string,
  budget?: RenderBudget,
  captureRootProps?: (props: Record<string, unknown>) => void,
): Promise<React.ReactElement | null> {
  if (!Object.hasOwn(spec.elements, elementKey)) return null;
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
  const validatedProps = validateProps
    ? await validateProps(element.type, resolvedProps)
    : resolvedProps;
  captureRootProps?.(validatedProps);
  const resolvedElement: UIElement = { ...element, props: validatedProps };

  if (!Object.hasOwn(registry, resolvedElement.type)) return null;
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
    const fragments: React.ReactElement[] = [];

    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      takeNode(budget);
      if (index > 0) {
        chargeResolvedValue(validatedProps, textBudget);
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
      const children: (React.ReactElement | null)[] = [];
      for (const childKey of resolvedElement.children ?? []) {
        children.push(
          await renderElement(
            childKey,
            spec,
            registry,
            stateModel,
            textBudget,
            validateProps,
            item,
            index,
            childPath,
            budget,
          ),
        );
      }

      fragments.push(
        <Component key={key} element={resolvedElement} emit={noopEmit}>
          {children.length > 0 ? children : undefined}
        </Component>,
      );
    }

    return <>{fragments}</>;
  }

  const children: (React.ReactElement | null)[] = [];
  for (const childKey of resolvedElement.children ?? []) {
    children.push(
      await renderElement(
        childKey,
        spec,
        registry,
        stateModel,
        textBudget,
        validateProps,
        repeatItem,
        repeatIndex,
        repeatBasePath,
        budget,
      ),
    );
  }

  return (
    <Component key={elementKey} element={resolvedElement} emit={noopEmit}>
      {children.length > 0 ? children : undefined}
    </Component>
  );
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

/**
 * Build the React element tree for a spec without rendering it through Satori.
 */
export async function buildTree(
  spec: Spec,
  options: RenderOptions = {},
): Promise<BuildTreeResult> {
  if (
    options.maxNodes !== undefined &&
    (!Number.isInteger(options.maxNodes) || options.maxNodes < 0)
  ) {
    throw new Error(
      `maxNodes must be a non-negative integer. Got ${String(options.maxNodes)}.`,
    );
  }

  const { registry: customRegistry, includeStandard = true } = options;
  const state = resolveState(spec, options);
  const textBudget = new TextBudget({
    maxResolvedEntries: DEFAULT_MAX_RESOLVED_ENTRIES,
  });

  const registry: ComponentRegistry = {
    ...(includeStandard ? standardComponents : {}),
    ...customRegistry,
  };
  const budget =
    options.maxNodes === undefined
      ? undefined
      : { remaining: options.maxNodes, limit: options.maxNodes };
  let rootProps: Record<string, unknown> | undefined;

  const root = await renderElement(
    spec.root,
    spec,
    registry,
    state,
    textBudget,
    options.validateProps,
    undefined,
    undefined,
    undefined,
    budget,
    (props) => {
      rootProps = props;
    },
  );
  return { tree: root ?? <></>, rootProps };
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
  const { tree, rootProps } = await buildTree(spec, options);
  const width = options.width ?? (rootProps?.width as number) ?? 1200;
  const height = options.height ?? (rootProps?.height as number) ?? 630;
  options.validateDimensions?.({ width, height });

  return satori(tree as React.ReactNode, {
    ...options.satori,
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
