import type { Spec } from "@json-render/core";
import { createSlackAdapter } from "@chat-adapter/slack";
import {
  modalToAdaptiveCard,
  toTeamsTaskModuleResponse,
} from "@chat-adapter/teams/modals";
import { describe, expect, it } from "vitest";
import type { ModalElement } from "chat";
import { ModalSpecError, toModal } from "./index";

const editDeploy = (): Spec =>
  ({
    root: "modal",
    elements: {
      modal: {
        type: "Modal",
        props: {
          callbackId: "edit_deploy",
          title: "Edit deploy",
          submitLabel: "Save",
          closeLabel: "Dismiss",
          notifyOnClose: true,
          privateMetadata: '{"id":42}',
        },
        children: [
          "intro",
          "kpis",
          "note",
          "ship",
          "replicas",
          "env",
          "priority",
        ],
      },
      intro: {
        type: "Text",
        props: { content: "Update the **deploy** before ship." },
        children: [],
      },
      kpis: { type: "Fields", props: {}, children: ["owner"] },
      owner: {
        type: "Field",
        props: { label: "Owner", value: "ana" },
        children: [],
      },
      note: {
        type: "TextInput",
        props: {
          id: "note",
          label: "Note",
          placeholder: "What changed?",
          initialValue: "Hotfix",
          multiline: true,
          maxLength: 280,
          optional: true,
        },
        children: [],
      },
      ship: {
        type: "DateInput",
        props: {
          id: "ship_date",
          label: "Ship date",
          initialValue: "2024-02-29",
        },
        children: [],
      },
      replicas: {
        type: "NumberInput",
        props: {
          id: "replicas",
          label: "Replicas",
          initialValue: 2,
          min: 1,
          max: 10,
        },
        children: [],
      },
      env: {
        type: "Select",
        props: {
          id: "environment",
          label: "Environment",
          options: [
            { label: "Production", value: "production" },
            {
              label: "Preview",
              value: "preview",
              description: "Branch deploy",
            },
          ],
          initialOption: "preview",
          placeholder: "Pick one",
          optional: true,
        },
        children: [],
      },
      priority: {
        type: "RadioSelect",
        props: {
          id: "priority",
          label: "Priority",
          options: [
            { label: "Normal", value: "normal" },
            { label: "Urgent", value: "urgent" },
          ],
          initialOption: "normal",
        },
        children: [],
      },
    },
  }) as Spec;

const clone = () => structuredClone(editDeploy()) as any;

// Open the modal through a real Slack adapter with a stubbed Web API client,
// so the test sees the exact view payload Slack would receive.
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
  const result = await adapter.openModal("trigger-1", modal);
  expect(result).toEqual({ viewId: "V123" });
  expect(opened).toHaveLength(1);
  expect(opened[0]!.trigger_id).toBe("trigger-1");
  return opened[0]!.view;
};

