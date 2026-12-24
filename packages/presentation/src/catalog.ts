import { z } from "zod";

/**
 * Presentation component definitions for json-render catalogs. Pair them with `presentationComponents` from
 * `@json-render/presentation` in `defineRegistry`.
 */
export const presentationComponentDefinitions = {
  Presentation: {
    props: z.object({
      scene: z.string().max(200).nullable(),
      label: z.string().max(200).nullable(),
      height: z.number().min(200).max(4000).nullable(),
      controls: z.boolean().nullable(),
      transitionMs: z.number().int().min(0).max(2000).nullable(),
    }),
    slots: ["default", "stage"],
    events: ["change"],
    description:
      "Scene children shown one at a time in their order, with previous and next, a scene overview, full screen and keyboard navigation (arrows, Space, Page Up and Down, Home, End, O for the overview). scene is the element key of the current scene; bind it with $bindState to sync it with state or the URL. Put content that stays across scenes, such as a SpatialView, in the stage slot; scenes then show as captions over it. Emits change when the scene changes. height is in pixels; when null it fits the scenes, or is 560 with a stage.",
    example: {
      scene: null,
      label: "Project walkthrough",
      height: 560,
      controls: true,
    },
  },

  Scene: {
    props: z.object({
      title: z.string().max(200),
      summary: z.string().max(500).nullable(),
    }),
    slots: ["default"],
    events: ["enter"],
    description:
      "One scene of a Presentation. title names it in the overview and is announced when it opens. Emits enter when it becomes the current scene: bind on.enter to setState to drive other components, for example a SpatialView's focus.",
    example: { title: "The problem", summary: "Why this matters" },
  },
};

export type PresentationComponentDefinitions =
  typeof presentationComponentDefinitions;
export type PresentationProps<
  K extends keyof PresentationComponentDefinitions,
> = z.output<PresentationComponentDefinitions[K]["props"]>;
