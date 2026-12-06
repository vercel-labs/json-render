import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ElicitationCompleteNotificationSchema,
  ElicitRequestSchema,
  type ClientCapabilities,
  type ElicitResult,
} from "@modelcontextprotocol/sdk/types.js";
import {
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
    client.setRequestHandler(ElicitRequestSchema, async (req) =>
      onElicit(req.params),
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

  it("supports URL mode elicitation, completion notifications, and rejects non-HTTP URLs", async () => {
    const completed: string[] = [];
    const pair = await connectPair(
      { elicitation: { form: {}, url: {} } },
      () => ({ action: "accept" }),
    );
    pair.client.setNotificationHandler(
      ElicitationCompleteNotificationSchema,
      (n) => {
        completed.push(n.params.elicitationId);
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
    expect(mrtr.inputRequests.confirm.method).toBe("elicitation/create");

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
});
