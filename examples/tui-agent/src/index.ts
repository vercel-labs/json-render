import { runTui } from "@json-render/tui";
import { agentServer } from "tui/agent";
import type { Spec } from "@json-render/core";
import { catalog } from "./catalog.ts";
import {
  approvalSpec,
  diffSpec,
  specToPatchChunks,
  tableSpec,
} from "./specs.ts";

const demoSpecs = {
  approval: approvalSpec,
  diff: diffSpec,
  table: tableSpec,
} satisfies Record<string, Spec>;

type DemoName = keyof typeof demoSpecs;

interface CliOptions {
  readonly demo: DemoName;
  readonly stream: boolean;
  readonly inline: boolean;
  readonly prompt: boolean;
}

function isDemoName(value: string): value is DemoName {
  return Object.hasOwn(demoSpecs, value);
}

function parseArgs(argv: readonly string[]): CliOptions {
  let demo: DemoName = "approval";
  let stream = false;
  let inline = false;
  let prompt = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--stream") {
      stream = true;
      continue;
    }
    if (arg === "--inline") {
      inline = true;
      continue;
    }
    if (arg === "--prompt") {
      prompt = true;
      continue;
    }
    if (arg === "--demo") {
      const value = argv[index + 1];
      if (value !== undefined && isDemoName(value)) {
        demo = value;
        index += 1;
      }
      continue;
    }
    if (arg?.startsWith("--demo=")) {
      const value = arg.slice("--demo=".length);
      if (isDemoName(value)) {
        demo = value;
      }
    }
  }

  return { demo, stream, inline, prompt };
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  if (options.prompt) {
    process.stdout.write(`${catalog.prompt()}\n`);
    return;
  }

  const app = runTui({
    spec: options.stream ? null : demoSpecs[options.demo],
    agent: agentServer({ name: "json-render-tui", allow: () => true }),
    ...(options.inline ? { rows: 20 } : {}),
  });

  if (process.argv[2] === "mcp") {
    return;
  }

  if (options.stream) {
    void app.consumeStream(specToPatchChunks(demoSpecs[options.demo]));
  }

  const outcome = await app.done();
  process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
  process.exit(outcome.exitCode);
}

await main();
