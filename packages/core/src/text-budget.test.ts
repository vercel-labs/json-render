import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MAX_EXPANDED_STRING,
  DEFAULT_MAX_EXPANDED_TEXT,
  TextBudget,
  TextBudgetError,
  chargeResolvedValue,
  expandTemplate,
} from "./text-budget";

/** Strip a built-in's prototype so only its internal slots still identify it. */
function hiddenPrototype<T extends object>(value: T): T {
  Object.setPrototypeOf(value, null);
  return value;
}

describe("TextBudget", () => {
  it("charges characters until the total is spent", () => {
    const budget = new TextBudget({ maxStringLength: 100, maxTotalChars: 150 });
    budget.charge(100);
    expect(budget.remainingChars).toBe(50);
    budget.charge(50);
    expect(budget.remainingChars).toBe(0);
    expect(() => budget.charge(1)).toThrow(TextBudgetError);
  });

  it("rejects one string larger than the per-string cap", () => {
    const budget = new TextBudget({
      maxStringLength: 10,
      maxTotalChars: 1_000,
    });
    expect(() => budget.charge(11)).toThrow(/exceeds 10 characters/);
    expect(budget.remainingChars).toBe(1_000);
  });

  it("ignores empty and invalid lengths", () => {
    const budget = new TextBudget({ maxStringLength: 10, maxTotalChars: 10 });
    budget.charge(0);
    budget.charge(-5);
    budget.charge(Number.NaN);
    expect(budget.remainingChars).toBe(10);
  });

  it("normalizes non-finite and sub-one limits", () => {
    for (const options of [
      { maxStringLength: 0, maxTotalChars: 0 },
      { maxStringLength: -1, maxTotalChars: -1 },
      { maxStringLength: Infinity, maxTotalChars: Infinity },
      { maxStringLength: Number.NaN, maxTotalChars: Number.NaN },
    ]) {
      const budget = new TextBudget(options);
      expect(budget.maxStringLength).toBe(DEFAULT_MAX_EXPANDED_STRING);
      expect(budget.maxTotalChars).toBe(DEFAULT_MAX_EXPANDED_TEXT);
      expect(budget.remainingChars).toBe(DEFAULT_MAX_EXPANDED_TEXT);
    }
  });
});

