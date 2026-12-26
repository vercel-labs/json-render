import { z } from "zod";
import type { DynamicValue, StateModel } from "./types";
import { DynamicValueSchema, resolveDynamicValue } from "./types";
import { TextBudget, expandTemplate } from "./text-budget";

/**
 * Confirmation dialog configuration
 */
export interface ActionConfirm {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "default" | "danger";
}

/**
 * A single success handler step
 */
export type ActionOnSuccessStep =
  | { navigate: string }
  | { set: Record<string, unknown> }
  | { action: string; params?: Record<string, DynamicValue> };

/**
 * Action success handler — a single step, or a list of steps run in order.
 */
export type ActionOnSuccess = ActionOnSuccessStep | ActionOnSuccessStep[];

/**
 * A single error handler step
 */
export type ActionOnErrorStep =
  | { set: Record<string, unknown> }
  | { action: string; params?: Record<string, DynamicValue> };

/**
 * Action error handler — a single step, or a list of steps run in order.
 */
export type ActionOnError = ActionOnErrorStep | ActionOnErrorStep[];

/**
 * Action binding — maps an event to an action invocation.
 *
 * Used inside the `on` field of a UIElement:
 * ```json
 * { "on": { "press": { "action": "setState", "params": { "statePath": "/x", "value": 1 } } } }
 * ```
 */
export interface ActionBinding {
  /** Action name (must be in catalog) */
  action: string;
  /** Parameters to pass to the action handler */
  params?: Record<string, DynamicValue>;
  /** Confirmation dialog before execution */
  confirm?: ActionConfirm;
  /** Handler steps to run after successful execution */
  onSuccess?: ActionOnSuccess;
  /** Handler steps to run after failed execution */
  onError?: ActionOnError;
  /** Whether to prevent default browser behavior (e.g. navigation on links) */
  preventDefault?: boolean;
}

/**
 * @deprecated Use ActionBinding instead
 */
export type Action = ActionBinding;

/**
 * Schema for action confirmation
 */
export const ActionConfirmSchema = z.object({
  title: z.string(),
  message: z.string(),
  confirmLabel: z.string().optional(),
  cancelLabel: z.string().optional(),
  variant: z.enum(["default", "danger"]).optional(),
});

/**
 * Schema for a single success handler step
 */
export const ActionOnSuccessStepSchema = z.union([
  z.object({ navigate: z.string() }),
  z.object({ set: z.record(z.string(), z.unknown()) }),
  z.object({
    action: z.string(),
    params: z.record(z.string(), DynamicValueSchema).optional(),
  }),
]);

/**
 * Schema for success handlers — a single step, or a list of steps.
 */
export const ActionOnSuccessSchema = z.union([
  ActionOnSuccessStepSchema,
  z.array(ActionOnSuccessStepSchema),
]);

/**
 * Schema for a single error handler step
 */
export const ActionOnErrorStepSchema = z.union([
  z.object({ set: z.record(z.string(), z.unknown()) }),
  z.object({
    action: z.string(),
    params: z.record(z.string(), DynamicValueSchema).optional(),
  }),
]);

/**
 * Schema for error handlers — a single step, or a list of steps.
 */
export const ActionOnErrorSchema = z.union([
  ActionOnErrorStepSchema,
  z.array(ActionOnErrorStepSchema),
]);

/**
 * Full action binding schema
 */
export const ActionBindingSchema = z.object({
  action: z.string(),
  params: z.record(z.string(), DynamicValueSchema).optional(),
  confirm: ActionConfirmSchema.optional(),
  onSuccess: ActionOnSuccessSchema.optional(),
  onError: ActionOnErrorSchema.optional(),
  preventDefault: z.boolean().optional(),
});

/**
 * @deprecated Use ActionBindingSchema instead
 */
export const ActionSchema = ActionBindingSchema;

/**
 * Action handler function signature
 */
export type ActionHandler<
  TParams = Record<string, unknown>,
  TResult = unknown,
> = (params: TParams) => Promise<TResult> | TResult;

/**
 * Action definition in catalog
 */
export interface ActionDefinition<TParams = Record<string, unknown>> {
  /** Zod schema for params validation */
  params?: z.ZodType<TParams>;
  /** Description for AI */
  description?: string;
}

/**
 * The step budget of one chain of action executions.
 *
 * A chained step runs from the same budget as the execution that dispatched
 * it, so a handler list that branches into nested lists cannot reset the cap.
 */
