import { describe, expect, it } from "vitest";
import { standardComponents } from "./components";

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
  "https://example.com/image.png",
  "http://example.com/image.png",
  "/images/hero.png",
  "./images/hero.png",
  "../images/hero.png",
  "images/hero.png",
];

function renderImage(src: string) {
  return (standardComponents.Image as any)({
    element: { type: "Image", props: { src }, children: [] },
    children: null,
  });
}

describe("@json-render/image Image", () => {
  it("rejects unsafe sources", () => {
    for (const src of blocked) {
      const element = renderImage(src);
      expect(element.type).not.toBe("img");
      expect(element.props.src).toBeUndefined();
    }
  });

  it("keeps allowed sources", () => {
    for (const src of allowed) {
      const element = renderImage(src);
      expect(element.type).toBe("img");
      expect(element.props.src).toBe(src);
    }
  });
});
