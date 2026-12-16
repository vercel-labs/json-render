import { z } from "zod";
import type { DynamicValue, StateModel, VisibilityCondition } from "./types";
import { DynamicValueSchema, resolveDynamicValue } from "./types";
import { VisibilityConditionSchema, evaluateVisibility } from "./visibility";
import { toDecimalNumber, toFiniteNumber } from "./numeric";
import { resolvePropValue } from "./props";

/**
 * Validation check definition
 */
export interface ValidationCheck {
  /** Validation type (built-in or from catalog) */
  type: string;
  /** Additional arguments for the validation */
  args?: Record<string, DynamicValue>;
  /** Error message to display if check fails */
  message: string;
}

/**
 * Validation configuration for a field
 */
export interface ValidationConfig {
  /** Array of checks to run */
  checks?: ValidationCheck[];
  /** When to run validation */
  validateOn?: "change" | "blur" | "submit";
  /** Condition for when validation is enabled */
  enabled?: VisibilityCondition;
}

/**
 * Schema for validation check
 */
export const ValidationCheckSchema = z.object({
  type: z.string(),
  args: z.record(z.string(), DynamicValueSchema).optional(),
  message: z.string(),
});

/**
 * Schema for validation config
 */
export const ValidationConfigSchema = z.object({
  checks: z.array(ValidationCheckSchema).optional(),
  validateOn: z.enum(["change", "blur", "submit"]).optional(),
  enabled: VisibilityConditionSchema.optional(),
});

/**
 * Validation function signature
 */
export type ValidationFunction = (
  value: unknown,
  args?: Record<string, unknown>,
) => boolean;

/**
 * Validation function definition in catalog
 */
export interface ValidationFunctionDefinition {
  /** The validation function */
  validate: ValidationFunction;
  /** Description for AI */
  description?: string;
}

const matchesImpl: ValidationFunction = (
  value: unknown,
  args?: Record<string, unknown>,
) => {
  const other = args?.other;
  return value === other;
};

type RangeMeasure = (value: unknown) => number | undefined;

function rangeCheck(measure: RangeMeasure): ValidationFunction {
  return (value: unknown, args?: Record<string, unknown>) => {
    const min = args?.min;
    const max = args?.max;
    if (typeof min !== "number" || typeof max !== "number") return false;
    if (!Number.isFinite(min) || !Number.isFinite(max)) return false;
    const measured = measure(value);
    if (measured === undefined || !Number.isFinite(measured)) return false;
    return measured >= min && measured <= max;
  };
}

/**
 * Built-in validation functions
 */
export const builtInValidationFunctions: Record<string, ValidationFunction> = {
  /**
   * Check if value is not null, undefined, or empty string
   */
  required: (value: unknown) => {
    if (value === null || value === undefined) return false;
    if (typeof value === "string") return value.trim().length > 0;
    if (Array.isArray(value)) return value.length > 0;
    return true;
  },

  /**
   * Check if value is a valid email address
   */
  email: (value: unknown) => {
    if (typeof value !== "string") return false;
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
  },

  /**
   * Check minimum string length
   */
  minLength: (value: unknown, args?: Record<string, unknown>) => {
    if (typeof value !== "string") return false;
    const min = args?.min;
    if (typeof min !== "number") return false;
    return value.length >= min;
  },

  /**
   * Check maximum string length
   */
  maxLength: (value: unknown, args?: Record<string, unknown>) => {
    if (typeof value !== "string") return false;
    const max = args?.max;
    if (typeof max !== "number") return false;
    return value.length <= max;
  },

  /**
   * Check if string matches a regex pattern
   */
  pattern: (value: unknown, args?: Record<string, unknown>) => {
    if (typeof value !== "string") return false;
    const pattern = args?.pattern;
    if (typeof pattern !== "string") return false;
    try {
      return new RegExp(pattern).test(value);
    } catch {
      return false;
    }
  },

  /**
   * Check minimum numeric value
   */
  min: (value: unknown, args?: Record<string, unknown>) => {
    const min = args?.min;
    if (typeof min !== "number") return false;
    return toDecimalNumber(value) >= min;
  },

  /**
   * Check maximum numeric value
   */
  max: (value: unknown, args?: Record<string, unknown>) => {
    const max = args?.max;
    if (typeof max !== "number") return false;
    return toDecimalNumber(value) <= max;
  },

  /**
   * Check that a number or numeric string falls within an inclusive range
   */
  between: rangeCheck(toDecimalNumber),

  /**
   * Check that a string length falls within an inclusive range
   */
  lengthBetween: rangeCheck((value) =>
    typeof value === "string" ? value.length : undefined,
  ),

  /**
   * Check if value is a number
   */
  numeric: (value: unknown) => {
    return toFiniteNumber(value) !== undefined;
  },

  /**
   * Check if value is a valid URL
   */
  url: (value: unknown) => {
    if (typeof value !== "string") return false;
    try {
      new URL(value);
      return true;
    } catch {
      return false;
    }
  },

  /**
   * Check if value matches another field
   */
  matches: matchesImpl,

  /**
   * Alias for matches with a more descriptive name for cross-field equality
   */
  equalTo: matchesImpl,

  /**
   * Check if value is less than another field's value.
   * Supports numbers, strings (useful for ISO date comparison), and
   * cross-type numeric coercion (e.g. string "3" vs number 5).
   */
  lessThan: (value: unknown, args?: Record<string, unknown>) => {
    const other = args?.other;
    if (value == null || other == null || value === "" || other === "")
      return false;
    if (typeof value === "number" && typeof other === "number")
      return value < other;
    if (typeof value === "string" && typeof other === "string")
      return value < other;
    const numVal = Number(value);
    const numOther = Number(other);
    if (!isNaN(numVal) && !isNaN(numOther)) return numVal < numOther;
    return false;
  },

  /**
   * Check if value is greater than another field's value.
   * Supports numbers, strings (useful for ISO date comparison), and
   * cross-type numeric coercion (e.g. string "7" vs number 5).
   */
  greaterThan: (value: unknown, args?: Record<string, unknown>) => {
    const other = args?.other;
    if (value == null || other == null || value === "" || other === "")
      return false;
    if (typeof value === "number" && typeof other === "number")
      return value > other;
    if (typeof value === "string" && typeof other === "string")
      return value > other;
    const numVal = Number(value);
    const numOther = Number(other);
    if (!isNaN(numVal) && !isNaN(numOther)) return numVal > numOther;
    return false;
  },

  /**
   * Required only when a condition is met.
   * Uses JS truthiness: 0, false, "", null, and undefined are all
   * treated as "condition not met" (field not required), matching
   * the visibility system's bare-condition semantics.
   */
  requiredIf: (value: unknown, args?: Record<string, unknown>) => {
    const condition = args?.field;
    if (!condition) return true;
    if (value === null || value === undefined) return false;
    if (typeof value === "string") return value.trim().length > 0;
    if (Array.isArray(value)) return value.length > 0;
    return true;
  },
};

