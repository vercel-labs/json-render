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
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { catalog } from "./src/catalog.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const htmlPath = path.join(__dirname, "dist", "index.html");
const fontPath = fileURLToPath(
  new URL(
    "./node_modules/geist/dist/fonts/geist-sans/Geist-Regular.ttf",
    import.meta.url,
  ),
);

let htmlData: string | undefined;
let fontData: Promise<Buffer> | undefined;

function loadHtml(): string {
  if (htmlData !== undefined) return htmlData;
  if (!fs.existsSync(htmlPath)) {
    throw new Error(
      `Built HTML not found at ${htmlPath}. Run 'pnpm build' first.`,
    );
  }
  htmlData = fs.readFileSync(htmlPath, "utf-8");
  return htmlData;
}

function loadFont(): Promise<Buffer> {
  fontData ??= readFile(fontPath);
  return fontData;
}

async function createApp() {
  const [html, font] = await Promise.all([loadHtml(), loadFont()]);
  return createMcpApp({
    name: "json-render Example",
    version: "1.0.0",
    mode: {
      kind: "ui+image",
      catalog,
      html,
      image: {
        fonts: [
          { name: "Geist Sans", data: font, weight: 400, style: "normal" },
        ],
      },
    },
  });
}

async function startStdio() {
  await Promise.all([loadHtml(), loadFont()]);
  serveStdio(createApp);
}

async function startHttp() {
  await Promise.all([loadHtml(), loadFont()]);
  const host = process.env.HOST ?? "127.0.0.1";
  const port = parseInt(process.env.PORT ?? "3001", 10);
  const handler = createMcpHandler(createApp);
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
