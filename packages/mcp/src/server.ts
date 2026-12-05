import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  buildSpecZodSchema,
  formatSpecIssues,
  validateSpec,
  type BuiltCatalogSpecSchema,
  type Catalog,
  type Spec,
} from "@json-render/core";
import type {
  CreateMcpAppOptions,
  RegisterToolOptions,
  RegisterResourceOptions,
} from "./types.js";

/**
 * Dynamically import the ext-apps server helpers to avoid CJS/ESM type
 * mismatches at compile time while still getting the proper runtime
 * `_meta.ui` normalization that hosts require.
 */
async function getExtApps() {
  const mod = await import("@modelcontextprotocol/ext-apps/server");
  return mod;
}

interface CompiledCatalogTool {
  built: BuiltCatalogSpecSchema;
  defaultDescription: string;
}

type SpecEvaluation =
  | { status: "valid"; spec: unknown }
  | { status: "invalid"; message: string };

const compiledCatalogTools = new WeakMap<Catalog, CompiledCatalogTool>();

function getCompiledCatalogTool(catalog: Catalog): CompiledCatalogTool {
  const cached = compiledCatalogTools.get(catalog);
  if (cached) {
    return cached;
  }

  const built = buildSpecZodSchema(catalog, { namedDefs: true });
  const compiled = {
    built,
    defaultDescription: buildMcpToolDescription(built),
  };
  compiledCatalogTools.set(catalog, compiled);
  return compiled;
}

interface ZodIssueLike {
  readonly path: readonly PropertyKey[];
  readonly message: string;
}

interface ZodErrorLike {
  readonly issues: readonly ZodIssueLike[];
}

function formatZodIssues(error: ZodErrorLike): string {
  const lines = error.issues.map((issue) => {
    const path =
      issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
    return `- ${path}: ${issue.message}`;
  });
  return `The provided spec is invalid:\n${lines.join("\n")}`;
}

function evaluateToolSpec(
  catalog: Catalog,
  built: BuiltCatalogSpecSchema,
  rawSpec: unknown,
): SpecEvaluation {
  if (built.kind === "custom") {
    const validation = catalog.validate(rawSpec);
    if (!validation.success) {
      return {
        status: "invalid",
        message: validation.error
          ? formatZodIssues(validation.error)
          : "The provided spec is invalid.",
      };
    }
    return { status: "valid", spec: validation.data };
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

function buildMcpToolDescription(built: BuiltCatalogSpecSchema): string {
  if (built.kind === "custom") {
    return "Render an interactive UI. Pass a json-render spec as `spec`; its shape must match this tool's `inputSchema`.";
  }

  const { supportsSlots, supportsActions, hasFunctions } = built.structure;

  const expressionGuidance =
    'Props and action params accept dynamic expressions: {"$state":"/path"} reads state, {"$bindState":"/path"} two-way binds an input, {"$item":"field"} and {"$index":true} read the current repeat item, {"$bindItem":"field"} binds an item field, {"$template":"Hi ${/name}"} interpolates, {"$cond":<condition>,"$then":<value>,"$else":<value>} chooses a value' +
    (hasFunctions
      ? ', and {"$computed":"name","args":{...}} calls a registered function'
      : "") +
    ".";

  const parts = [
    "Render an interactive UI from a json-render spec. Pass the UI as `spec`.",
    "`elements` is a flat map of element keys. Each entry has `type` (a catalog component), `props` (matching that component's schema), and `children` (keys of nested elements). Every referenced key must exist. Unknown components or props are rejected. `state` is optional initial state.",
    expressionGuidance,
    'An element may set `repeat`: {"statePath":"/items","key":"id"} renders its children once per array item.',
    'An element may set `visible` with one of {"$state":"/path"}, {"$item":"field"}, {"$index":true}, or {"$value":<expression>}, plus optional eq, neq, gt, gte, lt, or lte; {"not":true} inverts it, an array of conditions is ANDed, and {"$and":[...]} / {"$or":[...]} combine conditions.',
  ];

  if (supportsSlots) {
    parts.push(
      'Use `slots`: {"slotName":["key"]} for components with named slots; every key must exist in `elements`.',
    );
  }

  if (supportsActions) {
    const listed: string[] = [];
    let listedLength = 0;
    for (const actionName of built.actionNames) {
      if (listed.length >= 16 || listedLength + actionName.length > 400) {
        break;
      }
      listed.push(actionName);
      listedLength += actionName.length + 2;
    }
    const suffix = listed.length < built.actionNames.length ? ", ..." : "";
    const actionList =
      listed.length > 0 ? ` Actions: ${listed.join(", ")}${suffix}.` : "";
    parts.push(
      `Bind events on the element, not in props: "on":{"press":{"action":"<name>","params":{...}}}. Use an array to run multiple bindings; "confirm", "onSuccess", and "onError" are supported, and "watch" maps state paths to bindings.${actionList}`,
    );
  }

  parts.push("Return only the spec JSON.");

  return parts.join("\n\n");
}

/**
 * Register a json-render tool on an existing MCP server.
 *
 * Uses `registerAppTool` from `@modelcontextprotocol/ext-apps/server`
 * so that MCP Apps-capable hosts (Claude, VS Code, Cursor, ChatGPT)
 * see the `_meta.ui.resourceUri` in the tool listing and know to
 * fetch and render the `ui://` resource as an interactive iframe.
 *
 * The tool accepts a json-render spec as input and returns it as text
 * content, which the iframe receives via `ontoolresult`.
 */
export async function registerJsonRenderTool(
  server: McpServer,
  options: RegisterToolOptions,
): Promise<void> {
  const { catalog, name, title, description, resourceUri } = options;
  const { registerAppTool } = await getExtApps();
  const compiled = getCompiledCatalogTool(catalog);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (registerAppTool as any)(
    server,
    name,
    {
      title,
      description: description ?? compiled.defaultDescription,
      inputSchema: { spec: compiled.built.schema },
      _meta: { ui: { resourceUri } },
    },
    async (args: { spec?: unknown }) => {
      const outcome = evaluateToolSpec(catalog, compiled.built, args.spec);

      if (outcome.status === "invalid") {
        return {
          isError: true,
          content: [{ type: "text" as const, text: outcome.message }],
        };
      }

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(outcome.spec),
          },
        ],
      };
    },
  );
}

/**
 * Register a json-render UI resource on an existing MCP server.
 *
 * The resource serves the self-contained HTML page that renders
 * json-render specs received from tool results.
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
 *
 * This is the main entry point for most users. It creates an `McpServer`,
 * registers the render tool and UI resource, and returns the server
 * ready for transport connection.
 *
 * @example
 * ```ts
 * import { createMcpApp } from "@json-render/mcp";
 *
 * const server = await createMcpApp({
 *   name: "My Dashboard",
 *   version: "1.0.0",
 *   catalog: myCatalog,
 *   html: myBundledHtml,
 * });
 *
 * // Connect via stdio
 * import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
 * await server.connect(new StdioServerTransport());
 * ```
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
