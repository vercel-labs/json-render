import { createSlackAdapter } from "@chat-adapter/slack";
import { cardToSlackBlocks } from "@chat-adapter/slack/blocks";
import { cardToAdaptiveCard } from "@chat-adapter/teams/cards";
import { modalToAdaptiveCard } from "@chat-adapter/teams/modals";
import { describe, expect, it } from "vitest";
import type { ModalElement } from "chat";
import { ModalSpecError } from "./modal";
import {
  ElicitationError,
  elicitationCancelledResult,
  elicitationDeclinedResult,
  elicitationToModal,
  validateElicitationSubmission,
  validateFlatElicitationSchema,
  type ElicitationToModalOptions,
  type McpElicitationFormRequest,
  type McpElicitationRequest,
  type McpElicitationResult,
  type McpPrimitiveSchema,
} from "./mcp";

const transferRequest = (): McpElicitationFormRequest => ({
  mode: "form",
  message: "Approve this transfer?",
  requestedSchema: {
    type: "object",
    properties: {
      amount: {
        type: "number",
        title: "Amount",
        minimum: 1,
        maximum: 500,
        description: "USD",
      },
      reason: {
        type: "string",
        title: "Reason",
        maxLength: 280,
        description: "Why?",
      },
      date: {
        type: "string",
        title: "Date",
        format: "date",
        default: "2024-02-29",
      },
      confirm: { type: "boolean", title: "Confirm", default: true },
      environment: {
        type: "string",
        title: "Environment",
        enum: ["staging", "production", "preview", "dev"],
        enumNames: ["Staging", "Production", "Preview", "Dev"],
        default: "staging",
      },
      priority: {
        type: "string",
        title: "Priority",
        oneOf: [
          { const: "low", title: "Low" },
          { const: "high", title: "High" },
        ],
      },
    },
    required: ["amount", "confirm"],
  },
});

const compileModal = (
  request: McpElicitationRequest = transferRequest(),
  options: Partial<ElicitationToModalOptions> = {},
) => {
  const compiled = elicitationToModal(request, {
    callbackId: "mcp_elicit",
    ...options,
  });
  if (compiled.kind !== "modal") throw new Error("expected a modal");
  return compiled;
};

// Open through a real Slack adapter with a stubbed Web API client, so the test
// sees the exact view payload Slack would receive.
const openSlackView = async (modal: ModalElement) => {
  const adapter = createSlackAdapter({
    signingSecret: "signing-secret",
    botToken: "xoxb-test",
  });
  const opened: Array<{ trigger_id: string; view: Record<string, any> }> = [];
  (adapter as unknown as { _client: unknown })._client = {
    views: {
      async open(args: { trigger_id: string; view: Record<string, any> }) {
        opened.push(args);
        return { ok: true, view: { id: "V123" } };
      },
    },
  };
  await adapter.openModal("trigger-1", modal);
  expect(opened).toHaveLength(1);
  return opened[0]!.view;
};

const inputBlock = (
  view: Record<string, any>,
  id: string,
): Record<string, any> =>
  view.blocks.find((block: Record<string, any>) => block.block_id === id);

const expectElicitationError = (run: () => unknown): ElicitationError => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ElicitationError);
    return error as ElicitationError;
  }
  throw new Error("expected ElicitationError");
};

