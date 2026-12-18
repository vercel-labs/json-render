import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, waitFor } from "@solidjs/testing-library";
import type { Spec } from "@json-render/core";
import {
  JSONUIProvider,
  Renderer,
  type ComponentRegistry,
  type ComponentRenderProps,
} from "@json-render/solid";
import { JsonRenderDevtools } from "./index";

const registry: ComponentRegistry = {
  Text: (props: ComponentRenderProps<{ text: string }>) => (
    <p>{props.element.props.text}</p>
  ),
};

const spec: Spec = {
  root: "text",
  elements: { text: { type: "Text", props: { text: "Visible" } } },
};

afterEach(() => {
  cleanup();
});

describe("JsonRenderDevtools mount", () => {
  it("keeps rendered content inside data-jr-key while mounted", async () => {
    const { container } = render(() => (
      <JSONUIProvider registry={registry}>
        <Renderer spec={spec} registry={registry} />
        <JsonRenderDevtools spec={spec} initialOpen />
      </JSONUIProvider>
    ));

    await waitFor(() => {
      expect(container.querySelector('[data-jr-key="text"]')).not.toBeNull();
    });
    const wrapper = container.querySelector('[data-jr-key="text"]');
    expect(wrapper?.textContent).toBe("Visible");
  });
});
