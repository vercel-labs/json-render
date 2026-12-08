# @json-render/presentation

Presentations for json-render. `Presentation` shows `Scene` children one at a time in their order, with previous and next, an overview of all scenes, full screen and keyboard navigation. Any catalog components can go in a scene.

## Installation

```console
$ npm install @json-render/presentation @json-render/core @json-render/react zod
```

## Usage

```typescript
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { defineRegistry } from "@json-render/react";
import { presentationComponentDefinitions } from "@json-render/presentation/catalog";
import { presentationComponents } from "@json-render/presentation";

const catalog = defineCatalog(schema, {
  components: { ...presentationComponentDefinitions },
  actions: {},
});
const { registry } = defineRegistry(catalog, {
  components: { ...presentationComponents },
});
```

Render the spec inside `JSONUIProvider` so `scene` can be bound to state.

## A tour over a persistent stage

Content in the `stage` slot stays on screen across scenes, and each scene shows as a caption over it. A scene emits `enter` when it becomes current, so an ordinary `setState` binding can move a `@json-render/spatial` view to the right place:

```json
{
  "root": "deck",
  "elements": {
    "deck": {
      "type": "Presentation",
      "props": { "scene": { "$bindState": "/scene" }, "label": "Walkthrough" },
      "slots": { "stage": ["map"] },
      "children": ["intro", "details"]
    },
    "map": {
      "type": "SpatialView",
      "props": { "focus": { "$bindState": "/focus" }, "controls": false },
      "children": []
    },
    "intro": {
      "type": "Scene",
      "props": { "title": "Overview", "summary": null },
      "on": { "enter": { "action": "setState", "params": { "statePath": "/focus", "value": null } } },
      "children": []
    },
    "details": {
      "type": "Scene",
      "props": { "title": "The details", "summary": null },
      "on": { "enter": { "action": "setState", "params": { "statePath": "/focus", "value": "details-region" } } },
      "children": []
    }
  }
}
```

Without a stage, each scene fills the presentation.

## Behavior

- `scene` is the element key of the current scene, and defaults to the first. Bind it with `$bindState` to keep it in the URL.
- Keyboard: Right arrow, Space and Page Down go forward; Left arrow and Page Up go back; Home and End jump to the ends; O opens the overview. Arrow keys inside an interactive child, such as a zoomable view, stay with that child, while Page Up and Page Down always move between scenes.
- Each scene change is announced to assistive technology ("Scene 2 of 5: The details"), and the overview marks the current scene.
- The fade between scenes lasts `transitionMs` (default 200, up to 2000) and is skipped when the user prefers reduced motion.

## Styling

Set `--jr-presentation-bg`, `--jr-presentation-caption-bg`, `--jr-presentation-accent` and `--jr-presentation-control-bg` on a parent element.
