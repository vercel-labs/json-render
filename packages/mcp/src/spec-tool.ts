import { formatSpecIssues, validateSpec, type Spec } from "@json-render/core";
import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { BuiltCatalogSpecSchema } from "./spec-schema.js";

/** Result of validating a tool spec against a catalog. */
export type SpecEvaluation =
  | { status: "valid"; spec: unknown }
  | { status: "invalid"; message: string };

type CoercedSpecArgs =
  | { status: "ready"; args: unknown }
  | { status: "invalid-json"; message: string };

function coerceSpecArgs(input: unknown): CoercedSpecArgs {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { status: "ready", args: input };
  }
  const record = input as Record<string, unknown>;
  if (typeof record.spec !== "string") {
    return { status: "ready", args: input };
  }
  try {
    return {
      status: "ready",
      args: { ...record, spec: JSON.parse(record.spec) },
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      status: "invalid-json",
      message: `Invalid JSON string: ${detail}`,
    };
  }
}

type FlatTreeSpecSchema = Extract<
  BuiltCatalogSpecSchema,
  { kind: "flat-tree" }
>;

interface UnwrappedIssue {
  path: PropertyKey[];
  code: string;
  expected?: string;
  message: string;
}

type ExpectedKind = "literal" | "object" | "null";

type BranchTier =
  | { tier: "deep-match"; depth: number }
  | { tier: "value-or-extra-key"; depth: number }
  | { tier: "wrong-object-shape"; depth: number }
  | { tier: "root-type-mismatch"; depth: number; expected: ExpectedKind };

function getValueAtPath(root: unknown, path: readonly PropertyKey[]): unknown {
  let current = root;
  for (const key of path) {
    if (typeof current !== "object" || current === null) return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, key)) return undefined;
    current = (current as Record<PropertyKey, unknown>)[key];
  }
  return current;
}

function isExpressionAttempt(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).some((key) => key.startsWith("$"))
  );
}

