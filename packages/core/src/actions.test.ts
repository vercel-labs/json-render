import { describe, it, expect, vi } from "vitest";
import {
  DEFAULT_MAX_ACTION_STEPS,
  resolveAction,
  executeAction,
  interpolateString,
  actionBinding,
  ActionBindingSchema,
  ActionOnSuccessSchema,
  ActionOnErrorSchema,
  type ActionBinding,
} from "./actions";
import { findFormValue } from "./types";
import { TextBudget, TextBudgetError } from "./text-budget";

describe("onSuccess/onError schemas", () => {
  it("keeps params on the onSuccess action form", () => {
    const parsed = ActionOnSuccessSchema.parse({
      action: "toast",
      params: { message: "Saved" },
    });
    expect(parsed).toEqual({ action: "toast", params: { message: "Saved" } });
  });

  it("keeps params on the onError action form", () => {
    const parsed = ActionOnErrorSchema.parse({
      action: "toast",
      params: { message: "Failed" },
    });
    expect(parsed).toEqual({ action: "toast", params: { message: "Failed" } });
  });

  it("parses an array of onSuccess steps", () => {
    const steps = [
      { set: { "/isLoading": false } },
      { action: "toast", params: { message: "Saved" } },
      { navigate: "/done" },
    ];

    expect(ActionOnSuccessSchema.parse(steps)).toEqual(steps);
  });

  it("parses an array of onError steps", () => {
    const steps = [
      { set: { "/page": 1, "/isLoading": false } },
      { action: "toast", params: { message: "Failed" } },
    ];

    expect(ActionOnErrorSchema.parse(steps)).toEqual(steps);
  });

  it("rejects a malformed step inside an onSuccess array", () => {
    expect(() =>
      ActionOnSuccessSchema.parse([
        { set: { "/isLoading": false } },
        { foo: 1 },
      ]),
    ).toThrow();
  });

  it("rejects a malformed step inside an onError array", () => {
    expect(() =>
      ActionOnErrorSchema.parse([{ set: { "/isLoading": false } }, { foo: 1 }]),
    ).toThrow();
  });

  it("parses a binding whose onSuccess and onError are step arrays", () => {
    const parsed = ActionBindingSchema.parse({
      action: "save",
      onSuccess: [{ set: { "/isLoading": false } }, { navigate: "/done" }],
      onError: [{ set: { "/error": "$error.message" } }],
    });

    expect(parsed.onSuccess).toEqual([
      { set: { "/isLoading": false } },
      { navigate: "/done" },
    ]);
    expect(parsed.onError).toEqual([{ set: { "/error": "$error.message" } }]);
  });
});

describe("interpolateString", () => {
  it("interpolates ${path} expressions", () => {
    const data = { user: { name: "Alice" }, count: 5 };

    expect(interpolateString("Hello ${/user/name}!", data)).toBe(
      "Hello Alice!",
    );
    expect(interpolateString("${/user/name} has ${/count} items", data)).toBe(
      "Alice has 5 items",
    );
  });

  it("returns string unchanged when no variables", () => {
    expect(interpolateString("No vars here", {})).toBe("No vars here");
  });

  it("replaces missing values with empty string", () => {
    expect(interpolateString("Hello ${/missing}!", {})).toBe("Hello !");
  });

  it("handles multiple occurrences of same variable", () => {
    const data = { name: "Bob" };
    expect(interpolateString("${/name} says ${/name}", data)).toBe(
      "Bob says Bob",
    );
  });
});

