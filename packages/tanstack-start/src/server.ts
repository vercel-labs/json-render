/** Server-safe TanStack Start helpers for server-side rendering. */

export { createStartApp } from "./create-app";
export { renderPage } from "./render-page";
export type {
  ServerComponentProps,
  ServerElementInfo,
  ServerComponent,
  ServerComponents,
  ServerRegistry,
  ServerRenderOptions,
} from "@json-render/react/server";
export {
  startComponentDefinitions,
  type StartComponentDefinitions,
} from "./catalog";
export { schema, type StartSchema, type StartSpec } from "./schema";
export { collectStaticPaths, matchRoute, splatToPath } from "./router";
export {
  metadataToHead,
  resolveMetadata,
  type ResolvedMetadata,
} from "./metadata";
export type {
  CreateStartAppOptions,
  HeadDescriptors,
  LoaderFn,
  MatchedRoute,
  PageData,
  StartAppExports,
  StartAppSpec,
  StartMetadata,
  StartRouteSpec,
} from "./types";
export type {
  ActionFn,
  Actions,
  BaseComponentProps,
  ComponentContext,
  ComponentFn,
  Components,
  EventHandle,
  SetState,
  StateModel,
} from "./catalog-types";
export type { Spec, StateStore } from "@json-render/core";
