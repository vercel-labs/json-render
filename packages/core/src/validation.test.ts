import { describe, it, expect, vi } from "vitest";
import {
  builtInValidationFunctions,
  runValidationCheck,
  runValidation,
  check,
  _resetWarnedCheckArgs,
} from "./validation";

describe("builtInValidationFunctions", () => {
  describe("required", () => {
    it("passes for non-empty values", () => {
      expect(builtInValidationFunctions.required("hello")).toBe(true);
      expect(builtInValidationFunctions.required(0)).toBe(true);
      expect(builtInValidationFunctions.required(false)).toBe(true);
      expect(builtInValidationFunctions.required(["item"])).toBe(true);
      expect(builtInValidationFunctions.required({ key: "value" })).toBe(true);
    });

    it("fails for empty values", () => {
      expect(builtInValidationFunctions.required("")).toBe(false);
      expect(builtInValidationFunctions.required("   ")).toBe(false);
      expect(builtInValidationFunctions.required(null)).toBe(false);
      expect(builtInValidationFunctions.required(undefined)).toBe(false);
      expect(builtInValidationFunctions.required([])).toBe(false);
    });
  });

  describe("email", () => {
    it("passes for valid emails", () => {
      expect(builtInValidationFunctions.email("test@example.com")).toBe(true);
      expect(builtInValidationFunctions.email("user.name@domain.co")).toBe(
        true,
      );
      expect(builtInValidationFunctions.email("a@b.c")).toBe(true);
    });

    it("fails for invalid emails", () => {
      expect(builtInValidationFunctions.email("invalid")).toBe(false);
      expect(builtInValidationFunctions.email("missing@domain")).toBe(false);
      expect(builtInValidationFunctions.email("@domain.com")).toBe(false);
      expect(builtInValidationFunctions.email("user@")).toBe(false);
      expect(builtInValidationFunctions.email(123)).toBe(false);
    });

    it("ignores surrounding whitespace", () => {
      expect(builtInValidationFunctions.email(" test@example.com\n")).toBe(
        true,
      );
      expect(builtInValidationFunctions.email("te st@example.com")).toBe(false);
    });
  });

  describe("minLength", () => {
    it("passes when string meets minimum length", () => {
      expect(builtInValidationFunctions.minLength("hello", { min: 3 })).toBe(
        true,
      );
      expect(builtInValidationFunctions.minLength("abc", { min: 3 })).toBe(
        true,
      );
      expect(builtInValidationFunctions.minLength("abcdef", { min: 3 })).toBe(
        true,
      );
    });

    it("fails when string is too short", () => {
      expect(builtInValidationFunctions.minLength("hi", { min: 3 })).toBe(
        false,
      );
      expect(builtInValidationFunctions.minLength("", { min: 1 })).toBe(false);
    });

    it("fails for non-strings", () => {
      expect(builtInValidationFunctions.minLength(123, { min: 1 })).toBe(false);
    });

    it("fails when min is not provided", () => {
      expect(builtInValidationFunctions.minLength("hello", {})).toBe(false);
    });
  });

  describe("maxLength", () => {
    it("passes when string meets maximum length", () => {
      expect(builtInValidationFunctions.maxLength("hi", { max: 5 })).toBe(true);
      expect(builtInValidationFunctions.maxLength("hello", { max: 5 })).toBe(
        true,
      );
    });

    it("fails when string exceeds maximum", () => {
      expect(builtInValidationFunctions.maxLength("hello!", { max: 5 })).toBe(
        false,
      );
    });
  });

  describe("pattern", () => {
    it("passes when string matches pattern", () => {
      expect(
        builtInValidationFunctions.pattern("abc123", {
          pattern: "^[a-z0-9]+$",
        }),
      ).toBe(true);
    });

    it("fails when string does not match pattern", () => {
      expect(
        builtInValidationFunctions.pattern("ABC", { pattern: "^[a-z]+$" }),
      ).toBe(false);
    });

    it("fails for invalid regex pattern", () => {
      expect(
        builtInValidationFunctions.pattern("test", { pattern: "[invalid" }),
      ).toBe(false);
    });
  });

  describe("min and max decimal strings", () => {
    it.each([
      "Infinity",
      "-Infinity",
      "NaN",
      "1e999",
      "0x10",
      "0b1",
      "0o7",
      "",
      "   ",
      "9".repeat(400),
    ])("rejects %s for both bounds", (value) => {
      expect(builtInValidationFunctions.min(value, { min: -100 })).toBe(false);
      expect(builtInValidationFunctions.max(value, { max: 100 })).toBe(false);
    });

    it.each(["5", "-3", "2.5", " 7 ", "+.5", "5."])(
      "accepts decimal string %s within bounds",
      (value) => {
        expect(builtInValidationFunctions.min(value, { min: -10 })).toBe(true);
        expect(builtInValidationFunctions.max(value, { max: 10 })).toBe(true);
      },
    );
  });

  describe("min", () => {
    it("passes when number meets minimum", () => {
      expect(builtInValidationFunctions.min(5, { min: 3 })).toBe(true);
      expect(builtInValidationFunctions.min(3, { min: 3 })).toBe(true);
    });

    it("fails when number is below minimum", () => {
      expect(builtInValidationFunctions.min(2, { min: 3 })).toBe(false);
    });

    it("compares numeric strings at the minimum boundary", () => {
      expect(builtInValidationFunctions.min("5", { min: 3 })).toBe(true);
      expect(builtInValidationFunctions.min("3", { min: 3 })).toBe(true);
      expect(builtInValidationFunctions.min("2", { min: 3 })).toBe(false);
    });

    it.each(["", " ", "5px", null, false, NaN])(
      "fails for invalid value %s",
      (value) => {
        expect(builtInValidationFunctions.min(value, { min: 3 })).toBe(false);
      },
    );
  });

  describe("max", () => {
    it("passes when number meets maximum", () => {
      expect(builtInValidationFunctions.max(3, { max: 5 })).toBe(true);
      expect(builtInValidationFunctions.max(5, { max: 5 })).toBe(true);
    });

    it("fails when number exceeds maximum", () => {
      expect(builtInValidationFunctions.max(6, { max: 5 })).toBe(false);
    });

    it("compares numeric strings at the maximum boundary", () => {
      expect(builtInValidationFunctions.max("3", { max: 5 })).toBe(true);
      expect(builtInValidationFunctions.max("5", { max: 5 })).toBe(true);
      expect(builtInValidationFunctions.max("6", { max: 5 })).toBe(false);
    });

    it.each(["", " ", "5px", null, false, NaN])(
      "fails for invalid value %s",
      (value) => {
        expect(builtInValidationFunctions.max(value, { max: 5 })).toBe(false);
      },
    );
  });

  describe("between", () => {
    it("passes for numbers inside the inclusive range", () => {
      expect(builtInValidationFunctions.between(5, { min: 1, max: 10 })).toBe(
        true,
      );
      expect(builtInValidationFunctions.between(1, { min: 1, max: 10 })).toBe(
        true,
      );
      expect(builtInValidationFunctions.between(10, { min: 1, max: 10 })).toBe(
        true,
      );
    });

    it("compares numeric strings", () => {
      expect(builtInValidationFunctions.between("5", { min: 1, max: 10 })).toBe(
        true,
      );
      expect(
        builtInValidationFunctions.between(" 5 ", { min: 1, max: 10 }),
      ).toBe(true);
      expect(builtInValidationFunctions.between("0", { min: 1, max: 10 })).toBe(
        false,
      );
      expect(
        builtInValidationFunctions.between("11", { min: 1, max: 10 }),
      ).toBe(false);
    });

    it("fails outside the range", () => {
      expect(builtInValidationFunctions.between(0, { min: 1, max: 10 })).toBe(
        false,
      );
      expect(builtInValidationFunctions.between(11, { min: 1, max: 10 })).toBe(
        false,
      );
      expect(builtInValidationFunctions.between(5, { min: 10, max: 1 })).toBe(
        false,
      );
    });

    it.each([null, undefined, ""])("fails for empty value %s", (value) => {
      const args = { min: 1, max: 10 };

      expect(builtInValidationFunctions.between(value, args)).toBe(false);
    });

    it.each(["123abc", "abc", "1e3", "0x10", NaN, Infinity, true])(
      "fails for non-numeric value %s",
      (value) => {
        expect(
          builtInValidationFunctions.between(value, { min: 1, max: 1000 }),
        ).toBe(false);
      },
    );

    it("fails for arrays and objects", () => {
      expect(
        builtInValidationFunctions.between(["5"], { min: 1, max: 10 }),
      ).toBe(false);
      expect(builtInValidationFunctions.between({}, { min: 1, max: 10 })).toBe(
        false,
      );
    });

    it("fails when min or max is missing or not finite", () => {
      expect(builtInValidationFunctions.between(5, { min: 1 })).toBe(false);
      expect(builtInValidationFunctions.between(5, { max: 10 })).toBe(false);
      expect(builtInValidationFunctions.between(5, {})).toBe(false);
      expect(
        builtInValidationFunctions.between(5, { min: 1, max: Infinity }),
      ).toBe(false);
    });
  });

  describe("lengthBetween", () => {
    it("passes for lengths inside the inclusive range", () => {
      expect(
        builtInValidationFunctions.lengthBetween("hello", { min: 3, max: 10 }),
      ).toBe(true);
      expect(
        builtInValidationFunctions.lengthBetween("abc", { min: 3, max: 10 }),
      ).toBe(true);
      expect(
        builtInValidationFunctions.lengthBetween("abcdefghij", {
          min: 3,
          max: 10,
        }),
      ).toBe(true);
    });

    it("fails outside the range", () => {
      expect(
        builtInValidationFunctions.lengthBetween("ab", { min: 3, max: 10 }),
      ).toBe(false);
      expect(
        builtInValidationFunctions.lengthBetween("abcdefghijk", {
          min: 3,
          max: 10,
        }),
      ).toBe(false);
    });

    it("handles empty and nullish values like minLength/maxLength", () => {
      const args = { min: 3, max: 10 };

      expect(builtInValidationFunctions.lengthBetween("", args)).toBe(false);
      expect(
        builtInValidationFunctions.lengthBetween("", { min: 0, max: 10 }),
      ).toBe(true);
      expect(builtInValidationFunctions.lengthBetween(null, args)).toBe(false);
      expect(builtInValidationFunctions.lengthBetween(undefined, args)).toBe(
        false,
      );
    });

    it("fails for non-strings", () => {
      expect(
        builtInValidationFunctions.lengthBetween(12345, { min: 3, max: 10 }),
      ).toBe(false);
      expect(
        builtInValidationFunctions.lengthBetween(["a", "b"], {
          min: 3,
          max: 10,
        }),
      ).toBe(false);
    });

    it("fails when min or max is missing or not finite", () => {
      expect(
        builtInValidationFunctions.lengthBetween("hello", { min: 3 }),
      ).toBe(false);
      expect(
        builtInValidationFunctions.lengthBetween("hello", { max: 10 }),
      ).toBe(false);
      expect(
        builtInValidationFunctions.lengthBetween("hello", {
          min: 3,
          max: Number.NaN,
        }),
      ).toBe(false);
    });
  });

  describe("numeric", () => {
    it("passes for numbers", () => {
      expect(builtInValidationFunctions.numeric(42)).toBe(true);
      expect(builtInValidationFunctions.numeric(3.14)).toBe(true);
      expect(builtInValidationFunctions.numeric(0)).toBe(true);
    });

    it("passes for numeric strings", () => {
      expect(builtInValidationFunctions.numeric("42")).toBe(true);
      expect(builtInValidationFunctions.numeric("3.14")).toBe(true);
    });

    it("fails for non-numeric values", () => {
      expect(builtInValidationFunctions.numeric("abc")).toBe(false);
      expect(builtInValidationFunctions.numeric(NaN)).toBe(false);
      expect(builtInValidationFunctions.numeric(null)).toBe(false);
    });

    it("fails for strings with trailing non-numeric characters", () => {
      expect(builtInValidationFunctions.numeric("123abc")).toBe(false);
      expect(builtInValidationFunctions.numeric("99bottles")).toBe(false);
    });

    it("fails for empty and whitespace-only strings", () => {
      expect(builtInValidationFunctions.numeric("")).toBe(false);
      expect(builtInValidationFunctions.numeric("   ")).toBe(false);
    });

    it("accepts numeric strings with surrounding whitespace", () => {
      expect(builtInValidationFunctions.numeric(" 42 ")).toBe(true);
    });

    it("fails for non-finite values", () => {
      expect(builtInValidationFunctions.numeric(Infinity)).toBe(false);
      expect(builtInValidationFunctions.numeric(-Infinity)).toBe(false);
      expect(builtInValidationFunctions.numeric("Infinity")).toBe(false);
      expect(builtInValidationFunctions.numeric("-Infinity")).toBe(false);
      expect(builtInValidationFunctions.numeric("1e999")).toBe(false);
    });

    it("fails for non-scalar values", () => {
      expect(builtInValidationFunctions.numeric(undefined)).toBe(false);
      expect(builtInValidationFunctions.numeric(true)).toBe(false);
      expect(builtInValidationFunctions.numeric([])).toBe(false);
      expect(builtInValidationFunctions.numeric({})).toBe(false);
    });
  });

  describe("url", () => {
    it("passes for valid URLs", () => {
      expect(builtInValidationFunctions.url("https://example.com")).toBe(true);
      expect(builtInValidationFunctions.url("http://localhost:3000")).toBe(
        true,
      );
      expect(
        builtInValidationFunctions.url("https://example.com/path?query=1"),
      ).toBe(true);
    });

    it("fails for invalid URLs", () => {
      expect(builtInValidationFunctions.url("not-a-url")).toBe(false);
      expect(builtInValidationFunctions.url("example.com")).toBe(false);
    });
  });

  describe("matches", () => {
    it("passes when values match", () => {
      expect(
        builtInValidationFunctions.matches("password", { other: "password" }),
      ).toBe(true);
      expect(builtInValidationFunctions.matches(123, { other: 123 })).toBe(
        true,
      );
    });

    it("fails when values do not match", () => {
      expect(
        builtInValidationFunctions.matches("password", { other: "different" }),
      ).toBe(false);
    });
  });

  describe("equalTo", () => {
    it("passes when values are equal", () => {
      expect(builtInValidationFunctions.equalTo("abc", { other: "abc" })).toBe(
        true,
      );
    });

    it("fails when values differ", () => {
      expect(builtInValidationFunctions.equalTo("abc", { other: "xyz" })).toBe(
        false,
      );
    });
  });

  describe("lessThan", () => {
    it("passes when value is less than other", () => {
      expect(builtInValidationFunctions.lessThan(3, { other: 5 })).toBe(true);
    });

    it("fails when value equals other", () => {
      expect(builtInValidationFunctions.lessThan(5, { other: 5 })).toBe(false);
    });

    it("fails when value is greater than other", () => {
      expect(builtInValidationFunctions.lessThan(7, { other: 5 })).toBe(false);
    });

    it("coerces numeric string vs number", () => {
      expect(builtInValidationFunctions.lessThan("3", { other: 5 })).toBe(true);
    });

    it("fails coercion when non-numeric string", () => {
      expect(builtInValidationFunctions.lessThan("abc", { other: 5 })).toBe(
        false,
      );
    });

    it("passes for string comparison (ISO dates)", () => {
      expect(
        builtInValidationFunctions.lessThan("2026-01-01", {
          other: "2026-06-15",
        }),
      ).toBe(true);
    });

    it("fails for equal strings", () => {
      expect(
        builtInValidationFunctions.lessThan("2026-01-01", {
          other: "2026-01-01",
        }),
      ).toBe(false);
    });

    it("returns false when value is empty string", () => {
      expect(builtInValidationFunctions.lessThan("", { other: 5 })).toBe(false);
    });

    it("returns false when other is empty string", () => {
      expect(builtInValidationFunctions.lessThan(3, { other: "" })).toBe(false);
    });

    it("returns false when value is empty string vs non-empty string", () => {
      expect(builtInValidationFunctions.lessThan("", { other: "abc" })).toBe(
        false,
      );
    });

    it("returns false when other is empty string vs non-empty string", () => {
      expect(builtInValidationFunctions.lessThan("abc", { other: "" })).toBe(
        false,
      );
    });

    it("returns false when other is null", () => {
      expect(builtInValidationFunctions.lessThan(3, { other: null })).toBe(
        false,
      );
    });

    it("returns false when value is null", () => {
      expect(builtInValidationFunctions.lessThan(null, { other: 5 })).toBe(
        false,
      );
    });

    it("returns false when other is undefined", () => {
      expect(builtInValidationFunctions.lessThan(3, { other: undefined })).toBe(
        false,
      );
    });
  });

  describe("greaterThan", () => {
    it("passes when value is greater than other", () => {
      expect(builtInValidationFunctions.greaterThan(7, { other: 5 })).toBe(
        true,
      );
    });

    it("fails when value equals other", () => {
      expect(builtInValidationFunctions.greaterThan(5, { other: 5 })).toBe(
        false,
      );
    });

    it("fails when value is less than other", () => {
      expect(builtInValidationFunctions.greaterThan(3, { other: 5 })).toBe(
        false,
      );
    });

    it("coerces numeric string vs number", () => {
      expect(builtInValidationFunctions.greaterThan("7", { other: 5 })).toBe(
        true,
      );
    });

    it("fails coercion when non-numeric string", () => {
      expect(builtInValidationFunctions.greaterThan("abc", { other: 5 })).toBe(
        false,
      );
    });

    it("passes for string comparison (ISO dates)", () => {
      expect(
        builtInValidationFunctions.greaterThan("2026-06-15", {
          other: "2026-01-01",
        }),
      ).toBe(true);
    });

    it("fails for lesser strings", () => {
      expect(
        builtInValidationFunctions.greaterThan("2026-01-01", {
          other: "2026-06-15",
        }),
      ).toBe(false);
    });

    it("returns false when value is empty string", () => {
      expect(builtInValidationFunctions.greaterThan("", { other: 5 })).toBe(
        false,
      );
    });

    it("returns false when other is empty string", () => {
      expect(builtInValidationFunctions.greaterThan(3, { other: "" })).toBe(
        false,
      );
    });

    it("returns false when value is empty string vs non-empty string", () => {
      expect(builtInValidationFunctions.greaterThan("", { other: "abc" })).toBe(
        false,
      );
    });

    it("returns false when other is empty string vs non-empty string", () => {
      expect(builtInValidationFunctions.greaterThan("abc", { other: "" })).toBe(
        false,
      );
    });

    it("returns false when other is null", () => {
      expect(builtInValidationFunctions.greaterThan(3, { other: null })).toBe(
        false,
      );
    });

    it("returns false when value is undefined", () => {
      expect(
        builtInValidationFunctions.greaterThan(undefined, { other: 5 }),
      ).toBe(false);
    });

    it("returns false when value is null", () => {
      expect(builtInValidationFunctions.greaterThan(null, { other: 5 })).toBe(
        false,
      );
    });
  });

  describe("requiredIf", () => {
    it("passes when condition is falsy (field not required)", () => {
      expect(builtInValidationFunctions.requiredIf("", { field: false })).toBe(
        true,
      );
      expect(builtInValidationFunctions.requiredIf("", { field: "" })).toBe(
        true,
      );
      expect(builtInValidationFunctions.requiredIf("", { field: null })).toBe(
        true,
      );
      expect(
        builtInValidationFunctions.requiredIf("", { field: undefined }),
      ).toBe(true);
    });

    it("fails when condition is truthy and value is empty", () => {
      expect(builtInValidationFunctions.requiredIf("", { field: true })).toBe(
        false,
      );
      expect(
        builtInValidationFunctions.requiredIf(null, { field: "yes" }),
      ).toBe(false);
      expect(
        builtInValidationFunctions.requiredIf(undefined, { field: 1 }),
      ).toBe(false);
    });

    it("passes when condition is truthy and value is present", () => {
      expect(
        builtInValidationFunctions.requiredIf("hello", { field: true }),
      ).toBe(true);
      expect(builtInValidationFunctions.requiredIf(42, { field: true })).toBe(
        true,
      );
    });
  });
});