describe("resolveAction", () => {
  it("resolves literal params", () => {
    const resolved = resolveAction(
      {
        action: "navigate",
        params: { url: "/home", count: 5 },
      },
      {},
    );

    expect(resolved.action).toBe("navigate");
    expect(resolved.params.url).toBe("/home");
    expect(resolved.params.count).toBe(5);
  });

  it("resolves dynamic $state params", () => {
    const data = { userId: 123, settings: { theme: "dark" } };
    const resolved = resolveAction(
      {
        action: "updateUser",
        params: {
          id: { $state: "/userId" },
          theme: { $state: "/settings/theme" },
        },
      },
      data,
    );

    expect(resolved.params.id).toBe(123);
    expect(resolved.params.theme).toBe("dark");
  });

  it("passes a resolved dotted email to a form action handler", () => {
    const state = { form: { email: "john.doe@example.com" } };
    const resolved = resolveAction(
      {
        action: "createCustomer",
        params: { email: { $state: "/form/email" } },
      },
      state,
    );

    expect(findFormValue("email", resolved.params, state)).toBe(
      "john.doe@example.com",
    );
  });

  it("interpolates confirmation messages", () => {
    const data = { user: { name: "Alice" } };
    const resolved = resolveAction(
      {
        action: "delete",
        confirm: {
          title: "Delete ${/user/name}",
          message: "Are you sure you want to delete ${/user/name}?",
        },
      },
      data,
    );

    expect(resolved.confirm?.title).toBe("Delete Alice");
    expect(resolved.confirm?.message).toBe(
      "Are you sure you want to delete Alice?",
    );
  });

  it("preserves onSuccess and onError handlers", () => {
    const resolved = resolveAction(
      {
        action: "save",
        onSuccess: { navigate: "/success" },
        onError: { set: { error: "$error.message" } },
      },
      {},
    );

    expect(resolved.onSuccess).toEqual({ navigate: "/success" });
    expect(resolved.onError).toEqual({ set: { error: "$error.message" } });
  });
});

