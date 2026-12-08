import { z } from "zod";

/** World coordinates and sizes are limited so a malformed spec can't request an unbounded layout. */
const coordinate = z.number().min(-100_000).max(100_000);
const extent = z.number().min(1).max(100_000);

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
      x: coordinate,
      y: coordinate,
      width: extent,
      height: extent,
      label: z.string().max(200).nullable(),
      appearance: z.enum(["outline", "none"]).nullable(),
    }),
    slots: ["default"],
    events: ["press"],
    description:
      "A region of a SpatialView at x, y (top-left) with a width and height in world units. Holds any components. Selecting it focuses the view on it and emits press. label names it for assistive technology.",
    example: {
      x: 0,
      y: 0,
      width: 320,
      height: 200,
      label: "Research",
      appearance: "outline",
    },
  },
};

export type SpatialComponentDefinitions = typeof spatialComponentDefinitions;

/** Props of a spatial component, as the renderer passes them. */
export type SpatialProps<K extends keyof SpatialComponentDefinitions> =
  z.output<SpatialComponentDefinitions[K]["props"]>;