describe("toModal", () => {
  it("converts every modal element for Teams", () => {
    const modal = toModal(editDeploy());
    const card = modalToAdaptiveCard(modal as never) as {
      $schema: string;
      type: string;
      version: string;
      body: Array<Record<string, any>>;
      actions: Array<Record<string, any>>;
    };
    expect(card.$schema).toBe(
      "http://adaptivecards.io/schemas/adaptive-card.json",
    );
    expect(card.type).toBe("AdaptiveCard");
    expect(card.version).toBe("1.5");
    expect(card.actions).toEqual([
      {
        type: "Action.Submit",
        title: "Save",
        style: "positive",
        data: { __callbackId: "edit_deploy" },
      },
    ]);
    expect(card.body.map((b) => b.type)).toEqual([
      "TextBlock",
      "FactSet",
      "Input.Text",
      "Input.Date",
      "Input.Number",
      "Input.ChoiceSet",
      "Input.ChoiceSet",
    ]);
    expect(card.body[2]).toEqual({
      type: "Input.Text",
      id: "note",
      label: "Note",
      isMultiline: true,
      isRequired: false,
      placeholder: "What changed?",
      value: "Hotfix",
      maxLength: 280,
    });
    expect(card.body[3]).toEqual({
      type: "Input.Date",
      id: "ship_date",
      label: "Ship date",
      isRequired: true,
      value: "2024-02-29",
    });
    expect(card.body[4]).toEqual({
      type: "Input.Number",
      id: "replicas",
      label: "Replicas",
      isRequired: true,
      value: 2,
      min: 1,
      max: 10,
    });
    expect(card.body[5]).toEqual({
      type: "Input.ChoiceSet",
      id: "environment",
      label: "Environment",
      style: "compact",
      isRequired: false,
      placeholder: "Pick one",
      choices: [
        { title: "Production", value: "production" },
        { title: "Preview", value: "preview" },
      ],
      value: "preview",
    });
    expect(card.body[6]).toEqual({
      type: "Input.ChoiceSet",
      id: "priority",
      label: "Priority",
      style: "expanded",
      isRequired: true,
      choices: [
        { title: "Normal", value: "normal" },
        { title: "Urgent", value: "urgent" },
      ],
      value: "normal",
    });
    expect(
      toTeamsTaskModuleResponse({ action: "update", modal: modal as never }),
    ).toEqual({
      task: {
        type: "continue",
        value: {
          card: {
            content: card,
            contentType: "application/vnd.microsoft.card.adaptive",
          },
          title: "Edit deploy",
        },
      },
    });
  });

  it("converts every modal element to a Slack Block Kit view", async () => {
    const view = await openSlackView(toModal(editDeploy()));
    expect(view).toMatchObject({
      type: "modal",
      callback_id: "edit_deploy",
      title: { type: "plain_text", text: "Edit deploy" },
      submit: { type: "plain_text", text: "Save" },
      close: { type: "plain_text", text: "Dismiss" },
      notify_on_close: true,
      private_metadata: JSON.stringify({ m: '{"id":42}' }),
    });
    expect(view.blocks).toEqual([
      {
        type: "section",
        text: { type: "mrkdwn", text: "Update the *deploy* before ship." },
      },
      {
        type: "section",
        fields: [{ type: "mrkdwn", text: "*Owner*\nana" }],
      },
      {
        type: "input",
        block_id: "note",
        optional: true,
        label: { type: "plain_text", text: "Note" },
        element: {
          type: "plain_text_input",
          action_id: "note",
          multiline: true,
          placeholder: { type: "plain_text", text: "What changed?" },
          initial_value: "Hotfix",
          max_length: 280,
        },
      },
      {
        type: "input",
        block_id: "ship_date",
        optional: false,
        label: { type: "plain_text", text: "Ship date" },
        element: {
          type: "datepicker",
          action_id: "ship_date",
          initial_date: "2024-02-29",
        },
      },
      {
        type: "input",
        block_id: "replicas",
        optional: false,
        label: { type: "plain_text", text: "Replicas" },
        element: {
          type: "number_input",
          action_id: "replicas",
          is_decimal_allowed: false,
          initial_value: "2",
          min_value: "1",
          max_value: "10",
        },
      },
      {
        type: "input",
        block_id: "environment",
        optional: true,
        label: { type: "plain_text", text: "Environment" },
        element: {
          type: "static_select",
          action_id: "environment",
          options: [
            {
              text: { type: "plain_text", text: "Production" },
              value: "production",
            },
            {
              text: { type: "plain_text", text: "Preview" },
              value: "preview",
              description: { type: "plain_text", text: "Branch deploy" },
            },
          ],
          placeholder: { type: "plain_text", text: "Pick one" },
          initial_option: {
            text: { type: "plain_text", text: "Preview" },
            value: "preview",
            description: { type: "plain_text", text: "Branch deploy" },
          },
        },
      },
      {
        type: "input",
        block_id: "priority",
        optional: false,
        label: { type: "plain_text", text: "Priority" },
        element: {
          type: "radio_buttons",
          action_id: "priority",
          options: [
            { text: { type: "mrkdwn", text: "Normal" }, value: "normal" },
            { text: { type: "mrkdwn", text: "Urgent" }, value: "urgent" },
          ],
          initial_option: {
            text: { type: "mrkdwn", text: "Normal" },
            value: "normal",
          },
        },
      },
    ]);
  });

  it("resolves state, templates, visibility and repeat", () => {
    const modal = toModal({
      root: "modal",
      state: {
        label: "Note",
        noteText: "Previous",
        showHidden: false,
        replicas: 3,
        environment: {
          id: "environment",
          name: "Environment",
          options: [{ label: "Production", value: "production" }],
        },
        rows: [
          { label: "Owner", value: "ana" },
          { label: "Team", value: "infra" },
        ],
      },
      elements: {
        modal: {
          type: "Modal",
          props: { callbackId: "configure", title: "Configure" },
          children: ["note", "hidden", "replicas", "kpis", "env"],
        },
        note: {
          type: "TextInput",
          props: {
            id: "note",
            label: { $template: "${/label}" },
            initialValue: { $state: "/noteText" },
          },
          children: [],
        },
        hidden: {
          type: "Text",
          props: { content: "Hidden" },
          visible: { $state: "/showHidden" },
          children: [],
        },
        replicas: {
          type: "NumberInput",
          props: {
            id: "replicas",
            label: "Replicas",
            initialValue: { $state: "/replicas" },
          },
          children: [],
        },
        kpis: {
          type: "Fields",
          props: {},
          repeat: { statePath: "/rows" },
          children: ["f"],
        },
        f: {
          type: "Field",
          props: { label: { $item: "label" }, value: { $item: "value" } },
          children: [],
        },
        env: {
          type: "Select",
          props: {
            id: { $state: "/environment/id" },
            label: { $template: "${/environment/name}" },
            options: { $state: "/environment/options" },
          },
          children: [],
        },
      },
    } as unknown as Spec);

    expect(modal.children).toEqual([
      {
        type: "text_input",
        id: "note",
        label: "Note",
        initialValue: "Previous",
      },
      {
        type: "number_input",
        id: "replicas",
        label: "Replicas",
        initialValue: 3,
      },
      {
        type: "fields",
        children: [
          { type: "field", label: "Owner", value: "ana" },
          { type: "field", label: "Team", value: "infra" },
        ],
      },
      {
        type: "select",
        id: "environment",
        label: "Environment",
        options: [{ label: "Production", value: "production" }],
      },
    ]);
  });

  it("drops Fields left empty by a repeat", () => {
    const modal = toModal({
      root: "modal",
      state: { rows: [] },
      elements: {
        modal: {
          type: "Modal",
          props: { callbackId: "c", title: "Empty fields" },
          children: ["kpis", "note"],
        },
        kpis: {
          type: "Fields",
          props: {},
          repeat: { statePath: "/rows" },
          children: ["f"],
        },
        f: { type: "Field", props: { label: "A", value: "b" }, children: [] },
        note: {
          type: "TextInput",
          props: { id: "note", label: "Note" },
          children: [],
        },
      },
    } as unknown as Spec);
    expect(modal.children.map((child) => child.type)).toEqual(["text_input"]);
  });

  it("rejects a modal that is empty after pruning", () => {
    const spec = {
      root: "modal",
      state: { rows: [] },
      elements: {
        modal: {
          type: "Modal",
          props: { callbackId: "c", title: "Empty" },
          children: ["kpis"],
        },
        kpis: {
          type: "Fields",
          props: {},
          repeat: { statePath: "/rows" },
          children: ["f"],
        },
        f: { type: "Field", props: { label: "A", value: "b" }, children: [] },
      },
    } as unknown as Spec;
    expect(() => toModal(spec)).toThrow(/the Modal needs at least one child/);
  });

  it("rejects large duplicate-reference arrays with only three elements", () => {
    const spec = {
      root: "modal",
      elements: {
        modal: {
          type: "Modal",
          props: { callbackId: "c", title: "Duplicates" },
          children: Array(10_000).fill("kpis"),
        },
        kpis: {
          type: "Fields",
          props: {},
          children: ["field"],
        },
        field: {
          type: "Field",
          props: { label: "A", value: "b" },
          children: [],
        },
      },
    } as Spec;
    expect(() => toModal(spec)).toThrow(
      /work budget; reduce child references or repeat sizes/,
    );
  });

  it("stops expanding at the element budget", () => {
    const spec = {
      root: "modal",
      state: {
        rows: [
          { label: "a", value: "1" },
          { label: "b", value: "2" },
          { label: "c", value: "3" },
        ],
      },
      elements: {
        modal: {
          type: "Modal",
          props: { callbackId: "c", title: "Budget" },
          children: ["kpis"],
        },
        kpis: {
          type: "Fields",
          props: {},
          repeat: { statePath: "/rows" },
          children: ["f"],
        },
        f: {
          type: "Field",
          props: { label: { $item: "label" }, value: { $item: "value" } },
          children: [],
        },
      },
    } as unknown as Spec;
    expect(() => toModal(spec, { maxElements: 3 })).toThrow(
      /more than 3 elements/,
    );
    expect(() => toModal(spec)).not.toThrow();
  });
});

