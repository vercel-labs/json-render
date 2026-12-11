import { describe, expect, it, vi } from "vitest";
import { shadcnComponents } from "./components";

const blocked = [
  "javascript:alert(1)",
  "JAVASCRIPT:alert(1)",
  "\t javascript:alert(1)",
  "\u0000javascript:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "vbscript:msgbox(1)",
  "file:///etc/passwd",
];

const allowed = [
  "https://example.com/docs?b=c#d",
  "http://example.com",
  "mailto:hi@example.com",
  "tel:+15551234",
  "/docs",
  "./docs",
  "../docs",
  "#section",
  "?page=2",
];

function renderComponent(name: keyof typeof shadcnComponents, props: object) {
  return (shadcnComponents[name] as any)({
    props,
    element: { type: name, props, children: [] },
    children: null,
    emit: () => {},
    on: () => ({
      emit: () => {},
      shouldPreventDefault: false,
      bound: false,
    }),
    bindings: {},
  });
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

describe("shadcn-react URL props", () => {
  it("rejects unsafe Link hrefs and cancels the click", () => {
    for (const href of blocked) {
      const link = renderComponent("Link", { label: "Docs", href });
      expect(link.props.href).toBe("#");

      const preventDefault = vi.fn();
      link.props.onClick({ preventDefault });
      expect(preventDefault).toHaveBeenCalledTimes(1);
    }
  });

  it("keeps allowed Link hrefs", () => {
    for (const href of allowed) {
      const link = renderComponent("Link", { label: "Docs", href });
      expect(link.props.href).toBe(href);

      const preventDefault = vi.fn();
      link.props.onClick({ preventDefault });
      expect(preventDefault).not.toHaveBeenCalled();
    }
  });

  it("rejects unsafe Image and Avatar sources", () => {
    for (const src of blocked) {
      const image = renderComponent("Image", { src, alt: "Example" });
      expect(collect(image).some((node) => node.type === "img")).toBe(false);

      const avatar = renderComponent("Avatar", { src, name: "Jane Doe" });
      expect(
        collect(avatar).some(
          (node) => typeof node.type === "string" && node.props.src === src,
        ),
      ).toBe(false);
    }
  });

  it("keeps allowed Image and Avatar sources", () => {
    for (const src of allowed) {
      const image = renderComponent("Image", { src, alt: "Example" });
      expect(
        collect(image).find((node) => node.type === "img")?.props.src,
      ).toBe(src);

      const avatar = renderComponent("Avatar", { src, name: "Jane Doe" });
      expect(collect(avatar).some((node) => node.props.src === src)).toBe(true);
    }
  });
});
