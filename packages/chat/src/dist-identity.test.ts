import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// Regression guard for the published bundles: index and mcp must share one
// chunk so an error thrown by the bridge is an instance of the class a caller
// imported from the root entry. Runs only after a build.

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
const distIndexCjs = join(repoRoot, "packages/chat/dist/index.js");
const distMcpCjs = join(repoRoot, "packages/chat/dist/mcp.js");
const distIndexEsm = join(repoRoot, "packages/chat/dist/index.mjs");
const distMcpEsm = join(repoRoot, "packages/chat/dist/mcp.mjs");
const built = [distIndexCjs, distMcpCjs, distIndexEsm, distMcpEsm].every(
  existsSync,
);

const require = createRequire(join(repoRoot, "package.json"));

const formRequest = {
  message: "",
  requestedSchema: {
    type: "object",
    properties: { note: { type: "string", title: "Note" } },
  },
};

const urlRequest = {
  mode: "url",
  message: "Authorize access",
  url: "https://example.com/authorize",
  elicitationId: "elic-1",
};

type BridgeModule = {
  elicitationToModal: (
    request: Record<string, unknown>,
    options: Record<string, unknown>,
  ) => unknown;
};

type ErrorModule = {
  CardSpecError: new (...args: never[]) => Error;
  ModalSpecError: new (...args: never[]) => Error;
};

const modalThrow = (bridge: BridgeModule) =>
  bridge.elicitationToModal(formRequest, {
    callbackId: "mcp_elicit",
    limits: { title: 1 },
  });

const cardThrow = (bridge: BridgeModule) =>
  bridge.elicitationToModal(urlRequest, {
    callbackId: "mcp_elicit",
    declineActionId: "d".repeat(256),
  });

describe.skipIf(!built)("built dist error identity", () => {
  it("shares ModalSpecError and CardSpecError across the CJS bundles", () => {
    const index = require(distIndexCjs) as ErrorModule;
    const bridge = require(distMcpCjs) as BridgeModule;

    expect(() => modalThrow(bridge)).toThrow(index.ModalSpecError);
    expect(() => cardThrow(bridge)).toThrow(index.CardSpecError);
  });

  it("shares ModalSpecError and CardSpecError across the ESM bundles", async () => {
    const index = (await import(
      pathToFileURL(distIndexEsm).href
    )) as unknown as ErrorModule;
    const bridge = (await import(
      pathToFileURL(distMcpEsm).href
    )) as unknown as BridgeModule;

    expect(() => modalThrow(bridge)).toThrow(index.ModalSpecError);
    expect(() => cardThrow(bridge)).toThrow(index.CardSpecError);
  });
});
