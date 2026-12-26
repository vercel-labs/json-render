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

const injectedImage = {
  type: "img",
  props: { src: "http://127.0.0.1:12345/private.png", width: 10, height: 10 },
};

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
        },
        children: ["title"],
      },
      title: {
        type: "Text",
        props: {
          text: "Hello",
          fontSize: 24,
          color: "#111111",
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

  it("accepts a JSON-stringified spec and validates resolved props", async () => {
    const { call, close } = await connectImage({ format: "svg" });
    try {
      const spec = imageSpec();
      const valid = await call(
        JSON.stringify({
          ...spec,
          state: { title: "Hello" },
          elements: {
            ...spec.elements,
            title: {
              ...spec.elements.title,
              props: { text: { $state: "/title" } },
            },
          },
        }),
      );
      expect(valid.isError, valid.text).toBe(false);
      expect(valid.text.trimStart().startsWith("<svg")).toBe(true);

      const invalid = await call(
        JSON.stringify({
          ...spec,
          state: { payload: injectedImage },
          elements: {
            ...spec.elements,
            title: {
              ...spec.elements.title,
              props: { text: { $state: "/payload" } },
            },
          },
        }),
      );
      expect(invalid.isError).toBe(true);
      expect(invalid.text).toContain("Invalid resolved props for Text");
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
            props: { src: "https://example.com/image.png" },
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
      try {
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
                  props: { text: { $state: "/payload" } },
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
        }
      } finally {
        fetch.mockRestore();
      }
    },
  );

  it("rejects an invalid later repeat instance", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected image fetch"));
    const render = vi.fn(Badge);
    try {
      const { call, close } = await connectImage({
        format: "svg",
        catalog: customCatalog,
        registry: { Badge: render },
      });
      try {
        const spec = customSpec();
        const res = await call({
          ...spec,
          state: { items: [{ label: "Safe" }, { label: injectedImage }] },
          elements: {
            ...spec.elements,
            frame: { ...spec.elements.frame, children: ["row"] },
            row: {
              type: "Box",
              props: {},
              children: ["badge"],
              repeat: { statePath: "/items" },
            },
            badge: {
              ...spec.elements.badge,
              props: { label: { $item: "label" } },
            },
          },
        });
        expect(fetch).not.toHaveBeenCalled();
        expect(render).not.toHaveBeenCalled();
        expect(res.isError).toBe(true);
        expect(res.text).toContain("Invalid resolved props for Badge");
        expect(res.text).toContain("label");
      } finally {
        await close();
      }
    } finally {
      fetch.mockRestore();
    }
  });

  it("renders valid repeat instances with resolved labels", async () => {
    const labels: string[] = [];
    const { call, close } = await connectImage({
      format: "svg",
      catalog: customCatalog,
      registry: {
        Badge: ({ element }: { element: { props: { label: string } } }) => {
          labels.push(element.props.label);
          return Badge({ element });
        },
      },
    });
    try {
      const spec = customSpec();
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
            props: { text: { $state: "/title" } },
            children: [],
          },
          group: {
            type: "Box",
            props: {},
            children: ["item"],
            repeat: { statePath: "/groups" },
          },
          item: {
            type: "Box",
            props: {},
            children: ["badge"],
            repeat: { statePath: { $item: "items" } },
          },
          badge: {
            ...spec.elements.badge,
            props: { label: { $item: "label" } },
          },
        },
      });
      expect(res.isError, res.text).toBe(false);
      expect(res.text).toContain("<svg");
      expect(labels).toEqual(["First", "Second"]);
    } finally {
      await close();
    }
  });

  it("accepts omitted nullable props and enforces resolved schema constraints", async () => {
    const catalog = defineCatalog(imageSchema, {
      components: {
        ...standardComponentDefinitions,
        Badge: {
          props: z.object({
            label: z.string().max(4),
            tone: z.string().nullable(),
            tags: z
              .record(z.string(), z.object({ note: z.string().nullable() }))
              .optional(),
            pair: z
              .tuple([z.object({ hint: z.string().nullable() })])
              .optional(),
          }),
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
      const valid = await call({
        ...spec,
        elements: {
          ...spec.elements,
          badge: {
            ...spec.elements.badge,
            props: { label: "Safe", tags: { a: {} }, pair: [{}] },
          },
        },
      });
      expect(valid.isError, valid.text).toBe(false);
      expect(render.mock.calls[0]![0].element.props).toMatchObject({
        label: "Safe",
        tone: null,
        tags: { a: { note: null } },
        pair: [{ hint: null }],
      });

      const invalid = await call({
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
      expect(invalid.isError).toBe(true);
      expect(invalid.text).toContain("Invalid resolved props for Badge");
      expect(render).toHaveBeenCalledTimes(1);
    } finally {
      await close();
    }
  });

  it("runs sync, async, preprocess, and piped transforms once after resolution and skips hidden elements", async () => {
    const parseCount = vi.fn((value: string) => Number(value));
    const upperLabel = vi.fn(async (value: string) => value.toUpperCase());
    const preprocessSize = vi.fn((value: unknown) => Number(value));
    const pipedTag = vi.fn((value: string) => `tag:${value}`);
    const transformMeta = vi.fn(
      (value: {
        tag: string;
        note: string | null;
        optionalNote?: string | null;
      }) => value,
    );
    const catalog = defineCatalog(imageSchema, {
      components: {
        ...standardComponentDefinitions,
        Badge: {
          props: z.object({
            count: z.string().transform(parseCount),
            label: z.string().transform(upperLabel),
            size: z.preprocess(preprocessSize, z.number()),
            meta: z
              .object({
                tag: z.string(),
                note: z.string().nullable(),
                optionalNote: z.string().nullable().optional(),
              })
              .pipe(
                z.object({
                  tag: z.string().transform(pipedTag),
                  note: z.string().nullable(),
                  optionalNote: z.string().nullable().optional(),
                }),
              )
              .transform(transformMeta),
          }),
          slots: [],
          description: "Transformed badge",
        },
      },
    });
    const render = vi.fn(
      ({ element }: { element: { props: { count: number; label: string } } }) =>
        Badge({
          element: {
            props: {
              label: `${element.props.label}:${element.props.count}`,
            },
          },
        }),
    );
    const { call, close } = await connectImage({
      format: "svg",
      catalog,
      registry: { Badge: render },
    });
    try {
      const spec = customSpec();
      const literal = await call({
        ...spec,
        elements: {
          ...spec.elements,
          badge: {
            ...spec.elements.badge,
            props: {
              count: "123",
              label: "hi",
              size: "12",
              meta: { tag: "a" },
            },
          },
        },
      });
      expect(literal.isError, literal.text).toBe(false);
      expect(parseCount).toHaveBeenCalledTimes(1);
      expect(upperLabel).toHaveBeenCalledTimes(1);
      expect(preprocessSize).toHaveBeenCalledTimes(1);
      expect(pipedTag).toHaveBeenCalledTimes(1);
      expect(transformMeta).toHaveBeenCalledTimes(1);
      expect(render.mock.calls[0]![0].element.props).toEqual({
        count: 123,
        label: "HI",
        size: 12,
        meta: { tag: "tag:a", note: null, optionalNote: undefined },
      });

      const dynamic = await call({
        ...spec,
        state: { count: "456", label: "ok", size: "16", tag: "b" },
        elements: {
          ...spec.elements,
          badge: {
            ...spec.elements.badge,
            props: {
              count: { $state: "/count" },
              label: { $state: "/label" },
              size: { $state: "/size" },
              meta: { tag: { $state: "/tag" } },
            },
          },
        },
      });
      expect(dynamic.isError, dynamic.text).toBe(false);
      expect(parseCount).toHaveBeenCalledTimes(2);
      expect(upperLabel).toHaveBeenCalledTimes(2);
      expect(preprocessSize).toHaveBeenCalledTimes(2);
      expect(pipedTag).toHaveBeenCalledTimes(2);
      expect(transformMeta).toHaveBeenCalledTimes(2);
      expect(render.mock.calls[1]![0].element.props).toEqual({
        count: 456,
        label: "OK",
        size: 16,
        meta: { tag: "tag:b", note: null, optionalNote: undefined },
      });

      const hidden = await call({
        ...spec,
        elements: {
          ...spec.elements,
          badge: {
            ...spec.elements.badge,
            visible: false,
            props: {
              count: "789",
              label: "skip",
              size: "20",
              meta: { tag: "c" },
            },
          },
        },
      });
      expect(hidden.isError, hidden.text).toBe(false);
      expect(parseCount).toHaveBeenCalledTimes(2);
      expect(upperLabel).toHaveBeenCalledTimes(2);
      expect(preprocessSize).toHaveBeenCalledTimes(2);
      expect(pipedTag).toHaveBeenCalledTimes(2);
      expect(transformMeta).toHaveBeenCalledTimes(2);
      expect(render).toHaveBeenCalledTimes(2);
    } finally {
      await close();
    }
  });

  it("uses custom Frame coercions and transforms once for image dimensions", async () => {
    const parseHeight = vi.fn(async (value: string) => Number(value));
    const catalog = defineCatalog(imageSchema, {
      components: {
        ...standardComponentDefinitions,
        Frame: {
          ...standardComponentDefinitions.Frame,
          props: standardComponentDefinitions.Frame.props.extend({
            width: z.coerce.number(),
            height: z.string().transform(parseHeight),
          }),
        },
      },
    });
    const { call, close } = await connectImage({ format: "svg", catalog });
    try {
      const spec = imageSpec();
      const withDimensions = (
        width: unknown,
        height: unknown,
        visible?: boolean,
      ) => ({
        ...spec,
        elements: {
          ...spec.elements,
          frame: {
            ...spec.elements.frame,
            ...(visible !== undefined ? { visible } : {}),
            props: { ...spec.elements.frame.props, width, height },
          },
        },
      });
      const valid = await call(withDimensions("400", "200"));
      expect(valid.isError, valid.text).toBe(false);
      expect(valid.text).toContain('width="400"');
      expect(valid.text).toContain('height="200"');
      expect(parseHeight).toHaveBeenCalledTimes(1);

      const hiddenRoot = await call(withDimensions("400", "200", false));
      expect(hiddenRoot.isError, hiddenRoot.text).toBe(false);
      expect(parseHeight).toHaveBeenCalledTimes(1);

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
      expect(badType.text).toContain("expected number");
    } finally {
      await close();
    }
  });
});
