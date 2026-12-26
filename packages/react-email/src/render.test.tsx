import { describe, it, expect, vi, afterEach } from "vitest";
import { defineDirective, type Spec } from "@json-render/core";
import { z } from "zod";
import { renderToHtml, renderToPlainText } from "./render";
import { examples } from "./__fixtures__/examples";

// =============================================================================
// Helpers
// =============================================================================

/** Minimal valid email spec — Html > Head + Body */
function minimalSpec(bodyChildren: Spec["elements"] = {}): Spec {
  return {
    root: "html",
    elements: {
      html: {
        type: "Html",
        props: { lang: "en", dir: null },
        children: ["head", "body"],
      },
      head: { type: "Head", props: {}, children: [] },
      body: {
        type: "Body",
        props: { style: null },
        children: Object.keys(bodyChildren),
      },
      ...bodyChildren,
    },
  };
}

function validateSpecStructure(spec: Spec) {
  const errors: string[] = [];

  if (!spec.elements[spec.root]) {
    errors.push(`Root element "${spec.root}" not found in elements`);
  }

  for (const [id, element] of Object.entries(spec.elements)) {
    if (element.children) {
      for (const childId of element.children) {
        if (!spec.elements[childId]) {
          errors.push(
            `Element "${id}" references child "${childId}" which does not exist`,
          );
        }
      }
    }
  }

  const referencedIds = new Set<string>();
  referencedIds.add(spec.root);
  for (const element of Object.values(spec.elements)) {
    if (element.children) {
      for (const childId of element.children) {
        referencedIds.add(childId);
      }
    }
  }
  for (const id of Object.keys(spec.elements)) {
    if (!referencedIds.has(id)) {
      errors.push(`Element "${id}" is orphaned (not referenced by any parent)`);
    }
  }

  return errors;
}

// =============================================================================
// renderToHtml
// =============================================================================

