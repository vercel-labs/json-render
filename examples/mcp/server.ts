import { createMcpApp } from "@json-render/mcp";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import {
  localhostHostValidation,
  localhostOriginValidation,
  toNodeHandler,
} from "@modelcontextprotocol/node";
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
  const host = process.env.HOST ?? "127.0.0.1";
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
  const validateHost = localhostHostValidation();
  const validateOrigin = localhostOriginValidation();

  const server = createServer((req, res) => {
    if (!validateHost(req, res) || !validateOrigin(req, res)) return;
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      res.statusCode = 400;
      res.end("Bad Request");
      return;
    }
    if (pathname !== "/mcp") {
      res.statusCode = 404;
      res.end("Not Found");
      return;
    }
    handleRequest(req, res).catch((error) => {
      console.error("MCP error:", error);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end("Internal Server Error");
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  server.listen(port, host, () => {
    console.log(`MCP server listening on http://${host}:${port}/mcp`);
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
