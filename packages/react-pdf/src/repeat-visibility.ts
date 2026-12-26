import {
  evaluateVisibility,
  resolveRepeatItemStatePath,
  splitRepeatVisibility,
  type DirectiveRegistry,
  type UIElement,
  type VisibilityContext,
} from "@json-render/core";

/** Container gate and per-item filter derived from a repeat container's visible condition. */
export interface RepeatVisibility {
  container: UIElement["visible"];
  itemFilter: UIElement["visible"];
}

/** Split a repeat container's visible condition when the element is not already in a repeat scope. */
export function splitContainerRepeatVisibility(
  element: UIElement,
  inRepeatScope: boolean,
  directives: DirectiveRegistry | undefined,
): RepeatVisibility {
  return element.repeat !== undefined && !inRepeatScope
    ? splitRepeatVisibility(element.visible, directives)
    : { container: element.visible, itemFilter: undefined };
}

/** Keep each item's original index while dropping items that fail the repeat filter. */
export function filterRepeatEntries(
  items: readonly unknown[],
  statePath: string,
  itemFilter: UIElement["visible"],
  ctx: VisibilityContext,
): Array<{ item: unknown; index: number }> {
  return items
    .map((item, index) => ({ item, index }))
    .filter(
      ({ item, index }) =>
        itemFilter === undefined ||
        evaluateVisibility(itemFilter, {
          ...ctx,
          repeatItem: item,
          repeatIndex: index,
          repeatBasePath: resolveRepeatItemStatePath(statePath, index),
        }),
    );
}