describe("renderToHtml", () => {
  it("renders a minimal spec to valid HTML", async () => {
    const html = await renderToHtml(minimalSpec());
    expect(html).toContain("<!DOCTYPE");
    expect(html).toContain("<html");
    expect(html).toContain("</html>");
  });

  it("renders Text component content", async () => {
    const spec = minimalSpec({
      text: {
        type: "Text",
        props: { text: "Hello World", style: null },
        children: [],
      },
    });
    const html = await renderToHtml(spec);
    expect(html).toContain("Hello World");
  });

  it("renders Heading with correct tag level", async () => {
    const spec = minimalSpec({
      heading: {
        type: "Heading",
        props: { text: "Title", as: "h1", style: null },
        children: [],
      },
    });
    const html = await renderToHtml(spec);
    expect(html).toContain("<h1");
    expect(html).toContain("Title");
  });

  it("renders Link with href", async () => {
    const spec = minimalSpec({
      link: {
        type: "Link",
        props: {
          text: "Click here",
          href: "https://example.com",
          style: null,
        },
        children: [],
      },
    });
    const html = await renderToHtml(spec);
    expect(html).toContain("https://example.com");
    expect(html).toContain("Click here");
  });

  it("renders Button with href and text", async () => {
    const spec = minimalSpec({
      btn: {
        type: "Button",
        props: {
          text: "Get Started",
          href: "https://example.com/start",
          style: null,
        },
        children: [],
      },
    });
    const html = await renderToHtml(spec);
    expect(html).toContain("https://example.com/start");
    expect(html).toContain("Get Started");
  });

  it("renders Image with src and alt", async () => {
    const spec = minimalSpec({
      img: {
        type: "Image",
        props: {
          src: "https://example.com/logo.png",
          alt: "Logo",
          width: 100,
          height: 50,
          style: null,
        },
        children: [],
      },
    });
    const html = await renderToHtml(spec);
    expect(html).toContain("https://example.com/logo.png");
    expect(html).toContain('alt="Logo"');
  });

  it("renders Hr element", async () => {
    const spec = minimalSpec({
      divider: {
        type: "Hr",
        props: { style: { borderColor: "#eaeaea" } },
        children: [],
      },
    });
    const html = await renderToHtml(spec);
    expect(html).toContain("<hr");
  });

  it("renders Preview text", async () => {
    const spec: Spec = {
      root: "html",
      elements: {
        html: {
          type: "Html",
          props: { lang: "en", dir: null },
          children: ["head", "preview", "body"],
        },
        head: { type: "Head", props: {}, children: [] },
        preview: {
          type: "Preview",
          props: { text: "Inbox preview text" },
          children: [],
        },
        body: { type: "Body", props: { style: null }, children: [] },
      },
    };
    const html = await renderToHtml(spec);
    expect(html).toContain("Inbox preview text");
  });

  it("renders nested Container > Section > Text", async () => {
    const spec = minimalSpec({
      container: {
        type: "Container",
        props: { style: { maxWidth: "600px" } },
        children: ["section"],
      },
      section: {
        type: "Section",
        props: { style: null },
        children: ["text"],
      },
      text: {
        type: "Text",
        props: { text: "Nested content", style: null },
        children: [],
      },
    });
    const html = await renderToHtml(spec);
    expect(html).toContain("Nested content");
  });

  it("renders Row and Column layout", async () => {
    const spec = minimalSpec({
      section: {
        type: "Section",
        props: { style: null },
        children: ["row"],
      },
      row: {
        type: "Row",
        props: { style: null },
        children: ["col1", "col2"],
      },
      col1: {
        type: "Column",
        props: { style: { width: "50%" } },
        children: ["left-text"],
      },
      col2: {
        type: "Column",
        props: { style: { width: "50%" } },
        children: ["right-text"],
      },
      "left-text": {
        type: "Text",
        props: { text: "Left side", style: null },
        children: [],
      },
      "right-text": {
        type: "Text",
        props: { text: "Right side", style: null },
        children: [],
      },
    });
    const html = await renderToHtml(spec);
    expect(html).toContain("Left side");
    expect(html).toContain("Right side");
  });

  it("renders Markdown content", async () => {
    const spec = minimalSpec({
      md: {
        type: "Markdown",
        props: {
          content: "# Hello\n\nThis is **bold** text.",
          markdownContainerStyles: null,
          markdownCustomStyles: null,
        },
        children: [],
      },
    });
    const html = await renderToHtml(spec);
    expect(html).toContain("Hello");
    expect(html).toContain("bold");
  });

  it("applies inline styles", async () => {
    const spec = minimalSpec({
      text: {
        type: "Text",
        props: {
          text: "Styled",
          style: { color: "#ff0000", fontSize: "20px" },
        },
        children: [],
      },
    });
    const html = await renderToHtml(spec);
    expect(html).toContain("color:#ff0000");
    expect(html).toContain("font-size:20px");
  });

  it("skips unknown component types gracefully", async () => {
    const spec = minimalSpec({
      unknown: {
        type: "NonExistentComponent",
        props: {},
        children: [],
      },
    });
    const html = await renderToHtml(spec);
    expect(html).toContain("<!DOCTYPE");
  });

  it("handles missing child elements gracefully", async () => {
    const spec: Spec = {
      root: "html",
      elements: {
        html: {
          type: "Html",
          props: { lang: "en", dir: null },
          children: ["head", "body"],
        },
        head: { type: "Head", props: {}, children: [] },
        body: {
          type: "Body",
          props: { style: null },
          children: ["missing-child"],
        },
      },
    };
    const html = await renderToHtml(spec);
    expect(html).toContain("<!DOCTYPE");
  });
});

// =============================================================================
// renderToPlainText
// =============================================================================