describe("expandTemplate", () => {
  it("returns templates without references unchanged and charges them", () => {
    const budget = new TextBudget();
    const template = "no references here";
    expect(expandTemplate(template, () => "", budget)).toBe(template);
    expect(budget.remainingChars).toBe(DEFAULT_MAX_EXPANDED_TEXT - 18);
  });

  it("charges a literal template against the per-string cap", () => {
    const budget = new TextBudget({ maxStringLength: 4, maxTotalChars: 1_000 });
    expect(() => expandTemplate("abcde", () => "", budget)).toThrow(
      /exceeds 4 characters/,
    );
    expect(budget.remainingChars).toBe(1_000);
    expect(expandTemplate("abcd", () => "", budget)).toBe("abcd");
    expect(budget.remainingChars).toBe(996);
  });

  it("charges a literal template against the shared budget", () => {
    const budget = new TextBudget({ maxStringLength: 100, maxTotalChars: 10 });
    expect(expandTemplate("abcde", () => "", budget)).toBe("abcde");
    expect(expandTemplate("abcde", () => "", budget)).toBe("abcde");
    expect(() => expandTemplate("a", () => "", budget)).toThrow(
      /character budget/,
    );
  });

  it("charges references that resolve to no text", () => {
    const budget = new TextBudget({ maxStringLength: 100, maxTotalChars: 6 });
    const template = Array.from({ length: 4 }, () => "${missing}").join("");
    expect(expandTemplate(template, () => undefined, budget)).toBe("");
    expect(budget.remainingChars).toBe(2);
    expect(() => expandTemplate(template, () => undefined, budget)).toThrow(
      /character budget/,
    );
  });

  it("interpolates each reference once in order", () => {
    const budget = new TextBudget();
    const values: Record<string, unknown> = { a: "A", b: 2, c: null };
    expect(
      expandTemplate("${a}-${b}-${c}", (name) => values[name], budget),
    ).toBe("A-2-");
  });

  it("charges the whole result to the shared budget", () => {
    const budget = new TextBudget({ maxStringLength: 100, maxTotalChars: 100 });
    expect(expandTemplate("${a}", () => "x".repeat(60), budget)).toBe(
      "x".repeat(60),
    );
    expect(() => expandTemplate("${a}", () => "x".repeat(60), budget)).toThrow(
      TextBudgetError,
    );
  });

  it("rejects an oversized result before appending the last segment", () => {
    const budget = new TextBudget({
      maxStringLength: 64,
      maxTotalChars: 1_024,
    });
    expect(() =>
      expandTemplate("${a}${a}", () => "y".repeat(40), budget),
    ).toThrow(/exceeds 64 characters/);
  });

  it("rejects a long array reference by entry count", () => {
    const budget = new TextBudget({ maxStringLength: 4, maxTotalChars: 1_024 });
    expect(() =>
      expandTemplate("${a}", () => ["x", "x", "x", "x", "x"], budget),
    ).toThrow(TextBudgetError);
    expect(expandTemplate("${a}", () => ["x", "x"], budget)).toBe("x,x");
  });

  it("converts nested arrays element by element", () => {
    const budget = new TextBudget({
      maxStringLength: 32,
      maxTotalChars: 1_000,
    });
    expect(expandTemplate("${a}", () => [["x", ["y"]], null, 2], budget)).toBe(
      "x,y,,2",
    );
    expect(budget.remainingChars).toBeLessThan(1_000);
  });

  it("charges element text against the shared budget while converting", () => {
    const budget = new TextBudget({ maxStringLength: 64, maxTotalChars: 24 });
    expect(() =>
      expandTemplate(
        "${a}",
        () => Array.from({ length: 4 }, () => "xxxxxx"),
        budget,
      ),
    ).toThrow(/character budget/);
    expect(budget.remainingChars).toBeLessThan(24);
  });

  it("rejects a wide array without walking its elements", () => {
    const budget = new TextBudget({
      maxStringLength: 64,
      maxTotalChars: 1_000,
    });
    const wide = new Array<unknown>(1_000_000);
    expect(() => expandTemplate("${a}", () => wide, budget)).toThrow(
      /exceeds 64 characters/,
    );
  });

  it("rejects values that have no text form", () => {
    const budget = new TextBudget();
    expect(() => expandTemplate("${a}", () => ({ a: 1 }), budget)).toThrow(
      /non-array object/,
    );
    expect(() => expandTemplate("${a}", () => () => 1, budget)).toThrow(
      /function/,
    );
    expect(() => expandTemplate("${a}", () => Symbol("a"), budget)).toThrow(
      /symbol/,
    );
  });

  it("bounds nested arrays by depth", () => {
    const budget = new TextBudget();
    let nested: unknown = "x";
    for (let index = 0; index < 40; index += 1) nested = [nested];
    expect(() => expandTemplate("${a}", () => nested, budget)).toThrow(
      /levels of nesting/,
    );
  });

  it("keeps an empty reference as literal text without resolving it", () => {
    const budget = new TextBudget({ maxStringLength: 64, maxTotalChars: 100 });
    const resolve = vi.fn(() => "x");
    expect(expandTemplate("a${}b", resolve, budget)).toBe("a${}b");
    expect(resolve).not.toHaveBeenCalled();
    expect(budget.remainingChars).toBe(95);
  });

  it("charges each empty reference so a template cannot repeat it for free", () => {
    const budget = new TextBudget({ maxStringLength: 64, maxTotalChars: 6 });
    expect(expandTemplate("${}${}", () => "", budget)).toBe("${}${}");
    expect(budget.remainingChars).toBe(0);
    expect(() => expandTemplate("${}", () => "", budget)).toThrow(
      /character budget/,
    );
  });

  it("treats an unterminated reference as literal text in one pass", () => {
    const budget = new TextBudget({
      maxStringLength: 4_096,
      maxTotalChars: 1_000_000,
    });
    const template = "${a".repeat(1_000);
    const started = performance.now();
    expect(expandTemplate(template, () => "x", budget)).toBe(template);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe("chargeResolvedValue", () => {
  it("charges every string and key in a resolved graph", () => {
    const budget = new TextBudget({
      maxStringLength: 100,
      maxTotalChars: 20,
    });
    chargeResolvedValue({ a: "12345", b: ["67", { c: "890" }] }, budget);
    expect(budget.remainingChars).toBe(7);
  });

  it("charges resolved entries to the shared budget across calls", () => {
    const budget = new TextBudget({
      maxStringLength: 100,
      maxTotalChars: 1_000,
      maxResolvedEntries: 12,
    });
    // Each call visits the array and its two empty records: three entries.
    const step = [{}, {}];
    chargeResolvedValue(step, budget);
    chargeResolvedValue(step, budget);
    chargeResolvedValue(step, budget);
    chargeResolvedValue(step, budget);
    expect(budget.remainingEntries).toBe(0);
    expect(() => chargeResolvedValue(step, budget)).toThrow(/entry budget/);
  });

  it("stops a repeated 9,000-record step chain on the shared entry budget", () => {
    const budget = new TextBudget({ maxStringLength: 100, maxTotalChars: 100 });
    const records = Array.from({ length: 9_000 }, () => ({}));
    let steps = 0;
    let remainingAfterFirstStep = -1;
    expect(() => {
      for (let step = 0; step < 64; step += 1) {
        steps += 1;
        chargeResolvedValue(records, budget);
        if (step === 0) remainingAfterFirstStep = budget.remainingEntries;
      }
    }).toThrow(/entry budget/);
    // The first step spends 9,001 of the 10,000 entries (999 left). The second
    // charges only its array root (998 left) and is rejected from its length
    // before any record is scanned, so no later step runs.
    expect(steps).toBe(2);
    expect(remainingAfterFirstStep).toBe(999);
    expect(budget.remainingEntries).toBe(998);
  });

  it("charges sparse-array holes against single-walk and shared entry budgets", () => {
    const singleBudget = new TextBudget();
    const sparseSiblings = Array.from({ length: 6 }, () => new Array(2_000));
    expect(() => chargeResolvedValue(sparseSiblings, singleBudget)).toThrow(
      /10000 entries/,
    );

    const sharedBudget = new TextBudget({ maxResolvedEntries: 500 });
    const sparse = new Array(300);
    chargeResolvedValue(sparse, sharedBudget);
    expect(sharedBudget.remainingEntries).toBe(199);
    expect(() => chargeResolvedValue(sparse, sharedBudget)).toThrow(
      /entry budget/,
    );
  });

  it("rejects a graph past its entry count", () => {
    const budget = new TextBudget();
    const wide = Array.from({ length: 50 }, (_value, index) => `value${index}`);
    expect(() => chargeResolvedValue(wide, budget, { maxEntries: 10 })).toThrow(
      /10 entries/,
    );
  });

  it("rejects nesting past its depth", () => {
    const budget = new TextBudget();
    let nested: unknown = "x";
    for (let index = 0; index < 8; index += 1) nested = [nested];
    expect(() => chargeResolvedValue(nested, budget, { maxDepth: 4 })).toThrow(
      /levels of nesting/,
    );
  });

  it("rejects a cyclic graph", () => {
    const budget = new TextBudget();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => chargeResolvedValue(cyclic, budget)).toThrow(/cycle/);
  });

  it("charges named properties on arrays instead of skipping them", () => {
    const budget = new TextBudget({ maxStringLength: 100, maxTotalChars: 100 });
    const list = [1, 2] as unknown as Record<string, unknown>;
    list.extra = "12345";
    chargeResolvedValue(list, budget);
    expect(budget.remainingChars).toBe(90);
  });

  it("rejects built-in values that are not plain data", () => {
    const budget = new TextBudget();
    const values: unknown[] = [
      new Map([["a", "b"]]),
      new Set(["a"]),
      new Date(0),
      /pattern/,
      new ArrayBuffer(8),
      new Uint8Array(4),
      new DataView(new ArrayBuffer(4)),
      new Blob(["x"]),
    ];
    for (const value of values) {
      expect(() => chargeResolvedValue(value, budget)).toThrow(/plain data/);
    }
  });

  it("rejects accessor properties without invoking them", () => {
    const budget = new TextBudget();
    const read = vi.fn(() => "hidden");
    const record: Record<string, unknown> = {};
    Object.defineProperty(record, "lazy", { enumerable: true, get: read });
    expect(() => chargeResolvedValue(record, budget)).toThrow(/accessor/);
    expect(read).not.toHaveBeenCalled();

    const element = vi.fn(() => "hidden");
    const list: unknown[] = [];
    Object.defineProperty(list, "0", { enumerable: true, get: element });
    list.length = 1;
    expect(() => chargeResolvedValue(list, budget)).toThrow(/accessor/);
    expect(element).not.toHaveBeenCalled();
  });

  it("rejects an own toStringTag accessor without reading it", () => {
    const budget = new TextBudget();
    const read = vi.fn(() => "custom");
    const record: Record<string, unknown> = {};
    Object.defineProperty(record, Symbol.toStringTag, {
      enumerable: true,
      get: read,
    });
    expect(() => chargeResolvedValue(record, budget)).toThrow(/accessor/);
    expect(read).not.toHaveBeenCalled();
  });

  it("rejects built-ins whose prototype was replaced", () => {
    const budget = new TextBudget({ maxStringLength: 100, maxTotalChars: 100 });
    const values: unknown[] = [
      hiddenPrototype(new Map([["a", "b"]])),
      hiddenPrototype(new Set(["a"])),
      hiddenPrototype(new WeakMap()),
      hiddenPrototype(new WeakSet()),
      hiddenPrototype(new ArrayBuffer(8)),
      hiddenPrototype(new Uint8Array(4)),
      hiddenPrototype(new DataView(new ArrayBuffer(4))),
      hiddenPrototype(new Date(0)),
      hiddenPrototype(/pattern/),
      hiddenPrototype(new Blob(["x"])),
    ];
    for (const value of values) {
      expect(() => chargeResolvedValue(value, budget)).toThrow(/plain data/);
    }
    // The hidden entries are never budgeted, so nothing may be charged either.
    expect(budget.remainingChars).toBe(100);
  });

  it("still accepts records without a prototype", () => {
    const budget = new TextBudget({ maxStringLength: 100, maxTotalChars: 100 });
    const record = Object.assign(
      Object.create(null) as Record<string, unknown>,
      {
        a: "12",
      },
    );
    chargeResolvedValue(record, budget);
    expect(budget.remainingChars).toBe(97);
  });

  it("rejects objects with a custom prototype and functions", () => {
    const budget = new TextBudget();
    expect(() =>
      chargeResolvedValue(Object.create({ inherited: "x" }), budget),
    ).toThrow(/plain data/);
    expect(() => chargeResolvedValue({ fn: () => 1 }, budget)).toThrow(
      /function/,
    );
  });

  it("rejects built-ins that spoof toStringTag as plain data", () => {
    const budget = new TextBudget({ maxStringLength: 100, maxTotalChars: 100 });
    const spoof = <T extends object>(value: T): T => {
      Object.setPrototypeOf(value, Object.prototype);
      Object.defineProperty(value, Symbol.toStringTag, { value: "Object" });
      return value;
    };
    const values: unknown[] = [
      spoof(new Map([["a", "b"]])),
      spoof(new Set(["a"])),
      spoof(new Date(0)),
      spoof(/pattern/g),
      spoof(new Error("boom")),
      spoof(new String("text")),
      spoof(new Number(1)),
    ];
    for (const value of values) {
      expect(() => chargeResolvedValue(value, budget)).toThrow(/plain data/);
    }
    // The hidden state is never budgeted, so nothing may be charged either.
    expect(budget.remainingChars).toBe(100);
  });

  it("brand-probes spoofed built-ins without reading their properties", () => {
    const budget = new TextBudget();
    const read = vi.fn();
    const spoof = (value: object, keys: string[]): object => {
      Object.setPrototypeOf(value, Object.prototype);
      Object.defineProperty(value, Symbol.toStringTag, { value: "Object" });
      for (const key of keys) {
        const existing = Object.getOwnPropertyDescriptor(value, key);
        if (existing !== undefined && !existing.configurable) continue;
        Object.defineProperty(value, key, {
          configurable: true,
          get: () => {
            read();
            throw new Error(`read ${key}`);
          },
        });
      }
      return value;
    };
    const values: unknown[] = [
      spoof(new Date(0), [
        "getTime",
        "valueOf",
        "toISOString",
        "constructor",
        "toString",
      ]),
      spoof(/pattern/g, [
        "global",
        "ignoreCase",
        "multiline",
        "dotAll",
        "unicode",
        "sticky",
        "source",
        "flags",
        "exec",
        "test",
        "constructor",
      ]),
      spoof(new Error("boom"), [
        "message",
        "name",
        "stack",
        "constructor",
        "toString",
        "valueOf",
      ]),
      spoof(new String("text"), [
        "toString",
        "valueOf",
        "constructor",
        "charAt",
      ]),
    ];
    for (const value of values) {
      expect(() => chargeResolvedValue(value, budget)).toThrow(/plain data/);
    }
    expect(read).not.toHaveBeenCalled();
    expect(budget.remainingChars).toBe(DEFAULT_MAX_EXPANDED_TEXT);
  });

  it("checks a Blob brand without invoking a state-symbol getter", () => {
    const budget = new TextBudget({ maxStringLength: 100, maxTotalChars: 100 });
    const sample = new Blob(["x"]);
    const stateSymbol = Object.getOwnPropertySymbols(sample).find((symbol) => {
      const descriptor = Object.getOwnPropertyDescriptor(sample, symbol);
      return (
        descriptor !== undefined &&
        "value" in descriptor &&
        typeof descriptor.value === "object" &&
        descriptor.value !== null
      );
    });
    expect(stateSymbol).toBeDefined();
    if (stateSymbol === undefined) return;

    const read = vi.fn(() => ({ marker: true }) as object);

    // Plain-record path: every brand probe runs before the record is walked.
    const record: Record<string | symbol, unknown> = {};
    Object.defineProperty(record, stateSymbol, {
      configurable: true,
      get: read,
    });
    chargeResolvedValue(record, budget);
    expect(read).not.toHaveBeenCalled();
    expect(budget.remainingChars).toBe(100);

    // Diagnostic path: `describeValueType` probes every brand to name a value
    // that failed the plain-data check.
    const instance = Object.create({ inherited: true }) as Record<
      string | symbol,
      unknown
    >;
    Object.defineProperty(instance, stateSymbol, {
      configurable: true,
      get: read,
    });
    expect(() => chargeResolvedValue(instance, budget)).toThrow(
      /class instance/,
    );
    expect(read).not.toHaveBeenCalled();
  });

  it("detects a Blob whose prototype was replaced", () => {
    const budget = new TextBudget({ maxStringLength: 100, maxTotalChars: 100 });
    const hidden = new Blob(["x"]);
    Object.setPrototypeOf(hidden, Object.prototype);
    Object.defineProperty(hidden, Symbol.toStringTag, { value: "Object" });
    expect(() => chargeResolvedValue(hidden, budget)).toThrow(/a Blob/);
    expect(budget.remainingChars).toBe(100);
  });

  it("names a native error in its diagnostic", () => {
    const error = Object.setPrototypeOf(new Error("boom"), null);
    expect(() => chargeResolvedValue(error, new TextBudget())).toThrow(
      /an Error/,
    );
  });

  it("detects a native error without Error.isError and without getters", async () => {
    const original = Object.getOwnPropertyDescriptor(Error, "isError");
    vi.resetModules();
    Object.defineProperty(Error, "isError", {
      value: undefined,
      writable: true,
      configurable: true,
    });
    try {
      const fresh = await import("./text-budget");
      const budget = new fresh.TextBudget({
        maxStringLength: 100,
        maxTotalChars: 100,
      });
      // A native error that lost its prototype still carries the engine's own
      // `stack` and `message` descriptors, so the fallback finds it.
      const stripped = Object.setPrototypeOf(new Error("boom"), null);
      expect(() => fresh.chargeResolvedValue(stripped, budget)).toThrow(
        /plain data/,
      );
      expect(budget.remainingChars).toBe(100);

      // The fallback reads descriptors only: accessors on those keys are never
      // invoked and do not turn a plain record into an error.
      const read = vi.fn(() => "value");
      const record: Record<string, unknown> = {};
      Object.defineProperty(record, "stack", { configurable: true, get: read });
      Object.defineProperty(record, "message", {
        configurable: true,
        get: read,
      });
      fresh.chargeResolvedValue(record, budget);
      expect(read).not.toHaveBeenCalled();
    } finally {
      if (original === undefined) {
        Reflect.deleteProperty(Error, "isError");
      } else {
        Object.defineProperty(Error, "isError", original);
      }
    }
  });

  it("rejects an inherited toStringTag accessor without invoking it", () => {
    const budget = new TextBudget();
    const read = vi.fn(() => "custom");
    const prototype = Object.defineProperty({}, Symbol.toStringTag, {
      get: read,
    });
    const value = Object.create(prototype);
    expect(() => chargeResolvedValue(value, budget)).toThrow(/plain data/);
    expect(read).not.toHaveBeenCalled();
  });

  it("still accepts a plain record with a toStringTag data property", () => {
    const budget = new TextBudget({ maxStringLength: 100, maxTotalChars: 100 });
    const record = { a: "12" } as Record<string, unknown>;
    Object.defineProperty(record, Symbol.toStringTag, {
      value: "Custom",
      enumerable: true,
    });
    chargeResolvedValue(record, budget);
    expect(budget.remainingChars).toBe(97);
  });
});
