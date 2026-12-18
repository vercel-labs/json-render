const UNSAFE_SOLID_HTML = /[<>&"'`]/;
const MAX_PROP_DEPTH = 64;
const PATH_KEYS = new Set(["$state", "$item", "$bindState", "$bindItem", "statePath"]);
const ITEM_PATH_KEYS = new Set(["$item", "$bindItem"]);

export const MAX_SSR_PATH_LEN = 4096;

export interface ServerValueBudget {
  values: number;
  chars: number;
}

/** Charges a JSON Pointer path's length and `/` segments to the SSR budget; returns false if oversized or exhausted. */
export function chargeServerPath(path: string, budget: ServerValueBudget, extraLen = 0, extraSegs = 0): boolean {
  const totalLen = path.length + extraLen;
  let segments = 1 + extraSegs;
  if (totalLen <= MAX_SSR_PATH_LEN) {
    for (let i = 0; i < path.length; i++) if (path.charCodeAt(i) === 47) segments++;
  }
  budget.chars -= totalLen;
  budget.values -= segments;
  return totalLen <= MAX_SSR_PATH_LEN && budget.chars > 0 && budget.values > 0;
}

function chargeTemplatePaths(template: string, budget: ServerValueBudget): boolean {
  if ((budget.chars -= template.length) < 0) return false;
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf("${", i);
    if (open === -1) return true;
    const close = template.indexOf("}", open + 2);
    if (close === -1) return true;
    const name = template.slice(open + 2, close);
    if (name.length > 0) {
      if (!chargeServerPath(name, budget)) return false;
      if (!name.startsWith("/") && !chargeServerPath(name, budget, 1, 1)) return false;
    }
    i = close + 1;
  }
  return true;
}

function walkServerProp(
  value: unknown,
  ancestors: Set<object>,
  depth: number,
  checkUnsafe: boolean,
  budget?: ServerValueBudget,
  baseLen = 0,
  baseSegs = 0,
  skipRootRaw = false,
): boolean {
  if (depth > MAX_PROP_DEPTH || (budget && --budget.values < 0)) return true;
  if (typeof value === "string") return Boolean(budget && (budget.chars -= value.length) < 0);
  if (typeof value === "function") return checkUnsafe;
  if (typeof value !== "object" || value === null) return false;
  if (ancestors.has(value)) return true;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.some((item) => walkServerProp(item, ancestors, depth + 1, checkUnsafe, budget, baseLen, baseSegs));
    }
    if (checkUnsafe && (!skipRootRaw || depth > 0) && "t" in value) {
      const raw = (value as { t: unknown }).t;
      if (typeof raw === "string" && budget && (budget.chars -= raw.length) < 0) return true;
      const safe = raw == null || typeof raw === "boolean" || typeof raw === "number" || (typeof raw === "string" && !UNSAFE_SOLID_HTML.test(raw));
      if (!safe) return true;
    }
    for (const key in value) {
      if (budget && (budget.chars -= key.length) < 0) return true;
      const child = (value as Record<string, unknown>)[key];
      if (!checkUnsafe && budget && typeof child === "string") {
        if (PATH_KEYS.has(key)) {
          const useBase = ITEM_PATH_KEYS.has(key) && baseLen > 0;
          if (!chargeServerPath(child, budget, useBase ? baseLen + 1 : 0, useBase ? baseSegs : 0)) return true;
        } else if (key === "$template" && !chargeTemplatePaths(child, budget)) {
          return true;
        }
      }
      if (walkServerProp(child, ancestors, depth + 1, checkUnsafe, budget, baseLen, baseSegs)) return true;
    }
    return false;
  } finally {
    ancestors.delete(value);
  }
}

/** True when a value contains functions, unsafe Solid SSR raw nodes, or exceeds depth/resource budgets. */
export const hasUnsafeSolidProp = (value: unknown, budget?: ServerValueBudget, skipRootRaw = false): boolean =>
  walkServerProp(value, new Set(), 0, true, budget, 0, 0, skipRootRaw);

/** True when a prop graph exceeds depth, pointer-path, or shared SSR resource budgets. */
export function exceedsServerPropBudget(value: unknown, budget: ServerValueBudget, basePath = ""): boolean {
  let baseSegs = 0;
  for (let i = 0; i < basePath.length; i++) if (basePath.charCodeAt(i) === 47) baseSegs++;
  return walkServerProp(value, new Set(), 0, false, budget, basePath.length, baseSegs);
}