describe("renderToPlainText", () => {
  it("extracts text content from spec", async () => {
    const spec = minimalSpec({
      text: {
        type: "Text",
        props: { text: "Plain text content", style: null },
        children: [],
      },
    });
    const text = await renderToPlainText(spec);
    expect(text).toContain("Plain text content");
  });

  it("extracts link text and URL", async () => {
    const spec = minimalSpec({
      link: {
        type: "Link",
        props: {
          text: "Visit site",
          href: "https://example.com",
          style: null,
        },
        children: [],
      },
    });
    const text = await renderToPlainText(spec);
    expect(text).toContain("Visit site");
    expect(text).toContain("https://example.com");
  });

  it("returns string for minimal spec", async () => {
    const text = await renderToPlainText(minimalSpec());
    expect(typeof text).toBe("string");
  });
});

// =============================================================================
// Example specs — structural validation + render smoke tests
// =============================================================================

describe("example specs", () => {
  it("has at least one example", () => {
    expect(examples.length).toBeGreaterThan(0);
  });

  for (const example of examples) {
    describe(example.name, () => {
      it("has required metadata", () => {
        expect(example.name).toBeTruthy();
        expect(example.label).toBeTruthy();
        expect(example.description).toBeTruthy();
      });

      it("has a valid spec structure (no dangling children, no orphans)", () => {
        const errors = validateSpecStructure(example.spec);
        expect(errors).toEqual([]);
      });

      it("root element is Html with Head and Body children", () => {
        const root = example.spec.elements[example.spec.root];
        expect(root).toBeDefined();
        expect(root!.type).toBe("Html");

        const childTypes = root!.children?.map(
          (id) => example.spec.elements[id]?.type,
        );
        expect(childTypes).toContain("Head");
        expect(childTypes).toContain("Body");
      });

      it("renders to HTML without errors", async () => {
        const html = await renderToHtml(example.spec);
        expect(html).toBeTruthy();
        expect(html).toContain("<!DOCTYPE");
        expect(html).toContain("</html>");
      });

      it("renders to plain text without errors", async () => {
        const text = await renderToPlainText(example.spec);
        expect(text).toBeTruthy();
        expect(typeof text).toBe("string");
      });
    });
  }
});

// =============================================================================
// $computed functions and custom directives
// =============================================================================

describe("functions and directives", () => {
  const textSpec = (text: unknown) =>
    minimalSpec({
      text: { type: "Text", props: { text, style: null }, children: [] },
    });

  const functions = {
    shout: (args: Record<string, unknown>) =>
      `${String(args.value).toUpperCase()}!`,
  };

  const double = defineDirective({
    name: "$double",
    schema: z.object({ $double: z.number() }),
    resolve: (value) => String(value.$double * 2),
  });

  it("resolves $computed with the functions option", async () => {
    const spec = textSpec({ $computed: "shout", args: { value: "hola" } });
    expect(await renderToHtml(spec, { functions })).toContain("HOLA!");
    expect(await renderToPlainText(spec, { functions })).toContain("HOLA!");
  });

  it("resolves $computed args inside a repeat scope", async () => {
    const spec: Spec = {
      root: "html",
      elements: {
        html: {
          type: "Html",
          props: { lang: "en", dir: null },
          children: ["head", "body"],
        },
        head: { type: "Head", props: {}, children: [] },
        body: { type: "Body", props: { style: null }, children: ["sec"] },
        sec: {
          type: "Section",
          props: { style: null },
          children: ["name"],
          repeat: { statePath: "/names" },
        },
        name: {
          type: "Text",
          props: {
            text: { $computed: "shout", args: { value: { $item: "name" } } },
            style: null,
          },
          children: [],
        },
      },
      state: { names: [{ name: "ana" }, { name: "bo" }] },
    };

    const html = await renderToHtml(spec, { functions });
    expect(html).toContain("ANA!");
    expect(html).toContain("BO!");
  });

  it("resolves custom directives in HTML and plain text", async () => {
    const spec = textSpec({ $double: 21 });
    expect(await renderToHtml(spec, { directives: [double] })).toContain("42");
    const text = await renderToPlainText(spec, { directives: [double] });
    expect(text).toContain("42");
  });
});