describe("executeAction", () => {
  it("calls the handler with resolved params", async () => {
    const handler = vi.fn().mockResolvedValue(undefined);

    await executeAction({
      action: { action: "test", params: { value: 42 } },
      handler,
      setState: vi.fn(),
    });

    expect(handler).toHaveBeenCalledWith({ value: 42 });
  });

  it("handles onSuccess with navigate", async () => {
    const navigate = vi.fn();

    await executeAction({
      action: {
        action: "test",
        params: {},
        onSuccess: { navigate: "/success" },
      },
      handler: vi.fn().mockResolvedValue(undefined),
      setState: vi.fn(),
      navigate,
    });

    expect(navigate).toHaveBeenCalledWith("/success");
  });

  it("handles onSuccess with set", async () => {
    const setState = vi.fn();

    await executeAction({
      action: {
        action: "test",
        params: {},
        onSuccess: { set: { saved: true, message: "Done" } },
      },
      handler: vi.fn().mockResolvedValue(undefined),
      setState,
    });

    expect(setState).toHaveBeenCalledWith("saved", true);
    expect(setState).toHaveBeenCalledWith("message", "Done");
  });

  it("handles onSuccess with action", async () => {
    const executeActionFn = vi.fn();

    await executeAction({
      action: {
        action: "test",
        params: {},
        onSuccess: { action: "followUp" },
      },
      handler: vi.fn().mockResolvedValue(undefined),
      setState: vi.fn(),
      executeAction: executeActionFn,
    });

    expect(executeActionFn).toHaveBeenCalledWith({ action: "followUp" });
  });

  it("handles onSuccess with action and params", async () => {
    const executeActionFn = vi.fn();

    await executeAction({
      action: {
        action: "save",
        params: {},
        onSuccess: { action: "toast", params: { message: "Saved" } },
      },
      handler: vi.fn().mockResolvedValue(undefined),
      setState: vi.fn(),
      executeAction: executeActionFn,
    });

    expect(executeActionFn).toHaveBeenCalledWith({
      action: "toast",
      params: { message: "Saved" },
    });
  });

  it("handles onError with set", async () => {
    const setState = vi.fn();
    const error = new Error("Something went wrong");

    await executeAction({
      action: {
        action: "test",
        params: {},
        onError: { set: { error: "$error.message" } },
      },
      handler: vi.fn().mockRejectedValue(error),
      setState,
    });

    expect(setState).toHaveBeenCalledWith("error", "Something went wrong");
  });

  it("handles onError with action", async () => {
    const executeActionFn = vi.fn();
    const error = new Error("Failed");

    await executeAction({
      action: {
        action: "test",
        params: {},
        onError: { action: "handleError" },
      },
      handler: vi.fn().mockRejectedValue(error),
      setState: vi.fn(),
      executeAction: executeActionFn,
    });

    expect(executeActionFn).toHaveBeenCalledWith({ action: "handleError" });
  });

  it("handles onError with action and params", async () => {
    const executeActionFn = vi.fn();
    const error = new Error("Failed");

    await executeAction({
      action: {
        action: "save",
        params: {},
        onError: { action: "toast", params: { message: "Save failed" } },
      },
      handler: vi.fn().mockRejectedValue(error),
      setState: vi.fn(),
      executeAction: executeActionFn,
    });

    expect(executeActionFn).toHaveBeenCalledWith({
      action: "toast",
      params: { message: "Save failed" },
    });
  });

  it("stops a handler list at the execution step budget", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const setState = vi.fn();

    await executeAction({
      action: {
        action: "save",
        params: {},
        onSuccess: Array.from({ length: 5000 }, () => ({
          set: { "/isLoading": false },
        })),
      },
      handler: vi.fn().mockResolvedValue(undefined),
      setState,
      maxSteps: 8,
    });

    expect(setState).toHaveBeenCalledTimes(8);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("stops an error handler list at the execution step budget", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const setState = vi.fn();

    await executeAction({
      action: {
        action: "save",
        params: {},
        onError: Array.from({ length: 5000 }, () => ({
          set: { "/error": "$error.message" },
        })),
      },
      handler: vi.fn().mockRejectedValue(new Error("boom")),
      setState,
      maxSteps: 4,
    });

    expect(setState).toHaveBeenCalledTimes(4);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("stops a handler list at the default step budget", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const setState = vi.fn();

    await executeAction({
      action: {
        action: "save",
        params: {},
        onSuccess: Array.from({ length: 5000 }, () => ({
          set: { "/isLoading": false },
        })),
      },
      handler: vi.fn().mockResolvedValue(undefined),
      setState,
    });

    expect(setState).toHaveBeenCalledTimes(DEFAULT_MAX_ACTION_STEPS);
    warn.mockRestore();
  });

  it("shares one step budget with nested success handlers", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const handler = vi.fn().mockResolvedValue(undefined);
    const setState = vi.fn();
    // Resolving each chained step, the way a provider does, keeps the budget of
    // the execution that dispatched it.
    const run = (binding: ActionBinding): Promise<void> =>
      executeAction({
        action: resolveAction(binding, {}),
        handler,
        setState,
        executeAction: run,
      });

    // A branching tree: with a budget per execution, the leaves alone would run
    // far more steps than the cap allows.
    function node(depth: number): ActionBinding {
      if (depth === 0) return { action: "leaf", params: {} };
      return {
        action: `node-${depth}`,
        params: {},
        onSuccess: [
          { set: { [`/n${depth}`]: true } },
          { ...node(depth - 1) },
          { ...node(depth - 1) },
        ] as ActionBinding["onSuccess"],
      };
    }

    await run(node(6));

    // Every executed step is a set step or a chained action, which calls the
    // handler once. The root handler is not a step.
    expect(setState.mock.calls.length + handler.mock.calls.length - 1).toBe(
      DEFAULT_MAX_ACTION_STEPS,
    );
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("shares one step budget with nested error handlers", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const setState = vi.fn();
    const handler = vi.fn(async (params: Record<string, unknown>) => {
      if (params.fail) throw new Error("boom");
    });
    const run = (binding: ActionBinding): Promise<void> =>
      executeAction({
        action: resolveAction(binding, {}),
        handler,
        setState,
        executeAction: run,
      });

    const inner = {
      action: "save",
      params: { fail: true },
      onSuccess: Array.from({ length: 200 }, () => ({
        set: { "/ok": true },
      })),
      onError: Array.from({ length: 200 }, () => ({
        set: { "/error": true },
      })),
    } as unknown as ActionBinding;

    await run({
      action: "outer",
      params: {},
      onSuccess: [inner] as ActionBinding["onSuccess"],
    });

    // The chained step takes one step, the remaining error steps take the rest.
    expect(setState).toHaveBeenCalledTimes(DEFAULT_MAX_ACTION_STEPS - 1);
    expect(setState).toHaveBeenCalledWith("/error", true);
    expect(setState).not.toHaveBeenCalledWith("/ok", true);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it.each([0, -1])("runs no steps when maxSteps is %i", async (maxSteps) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const setState = vi.fn();
    const executeActionFn = vi.fn();

    await executeAction({
      action: {
        action: "save",
        params: {},
        onSuccess: [{ set: { "/done": true } }],
      },
      handler: vi.fn().mockResolvedValue(undefined),
      setState,
      executeAction: executeActionFn,
      maxSteps,
    });
    await executeAction({
      action: {
        action: "save",
        params: {},
        onError: [{ set: { "/error": true } }],
      },
      handler: vi.fn().mockRejectedValue(new Error("boom")),
      setState,
      executeAction: executeActionFn,
      maxSteps,
    });

    expect(setState).not.toHaveBeenCalled();
    expect(executeActionFn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("keeps a chained budget at one warning per chain", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const setState = vi.fn();
    const run = (binding: ActionBinding): Promise<void> =>
      executeAction({
        action: resolveAction(binding, {}),
        handler: vi.fn().mockResolvedValue(undefined),
        setState,
        executeAction: run,
      });

    const inner = {
      action: "inner",
      params: {},
      onSuccess: Array.from({ length: 100 }, () => ({ set: { "/x": true } })),
    } as unknown as ActionBinding;

    await run({ action: "outer", params: {}, onSuccess: [inner] });

    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("runs an array of onSuccess steps in order", async () => {
    const calls: string[] = [];
    const setState = vi.fn((path: string) => calls.push(`set:${path}`));
    const navigate = vi.fn((path: string) => calls.push(`nav:${path}`));
    const executeActionFn = vi.fn(async (binding: ActionBinding) => {
      calls.push(`action:${binding.action}`);
    });

    await executeAction({
      action: {
        action: "save",
        params: {},
        onSuccess: [
          { set: { "/isLoading": false } },
          { action: "toast", params: { message: "Saved" } },
          { navigate: "/done" },
        ],
      },
      handler: vi.fn().mockResolvedValue(undefined),
      setState,
      navigate,
      executeAction: executeActionFn,
    });

    expect(calls).toEqual(["set:/isLoading", "action:toast", "nav:/done"]);
  });

  it("awaits each async onSuccess step before running the next", async () => {
    const order: string[] = [];
    let resolveSlow!: () => void;
    const slowDone = new Promise<void>((resolve) => {
      resolveSlow = resolve;
    });
    const executeActionFn = vi.fn(async (binding: ActionBinding) => {
      if (binding.action === "slow") {
        await slowDone;
        order.push("slow");
      }
    });
    const setState = vi.fn(() => order.push("set"));

    const promise = executeAction({
      action: {
        action: "save",
        params: {},
        onSuccess: [{ action: "slow" }, { set: { "/after": true } }],
      },
      handler: vi.fn().mockResolvedValue(undefined),
      setState,
      executeAction: executeActionFn,
    });

    expect(order).toEqual([]);
    resolveSlow();
    await promise;
    expect(order).toEqual(["slow", "set"]);
  });

  it("runs an array of onError steps in order with $error.message", async () => {
    const calls: Array<[string, unknown]> = [];
    const setState = vi.fn((path: string, value: unknown) => {
      calls.push([path, value]);
    });
    const executeActionFn = vi.fn(async () => {});

    await executeAction({
      action: {
        action: "save",
        params: {},
        onError: [
          { set: { "/page": 1, "/message": "$error.message" } },
          { action: "toast", params: { message: "Failed" } },
        ],
      },
      handler: vi.fn().mockRejectedValue(new Error("boom")),
      setState,
      executeAction: executeActionFn,
    });

    expect(calls).toEqual([
      ["/page", 1],
      ["/message", "boom"],
    ]);
    expect(executeActionFn).toHaveBeenCalledWith({
      action: "toast",
      params: { message: "Failed" },
    });
  });

  it("stops the onSuccess sequence when a step throws and runs onError", async () => {
    const calls: string[] = [];
    const setState = vi.fn((path: string, value: unknown) => {
      calls.push(`set:${path}=${String(value)}`);
    });
    const executeActionFn = vi.fn(async (binding: ActionBinding) => {
      calls.push(`action:${binding.action}`);
      if (binding.action === "toast") {
        throw new Error("toast failed");
      }
    });

    await executeAction({
      action: {
        action: "save",
        params: {},
        onSuccess: [
          { set: { "/isLoading": false } },
          { action: "toast" },
          { set: { "/saved": true } },
        ],
        onError: [{ set: { "/error": "$error.message" } }],
      },
      handler: vi.fn().mockResolvedValue(undefined),
      setState,
      executeAction: executeActionFn,
    });

    expect(calls).toEqual([
      "set:/isLoading=false",
      "action:toast",
      "set:/error=toast failed",
    ]);
  });

  it("runs nested step arrays through chained actions", async () => {
    const calls: string[] = [];
    const setState = vi.fn((path: string) => calls.push(`set:${path}`));
    const navigate = vi.fn((path: string) => calls.push(`nav:${path}`));
    const run = (binding: ActionBinding): Promise<void> =>
      executeAction({
        action: binding,
        handler: vi.fn().mockResolvedValue(undefined),
        setState,
        navigate,
        executeAction: run,
      });

    const inner: ActionBinding = {
      action: "inner",
      params: {},
      onSuccess: [{ set: { "/b": 2 } }, { navigate: "/done" }],
    };

    await run({
      action: "outer",
      params: {},
      onSuccess: [{ set: { "/a": 1 } }, inner],
    });

    expect(calls).toEqual(["set:/a", "set:/b", "nav:/done"]);
  });

  it("propagates an error thrown by an onError step", async () => {
    const setState = vi.fn();

    await expect(
      executeAction({
        action: {
          action: "save",
          params: {},
          onError: [{ set: { "/isLoading": false } }, { action: "toast" }],
        },
        handler: vi.fn().mockRejectedValue(new Error("save failed")),
        setState,
        executeAction: vi.fn().mockRejectedValue(new Error("toast failed")),
      }),
    ).rejects.toThrow("toast failed");

    expect(setState).toHaveBeenCalledWith("/isLoading", false);
  });

  it("re-throws error when no onError handler", async () => {
    const error = new Error("Unhandled");

    await expect(
      executeAction({
        action: { action: "test", params: {} },
        handler: vi.fn().mockRejectedValue(error),
        setState: vi.fn(),
      }),
    ).rejects.toThrow("Unhandled");
  });
});

describe("actionBinding helper", () => {
  describe("simple", () => {
    it("creates binding with action only", () => {
      const a = actionBinding.simple("navigate");

      expect(a.action).toBe("navigate");
      expect(a.params).toBeUndefined();
    });

    it("creates binding with params", () => {
      const a = actionBinding.simple("navigate", { url: "/home" });

      expect(a.action).toBe("navigate");
      expect(a.params).toEqual({ url: "/home" });
    });
  });

  describe("withConfirm", () => {
    it("creates binding with confirmation", () => {
      const a = actionBinding.withConfirm("delete", {
        title: "Confirm",
        message: "Are you sure?",
      });

      expect(a.action).toBe("delete");
      expect(a.confirm).toEqual({
        title: "Confirm",
        message: "Are you sure?",
      });
    });

    it("creates binding with confirmation and params", () => {
      const a = actionBinding.withConfirm(
        "delete",
        { title: "Delete", message: "Delete item?" },
        { id: 123 },
      );

      expect(a.action).toBe("delete");
      expect(a.params).toEqual({ id: 123 });
      expect(a.confirm?.title).toBe("Delete");
    });
  });

  describe("withSuccess", () => {
    it("creates binding with navigate success handler", () => {
      const a = actionBinding.withSuccess("save", { navigate: "/success" });

      expect(a.action).toBe("save");
      expect(a.onSuccess).toEqual({ navigate: "/success" });
    });

    it("creates binding with set success handler", () => {
      const a = actionBinding.withSuccess("save", { set: { saved: true } });

      expect(a.onSuccess).toEqual({ set: { saved: true } });
    });

    it("creates binding with success handler and params", () => {
      const a = actionBinding.withSuccess(
        "save",
        { navigate: "/done" },
        { data: "test" },
      );

      expect(a.params).toEqual({ data: "test" });
      expect(a.onSuccess).toEqual({ navigate: "/done" });
    });
  });
});

describe("confirmation text budget", () => {
  it("charges literal confirmation text to the shared budget", () => {
    const budget = new TextBudget({ maxStringLength: 64, maxTotalChars: 120 });
    const binding: ActionBinding = {
      action: "delete",
      confirm: { title: "x".repeat(60), message: "y".repeat(60) },
    };
    const resolved = resolveAction(binding, {}, { textBudget: budget });
    expect(resolved.confirm?.title).toBe("x".repeat(60));
    expect(resolved.confirm?.message).toBe("y".repeat(60));
    expect(budget.remainingChars).toBe(0);
    expect(() => resolveAction(binding, {}, { textBudget: budget })).toThrow(
      TextBudgetError,
    );
  });

  it("charges confirmation labels that are not interpolated", () => {
    const budget = new TextBudget({ maxStringLength: 64, maxTotalChars: 8 });
    const binding: ActionBinding = {
      action: "delete",
      confirm: {
        title: "a",
        message: "b",
        confirmLabel: "ccc",
        cancelLabel: "dddd",
      },
    };
    expect(() => resolveAction(binding, {}, { textBudget: budget })).toThrow(
      /character budget/,
    );
  });
});
