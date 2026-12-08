import {
  createDirectiveRegistry,
  type DirectiveDefinition,
  type DirectiveRegistry,
} from "./directives";
import {
  resolveElementProps,
  type ComputedFunction,
  type PropResolutionContext,
} from "./props";
import type {
  ComponentSchema,
  Spec,
  StateModel,
  UIElement,
  VisibilityCondition,
} from "./types";
import {
  getByPath,
  resolveRepeatItemStatePath,
  resolveRepeatStatePath,
} from "./types";
import { evaluateVisibility, splitRepeatVisibility } from "./visibility";

/** Error codes reported by the static evaluator. */
export type StaticEvalErrorCode =
  | "invalid_spec"
  | "missing_element"
  | "unknown_component"
  | "unsafe_prop_key"
  | "client_feature"
  | "resolution_failed"
  | "invalid_props"
  | "invalid_slot"
  | "repeat_outside_scope"
  | "invalid_repeat"
  | "cycle"
  | "max_depth"
  | "limit";

/** A problem found while evaluating a spec. */
export interface StaticEvalIssue {
  readonly code: StaticEvalErrorCode;
  readonly message: string;
  readonly elementKey?: string;
  readonly elementType?: string;
  readonly path?: string;
  readonly cause?: unknown;
}

/** Shared error class for static evaluation failures across renderers. */
export class StaticEvalError extends Error {
  readonly code: StaticEvalErrorCode;
  readonly elementKey?: string;
  readonly elementType?: string;
  readonly path?: string;
  readonly issue: StaticEvalIssue;

  constructor(issue: StaticEvalIssue) {
    super(
      issue.message,
      issue.cause === undefined ? undefined : { cause: issue.cause },
    );
    this.name = "StaticEvalError";
    this.issue = issue;
    this.code = issue.code;
    this.elementKey = issue.elementKey;
    this.elementType = issue.elementType;
    this.path = issue.path;
  }
}

/** Component metadata used to validate resolved props and slot names. */
export interface StaticEvalCatalog {
  readonly data: {
    readonly components?: Readonly<
      Record<string, { props?: ComponentSchema; slots?: readonly string[] }>
    >;
  };
}

/** Options that control static evaluation. */
export interface StaticEvalOptions {
  state?: StateModel;
  functions?: Record<string, ComputedFunction>;
  directives?: DirectiveDefinition[];
  catalog?: StaticEvalCatalog;
  hasComponent?: (type: string) => boolean;
  clientFeatures?: "error" | "strip";
  maxDepth?: number;
  maxNodes?: number;
  maxValues?: number;
}

/** A render node or an error node produced for one spec element. */
export type ResolvedNode =
  | {
      readonly status: "render";
      readonly key: string;
      readonly elementKey: string;
      readonly type: string;
      readonly props: Record<string, unknown>;
      readonly children?: ResolvedNode[];
      readonly slots?: Record<string, ResolvedNode[]>;
      readonly repeatIndex?: number;
    }
  | {
      readonly status: "error";
      readonly key: string;
      readonly issue: StaticEvalIssue;
    };

/** Result of evaluating a spec, either a rendered tree or a fatal issue. */
export type StaticEvalResult =
  | {
      readonly status: "ok";
      readonly root: ResolvedNode | null;
      readonly warnings: StaticEvalIssue[];
      readonly nodeCount: number;
    }
  | { readonly status: "fatal"; readonly issue: StaticEvalIssue };

class FatalLimitError extends Error {}

const MAX_EXPR_DEPTH = 64;
const MAX_EXPR_VISITS = 4096;
const MAX_SLOTS_PER_ELEMENT = 64;

type CatalogComponents = NonNullable<StaticEvalCatalog["data"]["components"]>;

