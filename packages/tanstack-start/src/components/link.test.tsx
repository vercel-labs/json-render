import React from "react";
import { describe, expect, it } from "vitest";
import { Link } from "./link";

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
  "./docs",
  "../docs",
  "#section",
  "?page=2",
];

function renderLink(href: string) {
  return Link({
    element: { type: "Link", props: { href }, children: [] },
    children: React.createElement("span", null, "Docs"),
  } as any);
}

describe("tanstack-start Link", () => {
  it("renders no navigation for unsafe hrefs", () => {
    for (const href of blocked) {
      const element = renderLink(href);
      expect(element.type).toBe("span");
      expect(element.props.to).toBeUndefined();
    }
  });

  it("passes safe hrefs to the router link", () => {
    for (const href of allowed) {
      const element = renderLink(href);
      expect(element.type).not.toBe("span");
      expect(element.props.to).toBe(href);
    }
  });
});