describe("modal validation", () => {
  const error = (spec: Spec) => {
    try {
      toModal(spec);
    } catch (thrown) {
      return thrown as ModalSpecError;
    }
    throw new Error("toModal resolved");
  };

  it("requires a Modal root", () => {
    expect(() =>
      toModal({
        root: "card",
        elements: {
          card: { type: "Card", props: { title: "Hi" }, children: [] },
        },
      } as unknown as Spec),
    ).toThrow(/root must be a Modal/);
  });

  it("rejects elements a Modal cannot hold", () => {
    const chart = clone();
    chart.elements.chart = {
      type: "Chart",
      props: {
        title: "Deploys",
        chart: { type: "pie", segments: [{ label: "web", value: 1 }] },
      },
      children: [],
    };
    chart.elements.modal.children = ["chart"];
    expect(() => toModal(chart)).toThrow(
      /modal: Modal only holds TextInput, DateInput, NumberInput, Select, RadioSelect, Text and Fields elements/,
    );

    const button = clone();
    button.elements.button = {
      type: "Button",
      props: { id: "go", label: "Go" },
      children: [],
    };
    button.elements.modal.children = ["button"];
    expect(() => toModal(button)).toThrow(/Modal only holds/);
  });

  it("rejects duplicate input ids across input types", () => {
    const spec = clone();
    spec.elements.env.props.id = "note";
    const thrown = error(spec);
    expect(thrown).toBeInstanceOf(ModalSpecError);
    expect(thrown.name).toBe("ModalSpecError");
    expect(thrown.issues).toContain(
      'env: input id "note" is used more than once in one Modal; give each input a distinct id',
    );
  });

  it("rejects input ids longer than 255 characters", () => {
    const spec = clone();
    spec.elements.note.props.id = "a".repeat(256);
    expect(() => toModal(spec)).toThrow(/input id is 256 characters/);
  });

  it("rejects dates that are not real calendar days", () => {
    const spec = clone();
    spec.elements.ship.props.initialValue = "2026-02-30";
    expect(() => toModal(spec)).toThrow(
      /ship\.props\.initialValue: must be a valid calendar date/,
    );
  });

  it("accepts leap-day dates", () => {
    const modal = toModal(editDeploy());
    const ship = modal.children.find(
      (child) => child.type === "date_input",
    ) as { initialValue?: string };
    expect(ship.initialValue).toBe("2024-02-29");
  });

  it("validates NumberInput bounds and decimals", () => {
    const backwards = clone();
    backwards.elements.replicas.props.min = 5;
    backwards.elements.replicas.props.max = 1;
    expect(() => toModal(backwards)).toThrow(
      /replicas\.props\.min: must be less than or equal to max/,
    );

    const below = clone();
    below.elements.replicas.props.initialValue = 0;
    expect(() => toModal(below)).toThrow(/initialValue: must be at least 1/);

    const above = clone();
    above.elements.replicas.props.initialValue = 11;
    expect(() => toModal(above)).toThrow(/initialValue: must be at most 10/);

    const fraction = clone();
    fraction.elements.replicas.props.initialValue = 1.5;
    expect(() => toModal(fraction)).toThrow(
      /initialValue: must be an integer unless decimal is true/,
    );

    const decimal = clone();
    decimal.elements.replicas.props.initialValue = 1.5;
    decimal.elements.replicas.props.decimal = true;
    expect(() => toModal(decimal)).not.toThrow();
  });

  it("rejects duplicate option values and unknown initial options", () => {
    const duplicate = clone();
    duplicate.elements.env.props.options = [
      { label: "Production", value: "production" },
      { label: "Also production", value: "production" },
    ];
    expect(() => toModal(duplicate)).toThrow(
      /env\.props\.options\.1\.value: duplicates option value "production"/,
    );

    const unknown = clone();
    unknown.elements.priority.props.initialOption = "missing";
    expect(() => toModal(unknown)).toThrow(
      /priority\.props\.initialOption: must match one of the option values/,
    );
  });

  it("ignores callbackUrl values authored in the spec", () => {
    const spec = clone();
    spec.elements.modal.props.callbackUrl = "javascript:alert(1)";
    const modal = toModal(spec);
    expect(modal).not.toHaveProperty("callbackUrl");
  });
});

