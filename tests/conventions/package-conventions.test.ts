/**
 * Checks the review guidelines in CONTRIBUTING.md ("Reviewers also check that a new package") so they hold for every
 * public package without depending on a reviewer noticing.
 *
 * Size limits are a ratchet: `unbounded-size-props.json` lists the props that had no upper limit when this test was
 * added. New ones fail; a listed prop that gains a limit must be removed from the file. To regenerate it after an
 * intended change, run `UPDATE_CONVENTIONS_BASELINE=1 pnpm vitest run tests/conventions`.
 */
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const baselineFile = join(
  dirname(fileURLToPath(import.meta.url)),
  "unbounded-size-props.json",
);

interface PackageJson {
  name: string;
  private?: boolean;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

/** Tailwind is a declared runtime or peer dependency, not just a word in the description or keywords. */
function dependsOnTailwind(json: PackageJson): boolean {
  return Object.keys({ ...json.dependencies, ...json.peerDependencies }).some(
    (name) => name === "tailwindcss" || name.startsWith("@tailwindcss/"),
  );
}

const publicPackages = readdirSync(join(root, "packages"))
  .map((dir) => ({ dir, path: join(root, "packages", dir) }))
  .filter(({ path }) => existsSync(join(path, "package.json")))
  .map((p) => ({
    ...p,
    json: JSON.parse(
      readFileSync(join(p.path, "package.json"), "utf8"),
    ) as PackageJson,
  }))
  .filter(({ json }) => !json.private);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (
      /\.(ts|tsx|svelte|vue)$/.test(name) &&
      !/\.(test|spec)\./.test(name)
    )
      out.push(path);
  }
  return out;
}

/** Runtime imports only: type-only imports and anything inside comments are ignored. */
function runtimeImports(source: string): string[] {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const specs: string[] = [];
  for (const m of code.matchAll(
    /^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?["']([^"']+)["']/gm,
  ))
    specs.push(m[1]!);
  for (const m of code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g))
    specs.push(m[1]!);
  return specs.filter(
    (s) =>
      !s.startsWith(".") &&
      !s.startsWith("node:") &&
      !builtinModules.includes(s.split("/")[0]!),
  );
}

const packageName = (spec: string) =>
  spec.startsWith("@")
    ? spec.split("/").slice(0, 2).join("/")
    : spec.split("/")[0]!;

