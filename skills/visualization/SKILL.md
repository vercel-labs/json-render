---
name: visualization
description: Graphs and timelines for json-render. Use when working with @json-render/visualization, drawing org charts, system architecture, relationship diagrams, roadmaps or timelines from JSON specs, or labelling relationships between components.
---

# @json-render/visualization

`Graph` connects `GraphNode` children with labelled edges. `Timeline` lays out `Milestone` children in order.

## Installation

```bash
npm install @json-render/visualization @json-render/core @json-render/react zod
```

## Entry Points

| Entry Point | Exports | Use For |
|-------------|---------|---------|
| `@json-render/visualization/catalog` | `visualizationComponentDefinitions` | Catalog definitions (no React dependency) |
| `@json-render/visualization` | `Graph`, `GraphNode`, `Timeline`, `Milestone`, `visualizationComponents` | Registry implementations |
| `@json-render/visualization/layout` | `layoutGraph`, `gridToBox`, `routeEdges` | Layout and routing for other renderers |

## Spec Rules

- `Graph` children are `GraphNode` elements. `edges` refer to them by element key: `{ "source": "a", "target": "b", "label": "uses", "line": "solid", "emphasis": "normal" }`.
- Give every edge a short `label` in words. Use one `line` and `emphasis` combination per kind of relationship, and list each in `legend`.
- `layout: "layered"` for flows and hierarchies; `layout: "grid"` with `col` and `row` on nodes when positions matter.
- `appearance: "dashed"` marks a node that is a person or group rather than a part of the system.
- `Timeline` children are `Milestone` elements with a `title`, an optional `label` (date or phase) and a `status`: `done`, `current` or `upcoming`.

```json
{
  "root": "phases",
  "elements": {
    "phases": { "type": "Timeline", "props": { "label": "Phases", "orientation": "horizontal" }, "children": ["p1", "p2"] },
    "p1": { "type": "Milestone", "props": { "title": "Discovery", "label": "1", "status": "current" }, "children": [] },
    "p2": { "type": "Milestone", "props": { "title": "Focus", "label": "2", "status": "upcoming" }, "children": [] }
  }
}
```