describe("runValidationCheck", () => {
  it("runs a validation check and returns result", () => {
    const result = runValidationCheck(
      { type: "required", message: "Required" },
      { value: "hello", stateModel: {} },
    );

    expect(result.type).toBe("required");
    expect(result.valid).toBe(true);
    expect(result.message).toBe("Required");
  });

  it("resolves dynamic args from stateModel", () => {
    const result = runValidationCheck(
      {
        type: "minLength",
        args: { min: { $state: "/minLen" } },
        message: "Too short",
      },
      { value: "hi", stateModel: { minLen: 5 } },
    );

    expect(result.valid).toBe(false);
  });

  it("returns valid for unknown functions with warning", () => {
    const result = runValidationCheck(
      { type: "unknownFunction", message: "Unknown" },
      { value: "test", stateModel: {} },
    );

    expect(result.valid).toBe(true);
  });

  it("uses custom validation functions", () => {
    const customFunctions = {
      startsWithA: (value: unknown) =>
        typeof value === "string" && value.startsWith("A"),
    };

    const result = runValidationCheck(
      { type: "startsWithA", message: "Must start with A" },
      { value: "Apple", stateModel: {}, customFunctions },
    );

    expect(result.valid).toBe(true);
  });
});

describe("runValidation", () => {
  it("runs all validation checks", () => {
    const result = runValidation(
      {
        checks: [
          { type: "required", message: "Required" },
          { type: "email", message: "Invalid email" },
        ],
      },
      { value: "test@example.com", stateModel: {} },
    );

    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.checks).toHaveLength(2);
  });

  it("collects all errors", () => {
    const result = runValidation(
      {
        checks: [
          { type: "required", message: "Required" },
          { type: "email", message: "Invalid email" },
        ],
      },
      { value: "", stateModel: {} },
    );

    expect(result.valid).toBe(false);
    expect(result.errors).toContain("Required");
    expect(result.errors).toContain("Invalid email");
  });

  it("skips validation when enabled condition is false", () => {
    const result = runValidation(
      {
        checks: [{ type: "required", message: "Required" }],
        enabled: { $state: "/enabled", eq: true }, // False because /enabled is not set
      },
      { value: "", stateModel: {} },
    );

    expect(result.valid).toBe(true);
    expect(result.checks).toHaveLength(0);
  });

  it("runs validation when enabled condition is true", () => {
    const result = runValidation(
      {
        checks: [{ type: "required", message: "Required" }],
        enabled: { $state: "/enabled" }, // True because /enabled is truthy
      },
      { value: "", stateModel: { enabled: true } },
    );

    expect(result.valid).toBe(false);
  });

  it("returns valid when no checks defined", () => {
    const result = runValidation({}, { value: "", stateModel: {} });

    expect(result.valid).toBe(true);
    expect(result.checks).toHaveLength(0);
  });
});

