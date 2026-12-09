import { createMcpApp } from "@json-render/mcp";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createServer } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { catalog } from "./src/catalog.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadHtml(): string {
  const htmlPath = path.join(__dirname, "dist", "index.html");
  if (!fs.existsSync(htmlPath)) {
    throw new Error(
      `Built HTML not found at ${htmlPath}. Run 'pnpm build' first.`,
    );
  }
  return fs.readFileSync(htmlPath, "utf-8");
}

async function startStdio() {
  const html = loadHtml();
  serveStdio(() =>
    createMcpApp({
      name: "json-render Example",
      version: "1.0.0",
      catalog,
      html,
    }),
  );
}

async function startHttp() {
  const html = loadHtml();
  const port = parseInt(process.env.PORT ?? "3001", 10);
  const handler = createMcpHandler(() =>
    createMcpApp({
      name: "json-render Example",
      version: "1.0.0",
      catalog,
      html,
    }),
  );
  const handleRequest = toNodeHandler(handler);

  const server = createServer((req, res) => {
    const url = new URL(
      req.url ?? "/",
      `http://${req.headers.host ?? "localhost"}`,
    );
    if (url.pathname !== "/mcp") {
      res.statusCode = 404;
      res.end("Not Found");
      return;
    }
    void handleRequest(req, res);
  });

  server.listen(port, () => {
    console.log(`MCP server listening on http://localhost:${port}/mcp`);
  });
}

if (process.argv.includes("--stdio")) {
  startStdio().catch((e) => {
    console.error(e);
    process.exit(1);
  });
} else {
  startHttp().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
