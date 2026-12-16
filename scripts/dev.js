#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.resolve(__dirname, "..");

/** Returns the workspace globs turbo resolves packages from. */
function readWorkspaceGlobs() {
  const workspaceFile = path.join(ROOT, "pnpm-workspace.yaml");
  if (fs.existsSync(workspaceFile)) {
    const globs = [];
    let reading = false;
    for (const rawLine of fs.readFileSync(workspaceFile, "utf8").split("\n")) {
      const line = rawLine.replace(/\r$/, "");
      if (/^packages:\s*(#.*)?$/.test(line)) {
        reading = true;
        continue;
      }
      if (!reading) continue;
      if (/^\s*(#.*)?$/.test(line)) continue;
      const match = line.match(/^\s+-\s*(?:"([^"]+)"|'([^']+)'|([^\s#]+))\s*(#.*)?$/);
      if (!match) break;
      globs.push(match[1] ?? match[2] ?? match[3]);
    }
    if (globs.length > 0) return globs;
  }
  const pkg = JSON.parse(
    fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
  );
  return pkg.workspaces ?? [];
}

/** Counts workspace packages that define a dev script, since each one is a persistent task. */
function countDevTasks(globs) {
  const include = [];
  const exclude = [];
  for (const pattern of globs) {
    if (pattern.startsWith("!")) exclude.push(pattern.slice(1));
    else include.push(pattern);
  }
  const matches = fs.globSync(include, { cwd: ROOT, exclude });
  return matches.filter((dir) => {
    const pkgPath = path.join(ROOT, dir, "package.json");
    if (!fs.existsSync(pkgPath)) return false;
    return (
      JSON.parse(fs.readFileSync(pkgPath, "utf8")).scripts?.dev !== undefined
    );
  }).length;
}

const args = process.argv.slice(2);
const separatorIndex = args.indexOf("--");
const turboArgs = separatorIndex === -1 ? args : args.slice(0, separatorIndex);
const hasConcurrency = turboArgs.some(
  (arg) => arg === "--concurrency" || arg.startsWith("--concurrency="),
);
const concurrency = hasConcurrency
  ? []
  : [
      "--concurrency",
      String(Math.max(10, countDevTasks(readWorkspaceGlobs()) + 1)),
    ];

const turbo = path.join(ROOT, "node_modules/turbo/bin/turbo");
const child = spawn(
  process.execPath,
  [turbo, "run", "dev", ...concurrency, ...args],
  {
    cwd: ROOT,
    stdio: "inherit",
  },
);

process.on("SIGINT", () => {});
process.on("SIGTERM", () => {
  child.kill("SIGTERM");
});

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