function formatValue(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function discriminatorMessage(
  discriminator: string | undefined,
  path: readonly PropertyKey[],
  actual: unknown,
  built: FlatTreeSpecSchema,
): string | undefined {
  if (
    discriminator === "type" &&
    path.length === 4 &&
    path[0] === "spec" &&
    path[1] === "elements" &&
    path[3] === "type"
  ) {
    return actual === undefined
      ? `Missing component type. Available components: ${built.componentNames.join(", ")}`
      : `Unknown component ${formatValue(actual)}. Available components: ${built.componentNames.join(", ")}`;
  }
  if (
    discriminator === "action" &&
    built.actionNames.length > 0 &&
    path[0] === "spec" &&
    path[1] === "elements" &&
    (path[3] === "on" || path[3] === "watch") &&
    path[path.length - 1] === "action"
  ) {
    return actual === undefined
      ? `Missing action name. Available actions: ${built.actionNames.join(", ")}`
      : `Unknown action ${formatValue(actual)}. Available actions: ${built.actionNames.join(", ")}`;
  }
  return undefined;
}

function expectedKind(
  branch: UnwrappedIssue[],
  baseDepth: number,
): ExpectedKind {
  const expected = branch
    .filter((issue) => issue.path.length === baseDepth)
    .map((issue) => issue.expected);
  if (
    expected.some(
      (value) => value !== undefined && value !== "object" && value !== "null",
    )
  ) {
    return "literal";
  }
  return expected.includes("object") ? "object" : "null";
}

function matchBranch(branch: UnwrappedIssue[], baseDepth: number): BranchTier {
  let depth = 0;
  for (const issue of branch) {
    const relative = issue.path.length - baseDepth;
    if (relative > depth) depth = relative;
  }
  const atRoot = (issue: UnwrappedIssue) => issue.path.length === baseDepth;
  const allRootInvalidType = branch.every(
    (issue) => atRoot(issue) && issue.code === "invalid_type",
  );
  const rootUnrecognized = branch.some(
    (issue) => atRoot(issue) && issue.code === "unrecognized_keys",
  );
  if (depth > 0 && !rootUnrecognized) return { tier: "deep-match", depth };
  if (!allRootInvalidType && !(rootUnrecognized && depth > 0)) {
    return { tier: "value-or-extra-key", depth };
  }
  if (rootUnrecognized && depth > 0) {
    return { tier: "wrong-object-shape", depth };
  }
  return {
    tier: "root-type-mismatch",
    depth,
    expected: expectedKind(branch, baseDepth),
  };
}

function branchRank(match: BranchTier, promoteWrongShape: boolean): number {
  switch (match.tier) {
    case "deep-match":
      return 40;
    case "value-or-extra-key":
      return 30;
    case "wrong-object-shape":
      return promoteWrongShape ? 20 : 0;
    case "root-type-mismatch":
      return (
        10 +
        (match.expected === "literal" ? 2 : match.expected === "object" ? 1 : 0)
      );
  }
}

function pickBranch(
  candidates: UnwrappedIssue[][],
  rootValue: unknown,
  basePath: PropertyKey[],
): UnwrappedIssue[] {
  const matches = candidates.map((issues) =>
    matchBranch(issues, basePath.length),
  );
  const promoteWrongShape =
    isExpressionAttempt(getValueAtPath(rootValue, basePath)) ||
    !matches.some(
      (match) =>
        match.tier === "root-type-mismatch" && match.expected === "literal",
    );
  const ranked = candidates.map((issues, index) => ({
    issues,
    rank: branchRank(matches[index]!, promoteWrongShape),
    depth: matches[index]!.depth,
  }));
  ranked.sort(
    (a, b) =>
      b.rank - a.rank || a.issues.length - b.issues.length || b.depth - a.depth,
  );
  return ranked[0]!.issues;
}

function unwrapIssue(
  issue: z.core.$ZodIssue,
  rootValue: unknown,
  built: FlatTreeSpecSchema,
  prefixPath: PropertyKey[],
): UnwrappedIssue[] {
  const path = [...prefixPath, ...issue.path];
  if (issue.code !== "invalid_union") {
    return [
      {
        path,
        code: issue.code,
        expected: "expected" in issue ? String(issue.expected) : undefined,
        message: issue.message,
      },
    ];
  }
  const branches =
    "errors" in issue && Array.isArray(issue.errors) ? issue.errors : [];
  if (branches.length === 0) {
    const message = discriminatorMessage(
      "discriminator" in issue ? issue.discriminator : undefined,
      path,
      getValueAtPath(rootValue, path),
      built,
    );
    return [{ path, code: issue.code, message: message ?? issue.message }];
  }
  const candidates = branches
    .map((branch) =>
      branch.flatMap((sub) => unwrapIssue(sub, rootValue, built, path)),
    )
    .filter((branch) => branch.length > 0);
  return candidates.length > 0
    ? pickBranch(candidates, rootValue, path)
    : [{ path, code: issue.code, message: issue.message }];
}

const MAX_FORMATTED_ISSUES = 25;

function formatZodIssues(
  issues: readonly z.core.$ZodIssue[],
  rootValue: unknown,
  built: FlatTreeSpecSchema,
): { path: PropertyKey[]; message: string }[] {
  const seen = new Set<string>();
  const formatted: { path: PropertyKey[]; message: string }[] = [];
  for (const issue of issues) {
    for (const unwrapped of unwrapIssue(issue, rootValue, built, [])) {
      const key = [...unwrapped.path.map(String), unwrapped.message].join(
        "\u0000",
      );
      if (seen.has(key)) continue;
      seen.add(key);
      formatted.push({ path: unwrapped.path, message: unwrapped.message });
      if (formatted.length >= MAX_FORMATTED_ISSUES) return formatted;
    }
  }
  return formatted;
}

const JSON_SCHEMA_TARGETS = {
  "draft-2020-12": "draft-2020-12",
  "draft-07": "draft-7",
  "openapi-3.0": "openapi-3.0",
} as const;

type ZodSchemaTarget =
  (typeof JSON_SCHEMA_TARGETS)[keyof typeof JSON_SCHEMA_TARGETS];

function resolveTarget(target: string): ZodSchemaTarget {
  const resolved =
    JSON_SCHEMA_TARGETS[target as keyof typeof JSON_SCHEMA_TARGETS];
  if (!resolved) throw new Error(`Unsupported JSON Schema target: ${target}`);
  return resolved;
}

function toStandardJsonSchema(
  schema: z.ZodType,
): StandardSchemaWithJSON["~standard"]["jsonSchema"] {
  const jsonSchema = schema["~standard"].jsonSchema;
  if (jsonSchema) return jsonSchema;
  return {
    input: ({ target }) =>
      z.toJSONSchema(schema, { target: resolveTarget(target), io: "input" }),
    output: ({ target }) =>
      z.toJSONSchema(schema, { target: resolveTarget(target), io: "output" }),
  };
}

/** Build the `{ spec }` tool input schema, accepting `spec` as an object or JSON string. */
export function createSpecInputSchema(
  built: BuiltCatalogSpecSchema,
): StandardSchemaWithJSON<{ spec: unknown }, { spec: unknown }> {
  const wrapper = z.object({ spec: built.schema });
  if (built.kind !== "flat-tree") {
    return wrapper as unknown as StandardSchemaWithJSON<
      { spec: unknown },
      { spec: unknown }
    >;
  }
  return {
    "~standard": {
      version: 1,
      vendor: "json-render",
      jsonSchema: toStandardJsonSchema(wrapper),
      validate: async (value) => {
        const coerced = coerceSpecArgs(value);
        switch (coerced.status) {
          case "invalid-json":
            return { issues: [{ path: ["spec"], message: coerced.message }] };
          case "ready": {
            const parsed = await wrapper.safeParseAsync(coerced.args);
            return parsed.success
              ? { value: parsed.data }
              : {
                  issues: formatZodIssues(
                    parsed.error.issues,
                    coerced.args,
                    built,
                  ),
                };
          }
        }
      },
    },
  };
}

/** Validate a parsed spec, skipping structural checks for custom schemas. */
export function evaluateSpec(
  built: BuiltCatalogSpecSchema,
  parsedSpec: unknown,
): SpecEvaluation {
  if (built.kind === "custom") {
    return { status: "valid", spec: parsedSpec };
  }
  const structural = validateSpec(parsedSpec as Spec);
  if (!structural.valid) {
    return { status: "invalid", message: formatSpecIssues(structural.issues) };
  }
  return { status: "valid", spec: parsedSpec };
}