describe("every public package", () => {
  it.each(publicPackages.map((p) => [p.dir, p] as const))(
    "%s declares what it imports",
    (_dir, pkg) => {
      const src = join(pkg.path, "src");
      if (!existsSync(src)) return;
      const declared = new Set([
        pkg.json.name,
        ...Object.keys(pkg.json.dependencies ?? {}),
        ...Object.keys(pkg.json.peerDependencies ?? {}),
      ]);
      const tsup = existsSync(join(pkg.path, "tsup.config.ts"))
        ? readFileSync(join(pkg.path, "tsup.config.ts"), "utf8")
        : "";
      const problems = new Set<string>();
      for (const file of sourceFiles(src)) {
        for (const spec of runtimeImports(readFileSync(file, "utf8"))) {
          const name = packageName(spec);
          if (declared.has(name)) continue;
          // Workspace-internal packages are fine when the build bundles them into the published output.
          if (
            name.startsWith("@internal/") &&
            tsup.includes(`"${name}"`) &&
            /noExternal/.test(tsup)
          )
            continue;
          problems.add(`${name} (imported in ${file.slice(root.length + 1)})`);
        }
      }
      expect(
        [...problems],
        "add these to dependencies or peerDependencies",
      ).toEqual([]);
    },
  );

  it.each(publicPackages.map((p) => [p.dir, p] as const))(
    "%s ships a README, an API page and a skill",
    (dir, pkg) => {
      const missing = [];
      if (!existsSync(join(pkg.path, "README.md")))
        missing.push(`packages/${dir}/README.md`);
      if (!existsSync(join(root, "apps/web/content/docs/api", `${dir}.mdx`)))
        missing.push(`apps/web/content/docs/api/${dir}.mdx`);
      if (
        !existsSync(join(root, "skills", dir, "SKILL.md")) &&
        !existsSync(join(root, "skills", `json-render-${dir}`, "SKILL.md"))
      )
        missing.push(`skills/${dir}/SKILL.md`);
      expect(missing).toEqual([]);
    },
  );

  it.each(publicPackages.map((p) => [p.dir, p] as const))(
    "%s uses Tailwind classes only if it depends on Tailwind",
    (dir, pkg) => {
      const src = join(pkg.path, "src");
      if (!existsSync(src) || dependsOnTailwind(pkg.json)) return;
      const utility =
        /className=["'`][^"'`]*\b(?:bg|text|p[xytblr]?|m[xytblr]?|w|h|gap|rounded|border|flex|grid)-[a-z0-9./[\]-]+/;
      const files = sourceFiles(src).filter((f) =>
        utility.test(readFileSync(f, "utf8")),
      );
      expect(
        files.map((f) => f.slice(root.length + 1)),
        "use inline styles, or declare the Tailwind dependency",
      ).toEqual([]);
    },
  );
});

describe("dependsOnTailwind", () => {
  it("counts only a declared tailwindcss dependency", () => {
    const base = { name: "x" };
    expect(
      dependsOnTailwind({ ...base, peerDependencies: { tailwindcss: "^4" } }),
    ).toBe(true);
    expect(
      dependsOnTailwind({
        ...base,
        dependencies: { "@tailwindcss/vite": "^4" },
      }),
    ).toBe(true);
    expect(
      dependsOnTailwind({ ...base, dependencies: { "tailwind-merge": "^3" } }),
    ).toBe(false);
    expect(
      dependsOnTailwind({
        ...base,
        description: "Works with Tailwind",
        keywords: ["tailwind"],
      } as never),
    ).toBe(false);
  });
});

// ---------- Upper limits on props that size or repeat output ----------

// Bare `min` and `max` are left out: on a slider, progress bar or number input they bound
// the value, not the size of the output. `maxItems` and `maxLength` still match.
const SIZE_LIKE =
  /(width|height|size|count|columns|rows|lines|length|items|segments|samples|resolution|duration|fps|frames|depth|radius|limit)(\[\d*\])?$/i;

type ZodLike = { _zod?: { def: Record<string, any> }; maxValue?: number };

/** Paths of number schemas without an upper bound, inside a Zod 4 schema. */
function* unbounded(
  schema: ZodLike | undefined,
  path: string,
): Generator<string> {
  const def = schema?._zod?.def;
  if (!def) return;
  switch (def.type) {
    case "number":
    case "int": {
      // `.int()` alone reports Number.MAX_SAFE_INTEGER as its maximum: that isn't a limit on output.
      const max = schema!.maxValue ?? Infinity;
      if (!Number.isFinite(max) || max >= Number.MAX_SAFE_INTEGER) yield path;
      return;
    }
    case "object":
      for (const [key, value] of Object.entries(
        def.shape as Record<string, ZodLike>,
      ))
        yield* unbounded(value, `${path}.${key}`);
      return;
    case "array":
      yield* unbounded(def.element, `${path}[]`);
      return;
    case "tuple":
      for (const [i, value] of (def.items as ZodLike[]).entries())
        yield* unbounded(value, `${path}[${i}]`);
      return;
    case "union":
      for (const option of def.options as ZodLike[])
        yield* unbounded(option, path);
      return;
    case "record":
      yield* unbounded(def.valueType, `${path}{}`);
      return;
    case "pipe":
      yield* unbounded(def.in, path);
      return;
    case "nullable":
    case "optional":
    case "default":
    case "readonly":
    case "nonoptional":
    case "catch":
      yield* unbounded(def.innerType, path);
  }
}

async function unboundedSizeProps(): Promise<string[]> {
  const found = new Set<string>();
  for (const pkg of publicPackages) {
    const catalog = join(pkg.path, "src", "catalog.ts");
    if (!existsSync(catalog)) continue;
    const mod = (await import(pathToFileURL(catalog).href)) as Record<
      string,
      unknown
    >;
    for (const definitions of Object.values(mod)) {
      if (!definitions || typeof definitions !== "object") continue;
      for (const [component, definition] of Object.entries(
        definitions as Record<string, { props?: ZodLike }>,
      )) {
        if (!definition?.props?._zod) continue;
        for (const path of unbounded(definition.props, component))
          if (SIZE_LIKE.test(path)) found.add(`${pkg.dir}: ${path}`);
      }
    }
  }
  return [...found].sort();
}

describe("catalog props that size or repeat output", () => {
  it("have an upper limit (new props), and the baseline only lists props that still need one", async () => {
    const current = await unboundedSizeProps();
    if (process.env.UPDATE_CONVENTIONS_BASELINE) {
      writeFileSync(baselineFile, JSON.stringify(current, null, 2) + "\n");
      return;
    }
    const baseline = new Set<string>(
      JSON.parse(readFileSync(baselineFile, "utf8")),
    );
    const added = current.filter((p) => !baseline.has(p));
    const fixed = [...baseline].filter((p) => !current.includes(p));
    expect(
      added,
      "add an upper limit, for example z.number().max(4096), so a malformed spec can't request an unbounded layout. If the number doesn't size or repeat output, say why in the pull request and run UPDATE_CONVENTIONS_BASELINE=1 pnpm vitest run tests/conventions",
    ).toEqual([]);
    expect(
      fixed,
      "these now have a limit: remove them from tests/conventions/unbounded-size-props.json",
    ).toEqual([]);
  }, 30_000);
});
