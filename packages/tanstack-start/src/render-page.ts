import type { ReactNode } from "react";
import type { ComponentSchema } from "@json-render/core";
import {
  renderSpec,
  type ServerRenderOptions,
} from "@json-render/react/server";
import type { PageData } from "./types";

const slotProps = {
  safeParse: (value: unknown) => ({ success: true as const, data: value }),
} as unknown as ComponentSchema;

/** Render a page and optional layout spec into a React server tree. */
export function renderPage(
  data: PageData,
  options: ServerRenderOptions,
): ReactNode {
  const state = { ...(data.initialState ?? {}), ...(options.state ?? {}) };
  const page = renderSpec(data.spec, { ...options, state });
  if (!data.layoutSpec) return page;
  const components = options.catalog?.data.components;
  const catalog =
    components && !Object.hasOwn(components, "Slot")
      ? {
          ...options.catalog,
          data: {
            ...options.catalog?.data,
            components: { ...components, Slot: { props: slotProps } },
          },
        }
      : options.catalog;
  return renderSpec(data.layoutSpec, {
    ...options,
    state,
    catalog,
    components: { ...options.components, Slot: () => page },
  });
}
