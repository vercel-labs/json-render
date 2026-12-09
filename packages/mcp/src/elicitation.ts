import {
  ProtocolError,
  ProtocolErrorCode,
  UrlElicitationRequiredError,
  acceptedContent,
  inputRequired,
  inputResponse,
  type ClientCapabilities,
  type ElicitRequestFormParams,
  type ElicitRequestURLParams,
  type ElicitResult,
  type InputRequiredResult,
  type McpServer,
  type ServerContext,
} from "@modelcontextprotocol/server";

export {
  UrlElicitationRequiredError,
  acceptedContent,
  inputRequired,
  inputResponse,
};

/** Resolved elicitation modes advertised by a connected MCP client. */
export interface ClientElicitationSupport {
  form: boolean;
  url: boolean;
}

/**
 * Determine which elicitation modes a client supports. Per the MCP
 * specification, an empty `elicitation: {}` object declares form mode only.
 */
export function resolveClientElicitationSupport(
  capabilities: ClientCapabilities | undefined,
): ClientElicitationSupport {
  const elicitation = capabilities?.elicitation;
  if (!elicitation) return { form: false, url: false };
  const hasForm = elicitation.form !== undefined;
  const hasUrl = elicitation.url !== undefined;
  if (!hasForm && !hasUrl) return { form: true, url: false };
  return { form: hasForm, url: hasUrl };
}

const MODERN_PROTOCOL_VERSION = "2026-07-28";

type PushElicitationChannel =
  | { status: "available"; capabilities: ClientCapabilities | undefined }
  | { status: "unavailable" };

function resolvePushElicitationChannel(
  server: McpServer,
  ctx?: ServerContext,
): PushElicitationChannel {
  const envelope = ctx?.mcpReq.envelope as Record<string, unknown> | undefined;
  const envelopeVersion = envelope?.["io.modelcontextprotocol/protocolVersion"];
  const negotiatedVersion =
    typeof envelopeVersion === "string"
      ? envelopeVersion
      : server.server.getNegotiatedProtocolVersion?.();
  if (
    envelope !== undefined ||
    (negotiatedVersion !== undefined &&
      negotiatedVersion >= MODERN_PROTOCOL_VERSION)
  ) {
    return { status: "unavailable" };
  }
  return {
    status: "available",
    capabilities: server.server.getClientCapabilities(),
  };
}

/** Explicit outcome of an elicitation request. */
export type ElicitationOutcome<T = Record<string, unknown>> =
  | { status: "accepted"; content: T }
  | { status: "declined" }
  | { status: "cancelled" }
  | { status: "unsupported"; mode: "form" | "url" };

function mapElicitResult<T>(result: ElicitResult): ElicitationOutcome<T> {
  switch (result.action) {
    case "accept":
      return { status: "accepted", content: (result.content ?? {}) as T };
    case "decline":
      return { status: "declined" };
    case "cancel":
      return { status: "cancelled" };
  }
}

/** Form-mode elicitation options. */
export interface ElicitFormOptions {
  message: string;
  requestedSchema: ElicitRequestFormParams["requestedSchema"];
}

/**
 * Request structured form input from the user through the 2025-era server-to-client
 * push channel. Returns `{ status: "unsupported", mode: "form" }` without sending
 * a request when the client did not advertise form elicitation or when the
 * connection speaks protocol revision `2026-07-28` (use `buildMrtrElicitationResult`
 * or `inputRequired` for multi-round-trip elicitation).
 */
export async function elicitForm<T = Record<string, unknown>>(
  server: McpServer,
  options: ElicitFormOptions,
  ctx?: ServerContext,
): Promise<ElicitationOutcome<T>> {
  const channel = resolvePushElicitationChannel(server, ctx);
  if (channel.status === "unavailable") {
    return { status: "unsupported", mode: "form" };
  }
  const support = resolveClientElicitationSupport(channel.capabilities);
  if (!support.form) return { status: "unsupported", mode: "form" };
  const result = await server.server.elicitInput({
    mode: "form",
    message: options.message,
    requestedSchema: options.requestedSchema,
  });
  return mapElicitResult<T>(result);
}