describe("missing check args warnings", () => {
  it("warns once per missing argument across repeated runs", () => {
    _resetWarnedCheckArgs();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ctx = { value: 5, stateModel: {} };

    runValidationCheck(
      { type: "between", args: { min: 1 }, message: "Out of range" },
      ctx,
    );
    runValidationCheck(
      { type: "between", args: { min: 1 }, message: "Out of range" },
      ctx,
    );

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('"max"');

    warn.mockRestore();
  });

  it("warns when a required argument has the wrong type", () => {
    _resetWarnedCheckArgs();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = runValidationCheck(
      { type: "minLength", args: { min: "5" }, message: "Too short" },
      { value: "hello", stateModel: {} },
    );

    expect(result.valid).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);

    warn.mockRestore();
  });

  it("checks resolved args rather than raw expressions", () => {
    _resetWarnedCheckArgs();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = runValidationCheck(
      {
        type: "between",
        args: { min: { $state: "/min" }, max: { $state: "/max" } },
        message: "Out of range",
      },
      { value: 5, stateModel: { min: 1, max: 10 } },
    );

    expect(result.valid).toBe(true);
    expect(warn).not.toHaveBeenCalled();

    warn.mockRestore();
  });

  it("does not warn for requiredIf when the referenced state field is uninitialized", () => {
    _resetWarnedCheckArgs();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = runValidationCheck(check.requiredIf("/enableEmail"), {
      value: "",
      stateModel: {},
    });

    expect(result.valid).toBe(true);
    expect(warn).not.toHaveBeenCalled();

    warn.mockRestore();
  });

  it("suppresses missing-argument warnings when NODE_ENV is production", () => {
    _resetWarnedCheckArgs();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    try {
      const result = runValidationCheck(
        { type: "between", args: { min: 1 }, message: "Out of range" },
        { value: 5, stateModel: {} },
      );
      expect(result.valid).toBe(false);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      warn.mockRestore();
    }
  });

  it("does not warn for a custom validation function", () => {
    _resetWarnedCheckArgs();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const customFunctions = { startsWithA: () => true };

    const result = runValidationCheck(
      { type: "startsWithA", message: "Must start with A" },
      { value: "Apple", stateModel: {}, customFunctions },
    );

    expect(result.valid).toBe(true);
    expect(warn).not.toHaveBeenCalled();

    warn.mockRestore();
  });
});