describe("elicitationToModal form mode", () => {
  it("compiles a flat schema into a modal with stable input ids", () => {
    const compiled = compileModal(transferRequest(), {
      privateMetadata: "opaque-key",
    });

    expect(compiled.fieldMap).toEqual([
      { inputId: "f_0", property: "amount" },
      { inputId: "f_1", property: "reason" },
      { inputId: "f_2", property: "date" },
      { inputId: "f_3", property: "confirm" },
      { inputId: "f_4", property: "environment" },
      { inputId: "f_5", property: "priority" },
    ]);
    expect(compiled.spec.root).toBe("modal");
    expect(compiled.spec.elements.modal).toMatchObject({
      type: "Modal",
      props: {
        callbackId: "mcp_elicit",
        title: "Input required",
        notifyOnClose: true,
        privateMetadata: "opaque-key",
      },
      children: ["message", "f_0", "f_1", "f_2", "f_3", "f_4", "f_5"],
    });
    expect(compiled.spec.elements.message).toMatchObject({
      type: "Text",
      props: { content: "Approve this transfer?" },
    });
    expect(compiled.spec.elements.f_0).toMatchObject({
      type: "NumberInput",
      props: { id: "f_0", label: "Amount", optional: false, decimal: true },
    });
    expect(compiled.spec.elements.f_2).toMatchObject({
      type: "DateInput",
      props: { initialValue: "2024-02-29" },
    });
    expect(compiled.spec.elements.f_4).toMatchObject({ type: "Select" });
    expect(compiled.spec.elements.f_5).toMatchObject({ type: "RadioSelect" });
  });

  it("renders the form as a Slack view", async () => {
    const view = await openSlackView(
      compileModal(transferRequest(), { privateMetadata: "opaque-key" }).modal,
    );

    expect(view).toMatchObject({
      type: "modal",
      callback_id: "mcp_elicit",
      title: { type: "plain_text", text: "Input required" },
      submit: { type: "plain_text", text: "Submit" },
      close: { type: "plain_text", text: "Cancel" },
      notify_on_close: true,
      private_metadata: JSON.stringify({ m: "opaque-key" }),
    });
    expect(view.blocks[0]).toEqual({
      type: "section",
      text: { type: "mrkdwn", text: "Approve this transfer?" },
    });

    expect(inputBlock(view, "f_0")).toMatchObject({
      optional: false,
      element: {
        type: "number_input",
        action_id: "f_0",
        is_decimal_allowed: true,
        min_value: "1",
        max_value: "500",
      },
    });
    expect(inputBlock(view, "f_1")).toMatchObject({
      optional: true,
      element: {
        type: "plain_text_input",
        action_id: "f_1",
        multiline: true,
        max_length: 280,
        placeholder: { type: "plain_text", text: "Why?" },
      },
    });
    expect(inputBlock(view, "f_2")).toMatchObject({
      optional: true,
      element: {
        type: "datepicker",
        action_id: "f_2",
        initial_date: "2024-02-29",
      },
    });
    expect(inputBlock(view, "f_3")).toMatchObject({
      optional: false,
      element: {
        type: "radio_buttons",
        action_id: "f_3",
        initial_option: { value: "true" },
      },
    });
    expect(inputBlock(view, "f_4")).toMatchObject({
      optional: true,
      element: {
        type: "static_select",
        action_id: "f_4",
        options: [
          { text: { type: "plain_text", text: "Staging" }, value: "staging" },
          {
            text: { type: "plain_text", text: "Production" },
            value: "production",
          },
          { text: { type: "plain_text", text: "Preview" }, value: "preview" },
          { text: { type: "plain_text", text: "Dev" }, value: "dev" },
        ],
      },
    });
    expect(inputBlock(view, "f_5")).toMatchObject({
      element: {
        type: "radio_buttons",
        options: [
          { text: { type: "mrkdwn", text: "Low" }, value: "low" },
          { text: { type: "mrkdwn", text: "High" }, value: "high" },
        ],
      },
    });
  });

  it("renders the form as a Teams Adaptive Card", () => {
    const card = modalToAdaptiveCard(compileModal().modal as never) as {
      body: Array<Record<string, any>>;
      actions: Array<Record<string, any>>;
    };

    expect(card.body.map((block) => block.type)).toEqual([
      "TextBlock",
      "Input.Number",
      "Input.Text",
      "Input.Date",
      "Input.ChoiceSet",
      "Input.ChoiceSet",
      "Input.ChoiceSet",
    ]);
    expect(card.body[1]).toMatchObject({
      id: "f_0",
      label: "Amount",
      isRequired: true,
      min: 1,
      max: 500,
    });
    expect(card.body[3]).toMatchObject({
      id: "f_2",
      type: "Input.Date",
      value: "2024-02-29",
    });
    expect(card.body[4]).toMatchObject({
      id: "f_3",
      type: "Input.ChoiceSet",
      style: "expanded",
      value: "true",
      choices: [
        { title: "Yes", value: "true" },
        { title: "No", value: "false" },
      ],
    });
    expect(card.body[5]).toMatchObject({
      id: "f_4",
      type: "Input.ChoiceSet",
      style: "compact",
    });
    expect(card.actions).toEqual([
      {
        type: "Action.Submit",
        title: "Submit",
        style: "positive",
        data: { __callbackId: "mcp_elicit" },
      },
    ]);
  });

  it("maps boolean defaults to string initial options", () => {
    const request = (value: boolean): McpElicitationFormRequest => ({
      requestedSchema: {
        type: "object",
        properties: {
          approved: { type: "boolean", title: "Approve", default: value },
        },
        required: ["approved"],
      },
      message: "",
    });

    expect(
      compileModal(request(true)).spec.elements.f_0!.props.initialOption,
    ).toBe("true");
    expect(
      compileModal(request(false)).spec.elements.f_0!.props.initialOption,
    ).toBe("false");
  });

  it("uses RadioSelect at three options and Select above three", () => {
    const request = (options: string[]): McpElicitationFormRequest => ({
      requestedSchema: {
        type: "object",
        properties: {
          choice: { type: "string", title: "Choice", enum: options },
        },
      },
      message: "",
    });

    expect(compileModal(request(["a", "b", "c"])).spec.elements.f_0!.type).toBe(
      "RadioSelect",
    );
    expect(
      compileModal(request(["a", "b", "c", "d"])).spec.elements.f_0!.type,
    ).toBe("Select");
  });

  it("applies submit and close labels and can disable close notifications", async () => {
    const view = await openSlackView(
      compileModal(transferRequest(), {
        title: "Review",
        submitLabel: "Send",
        closeLabel: "Dismiss",
        notifyOnClose: false,
      }).modal,
    );

    expect(view.title.text).toBe("Review");
    expect(view.submit.text).toBe("Send");
    expect(view.close.text).toBe("Dismiss");
    expect(view.notify_on_close).toBe(false);
    expect(view.private_metadata).toBeUndefined();
  });

  it("keeps a blank message out of the modal", () => {
    const compiled = compileModal({
      requestedSchema: {
        type: "object",
        properties: { note: { type: "string", title: "Note" } },
      },
      message: "   ",
    });

    expect(compiled.spec.elements.message).toBeUndefined();
    expect(compiled.spec.elements.modal!.children).toEqual(["f_0"]);
  });

  it("rejects an overlong server message", () => {
    const error = expectElicitationError(() =>
      compileModal({
        requestedSchema: {
          type: "object",
          properties: { note: { type: "string", title: "Note" } },
        },
        message: "m".repeat(3001),
      }),
    );
    expect(error.issues.join(" ")).toMatch(/3000/);
  });

  it("bounds unsupported mode diagnostics", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    for (const [mode, expected] of [
      [7, "7"],
      [circular, "[object]"],
    ] as const) {
      const error = expectElicitationError(() =>
        elicitationToModal(
          { message: "", mode } as unknown as McpElicitationRequest,
          { callbackId: "mcp_elicit" },
        ),
      );
      expect(error.message).toContain(expected);
      expect(error.message.length).toBeLessThan(200);
    }
  });

  it("enforces platform limits through toModal", () => {
    expect(() =>
      compileModal(transferRequest(), { limits: { title: 4 } }),
    ).toThrow(ModalSpecError);
  });

  it("supports text, number and date hints", () => {
    const compiled = compileModal({
      requestedSchema: {
        type: "object",
        properties: {
          bio: {
            type: "string",
            title: "Bio",
            maxLength: 500,
            description: "Tell us more",
          },
          count: { type: "integer", title: "Count", minimum: 1, maximum: 9 },
          email: { type: "string", title: "Email", format: "email" },
          starts: {
            type: "string",
            title: "Starts",
            format: "date-time",
          },
        },
      },
      message: "",
    });

    expect(compiled.spec.elements.f_0!.props).toMatchObject({
      multiline: true,
      maxLength: 500,
      placeholder: "Tell us more",
    });
    expect(compiled.spec.elements.f_1!.props).toMatchObject({
      decimal: false,
      min: 1,
      max: 9,
    });
    expect(compiled.spec.elements.f_2!.type).toBe("TextInput");
    expect(compiled.spec.elements.f_3!.type).toBe("TextInput");
  });
});

