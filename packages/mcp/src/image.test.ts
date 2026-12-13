import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { defineCatalog } from "@json-render/core";
import { schema as imageSchema } from "@json-render/image/server";
import { standardComponentDefinitions } from "@json-render/image/catalog";
import { registerJsonRenderImageTool, standardImageCatalog } from "./image";
import type { McpImageOptions } from "./types";

const FONT_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../apps/web/public/Geist-Regular.ttf",
);

// A plain Satori node must never be accepted as a string prop.
const injectedImage = {
  type: "img",
  props: { src: "http://127.0.0.1:12345/private.png", width: 10, height: 10 },
};

const emptyBoxProps = Object.fromEntries(
  Object.keys(standardComponentDefinitions.Box.props.shape).map((key) => [
    key,
    null,
  ]),
);

const PNG_SIGNATURE = "89504e470d0a1a0a";

async function loadFonts(): Promise<McpImageOptions["fonts"]> {
  return [{ name: "Geist", data: await readFile(FONT_PATH), weight: 400 }];
}

interface ImageToolContent {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

async function connectImage(options: Omit<McpImageOptions, "fonts"> = {}) {
  const server = new McpServer({ name: "image-test", version: "0.0.0" });
  await registerJsonRenderImageTool(server, {
    ...options,
    fonts: await loadFonts(),
  });
  const client = new Client({ name: "c", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return {
    client,
    async call(spec: unknown) {
      const res = await client.callTool({
        name: "render-image",
        arguments: { spec },
      });
      const content = res.content as ImageToolContent[];
      const text = content.find((block) => block.type === "text")?.text ?? "";
      return { isError: res.isError === true, content, text };
    },
    close: () => Promise.allSettled([client.close(), server.close()]),
  };
}

function imageSpec() {
  return {
    root: "frame",
    elements: {
      frame: {
        type: "Frame",
        props: {
          width: 400,
          height: 200,
          backgroundColor: "#ffffff",
          padding: 0,
          display: null,
          flexDirection: null,
          alignItems: null,
          justifyContent: null,
        },
        children: ["title"],
      },
      title: {
        type: "Text",
        props: {
          text: "Hello",
          fontSize: 24,
          color: "#111111",
          align: null,
          fontWeight: null,
          fontStyle: null,
          lineHeight: null,
          letterSpacing: null,
          textDecoration: null,
        },
        children: [],
      },
    },
  };
}

const customCatalog = defineCatalog(imageSchema, {
  components: {
    ...standardComponentDefinitions,
    Badge: {
      props: z.object({ label: z.string() }),
      slots: [],
      description: "Badge",
    },
  },
});

function Badge({ element }: { element: { props: { label: string } } }) {
  return React.createElement(
    "div",
    {
      style: {
        width: 120,
        height: 40,
        backgroundColor: "#00ff00",
      },
    },
    element.props.label,
  );
}

function customSpec() {
  const spec = imageSpec();
  return {
    ...spec,
    elements: {
      ...spec.elements,
      frame: {
        ...spec.elements.frame,
        children: ["badge"],
      },
      badge: {
        type: "Badge",
        props: { label: "Custom" },
        children: [],
      },
    },
  };
}

describe("@json-render/mcp image tool", () => {
  it("renders PNG image content by default", async () => {
    const { client, call, close } = await connectImage();
    try {
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      expect(names).toEqual(["render-image"]);

      const res = await call(imageSpec());
      expect(res.isError).toBe(false);
      const image = res.content.find((block) => block.type === "image");
      expect(image).toBeDefined();
      expect(image?.mimeType).toBe("image/png");
      const bytes = Buffer.from(image?.data ?? "", "base64");
      expect(bytes.subarray(0, 8).toString("hex")).toBe(PNG_SIGNATURE);
    } finally {
      await close();
    }
  });

  it("renders SVG text content when format is svg", async () => {
    const { call, close } = await connectImage({
      format: "svg",
      catalog: standardImageCatalog,
    });
    try {
      const res = await call(imageSpec());
      expect(res.isError).toBe(false);
      expect(res.text.trimStart().startsWith("<svg")).toBe(true);
    } finally {
      await close();
    }
  });

  it("renders custom catalog components from the registry", async () => {
    const { call, close } = await connectImage({
      format: "svg",
      catalog: customCatalog,
      registry: { Badge },
    });
    try {
      const res = await call(customSpec());
      expect(res.isError).toBe(false);
      expect(res.text).toContain("#00ff00");
    } finally {
      await close();
    }
  });

  it("keeps the remote Image rule out of the default prompt", () => {
    const prompt = standardImageCatalog.prompt();
    expect(prompt).not.toContain("Image src must");
    expect(prompt).toContain("Frame width and height");
  });

  it("rejects oversized image dimensions", async () => {
    const { call, close } = await connectImage({ format: "svg" });
    try {
      const spec = imageSpec();
      spec.elements.frame.props.width = 5000;
      const res = await call(spec);
      expect(res.isError).toBe(true);
      expect(res.text).toContain("2048");
    } finally {
      await close();
    }
  });

  it("rejects a custom catalog without a registry entry", async () => {
    const server = new McpServer({ name: "image-test", version: "0.0.0" });
    await expect(
      registerJsonRenderImageTool(server, {
        fonts: await loadFonts(),
        catalog: customCatalog,
      }),
    ).rejects.toThrow("Badge");
  });

  it("rejects the remote Image component in the default catalog", async () => {
    const { call, close } = await connectImage({ format: "svg" });
    try {
      const spec = imageSpec();
      const res = await call({
        ...spec,
        elements: {
          ...spec.elements,
          frame: {
            ...spec.elements.frame,
            children: ["image"],
          },
          image: {
            type: "Image",
            props: {
              src: "https://example.com/image.png",
              width: null,
              height: null,
              borderRadius: null,
              objectFit: null,
            },
            children: [],
          },
        },
      });
      expect(res.isError).toBe(true);
      expect(res.text).toContain("elements.image.type");
    } finally {
      await close();
    }
  });

  it.each(["svg", "png"] as const)(
    "rejects state-backed render nodes before fetching in %s output",
    async (format) => {
      const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("Unexpected image fetch"));
      const { call, close } = await connectImage({ format });
      try {
        for (const type of ["Text", "Heading"]) {
          const spec = imageSpec();
          const res = await call({
            ...spec,
            state: { payload: injectedImage },
            elements: {
              ...spec.elements,
              title: {
                type,
                props:
                  type === "Text"
                    ? {
                        ...spec.elements.title.props,
                        text: { $state: "/payload" },
                      }
                    : {
                        text: { $state: "/payload" },
                        level: null,
                        color: null,
                        align: null,
                        letterSpacing: null,
                        lineHeight: null,
                      },
                children: [],
              },
            },
          });
          expect(fetch).not.toHaveBeenCalled();
          expect(res.isError).toBe(true);
          expect(res.text).toContain(`Invalid resolved props for ${type}`);
          expect(res.text).toContain("text");
        }
      } finally {
        await close();
        fetch.mockRestore();
      }
    },
  );

  it("validates conditional results and every repeated custom component", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected image fetch"));
    const { call, close } = await connectImage({
      format: "svg",
      catalog: customCatalog,
      registry: { Badge },
    });
    try {
      const spec = customSpec();
      const repeated = {
        ...spec,
        state: { items: [{ label: "Safe" }, { label: injectedImage }] },
        elements: {
          ...spec.elements,
          frame: { ...spec.elements.frame, children: ["row"] },
          row: {
            type: "Box",
            props: emptyBoxProps,
            children: ["badge"],
            repeat: { statePath: "/items" },
          },
          badge: {
            ...spec.elements.badge,
            props: { label: { $item: "label" } },
          },
        },
      };
      // A valid first instance must not hide an invalid later instance.
      const result = await call(repeated);
      expect(fetch).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
      expect(result.text).toContain("Invalid resolved props for Badge");
      expect(result.text).toContain("label");

      const conditional = await call({
        ...spec,
        state: { payload: [injectedImage] },
        elements: {
          ...spec.elements,
          badge: {
            ...spec.elements.badge,
            props: {
              label: {
                $cond: true,
                $then: { $state: "/payload" },
                $else: "Safe",
              },
            },
          },
        },
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(conditional.isError).toBe(true);
      expect(conditional.text).toContain("Invalid resolved props for Badge");

      const valid = await call({
        ...repeated,
        state: { items: [{ label: "Safe" }] },
      });
      expect(valid.isError).toBe(false);
      expect(valid.text).toContain("<svg");
    } finally {
      await close();
      fetch.mockRestore();
    }
  });

  it("renders valid dynamic strings in text, headings, and nested repeats", async () => {
    const { call, close } = await connectImage({ format: "svg" });
    try {
      const spec = imageSpec();
      const res = await call({
        ...spec,
        state: {
          title: "Safe",
          groups: [{ items: [{ label: "First" }, { label: "Second" }] }],
        },
        elements: {
          ...spec.elements,
          frame: { ...spec.elements.frame, children: ["heading", "group"] },
          heading: {
            type: "Heading",
            props: {
              text: { $state: "/title" },
              level: null,
              color: null,
              align: null,
              letterSpacing: null,
              lineHeight: null,
            },
            children: [],
          },
          group: {
            type: "Box",
            props: emptyBoxProps,
            children: ["item"],
            repeat: { statePath: "/groups" },
          },
          item: {
            type: "Box",
            props: emptyBoxProps,
            children: ["title"],
            repeat: { statePath: { $item: "items" } },
          },
          title: {
            ...spec.elements.title,
            props: {
              ...spec.elements.title.props,
              text: { $template: "${label}" },
            },
          },
        },
      });
      expect(res.isError).toBe(false);
      expect(res.text).toContain("<svg");
    } finally {
      await close();
    }
  });

  it("enforces custom schema constraints after resolving expressions", async () => {
    const catalog = defineCatalog(imageSchema, {
      components: {
        ...standardComponentDefinitions,
        Badge: {
          props: z.object({ label: z.string().max(4) }),
          slots: [],
          description: "Short badge",
        },
      },
    });
    const render = vi.fn(Badge);
    const { call, close } = await connectImage({
      format: "svg",
      catalog,
      registry: { Badge: render },
    });
    try {
      const spec = customSpec();
      const res = await call({
        ...spec,
        state: { label: "Too long" },
        elements: {
          ...spec.elements,
          badge: {
            ...spec.elements.badge,
            props: { label: { $state: "/label" } },
          },
        },
      });
      expect(res.isError).toBe(true);
      expect(res.text).toContain("Invalid resolved props for Badge");
      expect(render).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });

  it("renders custom props with input transforms", async () => {
    const catalog = defineCatalog(imageSchema, {
      components: {
        ...standardComponentDefinitions,
        Badge: {
          props: z.object({ label: z.string().transform(Number) }),
          slots: [],
          description: "Numeric badge",
        },
      },
    });
    const render = vi.fn(({ element }) =>
      Badge({
        element: { props: { label: String(element.props.label) } },
      }),
    );
    const { call, close } = await connectImage({
      format: "svg",
      catalog,
      registry: { Badge: render },
    });
    try {
      const spec = customSpec();
      const result = await call({
        ...spec,
        elements: {
          ...spec.elements,
          badge: { ...spec.elements.badge, props: { label: "123" } },
        },
      });
      expect(result.isError, result.text).toBe(false);
      expect(result.text).toContain("<svg");
      expect(render.mock.calls[0]![0].element.props.label).toBe(123);
      const dynamic = await call({
        ...spec,
        state: { label: "456" },
        elements: {
          ...spec.elements,
          badge: {
            ...spec.elements.badge,
            props: { label: { $state: "/label" } },
          },
        },
      });
      expect(dynamic.isError, dynamic.text).toBe(false);
      expect(render.mock.calls[1]![0].element.props.label).toBe(456);
    } finally {
      await close();
    }
  });

  it("uses custom Frame coercions and transforms for image dimensions", async () => {
    const catalog = defineCatalog(imageSchema, {
      components: {
        ...standardComponentDefinitions,
        Frame: {
          ...standardComponentDefinitions.Frame,
          props: standardComponentDefinitions.Frame.props.extend({
            width: z.coerce.number(),
            height: z.string().transform(Number),
          }),
        },
      },
    });
    const { call, close } = await connectImage({ format: "svg", catalog });
    try {
      const spec = imageSpec();
      const withDimensions = (width: unknown, height: unknown) => ({
        ...spec,
        elements: {
          ...spec.elements,
          frame: {
            ...spec.elements.frame,
            props: { ...spec.elements.frame.props, width, height },
          },
        },
      });
      const valid = await call(withDimensions("400", "200"));
      expect(valid.isError, valid.text).toBe(false);
      expect(valid.text).toContain('width="400"');
      expect(valid.text).toContain('height="200"');
      const oversized = await call(withDimensions("5000", "200"));
      expect(oversized.isError).toBe(true);
      expect(oversized.text).toContain("2048");
    } finally {
      await close();
    }
  });

  it("rejects unknown props and bad prop types with a message", async () => {
    const { call, close } = await connectImage({ format: "svg" });
    try {
      const valid = imageSpec();
      const unknownProp = await call({
        ...valid,
        elements: {
          ...valid.elements,
          title: {
            ...valid.elements.title,
            props: { ...valid.elements.title.props, bogus: true },
          },
        },
      });
      expect(unknownProp.isError).toBe(true);
      expect(unknownProp.text).toContain("bogus");

      const badType = await call({
        ...valid,
        elements: {
          ...valid.elements,
          frame: {
            ...valid.elements.frame,
            props: { ...valid.elements.frame.props, width: "wide" },
          },
        },
      });
      expect(badType.isError).toBe(true);
      expect(badType.text.length).toBeGreaterThan(0);
    } finally {
      await close();
    }
  });
});