describe("check helper", () => {
  describe("required", () => {
    it("creates required check with default message", () => {
      const c = check.required();

      expect(c.type).toBe("required");
      expect(c.message).toBe("This field is required");
    });

    it("creates required check with custom message", () => {
      const c = check.required("Custom message");

      expect(c.message).toBe("Custom message");
    });
  });

  describe("email", () => {
    it("creates email check with default message", () => {
      const c = check.email();

      expect(c.type).toBe("email");
      expect(c.message).toBe("Invalid email address");
    });
  });

  describe("minLength", () => {
    it("creates minLength check with args", () => {
      const c = check.minLength(5, "Too short");

      expect(c.type).toBe("minLength");
      expect(c.args).toEqual({ min: 5 });
      expect(c.message).toBe("Too short");
    });

    it("uses default message", () => {
      const c = check.minLength(3);

      expect(c.message).toBe("Must be at least 3 characters");
    });
  });

  describe("maxLength", () => {
    it("creates maxLength check with args", () => {
      const c = check.maxLength(100);

      expect(c.type).toBe("maxLength");
      expect(c.args).toEqual({ max: 100 });
    });
  });

  describe("pattern", () => {
    it("creates pattern check", () => {
      const c = check.pattern("^[a-z]+$", "Letters only");

      expect(c.type).toBe("pattern");
      expect(c.args).toEqual({ pattern: "^[a-z]+$" });
      expect(c.message).toBe("Letters only");
    });
  });

  describe("min", () => {
    it("creates min check", () => {
      const c = check.min(0, "Must be positive");

      expect(c.type).toBe("min");
      expect(c.args).toEqual({ min: 0 });
    });
  });

  describe("max", () => {
    it("creates max check", () => {
      const c = check.max(100);

      expect(c.type).toBe("max");
      expect(c.args).toEqual({ max: 100 });
    });
  });

  describe("between", () => {
    it("creates between check with args", () => {
      const c = check.between(1, 100, "Out of range");

      expect(c.type).toBe("between");
      expect(c.args).toEqual({ min: 1, max: 100 });
      expect(c.message).toBe("Out of range");
    });

    it("uses default message", () => {
      const c = check.between(0, 10);

      expect(c.message).toBe("Must be between 0 and 10");
    });
  });

  describe("lengthBetween", () => {
    it("creates lengthBetween check with args", () => {
      const c = check.lengthBetween(3, 50, "Invalid length");

      expect(c.type).toBe("lengthBetween");
      expect(c.args).toEqual({ min: 3, max: 50 });
      expect(c.message).toBe("Invalid length");
    });

    it("uses default message", () => {
      const c = check.lengthBetween(5, 100);

      expect(c.message).toBe("Must be between 5 and 100 characters");
    });
  });

  describe("url", () => {
    it("creates url check", () => {
      const c = check.url("Must be a URL");

      expect(c.type).toBe("url");
      expect(c.message).toBe("Must be a URL");
    });
  });

  describe("numeric", () => {
    it("creates numeric check with default message", () => {
      const c = check.numeric();

      expect(c.type).toBe("numeric");
      expect(c.message).toBe("Must be a number");
    });

    it("creates numeric check with custom message", () => {
      const c = check.numeric("Numbers only");

      expect(c.type).toBe("numeric");
      expect(c.message).toBe("Numbers only");
    });
  });

  describe("matches", () => {
    it("creates matches check with path reference", () => {
      const c = check.matches("/password", "Passwords must match");

      expect(c.type).toBe("matches");
      expect(c.args).toEqual({ other: { $state: "/password" } });
      expect(c.message).toBe("Passwords must match");
    });
  });

  describe("equalTo", () => {
    it("creates equalTo check with path reference", () => {
      const c = check.equalTo("/email", "Emails must match");

      expect(c.type).toBe("equalTo");
      expect(c.args).toEqual({ other: { $state: "/email" } });
      expect(c.message).toBe("Emails must match");
    });
  });

  describe("lessThan", () => {
    it("creates lessThan check with path reference", () => {
      const c = check.lessThan("/maxValue", "Must be less");

      expect(c.type).toBe("lessThan");
      expect(c.args).toEqual({ other: { $state: "/maxValue" } });
      expect(c.message).toBe("Must be less");
    });
  });

  describe("greaterThan", () => {
    it("creates greaterThan check with path reference", () => {
      const c = check.greaterThan("/minValue");

      expect(c.type).toBe("greaterThan");
      expect(c.args).toEqual({ other: { $state: "/minValue" } });
    });
  });

  describe("requiredIf", () => {
    it("creates requiredIf check with path reference", () => {
      const c = check.requiredIf("/toggle", "Required when toggle is on");

      expect(c.type).toBe("requiredIf");
      expect(c.args).toEqual({ field: { $state: "/toggle" } });
      expect(c.message).toBe("Required when toggle is on");
    });
  });
});