/** Options for `confirmAction`. */
export interface ConfirmActionOptions {
  message: string;
  title?: string;
  description?: string;
  defaultApproved?: boolean;
}

/**
 * Ask the user to approve or reject an action using form-mode elicitation.
 */
export async function confirmAction(
  server: McpServer,
  options: ConfirmActionOptions,
  ctx?: ServerContext,
): Promise<ElicitationOutcome<{ approved: boolean }>> {
  return elicitForm<{ approved: boolean }>(
    server,
    {
      message: options.message,
      requestedSchema: {
        type: "object",
        properties: {
          approved: {
            type: "boolean",
            title: options.title ?? "Approve action",
            description: options.description,
            default: options.defaultApproved ?? false,
          },
        },
        required: ["approved"],
      },
    },
    ctx,
  );
}

/** URL-mode elicitation options. */
export interface ElicitUrlOptions {
  message: string;
  url: string;
  elicitationId?: string;
}

/** Outcome of a URL-mode elicitation including the completion notifier callback. */
export type UrlElicitationOutcome =
  | {
      status: "accepted";
      elicitationId: string;
      notifyComplete: () => Promise<void>;
    }
  | { status: "declined"; elicitationId: string }
  | { status: "cancelled"; elicitationId: string }
  | { status: "unsupported"; mode: "url" };

function assertHttpUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      `Invalid elicitation URL: ${raw}`,
    );
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      `Elicitation URL must use http or https: ${raw}`,
    );
  }
  return parsed.toString();
}

/**
 * Direct the user to an external URL for sensitive out-of-band interactions over
 * the 2025-era push channel. Rejects non-HTTP(S) URLs and returns
 * `{ status: "unsupported", mode: "url" }` when the client did not advertise URL
 * elicitation or when the connection speaks protocol revision `2026-07-28` (use
 * `buildMrtrElicitationResult` or `inputRequired.elicitUrl` instead).
 */
export async function elicitUrl(
  server: McpServer,
  options: ElicitUrlOptions,
  ctx?: ServerContext,
): Promise<UrlElicitationOutcome> {
  const url = assertHttpUrl(options.url);
  const channel = resolvePushElicitationChannel(server, ctx);
  if (channel.status === "unavailable") {
    return { status: "unsupported", mode: "url" };
  }
  const support = resolveClientElicitationSupport(channel.capabilities);
  if (!support.url) return { status: "unsupported", mode: "url" };
  const elicitationId = options.elicitationId ?? crypto.randomUUID();
  const params: ElicitRequestURLParams = {
    mode: "url",
    message: options.message,
    elicitationId,
    url,
  };
  const result = await server.server.elicitInput(params);
  switch (result.action) {
    case "accept":
      return {
        status: "accepted",
        elicitationId,
        notifyComplete:
          server.server.createElicitationCompletionNotifier(elicitationId),
      };
    case "decline":
      return { status: "declined", elicitationId };
    case "cancel":
      return { status: "cancelled", elicitationId };
  }
}

/** Verification outcome for a SEP-2322 MRTR `requestState` token. */
export type RequestStateVerification =
  | { status: "valid"; key: string }
  | {
      status: "invalid";
      reason:
        | "malformed"
        | "bad_signature"
        | "expired"
        | "replayed"
        | "mismatch";
    };

