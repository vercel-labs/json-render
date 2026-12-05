import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Catalog, Spec } from "@json-render/core";
import { formatSpecIssues, validateSpec } from "@json-render/core";
import {
  buildMcpSpecSchema,
  type BuiltCatalogSpecSchema,
} from "./spec-schema.js";
import type {
  CreateMcpAppOptions,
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
  const compiled = { built, description: buildToolDescription(built) };
  compiledTools.set(catalog, compiled);
  return compiled;
}

function buildToolDescription(built: BuiltCatalogSpecSchema): string {
  if (built.kind === "custom") {
    return "Render an interactive UI. Pass `spec`: a valid json-render spec conforming to `inputSchema`.";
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

type SpecEvaluation =
  | { status: "valid"; spec: unknown }
  | { status: "invalid"; message: string };

function formatZodIssues(error: unknown): string {
  const issues = (
    error as { issues?: { path?: PropertyKey[]; message: string }[] } | null
  )?.issues;
  if (!Array.isArray(issues) || issues.length === 0) return "Invalid spec.";
  return [
    "Invalid spec:",
    ...issues.map((i) => {
      const p = (i.path ?? []).map(String).join(".");
      return p ? `- spec.${p}: ${i.message}` : `- ${i.message}`;
    }),
  ].join("\n");
}

function evaluateToolSpec(
  catalog: Catalog,
  built: BuiltCatalogSpecSchema,
  rawSpec: unknown,
): SpecEvaluation {
  if (built.kind === "custom") {
    const result = catalog.validate(rawSpec);
    return result.success
      ? { status: "valid", spec: result.data }
      : { status: "invalid", message: formatZodIssues(result.error) };
  }
  const parsed = built.schema.safeParse(rawSpec);
  if (!parsed.success) {
    return { status: "invalid", message: formatZodIssues(parsed.error) };
  }
  const structural = validateSpec(parsed.data as Spec);
  if (!structural.valid) {
    return { status: "invalid", message: formatSpecIssues(structural.issues) };
  }
  return { status: "valid", spec: parsed.data };
}

async function getExtApps() {
  return import("@modelcontextprotocol/ext-apps/server");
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

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (registerAppTool as any)(
    server,
    name,
    {
      title,
      description: description ?? compiled.description,
      inputSchema: { spec: compiled.built.schema },
      _meta: { ui: { resourceUri } },
    },
    async (args: { spec?: unknown }) => {
      const outcome = evaluateToolSpec(catalog, compiled.built, args.spec);
      return outcome.status === "invalid"
        ? {
            isError: true,
            content: [{ type: "text" as const, text: outcome.message }],
          }
        : {
            content: [
              { type: "text" as const, text: JSON.stringify(outcome.spec) },
            ],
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

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (registerAppResource as any)(
    server,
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

/**
 * Create a fully-configured MCP server that serves a json-render catalog
 * as an MCP App.
 */
export async function createMcpApp(
  options: CreateMcpAppOptions,
): Promise<McpServer> {
  const { name, version, catalog, html, tool } = options;
  const toolName = tool?.name ?? "render-ui";
  const toolTitle = tool?.title ?? "Render UI";
  const resourceUri = `ui://${toolName}/view.html`;
  const server = new McpServer({ name, version });

  await registerJsonRenderTool(server, {
    catalog,
    name: toolName,
    title: toolTitle,
    description: tool?.description,
    resourceUri,
  });
  await registerJsonRenderResource(server, { resourceUri, html });

  return server;
}
