// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { TextBudget, chargeResolvedValue } from "./text-budget";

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
