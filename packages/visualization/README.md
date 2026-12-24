# @json-render/visualization

Graphs and timelines for json-render. `Graph` connects `GraphNode` children with labelled edges, and `Timeline` lays out `Milestone` children in order. Nodes and milestones hold any catalog components, and both work inside `@json-render/spatial` views.

## Installation

```console
$ npm install @json-render/visualization @json-render/core @json-render/react zod
```

## Usage

```typescript
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { defineRegistry } from "@json-render/react";
import { visualizationComponentDefinitions } from "@json-render/visualization/catalog";
import { visualizationComponents } from "@json-render/visualization";

const catalog = defineCatalog(schema, {
  components: { ...visualizationComponentDefinitions },
  actions: {},
});
const { registry } = defineRegistry(catalog, {
  components: { ...visualizationComponents },
});
```

A graph names its nodes by element key in `edges`:

```json
{
  "root": "structure",
  "elements": {
    "structure": {
      "type": "Graph",
      "props": {
        "label": "Organization",
        "layout": "layered",
        "edges": [
          { "source": "foundation", "target": "coop", "label": "protects", "line": "dashed", "emphasis": "normal" },
          { "source": "members", "target": "coop", "label": "own", "line": "solid", "emphasis": "strong" }
        ],
        "legend": [
          { "label": "Ownership", "line": "solid", "emphasis": "strong" },
          { "label": "Governance", "line": "dashed", "emphasis": "normal" }
        ]
      },
      "children": ["foundation", "members", "coop"]
    },
    "foundation": { "type": "GraphNode", "props": { "label": "Foundation" }, "children": [] },
    "members": { "type": "GraphNode", "props": { "label": "Members", "appearance": "dashed" }, "children": [] },
    "coop": { "type": "GraphNode", "props": { "label": "Co-op" }, "children": [] }
  }
}
```

## Graph

- `layout: "grid"` (default) places nodes in reading order across `columns`; `"layered"` ranks them along the edges, `direction` `"down"` (default) or `"right"`. A node's `col` and `row` pin it on the grid, and automatic placement skips the cells pinned nodes take.
- Edges are routed around other nodes, and two edges between the same pair bow apart. `line` (`solid`, `dashed`, `dotted`) and `emphasis` (`strong`, `normal`, `muted`) tell kinds of relationship apart, and every edge carries its `label` in words, so color is never the only signal.
- The relationships are also listed as sentences ("Members own Co-op") for assistive technology.
- A `GraphNode` is a button only when its `press` event is bound.
- Limits: up to 500 nodes and 500 edges, positions up to 100, sizes and gaps up to 2000 pixels.

## Timeline

`Timeline` is an ordered list, `horizontal` (default) or `vertical`. Each `Milestone` has a `title`, an optional short `label` (a date or phase), and a `status`: `done`, `current` or `upcoming` (default). The current milestone is marked with `aria-current="step"`, and each status is also stated in words.

## Entry points

| Entry point | Exports |
| --- | --- |
| `@json-render/visualization` | `Graph`, `GraphNode`, `Timeline`, `Milestone`, `visualizationComponents`, layout functions |
| `@json-render/visualization/catalog` | `visualizationComponentDefinitions` |
| `@json-render/visualization/layout` | `layoutGraph`, `gridToBox`, `routeEdges` |

## Styling

Set `--jr-viz-accent`, `--jr-viz-edge`, `--jr-viz-done`, `--jr-viz-bg`, `--jr-viz-node-border` and `--jr-viz-node-bg` on a parent element. `--jr-viz-bg` is the halo behind edge labels and should match the background.
