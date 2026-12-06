# TUI agent example

A terminal app built from JSON specs with `@json-render/tui`. It ships three demos and serves the running session over MCP through `tui/agent`, so an agent can read the screen and press controls.

## Prerequisites

Node 24 or later and pnpm 11. From the repository root, install dependencies and build the example's workspace dependencies:

```bash
pnpm install
pnpm turbo run build --filter='example-tui-agent^...'
```

Run the commands below from `examples/tui-agent`.

## Run

```bash
pnpm start
pnpm start --demo diff
pnpm start --demo table
```

- `--demo approval|diff|table` selects the spec. Defaults to `approval`.
- `--stream` feeds the spec through `consumeStream` as JSONL patches instead of setting it once.
- `--inline` draws up to 20 rows below the prompt, clamped to the terminal height.
- `--prompt` prints `catalog.prompt()` and exits.

Tab moves focus, Enter presses the focused button, and Ctrl+C closes the app. `approval` returns a deploy decision, `diff` returns selected hunks, and `table` opens an Inspect dialog with the selected service's status, latency, and region.

## Exit result

When a button ends the session, the app writes the outcome to stdout as JSON:

```json
{
  "exitCode": 0,
  "result": { "decision": "approved", "note": "rolling out the payments fix" },
  "state": { "note": "rolling out the payments fix" }
}
```

`result` is whatever the pressed button passed to `exit`. `state` is the session state when it closed. The TUI draws to stdout too, so redirecting stdout captures the terminal output along with the trailing JSON outcome. To parse it, extract the last JSON object, or pass `output: process.stderr` to `runTui` so the TUI draws to stderr and stdout carries only JSON.

## Drive it with MCP

Start a demo in one terminal, then serve the running instance over MCP from another:

```bash
pnpm start --demo table
pnpm start mcp
```

The `mcp` command speaks MCP on stdin and stdout and draws nothing. It finds the newest instance registered under the `json-render-tui` name from `src/index.ts`, so keep that name.

```json
{
  "mcpServers": {
    "json-render-tui": {
      "command": "pnpm",
      "args": ["--dir", "/path/to/json-render/examples/tui-agent", "run", "start", "mcp"]
    }
  }
}
```

The server exposes `snapshot` (visible components, state, focus, and screen text) and `act` (focus, type, and press). `src/index.ts` passes `allow: () => true`; replace it to reject steps.

## Compile to a native binary

`scriptc` compiles the same source to a native executable and needs clang and a linker. On macOS arm64, `zod` also needs the libnode pack:

```bash
pnpm add -D scriptc @scriptc/libnode-darwin-arm64
npx scriptc build src/index.ts -o tui-agent
./tui-agent --demo table
```
