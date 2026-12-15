import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { defaultTheme } from "tui";
import { createAgent } from "tui/agent";
import { createStateStore, type Spec, type UIElement } from "@json-render/core";
import { resolveStyle } from "./layout";
import { createTestTui, runTui } from "./renderer";
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const el = (
  type: string,
  props: Record<string, unknown>,
  children: string[] = [],
): UIElement => ({ type, props, children });
const text = (content: string) => el("Text", { content });
const button = (label: string, extra: Record<string, unknown> = {}) =>
  el("Button", { label, ...extra });
function makeSpec(
  type: string,
  props: Record<string, unknown>,
  children: string[] = [],
): Spec {
  const elements: Record<string, UIElement> = {
    root: el(type, props, children),
  };
  if (children.includes("leaf")) elements.leaf = text("leaf");
  return { root: "root", elements };
}
const approvalSpec: Spec = {
  root: "form",
  elements: {
    form: el(
      "Stack",
      {
        direction: "vertical",
        border: "rounded",
        title: "Review",
        padding: 1,
        gap: 1,
      },
      ["heading", "reason", "actions"],
    ),
    heading: el("Markdown", { content: "## Approve request" }),
    reason: el("Input", {
      value: { $bindState: "/form/reason" },
      label: "Reason",
      placeholder: "Why?",
    }),
    actions: el("Stack", { direction: "horizontal", gap: 1 }, [
      "approve",
      "reject",
      "later",
    ]),
    approve: {
      ...button("Approve", { tone: "primary" }),
      on: {
        press: {
          action: "setState",
          params: { statePath: "/decision", value: "approved" },
        },
      },
    },
    reject: {
      ...button("Reject", { tone: "destructive" }),
      on: {
        press: {
          action: "exit",
          params: { result: "rejected" },
          confirm: {
            title: "Reject request",
            message: "This cannot be undone.",
            variant: "danger",
            confirmLabel: "Reject",
            cancelLabel: "Keep",
          },
        },
      },
    },
    later: button("Later", { disabled: true }),
  },
  state: { form: { reason: "" } },
};
describe("approval flow", () => {
  it("drives inputs, buttons, confirmation, and skips disabled focus", () => {
    const tui = createTestTui({ spec: approvalSpec, columns: 80, rows: 24 });
    const screen = () => tui.screen().join("\n");
    expect(screen()).toContain("[ Later ]");
    expect(tui.focused()).toBe("reason/field");
    tui.type("deploy");
    expect(tui.session.getValue("/form/reason")).toBe("deploy");
    tui.press("tab");
    expect(tui.focused()).toBe("approve/face");
    tui.press("enter");
    expect(tui.session.getValue("/decision")).toBe("approved");
    tui.press("tab");
    expect(tui.focused()).toBe("reject/face");
    tui.press("tab");
    expect(tui.focused()).toBe("reason/field");
    tui.press("shift+tab");
    expect(tui.focused()).toBe("reject/face");
    tui.press("enter");
    expect(tui.session.pendingConfirmation?.title).toBe("Reject request");
    expect(screen()).toContain("This cannot be undone.");
    tui.press("escape");
    expect(tui.session.pendingConfirmation).toBeNull();
    expect(tui.focused()).toBe("reject/face");
    tui.press("enter");
    tui.press("enter");
    expect(tui.session.status.phase).toBe("closed");
    expect(tui.session.outcome?.result).toBe("rejected");
  });
  it("never focuses a disabled button on the first frame", () => {
    const spec: Spec = {
      root: "root",
      elements: {
        root: el("Stack", {}, ["later", "approve"]),
        later: button("Later", { disabled: true }),
        approve: button("Approve"),
      },
    };
    const tui = createTestTui({ spec, columns: 40, rows: 6 });
    expect(tui.focused()).toBe("approve/face");
    tui.press("tab");
    expect(tui.focused()).toBe("approve/face");
    expect(tui.screen().join("\n")).toContain("[ Later ]");
  });
  it("drives the form through tui/agent with an allow guard", () => {
    const tui = createTestTui({ spec: approvalSpec, columns: 80, rows: 24 });
    const agent = tui.agent();
    const byRef = new Map(agent.snapshot().components.map((c) => [c.ref, c]));
    expect(byRef.get("reason")?.component).toBe("input");
    expect(byRef.get("later")?.state.disabled).toBe(true);
    expect(byRef.get("approve")?.actions).toContain("activate");
    const typed = agent.act({
      steps: [{ ref: "reason", action: "setValue", args: ["agent text"] }],
    });
    expect(typed.ok).toBe(true);
    expect(typed.changes).toContainEqual({
      ref: "reason",
      key: "value",
      value: "agent text",
    });
    expect(tui.session.getValue("/form/reason")).toBe("agent text");
    expect(
      agent.act({ steps: [{ ref: "approve", action: "activate", args: [] }] })
        .ok,
    ).toBe(true);
    expect(tui.session.getValue("/decision")).toBe("approved");
    const disabled = agent.act({
      steps: [{ ref: "later", action: "activate", args: [] }],
    });
    expect(disabled.ok).toBe(false);
    expect(disabled.error).toContain("disabled");
    const refused = tui
      .agent({ allow: (action) => action.ref !== "reject" })
      .act({ steps: [{ ref: "reject", action: "activate", args: [] }] });
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain("refused");
    expect(tui.session.pendingConfirmation).toBeNull();
    expect(
      agent.act({ steps: [{ ref: "reject", action: "activate", args: [] }] })
        .ok,
    ).toBe(true);
    expect(tui.session.pendingConfirmation?.title).toBe("Reject request");
    expect(agent.snapshot().components.map((c) => c.ref)).toEqual(
      expect.arrayContaining([
        "__confirm__",
        "__confirm_accept__",
        "__confirm_cancel__",
      ]),
    );
    expect(
      agent.act({
        steps: [{ ref: "__confirm_accept__", action: "activate", args: [] }],
      }).ok,
    ).toBe(true);
    expect(tui.session.status.phase).toBe("closed");
    expect(tui.session.outcome?.result).toBe("rejected");
  });
  it("reports a throwing button action once without an unhandled rejection", async () => {
    const onError = vi.fn();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const spec: Spec = {
        root: "button",
        elements: {
          button: { ...button("Boom"), on: { press: { action: "boom" } } },
        },
      };
      const tui = createTestTui({
        spec,
        actions: {
          boom: () => {
            throw new Error("boom");
          },
        },
        onError,
        columns: 30,
        rows: 4,
      });
      expect(tui.focused()).toBe("button/face");
      expect(() => tui.press("enter")).not.toThrow();
      await tick();
      expect(onError).toHaveBeenCalledTimes(1);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});
describe("interactive widgets", () => {
  it("selects table rows, listbox items, and submits textareas", async () => {
    const spec: Spec = {
      root: "root",
      elements: {
        root: el("Stack", { direction: "vertical", gap: 1 }, [
          "table",
          "list",
          "note",
        ]),
        table: el("Table", {
          columns: [{ label: "Name" }, { label: "State" }],
          rows: [
            { value: "api", cells: ["api", "up"] },
            { value: "web", cells: ["web", "down"] },
          ],
          value: { $bindState: "/tbl/value" },
        }),
        list: {
          ...el("Listbox", {
            items: [
              { value: "one", label: "One" },
              { value: "two", label: "Two" },
            ],
            value: { $bindState: "/list/value" },
          }),
          on: {
            select: {
              action: "setState",
              params: {
                statePath: "/list/selected",
                value: { $state: "/list/value" },
              },
            },
          },
        },
        note: {
          ...el("Textarea", { value: { $bindState: "/note" }, label: "Note" }),
          on: {
            submit: {
              action: "pushState",
              params: {
                statePath: "/notes",
                value: { $state: "/note" },
                clearStatePath: "/note",
              },
            },
          },
        },
      },
      state: {
        tbl: { value: "" },
        list: { value: "", selected: "" },
        note: "",
        notes: [],
      },
    };
    const tui = createTestTui({ spec, columns: 80, rows: 24 });
    const agent = tui.agent();
    expect(tui.focused()).toBe("table/content");
    tui.press("down");
    tui.press("enter");
    expect(tui.session.getValue("/tbl/value")).toBe("web");
    expect(
      agent.act({ steps: [{ ref: "table", action: "select", args: ["api"] }] })
        .ok,
    ).toBe(true);
    expect(tui.session.getValue("/tbl/value")).toBe("api");
    tui.press("tab");
    expect(tui.focused()).toBe("list/content");
    tui.press("down");
    tui.press("enter");
    await tick();
    expect(tui.session.getValue("/list/value")).toBe("two");
    expect(tui.session.getValue("/list/selected")).toBe("two");
    expect(
      agent.act({
        steps: [{ ref: "note", action: "setValue", args: ["first"] }],
      }).ok,
    ).toBe(true);
    expect(
      agent.act({ steps: [{ ref: "note", action: "submit", args: [] }] }).ok,
    ).toBe(true);
    await tick();
    expect(tui.session.getValue("/notes")).toEqual(["first"]);
    tui.press("tab");
    expect(tui.focused()).toBe("note/field");
    tui.type("typed");
    tui.press("enter");
    await tick();
    expect(tui.session.getValue("/notes")).toEqual(["first", "typed"]);
  });
  it("normalizes malformed runtime table props", () => {
    const spec: Spec = {
      root: "table",
      elements: {
        table: el("Table", {
          columns: { $state: "/cols" },
          rows: { $state: "/rows" },
        }),
      },
      state: {
        cols: [{ label: "Name" }, null, { label: "State", align: "right" }],
        rows: [
          null,
          { value: "a", cells: ["alpha", 3] },
          { value: "b", cells: ["beta"] },
          { value: "c" },
          7,
        ],
      },
    };
    const screen = createTestTui({ spec, columns: 40, rows: 8 })
      .screen()
      .join("\n");
    expect(screen).toContain("alpha");
    expect(screen).toContain("3");
    expect(screen).toContain("beta");
  });
  it("checks boxes, switches tabs, and renders scroll modes", () => {
    const spec: Spec = {
      root: "root",
      elements: {
        root: el("Stack", { direction: "vertical", gap: 1 }, [
          "picker",
          "tabs",
          "diff",
          "md",
          "plain",
        ]),
        picker: el("CheckboxGroup", {
          label: "Files",
          items: [
            { value: "a", label: "Alpha" },
            { value: "b", label: "Beta" },
          ],
          value: { $bindState: "/selected" },
        }),
        tabs: el(
          "Tabs",
          {
            items: [
              { value: "a", label: "A" },
              { value: "b", label: "B" },
            ],
            value: { $bindState: "/tab" },
          },
          ["panelA", "panelB"],
        ),
        panelA: text("Panel A"),
        panelB: text("Panel B"),
        diff: el("ScrollArea", {
          label: "Patch",
          mode: "diff",
          lines: ["+added", "-removed"],
        }),
        md: el("ScrollArea", {
          label: "Doc",
          mode: "markdown",
          content: "## Title",
        }),
        plain: el("ScrollArea", { label: "Log", lines: ["plain line"] }),
      },
      state: { selected: [], tab: "a" },
    };
    const tui = createTestTui({ spec, columns: 60, rows: 24 });
    expect(tui.focused()).toBe("picker/content");
    tui.press("space");
    expect(tui.session.getValue("/selected")).toEqual(["a"]);
    tui.press("tab");
    expect(tui.focused()).toBe("tabs/list");
    tui.press("right");
    expect(tui.session.getValue("/tab")).toBe("b");
    const screen = tui.screen().join("\n");
    expect(screen).toContain("Panel B");
    expect(screen).not.toContain("Panel A");
    expect(screen).toContain("+added");
    expect(screen).toContain("-removed");
    expect(screen).toContain("Title");
    expect(screen).toContain("plain line");
    expect(screen).toContain("Files");
  });
  it("renders empty tabs and labels without phantom panels", () => {
    const emptyTabs = createTestTui({
      spec: makeSpec("Tabs", { items: [] }, ["leaf"]),
      columns: 30,
      rows: 6,
    });
    expect(emptyTabs.screen().join("\n")).not.toContain("leaf");
    const rows = Array.from({ length: 20 }, (_, index) => ({
      value: `r${index}`,
      cells: [`row ${index}`],
    }));
    const spec: Spec = {
      root: "root",
      elements: {
        root: el("Stack", { direction: "vertical", gap: 1 }, ["meter", "tbl"]),
        meter: el("Meter", { label: "Error budget", value: 0.5 }),
        tbl: el("Table", {
          label: "Services",
          columns: [{ label: "Name", width: 20 }],
          rows,
        }),
      },
    };
    const lines = createTestTui({ spec, columns: 60, rows: 20 }).screen();
    const screen = lines.join("\n");
    expect(screen).toContain("Error budget");
    expect(screen).toContain("Services");
    expect(screen).toContain("row 0");
    expect(
      lines.filter((line) => line.includes("█") && line.includes("░")),
    ).toHaveLength(1);
  });
});
describe("modals", () => {
  it("keeps dialogs in inactive tabs out of the agent snapshot", () => {
    const spec: Spec = {
      root: "tabs",
      elements: {
        tabs: el(
          "Tabs",
          {
            items: [
              { value: "a", label: "A" },
              { value: "b", label: "B" },
            ],
            value: { $bindState: "/tab" },
          },
          ["panelA", "panelB"],
        ),
        panelA: text("Panel A"),
        panelB: el("Stack", {}, ["hiddenDialog"]),
        hiddenDialog: el("Dialog", { open: true, title: "Hidden" }, [
          "hiddenBody",
        ]),
        hiddenBody: text("Hidden body"),
      },
      state: { tab: "a" },
    };
    const tui = createTestTui({ spec, columns: 50, rows: 12 });
    const refs = () =>
      tui
        .agent()
        .snapshot()
        .components.map((c) => c.ref);
    expect(refs()).not.toContain("hiddenDialog");
    expect(tui.screen().join("\n")).not.toContain("Hidden body");
    expect(
      tui.agent().act({ steps: [{ ref: "tabs", action: "open", args: ["b"] }] })
        .ok,
    ).toBe(true);
    expect(refs()).toContain("hiddenDialog");
    expect(tui.screen().join("\n")).toContain("Hidden body");
  });
  it("traps only the top-most stacked dialog and blocks background agents", () => {
    const spec: Spec = {
      root: "root",
      elements: {
        root: el("Stack", {}, ["bg", "d1", "d2"]),
        bg: button("Background"),
        d1: el("Dialog", { open: true, title: "First" }, ["firstBtn"]),
        firstBtn: button("First action"),
        d2: el("Dialog", { open: true, title: "Second" }, ["secondBtn"]),
        secondBtn: button("Second action"),
      },
    };
    const tui = createTestTui({ spec, columns: 60, rows: 16 });
    const screen = tui.screen().join("\n");
    expect(screen).toContain("Second action");
    expect(screen).not.toContain("First action");
    expect(tui.focused()).toBe("secondBtn/face");
    tui.press("tab");
    expect(tui.focused()).toBe("secondBtn/face");
    const blocked = tui
      .agent()
      .act({ steps: [{ ref: "bg", action: "activate", args: [] }] });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain("refused");
  });
  it("traps focus only while an open dialog has room to render", () => {
    const tui = createTestTui({
      columns: 60,
      rows: 16,
      spec: {
        root: "root",
        state: { width: 0 },
        elements: {
          root: el("Stack", {}, ["bg", "dialog"]),
          bg: button("Background"),
          dialog: el("Dialog", { open: true, width: { $state: "/width" } }, [
            "inside",
          ]),
          inside: button("Inside"),
        },
      },
    });
    expect(tui.focused()).toBe("bg/face");
    tui.session.setValue("/width", 30);
    expect(tui.focused()).toBe("inside/face");
    tui.session.setValue("/width", 0);
    expect(tui.focused()).toBe("bg/face");
    expect(
      tui.agent().act({ steps: [{ ref: "bg", action: "activate", args: [] }] })
        .ok,
    ).toBe(true);

    const resized = createTestTui({
      columns: 60,
      rows: 16,
      spec: {
        root: "root",
        elements: {
          root: el("Stack", {}, ["bg", "dialog"]),
          bg: button("Background"),
          dialog: el("Dialog", { open: true, title: "Confirm" }, ["inside"]),
          inside: button("Inside"),
        },
      },
    });
    expect(resized.focused()).toBe("inside/face");
    for (const [cols, rows] of [
      [60, 3],
      [60, 4],
      [6, 16],
    ] as const) {
      resized.resize(cols, rows);
      expect(resized.focused()).toBe("bg/face");
      expect(
        resized
          .agent()
          .act({ steps: [{ ref: "bg", action: "activate", args: [] }] }).ok,
      ).toBe(true);
    }
    resized.resize(60, 16);
    expect(resized.focused()).toBe("inside/face");
    expect(
      resized
        .agent()
        .act({ steps: [{ ref: "bg", action: "activate", args: [] }] }).ok,
    ).toBe(false);

    const confirmTiny = createTestTui({
      columns: 60,
      rows: 16,
      spec: {
        root: "root",
        elements: {
          root: el("Stack", {}, ["bg"]),
          bg: button("Background"),
        },
      },
    });
    void confirmTiny.session.trigger({
      action: "setState",
      params: { statePath: "/ok", value: true },
      confirm: { title: "Proceed?", message: "Run now?" },
    });
    expect(confirmTiny.focused()).toBe("__confirm_accept__/face");
    confirmTiny.resize(60, 3);
    expect(confirmTiny.focused()).toBe("bg/face");
    expect(
      confirmTiny
        .agent()
        .act({ steps: [{ ref: "bg", action: "activate", args: [] }] }).ok,
    ).toBe(true);
    confirmTiny.resize(60, 16);
    expect(confirmTiny.focused()).toBe("__confirm_accept__/face");
    confirmTiny.session.dispatch({ type: "confirm.cancel" });
  });
  it("marks the open dialog as a trap and clears it when the dialog closes", () => {
    const tui = createTestTui({
      columns: 60,
      rows: 16,
      spec: {
        root: "root",
        state: { open: false },
        elements: {
          root: el("Stack", {}, ["bg", "dialog"]),
          bg: button("Background"),
          dialog: el(
            "Dialog",
            { open: { $bindState: "/open" }, title: "Trap" },
            ["inside"],
          ),
          inside: button("Inside"),
        },
      },
    });
    expect(tui.tui.frame.trapIds).toHaveLength(0);
    expect(tui.focused()).toBe("bg/face");
    tui.session.setValue("/open", true);
    expect(tui.tui.frame.trapIds).toHaveLength(1);
    expect(tui.focused()).toBe("inside/face");
    tui.press("tab");
    expect(tui.focused()).toBe("inside/face");
    expect(
      tui.agent().act({ steps: [{ ref: "bg", action: "activate", args: [] }] })
        .ok,
    ).toBe(false);
    tui.session.setValue("/open", false);
    expect(tui.tui.frame.trapIds).toHaveLength(0);
    expect(tui.focused()).toBe("bg/face");
    expect(
      tui.agent().act({ steps: [{ ref: "bg", action: "activate", args: [] }] })
        .ok,
    ).toBe(true);
  });
  it("restores flow focus and cursor when the host closes a dialog", () => {
    const spec: Spec = {
      root: "root",
      elements: {
        root: el("Stack", { gap: 1 }, ["name", "modal"]),
        name: el("Input", { value: { $bindState: "/name" }, label: "Name" }),
        modal: el("Dialog", { open: { $bindState: "/open" }, title: "Modal" }, [
          "modalName",
        ]),
        modalName: el("Input", { label: "Inside" }),
      },
      state: { open: false, name: "" },
    };
    const tui = createTestTui({ spec, columns: 60, rows: 16 });
    expect(tui.focused()).toBe("name/field");
    tui.type("ada");
    expect(
      tui.agent().act({ steps: [{ ref: "modal", action: "open", args: [] }] })
        .ok,
    ).toBe(true);
    expect(tui.focused()).toBe("modalName/field");
    expect(tui.tui.frame.cursor).not.toBeNull();
    tui.session.setValue("/open", false);
    expect(tui.focused()).toBe("name/field");
    expect(tui.tui.frame.cursor).not.toBeNull();
    expect(tui.session.getValue("/name")).toBe("ada");
  });
  it("reopens a dismissed read-only dialog after a hidden false to true flip", () => {
    const spec: Spec = {
      root: "root",
      elements: {
        root: el("Stack", {}, ["dialog"]),
        dialog: el(
          "Dialog",
          { open: { $state: "/open" }, title: "Read only" },
          ["body"],
        ),
        body: text("Read only body"),
      },
      state: { open: false },
    };
    const tui = createTestTui({ spec, columns: 50, rows: 14 });
    const screen = () => tui.screen().join("\n");
    tui.session.setValue("/open", true);
    expect(screen()).toContain("Read only body");
    tui.press("escape");
    expect(screen()).not.toContain("Read only body");
    expect(tui.session.getValue("/open")).toBe(true);
    tui.session.setValue("/open", false);
    tui.settle();
    tui.session.setValue("/open", true);
    expect(screen()).toContain("Read only body");
    tui.press("escape");
    expect(screen()).not.toContain("Read only body");
    expect(
      tui.agent().act({ steps: [{ ref: "dialog", action: "open", args: [] }] })
        .ok,
    ).toBe(true);
    expect(screen()).toContain("Read only body");
  });
  it("keeps a non-dismissible read-only dialog open", () => {
    const spec: Spec = {
      root: "root",
      elements: {
        root: el("Stack", {}, ["dialog"]),
        dialog: el(
          "Dialog",
          { open: { $state: "/open" }, title: "Locked", dismissible: false },
          ["body"],
        ),
        body: text("Locked body"),
      },
      state: { open: true },
    };
    const tui = createTestTui({ spec, columns: 50, rows: 14 });
    tui.press("escape");
    expect(tui.screen().join("\n")).toContain("Locked body");
  });
});
describe("layout and repeat", () => {
  it("wraps side-by-side text at each allocated width", () => {
    const spec: Spec = {
      root: "root",
      elements: {
        root: el("Stack", { direction: "horizontal", gap: 0 }, [
          "left",
          "right",
        ]),
        left: text("alpha beta gamma"),
        right: text("delta omega zeta"),
      },
    };
    const screen = createTestTui({ spec, columns: 12, rows: 8 })
      .screen()
      .join("\n");
    for (const word of ["alpha", "beta", "gamma", "delta", "omega", "zeta"])
      expect(screen).toContain(word);
    expect(screen).not.toContain("…");
    expect(
      screen.split("\n").filter((line) => line.includes("gamma")),
    ).toHaveLength(1);
  });
  it("hides a false repeat container, keys ids, and renders every repeated root", () => {
    const hidden: Spec = {
      root: "root",
      elements: {
        root: el("Stack", {}, ["rows"]),
        rows: {
          ...el("Text", { content: { $item: "name" } }),
          repeat: { statePath: "/items" },
          visible: false,
        },
      },
      state: { items: [{ name: "Alpha" }] },
    };
    expect(
      createTestTui({ spec: hidden, columns: 20, rows: 4 }).screen().join("\n"),
    ).not.toContain("Alpha");
    const repeatedRoot: Spec = {
      root: "rows",
      elements: {
        rows: {
          ...el("Text", { content: { $item: "name" } }),
          repeat: { statePath: "/items" },
        },
      },
      state: { items: [{ name: "Alpha" }, { name: "Beta" }] },
    };
    const rootTui = createTestTui({ spec: repeatedRoot, columns: 20, rows: 6 });
    expect(rootTui.screen().join("\n")).toContain("Alpha");
    expect(rootTui.screen().join("\n")).toContain("Beta");
    const keyed: Spec = {
      root: "root",
      elements: {
        root: el("Stack", {}, ["rows"]),
        rows: {
          ...el("Stack", { direction: "horizontal", gap: 1 }, ["pick"]),
          repeat: { statePath: "/items", key: "id" },
        },
        pick: {
          ...el("Button", { label: { $template: "Pick ${name}" } }),
          on: { press: { action: "pick" } },
        },
      },
      state: {
        items: [
          { id: "a", name: "Alpha" },
          { id: "b", name: "Beta" },
        ],
      },
    };
    const keyedTui = createTestTui({
      spec: keyed,
      actions: { pick: () => {} },
      columns: 40,
      rows: 8,
    });
    expect(
      keyedTui
        .agent()
        .snapshot()
        .components.map((c) => c.ref),
    ).toEqual(["pick-a", "pick-b"]);
  });
  it("renders cyclic, missing-child, unknown, and empty specs safely", () => {
    const cyclic: Spec = {
      root: "a",
      elements: {
        a: el("Stack", {}, ["b"]),
        b: el("Text", { content: "cycle leaf" }, ["a"]),
      },
    };
    expect(
      createTestTui({ spec: cyclic, columns: 20, rows: 4 }).screen().join("\n"),
    ).toContain("cycle leaf");
    const missing: Spec = {
      root: "a",
      elements: {
        a: el("Stack", {}, ["nope", "present"]),
        present: text("sibling"),
      },
    };
    expect(
      createTestTui({ spec: missing, columns: 20, rows: 4 })
        .screen()
        .join("\n"),
    ).toContain("sibling");
    const unknown: Spec = {
      root: "unknown",
      elements: {
        unknown: el("UnknownWidget", {}, ["leaf"]),
        leaf: text("fallback child"),
      },
    };
    expect(
      createTestTui({ spec: unknown, columns: 30, rows: 6 })
        .screen()
        .join("\n"),
    ).toContain("fallback child");
    expect(
      createTestTui({ spec: { root: "", elements: {} }, columns: 20, rows: 4 })
        .screen()
        .join("\n")
        .trim(),
    ).toBe("");
  });
});
const componentCases: Record<
  string,
  { props: Record<string, unknown>; children?: string[] }
> = {
  Stack: {
    props: {
      direction: "vertical",
      gap: 1,
      border: "rounded",
      title: "S",
      padding: 1,
    },
    children: ["leaf"],
  },
  Text: { props: { content: "tiny text wraps here" } },
  Markdown: { props: { content: "# Heading\n\n- one\n- two" } },
  Listbox: { props: { items: [{ value: "a", label: "A" }], value: "a" } },
  Table: {
    props: {
      columns: [{ label: "Key" }, { label: "Value" }],
      rows: [{ value: "row", cells: ["a", "b"] }],
    },
  },
  Dialog: { props: { open: true, title: "Dialog" }, children: ["leaf"] },
  Input: { props: { value: "value", label: "Input", placeholder: "type" } },
  Textarea: { props: { value: "one\ntwo", label: "Textarea" } },
  CheckboxGroup: {
    props: { items: [{ value: "a", label: "A" }], value: ["a"] },
  },
  Tabs: {
    props: { items: [{ value: "a", label: "A" }], value: "a" },
    children: ["leaf"],
  },
  ScrollArea: { props: { mode: "diff", lines: ["+added", "-removed"] } },
  Button: { props: { label: "Press" } },
  Meter: { props: { value: 0.5, label: "Meter" } },
  Sparkline: { props: { values: [1, 4, 2, 8, 3] } },
  Chart: { props: { series: [{ values: [1, 4, 2, 8] }] } },
  Canvas: {
    props: {
      mode: "braille",
      shapes: [{ kind: "point", x: 0, y: 0, color: "#ff0000" }],
    },
  },
};
describe("component sweep", () => {
  it.each(Object.entries(componentCases))(
    "renders %s at tiny sizes and survives resizes",
    (name, definition) => {
      const spec = makeSpec(name, definition.props, definition.children);
      for (const [columns, rows] of [
        [1, 1],
        [10, 4],
      ] as const) {
        const tui = createTestTui({ spec, columns, rows });
        expect(() => {
          tui.screen();
          tui.press("tab");
          tui.press("down");
        }).not.toThrow();
      }
      const tui = createTestTui({ spec, columns: 80, rows: 24 });
      for (const [columns, rows] of [
        [1, 1],
        [10, 4],
        [80, 24],
      ] as const) {
        tui.resize(columns, rows);
        expect(() => {
          tui.press("tab");
          tui.screen();
        }).not.toThrow();
      }
    },
  );
  it("draws Canvas lines from x0/y0 and handles literal and nested dialogs", () => {
    const offsetLine = createTestTui({
      spec: makeSpec("Canvas", {
        mode: "blocks",
        shapes: [
          { kind: "line", x0: 4, y0: 2, x1: 6, y1: 2, color: "#00ff00" },
        ],
      }),
      columns: 10,
      rows: 4,
    });
    expect(offsetLine.tui.cell(0, 0).text.trim()).toBe("");
    expect(offsetLine.tui.cell(4, 1).text.trim()).not.toBe("");

    const modal = createTestTui({
      spec: {
        root: "root",
        elements: {
          root: el("Stack", {}, ["outer"]),
          outer: el("Dialog", { open: true, title: "Outer" }, ["inner"]),
          inner: el("Dialog", { open: true, title: "Inner" }, ["ok"]),
          ok: el("Button", { label: "Inner OK" }),
        },
      },
      columns: 60,
      rows: 16,
    });
    expect(modal.screen().join("\n")).toContain("Inner OK");
    modal.press("escape");
    expect(modal.screen().join("\n")).not.toContain("Inner OK");
    expect(modal.screen().join("\n")).toContain("Outer");
    modal.press("escape");
    expect(modal.screen().join("\n")).not.toContain("Outer");

    const dagElements: Spec["elements"] = {
      leaf: text("x"),
    };
    for (let level = 29; level >= 0; level -= 1) {
      const child = level === 29 ? "leaf" : `n${level + 1}`;
      dagElements[`n${level}`] = el("Stack", {}, [child, child]);
    }
    const dag = createTestTui({
      spec: { root: "n0", elements: dagElements },
      columns: 60,
      rows: 10,
    });
    expect(dag.screen().join("\n")).toContain("maximum render complexity");

    const sparse: unknown[] = [];
    sparse[1_000_000_000] = { ok: true };
    const sparseRepeat = createTestTui({
      store: createStateStore({ items: sparse }),
      spec: {
        root: "row",
        elements: {
          row: {
            type: "Text",
            props: { content: "item" },
            children: [],
            repeat: { statePath: "/items" },
            visible: { $item: "ok" },
          },
        },
      },
      columns: 60,
      rows: 10,
    });
    expect(sparseRepeat.screen().join("\n")).toContain(
      "maximum render complexity",
    );

    const nestedFiltered = createTestTui({
      store: createStateStore({
        outer: Array.from({ length: 60 }, (_, i) => ({ id: i })),
        inner: Array.from({ length: 60 }, (_, i) => ({ id: i, show: false })),
      }),
      spec: {
        root: "outer",
        elements: {
          outer: {
            type: "Stack",
            props: {},
            children: ["inner"],
            repeat: { statePath: "/outer", key: "id" },
          },
          inner: {
            type: "Text",
            props: { content: "x" },
            children: [],
            repeat: { statePath: "/inner", key: "id" },
            visible: { $item: "show" },
          },
        },
      },
      columns: 60,
      rows: 10,
    });
    expect(nestedFiltered.screen().join("\n")).toContain(
      "maximum render complexity",
    );

    let sharedProp: Record<string, unknown> = { leaf: "x" };
    for (let i = 0; i < 30; i += 1) {
      sharedProp = { a: sharedProp, b: sharedProp };
    }
    const propDag = createTestTui({
      spec: {
        root: "t",
        elements: {
          t: el("Text", { content: "hi", extra: sharedProp }),
        },
      },
      columns: 60,
      rows: 10,
    });
    expect(propDag.screen().join("\n")).toContain("maximum render complexity");

    const dialogDag = createTestTui({
      spec: {
        root: "root",
        elements: {
          root: el("Stack", {}, ["t", "d"]),
          t: text("hi"),
          d: el("Dialog", { open: sharedProp, title: "X" }),
        },
      },
      columns: 60,
      rows: 10,
    });
    expect(dialogDag.screen().join("\n")).toContain(
      "maximum render complexity",
    );

    const partialStream = createTestTui({ columns: 50, rows: 12 });
    partialStream.session.dispatch({ type: "stream.start" });
    partialStream.session.dispatch({
      type: "stream.patch",
      patch: { op: "add", path: "/root", value: "root" },
    });
    partialStream.session.dispatch({
      type: "stream.patch",
      patch: {
        op: "add",
        path: "/elements/root",
        value: { type: "Stack", props: {}, children: ["dlg"] },
      },
    });
    partialStream.session.dispatch({
      type: "stream.patch",
      patch: { op: "add", path: "/elements/dlg", value: { type: "Dialog" } },
    });
    partialStream.session.dispatch({
      type: "stream.patch",
      patch: {
        op: "add",
        path: "/elements/dlg/props",
        value: { open: true, title: "ReadyModal" },
      },
    });
    expect(partialStream.screen().join("\n")).toContain("ReadyModal");

    const repeatedDialogs = createTestTui({
      spec: {
        root: "root",
        state: {
          modals: [
            { id: "first", title: "FirstModal", open: true },
            { id: "second", title: "SecondModal", open: true },
          ],
        },
        elements: {
          root: el("Stack", {}, ["dlg"]),
          dlg: {
            type: "Dialog",
            props: {
              open: { $item: "open" },
              title: { $item: "title" },
              width: 30,
              height: 5,
            },
            children: [],
            repeat: { statePath: "/modals", key: "id" },
          },
        },
      },
      columns: 50,
      rows: 14,
    });
    expect(repeatedDialogs.screen().join("\n")).toContain("SecondModal");
    repeatedDialogs.press("escape");
    const afterFirstEscape = repeatedDialogs.screen().join("\n");
    expect(afterFirstEscape).not.toContain("SecondModal");
    expect(afterFirstEscape).toContain("FirstModal");

    const clipped = vi.fn();
    const overflow = createTestTui({
      actions: { fire: clipped },
      spec: {
        root: "root",
        elements: {
          root: el("Stack", { direction: "vertical", gap: 0 }, [
            "p1",
            "p2",
            "p3",
            "go",
          ]),
          p1: text("row1"),
          p2: text("row2"),
          p3: text("row3"),
          go: {
            ...button("HiddenGo"),
            on: { press: { action: "fire" } },
          },
        },
      },
      columns: 40,
      rows: 3,
    });
    expect(overflow.agent().snapshot().components).toEqual([]);
    overflow.press("tab");
    overflow.press("enter");
    expect(clipped).not.toHaveBeenCalled();

    const shrunk = createTestTui({
      actions: { fire: clipped },
      spec: {
        root: "root",
        elements: {
          root: el("Stack", { border: "single" }, ["go"]),
          go: {
            ...button("ShrinkGo"),
            on: { press: { action: "fire" } },
          },
        },
      },
      columns: 40,
      rows: 4,
    });
    expect(shrunk.agent().snapshot().components).toHaveLength(1);
    shrunk.resize(40, 2);
    expect(shrunk.agent().snapshot().components).toEqual([]);
    shrunk.press("enter");
    expect(clipped).not.toHaveBeenCalled();

    const dialogOnlyStack = createTestTui({
      spec: {
        root: "root",
        elements: {
          root: el("Stack", {}, ["body", "modals"]),
          body: text("MainView"),
          modals: el("Stack", {}, ["dlg"]),
          dlg: el("Dialog", {
            open: true,
            title: "WrapperModal",
            width: 30,
            height: 5,
          }),
        },
      },
      columns: 50,
      rows: 12,
    });
    expect(dialogOnlyStack.screen().join("\n")).toContain("WrapperModal");

    const loneSurrogate = createTestTui({
      spec: {
        root: "row",
        state: {
          items: [
            { id: "\uD800", name: "BrokenHigh" },
            { id: "\uDFFF", name: "BrokenLow" },
          ],
        },
        elements: {
          row: {
            type: "Text",
            props: { content: { $item: "name" } },
            children: [],
            repeat: { statePath: "/items", key: "id" },
          },
        },
      },
      columns: 40,
      rows: 6,
    });
    expect(loneSurrogate.screen().join("\n")).toContain("BrokenHigh");
    expect(loneSurrogate.screen().join("\n")).toContain("BrokenLow");

    const secretHide = createTestTui({
      spec: {
        root: "root",
        state: { secret: "TOP_SECRET_TOKEN_999", submitted: false },
        elements: {
          root: el("Stack", {}, ["apiKey"]),
          apiKey: {
            type: "Input",
            props: {
              label: "API Key",
              agent: "secret",
              value: { $bindState: "/secret" },
            },
            children: [],
            visible: {
              $and: [
                { $state: "/secret", eq: "TOP_SECRET_TOKEN_999" },
                { $state: "/submitted", neq: true },
              ],
            },
          },
        },
      },
      columns: 40,
      rows: 6,
    });
    const rawAgent = createAgent(secretHide.tui);
    const hideResult = rawAgent.act({
      steps: [
        { ref: "apiKey", action: "press", args: ["x"] },
        { ref: "apiKey", action: "setValue", args: ["again"] },
      ],
    });
    expect(hideResult.ok).toBe(false);
    expect(hideResult.error).toContain('no component "apiKey"');
    expect(hideResult.changes).toEqual([
      { ref: "apiKey", key: "value", value: "[redacted]" },
    ]);
    expect(JSON.stringify(hideResult)).not.toContain("TOP_SECRET_TOKEN_999");

    const multiKeySecret = createTestTui({
      spec: {
        root: "root",
        state: { secret: "MY_SECRET", hidden: false },
        elements: {
          root: el("Stack", {}, ["apiKey"]),
          apiKey: {
            type: "Input",
            props: {
              agent: "secret",
              value: { $bindState: "/secret" },
            },
            children: [],
            visible: { $state: "/hidden", neq: true },
            on: {
              submit: {
                action: "setState",
                params: { statePath: "/hidden", value: true },
              },
            },
          },
        },
      },
      columns: 40,
      rows: 6,
    });
    const multiAgent = createAgent(multiKeySecret.tui);
    const multiResult = multiAgent.act({
      steps: [{ ref: "apiKey", action: "press", args: ["a", "b", "enter"] }],
    });
    expect(multiResult.ok).toBe(true);
    expect(multiKeySecret.session.getValue("/secret")).toBe("MY_SECRETab");
    expect(multiResult.changes).toEqual([
      { ref: "apiKey", key: "value", value: "[redacted]" },
      { ref: "apiKey", key: "value", value: "[redacted]" },
    ]);
    expect(JSON.stringify(multiResult)).not.toContain("MY_SECRET");

    const longLine = `${"a".repeat(100_000)}b`;
    const nearMatchQuery = `${"a".repeat(200)}c`;
    const started = performance.now();
    const boundedHighlight = createTestTui({
      spec: {
        root: "root",
        elements: {
          root: el("Stack", {}, ["t", "s"]),
          t: el("Text", {
            content: longLine,
            wrap: false,
            highlightQuery: nearMatchQuery,
          }),
          s: el("ScrollArea", {
            lines: [longLine],
            highlightQuery: "a".repeat(50_000),
          }),
        },
      },
      columns: 40,
      rows: 6,
    });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(boundedHighlight.screen().join("\n")).toContain("aaaa");

    const partialEdge = createTestTui({
      spec: {
        root: "t",
        elements: {
          t: el("Text", {
            content: "hello FOOBAR world",
            wrap: false,
            highlightQuery: "foobar",
          }),
        },
      },
      columns: 9,
      rows: 1,
    });
    expect(partialEdge.tui.cell(6, 0).bg).toBe(3);
    expect(partialEdge.tui.cell(8, 0).bg).toBe(3);

    const hiddenActiveTab = createTestTui({
      spec: {
        root: "tabs",
        state: { tab: "a" },
        elements: {
          tabs: el(
            "Tabs",
            {
              items: [
                { value: "a", label: "Tab A" },
                { value: "b", label: "Tab B" },
              ],
              value: { $bindState: "/tab" },
            },
            ["panelA", "panelB"],
          ),
          panelA: { ...text("PANEL_A"), visible: false },
          panelB: text("PANEL_B"),
        },
      },
      columns: 40,
      rows: 6,
    });
    expect(hiddenActiveTab.screen().join("\n")).not.toContain("PANEL_B");
    hiddenActiveTab.session.setValue("/tab", "b");
    expect(hiddenActiveTab.screen().join("\n")).toContain("PANEL_B");

    const taggedHiddenTab = createTestTui({
      spec: {
        root: "tabs",
        state: { tab: "a" },
        elements: {
          tabs: el(
            "Tabs",
            {
              items: [
                { value: "a", label: "Tab A" },
                { value: "b", label: "Tab B" },
              ],
              value: { $bindState: "/tab" },
            },
            ["panelB", "panelA"],
          ),
          panelB: el("Text", { tab: "b", content: "TAGGED_B" }),
          panelA: {
            ...el("Text", { tab: "a", content: "TAGGED_A" }),
            visible: false,
          },
        },
      },
      columns: 40,
      rows: 6,
    });
    expect(taggedHiddenTab.screen().join("\n")).not.toContain("TAGGED_B");

    const malformedVisible = createTestTui({
      spec: {
        root: "root",
        state: { items: ["one"] },
        elements: {
          root: el("Stack", {}, [
            "ok",
            "badNum",
            "badNull",
            "badState",
            "badRepeat",
            "badCond",
          ]),
          ok: text("STILL_OK"),
          badNum: { ...text("NO_NUM"), visible: 5 as unknown as boolean },
          badNull: { ...text("NO_NULL"), visible: null as unknown as boolean },
          badState: {
            ...text("NO_STATE"),
            visible: { $state: 5 } as unknown as boolean,
          },
          badRepeat: {
            ...text("NO_REPEAT"),
            repeat: { statePath: "/items" },
            visible: { $and: 5 } as unknown as boolean,
          },
          badCond: el("Text", {
            content: { $cond: 5, $then: "BAD", $else: "BAD" },
          }),
        },
      },
      columns: 40,
      rows: 10,
    });
    const malformedScreen = malformedVisible.screen().join("\n");
    expect(malformedScreen).toContain("STILL_OK");
    expect(malformedScreen).not.toContain("NO_NUM");
    expect(malformedScreen).not.toContain("NO_NULL");
    expect(malformedScreen).not.toContain("NO_STATE");
    expect(malformedScreen).not.toContain("NO_REPEAT");
  });
});
describe("agent screens", () => {
  it("masks a secret control on the agent screen while the app screen keeps it", () => {
    const tui = createTestTui({
      columns: 40,
      rows: 6,
      spec: {
        root: "root",
        elements: {
          root: el("Stack", {}, ["token"]),
          token: el("Input", { label: "API token", agent: "secret" }),
        },
      },
    });
    tui.settle();
    tui.press("tab");
    tui.type("sk-live-1234");
    tui.settle();
    const appScreen = tui.screen().join("\n");
    expect(appScreen).toContain("API token");
    expect(appScreen).toContain("sk-live-1234");
    const snapshotScreen = createAgent(tui.tui).snapshot().screen.join("\n");
    expect(snapshotScreen).toContain("API token");
    expect(snapshotScreen).not.toContain("sk-live-1234");
    expect(snapshotScreen).toMatch(/#{5,}/);
  });
});
describe("resolveStyle tones", () => {
  const at = (theme: Record<string, unknown>) =>
    ({ theme: { ...defaultTheme, ...theme } }) as never;
  it("resolves a tone the theme names", () => {
    expect(resolveStyle(at({}), { tone: "primary" })).toEqual(
      defaultTheme.primary,
    );
    expect(resolveStyle(at({}), { tone: "warning" })).toEqual(
      defaultTheme.warning,
    );
    expect(resolveStyle(at({}), { tone: "focusBorder" })).toEqual(
      defaultTheme.focusBorder,
    );
  });
  it("keeps the base style for a tone the theme does not name", () => {
    expect(resolveStyle(at({}), { tone: "nope", fg: 3 })).toEqual({ fg: 3 });
    expect(resolveStyle(at({}), { tone: "constructor", fg: 3 })).toEqual({
      fg: 3,
    });
    expect(resolveStyle(at({}), { tone: "toString", fg: 3 })).toEqual({
      fg: 3,
    });
  });
  it("ignores an auto surface and keeps a surface style", () => {
    expect(resolveStyle(at({ surface: "auto" }), { tone: "surface" })).toEqual(
      {},
    );
    const surface = { bg: 4 };
    expect(resolveStyle(at({ surface }), { tone: "surface" })).toEqual(surface);
  });
});
describe("streaming and running", () => {
  it("paints streamed specs and exposes them to the agent", async () => {
    const tui = createTestTui({ columns: 60, rows: 12 });
    let controller!: ReadableStreamDefaultController<string>;
    const stream = new ReadableStream<string>({
      start(next) {
        controller = next;
      },
    });
    const consuming = tui.consumeStream(stream);
    await tick();
    expect(tui.session.status.phase).toBe("streaming");
    expect(tui.screen().join("\n")).toContain("Loading...");
    controller.enqueue('{"op":"add","path":"/root","value":"root"}\n');
    controller.enqueue(
      '{"op":"add","path":"/elements/root","value":{"type":"Stack","props":{"direction":"vertical"},"children":["status"]}}\n',
    );
    controller.enqueue(
      '{"op":"add","path":"/elements/status","value":{"type":"Text","props":{"content":"Streaming..."},"children":[]}}\n',
    );
    await tick();
    expect(tui.screen().join("\n")).toContain("Streaming...");
    controller.enqueue(
      '{"op":"add","path":"/elements/widget","value":{"type":"Button","props":{"label":"Confirm"},"children":[]}}\n',
    );
    controller.enqueue(
      '{"op":"add","path":"/elements/root/children","value":["status","widget"]}\n',
    );
    controller.close();
    await consuming;
    expect(tui.session.status).toEqual({ phase: "ready", patchCount: 5 });
    expect(tui.screen().join("\n")).toContain("[ Confirm ]");
    expect(
      tui
        .agent()
        .snapshot()
        .components.map((c) => c.ref),
    ).toContain("widget");
  });
  it("closes the session on Ctrl+C and ignores late writes", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    Object.assign(output, { columns: 60, rows: 12 });
    const previousExitCode = process.exitCode;
    try {
      const app = runTui({ input, output });
      input.write("\x03");
      await tick();
      await tick();
      expect(app.session.status.phase).toBe("closed");
      app.session.setValue("/late", 1);
      expect(app.session.getValue("/late")).toBeUndefined();
      expect(app.session.dispatch({ type: "stream.start" }).phase).toBe(
        "closed",
      );
      expect(() => input.write("\x03")).not.toThrow();
      await app.done();
    } finally {
      process.exitCode = previousExitCode;
    }
  });
});
