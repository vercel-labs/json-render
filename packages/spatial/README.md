# @json-render/spatial

Spatial views for json-render. `SpatialView` is a pannable, zoomable viewport, and `SpatialItem` places any catalog components at world coordinates inside it. The camera fits the focused item or every item, and animates between them.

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

## Behavior

- `focus` is the element key of the item to fit in view. `null` fits every item. Bind it with `$bindState` to sync it with state, for example to keep it in the URL.
- Selecting an item, by click, Enter or Space, focuses the view on it and emits `press`. Selecting the focused item again fits it again.
- Drag pans, the wheel or a pinch zooms around the pointer, and the keyboard pans with the arrow keys, zooms with `+` and `-`, fits with `0`, and clears the focus with Escape.
- Transitions last `transitionMs` (default 450) and are skipped when the user prefers reduced motion.
- Coordinates, sizes and zoom limits have upper bounds in the catalog, so a malformed spec fails validation instead of requesting an unbounded layout.

## Entry points

| Entry point | Exports |
| --- | --- |
| `@json-render/spatial` | `SpatialView`, `SpatialItem`, `spatialComponents`, camera functions |
| `@json-render/spatial/catalog` | `spatialComponentDefinitions` |
| `@json-render/spatial/camera` | Framework-free camera math: `fitRect`, `zoomAt`, `panBy`, `interpolateCamera`, `cameraTransform` |

## Styling

Items draw a 1px outline unless `appearance` is `"none"`. Set `--jr-spatial-accent`, `--jr-spatial-border` and `--jr-spatial-control-bg` on a parent element to change the focus outline, the item outline and the control background.
