import { describe, expect, it } from "vitest";
import { sanitizeUrl } from "@json-render/core";
import { DEFAULT_EXTRUDED_TEXT_FONT, threeComponents } from "./components";

const blocked = [
  "javascript:alert(1)",
  "JAVASCRIPT:alert(1)",
  "  javascript:alert(1)",
  "\u0000javascript:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "vbscript:msgbox(1)",
  "file:///etc/passwd",
];

const allowed = [
  "https://example.com/model.glb",
  "http://example.com/model.glb",
  "/models/robot.glb",
  "./models/robot.glb",
  "../models/robot.glb",
  "models/robot.glb",
];

function collect(node: any, out: any[] = []): any[] {
  if (Array.isArray(node)) {
    for (const child of node) collect(child, out);
  } else if (node && typeof node === "object" && "props" in node) {
    out.push(node);
    collect(node.props.children, out);
  }
  return out;
}

function renderModel(prop: "url" | "src", value: unknown) {
  const name = prop === "url" ? "Model" : "GaussianSplat";
  return (threeComponents[name] as any)({
    props: { [prop]: value },
    element: { type: name, props: { [prop]: value }, children: [] },
  });
}

function renderExtrudedText(font: unknown) {
  const props = { text: "Hello", font };
  return (threeComponents.ExtrudedText as any)({
    props,
    element: { type: "ExtrudedText", props, children: [] },
  });
}

describe("@json-render/react-three-fiber URL props", () => {
  it("rejects unsafe Model and GaussianSplat sources", () => {
    for (const value of blocked) {
      const model = renderModel("url", value);
      expect(
        collect(model).some(
          (node) => typeof node.type !== "string" && "src" in node.props,
        ),
      ).toBe(false);

      const splat = renderModel("src", value);
      expect(
        collect(splat).some(
          (node) => typeof node.type !== "string" && "src" in node.props,
        ),
      ).toBe(false);
    }
  });

  it("falls back to the default typeface for unsafe fonts", () => {
    for (const value of blocked) {
      const tree = renderExtrudedText(value);
      const node = collect(tree).find((node) => "font" in node.props);
      expect(node?.props.font).toBe(DEFAULT_EXTRUDED_TEXT_FONT);
    }
  });

  it("falls back to the default typeface for missing or non-string fonts", () => {
    // The fallback itself is a URL Drei will fetch.
    expect(sanitizeUrl(DEFAULT_EXTRUDED_TEXT_FONT)).toBe(
      DEFAULT_EXTRUDED_TEXT_FONT,
    );
    for (const value of [null, undefined, "", "   ", 42, { url: "/font" }]) {
      const tree = renderExtrudedText(value);
      const node = collect(tree).find((node) => "font" in node.props);
      expect(node?.props.font).toBe(DEFAULT_EXTRUDED_TEXT_FONT);
    }
  });

  it("keeps allowed ExtrudedText fonts", () => {
    for (const value of allowed) {
      const tree = renderExtrudedText(value);
      const node = collect(tree).find((node) => "font" in node.props);
      expect(node?.props.font).toBe(value);
    }
  });

  it("drops non-string Model and GaussianSplat sources", () => {
    for (const value of [null, undefined, "", 42, { url: "/models/x.glb" }]) {
      for (const prop of ["url", "src"] as const) {
        const tree = renderModel(prop, value);
        expect(collect(tree).some((node) => "src" in node.props)).toBe(false);
      }
    }
  });

  it("keeps allowed Model and GaussianSplat sources", () => {
    for (const value of allowed) {
      const model = renderModel("url", value);
      expect(collect(model).some((node) => node.props.src === value)).toBe(
        true,
      );

      const splat = renderModel("src", value);
      expect(collect(splat).some((node) => node.props.src === value)).toBe(
        true,
      );
    }
  });
});
