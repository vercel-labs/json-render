import { createElement } from "react";
import {
  McpServer,
  type StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  defineCatalog,
  resolveElementProps,
  type Catalog,
  type Spec,
} from "@json-render/core";
import { schema as imageSchema } from "@json-render/image/server";
import { standardComponentDefinitions } from "@json-render/image/catalog";
import { standardComponents } from "@json-render/image";
import {
  renderToPng,
  renderToSvg,
  type RenderOptions,
} from "@json-render/image/render";
import {
  buildMcpSpecSchema,
  type BuiltCatalogSpecSchema,
} from "./spec-schema.js";
import { evaluateSpec } from "./spec-tool.js";
import type { ImageToolFormat, McpImageOptions } from "./types.js";

const fetchFreeComponents = Object.fromEntries(
  Object.entries(standardComponentDefinitions).filter(
    ([name]) => name !== "Image",
  ),
) as Omit<typeof standardComponentDefinitions, "Image">;

const fetchFreeSchema = {
  ...imageSchema,
  defaultRules: imageSchema.defaultRules?.filter(
    (rule) => !rule.startsWith("Image src must"),
  ),
};

/** Standard image catalog used by the tool, excluding the remote-fetching Image component. */
export const standardImageCatalog = defineCatalog(fetchFreeSchema, {
  components: fetchFreeComponents,
});

const MAX_IMAGE_DIMENSION = 2048;
const MAX_IMAGE_PIXELS = MAX_IMAGE_DIMENSION * MAX_IMAGE_DIMENSION;

const compiledCatalogs = new WeakMap<Catalog, BuiltCatalogSpecSchema>();

function getCompiledCatalog(catalog: Catalog): BuiltCatalogSpecSchema {
  const cached = compiledCatalogs.get(catalog);
  if (cached) return cached;
  const built = buildMcpSpecSchema(catalog);
  compiledCatalogs.set(catalog, built);
  return built;
}

function validateRegistry(
  catalog: Catalog,
  registry?: Record<string, unknown>,
): void {
  const components =
    (catalog.data as { components?: Record<string, unknown> } | undefined)
      ?.components ?? {};
  const available = new Set([
    ...Object.keys(standardComponents),
    ...Object.keys(registry ?? {}),
  ]);
  const missing = Object.keys(components).filter(
    (name) => !available.has(name),
  );
  if (missing.length > 0) {
    throw new Error(
      `Missing registry entries for image components: ${missing.join(", ")}.`,
    );
  }
  const invalid = Object.entries(registry ?? {})
    .filter(
      ([, value]) =>
        typeof value !== "function" &&
        (typeof value !== "object" || value === null),
    )
    .map(([name]) => name);
  if (invalid.length > 0) {
    throw new Error(`Invalid registry entries: ${invalid.join(", ")}.`);
  }
}

/** Validate after the renderer resolves expressions, in every repeat scope. */
function buildValidatedRegistry(
  catalog: Catalog,
  registry: McpImageOptions["registry"],
): NonNullable<RenderOptions["registry"]> {
  const components =
    (catalog.data as { components?: Record<string, { props?: z.ZodType }> })
      .components ?? {};
  const available = {
    ...standardComponents,
    ...(registry as RenderOptions["registry"]),
  };

  return Object.fromEntries(
    Object.entries(components).map(([name, definition]) => {
      const Component = available[name]!;
      const schema = definition.props ?? z.strictObject({});
      const ValidatedComponent: NonNullable<
        RenderOptions["registry"]
      >[string] = ({ element, ...rest }) => {
        const result = schema.safeParse(element.props);
        if (!result.success) {
          const issues = result.error.issues
            .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
            .join("; ");
          throw new Error(`Invalid resolved props for ${name}: ${issues}`);
        }
        return createElement(Component, {
          ...rest,
          element: { ...element, props: result.data },
        });
      };
      return [name, ValidatedComponent];
    }),
  );
}

