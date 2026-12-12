// Minimal Node declarations for the two build-level regression tests. The chat
// package intentionally ships without @types/node, so these cover only the
// members the tests touch.
declare const process: {
  cwd(): string;
  execPath: string;
};

declare module "node:child_process" {
  interface ExecFileSyncOptions {
    encoding?: string;
    stdio?: string;
  }
  export function execFileSync(
    file: string,
    args?: readonly string[],
    options?: ExecFileSyncOptions,
  ): unknown;
}

declare module "node:fs" {
  export function existsSync(path: string): boolean;
  export function mkdtempSync(prefix: string): string;
  export function rmSync(
    path: string,
    options?: { recursive?: boolean; force?: boolean },
  ): void;
  export function writeFileSync(path: string, data: string): void;
}

declare module "node:module" {
  export function createRequire(path: string): (id: string) => unknown;
}

declare module "node:os" {
  export function tmpdir(): string;
}

declare module "node:path" {
  export function dirname(path: string): string;
  export function join(...parts: string[]): string;
}

declare module "node:url" {
  export function pathToFileURL(path: string): URL;
}