/**
 * Validation result for a single check
 */
export interface ValidationCheckResult {
  type: string;
  valid: boolean;
  message: string;
}

/**
 * Full validation result for a field
 */
export interface ValidationResult {
  valid: boolean;
  errors: string[];
  checks: ValidationCheckResult[];
}

/**
 * Context for running validation
 */
export interface ValidationContext {
  /** Current value to validate */
  value: unknown;
  /** Full data model for resolving paths */
  stateModel: StateModel;
  /** Custom validation functions from catalog */
  customFunctions?: Record<string, ValidationFunction>;
}

type RequiredArgType = "any" | "number" | "string";

const REQUIRED_CHECK_ARGS: Record<string, Record<string, RequiredArgType>> = {
  minLength: { min: "number" },
  maxLength: { max: "number" },
  min: { min: "number" },
  max: { max: "number" },
  between: { min: "number", max: "number" },
  lengthBetween: { min: "number", max: "number" },
  pattern: { pattern: "string" },
  matches: { other: "any" },
  equalTo: { other: "any" },
  lessThan: { other: "any" },
  greaterThan: { other: "any" },
  requiredIf: { field: "any" },
};

const WARNED_CHECK_ARGS_MAX = 200;
const warnedCheckArgs = new Set<string>();

/** @internal Test-only: clear the deduplication set for check arg warnings. */
export function _resetWarnedCheckArgs(): void {
  warnedCheckArgs.clear();
}

function satisfiesRequiredArg(
  value: unknown,
  expected: RequiredArgType,
): boolean {
  if (expected === "any") return value !== undefined;
  if (expected === "number") {
    return typeof value === "number" && Number.isFinite(value);
  }
  return typeof value === "string";
}

function isProduction(): boolean {
  try {
    return process.env.NODE_ENV === "production";
  } catch {
    return false;
  }
}

function warnRequiredCheckArgs(
  type: string,
  rawArgs: Record<string, unknown> | undefined,
  resolvedArgs: Record<string, unknown>,
): void {
  if (isProduction()) return;

  const required = REQUIRED_CHECK_ARGS[type];
  if (!required) return;

  for (const [argName, expected] of Object.entries(required)) {
    const satisfied =
      expected === "any"
        ? rawArgs !== undefined &&
          Object.prototype.hasOwnProperty.call(rawArgs, argName)
        : satisfiesRequiredArg(resolvedArgs[argName], expected);
    if (satisfied) continue;

    const key = `${type}:${argName}`;
    if (warnedCheckArgs.has(key)) continue;
    if (warnedCheckArgs.size < WARNED_CHECK_ARGS_MAX) {
      warnedCheckArgs.add(key);
    }

    const requirement =
      expected === "number"
        ? " to be a finite number"
        : expected === "string"
          ? " to be a string"
          : "";
    console.warn(
      `Validation check "${type}" requires the "${argName}" argument${requirement}`,
    );
  }
}

