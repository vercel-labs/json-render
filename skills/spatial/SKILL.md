---
name: spatial
description: Spatial views for json-render. Use when working with @json-render/spatial, building pannable or zoomable maps, canvases, or overviews from JSON specs, placing components at world coordinates, or binding a focused region to state or the URL.
---

# @json-render/spatial

`SpatialView` is a pannable, zoomable viewport. `SpatialItem` places any catalog components at world coordinates inside it. `SpatialRegion` groups children, lays them out automatically and shows more detail as you zoom in.

## Entry Points

| Entry Point | Exports | Use For |
|-------------|---------|---------|
| `@json-render/spatial/catalog` | `spatialComponentDefinitions` | Catalog definitions (no React dependency) |
| `@json-render/spatial` | `SpatialView`, `SpatialItem`, `spatialComponents`, camera functions | Registry implementations |
| `@json-render/spatial/layout` | `gridLayout`, `rowLayout`, `columnLayout`, `radialLayout` | Layouts for other renderers |
| `@json-render/spatial/camera` | `fitRect`, `zoomAt`, `panBy`, `interpolateCamera`, `cameraTransform` | Camera math for other renderers |

## Installation

```bash
npm install @json-render/spatial @json-render/core @json-render/react zod
```

## Usage Pattern

```typescript
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { defineRegistry } from "@json-render/react";
import { spatialComponentDefinitions } from "@json-render/spatial/catalog";
import { spatialComponents } from "@json-render/spatial";

const catalog = defineCatalog(schema, {
  components: { ...spatialComponentDefinitions, Card: myCardDefinition },
  actions: {},
});
const { registry } = defineRegistry(catalog, {
  components: { ...spatialComponents, Card: MyCard },
});
```

## Spec Rules

- `SpatialView` children are `SpatialItem` or `SpatialRegion` elements with x, y, width and height. Put content (cards, text, charts) inside items.
- Use nested `SpatialRegion`s for an overview you zoom into: give the top region a size and a `layout` (`grid`, `row`, `column`, or `radial` with `shape: "circle"` children), and leave x, y, width and height null on its children. Each region shows its `title` and `summary` until it is `detailAt` pixels wide on screen, then its children.
- `placement` pins specific children of a region by element key; the rest keep their automatic cells.
- Item `x` and `y` are the top-left corner in world units; `width` and `height` are sizes in world units. Leave gaps between items so they don't overlap.
- `focus` is the element key of an item, or `null` for an overview. Bind it with `{ "$bindState": "/focus" }` when the app needs to read it or link to it.
- Numbers are bounded: coordinates from -100000 to 100000, sizes from 1 to 100000, `height` from 120 to 4000.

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
      "children": ["research-card"]
    },
    "build": {
      "type": "SpatialItem",
      "props": { "x": 400, "y": 0, "width": 320, "height": 200, "label": "Build" },
      "children": []
    }
  }
}
```

## Behavior

- Selecting an item or region focuses the view on it and emits `press`. Escape moves the focus to the parent region, then clears it.
- The camera animates between fits and skips the animation when the user prefers reduced motion.
- Render inside `JSONUIProvider` (or `StateProvider`) so a bound `focus` can be read and written.