/** Issues and verifies single-use, expiring HMAC-SHA256 `requestState` tokens for MRTR elicitation. */
export interface RequestStateSigner {
  issue(claim: {
    key: string;
    toolName: string;
    args: Record<string, unknown>;
    principal?: string;
  }): Promise<string>;
  verifyAndConsume(
    token: string,
    claim: {
      toolName: string;
      args: Record<string, unknown>;
      principal?: string;
    },
  ): Promise<RequestStateVerification>;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded = input
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(input.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

/**
 * Create a Web-Crypto HMAC-SHA256 `requestState` signer for SEP-2322
 * Multi Round-Trip Requests with TTL expiry, parameter binding, and single-use
 * replay protection.
 */
export function createRequestStateSigner(options?: {
  secret?: Uint8Array;
  ttlMs?: number;
  now?: () => number;
}): RequestStateSigner {
  const secretBytes =
    options?.secret ?? crypto.getRandomValues(new Uint8Array(32));
  const ttlMs = options?.ttlMs ?? 300_000;
  const now = options?.now ?? (() => Date.now());
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const consumed = new Map<string, number>();

  const keyPromise = crypto.subtle.importKey(
    "raw",
    new Uint8Array(secretBytes),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const pruneConsumed = (currentMs: number) => {
    for (const [nonce, exp] of consumed) {
      if (exp <= currentMs) consumed.delete(nonce);
    }
  };

  const digestClaim = async (claim: {
    toolName: string;
    args: Record<string, unknown>;
    principal?: string;
  }) => {
    const bytes = encoder.encode(
      canonicalJson({
        toolName: claim.toolName,
        args: claim.args,
        principal: claim.principal ?? "",
      }),
    );
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return toBase64Url(new Uint8Array(hash));
  };

  return {
    async issue(claim) {
      const payload = toBase64Url(
        encoder.encode(
          JSON.stringify({
            key: claim.key,
            nonce: crypto.randomUUID(),
            exp: now() + ttlMs,
            digest: await digestClaim(claim),
          }),
        ),
      );
      const mac = new Uint8Array(
        await crypto.subtle.sign(
          "HMAC",
          await keyPromise,
          encoder.encode(payload),
        ),
      );
      return `${payload}.${toBase64Url(mac)}`;
    },

    async verifyAndConsume(token, claim) {
      const parts = token.split(".");
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return { status: "invalid", reason: "malformed" };
      }
      const [payloadB64, sigB64] = parts;
      const providedSig = fromBase64Url(sigB64);
      if (!providedSig) return { status: "invalid", reason: "malformed" };

      const expectedSig = new Uint8Array(
        await crypto.subtle.sign(
          "HMAC",
          await keyPromise,
          encoder.encode(payloadB64),
        ),
      );
      if (!constantTimeEqual(providedSig, expectedSig)) {
        return { status: "invalid", reason: "bad_signature" };
      }

      const payloadBytes = fromBase64Url(payloadB64);
      if (!payloadBytes) return { status: "invalid", reason: "malformed" };
      let parsed: {
        key?: unknown;
        nonce?: unknown;
        exp?: unknown;
        digest?: unknown;
      };
      try {
        parsed = JSON.parse(decoder.decode(payloadBytes));
      } catch {
        return { status: "invalid", reason: "malformed" };
      }
      if (
        typeof parsed.key !== "string" ||
        typeof parsed.nonce !== "string" ||
        typeof parsed.exp !== "number" ||
        typeof parsed.digest !== "string"
      ) {
        return { status: "invalid", reason: "malformed" };
      }

      const expectedDigest = await digestClaim(claim);
      const currentMs = now();
      pruneConsumed(currentMs);
      if (parsed.exp <= currentMs) {
        return { status: "invalid", reason: "expired" };
      }
      if (parsed.digest !== expectedDigest) {
        return { status: "invalid", reason: "mismatch" };
      }
      if (consumed.has(parsed.nonce)) {
        return { status: "invalid", reason: "replayed" };
      }

      consumed.set(parsed.nonce, parsed.exp);
      return { status: "valid", key: parsed.key };
    },
  };
}

/**
 * Build a SEP-2322 `InputRequiredResult` carrying one elicitation request and
 * optional signed `requestState`. Serves 2026-07-28 multi-round-trip and the
 * SDK's 2025-era legacy shim alike.
 */
export function buildMrtrElicitationResult(
  key: string,
  params: ElicitRequestFormParams | ElicitRequestURLParams,
  requestState?: string,
): InputRequiredResult {
  const request =
    params.mode === "url"
      ? inputRequired.elicitUrl({ message: params.message, url: params.url })
      : inputRequired.elicit({
          message: params.message,
          requestedSchema: params.requestedSchema,
        });
  return inputRequired({
    inputRequests: { [key]: request },
    ...(requestState !== undefined ? { requestState } : {}),
  });
}