export interface ActionStepBudget {
  /** Steps this chain may still run */
  remaining: number;
  /** Steps this chain may run, for the warning */
  limit: number;
  /** Whether the limit was already reported for this chain */
  reported: boolean;
}

/** Budgets of chained steps, keyed by the object core handed to a provider. */
const chainedStepBudgets = new WeakMap<object, ActionStepBudget>();

/**
 * Resolved action with all dynamic values resolved
 */
export interface ResolvedAction {
  action: string;
  params: Record<string, unknown>;
  confirm?: ActionConfirm;
  onSuccess?: ActionOnSuccess;
  onError?: ActionOnError;
  /**
   * The step budget of the chain this action was dispatched in, when core
   * dispatched it as a chained step. A chained execution reuses this budget
   * instead of starting a new one.
   */
  stepBudget?: ActionStepBudget;
}

/** Options accepted when resolving an action binding. */
export interface ResolveActionOptions {
  /**
   * Shared budget for the text expanded by this action, so chained actions in
   * one execution cannot accumulate unbounded confirm/param strings.
   */
  textBudget?: TextBudget;
}

/**
 * Resolve all dynamic values in an action binding
 */
export function resolveAction(
  binding: ActionBinding,
  stateModel: StateModel,
  options: ResolveActionOptions = {},
): ResolvedAction {
  const resolvedParams: Record<string, unknown> = {};

  if (binding.params) {
    for (const [key, value] of Object.entries(binding.params)) {
      resolvedParams[key] = resolveDynamicValue(value, stateModel);
    }
  }

  // Interpolate confirmation message if present
  let confirm = binding.confirm;
  if (confirm) {
    const budget = options.textBudget ?? new TextBudget();
    confirm = {
      ...confirm,
      message: interpolateString(confirm.message, stateModel, budget),
      title: interpolateString(confirm.title, stateModel, budget),
    };
    // The button labels are shown verbatim, so they are charged to the same
    // budget as the interpolated text they appear with instead of skipping it.
    budget.charge((confirm.confirmLabel ?? "").length);
    budget.charge((confirm.cancelLabel ?? "").length);
  }

  // A chained step keeps the budget of the execution that dispatched it, so a
  // provider that resolves the step hands the same budget to the executor.
  const stepBudget = chainedStepBudgets.get(binding);

  return {
    action: binding.action,
    params: resolvedParams,
    confirm,
    onSuccess: binding.onSuccess,
    onError: binding.onError,
    ...(stepBudget ? { stepBudget } : {}),
  };
}

/**
 * Interpolate ${path} expressions in a string.
 *
 * Segments are charged to `textBudget` (or to a fresh budget for this call) as
 * they are appended, so an oversized result throws instead of being built.
 */
export function interpolateString(
  template: string,
  stateModel: StateModel,
  textBudget?: TextBudget,
): string {
  return expandTemplate(
    template,
    (path) => resolveDynamicValue({ $state: path }, stateModel),
    textBudget ?? new TextBudget(),
  );
}

/**
 * The most steps one action execution may run.
 *
 * A handler list can repeat the same step, and a watch fires on every state
 * change, so an unbounded list would run all of those steps from one change.
 */
export const DEFAULT_MAX_ACTION_STEPS = 64;

/**
 * Context for action execution
 */
export interface ActionExecutionContext {
  /** The resolved action */
  action: ResolvedAction;
  /** The action handler from the host */
  handler: ActionHandler;
  /**
   * Steps this execution may run, including chained steps.
   * Default: {@link DEFAULT_MAX_ACTION_STEPS}.
   */
  maxSteps?: number;
  /** Function to update state model */
  setState: (path: string, value: unknown) => void;
  /** Function to navigate */
  navigate?: (path: string) => void;
  /** Function to execute another action */
  executeAction?: (binding: ActionBinding) => Promise<void>;
}

/**
 * Context needed to run a single success or error step
 */
type ActionStepContext = Pick<
  ActionExecutionContext,
  "setState" | "navigate" | "executeAction"
>;

/**
 * Normalize a handler into the ordered list of steps to run
 */
function toSteps<TStep>(handler: TStep | TStep[]): TStep[] {
  return Array.isArray(handler) ? handler : [handler];
}

/**
 * The budget an execution runs from.
 *
 * A chained step reuses the budget of the execution that dispatched it, so
 * nested handler lists share one cap. `maxSteps` can only narrow a shared
 * budget, never widen it.
 */
