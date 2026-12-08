import type { ReactNode } from "react";
import {
  evaluateStaticSpec,
  StaticEvalError,
  type ResolvedNode,
} from "@json-render/core";
import {
  materializeSpec,
  type ServerRenderOptions,
} from "@json-render/react/server";
import type { PageData } from "./types";

function countType(node: ResolvedNode | null, type: string): number {
  if (!node || node.status !== "render") return 0;
  if (node.type === type) return 1;
  let total = 0;
  for (const child of node.children ?? []) total += countType(child, type);
  for (const list of Object.values(node.slots ?? {})) {
    for (const child of list) total += countType(child, type);
  }
  return total;
}

/** Render a page and optional layout spec into a React server tree. */
export function renderPage(
  data: PageData,
  options: ServerRenderOptions,
): ReactNode {
  const { components, onError, ...evalOptions } = options;
  const maxNodes =
    evalOptions.maxNodes !== undefined &&
    Number.isFinite(evalOptions.maxNodes) &&
    evalOptions.maxNodes >= 1
      ? Math.floor(evalOptions.maxNodes)
      : 10_000;
  const baseState =
    data.initialState !== undefined
      ? data.initialState
      : { ...(data.layoutSpec?.state ?? {}), ...(data.spec.state ?? {}) };
  const state = { ...baseState, ...(evalOptions.state ?? {}) };
  const pageSpec =
    data.spec.state !== undefined
      ? { ...data.spec, state: undefined }
      : data.spec;
  const pageResult = evaluateStaticSpec(pageSpec, {
    ...evalOptions,
    state,
    hasComponent: (type) => Object.hasOwn(components, type),
  });
  if (pageResult.status === "fatal") {
    throw new StaticEvalError(pageResult.issue);
  }
  if (!data.layoutSpec) {
    return materializeSpec(pageResult, { components, onError });
  }
  const catalogComponents = evalOptions.catalog?.data.components;
  const layoutCatalog =
    catalogComponents && !Object.hasOwn(catalogComponents, "Slot")
      ? { data: { components: { ...catalogComponents, Slot: {} } } }
      : evalOptions.catalog;
  let page: ReactNode;
  const layoutComponents = { ...components, Slot: () => page };
  const layoutSpec =
    data.layoutSpec.state !== undefined
      ? { ...data.layoutSpec, state: undefined }
      : data.layoutSpec;
  const layoutResult = evaluateStaticSpec(layoutSpec, {
    ...evalOptions,
    state,
    catalog: layoutCatalog,
    hasComponent: (type) => Object.hasOwn(layoutComponents, type),
  });
  if (layoutResult.status === "fatal") {
    throw new StaticEvalError(layoutResult.issue);
  }
  const slots = countType(layoutResult.root, "Slot");
  if (layoutResult.nodeCount + slots * pageResult.nodeCount > maxNodes) {
    throw new StaticEvalError({
      code: "limit",
      message: `Composed layout and page exceed ${maxNodes} nodes`,
    });
  }
  page = materializeSpec(pageResult, { components, onError });
  return materializeSpec(layoutResult, {
    components: layoutComponents,
    onError,
  });
}
