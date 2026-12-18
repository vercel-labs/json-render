import { describe, expect, it } from "vitest";
import React from "react";
import { Document, Page, Text as PdfText, View, renderToBuffer as pdfRenderToBuffer } from "@react-pdf/renderer";
import { z } from "zod";
import {
  defineDirective, resolvePropValue,
  type ComputedFunction, type DirectiveDefinition, type Spec,
} from "@json-render/core";
import { renderToBuffer } from "./render";
import { JSONUIProvider, Renderer, type ComponentRenderProps } from "./renderer";
import { useIsVisible } from "./contexts/visibility";

let drawn: string[] = [];
const Doc = ({ children }: ComponentRenderProps) => <Document><Page>{children}</Page></Document>;
const Box = ({ children }: ComponentRenderProps) => <View>{children}</View>;
function Text({ element }: ComponentRenderProps<{ text: unknown }>) {
  const text = String(element.props.text);
  drawn.push(text);
  return <PdfText>{text}</PdfText>;
}
const registry = { Doc, Box, Text };
const upper = defineDirective({
  name: "$upper",
  schema: z.object({ $upper: z.unknown() }),
  resolve: (value, ctx) => String(resolvePropValue(value.$upper, ctx)).toUpperCase(),
});

function textSpec(props: Record<string, unknown>, state?: Record<string, unknown>): Spec {
  return {
    root: "doc", state,
    elements: {
      doc: { type: "Doc", props: {}, children: ["body"] },
      body: { type: "Text", props, children: [] },
    },
  };
}

const tasks = [{ id: "1", title: "Auth flow", status: "todo" }, { id: "2", title: "Push notifications", status: "in-progress" }, { id: "3", title: "Dark mode", status: "todo" }];
function listSpec(visible: Spec["elements"][string]["visible"]): Spec {
  return {
    root: "doc", state: { tasks },
    elements: {
      doc: { type: "Doc", props: {}, children: ["list"] },
      list: { type: "Box", props: {}, repeat: { statePath: "/tasks", key: "id" }, visible, children: ["card"] },
      card: { type: "Text", props: { text: { $item: "title" } }, children: [] },
    },
  };
}

type DrawOptions = { functions?: Record<string, ComputedFunction>; directives?: DirectiveDefinition[] };
async function drawServer(spec: Spec, options: DrawOptions = {}): Promise<string[]> {
  drawn = [];
  await renderToBuffer(spec, { registry, includeStandard: false, ...options });
  return drawn;
}
async function drawRenderer(spec: Spec, options: DrawOptions = {}): Promise<string[]> {
  drawn = [];
  await pdfRenderToBuffer(
    <JSONUIProvider initialState={spec.state ?? {}} functions={options.functions} directives={options.directives}>
      <Renderer spec={spec} registry={registry} includeStandard={false} />
    </JSONUIProvider>,
  );
  return drawn;
}

const walkers: [string, (spec: Spec, options?: DrawOptions) => Promise<string[]>][] = [
  ["renderToBuffer", drawServer],
  ["Renderer", drawRenderer],
];
describe.each(walkers)("%s: functions and directives", (_name, draw) => {
  it("resolves $computed functions in props", async () => {
    const spec = textSpec({ text: { $computed: "fullName", args: { first: { $state: "/first" } } } }, { first: "Ada" });
    const functions = { fullName: (a: Record<string, unknown>) => `${String(a.first)} Lovelace` };
    expect(await draw(spec, { functions })).toEqual(["Ada Lovelace"]);
  });
  it("resolves custom directives in props and visibility", async () => {
    const spec: Spec = {
      root: "doc", state: { word: "hello" },
      elements: {
        doc: { type: "Doc", props: {}, children: ["shown", "gated", "blocked"] },
        shown: { type: "Text", props: { text: { $upper: { $state: "/word" } } }, children: [] },
        gated: { type: "Text", props: { text: "visible" }, visible: { $value: { $upper: { $state: "/word" } }, eq: "HELLO" }, children: [] },
        blocked: { type: "Text", props: { text: "blocked" }, visible: { $value: { $upper: { $state: "/word" } }, eq: "NOPE" }, children: [] },
      },
    };
    expect(await draw(spec, { directives: [upper] })).toEqual(["HELLO", "visible"]);
  });
  it("composes $computed with a custom directive", async () => {
    const spec = textSpec({ text: { $upper: { $computed: "greet", args: { name: { $state: "/name" } } } } }, { name: "Ada" });
    const functions = { greet: (a: Record<string, unknown>) => `hi ${String(a.name)}` };
    expect(await draw(spec, { functions, directives: [upper] })).toEqual(["HI ADA"]);
  });
  it("applies a directive inside a repeat $item visibility filter", async () => {
    const spec = listSpec({ $value: { $upper: { $item: "status" } }, eq: "TODO" });
    expect(await draw(spec, { directives: [upper] })).toEqual(["Auth flow", "Dark mode"]);
  });
});

function VisibilityProbe() {
  const visible = useIsVisible({
    $value: { $upper: { $state: "/word" } },
    eq: "HELLO",
  });
  drawn.push(String(visible));
  return <PdfText>{String(visible)}</PdfText>;
}

describe("useIsVisible", () => {
  it("resolves a custom directive visibility condition", async () => {
    drawn = [];
    const spec: Spec = {
      root: "doc", state: { word: "hello" },
      elements: {
        doc: { type: "Doc", props: {}, children: ["probe"] },
        probe: { type: "VisibilityProbe", props: {}, children: [] },
      },
    };
    await pdfRenderToBuffer(
      <JSONUIProvider initialState={spec.state} directives={[upper]}>
        <Renderer spec={spec} registry={{ Doc, VisibilityProbe }} includeStandard={false} />
      </JSONUIProvider>,
    );
    expect(drawn).toEqual(["true"]);
  });
});
