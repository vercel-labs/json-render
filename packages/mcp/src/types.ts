import type { Catalog } from "@json-render/core";

/** Font data accepted by the image renderer. */
export interface ImageFont {
  data: ArrayBuffer | Buffer;
  name: string;
  weight?: 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900;
  style?: "normal" | "italic";
  lang?: string;
}

/** Output format for the image tool. */
export type ImageToolFormat = "png" | "svg";

/** Options shared by the image tool and the image app mode. */
export interface McpImageOptions {
  /** Font data for rendering text. */
  fonts: ImageFont[];
  /** Image catalog. Defaults to the standard image catalog. */
  catalog?: Catalog;
  /** Custom image component registry. Defaults to the standard components. */
  registry?: Record<string, unknown>;
  /** Output format. Defaults to `"png"`. */
  format?: ImageToolFormat;
  /** Override the image width. */
  width?: number;
  /** Override the image height. */
  height?: number;
  /** Tool name, title, and description overrides. */
  tool?: McpToolOptions;
}

/** Explicit view configuration for an MCP app server. */
export type McpAppMode =
  | {
      kind: "ui";
      catalog: Catalog;
      html: string;
      tool?: McpToolOptions;
    }
  | {
      kind: "image";
      image: McpImageOptions;
    }
  | {
      kind: "ui+image";
      catalog: Catalog;
      html: string;
      tool?: McpToolOptions;
      image: McpImageOptions;
    };

/** Legacy options for an MCP App server with a single UI tool. */
export interface CreateMcpAppOptions {
  /** Display name for the MCP server shown in client UIs. */
  name: string;
  /** Semantic version of the MCP server. */
  version: string;
  /** The json-render catalog defining available components and actions. */
  catalog: Catalog;
  /**
   * Pre-built HTML string for the UI resource.
   * Generate this with `buildAppHtml` from `@json-render/mcp/app` or
   * provide your own self-contained HTML page.
   */
  html: string;
  /** Optional UI tool configuration overrides. */
  tool?: McpToolOptions;
}

/** Options for an MCP App server with explicit ui, image, or ui+image modes. */
export interface CreateMcpAppModeOptions {
  /** Display name for the MCP server shown in client UIs. */
  name: string;
  /** Semantic version of the MCP server. */
  version: string;
  /** The tools and views this server exposes. */
  mode: McpAppMode;
}

/**
 * Options for configuring the MCP tool that renders json-render specs.
 */
export interface McpToolOptions {
  /** Tool name exposed to the LLM. Defaults to `"render-ui"` or `"render-image"`. */
  name?: string;
  /** Human-readable title. Defaults to `"Render UI"` or `"Render Image"`. */
  title?: string;
  /** Tool description shown to the LLM. When omitted, a concise description is
   *  generated from the catalog. */
  description?: string;
}

/**
 * Options for registering the MCP App tool.
 */
export interface RegisterToolOptions {
  /** The json-render catalog. */
  catalog: Catalog;
  /** Tool name. */
  name: string;
  /** Tool title. */
  title: string;
  /** Tool description. When omitted, a concise description is generated from
   *  the catalog. */
  description?: string;
  /** The `ui://` resource URI this tool's view is served from. */
  resourceUri: string;
}

/**
 * Options for registering the MCP App UI resource.
 */
export interface RegisterResourceOptions {
  /** The `ui://` resource URI. */
  resourceUri: string;
  /** Self-contained HTML string for the view. */
  html: string;
}