function resolveDimensions(
  spec: Spec,
  options: McpImageOptions,
  catalog: Catalog,
): { width: number; height: number } {
  const root = spec.elements[spec.root];
  const resolvedProps = resolveElementProps(
    (root?.props as Record<string, unknown> | undefined) ?? {},
    { stateModel: { ...spec.state } },
  );
  const components = (
    catalog.data as { components?: Record<string, { props?: z.ZodType }> }
  ).components;
  const rootSchema = root && components?.[root.type]?.props;
  const props = rootSchema
    ? (rootSchema.parse(resolvedProps) as Record<string, unknown>)
    : resolvedProps;
  return {
    width: options.width ?? (props.width as number) ?? 1200,
    height: options.height ?? (props.height as number) ?? 630,
  };
}

function validateDimensions(dimensions: {
  width: number;
  height: number;
}): string | null {
  for (const [name, value] of Object.entries(dimensions)) {
    if (!Number.isInteger(value) || value < 1 || value > MAX_IMAGE_DIMENSION) {
      return `Image ${name} must be an integer between 1 and ${MAX_IMAGE_DIMENSION}. Got ${String(value)}.`;
    }
  }
  if (dimensions.width * dimensions.height > MAX_IMAGE_PIXELS) {
    return `Image area must not exceed ${MAX_IMAGE_PIXELS} pixels.`;
  }
  return null;
}

function buildDescription(catalog: Catalog, format: ImageToolFormat): string {
  return [
    `Render a json-render image spec to ${format === "svg" ? "an SVG string" : "a PNG image"}.`,
    "`spec` is a flat image tree `{ root, elements, state? }`. `root` must name the root element in `elements`, and every child key must exist in `elements`.",
    catalog.prompt(),
  ].join("\n\n");
}

/**
 * Register a json-render image tool on an existing MCP server.
 *
 * The tool validates specs against the image catalog, then returns either a
 * PNG image content block or an SVG text block.
 */
export async function registerJsonRenderImageTool(
  server: McpServer,
  options: McpImageOptions,
): Promise<void> {
  const {
    fonts,
    catalog = standardImageCatalog,
    registry,
    format = "png",
    width,
    height,
    tool,
  } = options;
  validateRegistry(catalog, registry);
  const validatedRegistry = buildValidatedRegistry(catalog, registry);
  const compiled = getCompiledCatalog(catalog);
  const inputSchema = z.object({ spec: compiled.schema });
  const preservedInputSchema: StandardSchemaWithJSON<
    unknown,
    { spec: unknown }
  > = {
    "~standard": {
      version: 1 as const,
      vendor: "json-render",
      // Keep original prop inputs for parsing after expression resolution.
      async validate(value: unknown) {
        const result = await inputSchema.safeParseAsync(value);
        return result.success
          ? { value: value as { spec: unknown } }
          : { issues: result.error.issues };
      },
      jsonSchema: {
        input: () => z.toJSONSchema(inputSchema, { io: "input" }),
        output: () => z.toJSONSchema(inputSchema, { io: "input" }),
      },
    },
  };
  const name = tool?.name ?? "render-image";
  const title = tool?.title ?? "Render Image";

  server.registerTool(
    name,
    {
      title,
      description: tool?.description ?? buildDescription(catalog, format),
      inputSchema: preservedInputSchema,
    },
    async (args: { spec?: unknown }) => {
      const outcome = evaluateSpec(compiled, args.spec);
      if (outcome.status === "invalid") {
        return {
          isError: true,
          content: [{ type: "text" as const, text: outcome.message }],
        };
      }

      try {
        const spec = outcome.spec as Spec;
        const dimensions = resolveDimensions(spec, options, catalog);
        const dimensionError = validateDimensions(dimensions);
        if (dimensionError) {
          return {
            isError: true,
            content: [{ type: "text" as const, text: dimensionError }],
          };
        }

        const renderOptions: RenderOptions = {
          fonts,
          registry: validatedRegistry,
          includeStandard: false,
          width: dimensions.width,
          height: dimensions.height,
          maxNodes: 2000,
        };

        if (format === "svg") {
          const svg = await renderToSvg(spec, renderOptions);
          return {
            content: [{ type: "text" as const, text: svg }],
          };
        }

        const png = await renderToPng(spec, renderOptions);
        return {
          content: [
            {
              type: "image" as const,
              data: Buffer.from(png).toString("base64"),
              mimeType: "image/png",
            },
          ],
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: error instanceof Error ? error.message : String(error),
            },
          ],
        };
      }
    },
  );
}
