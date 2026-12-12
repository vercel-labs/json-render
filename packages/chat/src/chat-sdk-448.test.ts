import { describe, expect, it, vi } from "vitest";
import type {
  ActionsElement,
  CardElement,
  Lock,
  QueueEntry,
  SentMessage,
  StateAdapter,
} from "chat";
import { Chat } from "chat";
import type { Spec } from "@json-render/core";
import { cardToSlackBlocks } from "@chat-adapter/slack/blocks";
import { createWebAdapter } from "@chat-adapter/web";
import { buildApprovalCard, buildResolvedCard } from "chat/workflow";
import { cardToSpec, toCard } from "./index";

// `chat/workflow` imports the optional `workflow` runtime, which this package
// does not install, so the approval cards are built against these stand-ins.
vi.mock("workflow", () => ({
  createWebhook: () => ({ url: "https://example.com/hook" }),
  FatalError: class FatalError extends Error {},
  sleep: async () => {},
}));

let tokens = 0;

// Minimal in-memory StateAdapter, the role @chat-adapter/state-memory plays in
// an app, so the Web adapter keeps its card receipts and locks in a test.
function createMemoryState(): StateAdapter {
  const values = new Map<string, { value: unknown; expiresAt: number }>();
  const lists = new Map<string, unknown[]>();
  const locks = new Map<string, Lock>();
  const queues = new Map<string, QueueEntry[]>();
  const subscriptions = new Set<string>();

  const read = <T>(key: string): T | null => {
    const entry = values.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== 0 && entry.expiresAt <= Date.now()) {
      values.delete(key);
      return null;
    }
    return entry.value as T;
  };
  const write = (key: string, value: unknown, ttlMs?: number) =>
    values.set(key, {
      value,
      expiresAt: ttlMs === undefined ? 0 : Date.now() + ttlMs,
    });

  return {
    async acquireLock(threadId, ttlMs) {
      const held = locks.get(threadId);
      if (held && held.expiresAt > Date.now()) return null;
      const lock: Lock = {
        threadId,
        token: `lock-${++tokens}`,
        expiresAt: Date.now() + ttlMs,
      };
      locks.set(threadId, lock);
      return lock;
    },
    async appendToList(key, value, options) {
      const list = [...(lists.get(key) ?? []), value];
      const max = options?.maxLength;
      lists.set(key, max ? list.slice(-max) : list);
    },
    async connect() {},
    async delete(key) {
      values.delete(key);
    },
    async dequeue(threadId) {
      return queues.get(threadId)?.shift() ?? null;
    },
    async disconnect() {},
    async enqueue(threadId, entry, maxSize) {
      const queue = [...(queues.get(threadId) ?? []), entry].slice(-maxSize);
      queues.set(threadId, queue);
      return queue.length;
    },
    async extendLock(lock, ttlMs) {
      const held = locks.get(lock.threadId);
      if (held?.token !== lock.token) return false;
      locks.set(lock.threadId, { ...held, expiresAt: Date.now() + ttlMs });
      return true;
    },
    async forceReleaseLock(threadId) {
      locks.delete(threadId);
    },
    async get<T>(key: string) {
      return read<T>(key);
    },
    async getList<T>(key: string) {
      return (lists.get(key) ?? []) as T[];
    },
    async isSubscribed(threadId) {
      return subscriptions.has(threadId);
    },
    async queueDepth(threadId) {
      return queues.get(threadId)?.length ?? 0;
    },
    async releaseLock(lock) {
      if (locks.get(lock.threadId)?.token === lock.token)
        locks.delete(lock.threadId);
    },
    async set(key, value, ttlMs) {
      write(key, value, ttlMs);
    },
    async setIfNotExists(key, value, ttlMs) {
      if (read(key) !== null) return false;
      write(key, value, ttlMs);
      return true;
    },
    async subscribe(threadId) {
      subscriptions.add(threadId);
    },
    async unsubscribe(threadId) {
      subscriptions.delete(threadId);
    },
  };
}

function setup() {
  const adapter = createWebAdapter({
    userName: "json-render-bot",
    getUser: (request) => {
      const id = request.headers.get("x-test-user");
      return id ? { id, name: id } : null;
    },
  });
  const chat = new Chat({
    userName: "json-render-bot",
    adapters: { web: adapter },
    state: createMemoryState(),
    logger: "silent",
  });
  return { adapter, chat };
}

