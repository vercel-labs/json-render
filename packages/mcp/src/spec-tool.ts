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

type JsonObject = Record<string, unknown>;

const ANNOTATION_KEYS = new Set([
  "enum",
  "const",
  "required",
  "default",
  "examples",
  "description",
  "title",
  "$comment",
  "$schema",
  "$id",
  "id",
]);

const SCHEMA_MAP_KEYS = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas",
]);

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function encodePointer(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

function decodePointerSegment(segment: string): string {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    decoded = segment;
  }
  return decoded.replace(/~1/g, "/").replace(/~0/g, "~");
}

function resolvePointer(root: JsonObject, pointer: string): unknown {
  if (pointer === "#") return root;
  if (!pointer.startsWith("#/")) return undefined;
  let current: unknown = root;
  for (const segment of pointer.slice(2).split("/")) {
    const key = decodePointerSegment(segment);
    if (Array.isArray(current)) {
      const index = Number(key);
      current =
        Number.isInteger(index) && index >= 0 && index < current.length
          ? current[index]
          : undefined;
    } else if (
      isObject(current) &&
      Object.prototype.hasOwnProperty.call(current, key)
    ) {
      current = current[key];
    } else {
      return undefined;
    }
  }
  return current;
}

function normalizePointer(pointer: string): string {
  if (pointer === "#" || !pointer.startsWith("#/")) return pointer;
  return (
    "#/" +
    pointer
      .slice(2)
      .split("/")
      .map((segment) => encodePointer(decodePointerSegment(segment)))
      .join("/")
  );
}

function decodeRefDef(
  ref: string,
  defsKey: string | undefined,
): string | undefined {
  if (!defsKey) return undefined;
  const prefix = `#/${defsKey}/`;
  const normalized = normalizePointer(ref);
  if (!normalized.startsWith(prefix)) return undefined;
  const rest = normalized.slice(prefix.length);
  return rest.includes("/") ? undefined : decodePointerSegment(rest);
}

function pointerOverlaps(a: string, b: string): boolean {
  const na = normalizePointer(a);
  const nb = normalizePointer(b);
  return na === nb || na.startsWith(`${nb}/`) || nb.startsWith(`${na}/`);
}

function fieldDescription(node: unknown): string | undefined {
  if (!isObject(node)) return undefined;
  if (typeof node.description === "string" && node.description.length > 0) {
    return node.description;
  }
  const union = Array.isArray(node.anyOf)
    ? node.anyOf
    : Array.isArray(node.oneOf)
      ? node.oneOf
      : undefined;
  if (!union) return undefined;
  for (const branch of union) {
    if (isObject(branch) && !("$ref" in branch)) {
      const nested = fieldDescription(branch);
      if (nested) return nested;
    }
  }
  return undefined;
}

