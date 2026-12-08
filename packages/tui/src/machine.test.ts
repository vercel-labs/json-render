import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MAX_ACTION_STEPS,
  createStateStore,
  defineCatalog,
  type ActionBinding,
  type Spec,
} from "@json-render/core";
import { standardComponentDefinitions } from "./catalog";
import { createSession } from "./machine";
import { schema } from "./schema";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const buttonSpec: Spec = {
  root: "root",
  elements: {
    root: {
      type: "Button",
      props: { label: "Go" },
      children: [],
      on: {
        press: {
          action: "setState",
          params: { statePath: "/ok", value: true },
        },
      },
      watch: { "/ok": { action: "exit" } },
    },
  },
  state: { ok: false },
};

describe("catalog", () => {
  it("validates state, on, and watch while listing built-ins once", () => {
    const catalog = defineCatalog(schema, {
      components: standardComponentDefinitions,
      actions: {},
    });
    const result = catalog.validate(buttonSpec);
    expect(result.success).toBe(true);
    if (!result.success) return;
    const data = result.data as {
      state?: Record<string, unknown>;
      elements: Record<string, { on?: unknown; watch?: unknown }>;
    };
    expect(data.state).toEqual({ ok: false });
    expect(data.elements.root?.on).toBeDefined();
    expect(data.elements.root?.watch).toBeDefined();
    const prompt = catalog.prompt();
    for (const name of ["setState", "pushState", "removeState", "exit"]) {
      expect(prompt.match(new RegExp(`^- ${name}:`, "gm"))).toHaveLength(1);
    }
  });
});

describe("session state machine", () => {
  it("walks idle to streaming to ready to closed and ignores later events", () => {
    const session = createSession();
    expect(session.status).toEqual({ phase: "idle" });
    session.dispatch({ type: "stream.start" });
    expect(session.status).toEqual({ phase: "streaming", patchCount: 0 });
    session.dispatch({
      type: "stream.chunk",
      chunk: '{"op":"add","path":"/root","value":"root"}\n',
    });
    expect(session.status).toEqual({ phase: "streaming", patchCount: 1 });
    session.dispatch({ type: "stream.end" });
    expect(session.status).toEqual({ phase: "ready", patchCount: 1 });
    session.dispatch({ type: "exit", exitCode: 3, result: { ok: true } });
    const closed = session.status;
    expect(closed).toEqual({
      phase: "closed",
      exitCode: 3,
      result: { ok: true },
    });
    expect(session.outcome).toMatchObject({
      exitCode: 3,
      result: { ok: true },
    });
    session.dispatch({ type: "spec.set", spec: buttonSpec });
    session.setValue("/late", true);
    expect(session.status).toBe(closed);
    expect(session.spec?.root).toBe("root");
    expect(session.getValue("/late")).toBeUndefined();
  });
  it("enters error, reports once, and recovers via spec.set", () => {
    const onError = vi.fn();
    const session = createSession({ onError });
    session.dispatch({ type: "stream.start" });
    session.dispatch({ type: "stream.error", error: new Error("bad chunk") });
    expect(session.status).toEqual({
      phase: "error",
      message: "bad chunk",
      patchCount: 0,
    });
    expect(onError).toHaveBeenCalledTimes(1);
    session.dispatch({ type: "spec.set", spec: buttonSpec });
    expect(session.status).toEqual({ phase: "ready", patchCount: 0 });
    expect(session.spec?.elements.root?.props).toEqual({ label: "Go" });
  });
});

