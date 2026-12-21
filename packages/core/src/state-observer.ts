import type { DirectiveRegistry } from "./directives";
import { getByPath, parseJsonPointer } from "./pointer";
import type { StateModel, StateStore } from "./types";

const WHOLE_STATE: readonly string[] = [""];
const TEMPLATE_REFERENCE = /\$\{([^}]+)\}/g;

/**
 * List the state paths that props and conditions can read, or `[""]` when they
 * can read any of the state. `$computed` functions and custom directives run
 * app code, so they always count as reading all of it.
 */
export function collectStatePaths(
  value: unknown,
  options: { repeatBasePath?: string; directives?: DirectiveRegistry } = {},
): readonly string[] {
  const { repeatBasePath, directives } = options;
  const paths = new Set<string>();

  function visit(node: unknown): void {
    if (node === null || typeof node !== "object") return;
    for (const [key, child] of Object.entries(node)) {
      if (key === "$computed" || directives?.has(key)) {
        paths.add("");
      } else if (typeof child !== "string") {
        visit(child);
      } else if (key === "$state" || key === "$bindState") {
        paths.add(child);
      } else if (key === "$bindItem" && repeatBasePath !== undefined) {
        paths.add(child === "" ? repeatBasePath : `${repeatBasePath}/${child}`);
      } else if (key === "$template") {
        for (const [, name] of child.matchAll(TEMPLATE_REFERENCE)) {
          paths.add(name!.startsWith("/") ? name! : `/${name}`);
        }
      }
    }
  }

  visit(value);
  return paths.has("") || paths.has("/") ? WHOLE_STATE : [...paths];
}

/**
 * A view of the store for some paths. Its snapshots stay identical while the
 * values at those paths do.
 */
export type StateObservation = Required<
  Pick<StateStore, "subscribe" | "getSnapshot" | "getServerSnapshot">
>;

export type StateObserver = ReturnType<typeof createStateObserver>;

interface PathNode {
  listeners: Set<() => void>;
  children: Map<string, PathNode>;
}

function createPathNode(): PathNode {
  return { listeners: new Set(), children: new Map() };
}

function toSegments(path: string): string[] {
  return path === "" || path === "/" ? [] : parseJsonPointer(path);
}

function readMember(container: unknown, segment: string): unknown {
  return container !== null && typeof container === "object"
    ? (container as Record<string, unknown>)[segment]
    : undefined;
}

function addListener(
  root: PathNode,
  segments: string[],
  listener: () => void,
): void {
  let node = root;
  for (const segment of segments) {
    let child = node.children.get(segment);
    if (!child) node.children.set(segment, (child = createPathNode()));
    node = child;
  }
  node.listeners.add(listener);
}

function removeListener(
  node: PathNode,
  segments: string[],
  listener: () => void,
  depth = 0,
): void {
  if (depth === segments.length) node.listeners.delete(listener);
  const child = node.children.get(segments[depth]!);
  if (!child) return;
  removeListener(child, segments, listener, depth + 1);
  if (child.listeners.size === 0 && child.children.size === 0) {
    node.children.delete(segments[depth]!);
  }
}

function collectChanged(
  node: PathNode,
  previous: unknown,
  next: unknown,
  changed: Set<() => void>,
): void {
  if (Object.is(previous, next)) return;
  for (const listener of node.listeners) changed.add(listener);
  for (const [segment, child] of node.children) {
    collectChanged(
      child,
      readMember(previous, segment),
      readMember(next, segment),
      changed,
    );
  }
}

function createSelector(
  read: () => StateModel,
  paths: readonly string[],
): () => StateModel {
  let selected: StateModel | undefined;
  return () => {
    const state = read();
    const previous = selected;
    if (
      previous !== undefined &&
      paths.every((path) =>
        Object.is(getByPath(previous, path), getByPath(state, path)),
      )
    ) {
      return previous;
    }
    return (selected = state);
  };
}

/**
 * Share one store subscription between many readers and notify only those whose
 * paths changed. Unchanged branches must keep their reference, as
 * {@link StateStore} requires.
 */
export function createStateObserver(store: StateStore) {
  const root = createPathNode();
  let state = store.getSnapshot();
  let subscriptions = 0;
  let unsubscribe: (() => void) | undefined;

  function publish(): void {
    const previous = state;
    state = store.getSnapshot();
    const changed = new Set<() => void>();
    collectChanged(root, previous, state, changed);
    for (const listener of changed) listener();
  }

  return {
    observe(paths: readonly string[]): StateObservation {
      return {
        subscribe(onChange) {
          if (paths.length === 0) return () => {};
          const listener = () => onChange();
          const targets = paths.map(toSegments);
          for (const segments of targets) addListener(root, segments, listener);
          if (subscriptions++ === 0) {
            state = store.getSnapshot();
            unsubscribe = store.subscribe(publish);
          }
          return () => {
            for (const segments of targets) {
              removeListener(root, segments, listener);
            }
            if (--subscriptions === 0) unsubscribe?.();
          };
        },
        getSnapshot: createSelector(store.getSnapshot, paths),
        getServerSnapshot: createSelector(
          store.getServerSnapshot ?? store.getSnapshot,
          paths,
        ),
      };
    },
  };
}