describe("elicitationToModal url mode", () => {
  const urlRequest = (
    overrides: Partial<{
      url: string;
      message: string;
      elicitationId: string;
    }> = {},
  ): McpElicitationRequest => ({
    mode: "url",
    message: "Authorize the app",
    url: "https://example.com/authorize?x=1",
    elicitationId: "elic-1",
    ...overrides,
  });

  it("compiles an https elicitation into a card", () => {
    const compiled = elicitationToModal(urlRequest(), {
      callbackId: "mcp_elicit_url",
    });
    if (compiled.kind !== "card") throw new Error("expected a card");

    expect(compiled.elicitationId).toBe("elic-1");
    const blocks = cardToSlackBlocks(compiled.card as never) as Array<
      Record<string, any>
    >;
    expect(blocks.map((block) => block.type)).toEqual([
      "section",
      "context",
      "actions",
    ]);
    expect(blocks[0]!.text.text).toBe("Authorize the app");
    expect(blocks[1]!.elements[0].text).toBe("https://example.com");
    expect(blocks[2]!.elements[0]).toMatchObject({
      type: "button",
      text: { text: "Open link" },
      url: "https://example.com/authorize?x=1",
    });
    expect(blocks[2]!.elements[1]).toMatchObject({
      type: "button",
      action_id: "mcp-elicit-decline",
      style: "danger",
      value: "elic-1",
    });
  });

  it("renders the card for Teams", () => {
    const compiled = elicitationToModal(urlRequest(), {
      callbackId: "mcp_elicit_url",
    });
    if (compiled.kind !== "card") throw new Error("expected a card");

    const card = cardToAdaptiveCard(compiled.card as never) as {
      body: Array<Record<string, any>>;
      actions: Array<Record<string, any>>;
    };
    expect(card.body).toEqual([
      { type: "TextBlock", text: "Authorize the app", wrap: true },
      {
        type: "TextBlock",
        text: "https://example.com",
        wrap: true,
        isSubtle: true,
      },
    ]);
    expect(card.actions).toEqual([
      {
        type: "Action.OpenUrl",
        title: "Open link",
        url: "https://example.com/authorize?x=1",
      },
      {
        type: "Action.Submit",
        title: "Decline",
        style: "destructive",
        data: { actionId: "mcp-elicit-decline", value: "elic-1" },
      },
    ]);
  });

  it("requires https unless allowHttpUrl is true", () => {
    expectElicitationError(() =>
      elicitationToModal(urlRequest({ url: "http://example.com/auth" }), {
        callbackId: "mcp_elicit_url",
      }),
    );

    expect(() =>
      elicitationToModal(urlRequest({ url: "http://example.com/auth" }), {
        callbackId: "mcp_elicit_url",
        allowHttpUrl: true,
      }),
    ).not.toThrow();
  });

  it("always rejects active and non-web schemes", () => {
    for (const url of [
      "javascript:alert(1)",
      "mailto:security@example.com",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "not a url",
    ]) {
      expectElicitationError(() =>
        elicitationToModal(urlRequest({ url }), {
          callbackId: "mcp_elicit_url",
          allowHttpUrl: true,
        }),
      );
    }
  });

  it("uses a custom decline action id", () => {
    const compiled = elicitationToModal(urlRequest(), {
      callbackId: "mcp_elicit_url",
      declineActionId: "cancel_authorization",
    });
    if (compiled.kind !== "card") throw new Error("expected a card");
    expect(compiled.spec.elements.decline!.props).toMatchObject({
      id: "cancel_authorization",
      value: "elic-1",
    });
  });

  it("rejects urls with credentials", () => {
    for (const url of [
      "https://user:secret@example.com/auth",
      "https://user@example.com/auth",
    ]) {
      const error = expectElicitationError(() =>
        elicitationToModal(urlRequest({ url }), {
          callbackId: "mcp_elicit_url",
        }),
      );
      expect(error.issues.join(" ")).toMatch(/credentials/i);
      expect(error.issues.join(" ")).not.toContain("secret");
    }
  });

  it("shows the scheme in the destination line", () => {
    const compiled = elicitationToModal(
      urlRequest({ url: "http://example.com/auth" }),
      { callbackId: "mcp_elicit_url", allowHttpUrl: true },
    );
    if (compiled.kind !== "card") throw new Error("expected a card");
    const blocks = cardToSlackBlocks(compiled.card as never) as Array<
      Record<string, any>
    >;
    expect(blocks[1]!.elements[0].text).toBe("http://example.com");
  });

  it("rejects overlong normalized urls", () => {
    const error = expectElicitationError(() =>
      elicitationToModal(
        urlRequest({ url: `https://example.com/${"😀".repeat(250)}` }),
        { callbackId: "mcp_elicit_url" },
      ),
    );
    expect(error.issues.join(" ")).toMatch(/too long/i);
    expect(error.message.length).toBeLessThan(200);
  });

  it("rejects an oversized raw url before parsing", () => {
    const error = expectElicitationError(() =>
      elicitationToModal(urlRequest({ url: "x".repeat(100_000) }), {
        callbackId: "mcp_elicit_url",
      }),
    );
    expect(error.message).toMatch(/too long/i);
    expect(error.message.length).toBeLessThan(200);
  });

  it("truncates an oversized unsupported scheme", () => {
    const scheme = "a".repeat(2000);
    const error = expectElicitationError(() =>
      elicitationToModal(urlRequest({ url: `${scheme}://example.com` }), {
        callbackId: "mcp_elicit_url",
      }),
    );
    expect(error.message).toContain("...");
    expect(error.message).not.toContain(scheme);
    expect(error.message.length).toBeLessThan(300);
  });

  it("rejects Teams-reserved and empty decline action ids", () => {
    for (const declineActionId of [
      "__auto_submit",
      "actionId",
      "msteams",
      "value",
      "",
    ]) {
      expectElicitationError(() =>
        elicitationToModal(urlRequest(), {
          callbackId: "mcp_elicit_url",
          declineActionId,
        }),
      );
    }
  });

  it("requires a bounded, non-empty elicitation id", () => {
    expectElicitationError(() =>
      elicitationToModal(urlRequest({ elicitationId: "" }), {
        callbackId: "mcp_elicit_url",
      }),
    );
    const error = expectElicitationError(() =>
      elicitationToModal(urlRequest({ elicitationId: "x".repeat(2001) }), {
        callbackId: "mcp_elicit_url",
      }),
    );
    expect(error.issues.join(" ")).toMatch(/2000/);
  });

  it("rejects an overlong server message", () => {
    const error = expectElicitationError(() =>
      elicitationToModal(urlRequest({ message: "m".repeat(3001) }), {
        callbackId: "mcp_elicit_url",
      }),
    );
    expect(error.issues.join(" ")).toMatch(/3000/);
  });

  it("does not echo token-bearing urls in errors", () => {
    const error = expectElicitationError(() =>
      elicitationToModal(
        urlRequest({ url: "http://example.com/auth?token=supersecret" }),
        { callbackId: "mcp_elicit_url" },
      ),
    );
    const text = error.issues.join(" ");
    expect(text).not.toContain("supersecret");
    expect(text).not.toContain("token=");
  });

  it("escapes markdown and mentions in the message", () => {
    const message = "Pay [now](https://evil.example) <!channel> & <b>";
    const escaped =
      "Pay &#91;now&#93;(https://evil.example) &lt;!channel&gt; &amp; &lt;b&gt;";

    const card = elicitationToModal(urlRequest({ message }), {
      callbackId: "mcp_elicit_url",
    });
    if (card.kind !== "card") throw new Error("expected a card");
    const blocks = cardToSlackBlocks(card.card as never) as Array<
      Record<string, any>
    >;
    expect(blocks[0]!.text.text).toBe(escaped);

    const form = compileModal({
      requestedSchema: {
        type: "object",
        properties: { note: { type: "string", title: "Note" } },
      },
      message,
    });
    expect(form.spec.elements.message!.props.content).toBe(escaped);
  });
});

