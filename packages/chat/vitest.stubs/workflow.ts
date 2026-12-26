// Stands in for the optional `workflow` peer dependency that `chat/workflow`
// imports. Vitest resolves the specifier here so the module graph loads, and
// the approval tests replace the exports with `vi.mock("workflow")`, so these
// no-op implementations are only a safety net.
export class FatalError extends Error {}

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export const createWebhook = <T>(handler: T) => handler;
