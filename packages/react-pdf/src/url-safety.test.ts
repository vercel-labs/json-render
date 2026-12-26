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
  "https://example.com/docs",
  "http://example.com",
  "mailto:hi@example.com",
  "tel:+15551234",
  "/docs",
  "#section",
  "?page=2",
];

function render(name: "Image" | "Link", props: object) {
  return (standardComponents[name] as any)({
    element: { type: name, props, children: [] },
    children: null,
  });
}

describe("@json-render/react-pdf URL props", () => {
  it("rejects unsafe Image sources and Link targets", () => {
    for (const value of blocked) {
      const image = render("Image", { src: value });
      expect(image.props.src).toBeUndefined();

      const link = render("Link", { text: "Docs", href: value });
      expect(link.props.src).toBeUndefined();
    }
  });

  it("keeps allowed Image sources and Link targets", () => {
    for (const value of allowed) {
      const image = render("Image", { src: value });
      expect(image.props.src).toBe(value);

      const link = render("Link", { text: "Docs", href: value });
      expect(link.props.src).toBe(value);
    }
  });
});
