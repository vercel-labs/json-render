import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

// Compile a fixture against the real MCP SDK v2 declarations so the bridge
// types cannot drift from `ElicitRequestFormParams`, `ElicitRequestURLParams`
// or `ElicitResult`. The chat tsconfig uses `rootDir: src`, so the check runs
// through tsc instead of importing the SDK from the package itself.

function findRepoRoot(start: string): string {
  let dir = start;
  for (let depth = 0; depth < 10; depth += 1) {
    if (existsSync(join(dir, "packages/chat/src/mcp.ts"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("could not find the repository root");
}

const repoRoot = findRepoRoot(process.cwd());
const tscBin = join(repoRoot, "packages/chat/node_modules/typescript/bin/tsc");
const sdkTypes = join(
  repoRoot,
  "packages/mcp/node_modules/@modelcontextprotocol/client",
);
const bridgeModule = join(repoRoot, "packages/chat/src/mcp.ts");

const fixture = `
import type {
  ElicitRequestFormParams,
  ElicitRequestURLParams,
  ElicitResult,
} from ${JSON.stringify(sdkTypes)};
import {
  elicitationCancelledResult,
  elicitationToModal,
  type McpElicitationFormRequest,
  type McpElicitationResult,
} from ${JSON.stringify(bridgeModule)};

declare const sdkForm: ElicitRequestFormParams;
declare const sdkUrl: ElicitRequestURLParams;

const form: McpElicitationFormRequest = sdkForm;
const result: McpElicitationResult = elicitationCancelledResult();
const cancelled: ElicitResult = result;
const accepted: ElicitResult = { action: "accept", content: { ok: true } };
const fromHelper: ElicitResult = elicitationCancelledResult();

elicitationToModal(sdkForm, { callbackId: "mcp_elicit" });
elicitationToModal(sdkUrl, { callbackId: "mcp_elicit" });

export { form, result, cancelled, accepted, fromHelper };
`;

describe("real MCP SDK v2 type compatibility", () => {
  it("assigns SDK requests to elicitationToModal and results to ElicitResult", () => {
    const dir = mkdtempSync(join(tmpdir(), "json-render-chat-sdk-"));
    const file = join(dir, "compat.ts");
    try {
      writeFileSync(file, fixture);
      execFileSync(
        process.execPath,
        [
          tscBin,
          "--noEmit",
          "--strict",
          "--skipLibCheck",
          "--target",
          "es2022",
          "--module",
          "esnext",
          "--moduleResolution",
          "bundler",
          "--allowImportingTsExtensions",
          file,
        ],
        { encoding: "utf8", stdio: "pipe" },
      );
    } catch (error) {
      const failure = error as { stdout?: string; stderr?: string };
      throw new Error(
        `tsc rejected the SDK compatibility fixture:\n${failure.stdout ?? ""}\n${failure.stderr ?? ""}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(true).toBe(true);
  }, 60_000);
});