// =============================================================================
// Warnings for content that would otherwise be dropped silently
// =============================================================================

describe("dropped content warnings", () => {
  afterEach(() => vi.restoreAllMocks());

  it("warns on an unknown component type", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await renderToHtml(
      minimalSpec({ x: { type: "Nope", props: {}, children: [] } }),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Unknown component type "Nope"'),
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"x"'));
  });

  it("warns when a standard leaf component has children", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const spec: Spec = {
      root: "html",
      elements: {
        html: {
          type: "Html",
          props: { lang: "en", dir: null },
          children: ["head", "body"],
        },
        head: { type: "Head", props: {}, children: [] },
        body: { type: "Body", props: { style: null }, children: ["link"] },
        link: {
          type: "Link",
          props: { text: "Site", href: "https://example.com", style: null },
          children: ["img"],
        },
        img: {
          type: "Image",
          props: {
            src: "https://example.com/a.png",
            alt: null,
            width: null,
            height: null,
            style: null,
          },
          children: [],
        },
      },
    };

    const html = await renderToHtml(spec);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('"Link" does not render children'),
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"link"'));
    expect(html).toContain("Site");
    expect(html).not.toContain("a.png");
  });

  it("does not warn when a custom component renders children", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const html = await renderToHtml(
      minimalSpec({
        link: { type: "Link", props: { text: "Site" }, children: ["t"] },
        t: {
          type: "Text",
          props: { text: "inner", style: null },
          children: [],
        },
      }),
      { registry: { Link: ({ children }) => <a href="#">{children}</a> } },
    );
    expect(html).toContain("inner");
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not warn for a valid spec", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await renderToHtml(examples[0]!.spec);
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not resolve props or children of discarded elements", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const computed = vi.fn(() => "computed");

    const spec: Spec = {
      root: "html",
      elements: {
        html: {
          type: "Html",
          props: { lang: "en", dir: null },
          children: ["head", "body"],
        },
        head: { type: "Head", props: {}, children: [] },
        body: {
          type: "Body",
          props: { style: null },
          children: ["ghost", "link"],
        },
        ghost: {
          type: "Nope",
          props: { text: { $computed: "computed" } },
          children: [],
        },
        link: {
          type: "Link",
          props: { text: "Site", href: "https://example.com", style: null },
          children: ["inner"],
        },
        inner: {
          type: "Text",
          props: { text: { $computed: "computed" }, style: null },
          children: [],
        },
      },
    };

    const html = await renderToHtml(spec, { functions: { computed } });

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Unknown component type "Nope"'),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('"Link" does not render children'),
    );
    expect(computed).not.toHaveBeenCalled();
    expect(html).toContain("Site");
    expect(html).not.toContain("computed");
  });

  it("ignores prototype properties for components and $computed functions", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const toStringSpy = vi.spyOn(Object.prototype, "toString");
    const shoot = () => "shoot";

    const spec: Spec = {
      root: "html",
      elements: {
        html: {
          type: "Html",
          props: { lang: "en", dir: null },
          children: ["head", "body"],
        },
        head: { type: "Head", props: {}, children: [] },
        body: {
          type: "Body",
          props: { style: null },
          children: ["proto", "text"],
        },
        proto: { type: "toString", props: {}, children: [] },
        text: {
          type: "Text",
          props: {
            text: { $computed: "toString", args: { canary: 1 } },
            style: null,
          },
          children: [],
        },
      },
    };

    const html = await renderToHtml(spec, { functions: { shoot } });

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Unknown component type "toString"'),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Unknown $computed function: "toString"'),
    );
    // Object.prototype.toString is a normal function, so `$computed` must never
    // reach it. Only an invocation receiving the resolved args is ours; React
    // and jsdom call toString for their own reasons.
    const invokedWithResolvedArgs = (
      toStringSpy.mock.calls as unknown[][]
    ).some((args) => {
      const arg = args[0];
      return typeof arg === "object" && arg !== null && "canary" in arg;
    });
    expect(invokedWithResolvedArgs).toBe(false);
    expect(html).not.toContain("[object Object]");
  });
});

