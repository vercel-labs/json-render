import { McpServer } from "@modelcontextprotocol/server";
import type { Catalog } from "@json-render/core";
import {
  buildMcpSpecSchema,
  type BuiltCatalogSpecSchema,
} from "./spec-schema.js";
import { createSpecInputSchema, evaluateSpec } from "./spec-tool.js";
import type {
  CreateMcpAppModeOptions,
  CreateMcpAppOptions,
  McpAppMode,
  McpImageOptions,
  McpToolOptions,
  RegisterToolOptions,
  RegisterResourceOptions,
} from "./types.js";

interface CompiledTool {
  built: BuiltCatalogSpecSchema;
  description: string;
}

const compiledTools = new WeakMap<Catalog, CompiledTool>();

function compileCatalogTool(catalog: Catalog): CompiledTool {
  const cached = compiledTools.get(catalog);
  if (cached) return cached;
  const built = buildMcpSpecSchema(catalog);
  const compiled = {
    built,
    description: buildToolDescription(catalog, built),
  };
  compiledTools.set(catalog, compiled);
  return compiled;
}

function buildToolDescription(
  catalog: Catalog,
  built: BuiltCatalogSpecSchema,
): string {
  if (built.kind === "custom") {
    return `Render an interactive UI. The spec argument must be a json-render spec conforming to the catalog.\n\n${catalog.prompt()}`;
  }
  const parts = [
    "`spec` is a flat UI tree `{ root, elements, state? }`. `root` is the root key in `elements`; every key in `children` or `slots` must exist in `elements`. Use only components, props, and actions from `inputSchema`.",
    "State: provide top-level `state` with realistic data whenever props read state or `repeat` iterates arrays.",
    'Dynamic props: `{"$state":"/path"}` reads state; `{"$bindState":"/path"}` two-way binds inputs; `{"$item":"field"}`, `{"$index":true}`, `{"$bindItem":"field"}` read/bind in `repeat`; `{"$template":"...${/path}"}` interpolates; `{"$cond":<cond>,"$then":<v1>,"$else":<v2>}` branches.' +
      (built.hasFunctions
        ? ' `{"$computed":"fn","args":{...}}` calls a function.'
        : ""),
    'Repeat: top-level `repeat` (`{"statePath":"/items","key":"id"}`) on a container (never in `props`) repeats `children` per item; nested repeats use `{"statePath":{"$item":"field"}}`.',
    'Visibility: top-level `visible` (never in `props`) accepts `true`/`false`, `{"$state":"/path","eq":...}`, `$item`, `$index`, `$value`, comparison ops (`eq`/`neq`/`gt`/`gte`/`lt`/`lte`, optional `"not":true`), an array (AND), or `{"$and":[...]}`/`{"$or":[...]}`.',
  ];
  if (built.supportsSlots) {
    parts.push(
      "Slots: `children` is the default slot; top-level `slots` fills named slots.",
    );
  }
  if (built.supportsActions) {
    const list = built.actionNames.length
      ? ` Available actions: ${built.actionNames.join(", ")}.`
      : "";
    parts.push(
      `Events: top-level \`on\` maps component events to action binding(s); top-level \`watch\` maps state paths to bindings on change.${list}`,
    );
  }
  return parts.join("\n\n");
}

async function getExtApps() {
  return import("@modelcontextprotocol/ext-apps/server");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function summarizeSpec(spec: unknown): string {
  if (
    isRecord(spec) &&
    typeof spec.root === "string" &&
    isRecord(spec.elements)
  ) {
    const count = Object.keys(spec.elements).length;
    return `Rendered UI (${count} ${count === 1 ? "element" : "elements"}).`;
  }
  return "Rendered UI.";
}

/**
 * Register a json-render tool on an existing MCP server.
 *
 * Builds the tool input schema from the catalog and returns `isError: true`
 * when schema or structural spec validation fails.
 */
export async function registerJsonRenderTool(
  server: McpServer,
  options: RegisterToolOptions,
): Promise<void> {
  const { catalog, name, title, description, resourceUri } = options;
  const compiled = compileCatalogTool(catalog);
  const { registerAppTool } = await getExtApps();

  registerAppTool(
    server,
    name,
    {
      title,
      description: description ?? compiled.description,
      inputSchema: createSpecInputSchema(compiled.built),
      _meta: { ui: { resourceUri } },
    },
    async (args: { spec?: unknown }) => {
      const outcome = evaluateSpec(compiled.built, args.spec);
      return outcome.status === "invalid"
        ? {
            isError: true,
            content: [{ type: "text" as const, text: outcome.message }],
          }
        : {
            content: [
              { type: "text" as const, text: summarizeSpec(outcome.spec) },
            ],
            structuredContent: { spec: outcome.spec },
          };
    },
  );
}

/**
 * Register a json-render UI resource on an existing MCP server.
 */
export async function registerJsonRenderResource(
  server: McpServer,
  options: RegisterResourceOptions,
): Promise<void> {
  const { resourceUri, html } = options;
  const { registerAppResource, RESOURCE_MIME_TYPE: mimeType } =
    await getExtApps();

  registerAppResource(
    server as unknown as Parameters<typeof registerAppResource>[0],
    resourceUri,
    resourceUri,
    { mimeType },
    async () => ({
      contents: [
        {
          uri: resourceUri,
          mimeType,
          text: html,
          _meta: {
            ui: {
              csp: {
                resourceDomains: ["https:"],
                connectDomains: ["https:"],
              },
            },
          },
        },
      ],
    }),
  );
}

interface UiMode {
  catalog: Catalog;
  html: string;
  tool?: McpToolOptions;
}

async function registerUiMode(server: McpServer, mode: UiMode): Promise<void> {
  const toolName = mode.tool?.name ?? "render-ui";
  const toolTitle = mode.tool?.title ?? "Render UI";
  const resourceUri = `ui://${toolName}/view.html`;

  await registerJsonRenderTool(server, {
    catalog: mode.catalog,
    name: toolName,
    title: toolTitle,
    description: mode.tool?.description,
    resourceUri,
  });
  await registerJsonRenderResource(server, {
    resourceUri,
    html: mode.html,
  });
}

async function registerImageMode(
  server: McpServer,
  image: McpImageOptions,
): Promise<void> {
  const { registerJsonRenderImageTool } = await import("./image.js");
  await registerJsonRenderImageTool(server, image);
}

type McpAppOptions = CreateMcpAppOptions | CreateMcpAppModeOptions;

function resolveMode(options: McpAppOptions): McpAppMode {
  if ("mode" in options) {
    if ("catalog" in options || "html" in options || "tool" in options) {
      throw new Error(
        "Pass either mode or the catalog/html shorthand, not both.",
      );
    }
    return options.mode;
  }
  return {
    kind: "ui",
    catalog: options.catalog,
    html: options.html,
    tool: options.tool,
  };
}

/**
 * Create a fully-configured MCP server that serves a json-render catalog
 * as an MCP App.
 *
 * Pass `mode` to choose which tools are registered, or use the legacy
 * `catalog`/`html` shorthand for a single UI tool.
 */
export async function createMcpApp(options: McpAppOptions): Promise<McpServer> {
  const { name, version } = options;
  const mode = resolveMode(options);
  const server = new McpServer({ name, version });

  switch (mode.kind) {
    case "ui":
      await registerUiMode(server, mode);
      break;
    case "image":
      await registerImageMode(server, mode.image);
      break;
    case "ui+image":
      await registerUiMode(server, mode);
      await registerImageMode(server, mode.image);
      break;
  }

  return server;
}
