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
      validate(value) {
        const coerced = coerceSpecArgs(value);
        switch (coerced.status) {
          case "invalid-json":
            return { issues: [{ path: ["spec"], message: coerced.message }] };
          case "ready":
            return wrapper["~standard"].validate(coerced.args);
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