const request = (body: unknown, user: string) =>
  new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-user": user },
    body: JSON.stringify(body),
  });

const conversation = "conv-1";

const userRequest = (user: string) =>
  request(
    {
      id: conversation,
      messages: [
        {
          id: "message-1",
          role: "user",
          parts: [{ type: "text", text: "Deploy v1.2.3" }],
        },
      ],
    },
    user,
  );

const actionRequest = (user: string, body: Record<string, unknown>) =>
  request({ type: "action", conversationId: conversation, ...body }, user);

// Every server-sent payload in an AI SDK UI message stream.
function frames(sse: string) {
  return sse
    .split("\n\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("data: ") && !line.includes("[DONE]"))
    .map(
      (line) => JSON.parse(line.slice("data: ".length)) as Record<string, any>,
    );
}

const cards = (sse: string) =>
  frames(sse).filter((frame) => frame.type === "data-card");

const pendingSpec: Spec = {
  root: "card",
  elements: {
    card: {
      type: "Card",
      props: { title: "Deploy v1.2.3 to production?" },
      children: ["summary", "controls"],
    },
    summary: {
      type: "Text",
      props: { content: "The canary ran for **30 minutes** with no errors." },
      children: [],
    },
    controls: {
      type: "Actions",
      props: {},
      children: ["rollout", "approve", "deny"],
    },
    rollout: {
      type: "Select",
      props: {
        id: "rollout",
        label: "Rollout strategy",
        options: [
          { label: "Canary 10%", value: "canary" },
          { label: "Full", value: "full" },
        ],
        initialOption: "canary",
      },
      children: [],
    },
    approve: {
      type: "Button",
      props: {
        id: "approve",
        label: "Approve",
        style: "primary",
        value: "approve",
        visibleTo: ["approver-1"],
      },
      children: [],
    },
    deny: {
      type: "Button",
      props: { id: "deny", label: "Deny", style: "danger" },
      children: [],
    },
  },
} as Spec;

const approvedCard: CardElement = {
  type: "card",
  title: "Deploy v1.2.3 to production?",
  children: [{ type: "text", content: "Approved by @approver-1" }],
};

describe("@chat-adapter/web data-card and verified actions (#1245)", () => {
  it("hides visibleTo controls per viewer and verifies inbound actions", async () => {
    const { adapter, chat } = setup();
    await chat.initialize();

    const posted = new Map<string, SentMessage>();
    const card = toCard(pendingSpec);
    chat.onDirectMessage(async (thread) => {
      posted.set(thread.id, await thread.post(card));
    });
    chat.onAction("approve", async (event) => {
      const sent = posted.get(event.threadId ?? "");
      if (sent) await sent.edit(approvedCard);
    });

    // viewer-2 is not an approver, so the server strips the button before the
    // card reaches the browser.
    const viewerResponse = await adapter.handleWebhook(userRequest("viewer-2"));
    expect(viewerResponse.status).toBe(200);
    const [viewerCard] = cards(await viewerResponse.text());
    expect(viewerCard).toBeDefined();
    const viewerActions = (viewerCard!.data as CardElement).children.find(
      (child) => child.type === "actions",
    ) as ActionsElement;
    expect(
      viewerActions.children.map((child) => [child.type, child.id]),
    ).toEqual([
      ["select", "rollout"],
      ["button", "deny"],
    ]);

    // The approver sees the button, without the visibility filter, and the card
    // converts back into a spec that renders the same card.
    const approverResponse = await adapter.handleWebhook(
      userRequest("approver-1"),
    );
    expect(approverResponse.status).toBe(200);
    const [approverCard] = cards(await approverResponse.text());
    expect(approverCard).toBeDefined();
    const data = approverCard!.data as CardElement;
    const approverActions = data.children.find(
      (child) => child.type === "actions",
    ) as ActionsElement;
    expect(approverActions.children).toContainEqual({
      type: "button",
      id: "approve",
      label: "Approve",
      style: "primary",
      value: "approve",
    });
    expect(JSON.stringify(data)).not.toContain("visibleTo");

    const converted = cardToSpec(data);
    expect(converted.root).toBe("card");
    expect(toCard(converted)).toEqual(data);

    // An action id the card never issued is rejected.
    const tampered = await adapter.handleWebhook(
      actionRequest("approver-1", {
        messageId: approverCard!.id,
        actionId: "delete-everything",
        value: "approve",
      }),
    );
    expect(tampered.status).toBe(403);
    expect(await tampered.json()).toEqual({
      error: "Action is not allowed for this card",
    });

    // A viewer that never received the button cannot act as the approver.
    const viewerAction = await adapter.handleWebhook(
      actionRequest("viewer-2", {
        messageId: approverCard!.id,
        actionId: "approve",
        value: "approve",
      }),
    );
    expect(viewerAction.status).toBe(403);
    expect(await viewerAction.json()).toEqual({
      error: "Unknown or expired card action",
    });

    // Even on the card the adapter posted for viewer-2, the hidden action id
    // was never issued, so the click is rejected.
    const hiddenOnOwnCard = await adapter.handleWebhook(
      actionRequest("viewer-2", {
        messageId: viewerCard!.id,
        actionId: "approve",
        value: "approve",
      }),
    );
    expect(hiddenOnOwnCard.status).toBe(403);
    expect(await hiddenOnOwnCard.json()).toEqual({
      error: "Action is not allowed for this card",
    });

    // A real action POST with an issued action id runs the handler and streams
    // the edited card back with the same part id.
    const accepted = await adapter.handleWebhook(
      actionRequest("approver-1", {
        messageId: approverCard!.id,
        actionId: "approve",
        value: "approve",
        values: { rollout: "canary" },
      }),
    );
    expect(accepted.status).toBe(200);
    const [edited] = cards(await accepted.text());
    expect(edited).toMatchObject({
      type: "data-card",
      id: approverCard!.id,
      data: approvedCard,
    });
  });

  it("passes the card inputs to the action handler", async () => {
    const { adapter, chat } = setup();
    await chat.initialize();

    const received: Record<string, unknown>[] = [];
    const posted = new Map<string, SentMessage>();
    chat.onDirectMessage(async (thread) => {
      posted.set(thread.id, await thread.post(toCard(pendingSpec)));
    });
    chat.onAction("approve", async (event) => {
      received.push({
        actionId: event.actionId,
        messageId: event.messageId,
        value: event.value,
        values: event.values,
        user: event.user.userId,
      });
      const sent = posted.get(event.threadId ?? "");
      if (sent) await sent.edit(approvedCard);
    });

    const first = await adapter.handleWebhook(userRequest("approver-1"));
    const [card] = cards(await first.text());
    const response = await adapter.handleWebhook(
      actionRequest("approver-1", {
        messageId: card!.id,
        actionId: "approve",
        value: "approve",
        values: { rollout: "full" },
      }),
    );

    expect(response.status).toBe(200);
    expect(received).toEqual([
      {
        actionId: "approve",
        messageId: card!.id,
        value: "approve",
        values: { rollout: "full" },
        user: "approver-1",
      },
    ]);
  });
});

const approvalSpec: Spec = {
  root: "card",
  elements: {
    card: {
      type: "Card",
      props: { title: "Deploy v2.1.0 to production" },
      children: ["summary", "kpis", "chart", "table", "controls"],
    },
    summary: {
      type: "Text",
      props: { content: "Canary ran for **30 minutes** with no errors." },
      children: [],
    },
    kpis: { type: "Fields", props: {}, children: ["window", "errors"] },
    window: {
      type: "Field",
      props: { label: "Canary window", value: "30 minutes" },
      children: [],
    },
    errors: {
      type: "Field",
      props: { label: "Errors", value: "0" },
      children: [],
    },
    chart: {
      type: "Chart",
      props: {
        title: "Error rate",
        chart: {
          type: "line",
          categories: ["0m", "15m", "30m"],
          series: [{ name: "Canary", values: [0, 0.1, 0] }],
        },
      },
      children: [],
    },
    table: {
      type: "Table",
      props: {
        headers: ["Check", "Result"],
        rows: [
          ["Smoke tests", "pass"],
          ["p95 latency", "310ms"],
        ],
        align: ["left", "right"],
      },
      children: [],
    },
    controls: {
      type: "Actions",
      props: {},
      children: ["rollout", "runbook", "approve", "deny"],
    },
    rollout: {
      type: "Select",
      props: {
        id: "rollout",
        label: "Rollout strategy",
        options: [
          { label: "Canary 10%", value: "canary" },
          { label: "Full", value: "full" },
        ],
        initialOption: "canary",
      },
      children: [],
    },
    runbook: {
      type: "LinkButton",
      props: { label: "Open runbook", url: "https://example.com/runbook" },
      children: [],
    },
    approve: {
      type: "Button",
      props: { id: "approve", label: "Approve", style: "primary" },
      children: [],
    },
    deny: {
      type: "Button",
      props: { id: "deny", label: "Deny", style: "danger" },
      children: [],
    },
  },
} as Spec;

const webhookUrl = "https://workflow.example.com/approval";

describe("chat/workflow approval cards (#1246, #1248)", () => {
  const actionsOf = (card: CardElement) =>
    card.children.find((child) => child.type === "actions") as ActionsElement;

  it("wires the callback URL and approver visibility onto a custom card", () => {
    const pending = buildApprovalCard(
      { card: toCard(approvalSpec), approvers: ["U_APPROVER"] },
      webhookUrl,
    );

    expect(actionsOf(pending).children).toContainEqual({
      type: "button",
      id: "approve",
      label: "Approve",
      style: "primary",
      callbackUrl: webhookUrl,
      visibleTo: ["U_APPROVER"],
    });
    expect(actionsOf(pending).children).toContainEqual({
      type: "button",
      id: "deny",
      label: "Deny",
      style: "danger",
      callbackUrl: webhookUrl,
      visibleTo: ["U_APPROVER"],
    });
    const slack = cardToSlackBlocks(pending as never);
    const actions = slack.find(
      (block) => block.type === "actions",
    ) as unknown as {
      elements: { action_id: string; visible_to_user_ids?: string[] }[];
    };
    expect(
      actions.elements
        .filter(
          (element) =>
            element.action_id === "approve" || element.action_id === "deny",
        )
        .map((element) => element.visible_to_user_ids),
    ).toEqual([["U_APPROVER"], ["U_APPROVER"]]);
  });

  it("keeps the card body and drops the controls once resolved", () => {
    const card = toCard(approvalSpec);
    const resolved = buildResolvedCard({ card }, "Approved by @alice");

    expect(resolved.children.map((child) => child.type)).toEqual([
      "text",
      "fields",
      "chart",
      "table",
      "actions",
      "text",
    ]);
    expect(actionsOf(resolved).children).toEqual([
      {
        type: "link-button",
        id: "link-https://example.com/runbook",
        label: "Open runbook",
        url: "https://example.com/runbook",
      },
    ]);
    expect(JSON.stringify(resolved)).not.toContain('"button"');
    expect(JSON.stringify(resolved)).not.toContain('"select"');
    expect(resolved.children.at(-1)).toEqual({
      type: "text",
      content: "Approved by @alice",
      style: undefined,
    });
    expect(resolved.children.at(2)).toEqual(
      card.children.find((child) => child.type === "chart"),
    );
  });
});

describe("@chat-adapter/slack visible_to_user_ids (#1248)", () => {
  const buttonCard = (visibleTo: string[]) =>
    toCard({
      root: "card",
      elements: {
        card: {
          type: "Card",
          props: { title: "Deploy approval" },
          children: ["controls"],
        },
        controls: { type: "Actions", props: {}, children: ["approve"] },
        approve: {
          type: "Button",
          props: { id: "approve", label: "Approve", visibleTo },
          children: [],
        },
      },
    });

  const visibleToOf = (card: CardElement) => {
    const actions = cardToSlackBlocks(card as never).find(
      (block) => block.type === "actions",
    ) as unknown as { elements: { visible_to_user_ids?: string[] }[] };
    return actions.elements[0]!.visible_to_user_ids;
  };

  it("emits up to ten unique ids and dedupes repeats", () => {
    for (let count = 1; count <= 10; count++) {
      const ids = Array.from({ length: count }, (_, index) => `U${index}`);
      expect(visibleToOf(buttonCard(ids))).toEqual(ids);
    }
    expect(visibleToOf(buttonCard(["U1", "U1", "U2", "U2", "U1"]))).toEqual([
      "U1",
      "U2",
    ]);
  });

  it("rejects more than ten unique ids", () => {
    const ids = Array.from({ length: 11 }, (_, index) => `U${index}`);
    expect(() => visibleToOf(buttonCard(ids))).toThrow(
      /at most 10 unique user IDs/,
    );
  });
});
