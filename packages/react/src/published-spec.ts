import type { JsonPatch, Spec } from "@json-render/core";
import { applySpecPatch } from "@json-render/core";
import { renewContainers } from "@json-render/core/store-utils";

const publishedSpecs = new WeakSet<Spec>();

/**
 * Record that this spec came from a stream hook. Hooks replace an element when
 * it changes, so an element with the same reference has the same content.
 */
export function publishSpec(spec: Spec): Spec {
  publishedSpecs.add(spec);
  return spec;
}

/** Whether {@link publishSpec} recorded this spec. */
export function isPublishedSpec(spec: Spec): boolean {
  return publishedSpecs.has(spec);
}

/**
 * Prepare for an in-place patch by replacing the elements it touches, so
 * earlier specs and copied elements keep their content.
 */
export function renewPatchedElements(spec: Spec, patch: JsonPatch): void {
  for (const path of [patch.path, patch.from]) {
    if (path && /^\/?elements\//.test(path)) {
      renewContainers(spec.elements, path.replace(/^\/?elements/, ""));
    }
  }
}

/**
 * Apply a patch with `applySpecPatch`, replacing the element it changes
 * instead of editing it. `spec.elements` must not be shared.
 */
export function patchPublishedSpec(spec: Spec, patch: JsonPatch): void {
  renewPatchedElements(spec, patch);
  applySpecPatch(spec, patch);
}
