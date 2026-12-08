import { z } from "zod";

/** World coordinates and sizes are limited so a malformed spec can't request an unbounded layout. */
const coordinate = z.number().min(-100_000).max(100_000);
const extent = z.number().min(1).max(100_000);
const rect = z.object({
  x: coordinate,
  y: coordinate,
  width: extent,
  height: extent,
});

/**
 * Spatial component definitions for json-render catalogs. Pair them with `spatialComponents` from
 * `@json-render/spatial` in `defineRegistry`.
 */
export const spatialComponentDefinitions = {
  SpatialView: {
    props: z.object({
      focus: z.string().max(200).nullable(),
      height: z.number().min(120).max(4000).nullable(),
      minZoom: z.number().min(0.01).max(1).nullable(),
      maxZoom: z.number().min(1).max(64).nullable(),
      padding: z.number().min(0).max(512).nullable(),
      transitionMs: z.number().int().min(0).max(5000).nullable(),
      controls: z.boolean().nullable(),
      label: z.string().max(200).nullable(),
    }),
    slots: ["default"],
    events: ["focus"],
    description:
      "Pannable, zoomable viewport over SpatialItem children placed in world coordinates. focus is the element key of the item to fit in view (null shows everything); bind it with $bindState to sync it with state or the URL. Emits focus when the user changes it. height is in pixels (default 480).",
    example: {
      focus: null,
      height: 480,
      label: "Project map",
    },
  },

  SpatialItem: {
    props: z.object({
      x: coordinate.nullable(),
      y: coordinate.nullable(),
      width: extent.nullable(),
      height: extent.nullable(),
      label: z.string().max(200).nullable(),
      appearance: z.enum(["outline", "none"]).nullable(),
    }),
    slots: ["default"],
    events: ["press"],
    description:
      "A box in a SpatialView or SpatialRegion holding any components. Inside a SpatialView, give x, y (top-left), width and height in world units; inside a SpatialRegion the region places it, so leave them null. Selecting it focuses the view on it and emits press. label names it for assistive technology.",
    example: {
      x: 0,
      y: 0,
      width: 320,
      height: 200,
      label: "Research",
      appearance: "outline",
    },
  },

  SpatialRegion: {
    props: z.object({
      title: z.string().max(200).nullable(),
      summary: z.string().max(500).nullable(),
      layout: z.enum(["grid", "row", "column", "radial"]).nullable(),
      shape: z.enum(["rect", "circle"]).nullable(),
      x: coordinate.nullable(),
      y: coordinate.nullable(),
      width: extent.nullable(),
      height: extent.nullable(),
      gap: z.number().min(0).max(10_000).nullable(),
      detailAt: z.number().min(0).max(4000).nullable(),
      placement: z
        .record(z.string().max(200), rect)
        .refine((p) => Object.keys(p).length <= 200, "at most 200 placements")
        .nullable(),
    }),
    slots: ["default"],
    events: ["press"],
    description:
      "A titled group that lays out its children automatically: grid (default), row, column, or radial (a ring around the title; use with shape circle and circular children). Children can be SpatialRegion, SpatialItem or any component. It shows only title and summary until it is detailAt pixels wide on screen (default 280), then shows its children, so nesting regions gives an overview you zoom into. placement overrides the cell of specific children by element key, in the region's local units. Inside a SpatialView give x, y, width and height; inside another region leave them null.",
    example: {
      title: "Roadmap",
      summary: "Three phases from research to launch",
      layout: "row",
      shape: "rect",
      x: 0,
      y: 0,
      width: 900,
      height: 400,
    },
  },
};

export type SpatialComponentDefinitions = typeof spatialComponentDefinitions;

/** Props of a spatial component, as the renderer passes them. */
export type SpatialProps<K extends keyof SpatialComponentDefinitions> =
  z.output<SpatialComponentDefinitions[K]["props"]>;
