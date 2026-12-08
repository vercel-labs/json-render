import { z } from "zod";

const line = z.enum(["solid", "dashed", "dotted"]);
const emphasis = z.enum(["strong", "normal", "muted"]);
const key = z.string().max(200);

/**
 * Visualization component definitions for json-render catalogs. Pair them with `visualizationComponents` from
 * `@json-render/visualization` in `defineRegistry`.
 */
export const visualizationComponentDefinitions = {
  Graph: {
    props: z.object({
      layout: z.enum(["grid", "layered"]).nullable(),
      direction: z.enum(["down", "right"]).nullable(),
      columns: z.number().int().min(1).max(24).nullable(),
      nodeWidth: z.number().min(40).max(2000).nullable(),
      nodeHeight: z.number().min(24).max(2000).nullable(),
      gapX: z.number().min(0).max(2000).nullable(),
      gapY: z.number().min(0).max(2000).nullable(),
      edges: z
        .array(
          z.object({
            source: key,
            target: key,
            label: z.string().max(80).nullable(),
            line: line.nullable(),
            emphasis: emphasis.nullable(),
          }),
        )
        .max(500),
      legend: z
        .array(
          z.object({
            label: z.string().max(80),
            line: line.nullable(),
            emphasis: emphasis.nullable(),
          }),
        )
        .max(12)
        .nullable(),
      label: z.string().max(200).nullable(),
    }),
    slots: ["default"],
    description:
      "Nodes connected by labelled edges. Children are GraphNode elements; edges name them by element key (source to target, drawn with an arrow). layout grid places nodes in reading order (or at their col and row); layered ranks them along the edges, downward or to the right. Use line and emphasis to tell kinds of relationship apart, label every edge in words, and add a legend for the styles you use.",
    example: {
      layout: "layered",
      direction: "down",
      edges: [
        {
          source: "api",
          target: "db",
          label: "reads",
          line: "solid",
          emphasis: "normal",
        },
      ],
      label: "System architecture",
    },
  },

  GraphNode: {
    props: z.object({
      col: z.number().int().min(0).max(100).nullable(),
      row: z.number().int().min(0).max(100).nullable(),
      label: z.string().max(200).nullable(),
      appearance: z.enum(["outline", "dashed", "none"]).nullable(),
    }),
    slots: ["default"],
    events: ["press"],
    description:
      "A node in a Graph that holds any components. col and row pin it on the graph's grid; leave them null for automatic placement. label is the name used for the node in the accessible edge list. appearance dashed marks a node that is outside the system or not a component (a person, a group).",
    example: { col: null, row: null, label: "API", appearance: "outline" },
  },

  Timeline: {
    props: z.object({
      orientation: z.enum(["horizontal", "vertical"]).nullable(),
      label: z.string().max(200).nullable(),
    }),
    slots: ["default"],
    description:
      "An ordered sequence of Milestone children, horizontal (default) or vertical.",
    example: { orientation: "horizontal", label: "Roadmap" },
  },

  Milestone: {
    props: z.object({
      title: z.string().max(200),
      label: z.string().max(80).nullable(),
      status: z.enum(["done", "current", "upcoming"]).nullable(),
    }),
    slots: ["default"],
    description:
      "One step of a Timeline. label is a short date or phase number; status marks it done, current or upcoming (default). Children hold the detail.",
    example: { title: "Prototype", label: "Phase 3", status: "upcoming" },
  },
};

export type VisualizationComponentDefinitions =
  typeof visualizationComponentDefinitions;
export type VisualizationProps<
  K extends keyof VisualizationComponentDefinitions,
> = z.output<VisualizationComponentDefinitions[K]["props"]>;
