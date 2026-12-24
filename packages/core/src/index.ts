// Types
export type {
  DynamicValue,
  DynamicValueNode,
  DynamicString,
  DynamicNumber,
  DynamicBoolean,
  RepeatStatePath,
  UIElement,
  FlatElement,
  Spec,
  VisibilityCondition,
  StateCondition,
  ItemCondition,
  IndexCondition,
  ValueCondition,
  ComparisonValue,
  SingleCondition,
  AndCondition,
  OrCondition,
  StateModel,
  StateStore,
  ComponentSchema,
  ValidationMode,
  PatchOp,
  JsonPatch,
  // SpecStream types
  SpecStreamLine,
  SpecStreamCompiler,
  SpecStreamCompilerOptions,
  StreamLineOutcome,
  StreamDiagnostic,
  // Mixed stream types (chat + GenUI)
  MixedStreamCallbacks,
  MixedStreamParser,
  MixedStreamParserOptions,
  // Splitting a complete text into the segments the transform streams
  SpecTextSegment,
  SpecPatchSegment,
  SpecSegment,
  SplitSpecTextResult,
  SplitSpecTextOptions,
  // AI SDK stream transform
  StreamChunk,
  JsonRenderTransformOptions,
  SpecDataPart,
} from "./types";

export {
  DynamicValueSchema,
  DynamicStringSchema,
  DynamicNumberSchema,
  DynamicBooleanSchema,
  resolveDynamicValue,
  getByPath,
  resolveRepeatStatePath,
  resolveRepeatItemStatePath,
  setByPath,
  addByPath,
  removeByPath,
  findFormValue,
  // SpecStream - streaming format for building specs (RFC 6902)
  parseSpecStreamLine,
  classifySpecStreamLine,
  applySpecStreamPatch,
  applySpecPatch,
  applySpecPatchImmutable,
  cloneAlongPath,
  nestedToFlat,
  compileSpecStream,
  createSpecStreamCompiler,
  // Mixed stream parser (chat + GenUI)
  createMixedStreamParser,
  // Whole-text split that matches what the transform streams
  splitSpecText,
  // AI SDK stream transform
  createJsonRenderTransform,
  pipeJsonRender,
  SPEC_DATA_PART,
  SPEC_DATA_PART_TYPE,
} from "./types";

// State Store
export type { StoreAdapterConfig } from "./state-store";
export { createStateStore } from "./state-store";

// JSON Pointer codec
export {
  appendPointerSegment,
  escapePointerToken,
  formatJsonPointer,
  parseArrayIndex,
  parseJsonPointer,
  unescapePointerToken,
} from "./pointer";

// Visibility
export type { VisibilityContext } from "./visibility";

export {
  VisibilityConditionSchema,
  VisibilityConditionStrictSchema,
  conditionUsesItemScope,
  splitRepeatVisibility,
  evaluateVisibility,
  visibility,
} from "./visibility";

// Prop Expressions
export type {
  PropExpression,
  PropResolutionContext,
  ComputedFunction,
} from "./props";

export {
  resolvePropValue,
  resolveElementProps,
  resolveBindings,
  resolveActionParam,
} from "./props";

// Expanded text budgets
export type {
  TextBudgetOptions,
  TemplateReferenceResolver,
  ResolvedValueOptions,
} from "./text-budget";

export {
  DEFAULT_MAX_EXPANDED_STRING,
  DEFAULT_MAX_EXPANDED_TEXT,
  DEFAULT_MAX_RESOLVED_ENTRIES,
  TextBudget,
  TextBudgetError,
  chargeResolvedValue,
  expandTemplate,
} from "./text-budget";

export type {
  StaticEvalErrorCode,
  StaticEvalIssue,
  StaticEvalCatalog,
  StaticEvalOptions,
  ResolvedNode,
  StaticEvalResult,
  ServerElementInfo,
  ServerComponentProps,
} from "./static-eval";

export {
  StaticEvalError,
  evaluateStaticSpec,
  toServerElementInfo,
} from "./static-eval";

// Custom Directives
export type { DirectiveDefinition, DirectiveRegistry } from "./directives";

export {
  defineDirective,
  createDirectiveRegistry,
  findDirective,
} from "./directives";

