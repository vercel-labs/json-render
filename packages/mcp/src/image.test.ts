import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { describe, expect, it } from "vitest";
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

  it("accepts a JSON-stringified spec", async () => {
    const { call, close } = await connectImage({ format: "svg" });
    try {
      const res = await call(JSON.stringify(imageSpec()));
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