/**
 * Run a single validation check
 */
export function runValidationCheck(
  check: ValidationCheck,
  ctx: ValidationContext,
): ValidationCheckResult {
  const { value, stateModel, customFunctions } = ctx;

  // Resolve args using resolvePropValue so nested $state refs (and any other
  // prop expressions) are handled consistently with the rest of the system.
  const resolvedArgs: Record<string, unknown> = {};
  if (check.args) {
    for (const [key, argValue] of Object.entries(check.args)) {
      resolvedArgs[key] = resolvePropValue(argValue, { stateModel });
    }
  }

  // Find the validation function
  const builtInFn = builtInValidationFunctions[check.type];
  const customFn = customFunctions?.[check.type];
  const validationFn = builtInFn ?? customFn;

  if (!validationFn) {
    console.warn(`Unknown validation function: ${check.type}`);
    return {
      type: check.type,
      valid: true, // Don't fail on unknown functions
      message: check.message,
    };
  }

  if (validationFn === builtInFn) {
    warnRequiredCheckArgs(check.type, check.args, resolvedArgs);
  }

  const valid = validationFn(value, resolvedArgs);

  return {
    type: check.type,
    valid,
    message: check.message,
  };
}

/**
 * Run all validation checks for a field
 */
export function runValidation(
  config: ValidationConfig,
  ctx: ValidationContext,
): ValidationResult {
  const checks: ValidationCheckResult[] = [];
  const errors: string[] = [];

  // Check if validation is enabled
  if (config.enabled) {
    const enabled = evaluateVisibility(config.enabled, {
      stateModel: ctx.stateModel,
    });
    if (!enabled) {
      return { valid: true, errors: [], checks: [] };
    }
  }

  // Run each check
  if (config.checks) {
    for (const check of config.checks) {
      const result = runValidationCheck(check, ctx);
      checks.push(result);
      if (!result.valid) {
        errors.push(result.message);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    checks,
  };
}

/**
 * Helper to create validation checks
 */
export const check = {
  required: (message = "This field is required"): ValidationCheck => ({
    type: "required",
    message,
  }),

  email: (message = "Invalid email address"): ValidationCheck => ({
    type: "email",
    message,
  }),

  minLength: (min: number, message?: string): ValidationCheck => ({
    type: "minLength",
    args: { min },
    message: message ?? `Must be at least ${min} characters`,
  }),

  maxLength: (max: number, message?: string): ValidationCheck => ({
    type: "maxLength",
    args: { max },
    message: message ?? `Must be at most ${max} characters`,
  }),

  pattern: (pattern: string, message = "Invalid format"): ValidationCheck => ({
    type: "pattern",
    args: { pattern },
    message,
  }),

  min: (min: number, message?: string): ValidationCheck => ({
    type: "min",
    args: { min },
    message: message ?? `Must be at least ${min}`,
  }),

  max: (max: number, message?: string): ValidationCheck => ({
    type: "max",
    args: { max },
    message: message ?? `Must be at most ${max}`,
  }),

  between: (min: number, max: number, message?: string): ValidationCheck => ({
    type: "between",
    args: { min, max },
    message: message ?? `Must be between ${min} and ${max}`,
  }),

  lengthBetween: (
    min: number,
    max: number,
    message?: string,
  ): ValidationCheck => ({
    type: "lengthBetween",
    args: { min, max },
    message: message ?? `Must be between ${min} and ${max} characters`,
  }),

  url: (message = "Invalid URL"): ValidationCheck => ({
    type: "url",
    message,
  }),

  numeric: (message = "Must be a number"): ValidationCheck => ({
    type: "numeric",
    message,
  }),

  matches: (
    otherPath: string,
    message = "Fields must match",
  ): ValidationCheck => ({
    type: "matches",
    args: { other: { $state: otherPath } },
    message,
  }),

  equalTo: (
    otherPath: string,
    message = "Fields must match",
  ): ValidationCheck => ({
    type: "equalTo",
    args: { other: { $state: otherPath } },
    message,
  }),

  lessThan: (otherPath: string, message?: string): ValidationCheck => ({
    type: "lessThan",
    args: { other: { $state: otherPath } },
    message: message ?? "Must be less than the compared field",
  }),

  greaterThan: (otherPath: string, message?: string): ValidationCheck => ({
    type: "greaterThan",
    args: { other: { $state: otherPath } },
    message: message ?? "Must be greater than the compared field",
  }),

  requiredIf: (
    fieldPath: string,
    message = "This field is required",
  ): ValidationCheck => ({
    type: "requiredIf",
    args: { field: { $state: fieldPath } },
    message,
  }),
};
