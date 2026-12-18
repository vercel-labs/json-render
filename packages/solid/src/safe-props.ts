const UNSAFE_SOLID_HTML = /[<>&"'`]/;

function isSafeSolidRawField(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "boolean" || typeof value === "number") return true;
  return typeof value === "string" && !UNSAFE_SOLID_HTML.test(value);
}

/** True when a value is a function or contains Solid SSR raw nodes with unsafe markup. */
export function hasUnsafeSolidProp(
  value: unknown,
  seen: WeakSet<object>,
): boolean {
  if (typeof value === "function") return true;
  if (typeof value !== "object" || value === null) return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasUnsafeSolidProp(item, seen));
  }
  if ("t" in value && !isSafeSolidRawField((value as { t: unknown }).t)) {
    return true;
  }
  for (const key in value) {
    if (hasUnsafeSolidProp((value as Record<string, unknown>)[key], seen)) {
      return true;
    }
  }
  return false;
}
