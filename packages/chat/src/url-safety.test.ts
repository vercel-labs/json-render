import type { Spec } from "@json-render/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { toCard } from "./render";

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
  "https://example.com/chart.png",
  "http://example.com/chart.png",
  "https://example.com/assets/chart.png?size=2",
];

// The standard catalog already rejects unsafe URLs in its Zod schemas. Use
// permissive definitions here so the values reach the renderer, which is the
// layer this test covers (custom catalogs and partial cards).
const permissive = {
  Card: {
    props: z.object({
      title: z.string().nullable().optional(),
      imageUrl: z.string().nullable().optional(),
    }),
    slots: ["default"],
  },
  Image: {
    props: z.object({ url: z.string(), alt: z.string() }),
    slots: [],
  },
  Actions: { props: z.object({}), slots: ["default"] },
  LinkButton: {
    props: z.object({ label: z.string(), url: z.string() }),
    slots: [],
  },
};

function spec(imageUrl: string | null, linkUrl: string): Spec {
  return {
    root: "card",
    elements: {
      card: {
        type: "Card",
        props: { title: "Weekly deploys", imageUrl },
        children: ["img", "actions"],
      },
      img: {
        type: "Image",
        props: {
          url: imageUrl ?? "https://example.com/chart.png",
          alt: "Chart",
        },
        children: [],
      },
      actions: { type: "Actions", props: {}, children: ["link"] },
      link: {
        type: "LinkButton",
        props: { label: "Open", url: linkUrl },
        children: [],
      },
    },
  } as unknown as Spec;
}

function urls(card: unknown): string[] {
  const found: string[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);
    } else if (value && typeof value === "object") {
      for (const [key, entry] of Object.entries(value)) {
        if (key === "url" || key === "imageUrl") {
          if (typeof entry === "string") found.push(entry);
        } else {
          visit(entry);
        }
      }
    }
  };
  visit(card);
  return found;
}

describe("@json-render/chat URL props", () => {
  it("drops unsafe image, link button and card image URLs", () => {
    for (const url of blocked) {
      const card = toCard(spec(url, url), {
        components: permissive as any,
      }) as any;
      expect(urls(card)).not.toContain(url);
      expect(card.imageUrl).toBeUndefined();
      expect(JSON.stringify(card)).not.toContain("link-button");
    }
  });

  it("keeps allowed image, link button and card image URLs", () => {
    for (const url of allowed) {
      const card = toCard(spec(url, url), {
        components: permissive as any,
      }) as any;
      expect(card.imageUrl).toBe(url);
      expect(urls(card)).toContain(url);
      expect(JSON.stringify(card)).toContain("link-button");
    }
  });
});
