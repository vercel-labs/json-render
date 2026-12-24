# @json-render/spatial

Spatial views for json-render. `SpatialView` is a pannable, zoomable viewport. `SpatialItem` places any catalog components at world coordinates inside it, and `SpatialRegion` groups children and lays them out automatically, showing more detail as you zoom in. The camera fits the focused element or everything, and animates between them.

## Installation

```console
$ npm install @json-render/spatial @json-render/core @json-render/react zod
```

## Usage

Add the definitions to your catalog and the implementations to your registry:

```typescript
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { spatialComponentDefinitions } from "@json-render/spatial/catalog";

export const catalog = defineCatalog(schema, {
  components: {
    ...spatialComponentDefinitions,
    // your other components
  },
  actions: {},
});
```

```tsx
import { defineRegistry } from "@json-render/react";
import { spatialComponents } from "@json-render/spatial";
import { catalog } from "./catalog";

export const { registry } = defineRegistry(catalog, {
  components: {
    ...spatialComponents,
    // your other components
  },
});
```

A spec places items in world units and binds the focus to state:

```json
{
  "root": "map",
  "elements": {
    "map": {
      "type": "SpatialView",
      "props": { "focus": { "$bindState": "/focus" }, "height": 480, "label": "Roadmap" },
      "children": ["research", "build"]
    },
    "research": {
      "type": "SpatialItem",
      "props": { "x": 0, "y": 0, "width": 320, "height": 200, "label": "Research" },
      "children": []
    },
    "build": {
      "type": "SpatialItem",
      "props": { "x": 400, "y": 0, "width": 320, "height": 200, "label": "Build" },
      "children": []
    }
  }
}
```

Render it inside `JSONUIProvider` (or `StateProvider`) so the bound focus can be read and written.

## Regions

`SpatialRegion` lays out its children in a `grid` (default), `row`, `column`, or `radial` ring around its title. Children of a region need no coordinates; the region gives each one a cell. `placement` overrides the cell of specific children by element key, in the region's own units, for hybrid layouts.

A region shows its title and summary until it is `detailAt` pixels wide on screen (default 280), then mounts its children. Nested regions therefore read as an overview you zoom into, and content that is too small to read is not rendered.

```json
{
  "type": "SpatialRegion",
  "props": { "title": "Plan", "summary": "Three phases", "layout": "row", "x": 0, "y": 0, "width": 1200, "height": 500 },
  "children": ["discover", "build", "launch"]
}
```

`radial` places children as circles on a ring, clockwise from the top. Use it with `shape: "circle"` regions as children. Nesting stops at 12 levels and a region lays out at most 200 children.

## Behavior

- `focus` is the element key of the item or region to fit in view. `null` fits everything. Bind it with `$bindState` to sync it with state, for example to keep it in the URL.
- Selecting an item, by click, Enter or Space, focuses the view on it and emits `press`. Selecting the focused item again fits it again.
- Drag pans, the wheel or a pinch zooms around the pointer, and the keyboard pans with the arrow keys, zooms with `+` and `-`, fits with `0`, and moves the focus up to the parent region with Escape.
- Transitions last `transitionMs` (default 450) and are skipped when the user prefers reduced motion.
- Coordinates, sizes and zoom limits have upper bounds in the catalog, so a malformed spec fails validation instead of requesting an unbounded layout.

## Entry points

| Entry point | Exports |
| --- | --- |
| `@json-render/spatial` | `SpatialView`, `SpatialItem`, `spatialComponents`, camera functions |
| `@json-render/spatial/catalog` | `spatialComponentDefinitions` |
| `@json-render/spatial/layout` | Deterministic layouts: `gridLayout`, `rowLayout`, `columnLayout`, `radialLayout` |
| `@json-render/spatial/camera` | Framework-free camera math: `fitRect`, `zoomAt`, `panBy`, `interpolateCamera`, `cameraTransform` |

## Styling

Items draw a 1px outline unless `appearance` is `"none"`. Set these custom properties on a parent element, or on
regions themselves:

| Property | Controls |
| --- | --- |
| `--jr-spatial-accent` | Outline of the focused element |
| `--jr-spatial-border` | Other outlines |
| `--jr-spatial-region-bg` | Region background |
| `--jr-spatial-title-font` | Region title font |
| `--jr-spatial-muted`, `--jr-spatial-muted-opacity` | Summary color and opacity |
| `--jr-spatial-shadow` | Extra shadow after the outline (outlines are drawn as an inset shadow so they stay 1px at every zoom) |
| `--jr-spatial-control-bg` | Zoom and fit buttons |

Regions carry `data-depth` (0 for a region placed directly in the view), `data-expanded` when their children are
shown, and `aria-current="true"` when focused, so a stylesheet can shade nesting levels and add hover states, for
example `[data-spatial-region][data-depth="1"] { --jr-spatial-region-bg: #f6f8f5; }`.

Region text is sized in screen pixels, so it stays readable at every zoom. A region much wider than the view (the
context around a focused child), or one whose middle is off screen, keeps its outline but hides its label.
