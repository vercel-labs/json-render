import { readFile } from "node:fs/promises";
import path from "node:path";
import React from "react";
import satori from "satori";
import { describe, it, expect, vi } from "vitest";
import type { Spec } from "@json-render/core";
import { renderToSvg, renderToPng, buildTree } from "./render";

const minimalSpec: Spec = {
  root: "frame",
  elements: {
    frame: {
      type: "Frame",
      props: {
        width: 400,
        height: 200,
        backgroundColor: "#ffffff",
      },
      children: ["box"],
    },
    box: {
      type: "Box",
      props: {
        width: 100,
        height: 50,
        backgroundColor: "#ff0000",
        borderRadius: 8,
      },
      children: [],
    },
  },
};

describe("renderToSvg", () => {
  it("produces a valid SVG string", async () => {
    const svg = await renderToSvg(minimalSpec);
    expect(svg).toContain("<svg");
    expect(svg).toContain("</svg>");
  });

  it("respects width/height from Frame props", async () => {
    const svg = await renderToSvg(minimalSpec);
    expect(svg).toContain('width="400"');
    expect(svg).toContain('height="200"');
  });

  it("uses explicit width/height options over Frame props", async () => {
    const svg = await renderToSvg(minimalSpec, { width: 800, height: 600 });
    expect(svg).toContain('width="800"');
    expect(svg).toContain('height="600"');
  });

  it("forwards extra satori options", async () => {
    const textSpec: Spec = {
      root: "frame",
      elements: {
        frame: {
          type: "Frame",
          props: { width: 400, height: 200, backgroundColor: "#ffffff" },
          children: ["text"],
        },
        text: {
          type: "Text",
          props: { text: "Hello", color: "#000000" },
          children: [],
        },
      },
    };
    const fonts = [
      {
        name: "Geist",
        data: await readFile(
          path.join(process.cwd(), "apps/web/public/Geist-Regular.ttf"),
        ),
        weight: 400 as const,
      },
    ];

    const svg = await renderToSvg(textSpec, {
      fonts,
      satori: { embedFont: false },
    });

    expect(svg).toContain("<text");
    expect(svg).not.toContain("<path");
  });

  it("ignores runtime satori width, height, and fonts overrides", async () => {
    const validateDimensions = vi.fn();
    const textSpec: Spec = {
      root: "frame",
      elements: {
        frame: {
          type: "Frame",
          props: { width: 400, height: 200, backgroundColor: "#ffffff" },
          children: ["text"],
        },
        text: {
          type: "Text",
          props: { text: "Hello", color: "#000000" },
          children: [],
        },
      },
    };
    const fonts = [
      {
        name: "Geist",
        data: await readFile(
          path.join(process.cwd(), "apps/web/public/Geist-Regular.ttf"),
        ),
        weight: 400 as const,
      },
    ];

    const svg = await renderToSvg(textSpec, {
      width: 500,
      height: 300,
      validateDimensions,
      fonts,
      satori: {
        width: 9999,
        height: 9999,
        fonts: [],
      } as any,
    });

    expect(validateDimensions).toHaveBeenCalledWith({
      width: 500,
      height: 300,
    });
    expect(svg).toContain('width="500"');
    expect(svg).toContain('height="300"');
    expect(svg).not.toContain('width="9999"');
    expect(svg).not.toContain('height="9999"');
    expect(svg).toContain("<path");
  });

  it("validates dimensions before satori runs", async () => {
    const validateDimensions = vi.fn(() => {
      throw new Error("invalid dimensions");
    });

    await expect(
      renderToSvg(minimalSpec, {
        width: 500,
        height: 300,
        validateDimensions,
        satori: { width: 9999, height: 9999 } as any,
      }),
    ).rejects.toThrow("invalid dimensions");
    expect(validateDimensions).toHaveBeenCalledWith({
      width: 500,
      height: 300,
    });
  });

  it("ignores non-string text values in Text and Heading", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected image fetch"));
    try {
      const injectedImage = {
        type: "img",
        props: {
          src: "http://127.0.0.1:12345/private.png",
          width: 10,
          height: 10,
        },
      };
      const spec: Spec = {
        root: "frame",
        elements: {
          frame: {
            type: "Frame",
            props: { width: 400, height: 200, backgroundColor: "#ffffff" },
            children: ["heading", "text"],
          },
          heading: {
            type: "Heading",
            props: { text: injectedImage },
            children: [],
          },
          text: {
            type: "Text",
            props: { text: injectedImage },
            children: [],
          },
        },
      };
      const svg = await renderToSvg(spec, {
        fonts: [
          {
            name: "Geist",
            data: await readFile(
              path.join(process.cwd(), "apps/web/public/Geist-Regular.ttf"),
            ),
            weight: 400,
          },
        ],
      });
      expect(svg).toContain("<svg");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("rejects specs that exceed the node budget", async () => {
    const spec: Spec = {
      root: "frame",
      state: {
        items: Array.from({ length: 20 }, (_, index) => ({ id: index })),
      },
      elements: {
        frame: {
          type: "Frame",
          props: { width: 400, height: 200, backgroundColor: "#ffffff" },
          children: ["item"],
        },
        item: {
          type: "Box",
          props: { width: 10, height: 10, backgroundColor: "#ff0000" },
          children: [],
          repeat: { statePath: "/items", key: "id" },
        },
      },
    };

    await expect(renderToSvg(spec, { maxNodes: 10 })).rejects.toThrow(
      "maximum of 10 nodes",
    );
  });

  it.each([0, 3])(
    "renders %i repeat instances within budget",
    async (count) => {
      const spec: Spec = {
        root: "frame",
        state: { items: Array(count).fill(null) },
        elements: {
          frame: {
            type: "Frame",
            props: { width: 400, height: 200 },
            children: ["box"],
          },
          box: {
            type: "Box",
            props: { width: 10, height: 10, backgroundColor: "#ff0000" },
            repeat: { statePath: "/items" },
            children: [],
          },
        },
      };

      const svg = await renderToSvg(spec, { maxNodes: 2000 });
      expect(svg).toContain("<svg");
      expect(svg.match(/fill="#ff0000"/g) ?? []).toHaveLength(count);
    },
  );

  it("shares one text budget across repeated references", async () => {
    const template = Array.from({ length: 1000 }, () => "${/big}").join(" ");
    const spec: Spec = {
      root: "frame",
      state: { big: "x".repeat(1024) },
      elements: {
        frame: {
          type: "Frame",
          props: { width: 400, height: 200, backgroundColor: "#ffffff" },
          children: Array.from({ length: 9 }, () => "text"),
        },
        text: {
          type: "Text",
          props: { text: { $template: template } },
          children: [],
        },
      },
    };

    await expect(renderToSvg(spec)).rejects.toThrow(/character budget/);
  });

  it("shares one resolved-entry budget across repeated references", async () => {
    const container = Array.from({ length: 5000 }, () => ({}));
    const spec: Spec = {
      root: "frame",
      elements: {
        frame: {
          type: "Frame",
          props: { width: 400, height: 200, backgroundColor: "#ffffff" },
          children: Array.from({ length: 12 }, () => "text"),
        },
        text: {
          type: "Text",
          props: {
            text: { $cond: true, $then: container, $else: "" },
          },
          children: [],
        },
      },
    };

    await expect(renderToSvg(spec)).rejects.toThrow(/entry budget/);
  });

  it("charges state-backed text on every reference", async () => {
    const spec: Spec = {
      root: "frame",
      state: { big: "x".repeat(1024 * 1024) },
      elements: {
        frame: {
          type: "Frame",
          props: { width: 400, height: 200, backgroundColor: "#ffffff" },
          children: Array.from({ length: 9 }, () => "text"),
        },
        text: {
          type: "Text",
          props: { text: { $state: "/big" } },
          children: [],
        },
      },
    };

    await expect(renderToSvg(spec)).rejects.toThrow(/character budget/);
  });

  it("resolves dynamic Frame dimensions from state", async () => {
    const spec: Spec = {
      root: "frame",
      state: { width: 640, height: 360 },
      elements: {
        frame: {
          type: "Frame",
          props: {
            width: { $state: "/width" },
            height: { $state: "/height" },
            backgroundColor: "#ffffff",
          },
          children: [],
        },
      },
    };

    const svg = await renderToSvg(spec);
    expect(svg).toContain('width="640"');
    expect(svg).toContain('height="360"');
  });

  it("falls back to defaults when Frame has no dimensions", async () => {
    const spec: Spec = {
      root: "frame",
      elements: {
        frame: {
          type: "Frame",
          props: { backgroundColor: "#000" },
          children: [],
        },
      },
    };
    const svg = await renderToSvg(spec);
    expect(svg).toContain('width="1200"');
    expect(svg).toContain('height="630"');
  });

  it("gracefully skips unknown component types", async () => {
    const spec: Spec = {
      root: "frame",
      elements: {
        frame: {
          type: "Frame",
          props: { width: 400, height: 200 },
          children: ["unknown"],
        },
        unknown: {
          type: "NonExistent",
          props: {},
          children: [],
        },
      },
    };
    const svg = await renderToSvg(spec);
    expect(svg).toContain("<svg");
  });

  it("escapes crafted color values instead of injecting SVG markup", async () => {
    const elementInjection = 'red"><script>alert(1)</script><rect fill="';
    const attributeInjection = 'red"/><path data-pwned="true"/><text fill="red';

    const spec: Spec = {
      root: "frame",
      elements: {
        frame: {
          type: "Frame",
          props: { width: 400, height: 200, backgroundColor: elementInjection },
          children: ["box"],
        },
        box: {
          type: "Box",
          props: {
            width: 100,
            height: 50,
            backgroundColor: attributeInjection,
            borderRadius: 8,
          },
          children: [],
        },
      },
    };

    const svg = await renderToSvg(spec);

    expect(svg).not.toContain("<script");
    expect(svg).not.toContain('<path data-pwned="true"');
    expect(svg).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(svg).toContain("&lt;path data-pwned=&quot;true&quot;/&gt;");
  });

  it("keeps declared Frame size when padding is set", async () => {
    const width = 400;
    const height = 200;
    const padding = 50;

    const spec: Spec = {
      root: "frame",
      elements: {
        frame: {
          type: "Frame",
          props: { width, height, padding, backgroundColor: "#ffffff" },
          children: ["box"],
        },
        box: {
          type: "Box",
          props: {
            width: 100,
            height: 50,
            padding: 10,
            backgroundColor: "#ff0000",
          },
          children: [],
        },
      },
    };

    const svg = await renderToSvg(spec);
    const rects = [
      ...svg.matchAll(
        /<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)" height="([\d.-]+)"/g,
      ),
    ].map(([, x, y, w, h]) => ({
      x: Number(x),
      y: Number(y),
      width: Number(w),
      height: Number(h),
    }));

    expect(rects).toContainEqual({ x: 0, y: 0, width, height });
    expect(rects).toContainEqual({
      x: padding,
      y: padding,
      width: 100,
      height: 50,
    });

    for (const rect of rects) {
      expect(rect.x + rect.width).toBeLessThanOrEqual(width);
      expect(rect.y + rect.height).toBeLessThanOrEqual(height);
    }
  });

  it("renders without standard components when includeStandard is false", async () => {
    const spec: Spec = {
      root: "frame",
      elements: {
        frame: {
          type: "Frame",
          props: { width: 400, height: 200 },
          children: [],
        },
      },
    };
    const svg = await renderToSvg(spec, { includeStandard: false });
    expect(svg).toContain("<svg");
  });
});

describe("buildTree", () => {
  it("builds a tree and root props", async () => {
    const { tree, rootProps } = await buildTree(minimalSpec);

    expect(React.isValidElement(tree)).toBe(true);
    expect(rootProps).toMatchObject({
      width: 400,
      height: 200,
      backgroundColor: "#ffffff",
    });
  });

  it.each([Number.NaN, -1, 1.5])(
    "rejects invalid maxNodes %s",
    async (maxNodes) => {
      await expect(buildTree(minimalSpec, { maxNodes })).rejects.toThrow(
        `maxNodes must be a non-negative integer. Got ${String(maxNodes)}.`,
      );
    },
  );

  it("produces a tree that satori can render directly", async () => {
    const { tree } = await buildTree(minimalSpec);
    const svg = await satori(tree, { width: 400, height: 200, fonts: [] });

    expect(svg).toContain("<svg");
  });
});

describe("renderToPng", () => {
  it("produces a buffer with content", async () => {
    const png = await renderToPng(minimalSpec);
    expect(png.length).toBeGreaterThan(0);
    expect(png.byteLength).toBeGreaterThan(0);
  });

  it("starts with PNG magic bytes", async () => {
    const png = await renderToPng(minimalSpec);
    expect(png[0]).toBe(0x89);
    expect(png[1]).toBe(0x50); // P
    expect(png[2]).toBe(0x4e); // N
    expect(png[3]).toBe(0x47); // G
  });
});
