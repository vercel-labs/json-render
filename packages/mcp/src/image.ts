import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defineCatalog, type Catalog, type Spec } from "@json-render/core";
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
  optionalizeNullableProps,
  type BuiltCatalogSpecSchema,
} from "./spec-schema.js";
import { createSpecInputSchema, evaluateSpec } from "./spec-tool.js";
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
  const built = buildMcpSpecSchema(catalog, { deferTransforms: true });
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

function buildAllowedRegistry(
  catalog: Catalog,
  registry?: McpImageOptions["registry"],
): NonNullable<RenderOptions["registry"]> {
  const components =
    (catalog.data as { components?: Record<string, unknown> } | undefined)
      ?.components ?? {};
  const available = {
    ...standardComponents,
    ...(registry as NonNullable<RenderOptions["registry"]> | undefined),
  };
  const entries: [string, NonNullable<RenderOptions["registry"]>[string]][] =
    [];
  for (const name of Object.keys(components)) {
    if (!Object.hasOwn(available, name)) continue;
    const Component = available[name];
    if (Component) entries.push([name, Component]);
  }
  return Object.fromEntries(entries);
}

function buildValidateProps(
  catalog: Catalog,
): NonNullable<RenderOptions["validateProps"]> {
  const components =
    (
      catalog.data as
        | { components?: Record<string, { props?: z.ZodType }> }
        | undefined
    )?.components ?? {};
  const schemas = new Map<string, z.ZodType>();
  for (const name of Object.keys(components)) {
    schemas.set(
      name,
      optionalizeNullableProps(components[name]?.props ?? z.strictObject({})),
    );
  }
  return async (type, props) => {
    const schema = schemas.get(type);
    if (!schema) {
      throw new Error(`Unknown component type: ${type}`);
    }
    const result = await schema.safeParseAsync(props);
    if (!result.success) {
      const issues = result.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ");
      throw new Error(`Invalid resolved props for ${type}: ${issues}`);
    }
    return result.data as Record<string, unknown>;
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
  const allowedRegistry = buildAllowedRegistry(catalog, registry);
  const validateProps = buildValidateProps(catalog);
  const compiled = getCompiledCatalog(catalog);
  const name = tool?.name ?? "render-image";
  const title = tool?.title ?? "Render Image";

  server.registerTool(
    name,
    {
      title,
      annotations: { readOnlyHint: true },
      description: tool?.description ?? buildDescription(catalog, format),
      inputSchema: createSpecInputSchema(compiled, { preserveSpecProps: true }),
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
        const renderOptions: RenderOptions = {
          fonts,
          registry: allowedRegistry,
          includeStandard: false,
          width,
          height,
          maxNodes: 2000,
          validateProps,
          validateDimensions: (dimensions) => {
            const error = validateDimensions(dimensions);
            if (error) throw new Error(error);
          },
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