function formatParamType(
  node: unknown,
  root: JsonObject,
  defsKey: string | undefined,
  built: FlatTreeSpecSchema,
  depth: number,
  seenRefs: ReadonlySet<string>,
): string | undefined {
  if (!isObject(node)) return "any";
  const types = Array.isArray(node.type)
    ? node.type.filter((value): value is string => typeof value === "string")
    : typeof node.type === "string"
      ? [node.type]
      : [];
  const nullable = node.nullable === true || types.includes("null");
  const nonNullTypes = types.filter((value) => value !== "null");
  const withNull = (formatted: string): string =>
    nullable && !formatted.split(" | ").includes("null")
      ? `${formatted} | null`
      : formatted;

  if (typeof node.$ref === "string") {
    const defName = decodeRefDef(node.$ref, defsKey);
    if (defName === built.defIds.expression) return undefined;
    if (defName === built.defIds.jsonValue) return "any";
    const normalized = normalizePointer(node.$ref);
    if (seenRefs.has(normalized) || depth > 4) return withNull("object");
    const target = resolvePointer(root, normalized);
    if (target === undefined) return "any";
    const nextSeen = new Set(seenRefs);
    nextSeen.add(normalized);
    const resolved = formatParamType(
      target,
      root,
      defsKey,
      built,
      depth + 1,
      nextSeen,
    );
    return resolved ? withNull(resolved) : undefined;
  }
  const union = Array.isArray(node.anyOf)
    ? node.anyOf
    : Array.isArray(node.oneOf)
      ? node.oneOf
      : undefined;
  if (union) {
    const parts: string[] = [];
    for (const branch of union) {
      const formatted = formatParamType(
        branch,
        root,
        defsKey,
        built,
        depth,
        seenRefs,
      );
      if (formatted && !parts.includes(formatted)) parts.push(formatted);
    }
    return parts.length > 0 ? withNull(parts.join(" | ")) : "any";
  }
  if (node.const !== undefined) return withNull(JSON.stringify(node.const));
  if (Array.isArray(node.enum)) {
    const formatted = node.enum
      .map((value) => JSON.stringify(value))
      .join(" | ");
    return withNull(formatted);
  }
  if (nonNullTypes.length > 1) return withNull(nonNullTypes.join(" | "));
  const primaryType = nonNullTypes[0];
  if (primaryType === "array") {
    if (depth > 4) return withNull("any[]");
    const tupleItems = Array.isArray(node.prefixItems)
      ? node.prefixItems
      : Array.isArray(node.items)
        ? node.items
        : undefined;
    if (tupleItems) {
      const parts = tupleItems.map(
        (entry) =>
          formatParamType(entry, root, defsKey, built, depth + 1, seenRefs) ??
          "any",
      );
      const restSchema = Array.isArray(node.prefixItems)
        ? node.items
        : node.additionalItems;
      if (isObject(restSchema)) {
        const restType =
          formatParamType(
            restSchema,
            root,
            defsKey,
            built,
            depth + 1,
            seenRefs,
          ) ?? "any";
        parts.push(
          `...${restType.includes(" | ") ? `(${restType})` : restType}[]`,
        );
      }
      return withNull(`[${parts.join(", ")}]`);
    }
    const item =
      formatParamType(node.items, root, defsKey, built, depth + 1, seenRefs) ??
      "any";
    const wrapped = item.includes(" | ") ? `(${item})[]` : `${item}[]`;
    return withNull(wrapped);
  }
  if (primaryType === "object") {
    if (depth > 4) return withNull("object");
    const hasProps = isObject(node.properties);
    const entries = hasProps
      ? Object.entries(node.properties as JsonObject)
      : [];
    const hasRecordValues = isObject(node.additionalProperties);
    const keyType = isObject(node.propertyNames)
      ? (formatParamType(
          node.propertyNames,
          root,
          defsKey,
          built,
          depth + 1,
          seenRefs,
        ) ?? "string")
      : "string";
    const valueType = hasRecordValues
      ? (formatParamType(
          node.additionalProperties,
          root,
          defsKey,
          built,
          depth + 1,
          seenRefs,
        ) ?? "any")
      : undefined;
    if (entries.length === 0) {
      if (valueType !== undefined) {
        return withNull(`Record<${keyType}, ${valueType}>`);
      }
      return withNull(hasProps ? "{}" : "object");
    }
    const required = new Set(Array.isArray(node.required) ? node.required : []);
    const fields = entries.map(([name, field]) => {
      const type =
        formatParamType(field, root, defsKey, built, depth + 1, seenRefs) ??
        "any";
      const desc = fieldDescription(field);
      return `${name}${required.has(name) ? "" : "?"}: ${type}${desc ? ` (${desc})` : ""}`;
    });
    if (valueType !== undefined) {
      fields.push(`[key: ${keyType}]: ${valueType}`);
    }
    return withNull(`{ ${fields.join(", ")} }`);
  }
  if (primaryType) return withNull(primaryType);
  return nullable ? "null" : "any";
}

