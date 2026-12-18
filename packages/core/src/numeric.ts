const MAX_NUMERIC_STRING_LENGTH = 512;

/**
 * Coerce a value to a finite number, or return `undefined` when it is not one.
 * Accepts numbers and numeric strings so quoted counts such as `"10"` still
 * compare numerically; empty strings, booleans, and partially numeric strings
 * such as `"10px"` do not qualify.
 */
export function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "string") {
    if (value.length > MAX_NUMERIC_STRING_LENGTH) return undefined;
    const text = value.trim();
    if (text === "") return undefined;
    const number = Number(text);
    return Number.isFinite(number) ? number : undefined;
  }
  return undefined;
}

/**
 * Coerce a value to a decimal number, or return `NaN` when it is not one.
 * String input must be plain decimal notation, so the hex, binary, exponent,
 * and `Infinity` strings that `Number` would accept are rejected.
 */
export function toDecimalNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || value.length > MAX_NUMERIC_STRING_LENGTH) {
    return NaN;
  }
  const text = value.trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return NaN;
  const number = Number(text);
  return Number.isFinite(number) ? number : NaN;
}