// =============================================================================
// Deep arg resolution in runValidationCheck
// =============================================================================

describe("deep arg resolution", () => {
  it("resolves nested $state refs in validation args", () => {
    const result = runValidationCheck(
      {
        type: "matches",
        args: { other: { $state: "/form/password" } },
        message: "Passwords must match",
      },
      {
        value: "secret123",
        stateModel: { form: { password: "secret123" } },
      },
    );
    expect(result.valid).toBe(true);
  });

  it("resolves $state in cross-field lessThan check", () => {
    const result = runValidationCheck(
      {
        type: "lessThan",
        args: { other: { $state: "/form/maxPrice" } },
        message: "Must be less than max price",
      },
      {
        value: 50,
        stateModel: { form: { maxPrice: 100 } },
      },
    );
    expect(result.valid).toBe(true);
  });

  it("resolves $state in requiredIf check", () => {
    const result = runValidationCheck(
      {
        type: "requiredIf",
        args: { field: { $state: "/form/enableEmail" } },
        message: "Email is required",
      },
      {
        value: "",
        stateModel: { form: { enableEmail: true } },
      },
    );
    expect(result.valid).toBe(false);
  });

  it("passes requiredIf when condition is false", () => {
    const result = runValidationCheck(
      {
        type: "requiredIf",
        args: { field: { $state: "/form/enableEmail" } },
        message: "Email is required",
      },
      {
        value: "",
        stateModel: { form: { enableEmail: false } },
      },
    );
    expect(result.valid).toBe(true);
  });
});