function describeActions(
  rawBinding: unknown,
  rawSchema: JsonObject,
  defsKey: string | undefined,
  built: FlatTreeSpecSchema,
): string | undefined {
  if (!isObject(rawBinding)) return undefined;
  const variants = Array.isArray(rawBinding.oneOf)
    ? rawBinding.oneOf
    : [rawBinding];
  const lines: string[] = [];
  for (const variant of variants) {
    if (!isObject(variant) || !isObject(variant.properties)) continue;
    const actionProp = variant.properties.action;
    if (!isObject(actionProp)) continue;
    const name =
      typeof actionProp.const === "string"
        ? actionProp.const
        : Array.isArray(actionProp.enum) &&
            actionProp.enum.length === 1 &&
            typeof actionProp.enum[0] === "string"
          ? actionProp.enum[0]
          : undefined;
    if (!name) continue;
    const paramsSchema = variant.properties.params;
    const paramsRequired =
      Array.isArray(variant.required) && variant.required.includes("params");
    const params =
      paramsSchema === undefined
        ? ""
        : `params${paramsRequired ? "" : "?"}: ${
            formatParamType(
              paramsSchema,
              rawSchema,
              defsKey,
              built,
              0,
              new Set(),
            ) ?? "any"
          }`;
    const desc =
      typeof variant.description === "string" && variant.description.length > 0
        ? `: ${variant.description}`
        : "";
    lines.push(`- ${name}(${params})${desc}`);
  }
  return lines.length > 0 ? `Actions:\n${lines.join("\n")}` : undefined;
}

function compactDefs(
  defs: JsonObject,
  built: FlatTreeSpecSchema,
  target: string,
): JsonObject {
  const compacted: JsonObject = { ...defs };
  delete compacted[built.defIds.jsonValue];
  if (compacted[built.defIds.expression] !== undefined) {
    compacted[built.defIds.expression] = {
      type: "object",
      description: "Dynamic expression",
    };
  }
  if (compacted[built.defIds.visibility] !== undefined) {
    compacted[built.defIds.visibility] = {
      anyOf: [
        { type: "boolean" },
        { type: "object", description: "Visibility condition" },
        { type: "array", items: { type: "object" } },
      ],
    };
  }
  if (
    built.defIds.actionBinding &&
    compacted[built.defIds.actionBinding] !== undefined
  ) {
    compacted[built.defIds.actionBinding] = {
      type: "object",
      properties: {
        action: built.actionNames.length
          ? { type: "string", enum: built.actionNames }
          : { type: "string" },
        params: {},
        confirm: {},
        onSuccess: {},
        onError: {},
        preventDefault:
          target === "openapi-3.0"
            ? { type: "boolean", nullable: true }
            : { anyOf: [{ type: "boolean" }, { type: "null" }] },
      },
      required: ["action"],
      additionalProperties: false,
    };
  }
  return compacted;
}