function budgetFor(
  action: ResolvedAction,
  maxSteps: number | undefined,
): ActionStepBudget {
  const shared = chainedStepBudgets.get(action) ?? action.stepBudget;
  if (shared) {
    if (maxSteps !== undefined) {
      const limit = Math.max(0, maxSteps);
      shared.remaining = Math.min(shared.remaining, limit);
      shared.limit = Math.min(shared.limit, limit);
    }
    return shared;
  }
  const limit = Math.max(0, maxSteps ?? DEFAULT_MAX_ACTION_STEPS);
  return { remaining: limit, limit, reported: false };
}

/**
 * Hand one chained step to the host with the budget of this execution.
 *
 * The step is copied for every call, so two executions of the same spec object
 * never share the copy that carries the budget.
 */
async function runChainedStep(
  step: ActionBinding,
  budget: ActionStepBudget,
  ctx: ActionStepContext,
): Promise<void> {
  if (!ctx.executeAction) return;
  const chainedStep = { ...step };
  chainedStepBudgets.set(chainedStep, budget);
  await ctx.executeAction(chainedStep);
}

/**
 * Run a single success handler step
 */
async function runOnSuccessStep(
  step: ActionOnSuccessStep,
  budget: ActionStepBudget,
  ctx: ActionStepContext,
): Promise<void> {
  if ("navigate" in step) {
    ctx.navigate?.(step.navigate);
  } else if ("set" in step) {
    for (const [path, value] of Object.entries(step.set)) {
      ctx.setState(path, value);
    }
  } else {
    await runChainedStep(step, budget, ctx);
  }
}

/**
 * Run a single error handler step, resolving `$error.message` in `set` values
 * to the thrown error's message
 */
async function runOnErrorStep(
  step: ActionOnErrorStep,
  error: unknown,
  budget: ActionStepBudget,
  ctx: ActionStepContext,
): Promise<void> {
  if ("set" in step) {
    for (const [path, value] of Object.entries(step.set)) {
      // Replace $error.message with actual error
      const resolvedValue =
        typeof value === "string" && value === "$error.message"
          ? (error as Error).message
          : value;
      ctx.setState(path, resolvedValue);
    }
  } else {
    await runChainedStep(step, budget, ctx);
  }
}

/**
 * Execute an action with all callbacks
 */
export async function executeAction(
  ctx: ActionExecutionContext,
): Promise<void> {
  const { action, handler, setState, navigate, executeAction } = ctx;
  const stepContext: ActionStepContext = { setState, navigate, executeAction };
  const budget = budgetFor(action, ctx.maxSteps);

  // Each step draws from the chain's budget, so a handler list that repeats a
  // step, or a step whose own handlers list more steps, cannot run more of them
  // than the budget allows. A chained step starts from the budget of the
  // execution that dispatched it, so nesting does not reset the cap.
  function takeStep(): boolean {
    if (budget.remaining > 0) {
      budget.remaining -= 1;
      return true;
    }
    if (!budget.reported) {
      budget.reported = true;
      console.warn(
        `[json-render] Stopped action "${action.action}" after ${budget.limit} steps; its handlers keep chaining steps.`,
      );
    }
    return false;
  }

  try {
    await handler(action.params);

    // Handle success, running one step or a list of steps in order
    if (action.onSuccess) {
      for (const step of toSteps(action.onSuccess)) {
        if (!takeStep()) return;
        await runOnSuccessStep(step, budget, stepContext);
      }
    }
  } catch (error) {
    // Handle error, running one step or a list of steps in order
    if (action.onError) {
      for (const step of toSteps(action.onError)) {
        if (!takeStep()) return;
        await runOnErrorStep(step, error, budget, stepContext);
      }
    } else {
      throw error;
    }
  }
}

/**
 * Helper to create action bindings
 */
export const actionBinding = {
  /** Create a simple action binding */
  simple: (
    actionName: string,
    params?: Record<string, DynamicValue>,
  ): ActionBinding => ({
    action: actionName,
    params,
  }),

  /** Create an action binding with confirmation */
  withConfirm: (
    actionName: string,
    confirm: ActionConfirm,
    params?: Record<string, DynamicValue>,
  ): ActionBinding => ({
    action: actionName,
    params,
    confirm,
  }),

  /** Create an action binding with success handler */
  withSuccess: (
    actionName: string,
    onSuccess: ActionOnSuccess,
    params?: Record<string, DynamicValue>,
  ): ActionBinding => ({
    action: actionName,
    params,
    onSuccess,
  }),
};

/**
 * @deprecated Use actionBinding instead
 */
export const action = actionBinding;
