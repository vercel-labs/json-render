import { formatSpecIssues, validateSpec, type Spec } from "@json-render/core";
import type { BuiltCatalogSpecSchema } from "./spec-schema.js";

/** Result of validating a tool spec against a catalog. */
export type SpecEvaluation =
  | { status: "valid"; spec: unknown }
  | { status: "invalid"; message: string };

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