function compactFlatTreeJsonSchema(
  schema: Record<string, unknown>,
  built: FlatTreeSpecSchema,
  target: string,
): Record<string, unknown> {
  const defsKey = isObject(schema.$defs)
    ? "$defs"
    : isObject(schema.definitions)
      ? "definitions"
      : undefined;
  const rawDefs = defsKey ? (schema[defsKey] as JsonObject) : undefined;
  const actionSummary =
    rawDefs && built.defIds.actionBinding
      ? describeActions(
          rawDefs[built.defIds.actionBinding],
          schema,
          defsKey,
          built,
        )
      : undefined;
  const defs = rawDefs ? compactDefs(rawDefs, built, target) : undefined;
  const source: JsonObject =
    defsKey && defs ? { ...schema, [defsKey]: defs } : schema;
  const brokenPointers = new Set<string>();
  const referencedDefs = new Set<string>();

  function collectInternalRefs(
    node: unknown,
    pointer: string,
    into: string[],
  ): void {
    if (Array.isArray(node)) {
      node.forEach((item, index) =>
        collectInternalRefs(item, `${pointer}/${index}`, into),
      );
      return;
    }
    if (!isObject(node)) return;
    if (
      typeof node.$ref === "string" &&
      !brokenPointers.has(normalizePointer(pointer))
    ) {
      if (node.$ref === "#" || node.$ref.startsWith("#/")) {
        into.push(normalizePointer(node.$ref));
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" || ANNOTATION_KEYS.has(key)) continue;
      if (SCHEMA_MAP_KEYS.has(key) && isObject(value)) {
        for (const [prop, child] of Object.entries(value)) {
          collectInternalRefs(
            child,
            `${pointer}/${key}/${encodePointer(prop)}`,
            into,
          );
        }
      } else {
        collectInternalRefs(value, `${pointer}/${encodePointer(key)}`, into);
      }
    }
  }

  function reachesPointer(startRef: string, originPointer: string): boolean {
    const queue = [normalizePointer(startRef)];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const ref = queue.pop()!;
      if (seen.has(ref)) continue;
      seen.add(ref);
      const targetNode = resolvePointer(source, ref);
      if (targetNode === undefined) continue;
      const refs: string[] = [];
      collectInternalRefs(targetNode, ref, refs);
      for (const next of refs) {
        if (next === "#" || pointerOverlaps(next, originPointer)) return true;
        if (!seen.has(next)) queue.push(next);
      }
    }
    return false;
  }

  function walkEntries(node: JsonObject, pointer: string): JsonObject {
    const result: JsonObject = {};
    for (const [key, value] of Object.entries(node)) {
      if (ANNOTATION_KEYS.has(key)) {
        result[key] = value;
      } else if (SCHEMA_MAP_KEYS.has(key) && isObject(value)) {
        const map: JsonObject = {};
        for (const [prop, child] of Object.entries(value)) {
          map[prop] = walkNode(
            child,
            `${pointer}/${key}/${encodePointer(prop)}`,
          );
        }
        result[key] = map;
      } else {
        result[key] = walkNode(value, `${pointer}/${encodePointer(key)}`);
      }
    }
    return result;
  }

  function walkNode(node: unknown, pointer: string): unknown {
    if (Array.isArray(node)) {
      return node.map((item, index) => walkNode(item, `${pointer}/${index}`));
    }
    if (!isObject(node)) return node;
    if (typeof node.$ref === "string") {
      const ref = node.$ref;
      const defName = decodeRefDef(ref, defsKey);
      const isCyclic =
        defName === built.defIds.jsonValue ||
        ref === "#" ||
        pointerOverlaps(ref, pointer) ||
        (ref.startsWith("#/") && reachesPointer(ref, pointer));
      const { $ref: _ref, ...rest } = node;
      const walkedRest =
        Object.keys(rest).length > 0 ? walkEntries(rest, pointer) : undefined;
      if (isCyclic) {
        brokenPointers.add(normalizePointer(pointer));
        return walkedRest ?? {};
      }
      if (defName !== undefined) referencedDefs.add(defName);
      return walkedRest ? { ...walkedRest, $ref: ref } : { $ref: ref };
    }
    return walkEntries(node, pointer);
  }

  const root = { ...schema };
  if (defsKey) delete root[defsKey];
  const output = walkNode(root, "#") as JsonObject;
  if (defsKey && defs) {
    const prunable = new Set(
      [
        built.defIds.actionConfirm,
        built.defIds.actionOnSuccess,
        built.defIds.actionOnError,
      ].filter((id): id is string => Boolean(id)),
    );
    const walkedDefs: JsonObject = {};
    for (const [name, value] of Object.entries(defs)) {
      if (prunable.has(name) && !referencedDefs.has(name)) continue;
      walkedDefs[name] = walkNode(value, `#/${defsKey}/${encodePointer(name)}`);
    }
    for (const id of prunable) {
      if (
        referencedDefs.has(id) &&
        !(id in walkedDefs) &&
        Object.prototype.hasOwnProperty.call(defs, id)
      ) {
        walkedDefs[id] = walkNode(
          defs[id],
          `#/${defsKey}/${encodePointer(id)}`,
        );
      }
    }
    output[defsKey] = walkedDefs;
  }
  if (
    actionSummary &&
    isObject(output.properties) &&
    isObject(output.properties.spec)
  ) {
    const existing = output.properties.spec.description;
    output.properties = {
      ...output.properties,
      spec: {
        ...output.properties.spec,
        description:
          typeof existing === "string" && existing.length > 0
            ? `${existing}\n\n${actionSummary}`
            : actionSummary,
      },
    };
  }
  return output;
}

