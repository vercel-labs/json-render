---
name: presentation
description: Presentations for json-render. Use when working with @json-render/presentation, building slide decks, guided walkthroughs or tours from JSON specs, or stepping a zoomable view through scenes.
---

# @json-render/presentation

`Presentation` shows `Scene` children one at a time, with keyboard navigation, an overview and full screen.

## Installation

```bash
npm install @json-render/presentation @json-render/core @json-render/react zod
```

## Entry Points

| Entry Point | Exports | Use For |
|-------------|---------|---------|
| `@json-render/presentation/catalog` | `presentationComponentDefinitions` | Catalog definitions (no React dependency) |
| `@json-render/presentation` | `Presentation`, `Scene`, `presentationComponents` | Registry implementations |

## Spec Rules

- `Presentation` children are `Scene` elements, in the order they should be presented. Give each scene a short `title`.
- Bind `scene` with `{ "$bindState": "/scene" }` when the app needs to read it or link to a scene.
- For a guided tour of a map, put a `SpatialView` in the presentation's `stage` slot (`"slots": { "stage": ["map"] }`) with `focus` bound to state, and give each scene `"on": { "enter": { "action": "setState", "params": { "statePath": "/focus", "value": "<region key>" } } }`. Scenes then show as captions over the map.
- Without a stage, put the scene's content (text, cards, graphs) inside the scene.
