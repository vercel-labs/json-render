import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
  InMemoryTransport,
  McpServer,
  createMcpHandler,
  type ClientCapabilities,
  type ElicitResult,
} from "@modelcontextprotocol/server";
import {
  acceptedContent,
  buildMrtrElicitationResult,
  confirmAction,
  createRequestStateSigner,
  elicitForm,
  elicitUrl,
  resolveClientElicitationSupport,
} from "./elicitation";

async function connectPair(
  capabilities: ClientCapabilities,
  onElicit?: (params: unknown) => ElicitResult,
) {
  const server = new McpServer({ name: "elicit-test", version: "1.0.0" });
  const client = new Client(
    { name: "client", version: "1.0.0" },
    { capabilities },
  );
  if (onElicit) {
    client.setRequestHandler("elicitation/create", async (request) =>
      onElicit(request.params),
    );
  }
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return {
    server,
    client,
    close: () => Promise.allSettled([client.close(), server.close()]),
  };
}

function createDeployServer(seenStates: unknown[]) {
  const server = new McpServer({ name: "mrtr-test", version: "1.0.0" });
  server.registerTool(
    "deploy",
    { inputSchema: z.object({ env: z.string() }) },
    async ({ env }, ctx) => {
      seenStates.push(ctx.mcpReq.requestState());
      const accepted = acceptedContent(ctx.mcpReq.inputResponses, "confirm");
      if (accepted?.approved !== true) {
        return buildMrtrElicitationResult(
          "confirm",
          {
            mode: "form",
            message: `Deploy to ${env}?`,
            requestedSchema: {
              type: "object",
              properties: { approved: { type: "boolean" } },
              required: ["approved"],
            },
          },
          "mrtr-state",
        );
      }
      return { content: [{ type: "text", text: `deployed to ${env}` }] };
    },
  );
  return server;
}

