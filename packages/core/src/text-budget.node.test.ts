// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { TextBudget, chargeResolvedValue } from "./text-budget";

describe("plain-record fast path on Node.js", () => {
  it("validates plain records without running a brand probe", async () => {
    const originalGetTime = Date.prototype.getTime;
    const originalMapHas = Map.prototype.has;
    let dateProbes = 0;
    let mapProbes = 0;
    // Only a call whose receiver is not the built-in can come from a brand
    // probe; other callers pass a real instance.
    Date.prototype.getTime = function (this: Date): number {
      if (!(this instanceof Date)) dateProbes += 1;
      return originalGetTime.call(this);
    };
    Map.prototype.has = function (
      this: Map<unknown, unknown>,
      key: unknown,
    ): boolean {
      if (!(this instanceof Map)) mapProbes += 1;
      return originalMapHas.call(this, key);
    } as typeof Map.prototype.has;

    try {
      vi.resetModules();
      const fresh = await import("./text-budget");
      const budget = new fresh.TextBudget({
        maxStringLength: 100,
        maxTotalChars: 100,
        maxResolvedEntries: 2_000,
      });
      fresh.chargeResolvedValue(
        Array.from({ length: 1_000 }, () => ({})),
        budget,
      );
      // `util.types` answers for both brands, so the throwing probes never run
      // for an ordinary record.
      expect(dateProbes).toBe(0);
      expect(mapProbes).toBe(0);
    } finally {
      Date.prototype.getTime = originalGetTime;
      Map.prototype.has = originalMapHas;
    }
  });

  it("rejects cross-realm built-ins whose prototypes were replaced", () => {
    // Read `node:vm` through the runtime so the test needs no Node.js types.
    const vm = (
      globalThis as {
        process?: { getBuiltinModule?: (id: string) => unknown };
      }
    ).process?.getBuiltinModule?.("node:vm") as
      | { runInNewContext(source: string): unknown }
      | undefined;
    expect(vm).toBeDefined();
    if (vm === undefined) return;
    const otherRealm = vm.runInNewContext(
      "({ date: new Date(0), map: new Map([['a', 'b']]), set: new Set(['a']), regexp: /x/, error: new Error('x') })",
    ) as Record<string, object>;
    for (const value of Object.values(otherRealm)) {
      Object.setPrototypeOf(value, Object.prototype);
      expect(() => chargeResolvedValue(value, new TextBudget())).toThrow(
        /plain data/,
      );
    }
  });
});

/**
 * Node.js implements the `Blob.prototype.size` brand check as
 * `object?.[kHandle]`, a property read on the receiver, so a probe built on that
 * getter runs a record's accessor before it throws. These tests pin the
 * getter-free replacement on the runtime that exposed the issue.
 */
function nodeBlobHandleSymbol(): symbol {
  const sample = new Blob(["x"]);
  const symbol = Object.getOwnPropertySymbols(sample).find(
    (candidate) => candidate.description === "kHandle",
  );
  expect(symbol).toBeDefined();
  if (symbol === undefined) throw new Error("Blob handle symbol not found");
  return symbol;
}

describe("Blob brand on Node.js", () => {
  it("runs no receiver getter on the plain-record path", () => {
    const budget = new TextBudget({ maxStringLength: 100, maxTotalChars: 100 });
    const read = vi.fn(() => ({ handle: true }) as object);
    const record: Record<string | symbol, unknown> = {};
    Object.defineProperty(record, nodeBlobHandleSymbol(), {
      configurable: true,
      get: read,
    });

    chargeResolvedValue(record, budget);

    expect(read).not.toHaveBeenCalled();
    expect(budget.remainingChars).toBe(100);
  });

  it("runs no receiver getter while describeValueType builds an error", () => {
    const budget = new TextBudget();
    const read = vi.fn(() => ({ handle: true }) as object);
    const instance = Object.create({ inherited: true }) as Record<
      string | symbol,
      unknown
    >;
    Object.defineProperty(instance, nodeBlobHandleSymbol(), {
      configurable: true,
      get: read,
    });

    expect(() => chargeResolvedValue(instance, budget)).toThrow(
      /class instance/,
    );
    expect(read).not.toHaveBeenCalled();
  });

  it("still rejects a Blob whose prototype was replaced", () => {
    const budget = new TextBudget({ maxStringLength: 100, maxTotalChars: 100 });
    const hidden = new Blob(["x"]);
    Object.setPrototypeOf(hidden, Object.prototype);
    Object.defineProperty(hidden, Symbol.toStringTag, { value: "Object" });

    expect(() => chargeResolvedValue(hidden, budget)).toThrow(/a Blob/);
  });
});
