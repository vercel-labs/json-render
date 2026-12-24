/**
 * Checks the review guidelines in CONTRIBUTING.md ("Reviewers also check that a new package") so they hold for every
 * public package without depending on a reviewer noticing.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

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
