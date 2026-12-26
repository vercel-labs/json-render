export { schema, type TuiSchema, type TuiSpec } from "./schema";
export {
  standardComponentDefinitions,
  TuiToneSchema,
  TuiColorSchema,
  TuiBorderSchema,
  TuiAgentModeSchema,
  TuiItemSchema,
  CanvasShapeSchema,
  type ComponentDefinition,
  type ActionDefinition,
} from "./catalog";
export {
  createSession,
  reduceStatus,
  type SessionStatus,
  type PendingConfirmation,
  type SessionEvent,
  type SessionOutcome,
  type TuiActionHandler,
  type SessionOptions,
  type TriggerContext,
  type TuiSession,
} from "./machine";
export { type ResolvedNode } from "./layout";
export {
  Button,
  standardComponents,
  type ButtonProps,
  type ComponentRegistry,
  type ComponentRenderContext,
  type ComponentRenderer,
} from "./components";
export {
  runTui,
  createTestTui,
  renderSession,
  type RunTuiOptions,
  type TestTuiOptions,
  type RunningTui,
  type TestTui,
} from "./renderer";
export {
  createStateStore,
  type Spec,
  type StateStore,
  type StateModel,
  type JsonPatch,
  type ActionBinding,
} from "@json-render/core";