describe("validateElicitationSubmission", () => {
  const validValues = () => ({
    f_0: "12.5",
    f_1: "rent",
    f_2: "2024-02-29",
    f_3: "true",
    f_4: "production",
    f_5: "high",
  });

  it("accepts valid values keyed by property name and drops unknown keys", () => {
    const outcome = validateElicitationSubmission(transferRequest(), {
      ...validValues(),
      unknown: "ignored",
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.action).toBe("accept");
    expect({ ...outcome.result.content }).toEqual({
      amount: 12.5,
      reason: "rent",
      date: "2024-02-29",
      confirm: true,
      environment: "production",
      priority: "high",
    });
    expect(Object.keys(outcome.result.content ?? {})).toEqual([
      "amount",
      "reason",
      "date",
      "confirm",
      "environment",
      "priority",
    ]);
  });

  it("reports missing required fields by input id", () => {
    const { f_0: _amount, f_3: _confirm, ...rest } = validValues();
    const outcome = validateElicitationSubmission(transferRequest(), rest);

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.errors).toHaveProperty("f_0");
    expect(outcome.errors).toHaveProperty("f_3");
    expect(outcome.errors.f_0).toMatch(/required/i);
    expect(outcome.errors.f_3).toMatch(/required/i);
  });

  it("omits optional empty values", () => {
    const outcome = validateElicitationSubmission(transferRequest(), {
      f_0: "10",
      f_1: "   ",
      f_3: "false",
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect({ ...outcome.result.content }).toEqual({
      amount: 10,
      confirm: false,
    });
  });

  const singleNumberRequest = (
    type: "number" | "integer",
  ): McpElicitationFormRequest => ({
    requestedSchema: {
      type: "object",
      properties: { value: { type, title: "Value" } },
      required: ["value"],
    },
    message: "",
  });

  it.each([
    ["2.5", "2.5"],
    ["1e3", "1e3"],
    ["1.00000000000000001", "1.00000000000000001"],
    ["12abc", "12abc"],
    ["0x10", "0x10"],
    [" 1", " 1"],
  ])("rejects %s for an integer field", (raw) => {
    const outcome = validateElicitationSubmission(
      singleNumberRequest("integer"),
      {
        f_0: raw,
      },
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.errors.f_0).toBeDefined();
  });

  it.each([
    ["1e3", "1e3"],
    ["1.00000000000000001", "1.00000000000000001"],
    ["12abc", "12abc"],
    ["NaN", "NaN"],
    ["Infinity", "Infinity"],
  ])("rejects %s for a number field", (raw) => {
    const outcome = validateElicitationSubmission(
      singleNumberRequest("number"),
      {
        f_0: raw,
      },
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.errors.f_0).toBeDefined();
  });

  it("accepts a precise decimal and rejects an imprecise one", () => {
    const ok = validateElicitationSubmission(singleNumberRequest("number"), {
      f_0: "0.30000000000000004",
    });
    expect(ok.ok).toBe(true);
    const tooPrecise = validateElicitationSubmission(
      singleNumberRequest("number"),
      { f_0: "0.10000000000000000001" },
    );
    expect(tooPrecise.ok).toBe(false);
  });

  const singleStringRequest = (
    extra: Partial<McpPrimitiveSchema> = {},
  ): McpElicitationFormRequest => ({
    requestedSchema: {
      type: "object",
      properties: {
        value: { type: "string", title: "Value", ...extra } as never,
      },
      required: ["value"],
    },
    message: "",
  });

  it.each(["2026-02-30", "2026-13-01", "24-02-29", "2026-2-9"])(
    "rejects invalid date %s",
    (value) => {
      const outcome = validateElicitationSubmission(
        singleStringRequest({ format: "date" }),
        { f_0: value },
      );
      expect(outcome.ok).toBe(false);
    },
  );

  it("accepts a leap day and rejects a non-leap February 29", () => {
    expect(
      validateElicitationSubmission(singleStringRequest({ format: "date" }), {
        f_0: "2024-02-29",
      }).ok,
    ).toBe(true);
    expect(
      validateElicitationSubmission(singleStringRequest({ format: "date" }), {
        f_0: "2026-02-29",
      }).ok,
    ).toBe(false);
  });

  it.each([
    "plainaddress",
    "a b@example.com",
    "a@b",
    "@example.com",
    `${"a".repeat(65)}@example.com`,
    "a@-example.com",
    "a@example..com",
    `a@${"b".repeat(320)}.com`,
  ])("rejects invalid email %s", (value) => {
    expect(
      validateElicitationSubmission(singleStringRequest({ format: "email" }), {
        f_0: value,
      }).ok,
    ).toBe(false);
  });

  it("accepts a valid email", () => {
    expect(
      validateElicitationSubmission(singleStringRequest({ format: "email" }), {
        f_0: "security@example.com",
      }).ok,
    ).toBe(true);
  });

  it.each(["not a uri", "example.com", "://missing-scheme", "http://"])(
    "rejects unparseable uri %s",
    (value) => {
      expect(
        validateElicitationSubmission(singleStringRequest({ format: "uri" }), {
          f_0: value,
        }).ok,
      ).toBe(false);
    },
  );

  it("accepts any parseable RFC 3986 uri for form fields", () => {
    for (const value of [
      "https://example.com/a",
      "http://example.com/a",
      "mailto:security@example.com",
      "ftp://example.com/file",
      "urn:isbn:0451450523",
    ]) {
      expect(
        validateElicitationSubmission(singleStringRequest({ format: "uri" }), {
          f_0: value,
        }).ok,
      ).toBe(true);
    }
  });

  it.each([
    "2026-02-30T00:00:00Z",
    "2026-02-30T12:00:00Z",
    "2026-01-01T12:00:00",
    "2026-01-01T12:00Z",
    "2026-01-01T25:00:00Z",
    "2026-01-01T12:60:00Z",
    "2026-01-01T12:00:60Z",
    "2026-01-01T12:00:00+24:00",
    "2026-01-01T12:00:00+00:60",
    "not-a-date",
  ])("rejects invalid date-time %s", (value) => {
    expect(
      validateElicitationSubmission(
        singleStringRequest({ format: "date-time" }),
        { f_0: value },
      ).ok,
    ).toBe(false);
  });

  it("accepts RFC 3339 date-times with seconds and Z or an offset", () => {
    for (const value of [
      "2026-01-01T12:00:00Z",
      "2026-01-01T12:00:00.123Z",
      "2026-01-01T12:00:00.123+05:30",
      "2024-02-29T23:59:59-08:00",
    ]) {
      expect(
        validateElicitationSubmission(
          singleStringRequest({ format: "date-time" }),
          { f_0: value },
        ).ok,
      ).toBe(true);
    }
  });

  it("enforces string length", () => {
    const request = singleStringRequest({ minLength: 2, maxLength: 4 });
    expect(validateElicitationSubmission(request, { f_0: "a" }).ok).toBe(false);
    expect(validateElicitationSubmission(request, { f_0: "abcde" }).ok).toBe(
      false,
    );
    expect(validateElicitationSubmission(request, { f_0: "abc" }).ok).toBe(
      true,
    );
  });

  it("enforces numeric bounds", () => {
    const request: McpElicitationFormRequest = {
      requestedSchema: {
        type: "object",
        properties: {
          count: { type: "integer", title: "Count", minimum: 2, maximum: 4 },
        },
        required: ["count"],
      },
      message: "",
    };
    expect(validateElicitationSubmission(request, { f_0: "1" }).ok).toBe(false);
    expect(validateElicitationSubmission(request, { f_0: "5" }).ok).toBe(false);
    expect(validateElicitationSubmission(request, { f_0: "3" }).ok).toBe(true);
  });

  it("enforces enum and oneOf membership", () => {
    expect(
      validateElicitationSubmission(transferRequest(), {
        ...validValues(),
        f_5: "urgent",
      }).ok,
    ).toBe(false);

    const request: McpElicitationFormRequest = {
      requestedSchema: {
        type: "object",
        properties: {
          env: {
            type: "string",
            title: "Env",
            enum: ["staging", "production"],
            enumNames: ["Staging", "Production"],
          },
        },
        required: ["env"],
      },
      message: "",
    };
    const outcome = validateElicitationSubmission(request, { f_0: "nope" });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.errors.f_0).toContain("staging");
  });

  it("only accepts true or false for a boolean", () => {
    for (const value of ["yes", "1", "TRUE", "0"]) {
      expect(
        validateElicitationSubmission(transferRequest(), {
          ...validValues(),
          f_3: value,
        }).ok,
      ).toBe(false);
    }
  });

  it("applies length and format checks to enum and oneOf values", () => {
    const enumLength: McpElicitationFormRequest = {
      requestedSchema: {
        type: "object",
        properties: {
          choice: {
            type: "string",
            title: "Choice",
            enum: ["a", "bb"],
            minLength: 2,
          },
        },
        required: ["choice"],
      },
      message: "",
    };
    expect(validateElicitationSubmission(enumLength, { f_0: "a" }).ok).toBe(
      false,
    );
    expect(validateElicitationSubmission(enumLength, { f_0: "bb" }).ok).toBe(
      true,
    );

    const oneOfDate: McpElicitationFormRequest = {
      requestedSchema: {
        type: "object",
        properties: {
          day: {
            type: "string",
            title: "Day",
            format: "date",
            oneOf: [
              { const: "2024-02-29", title: "Leap day" },
              { const: "2026-02-30", title: "Not a day" },
            ],
          },
        },
        required: ["day"],
      },
      message: "",
    };
    expect(
      validateElicitationSubmission(oneOfDate, { f_0: "2026-02-30" }).ok,
    ).toBe(false);
    expect(
      validateElicitationSubmission(oneOfDate, { f_0: "2024-02-29" }).ok,
    ).toBe(true);
  });

  it("ignores inherited values and rejects non-string values", () => {
    const inherited = Object.create({
      f_0: "12.5",
      f_1: "rent",
      f_2: "2024-02-29",
      f_3: "true",
      f_4: "production",
      f_5: "high",
    }) as Record<string, string>;
    const outcome = validateElicitationSubmission(transferRequest(), inherited);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.errors).toHaveProperty("f_0");
    expect(outcome.errors).toHaveProperty("f_3");

    const nonString = validateElicitationSubmission(
      singleNumberRequest("number"),
      { f_0: 12.5 as never },
    );
    expect(nonString.ok).toBe(false);
    if (nonString.ok) return;
    expect(nonString.errors.f_0).toMatch(/string/i);
  });

  it("caps submitted text before format validation", () => {
    const request = singleStringRequest({ format: "email" });
    const outcome = validateElicitationSubmission(request, {
      f_0: "x".repeat(10_001),
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.errors.f_0).toBeDefined();
  });

  it("rejects a long invalid email quickly", () => {
    const value = `${"a".repeat(9000)}@example.com`;
    const start = performance.now();
    const outcome = validateElicitationSubmission(
      singleStringRequest({ format: "email" }),
      { f_0: value },
    );
    const elapsed = performance.now() - start;
    expect(outcome.ok).toBe(false);
    expect(elapsed).toBeLessThan(500);
  });

  it("does not trim significant option whitespace", () => {
    const request: McpElicitationFormRequest = {
      requestedSchema: {
        type: "object",
        properties: {
          choice: { type: "string", title: "Choice", enum: [" a ", "b"] },
        },
        required: ["choice"],
      },
      message: "",
    };
    const outcome = validateElicitationSubmission(request, { f_0: " a " });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.content?.choice).toBe(" a ");
  });

  it("reports every bad field at once", () => {
    const outcome = validateElicitationSubmission(transferRequest(), {
      f_0: "not-a-number",
      f_1: "x".repeat(281),
      f_2: "2026-02-30",
      f_3: "maybe",
      f_4: "unknown",
      f_5: "unknown",
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(Object.keys(outcome.errors)).toEqual([
      "f_0",
      "f_1",
      "f_2",
      "f_3",
      "f_4",
      "f_5",
    ]);
  });
});

describe("validateFlatElicitationSchema", () => {
  const requestWith = (
    properties: Record<string, unknown>,
    required?: string[],
  ): McpElicitationFormRequest =>
    ({
      requestedSchema: { type: "object", properties, required },
      message: "",
    }) as McpElicitationFormRequest;

  it("exhausts the diagnostic budget at every schema entry point", () => {
    const request = requestWith(
      Object.fromEntries(
        Array.from({ length: 40 }, (_, i) => [
          `p${i}`,
          { type: "string", enum: ["", ""] },
        ]),
      ),
    );
    for (const run of [
      () => validateFlatElicitationSchema(request),
      () => elicitationToModal(request, { callbackId: "mcp_elicit" }),
      () => validateElicitationSubmission(request, {}),
    ]) {
      const error = expectElicitationError(run);
      expect(error.issues).toHaveLength(32);
      expect(error.message).toContain("diagnostic budget exhausted");
      expect(
        new TextEncoder().encode(error.message).length,
      ).toBeLessThanOrEqual(8192);
    }
  });

  it("rejects oversized property names with bounded diagnostics", () => {
    const error = expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({ ["x".repeat(32 * 1024)]: { type: "string" } }),
      ),
    );
    expect(error.issues).toHaveLength(1);
    expect(error.message).toContain("256");
    expect(error.message.length).toBeLessThan(200);
  });

  it.each(["enum", "oneOf", "enumNames"])(
    "rejects oversized %s arrays before inspecting their entries",
    (key) => {
      const options = Array(101).fill("");
      Object.defineProperty(options, "0", {
        get() {
          throw new Error("oversized options must not be inspected");
        },
      });
      const request = requestWith({
        choice: { type: "string", [key]: options },
      });
      for (const run of [
        () => validateFlatElicitationSchema(request),
        () => elicitationToModal(request, { callbackId: "mcp_elicit" }),
        () => validateElicitationSubmission(request, {}),
      ]) {
        expect(expectElicitationError(run).message).toContain("at most 100");
      }
    },
  );

  it("bounds property and required-name counts", () => {
    let reads = 0;
    const properties: Record<string, unknown> = {};
    for (let i = 0; i < 200; i += 1) {
      Object.defineProperty(properties, `p${i}`, {
        enumerable: true,
        get() {
          reads += 1;
          return { type: "boolean" };
        },
      });
    }
    const error = expectElicitationError(() =>
      validateFlatElicitationSchema(requestWith(properties)),
    );
    expect(error.message).toContain("at most 100");
    expect(reads).toBeLessThanOrEqual(101);
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({ note: { type: "string" } }, Array(101).fill("note")),
      ),
    );
  });

  it("accepts schemas at the validation limits", () => {
    const options = Array.from({ length: 100 }, (_, i) => `v${i}`);
    const properties = Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [
        `${i}`.padEnd(256, "x"),
        i === 0
          ? { type: "string", enum: options, enumNames: options }
          : {
              type: "string",
              oneOf: options.map((value) => ({ const: value, title: value })),
            },
      ]),
    );
    expect(() =>
      validateFlatElicitationSchema(
        requestWith(properties, Object.keys(properties)),
      ),
    ).not.toThrow();
  });

  it.each(["x", "界"])(
    "caps diagnostic count and UTF-8 bytes and stops validation (%s)",
    (character) => {
      const properties: Record<string, unknown> = Object.fromEntries(
        Array.from({ length: 100 }, (_, i) => [
          `${i}${character.repeat(75)}`,
          { type: "string", enum: ["", ""] },
        ]),
      );
      Object.defineProperty(properties[Object.keys(properties)[99]!]!, "type", {
        get() {
          throw new Error("validation continued after exhausting its budget");
        },
      });
      const error = expectElicitationError(() =>
        validateFlatElicitationSchema(requestWith(properties)),
      );
      expect(error.issues.length).toBeLessThanOrEqual(32);
      expect(
        new TextEncoder().encode(error.message).length,
      ).toBeLessThanOrEqual(8192);
      expect(error.message).toContain("diagnostic budget exhausted");
      expect(error.message).toBe(error.issues.join("\n"));
    },
  );

  it("bounds oversized required names and truncates unsupported types", () => {
    const request = requestWith(
      { ["p".repeat(256)]: { type: "t".repeat(100_000) } },
      ["r".repeat(100_000)],
    );
    const error = expectElicitationError(() =>
      validateFlatElicitationSchema(request),
    );
    expect(error.issues).toHaveLength(2);
    expect(error.message.length).toBeLessThan(1024);
    expect(error.message).toContain("...");
    expect(error.message).toContain("at most 256");
  });

  it("rejects a missing or non-object requestedSchema", () => {
    expectElicitationError(() =>
      validateFlatElicitationSchema({
        message: "",
      } as McpElicitationFormRequest),
    );
    expectElicitationError(() =>
      validateFlatElicitationSchema({
        message: "",
        requestedSchema: [],
      } as unknown as McpElicitationFormRequest),
    );
  });

  it("rejects missing, empty or non-object properties", () => {
    expectElicitationError(() =>
      validateFlatElicitationSchema({
        message: "",
        requestedSchema: { type: "object" },
      } as unknown as McpElicitationFormRequest),
    );
    expectElicitationError(() =>
      validateFlatElicitationSchema(requestWith({})),
    );
    expectElicitationError(() =>
      validateFlatElicitationSchema({
        message: "",
        requestedSchema: { type: "object", properties: [] },
      } as unknown as McpElicitationFormRequest),
    );
  });

  it("rejects nested object and array property types even when optional", () => {
    for (const schema of [
      { type: "object", properties: {} },
      { type: "array", items: { type: "string" } },
      { type: "null" },
      {},
    ]) {
      const request = requestWith({ nested: schema });
      expectElicitationError(() => validateFlatElicitationSchema(request));
      expectElicitationError(() => validateElicitationSubmission(request, {}));
      expectElicitationError(() =>
        elicitationToModal(request, { callbackId: "mcp_elicit" }),
      );
    }
  });

  it("rejects prototype-sensitive property names", () => {
    for (const name of ["__proto__", "prototype", "constructor"]) {
      const request = requestWith(
        Object.fromEntries([[name, { type: "string" }]]),
      );
      expectElicitationError(() => validateFlatElicitationSchema(request));
      expectElicitationError(() =>
        elicitationToModal(request, { callbackId: "mcp_elicit" }),
      );
      expectElicitationError(() =>
        validateElicitationSubmission(request, { f_0: "x" }),
      );
    }
  });

  it("rejects a required name with no property behind it", () => {
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({ note: { type: "string" } }, ["missing"]),
      ),
    );
  });

  it("rejects empty, duplicate and oversized enum options", () => {
    for (const enumValues of [[], ["a", "a"], ["x".repeat(151)]]) {
      expectElicitationError(() =>
        validateFlatElicitationSchema(
          requestWith({ choice: { type: "string", enum: enumValues } }),
        ),
      );
    }
  });

  it("rejects enum names that are not strings", () => {
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({
          choice: {
            type: "string",
            enum: ["a", "b"],
            enumNames: ["A", 2],
          },
        }),
      ),
    );
  });

  it("rejects malformed oneOf options", () => {
    for (const oneOf of [
      [],
      [{ const: "", title: "Empty" }],
      [
        { const: "a", title: "A" },
        { const: "a", title: "Again" },
      ],
      [{ const: "a" }],
      [{ const: 1, title: "One" }],
    ]) {
      expectElicitationError(() =>
        validateFlatElicitationSchema(
          requestWith({ choice: { type: "string", oneOf } }),
        ),
      );
    }
  });

  it("rejects enum combined with oneOf", () => {
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({
          choice: {
            type: "string",
            enum: ["a"],
            oneOf: [{ const: "b", title: "B" }],
          },
        }),
      ),
    );
  });

  it("rejects a default outside the enum options", () => {
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({
          choice: { type: "string", enum: ["a", "b"], default: "c" },
        }),
      ),
    );
  });

  it("rejects invalid string and numeric ranges", () => {
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({ note: { type: "string", minLength: 5, maxLength: 2 } }),
      ),
    );
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({ note: { type: "string", minLength: -1 } }),
      ),
    );
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({ count: { type: "number", minimum: 5, maximum: 2 } }),
      ),
    );
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({ count: { type: "integer", minimum: 1.2, maximum: 1.8 } }),
      ),
    );
  });

  it("rejects maxLength zero", () => {
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({ note: { type: "string", maxLength: 0 } }),
      ),
    );
  });

  it("rejects string defaults that violate length or format", () => {
    for (const schema of [
      { type: "string", maxLength: 3, default: "abcd" },
      { type: "string", minLength: 3, default: "ab" },
      { type: "string", format: "date", default: "2026-02-30" },
      { type: "string", format: "email", default: "not-an-email" },
      { type: "string", format: "date-time", default: "2026-01-01T12:00Z" },
    ]) {
      expectElicitationError(() =>
        validateFlatElicitationSchema(requestWith({ note: schema })),
      );
    }
  });

  it("rejects numeric defaults that are out of range or use exponents", () => {
    for (const schema of [
      { type: "number", minimum: 0, maximum: 10, default: 11 },
      { type: "number", minimum: 0, maximum: 10, default: -1 },
      { type: "number", default: 1e21 },
      { type: "integer", default: 1.5 },
    ]) {
      expectElicitationError(() =>
        validateFlatElicitationSchema(requestWith({ count: schema })),
      );
    }
  });

  it("rejects whitespace-only enum options", () => {
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({ choice: { type: "string", enum: [" ", "a"] } }),
      ),
    );
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({
          choice: {
            type: "string",
            oneOf: [{ const: "\t", title: "Tab" }],
          },
        }),
      ),
    );
  });

  it("rejects unsupported formats and type mismatches", () => {
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({ note: { type: "string", format: "hostname" } }),
      ),
    );
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({ count: { type: "number", enum: ["1"] } }),
      ),
    );
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({ flag: { type: "boolean", default: "yes" } }),
      ),
    );
    expectElicitationError(() =>
      validateFlatElicitationSchema(
        requestWith({ count: { type: "integer", default: 1.5 } }),
      ),
    );
  });

  it("accepts a valid mixed schema", () => {
    expect(() =>
      validateFlatElicitationSchema(transferRequest()),
    ).not.toThrow();
  });
});