describe("@json-render/mcp/elicitation", () => {
  it("resolves client elicitation capabilities per spec", () => {
    expect(resolveClientElicitationSupport(undefined)).toEqual({
      form: false,
      url: false,
    });
    expect(resolveClientElicitationSupport({ elicitation: {} })).toEqual({
      form: true,
      url: false,
    });
    expect(
      resolveClientElicitationSupport({ elicitation: { url: {} } }),
    ).toEqual({ form: false, url: true });
    expect(
      resolveClientElicitationSupport({ elicitation: { form: {}, url: {} } }),
    ).toEqual({ form: true, url: true });
  });

  it("handles form accept, decline, cancel, and unsupported clients", async () => {
    const none = await connectPair({});
    try {
      expect(await confirmAction(none.server, { message: "Delete?" })).toEqual({
        status: "unsupported",
        mode: "form",
      });
    } finally {
      await none.close();
    }

    const actions: ElicitResult[] = [
      { action: "accept", content: { approved: true } },
      { action: "decline" },
      { action: "cancel" },
    ];
    let idx = 0;
    const formClient = await connectPair(
      { elicitation: {} },
      () => actions[idx++]!,
    );
    try {
      expect(
        await confirmAction(formClient.server, { message: "Delete?" }),
      ).toEqual({ status: "accepted", content: { approved: true } });
      expect(
        await elicitForm(formClient.server, {
          message: "Pick",
          requestedSchema: {
            type: "object",
            properties: { env: { type: "string" } },
          },
        }),
      ).toEqual({ status: "declined" });
      expect(
        await confirmAction(formClient.server, { message: "Cancel?" }),
      ).toEqual({ status: "cancelled" });
      expect(
        await elicitUrl(formClient.server, {
          message: "Sign in",
          url: "https://example.com/auth",
        }),
      ).toEqual({ status: "unsupported", mode: "url" });
    } finally {
      await formClient.close();
    }
  });

  it("returns unsupported instead of calling push elicitInput on 2026-07-28 connections", async () => {
    const outcomes: unknown[] = [];
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: "modern-elicit", version: "1.0.0" });
      server.registerTool("check", {}, async (ctx) => {
        const envelopeCaps = (
          ctx.mcpReq.envelope as Record<string, unknown> | undefined
        )?.["io.modelcontextprotocol/clientCapabilities"] as
          | ClientCapabilities
          | undefined;
        outcomes.push(resolveClientElicitationSupport(envelopeCaps));
        outcomes.push(await confirmAction(server, { message: "Delete?" }, ctx));
        outcomes.push(await confirmAction(server, { message: "Delete?" }));
        outcomes.push(
          await elicitUrl(
            server,
            { message: "Sign in", url: "https://example.com/auth" },
            ctx,
          ),
        );
        return { content: [{ type: "text", text: "ok" }] };
      });
      return server;
    });
    const client = new Client(
      { name: "client", version: "1.0.0" },
      {
        capabilities: { elicitation: { form: {}, url: {} } },
        versionNegotiation: { mode: { pin: "2026-07-28" } },
      },
    );
    const transport = new StreamableHTTPClientTransport(
      new URL("http://localhost/mcp"),
      { fetch: (url, init) => handler.fetch(new Request(url, init)) },
    );
    await client.connect(transport);
    try {
      const result = await client.callTool({ name: "check", arguments: {} });
      expect(result.isError).not.toBe(true);
      expect(outcomes).toEqual([
        { form: true, url: true },
        { status: "unsupported", mode: "form" },
        { status: "unsupported", mode: "form" },
        { status: "unsupported", mode: "url" },
      ]);
    } finally {
      await client.close();
      await handler.close();
    }
  });

  it("supports URL mode elicitation, completion notifications, and rejects non-HTTP URLs", async () => {
    const completed: string[] = [];
    const pair = await connectPair(
      { elicitation: { form: {}, url: {} } },
      () => ({ action: "accept" }),
    );
    pair.client.setNotificationHandler(
      "notifications/elicitation/complete",
      (notification) => {
        completed.push(notification.params.elicitationId);
      },
    );
    try {
      await expect(
        elicitUrl(pair.server, {
          message: "Bad",
          url: "javascript:alert(1)",
        }),
      ).rejects.toThrow(/http or https/);

      const out = await elicitUrl(pair.server, {
        message: "Authorize",
        url: "https://example.com/oauth",
        elicitationId: "elicit-1",
      });
      expect(out.status).toBe("accepted");
      if (out.status === "accepted") {
        await out.notifyComplete();
      }
      await new Promise((r) => setTimeout(r, 15));
      expect(completed).toEqual(["elicit-1"]);
    } finally {
      await pair.close();
    }
  });

  it("signs, binds, expires, and single-use consumes MRTR requestState tokens", async () => {
    let clock = 1_000;
    const signer = createRequestStateSigner({ ttlMs: 500, now: () => clock });
    const claim = { key: "confirm", toolName: "deploy", args: { b: 2, a: 1 } };
    const token = await signer.issue(claim);

    const mrtr = buildMrtrElicitationResult(
      "confirm",
      {
        mode: "form",
        message: "Proceed?",
        requestedSchema: {
          type: "object",
          properties: { approved: { type: "boolean" } },
        },
      },
      token,
    );
    expect(mrtr.resultType).toBe("input_required");
    expect(mrtr.requestState).toBe(token);
    expect(mrtr.inputRequests?.confirm?.method).toBe("elicitation/create");

    const urlMrtr = buildMrtrElicitationResult("auth", {
      mode: "url",
      message: "Authorize",
      url: "https://example.com/oauth",
      elicitationId: "e-1",
    });
    expect(urlMrtr.inputRequests?.auth?.params).toMatchObject({
      mode: "url",
      url: "https://example.com/oauth",
    });

    expect(await signer.verifyAndConsume("bad", claim)).toEqual({
      status: "invalid",
      reason: "malformed",
    });
    expect(await signer.verifyAndConsume(`${token}x`, claim)).toEqual({
      status: "invalid",
      reason: "bad_signature",
    });
    expect(
      await signer.verifyAndConsume(token, {
        toolName: "deploy",
        args: { a: 99, b: 2 },
      }),
    ).toEqual({ status: "invalid", reason: "mismatch" });

    expect(
      await signer.verifyAndConsume(token, {
        toolName: "deploy",
        args: { a: 1, b: 2 },
      }),
    ).toEqual({ status: "valid", key: "confirm" });
    expect(await signer.verifyAndConsume(token, claim)).toEqual({
      status: "invalid",
      reason: "replayed",
    });

    const expiring = await signer.issue(claim);
    clock += 600;
    expect(await signer.verifyAndConsume(expiring, claim)).toEqual({
      status: "invalid",
      reason: "expired",
    });

    const raceToken = await signer.issue(claim);
    const raceResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        signer.verifyAndConsume(raceToken, claim),
      ),
    );
    expect(raceResults.filter((r) => r.status === "valid")).toHaveLength(1);
    expect(
      raceResults.filter(
        (r) => r.status === "invalid" && r.reason === "replayed",
      ),
    ).toHaveLength(4);
  });

  it("round-trips MRTR elicitation through createMcpHandler on 2026-07-28", async () => {
    const seenStates: unknown[] = [];
    const handler = createMcpHandler(() => createDeployServer(seenStates));
    const client = new Client(
      { name: "client", version: "1.0.0" },
      {
        capabilities: { elicitation: { form: {} } },
        versionNegotiation: { mode: { pin: "2026-07-28" } },
      },
    );
    client.setRequestHandler("elicitation/create", async () => ({
      action: "accept" as const,
      content: { approved: true },
    }));
    const transport = new StreamableHTTPClientTransport(
      new URL("http://localhost/mcp"),
      { fetch: (url, init) => handler.fetch(new Request(url, init)) },
    );
    await client.connect(transport);
    try {
      expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
      const result = await client.callTool({
        name: "deploy",
        arguments: { env: "staging" },
      });
      expect(result.content).toEqual([
        { type: "text", text: "deployed to staging" },
      ]);
      expect(seenStates).toEqual([undefined, "mrtr-state"]);
    } finally {
      await client.close();
      await handler.close();
    }
  });

  it("auto-fulfils MRTR elicitation through the SDK v2 legacy shim", async () => {
    const seenStates: unknown[] = [];
    const server = createDeployServer(seenStates);
    const client = new Client(
      { name: "client", version: "1.0.0" },
      { capabilities: { elicitation: {} } },
    );
    client.setRequestHandler("elicitation/create", async () => ({
      action: "accept" as const,
      content: { approved: true },
    }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    try {
      const result = await client.callTool({
        name: "deploy",
        arguments: { env: "prod" },
      });
      expect(result.content).toEqual([
        { type: "text", text: "deployed to prod" },
      ]);
      expect(seenStates.at(-1)).toBe("mrtr-state");
    } finally {
      await Promise.allSettled([client.close(), server.close()]);
    }
  });
});