// =============================================================================
// className and linked images
// =============================================================================

describe("className and Image href", () => {
  afterEach(() => vi.restoreAllMocks());

  const imageSpec = (props: Record<string, unknown>) =>
    minimalSpec({
      img: {
        type: "Image",
        props: {
          src: "https://example.com/logo.png",
          alt: "Logo",
          width: 120,
          height: null,
          style: null,
          ...props,
        },
        children: [],
      },
    });

  it("passes className to Section, Column and Image", async () => {
    const html = await renderToHtml(
      minimalSpec({
        sec: {
          type: "Section",
          props: { style: null, className: "sec-m" },
          children: ["row"],
        },
        row: { type: "Row", props: { style: null }, children: ["col"] },
        col: {
          type: "Column",
          props: { style: null, className: "col-m" },
          children: [],
        },
        pic: {
          type: "Image",
          props: {
            src: "https://example.com/a.png",
            alt: null,
            width: null,
            height: null,
            style: null,
            className: "img-m",
          },
          children: [],
        },
      }),
    );
    expect(html).toContain('class="sec-m"');
    expect(html).toContain('class="col-m"');
    expect(html).toContain('class="img-m"');
  });

  it("wraps a linked Image in an anchor", async () => {
    const html = await renderToHtml(
      imageSpec({ href: "https://example.com/promo" }),
    );
    expect(html).toMatch(
      /<a[^>]+href="https:\/\/example\.com\/promo"[^>]*>[\s\S]*?<img/,
    );
  });

  it("keeps safe non-http href schemes on an Image", async () => {
    const html = await renderToHtml(
      imageSpec({ href: "mailto:hi@example.com" }),
    );
    expect(html).toContain('href="mailto:hi@example.com"');
    expect(html).toContain("<img");
  });

  it("renders a plain Image when href is absent", async () => {
    const html = await renderToHtml(imageSpec({}));
    expect(html).toContain("logo.png");
    expect(html).not.toContain("<a ");
  });

  it("drops unsafe Image hrefs instead of rendering them", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const unsafe = [
      "javascript:alert(1)",
      " JaVaScRiPt:alert(1)",
      "java\tscript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
    ];
    for (const href of unsafe) {
      const html = await renderToHtml(imageSpec({ href }));
      expect(html).not.toContain("<a ");
      expect(html).toContain("logo.png");
    }
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("Blocked unsafe href"),
    );
  });

  it("drops unsafe Image sources instead of rendering them", async () => {
    for (const src of [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      " javascript:alert(1)",
      "\u0000javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
    ]) {
      const html = await renderToHtml(imageSpec({ src }));
      expect(html).not.toContain("<img");
      expect(html).not.toMatch(/javascript|vbscript|data:text/i);
    }
  });

  it("keeps allowed Image sources", async () => {
    const html = await renderToHtml(imageSpec({ src: "/images/logo.png" }));
    expect(html).toContain('src="/images/logo.png"');
  });

  it("drops unsafe hrefs on Link and Button", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const html = await renderToHtml(
      minimalSpec({
        link: {
          type: "Link",
          props: { text: "Click", href: "javascript:alert(1)", style: null },
          children: [],
        },
        btn: {
          type: "Button",
          props: {
            text: "Go",
            href: "data:text/html,<script>alert(1)</script>",
            style: null,
          },
          children: [],
        },
      }),
    );
    expect(html).toContain("Click");
    expect(html).toContain("Go");
    expect(html).not.toMatch(/href="[^"]*javascript:/i);
    expect(html).not.toMatch(/href="[^"]*data:/i);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("Blocked unsafe href"),
    );
  });
});
