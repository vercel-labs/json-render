import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";
import { shadcnComponentDefinitions } from "../src/catalog.js";
import UrlSafetyHarness from "./test-fixtures/UrlSafetyHarness.test.svelte";

const blocked = [
  "javascript:alert(1)",
  "JAVASCRIPT:alert(1)",
  " \tjavascript:alert(1)",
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

afterEach(() => {
  cleanup();
});

describe("shadcn-svelte URL props", () => {
  it("rejects unsafe Link hrefs", async () => {
    for (const href of blocked) {
      const { container, unmount } = render(UrlSafetyHarness, {
        props: { component: "Link", props: { href } },
      });

      const link = screen.getByRole("link", { name: "Docs" });
      expect(link.getAttribute("href")).toBe("#");
      // The click is cancelled, so the placeholder href does not navigate.
      expect(await fireEvent.click(link)).toBe(false);
      expect(container.innerHTML).not.toContain(href);
      unmount();
    }
  });

  it("keeps allowed Link hrefs", () => {
    for (const href of allowed) {
      const { container, unmount } = render(UrlSafetyHarness, {
        props: { component: "Link", props: { href } },
      });

      expect(
        screen.getByRole("link", { name: "Docs" }).getAttribute("href"),
      ).toBe(href);
      expect(container.innerHTML).not.toContain('href="#"');
      unmount();
    }
  });

  it("accepts Link specs without target in catalog validation", () => {
    const result = shadcnComponentDefinitions.Link.props.safeParse({
      label: "Docs",
      href: "https://example.com",
    });
    expect(result.success).toBe(true);
  });

  it("sets Link target and rel only for allowlisted targets", () => {
    const cases = [
      ["_blank", "_blank", "noopener noreferrer"],
      ["_self", "_self", null],
      ["evil_tab", null, null],
      [null, null, null],
      [undefined, null, null],
    ] as const;

    for (const [target, expectedTarget, expectedRel] of cases) {
      const { unmount } = render(UrlSafetyHarness, {
        props: {
          component: "Link",
          props: {
            href: "https://example.com",
            ...(target === undefined ? {} : { target }),
          },
        },
      });

      const link = screen.getByRole("link", { name: "Docs" });
      expect(link.getAttribute("target")).toBe(expectedTarget);
      expect(link.getAttribute("rel")).toBe(expectedRel);
      unmount();
    }
  });

  it("rejects unsafe Image and Avatar sources", () => {
    for (const src of blocked) {
      const image = render(UrlSafetyHarness, {
        props: { component: "Image", props: { src } },
      });
      expect(image.container.querySelector("img")).toBeNull();
      expect(image.container.innerHTML).not.toContain(src);
      image.unmount();

      const avatar = render(UrlSafetyHarness, {
        props: { component: "Avatar", props: { src } },
      });
      expect(avatar.container.querySelector("img")).toBeNull();
      expect(screen.getByText("JD")).toBeTruthy();
      expect(avatar.container.innerHTML).not.toContain(src);
      avatar.unmount();
    }
  });

  it("keeps allowed Image and Avatar sources", () => {
    for (const src of allowed) {
      const image = render(UrlSafetyHarness, {
        props: { component: "Image", props: { src } },
      });
      expect(image.container.querySelector("img")?.getAttribute("src")).toBe(
        src,
      );
      image.unmount();

      const avatar = render(UrlSafetyHarness, {
        props: { component: "Avatar", props: { src } },
      });
      expect(avatar.container.querySelector("img")?.getAttribute("src")).toBe(
        src,
      );
      avatar.unmount();
    }
  });
});
