import { describe, expect, it } from "vitest";
import { ImageSlide } from "./components/standard";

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
  "https://example.com/photo.jpg",
  "http://example.com/photo.jpg",
  "/photos/hero.jpg",
  "./photos/hero.jpg",
  "../photos/hero.jpg",
  "photos/hero.jpg",
];

function renderSlide(src: string) {
  return ImageSlide({
    clip: {
      id: "clip",
      type: "image",
      from: 0,
      durationInFrames: 30,
      props: { src, alt: "Hero" },
    },
  } as any);
}

function collect(node: any, out: any[] = []): any[] {
  if (Array.isArray(node)) {
    for (const child of node) collect(child, out);
  } else if (node && typeof node === "object" && "props" in node) {
    out.push(node);
    collect(node.props.children, out);
  }
  return out;
}

describe("@json-render/remotion ImageSlide", () => {
  it("rejects unsafe sources", () => {
    for (const src of blocked) {
      const tree = renderSlide(src);
      expect(collect(tree).some((node) => node.type === "img")).toBe(false);
    }
  });

  it("keeps allowed sources", () => {
    for (const src of allowed) {
      const tree = renderSlide(src);
      expect(collect(tree).find((node) => node.type === "img")?.props.src).toBe(
        src,
      );
    }
  });
});
