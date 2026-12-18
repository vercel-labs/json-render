const UNSAFE_SOLID_HTML = /[<>&"'`]/;
const MAX_PROP_DEPTH = 64;

export interface ServerValueBudget {
  values: number;
  chars: number;
}

function isSafeSolidRawField(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "boolean" || typeof value === "number") return true;
  return typeof value === "string" && !UNSAFE_SOLID_HTML.test(value);
}

function walkServerProp(
  value: unknown,
  ancestors: Set<object>,
  depth: number,
  checkUnsafe: boolean,
  budget?: ServerValueBudget,
): boolean {
  if (depth > MAX_PROP_DEPTH) return true;
  if (budget && --budget.values < 0) return true;
  if (typeof value === "string") {
    if (budget && (budget.chars -= value.length) < 0) return true;
    return false;
  }
  if (typeof value === "function") return checkUnsafe;
  if (typeof value !== "object" || value === null) return false;
  if (ancestors.has(value)) return true;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.some((item) =>
        walkServerProp(item, ancestors, depth + 1, checkUnsafe, budget),
      );
    }
    if (checkUnsafe && "t" in value) {
      const raw = (value as { t: unknown }).t;
      if (typeof raw === "string" && budget && (budget.chars -= raw.length) < 0) {
        return true;
      }
      if (!isSafeSolidRawField(raw)) {
        return true;
      }
    }
    for (const key in value) {
      if (budget && (budget.chars -= key.length) < 0) return true;
      if (
        walkServerProp(
          (value as Record<string, unknown>)[key],
          ancestors,
          depth + 1,
          checkUnsafe,
          budget,
        )
      ) {
        return true;
      }
    }
    return false;
  } finally {
    ancestors.delete(value);
  }
}

/** True when a value contains functions, unsafe Solid SSR raw nodes, or exceeds depth/resource budgets. */
export function hasUnsafeSolidProp(
  value: unknown,
  budget?: ServerValueBudget,
): boolean {
  return walkServerProp(value, new Set(), 0, true, budget);
}

/** True when a prop graph exceeds depth or shared SSR resource budgets. */
export function exceedsServerPropBudget(
  value: unknown,
  budget: ServerValueBudget,
): boolean {
  return walkServerProp(value, new Set(), 0, false, budget);
}
