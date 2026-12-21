import type { JsonPatch } from "./types";
import { appendPointerSegment } from "./pointer";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value) && !(value instanceof Date);
}

/**
 * Structural equality for JSON values, so an unchanged list of objects is not
 * reported as a change. Lists that contain themselves are never equal.
 */
function jsonEqual(a: unknown, b: unknown, ancestors: unknown[] = []): boolean {
  if (a === b) return true;
  if (ancestors.includes(a)) return false;
  const within = [...ancestors, a];
  if (Array.isArray(a) && Array.isArray(b)) {
    return (
      a.length === b.length &&
      a.every((item, i) => jsonEqual(item, b[i], within))
    );
  }
  if (!isJsonObject(a) || !isJsonObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) => Object.hasOwn(b, key) && jsonEqual(a[key], b[key], within),
    )
  );
}

/**
 * Produce RFC 6902 JSON Patch operations that transform `oldObj` into `newObj`.
 *
 * - New keys → `add`
 * - Changed scalar/array values → `replace`
 * - Removed keys → `remove`
 * - Arrays are compared by value and replaced atomically (not element-diffed)
 * - Plain objects recurse
 */
export function diffToPatches(
  oldObj: Record<string, unknown>,
  newObj: Record<string, unknown>,
  basePath = "",
): JsonPatch[] {
  const patches: JsonPatch[] = [];

  // Keys present in newObj
  for (const key of Object.keys(newObj)) {
    const path = appendPointerSegment(basePath, key);
    const oldVal = oldObj[key];
    const newVal = newObj[key];

    if (!(key in oldObj)) {
      patches.push({ op: "add", path, value: newVal });
      continue;
    }

    // Both exist — compare
    if (isPlainObject(oldVal) && isPlainObject(newVal)) {
      patches.push(...diffToPatches(oldVal, newVal, path));
    } else if (Array.isArray(oldVal) && Array.isArray(newVal)) {
      if (!jsonEqual(oldVal, newVal)) {
        patches.push({ op: "replace", path, value: newVal });
      }
    } else if (oldVal !== newVal) {
      patches.push({ op: "replace", path, value: newVal });
    }
  }

  // Keys removed from oldObj
  for (const key of Object.keys(oldObj)) {
    if (!(key in newObj)) {
      patches.push({ op: "remove", path: appendPointerSegment(basePath, key) });
    }
  }

  return patches;
}