// Actions
export type {
  ActionBinding,
  /** @deprecated Use ActionBinding instead */
  Action,
  ActionConfirm,
  ActionOnSuccess,
  ActionOnSuccessStep,
  ActionOnError,
  ActionOnErrorStep,
  ActionHandler,
  ActionDefinition,
  ResolvedAction,
  ActionStepBudget,
  ActionExecutionContext,
  ResolveActionOptions,
} from "./actions";

// Action observer (devtools hook)
export type {
  ActionDispatchInfo,
  ActionSettleInfo,
  ActionObserver,
} from "./action-observer";
export {
  registerActionObserver,
  notifyActionDispatch,
  notifyActionSettle,
  nextActionDispatchId,
} from "./action-observer";

// Devtools active flag
export {
  markDevtoolsActive,
  isDevtoolsActive,
  subscribeDevtoolsActive,
} from "./devtools-flag";

export {
  DEFAULT_MAX_ACTION_STEPS,
  ActionBindingSchema,
  /** @deprecated Use ActionBindingSchema instead */
  ActionSchema,
  ActionConfirmSchema,
  ActionOnSuccessSchema,
  ActionOnSuccessStepSchema,
  ActionOnErrorSchema,
  ActionOnErrorStepSchema,
  resolveAction,
  executeAction,
  interpolateString,
  actionBinding,
  /** @deprecated Use actionBinding instead */
  action,
} from "./actions";

// Validation
export type {
  ValidationCheck,
  ValidationConfig,
  ValidationFunction,
  ValidationFunctionDefinition,
  ValidationCheckResult,
  ValidationResult,
  ValidationContext,
} from "./validation";

export {
  ValidationCheckSchema,
  ValidationConfigSchema,
  builtInValidationFunctions,
  runValidationCheck,
  runValidation,
  check,
} from "./validation";

// Spec Structural Validation
export type {
  SpecIssueSeverity,
  SpecIssue,
  SpecValidationIssues,
  ValidateSpecOptions,
} from "./spec-validator";

export { validateSpec, autoFixSpec, formatSpecIssues } from "./spec-validator";

// Schema — defines the grammar (how specs and catalogs are structured)
export type {
  SchemaBuilder,
  SchemaType,
  SchemaDefinition,
  Schema,
  PromptTemplate,
  SchemaOptions,
  BuiltInAction,
} from "./schema";

export { defineSchema } from "./schema";

// Catalog — defines the vocabulary (what components and actions are available)
export type {
  Catalog,
  JsonSchemaOptions,
  PromptOptions,
  PromptContext,
  ValidateOptions,
  SpecValidationResult,
  InferCatalogInput,
  InferSpec,
  InferCatalogComponents,
  InferCatalogActions,
  InferComponentProps,
  InferActionParams,
} from "./schema";

export { defineCatalog } from "./schema";

// User Prompt Builder
export type { UserPromptOptions } from "./prompt";

export { buildUserPrompt } from "./prompt";

// Object diff & merge (format-agnostic)
export { deepMergeSpec } from "./merge";
export { diffToPatches } from "./diff";

// Edit modes
export type {
  EditMode,
  EditConfig,
  BuildEditUserPromptOptions,
} from "./edit-modes";
export {
  buildEditInstructions,
  buildEditUserPrompt,
  isNonEmptySpec,
} from "./edit-modes";

// Experimental composition — these APIs may change in any release.
export { experimental_composeSpec } from "./experimental-compose";
export type {
  Experimental_CompositionCatalog,
  Experimental_CompositionCandidate,
  Experimental_ChoiceQuestion,
  Experimental_CompositionEvaluation,
  Experimental_CompositionEvaluator,
  Experimental_CompositionStep,
  Experimental_CompositionEvent,
  Experimental_ComposeSpecOptions,
} from "./experimental-compose";
export { experimental_createEvaluator } from "./experimental-evaluator";
export type { Experimental_EvaluatorOptions } from "./experimental-evaluator";

// URL safety
export type { UrlSanitizeOptions } from "./url";
export {
  SAFE_URL_SCHEMES,
  sanitizeUrl,
  isSafeUrl,
  sanitizeTerminalUrl,
} from "./url";
