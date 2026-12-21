import type { JsonPatch, Spec } from "@json-render/core";
import { act, render, renderHook } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useUIStream } from "./hooks";
import { patchPublishedSpec, publishSpec } from "./published-spec";
import { JSONUIProvider, Renderer, type ComponentRegistry } from "./renderer";

const KEYS = ["root", "a", "b", "c", "d"];
let renders = 0;
const registry: ComponentRegistry = {
  Box: ({ element, children, slots }) => {
    renders += 1;
    return (
      <div title={JSON.stringify(element.props)}>
        {children}
        <hr />
        {slots?.side}
      </div>
    );
  },
};

function page(spec: Spec) {
  return (
    <JSONUIProvider registry={registry}>
      <Renderer spec={spec} registry={registry} loading />
    </JSONUIProvider>
  );
}

function randomPatch(random: (limit: number) => number): JsonPatch {
  const key = KEYS[random(KEYS.length)]!;
  const later = [...KEYS.slice(KEYS.indexOf(key) + 1), "missing"];
  const child = later[random(later.length)]!;
  const from = later[random(later.length)]!;
  const children = random(2) ? [child] : [];
  const path = `/elements/${key}`;
  const patches: JsonPatch[] = [
    { op: "add", path, value: { type: "Box", props: {}, children } },
    { op: "add", path: `${path}/children/-`, value: child },
    { op: "remove", path: `${path}/children/0` },
    { op: "add", path: `${path}/slots`, value: { side: [child] } },
    { op: "replace", path: `${path}/props/style`, value: { gap: random(3) } },
    { op: "replace", path: `${path}/props/gap`.slice(1), value: random(3) },
    { op: "copy", from: `/elements/${from}/props`, path: `${path}/props` },
    { op: "move", from: `/elements/${from}/slots`, path: `${path}/slots` },
    { op: "remove", path: `/elements/${from}` },
  ];
  return patches[random(patches.length)]!;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("published specs", () => {
  it("keeps a copied element's props apart from later patches", async () => {
    const lines: JsonPatch[] = [
      {
        op: "add",
        path: "/elements/a",
        value: { type: "Box", props: { style: { gap: 1 } } },
      },
      { op: "copy", from: "/elements/a", path: "/elements/b" },
      { op: "replace", path: "/elements/a/props/style/gap", value: 2 },
    ];
    vi.stubGlobal("fetch", async () => {
      return new Response(lines.map((line) => JSON.stringify(line)).join("\n"));
    });
    const { result } = renderHook(() => useUIStream({ api: "/generate" }));
    await act(() => result.current.send("Build"));

    const elements = result.current.spec!.elements;
    expect(elements.a!.props).toEqual({ style: { gap: 2 } });
    expect(elements.b!.props).toEqual({ style: { gap: 1 } });
  });

  it("renders the same page as a full comparison after every patch", () => {
    for (let seed = 1; seed <= 25; seed++) {
      let state = seed;
      const random = (limit: number) => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return Math.floor((state / 2147483648) * limit);
      };
      const box = () => ({ type: "Box", props: {}, children: [] });
      let spec: Spec = { root: "root", elements: { root: box(), a: box() } };
      const published = render(page(publishSpec(spec)));
      const compared = render(page(structuredClone(spec)));
      for (let step = 0; step < 40; step++) {
        spec = { ...spec, elements: { ...spec.elements } };
        patchPublishedSpec(spec, randomPatch(random));
        renders = 0;
        published.rerender(page(publishSpec(spec)));
        const publishedRenders = renders;
        compared.rerender(page(structuredClone(spec)));
        expect(published.container.innerHTML).toBe(
          compared.container.innerHTML,
        );
        expect(publishedRenders).toBe(renders - publishedRenders);
      }
      published.unmount();
      compared.unmount();
    }
  });

  it("still notices an app editing the spec it was given", () => {
    const spec = publishSpec({
      root: "root",
      elements: { root: { type: "Box", props: { gap: 1 } } },
    });
    const view = render(page(spec));
    spec.elements.root!.props.gap = 2;
    view.rerender(page(spec));
    expect(view.container.innerHTML).toContain("gap&quot;:2");
  });
});