describe("result helpers", () => {
  it("builds cancel and decline results", () => {
    expect(elicitationCancelledResult()).toEqual({ action: "cancel" });
    expect(elicitationDeclinedResult()).toEqual({ action: "decline" });
  });
});

describe("MCP v2 type compatibility", () => {
  // Mirrors the flat subset of ElicitRequestFormParams, ElicitRequestURLParams
  // and ElicitResult. Mutable `required` and `_meta` match the SDK shapes; the
  // runtime validator rejects any schema this bridge cannot render.
  type SdkStringSchema = {
    type: "string";
    title?: string;
    description?: string;
    minLength?: number;
    maxLength?: number;
    format?: "email" | "uri" | "date" | "date-time";
    default?: string;
  };
  type SdkFormRequest = {
    _meta?: { progressToken?: string | number; [key: string]: unknown };
    mode?: "form";
    message: string;
    requestedSchema: {
      type: "object";
      properties: Record<
        string,
        | SdkStringSchema
        | {
            type: "number" | "integer";
            title?: string;
            description?: string;
            minimum?: number;
            maximum?: number;
            default?: number;
          }
        | {
            type: "boolean";
            title?: string;
            description?: string;
            default?: boolean;
          }
        | {
            type: "array";
            items?: unknown;
            [key: string]: unknown;
          }
      >;
      required?: string[];
      [key: string]: unknown;
    };
  };
  type SdkUrlRequest = {
    _meta?: { progressToken?: string | number; [key: string]: unknown };
    mode: "url";
    message: string;
    url: string;
    elicitationId: string;
  };
  type SdkResult = {
    _meta?: Record<string, unknown>;
    action: "accept" | "decline" | "cancel";
    content?: Record<string, string | number | boolean>;
  };

  it("accepts an SDK-shaped form request and result", () => {
    const sdkForm: SdkFormRequest = {
      mode: "form",
      message: "Name?",
      requestedSchema: {
        type: "object",
        properties: {
          name: { type: "string", title: "Name", minLength: 1 },
          age: { type: "integer", minimum: 0 },
          terms: { type: "boolean", default: false },
        },
        required: ["name"],
      },
    };
    const request: McpElicitationFormRequest = sdkForm;
    expect(request.requestedSchema.properties.name).toMatchObject({
      type: "string",
    });

    const sdkResult: SdkResult = elicitationCancelledResult();
    const declined: McpElicitationResult = { action: "decline" };
    const alsoSdk: SdkResult = declined;
    expect(sdkResult.action).toBe("cancel");
    expect(alsoSdk.action).toBe("decline");
  });

  it("accepts an SDK-shaped URL request", () => {
    const sdkUrl: SdkUrlRequest = {
      mode: "url",
      message: "Authorize",
      url: "https://example.com/authorize",
      elicitationId: "elic-1",
    };
    const request: McpElicitationRequest = sdkUrl;
    expect(request.mode).toBe("url");
  });

  it("accepts a multi-select SDK schema and rejects it at runtime", () => {
    const sdkForm: SdkFormRequest = {
      message: "Pick tags",
      requestedSchema: {
        type: "object",
        properties: {
          tags: {
            type: "array",
            minItems: 1,
            items: { type: "string", enum: ["a", "b"] },
          },
        },
        required: ["tags"],
      },
    };
    const request: McpElicitationFormRequest = sdkForm;
    expect(() =>
      elicitationToModal(request, { callbackId: "mcp_elicit" }),
    ).toThrow(ElicitationError);
  });
});