describe("modal limits", () => {
  it("enforces every ModalLimits entry", () => {
    const spec = editDeploy();
    expect(() => toModal(spec, { limits: { title: 5 } })).toThrow(
      /title longer than 5 characters/,
    );
    expect(() => toModal(spec, { limits: { submitLabel: 2 } })).toThrow(
      /submitLabel longer than 2 characters/,
    );
    expect(() => toModal(spec, { limits: { closeLabel: 2 } })).toThrow(
      /closeLabel longer than 2 characters/,
    );
    expect(() => toModal(spec, { limits: { privateMetadata: 3 } })).toThrow(
      /privateMetadata longer than 3 characters/,
    );
    expect(() => toModal(spec, { limits: { inputs: 2 } })).toThrow(
      /at most 2 inputs/,
    );
    expect(() => toModal(spec, { limits: { fields: 0 } })).toThrow(
      /kpis: at most 0 fields/,
    );
    expect(() => toModal(spec, { limits: { selectOptions: 1 } })).toThrow(
      /env: at most 1 options/,
    );
    expect(() => toModal(spec, { limits: { radioOptions: 1 } })).toThrow(
      /priority: at most 1 options/,
    );
  });
});

describe("modal security and fidelity", () => {
  it("strips a callbackUrl from the modal element", async () => {
    const spec = clone();
    spec.elements.modal.props.callbackUrl = "https://example.com/hook";
    const modal = toModal(spec);
    expect(modal).not.toHaveProperty("callbackUrl");
    const view = await openSlackView(modal);
    expect(JSON.stringify(view)).not.toContain("https://example.com/hook");
  });

  it("rejects ids Teams reserves on modal inputs and choices", () => {
    for (const id of ["__callbackId", "__contextId", "msteams"]) {
      const text = clone();
      text.elements.note.props.id = id;
      expect(() => toModal(text)).toThrow(
        new RegExp(`note: input id "${id}" is reserved by Teams`),
      );
    }

    const select = clone();
    select.elements.env.props.id = "__contextId";
    expect(() => toModal(select)).toThrow(
      /env: input id "__contextId" is reserved by Teams/,
    );
  });

  it("rejects an integer NumberInput with no integer between min and max", () => {
    const gap = clone();
    gap.elements.replicas.props = {
      id: "replicas",
      label: "Replicas",
      min: 1.2,
      max: 1.8,
    };
    expect(() => toModal(gap)).toThrow(
      /replicas\.props\.min: leaves no integer between min and max/,
    );

    const ok = clone();
    ok.elements.replicas.props = {
      id: "replicas",
      label: "Replicas",
      min: 1,
      max: 2,
    };
    expect(() => toModal(ok)).not.toThrow();

    const decimal = clone();
    decimal.elements.replicas.props = {
      id: "replicas",
      label: "Replicas",
      min: 1.2,
      max: 1.8,
      decimal: true,
      initialValue: 1.5,
    };
    expect(() => toModal(decimal)).not.toThrow();
  });

  it("forwards dispatchAction to the Slack view", async () => {
    const spec = clone();
    spec.elements.env.props.dispatchAction = true;
    const view = await openSlackView(toModal(spec));
    const block = (view.blocks as Array<Record<string, any>>).find(
      (candidate) => candidate.block_id === "environment",
    );
    expect(block?.dispatch_action).toBe(true);
  });

  it("rejects an invalid maxElements budget", () => {
    for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => toModal(editDeploy(), { maxElements: value })).toThrow(
        /maxElements must be a positive safe integer/,
      );
    }
  });

  it("enforces the blocks limit", () => {
    expect(() => toModal(editDeploy(), { limits: { blocks: 3 } })).toThrow(
      /at most 3 blocks/,
    );
  });

  it("rejects Select and RadioSelect option values longer than 150 characters", () => {
    const longValue = "a".repeat(151);

    const selectSpec = clone();
    selectSpec.elements.env.props.options = [
      { label: "Long", value: longValue },
    ];
    selectSpec.elements.env.props.initialOption = longValue;
    expect(() => toModal(selectSpec)).toThrow(
      /option value allows at most 150 characters/,
    );

    const radioSpec = clone();
    radioSpec.elements.priority.props.options = [
      { label: "Long", value: longValue },
    ];
    radioSpec.elements.priority.props.initialOption = longValue;
    expect(() => toModal(radioSpec)).toThrow(
      /option value allows at most 150 characters/,
    );
  });

  it("accepts a 255-character callbackId and rejects longer ones", () => {
    const ok = clone();
    ok.elements.modal.props.callbackId = "c".repeat(255);
    expect(toModal(ok).callbackId).toBe("c".repeat(255));

    const tooLong = clone();
    tooLong.elements.modal.props.callbackId = "c".repeat(256);
    expect(() => toModal(tooLong)).toThrow(
      /callbackId allows at most 255 characters/,
    );
  });
});