describe("streams and spec ownership", () => {
  it("consumes async chunks, ignores prose, and flushes a trailing patch", async () => {
    const session = createSession();
    async function* chunks() {
      yield '{"op":"add","path":"/root","value":"root"}\n{"op":"add","path":"/elements/roo';
      yield 't","value":{"type":"Text","props":{"content":"Hi"},"children":[]}}\nnot a patch\n\n';
      yield '{"op":"add","path":"/state","value":{"count":0}}';
    }
    await session.consumeStream(chunks());
    expect(session.status).toEqual({ phase: "ready", patchCount: 3 });
    expect(session.spec?.elements.root?.props).toEqual({ content: "Hi" });
    expect(session.getValue("/count")).toBe(0);
  });
  it("composes direct patches with a stream without mutating the caller spec", () => {
    const caller: Spec = {
      root: "root",
      elements: { root: { type: "Stack", props: {}, children: [] } },
    };
    const session = createSession({ spec: caller });
    session.dispatch({
      type: "stream.patch",
      patch: {
        op: "add",
        path: "/elements/early",
        value: { type: "Text", props: {}, children: [] },
      },
    });
    expect(session.spec?.elements.early).toBeDefined();
    expect(caller.elements.early).toBeUndefined();
    session.dispatch({ type: "stream.start" });
    session.dispatch({
      type: "stream.patch",
      patch: {
        op: "add",
        path: "/elements/patched",
        value: { type: "Text", props: {}, children: [] },
      },
    });
    session.dispatch({
      type: "stream.chunk",
      chunk: '{"op":"add","path":"/root","value":"main"}\n',
    });
    expect(session.spec?.root).toBe("main");
    expect(session.spec?.elements.patched).toBeDefined();
    expect(caller.elements.patched).toBeUndefined();
    expect(caller.root).toBe("root");
  });
  it("consumes a ReadableStream and flushes its trailing line", async () => {
    const session = createSession();
    const stream = new ReadableStream<string>({
      start(controller) {
        controller.enqueue('{"op":"add","path":"/root","value":"root"}\n');
        controller.enqueue(
          '{"op":"add","path":"/elements/root","value":{"type":"Text","props":{"content":"From stream"},"children":[]}}',
        );
        controller.close();
      },
    });
    await session.consumeStream(stream);
    expect(session.status).toEqual({ phase: "ready", patchCount: 2 });
    expect(session.spec?.elements.root?.props).toEqual({
      content: "From stream",
    });
  });
  it("invalidates a stale stream after spec.set", async () => {
    const session = createSession();
    async function* slow() {
      yield '{"op":"add","path":"/root","value":"streamed"}\n';
      await new Promise((resolve) => setTimeout(resolve, 5));
      yield '{"op":"add","path":"/elements/late","value":{"type":"Text","props":{},"children":[]}}\n';
    }
    const consuming = session.consumeStream(slow());
    await tick();
    session.dispatch({ type: "spec.set", spec: buttonSpec });
    await consuming;
    expect(session.status).toMatchObject({ phase: "ready" });
    expect(session.spec?.root).toBe("root");
    expect(session.spec?.elements.late).toBeUndefined();
  });
  it("cancels a stalled ReadableStream on exit", async () => {
    const session = createSession();
    let cancelCalled = 0;
    const stream = new ReadableStream<string>({
      cancel() {
        cancelCalled += 1;
      },
    });
    const consuming = session.consumeStream(stream);
    await tick();
    expect(stream.locked).toBe(true);
    session.dispatch({ type: "exit", exitCode: 7 });
    await consuming;
    expect(session.status).toEqual({
      phase: "closed",
      exitCode: 7,
      result: undefined,
    });
    expect(cancelCalled).toBe(1);
    expect(stream.locked).toBe(false);
  });
});