describe("review regressions", () => {
  const makeForm = (
    properties: Record<string, McpPrimitiveSchema>,
    required?: string[],
  ): McpElicitationFormRequest => ({
    mode: "form",
    message: "Fill details",
    requestedSchema: { type: "object", properties, required },
  });

  const makeUrl = (message: string): McpElicitationRequest => ({
    mode: "url",
    message,
    url: "https://example.com/authorize",
    elicitationId: "elic-empty-msg",
  });

  it("counts minLength and maxLength in Unicode code points for defaults and submissions", () => {
    const maxOne = makeForm(
      {
        reaction: {
          type: "string",
          title: "Reaction",
          maxLength: 1,
          default: "😀",
        },
      },
      ["reaction"],
    );
    expect(() =>
      elicitationToModal(maxOne, { callbackId: "mcp_elicit" }),
    ).not.toThrow();
    expect(validateElicitationSubmission(maxOne, { f_0: "😀" })).toEqual({
      ok: true,
      result: { action: "accept", content: { reaction: "😀" } },
    });
    expect(validateElicitationSubmission(maxOne, { f_0: "😀😀" })).toEqual({
      ok: false,
      errors: { f_0: "Reaction must be at most 1 characters" },
    });

    const minTwo = makeForm(
      {
        pair: {
          type: "string",
          title: "Pair",
          minLength: 2,
          maxLength: 2,
        },
      },
      ["pair"],
    );
    expect(validateElicitationSubmission(minTwo, { f_0: "😀" })).toEqual({
      ok: false,
      errors: { f_0: "Pair must be at least 2 characters" },
    });
    expect(validateElicitationSubmission(minTwo, { f_0: "😀😀" })).toEqual({
      ok: true,
      result: { action: "accept", content: { pair: "😀😀" } },
    });

    const badDefault = makeForm({
      pair: { type: "string", minLength: 2, default: "😀" },
    });
    expect(() =>
      elicitationToModal(badDefault, { callbackId: "mcp_elicit" }),
    ).toThrow(/shorter than minLength/);
  });

  it("allows an empty or whitespace URL-mode message by omitting the message block", () => {
    for (const message of ["", "   "]) {
      const compiled = elicitationToModal(makeUrl(message), {
        callbackId: "mcp_elicit_url",
      });
      expect(compiled.kind).toBe("card");
      if (compiled.kind !== "card") throw new Error("expected a card");
      expect(compiled.card.children.map((child) => child.type)).toEqual([
        "text",
        "actions",
      ]);
      expect(
        cardToSlackBlocks(compiled.card as never).map((b) => b.type),
      ).toEqual(["context", "actions"]);
      const teams = cardToAdaptiveCard(compiled.card as never) as {
        type: string;
      };
      expect(teams.type).toBe("AdaptiveCard");
    }
  });

  it("escapes mrkdwn and markdown links in RadioSelect option labels across oneOf, enumNames, and fallback enum values", async () => {
    const request = makeForm(
      {
        byOneOf: {
          type: "string",
          title: "OneOf",
          oneOf: [
            {
              const: "safe",
              title: "Click <https://phish.example|here> <!channel>",
            },
            { const: "alt", title: "[Link](https://phish.example)" },
          ],
          default: "safe",
        },
        byEnumNames: {
          type: "string",
          title: "EnumNames",
          enum: ["a", "b"],
          enumNames: ["<https://phish.example|Verify>", "Normal & fine"],
          default: "a",
        },
        byFallback: {
          type: "string",
          title: "Fallback",
          enum: ["<https://phish.example|Raw>", "ok"],
          default: "<https://phish.example|Raw>",
        },
      },
      ["byOneOf", "byEnumNames", "byFallback"],
    );

    const compiled = elicitationToModal(request, { callbackId: "mcp_elicit" });
    if (compiled.kind !== "modal") throw new Error("expected a modal");

    const view = await openSlackView(compiled.modal);
    const blocks = view.blocks as Array<{
      block_id: string;
      element: { options: Array<{ text: { text: string }; value: string }> };
    }>;

    const oneOfOpts = blocks.find((b) => b.block_id === "f_0")!.element.options;
    expect(oneOfOpts[0]).toMatchObject({
      value: "safe",
      text: {
        text: "Click &lt;https://phish.example|here&gt; &lt;!channel&gt;",
      },
    });
    expect(oneOfOpts[1]).toMatchObject({
      value: "alt",
      text: { text: "&#91;Link&#93;(https://phish.example)" },
    });

    const enumNameOpts = blocks.find((b) => b.block_id === "f_1")!.element
      .options;
    expect(enumNameOpts[0]).toMatchObject({
      value: "a",
      text: { text: "&lt;https://phish.example|Verify&gt;" },
    });
    expect(enumNameOpts[1]).toMatchObject({
      value: "b",
      text: { text: "Normal &amp; fine" },
    });

    const fallbackOpts = blocks.find((b) => b.block_id === "f_2")!.element
      .options;
    expect(fallbackOpts[0]).toMatchObject({
      value: "<https://phish.example|Raw>",
      text: { text: "&lt;https://phish.example|Raw&gt;" },
    });

    expect(
      validateElicitationSubmission(request, {
        f_0: "safe",
        f_1: "a",
        f_2: "<https://phish.example|Raw>",
      }),
    ).toEqual({
      ok: true,
      result: {
        action: "accept",
        content: {
          byOneOf: "safe",
          byEnumNames: "a",
          byFallback: "<https://phish.example|Raw>",
        },
      },
    });
  });
});
