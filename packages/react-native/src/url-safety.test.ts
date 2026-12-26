import { describe, expect, it } from "vitest";
import { safeImageSource } from "./image-url";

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

describe("@json-render/react-native URL props", () => {
  it("rejects unsafe Image and Avatar sources", () => {
    for (const src of blocked) {
      expect(safeImageSource(src)).toBeUndefined();
    }
  });

  it("keeps allowed Image and Avatar sources", () => {
    for (const src of allowed) {
      expect(safeImageSource(src)).toBe(src);
    }
  });
});