describe("dirty state and watches", () => {
  it("tracks setValue and external store writes across a later state seed", async () => {
    const store = createStateStore({ draft: "", other: "" });
    const session = createSession({
      store,
      spec: {
        root: "root",
        elements: {
          root: {
            type: "Stack",
            props: {},
            children: [],
            watch: {
              "/draft": {
                action: "setState",
                params: { statePath: "/preview", value: { $state: "/draft" } },
              },
            },
          },
        },
      },
    });
    session.setValue("/other", "typed");
    await tick();
    store.set("/draft", "live");
    await tick();
    expect(session.getValue("/preview")).toBe("live");
    session.dispatch({
      type: "spec.set",
      spec: {
        root: "root",
        elements: { root: { type: "Stack", props: {}, children: [] } },
        state: { draft: "seed", other: "seed" },
      },
    });
    expect(session.getValue("/draft")).toBe("live");
    expect(session.getValue("/other")).toBe("typed");
  });
  it("stops an oscillating watch loop at the step budget", async () => {
    let flips = 0;
    const session = createSession({
      state: { a: true, b: true },
      spec: {
        root: "root",
        elements: {
          root: {
            type: "Stack",
            props: {},
            children: [],
            watch: {
              "/a": { action: "flip", params: { target: "/b" } },
              "/b": { action: "flip", params: { target: "/a" } },
              "/ping": {
                action: "setState",
                params: { statePath: "/pong", value: true },
              },
            },
          },
        },
      },
      actions: {
        flip(params, { state, setState }) {
          flips += 1;
          const target = String(params.target);
          setState(
            target,
            !(state as Record<string, unknown>)[target.slice(1)],
          );
        },
      },
    });
    session.setValue("/a", false);
    for (
      let index = 0;
      index < 200 && flips < DEFAULT_MAX_ACTION_STEPS;
      index += 1
    )
      await tick();
    await tick();
    expect(flips).toBe(DEFAULT_MAX_ACTION_STEPS);
    expect(session.status.phase).toBe("ready");
    session.setValue("/ping", 1);
    await tick();
    expect(session.getValue("/pong")).toBe(true);
  });
});

describe("actions", () => {
  it("runs setState, pushState, removeState, and exit", async () => {
    const session = createSession({
      state: { count: 0, items: [], draft: "$id" },
    });
    await session.trigger({
      action: "setState",
      params: { statePath: "/count", value: 5 },
    });
    expect(session.getValue("/count")).toBe(5);
    await session.trigger({
      action: "pushState",
      params: {
        statePath: "/items",
        value: { text: { $state: "/draft" }, id: "$id" },
      },
    });
    const items = session.getValue("/items") as Array<{
      text: string;
      id: string;
    }>;
    expect(items).toHaveLength(1);
    expect(items[0]?.text).toBe("$id");
    expect(items[0]?.id).not.toBe("$id");
    session.setValue("/items", [1, 2, 3]);
    await session.trigger({
      action: "removeState",
      params: { statePath: "/items", index: 1 },
    });
    expect(session.getValue("/items")).toEqual([1, 3]);
    await session.trigger({
      action: "exit",
      params: { code: 4, result: { done: true } },
    });
    expect(session.status).toEqual({
      phase: "closed",
      exitCode: 4,
      result: { done: true },
    });
  });
  it("runs a custom handler with resolved params", async () => {
    const session = createSession({
      state: { draft: "hello" },
      actions: {
        save(params, { setState, exit }) {
          setState("/saved", params.value);
          exit({ saved: params.value });
        },
      },
    });
    await session.trigger({
      action: "save",
      params: { value: { $state: "/draft" } },
    });
    expect(session.getValue("/saved")).toBe("hello");
    expect(session.outcome?.result).toEqual({ saved: "hello" });
  });

  it("rejects a doubling setState chain before it grows without bound", async () => {
    const onError = vi.fn();
    const session = createSession({ state: { text: "seed" }, onError });
    const doubling: ActionBinding = {
      action: "setState",
      params: {
        statePath: "/text",
        value: { $template: "${/text}${/text}" },
      },
    };
    doubling.onSuccess = doubling;
    const started = performance.now();
    await expect(session.trigger(doubling)).rejects.toThrow(/expanded text/i);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(2_000);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(session.getValue("/text")).length).toBeLessThanOrEqual(
      2 * 1_024 * 1_024,
    );
  });

  it("runs a short chained template action", async () => {
    const session = createSession({ state: { text: "a" } });
    const second: ActionBinding = {
      action: "setState",
      params: { statePath: "/text", value: { $template: "${/text}c" } },
    };
    await session.trigger({
      action: "setState",
      params: { statePath: "/text", value: { $template: "${/text}b" } },
      onSuccess: second,
    });
    expect(session.getValue("/text")).toBe("abc");
  });

  it("rejects a state write whose single string exceeds the size budget", () => {
    const session = createSession({ state: { text: "" } });
    session.setValue("/text", "x".repeat(1_048_577));
    expect(session.getValue("/text")).toBe("");
    session.setValue("/text", "x".repeat(1_024));
    expect(String(session.getValue("/text")).length).toBe(1_024);
  });

  it("charges values read directly from state before cloning params", async () => {
    const big = "x".repeat(1_000_000);
    const session = createSession({ state: { big } });
    const params: Record<string, unknown> = { statePath: "/copy" };
    for (let index = 0; index < 9; index += 1) {
      params[`k${index}`] = { $state: "/big" };
    }
    await expect(
      session.trigger({ action: "setState", params }),
    ).rejects.toThrow(/character budget/);
    expect(session.getValue("/copy")).toBeUndefined();
  });

  it("copies a direct state read into params within the text budget", async () => {
    const text = "x".repeat(1_000);
    const session = createSession({ state: { text } });
    await session.trigger({
      action: "setState",
      params: { statePath: "/copy", value: { $state: "/text" } },
    });
    expect(session.getValue("/copy")).toBe(text);
  });

  it("rejects an accessor read from state before cloning params", async () => {
    const read = vi.fn(() => "hidden");
    const value: Record<string, unknown> = {};
    Object.defineProperty(value, "lazy", { enumerable: true, get: read });
    const session = createSession({ state: { value } });
    await expect(
      session.trigger({
        action: "setState",
        params: { statePath: "/copy", value: { $state: "/value" } },
      }),
    ).rejects.toThrow(/accessor/);
    expect(read).not.toHaveBeenCalled();
    expect(session.getValue("/copy")).toBeUndefined();
  });

  it("rejects a built-in read from state before cloning params", async () => {
    const value = new Map([["a", "b"]]);
    Object.setPrototypeOf(value, null);
    const session = createSession({ state: { value } });
    await expect(
      session.trigger({
        action: "setState",
        params: { statePath: "/copy", value: { $state: "/value" } },
      }),
    ).rejects.toThrow(/plain data/);
    expect(session.getValue("/copy")).toBeUndefined();
  });
});