interface EvalEnv {
  spec: Spec;
  options: StaticEvalOptions;
  components: CatalogComponents | undefined;
  functions: Record<string, ComputedFunction>;
  directives: DirectiveRegistry | undefined;
  maxDepth: number;
  maxNodes: number;
  maxValues: number;
  warnings: StaticEvalIssue[];
  visits: number;
  valueVisits: number;
  ancestors: Set<string>;
  trail: string[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((x) => typeof x === "string");
}

function clampLimit(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback;
}

function spend(env: EvalEnv): void {
  if (++env.visits > env.maxNodes) {
    throw new FatalLimitError(`Exceeded ${env.maxNodes} node visits`);
  }
}

function spendValues(env: EvalEnv, count = 1): void {
  env.valueVisits += count;
  if (env.valueVisits > env.maxValues) {
    throw new FatalLimitError(`Exceeded ${env.maxValues} evaluated values`);
  }
}

function createFunctions(
  functions: Record<string, ComputedFunction> | undefined,
): Record<string, ComputedFunction> {
  const target: Record<string, ComputedFunction> = Object.create(null);
  for (const [name, fn] of Object.entries(functions ?? {})) {
    if (typeof fn === "function") target[name] = fn;
  }
  return new Proxy(target, {
    get(current, prop) {
      if (typeof prop === "symbol") return undefined;
      if (Object.hasOwn(current, prop)) return current[prop];
      throw new Error(`Unknown computed function: ${prop}`);
    },
  });
}

function scanExpr(
  value: unknown,
  depth: number,
  found: { unsafe: boolean; client: boolean; visits: number },
  env: EvalEnv,
): boolean {
  spendValues(env);
  if (typeof value !== "object" || value === null) return true;
  if (depth > MAX_EXPR_DEPTH || ++found.visits > MAX_EXPR_VISITS) return false;
  if (Object.hasOwn(value, "__proto__")) found.unsafe = true;
  if (Object.hasOwn(value, "$bindState") || Object.hasOwn(value, "$bindItem")) {
    found.client = true;
  }
  const children = Object.values(value as Record<string, unknown>);
  spendValues(env, children.length);
  for (const child of children) {
    if (!scanExpr(child, depth + 1, found, env)) return false;
  }
  return true;
}

function normalizePlain(
  value: unknown,
  depth: number,
  visits: { n: number },
  env: EvalEnv,
): unknown {
  spendValues(env);
  if (typeof value !== "object" || value === null) return value;
  if (depth > MAX_EXPR_DEPTH || ++visits.n > MAX_EXPR_VISITS) {
    throw new FatalLimitError("Resolved value exceeds traversal limit");
  }
  if (Array.isArray(value)) {
    let changed = false;
    const mapped = value.map((item) => {
      spendValues(env);
      const next = normalizePlain(item, depth + 1, visits, env);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? mapped : value;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  let changed = proto === null;
  const entries = Object.entries(value as Record<string, unknown>).map(
    ([k, v]) => {
      spendValues(env);
      const next = normalizePlain(v, depth + 1, visits, env);
      if (next !== v) changed = true;
      return [k, next] as const;
    },
  );
  return changed ? Object.fromEntries(entries) : value;
}

function evalChildList(
  env: EvalEnv,
  ctx: PropResolutionContext,
  keys: readonly string[],
  depth: number,
  keyFor: (index: number, key: string) => string,
  repeatIndex?: number,
): ResolvedNode[] {
  const out: ResolvedNode[] = [];
  for (let i = 0; i < keys.length; i += 1) {
    const node = evaluateNode(
      env,
      keys[i]!,
      ctx,
      depth + 1,
      keyFor(i, keys[i]!),
      repeatIndex,
    );
    if (node) out.push(node);
  }
  return out;
}

function evaluateNode(
  env: EvalEnv,
  elementKey: string,
  ctx: PropResolutionContext,
  depth: number,
  nodeKey: string,
  repeatIndex?: number,
): ResolvedNode | null {
  let element!: UIElement;
  let props: Record<string, unknown> = {};
  let slots: Record<string, string[]> | undefined;
  let catalogDef: CatalogComponents[string] | undefined;
  let itemFilter: VisibilityCondition | undefined;

  const fail = (
    code: StaticEvalErrorCode,
    message: string,
    cause?: unknown,
  ): ResolvedNode => ({
    status: "error",
    key: nodeKey,
    issue: {
      code,
      message,
      elementKey,
      elementType: element?.type,
      path: env.trail.join("/"),
      ...(cause === undefined ? {} : { cause }),
    },
  });

  const cyclic = env.ancestors.has(elementKey);
  if (!cyclic) env.ancestors.add(elementKey);
  env.trail.push(elementKey);
  try {
    let phase: "load" | "visibility" | "props" | "edges" = "load";
    while (true) {
      switch (phase) {
        case "load": {
          spend(env);
          if (depth > env.maxDepth)
            return fail("max_depth", "Depth limit exceeded");
          if (cyclic) return fail("cycle", "Cyclic element");
          if (!Object.hasOwn(env.spec.elements, elementKey)) {
            return fail("missing_element", "Missing element");
          }
          const raw = env.spec.elements[elementKey] as unknown;
          if (!isPlainRecord(raw) || typeof raw.type !== "string") {
            return fail("invalid_spec", "Invalid element");
          }
          element = raw as unknown as UIElement;
          if (element.props !== undefined && !isPlainRecord(element.props)) {
            return fail("invalid_props", "Invalid props");
          }
          props = element.props ?? {};
          if (
            element.children !== undefined &&
            !isStringArray(element.children)
          ) {
            return fail("invalid_spec", "Invalid children");
          }
          if (element.slots !== undefined) {
            if (!isPlainRecord(element.slots)) {
              return fail("invalid_slot", "Invalid slots");
            }
            const slotKeys = Object.keys(element.slots);
            if (slotKeys.length > MAX_SLOTS_PER_ELEMENT) {
              return fail(
                "invalid_slot",
                `Too many slots (max ${MAX_SLOTS_PER_ELEMENT})`,
              );
            }
            for (const slotKey of slotKeys) {
              spend(env);
              if (!isStringArray(element.slots[slotKey])) {
                return fail("invalid_slot", "Invalid slots");
              }
            }
            slots = element.slots;
          }
          const repeat = element.repeat;
          if (
            repeat !== undefined &&
            (!isPlainRecord(repeat) ||
              (typeof repeat.statePath !== "string" &&
                !(
                  isPlainRecord(repeat.statePath) &&
                  typeof repeat.statePath.$item === "string"
                )) ||
              (repeat.key !== undefined && typeof repeat.key !== "string"))
          ) {
            return fail("invalid_repeat", "Invalid repeat");
          }
          if (
            (env.options.hasComponent &&
              !env.options.hasComponent(element.type)) ||
            (env.components && !Object.hasOwn(env.components, element.type))
          ) {
            return fail("unknown_component", `Unknown "${element.type}"`);
          }
          catalogDef = env.components?.[element.type];
          const found = { unsafe: false, client: false, visits: 0 };
          if (
            !scanExpr(element.props, 0, found, env) ||
            !scanExpr(element.visible, 0, found, env)
          ) {
            return fail("resolution_failed", "Deep expressions");
          }
          if (found.unsafe)
            return fail("unsafe_prop_key", `Unsafe "__proto__" key`);
          const hasClient =
            found.client ||
            (isPlainRecord(element.on) && Object.keys(element.on).length > 0) ||
            (isPlainRecord(element.watch) &&
              Object.keys(element.watch).length > 0);
          if (hasClient) {
            if ((env.options.clientFeatures ?? "error") === "error") {
              return fail("client_feature", "Client-only features");
            }
            env.warnings.push({
              code: "client_feature",
              message: `Element "${elementKey}" uses client features`,
              elementKey,
              elementType: element.type,
              path: env.trail.join("/"),
            });
          }
          phase = "visibility";
          break;
        }
        case "visibility": {
          let gate = element.visible;
          try {
            if (element.repeat && ctx.repeatIndex === undefined) {
              const split = splitRepeatVisibility(
                element.visible,
                env.directives,
              );
              gate = split.container;
              itemFilter = split.itemFilter;
            }
            if (!evaluateVisibility(gate, ctx)) return null;
          } catch (cause) {
            return fail("resolution_failed", "Visibility failed", cause);
          }
          phase = "props";
          break;
        }
        case "props": {
          let resolved: Record<string, unknown>;
          try {
            resolved = resolveElementProps(props, ctx);
          } catch (cause) {
            return fail("resolution_failed", "Props failed", cause);
          }
          resolved = normalizePlain(resolved, 0, { n: 0 }, env) as Record<
            string,
            unknown
          >;
          if (catalogDef?.props) {
            try {
              const parsed = catalogDef.props.safeParse(resolved);
              if (!parsed.success || !isPlainRecord(parsed.data)) {
                return fail(
                  "invalid_props",
                  "Invalid props",
                  parsed.success ? undefined : parsed.error,
                );
              }
              resolved = normalizePlain(
                parsed.data,
                0,
                { n: 0 },
                env,
              ) as Record<string, unknown>;
            } catch (cause) {
              if (cause instanceof FatalLimitError) throw cause;
              return fail("invalid_props", "Invalid props", cause);
            }
          }
          for (const slotName of Object.keys(slots ?? {})) {
            if (slotName === "default" || slotName === "__proto__") {
              return fail("invalid_slot", `Reserved slot "${slotName}"`);
            }
            if (catalogDef?.slots && !catalogDef.slots.includes(slotName)) {
              return fail("invalid_slot", `Unknown slot "${slotName}"`);
            }
          }
          props = resolved;
          phase = "edges";
          break;
        }
        case "edges": {
          let resolvedSlots: Record<string, ResolvedNode[]> | undefined;
          if (slots) {
            const entries = Object.entries(slots).map(
              ([name, keys]) =>
                [
                  name,
                  evalChildList(env, ctx, keys, depth, (i, k) =>
                    JSON.stringify([name, i, k]),
                  ),
                ] as const,
            );
            if (entries.length > 0) resolvedSlots = Object.fromEntries(entries);
          }
          let kids: ResolvedNode[] | undefined;
          if (!element.repeat) {
            if (element.children !== undefined) {
              kids = evalChildList(env, ctx, element.children, depth, (i, k) =>
                JSON.stringify([i, k]),
              );
            }
          } else {
            const path = resolveRepeatStatePath(
              element.repeat.statePath,
              ctx.repeatBasePath,
            );
            if (!path) return fail("repeat_outside_scope", "No repeat scope");
            const rawItems = getByPath(ctx.stateModel, path);
            if (
              rawItems !== undefined &&
              rawItems !== null &&
              !Array.isArray(rawItems)
            ) {
              return fail("invalid_repeat", "Repeat path is not an array");
            }
            const items = rawItems ?? [];
            const keys = element.children ?? [];
            const seen = new Set<string>();
            kids = [];
            for (let i = 0; i < items.length; i += 1) {
              spend(env);
              const item = items[i];
              const itemCtx: PropResolutionContext = {
                ...ctx,
                repeatItem: item,
                repeatIndex: i,
                repeatBasePath: resolveRepeatItemStatePath(path, i),
              };
              if (itemFilter) {
                if (
                  !scanExpr(
                    itemFilter,
                    0,
                    { unsafe: false, client: false, visits: 0 },
                    env,
                  )
                ) {
                  return fail("resolution_failed", "Deep expressions");
                }
                try {
                  if (!evaluateVisibility(itemFilter, itemCtx)) continue;
                } catch (cause) {
                  if (cause instanceof FatalLimitError) throw cause;
                  return fail(
                    "resolution_failed",
                    "Repeat filter failed",
                    cause,
                  );
                }
              }
              const rk = element.repeat.key;
              const rawKey =
                rk && isPlainRecord(item) && Object.hasOwn(item, rk)
                  ? item[rk]
                  : undefined;
              const itemKey =
                typeof rawKey === "string" || typeof rawKey === "number"
                  ? String(rawKey)
                  : String(i);
              const dup = seen.has(itemKey);
              seen.add(itemKey);
              kids.push(
                ...evalChildList(
                  env,
                  itemCtx,
                  keys,
                  depth,
                  (ci, k) =>
                    JSON.stringify(
                      dup ? [itemKey, i, ci, k] : [itemKey, ci, k],
                    ),
                  i,
                ),
              );
            }
          }
          return {
            status: "render",
            key: nodeKey,
            elementKey,
            type: element.type,
            props,
            ...(kids === undefined ? {} : { children: kids }),
            ...(resolvedSlots === undefined ? {} : { slots: resolvedSlots }),
            ...(repeatIndex === undefined ? {} : { repeatIndex }),
          };
        }
      }
    }
  } finally {
    env.trail.pop();
    if (!cyclic) env.ancestors.delete(elementKey);
  }
}

/** Evaluate a spec into a static render tree without any framework runtime. */
export function evaluateStaticSpec(
  input: Spec,
  options: StaticEvalOptions = {},
): StaticEvalResult {
  if (
    !isPlainRecord(input) ||
    !Object.hasOwn(input, "root") ||
    typeof input.root !== "string" ||
    input.root.length === 0 ||
    !isPlainRecord(input.elements) ||
    !Object.hasOwn(input.elements, input.root)
  ) {
    return {
      status: "fatal",
      issue: {
        code: "invalid_spec",
        message: "Spec must define a string root present in elements",
      },
    };
  }
  const env: EvalEnv = {
    spec: input,
    options,
    components: options.catalog?.data.components,
    functions: createFunctions(options.functions),
    directives: options.directives?.length
      ? createDirectiveRegistry(options.directives)
      : undefined,
    maxDepth: clampLimit(options.maxDepth, 128),
    maxNodes: clampLimit(options.maxNodes, 10_000),
    maxValues: clampLimit(options.maxValues, 100_000),
    warnings: [],
    visits: 0,
    valueVisits: 0,
    ancestors: new Set(),
    trail: [],
  };
  const ctx: PropResolutionContext = {
    stateModel: {
      ...(isPlainRecord(input.state) ? input.state : {}),
      ...(options.state ?? {}),
    },
    functions: env.functions,
    directives: env.directives,
  };
  try {
    return {
      status: "ok",
      root: evaluateNode(env, input.root, ctx, 1, input.root),
      warnings: env.warnings,
      nodeCount: env.visits,
    };
  } catch (cause) {
    if (cause instanceof FatalLimitError) {
      return {
        status: "fatal",
        issue: { code: "limit", message: cause.message },
      };
    }
    return {
      status: "fatal",
      issue: {
        code: "resolution_failed",
        message: cause instanceof Error ? cause.message : "Evaluation failed",
        cause,
      },
    };
  }
}