function toStandardJsonSchema(
  schema: z.ZodType,
  built: FlatTreeSpecSchema,
): StandardSchemaWithJSON["~standard"]["jsonSchema"] {
  const jsonSchema = schema["~standard"].jsonSchema;
  const convert = (target: string, io: "input" | "output") =>
    compactFlatTreeJsonSchema(
      jsonSchema
        ? jsonSchema[io]({ target })
        : z.toJSONSchema(schema, { target: resolveTarget(target), io }),
      built,
      target,
    );
  return {
    input: ({ target }) => convert(target, "input"),
    output: ({ target }) => convert(target, "output"),
  };
}

function clonePlainValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clonePlainValue);
  if (value === null || typeof value !== "object") return value;
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (key === "__proto__") continue;
    copy[key] = clonePlainValue((value as Record<string, unknown>)[key]);
  }
  return copy;
}

function preserveRawElementProps(
  parsedSpec: unknown,
  rawSpec: unknown,
): unknown {
  if (!isObject(parsedSpec) || !isObject(rawSpec)) return parsedSpec;
  const parsedElements = parsedSpec.elements;
  const rawElements = rawSpec.elements;
  if (!isObject(parsedElements) || !isObject(rawElements)) return parsedSpec;
  const entries: [string, unknown][] = [];
  let changed = false;
  for (const [key, element] of Object.entries(parsedElements)) {
    const rawElement = Object.hasOwn(rawElements, key)
      ? rawElements[key]
      : undefined;
    if (
      !isObject(element) ||
      !isObject(rawElement) ||
      !Object.hasOwn(rawElement, "props")
    ) {
      entries.push([key, element]);
      continue;
    }
    entries.push([
      key,
      { ...element, props: clonePlainValue(rawElement.props) },
    ]);
    changed = true;
  }
  return changed
    ? { ...parsedSpec, elements: Object.fromEntries(entries) }
    : parsedSpec;
}

/** Build the `{ spec }` tool input schema, accepting `spec` as an object or JSON string. */
export function createSpecInputSchema(
  built: BuiltCatalogSpecSchema,
  options?: { preserveSpecProps?: boolean },
): StandardSchemaWithJSON<{ spec: unknown }, { spec: unknown }> {
  const wrapper = z.object({ spec: built.schema });
  const preserveSpecProps = options?.preserveSpecProps === true;
  if (built.kind !== "flat-tree") {
    if (!preserveSpecProps) {
      return wrapper as unknown as StandardSchemaWithJSON<
        { spec: unknown },
        { spec: unknown }
      >;
    }
    const standard = wrapper as unknown as StandardSchemaWithJSON<{
      spec: unknown;
    }>;
    return {
      "~standard": {
        version: 1,
        vendor: "json-render",
        jsonSchema: standard["~standard"].jsonSchema,
        validate: async (value) => {
          const parsed = await wrapper.safeParseAsync(value);
          if (!parsed.success) return { issues: parsed.error.issues };
          const rawSpec =
            isObject(value) && Object.hasOwn(value, "spec")
              ? value.spec
              : undefined;
          const spec = preserveRawElementProps(parsed.data.spec, rawSpec);
          return {
            value:
              spec === parsed.data.spec
                ? parsed.data
                : { ...parsed.data, spec },
          };
        },
      },
    };
  }
  return {
    "~standard": {
      version: 1,
      vendor: "json-render",
      jsonSchema: toStandardJsonSchema(wrapper, built),
      validate: async (value) => {
        const coerced = coerceSpecArgs(value);
        switch (coerced.status) {
          case "invalid-json":
            return { issues: [{ path: ["spec"], message: coerced.message }] };
          case "ready": {
            const parsed = await wrapper.safeParseAsync(coerced.args);
            if (!parsed.success) {
              return {
                issues: formatZodIssues(
                  parsed.error.issues,
                  coerced.args,
                  built,
                ),
              };
            }
            if (!preserveSpecProps) return { value: parsed.data };
            const rawSpec =
              isObject(coerced.args) && Object.hasOwn(coerced.args, "spec")
                ? coerced.args.spec
                : undefined;
            const spec = preserveRawElementProps(parsed.data.spec, rawSpec);
            return {
              value:
                spec === parsed.data.spec
                  ? parsed.data
                  : { ...parsed.data, spec },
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