describe("confirmations", () => {
  const approve: ActionBinding = {
    action: "setState",
    params: { statePath: "/decision", value: { $state: "/draft" } },
    confirm: {
      title: "Approve ${/draft}",
      message: "Decide.",
      confirmLabel: "Yes",
      cancelLabel: "No",
    },
  };
  it("freezes params and title at prompt time", async () => {
    const session = createSession({ state: { draft: "yes" } });
    const pending = session.trigger(approve);
    expect(session.pendingConfirmation?.title).toBe("Approve yes");
    session.setValue("/draft", "no");
    session.dispatch({ type: "confirm.accept" });
    await pending;
    expect(session.getValue("/decision")).toBe("yes");
    expect(session.pendingConfirmation).toBeNull();
  });
  it("charges a removeState snapshot before cloning it", async () => {
    const row: Record<string, string> = {};
    for (let index = 0; index < 9; index += 1) {
      row[`chunk${index}`] = "x".repeat(1_000_000);
    }
    const session = createSession({ state: { rows: [row] } });
    const pending = session.trigger({
      action: "removeState",
      params: { statePath: "/rows", index: 0 },
      confirm: { title: "Remove", message: "Remove this row?" },
    });
    await expect(pending).rejects.toThrow(/character budget/);
    expect(session.pendingConfirmation).toBeNull();
    expect((session.getValue("/rows") as unknown[]).length).toBe(1);
  });

  it("snapshots a small removeState target for the confirmation", async () => {
    const session = createSession({
      state: { rows: [{ id: "a" }, { id: "b" }] },
    });
    const pending = session.trigger({
      action: "removeState",
      params: { statePath: "/rows", index: 0 },
      confirm: { title: "Remove", message: "Remove the first row?" },
    });
    expect(session.pendingConfirmation).not.toBeNull();
    session.dispatch({ type: "confirm.accept" });
    await pending;
    expect(session.getValue("/rows")).toEqual([{ id: "b" }]);
  });

  it("stops the rest of an action array on cancel", async () => {
    const session = createSession();
    const pending = session.trigger([
      approve,
      { action: "setState", params: { statePath: "/after", value: true } },
    ]);
    session.dispatch({ type: "confirm.cancel" });
    await pending;
    expect(session.getValue("/decision")).toBeUndefined();
    expect(session.getValue("/after")).toBeUndefined();
  });
  it("settles a pending confirmation when the session exits", async () => {
    const session = createSession();
    const pending = session.trigger(approve);
    session.dispatch({ type: "exit", exitCode: 0 });
    await expect(pending).resolves.toBeUndefined();
    expect(session.pendingConfirmation).toBeNull();
    expect(session.status.phase).toBe("closed");
  });
  it("blocks sparse distant array-index writes and bounds external sparse diffs", async () => {
    const store = createStateStore({ items: ["a"], trigger: "" });
    const session = createSession({
      store,
      spec: {
        root: "r",
        state: { seeded: { "1000000000": "boom" } },
        elements: {
          r: {
            type: "Text",
            props: { content: "x" },
            children: [],
            watch: {
              "/trigger": {
                action: "setState",
                params: { statePath: "/items/1000000000", value: "boom" },
              },
            },
          },
        },
      },
    });
    expect(session.getValue("/seeded")).toBeUndefined();
    session.setValue("/brandNew/1000000000", "boom");
    expect(session.getValue("/brandNew")).toBeUndefined();
    session.setValue("/trigger", "go");
    await tick();
    expect(session.getValue("/items")).toEqual(["a"]);
    session.setValue("/items/1", "b");
    expect(session.getValue("/items")).toEqual(["a", "b"]);
    session.dispatch({
      type: "stream.patch",
      patch: { op: "add", path: "/state/patched/1000000000", value: "boom" },
    });
    expect(session.getValue("/patched")).toBeUndefined();
    const sparse: unknown[] = [];
    sparse[1_000_000_000] = "external";
    store.set("/items", sparse);
    await tick();
    expect(Array.isArray(session.getValue("/items"))).toBe(true);

    const copySession = createSession();
    copySession.dispatch({ type: "stream.start" });
    copySession.dispatch({
      type: "stream.patch",
      patch: { op: "add", path: "/root", value: "r" },
    });
    copySession.dispatch({
      type: "stream.patch",
      patch: {
        op: "add",
        path: "/elements/r",
        value: { type: "Text", props: { p0: { v: 1 } }, children: [] },
      },
    });
    for (let i = 0; i < 20; i += 1) {
      copySession.dispatch({
        type: "stream.patch",
        patch: { op: "add", path: `/elements/r/props/p${i + 1}`, value: {} },
      });
      copySession.dispatch({
        type: "stream.patch",
        patch: {
          op: "copy",
          from: `/elements/r/props/p${i}`,
          path: `/elements/r/props/p${i + 1}/a`,
        },
      });
      copySession.dispatch({
        type: "stream.patch",
        patch: {
          op: "copy",
          from: `/elements/r/props/p${i}`,
          path: `/elements/r/props/p${i + 1}/b`,
        },
      });
    }
    const p1 = copySession.spec?.elements.r?.props.p1 as
      | { a?: unknown; b?: unknown }
      | undefined;
    expect(p1?.a).not.toBe(p1?.b);
    expect(copySession.spec?.elements.r?.props.p13).toEqual({});

    const repeatSession = createSession({
      store: createStateStore({
        items: [{ title: "Ship release" }],
        copied: [],
        draft: "unsaved text",
        big: Array.from({ length: 5000 }, (_, i) => ({ a: i, b: i })),
      }),
    });
    await repeatSession.trigger(
      {
        action: "pushState",
        params: {
          statePath: "/copied",
          value: { id: "$id", title: { $item: "title" } },
        },
      },
      { item: { title: "Ship release" }, index: 0, basePath: "/items/0" },
    );
    const copied = repeatSession.getValue("/copied") as Array<{
      id: string;
      title: string;
    }>;
    expect(copied).toHaveLength(1);
    expect(copied[0]?.title).toBe("Ship release");
    expect(copied[0]?.id).toMatch(/\S+/);

    await repeatSession.trigger({
      action: "pushState",
      params: {
        statePath: "/big",
        value: { a: 1, b: 2 },
        clearStatePath: "/draft",
      },
    });
    expect((repeatSession.getValue("/big") as unknown[]).length).toBe(5000);
    expect(repeatSession.getValue("/draft")).toBe("unsaved text");
  });
});
