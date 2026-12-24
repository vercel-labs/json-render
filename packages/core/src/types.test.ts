import { describe, it, expect, expectTypeOf } from "vitest";
import type { z } from "zod";
import {
  resolveDynamicValue,
  DynamicValueSchema,
  getByPath,
  findFormValue,
  parseRepeatConfig,
  resolveRepeatStatePath,
  resolveRepeatItemStatePath,
  setByPath,
  addByPath,
  removeByPath,
  parseArrayIndex,
  hasNonFinalAppendToken,
  applySpecStreamPatch,
  applySpecPatch,
  nestedToFlat,
  compileSpecStream,
  createSpecStreamCompiler,
  createMixedStreamParser,
  createJsonRenderTransform,
  SPEC_DATA_PART_TYPE,
} from "./types";
import type {
  DynamicValueNode,
  Spec,
  SpecStreamLine,
  StreamChunk,
} from "./types";
import { ActionBindingSchema } from "./actions";
import { resolveActionParam, type PropResolutionContext } from "./props";

describe("DynamicValueSchema", () => {
  const ctx: PropResolutionContext = {
    stateModel: {
      form: { text: "hi" },
      todos: [{ field: "a" }, {}, { field: "b" }],
    },
    repeatItem: { field: "b" },
    repeatIndex: 2,
    repeatBasePath: "/todos/2",
    functions: {
      upper: (args) => String(args.value).toUpperCase(),
      echo: (args) => args.payload,
    },
  };

  const valid: [string, unknown, unknown][] = [
    ["string literal", "hello", "hello"],
    ["number literal", 42, 42],
    ["boolean literal", true, true],
    ["null literal", null, null],
    ["$state", { $state: "/form/text" }, "hi"],
    ["$item", { $item: "field" }, "/todos/2/field"],
    ["$index", { $index: true }, 2],
    ["$bindState", { $bindState: "/form/text" }, "hi"],
    ["$bindItem", { $bindItem: "field" }, "b"],
    ["$template", { $template: "hi ${/form/text}" }, "hi hi"],
    [
      "$computed",
      { $computed: "upper", args: { value: { $state: "/form/text" } } },
      "HI",
    ],
    [
      "$computed with plain object arg",
      {
        $computed: "echo",
        args: { payload: { id: { $state: "/form/text" } } },
      },
      { id: "hi" },
    ],
    [
      "$cond",
      { $cond: { $state: "/form/text", eq: "hi" }, $then: "yes", $else: "no" },
      "yes",
    ],
    [
      "$cond with expression branches",
      { $cond: false, $then: 1, $else: { $template: "x" } },
      "x",
    ],
    [
      "$cond with plain object branches",
      {
        $cond: true,
        $then: { id: { $state: "/form/text" } },
        $else: { id: "none" },
      },
      { id: "hi" },
    ],
    ["array of literals", ["a", "b"], ["a", "b"]],
    [
      "array of expressions",
      [{ $state: "/form/text" }, { $index: true }],
      ["hi", 2],
    ],
    [
      "nested array",
      [["a"], [{ $template: "x${/form/text}" }]],
      [["a"], ["xhi"]],
    ],
    ["empty plain object", {}, {}],
    ["plain object", { foo: "bar" }, { foo: "bar" }],
    [
      "plain object around an expression",
      { id: { $state: "/form/text" } },
      { id: "hi" },
    ],
    [
      "nested plain object with arrays and expressions",
      {
        user: {
          name: { $state: "/form/text" },
          index: { $index: true },
          tags: ["a", { $template: "x${/form/text}" }],
        },
      },
      { user: { name: "hi", index: 2, tags: ["a", "xhi"] } },
    ],
    [
      "array with plain object members",
      ["a", { foo: "bar" }, { id: { $state: "/form/text" } }],
      ["a", { foo: "bar" }, { id: "hi" }],
    ],
  ];

  it.each(valid)("accepts and resolves %s", (_name, value, expected) => {
    expect(DynamicValueSchema.safeParse(value).success).toBe(true);
    expect(resolveActionParam(value, ctx)).toEqual(expected);
  });

  it.each(valid)("accepts %s as an action param", (_name, value) => {
    expect(
      ActionBindingSchema.safeParse({ action: "setState", params: { value } })
        .success,
    ).toBe(true);
  });

  const invalid: [string, unknown][] = [
    ["undefined", undefined],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["a function", () => {}],
    ["a Date instance", new Date()],
    ["a malformed $state", { $state: 123 }],
    ["a malformed $item", { $item: 42 }],
    ["a malformed $index", { $index: false }],
    ["a malformed $bindState", { $bindState: 123 }],
    ["a malformed $bindItem", { $bindItem: 123 }],
    ["a malformed $template", { $template: 123 }],
    ["a malformed $computed", { $computed: 123 }],
    ["$computed with non-object args", { $computed: "upper", args: "bad" }],
    ["$computed with array args", { $computed: "upper", args: [] }],
    ["$state with an extra key", { $state: "/form/text", extra: 1 }],
    ["$state next to $item", { $state: "/form/text", $item: "field" }],
    ["$computed with an extra key", { $computed: "upper", extra: 1 }],
    ["$cond without $else", { $cond: true, $then: 1 }],
    ["$cond with an extra key", { $cond: true, $then: 1, $else: 2, extra: 3 }],
    [
      "$cond with a malformed condition",
      { $cond: { $state: 123 }, $then: 1, $else: 2 },
    ],
    [
      "$computed with a non-dynamic arg",
      { $computed: "upper", args: { value: () => {} } },
    ],
    [
      "$computed with a malformed built-in arg",
      { $computed: "upper", args: { value: { $state: 123 } } },
    ],
    ["a plain object containing a malformed built-in", { id: { $state: 123 } }],
    [
      "a plain object containing an extra-key built-in",
      { id: { $state: "/form/text", extra: 1 } },
    ],
    ["a plain object containing a non-dynamic value", { id: () => {} }],
    ["an array containing a malformed built-in", ["a", { $state: 123 }]],
  ];

  it.each(invalid)("rejects %s", (_name, value) => {
    expect(DynamicValueSchema.safeParse(value).success).toBe(false);
    expect(
      ActionBindingSchema.safeParse({ action: "setState", params: { value } })
        .success,
    ).toBe(false);
  });

  it("validates nested plain records with $then, $else, and args keys in linear time", () => {
    let thenNested: Record<string, unknown> = { ok: true };
    let argsNested: Record<string, unknown> = { ok: true };
    for (let i = 0; i < 40; i += 1) {
      thenNested = { $then: thenNested, $else: "fallback" };
      argsNested = { args: argsNested };
    }

    expect(DynamicValueSchema.safeParse(thenNested).success).toBe(true);
    expect(
      ActionBindingSchema.safeParse({
        action: "setState",
        params: { value: thenNested },
      }).success,
    ).toBe(true);
    expect(DynamicValueSchema.safeParse(argsNested).success).toBe(true);
  });

  it("bounds nesting depth, cyclic objects, shared DAGs, and node counts", () => {
    let tooDeep: Record<string, unknown> = { ok: true };
    for (let i = 0; i < 70; i += 1) {
      tooDeep = { $then: tooDeep };
    }
    expect(DynamicValueSchema.safeParse(tooDeep).success).toBe(false);

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(DynamicValueSchema.safeParse(cyclic).success).toBe(false);

    let dag: Record<string, unknown> = { ok: true };
    for (let i = 0; i < 30; i += 1) {
      dag = { left: dag, right: dag };
    }
    expect(DynamicValueSchema.safeParse(dag).success).toBe(false);

    const wide = Array.from({ length: 10_001 }, (_, i) => i);
    expect(DynamicValueSchema.safeParse(wide).success).toBe(false);

    let deepCond: unknown = true;
    for (let i = 0; i < 5_000; i += 1) {
      deepCond = { $and: [deepCond] };
    }
    expect(
      DynamicValueSchema.safeParse({
        $cond: deepCond,
        $then: "a",
        $else: "b",
      }).success,
    ).toBe(false);

    let condDepth30: unknown = true;
    for (let i = 0; i < 30; i += 1) {
      condDepth30 = { $or: [condDepth30] };
    }
    let combinedDepth: unknown = { $cond: condDepth30, $then: 1, $else: 2 };
    for (let i = 0; i < 40; i += 1) {
      combinedDepth = { nested: combinedDepth };
    }
    expect(DynamicValueSchema.safeParse(combinedDepth).success).toBe(false);

    const manyConds = Array.from({ length: 500 }, () => ({
      $cond: { $and: Array.from({ length: 25 }, () => true) },
      $then: 1,
      $else: 2,
    }));
    expect(DynamicValueSchema.safeParse(manyConds).success).toBe(false);
  });

  it("infers the concrete DynamicValueNode union for parsed values and action params", () => {
    expectTypeOf<
      z.infer<typeof DynamicValueSchema>
    >().toEqualTypeOf<DynamicValueNode>();
    expectTypeOf<
      z.input<typeof DynamicValueSchema>
    >().toEqualTypeOf<DynamicValueNode>();
    expectTypeOf<z.infer<typeof ActionBindingSchema>["params"]>().toEqualTypeOf<
      Record<string, DynamicValueNode> | undefined
    >();

    const parsedValue: string | number | boolean | null | object =
      DynamicValueSchema.parse({ id: { $state: "/form/text" } });
    const parsedAction = ActionBindingSchema.parse({
      action: "setState",
      params: { value: { id: { $state: "/form/text" } } },
    });
    const parsedParams:
      | Record<string, string | number | boolean | null | object>
      | undefined = parsedAction.params;

    expect(parsedValue).toEqual({ id: { $state: "/form/text" } });
    expect(parsedParams).toEqual({ value: { id: { $state: "/form/text" } } });
  });
});

describe("findFormValue", () => {
  const dottedValues = [
    ["email", "john.doe@example.com"],
    ["url", "https://example.com"],
    ["version", "1.2.3"],
  ];

  it.each(dottedValues)("keeps a direct %s literal", (field, value) => {
    expect(findFormValue(field, { [field]: value }, { [field]: "state" })).toBe(
      value,
    );
  });

  it.each(dottedValues)("keeps a dotted-key %s literal", (field, value) => {
    expect(
      findFormValue(
        field,
        { [`form.${field}`]: value },
        { [`form.${field}`]: "state" },
      ),
    ).toBe(value);
  });

  it("treats a raw dotted parameter value as literal, even with matching state", () => {
    expect(findFormValue("email", { email: "form.email" })).toBe("form.email");
    expect(
      findFormValue(
        "email",
        { email: "form.email" },
        { "form.email": "state email" },
      ),
    ).toBe("form.email");
  });

  it("prefers a direct parameter over dotted parameters and state", () => {
    expect(
      findFormValue(
        "email",
        { email: "direct", "form.email": "dotted" },
        { email: "state", "form.email": "dotted state" },
      ),
    ).toBe("direct");
  });

  it("prefers a dotted parameter over state and skips undefined direct params", () => {
    expect(
      findFormValue(
        "email",
        { email: undefined, "form.email": "dotted" },
        { "form.email": "state" },
      ),
    ).toBe("dotted");
  });

  it("keeps the first matching dotted parameter key, even if undefined", () => {
    expect(
      findFormValue(
        "email",
        { "form.email": undefined, "other.email": "later" },
        { email: "state" },
      ),
    ).toBeUndefined();
  });

  it("finds exact and dotted flat state keys", () => {
    expect(findFormValue("email", undefined, { email: "exact" })).toBe("exact");
    expect(
      findFormValue("email", undefined, { "form.email": "dotted state" }),
    ).toBe("dotted state");
    expect(
      findFormValue("email", undefined, {
        email: "first",
        "form.email": "second",
      }),
    ).toBe("first");
  });

  it("finds nested state with slash paths but not bare field names", () => {
    const state = { form: { email: "nested@example.com" } };

    expect(findFormValue("/form/email", undefined, state)).toBe(
      "nested@example.com",
    );
    expect(findFormValue("form/email", undefined, state)).toBe(
      "nested@example.com",
    );
    expect(findFormValue("email", undefined, state)).toBeUndefined();
  });

  it("ignores nonmatching keys and returns undefined for omitted inputs", () => {
    expect(
      findFormValue("email", { emailAddress: "other" }, {}),
    ).toBeUndefined();
    expect(findFormValue("email")).toBeUndefined();
  });

  it.each(["", 0, false, null])("preserves a direct %s value", (value) => {
    expect(findFormValue("email", { email: value }, { email: "state" })).toBe(
      value,
    );
  });
});

describe("getByPath", () => {
  it("gets nested values with JSON pointer paths", () => {
    const data = { user: { name: "John", scores: [10, 20, 30] } };

    expect(getByPath(data, "/user/name")).toBe("John");
    expect(getByPath(data, "/user/scores/0")).toBe(10);
    expect(getByPath(data, "/user/scores/1")).toBe(20);
  });

  it("returns root object for empty or root path", () => {
    const data = { value: 42 };

    expect(getByPath(data, "/")).toBe(data);
    expect(getByPath(data, "")).toBe(data);
  });

  it("returns undefined for missing paths", () => {
    const data = { user: { name: "John" } };

    expect(getByPath(data, "/user/missing")).toBeUndefined();
    expect(getByPath(data, "/nonexistent/path")).toBeUndefined();
  });

  it("handles paths without leading slash", () => {
    const data = { user: { name: "John" } };

    expect(getByPath(data, "user/name")).toBe("John");
  });

  it("returns undefined when traversing through non-object", () => {
    const data = { value: "string" };

    expect(getByPath(data, "/value/nested")).toBeUndefined();
  });

  it("handles null values in path", () => {
    const data = { user: null };

    expect(getByPath(data, "/user/name")).toBeUndefined();
  });
});

describe("resolveRepeatStatePath", () => {
  it("preserves string paths exactly", () => {
    expect(resolveRepeatStatePath("/items")).toBe("/items");
    expect(resolveRepeatStatePath("items")).toBe("items");
  });

  it("resolves $item paths against the enclosing item path", () => {
    expect(resolveRepeatStatePath({ $item: "subitems" }, "/groups/0")).toBe(
      "/groups/0/subitems",
    );
    expect(resolveRepeatStatePath({ $item: "/subitems" }, "/groups/0")).toBe(
      "/groups/0/subitems",
    );
  });

  it("resolves an empty $item path to the enclosing item", () => {
    expect(resolveRepeatStatePath({ $item: "" }, "/groups/0")).toBe(
      "/groups/0",
    );
    expect(resolveRepeatStatePath({ $item: "/" }, "/groups/0")).toBe(
      "/groups/0",
    );
  });

  it("does not resolve $item outside repeat scope", () => {
    expect(resolveRepeatStatePath({ $item: "items" })).toBeUndefined();
  });

  it("returns undefined for shapes that are not a repeat state path", () => {
    for (const statePath of [
      null,
      undefined,
      7,
      true,
      [],
      {},
      { item: "items" },
      { $item: 7 },
    ]) {
      expect(resolveRepeatStatePath(statePath, "/groups/0")).toBeUndefined();
    }
  });

  it("builds item paths without duplicate root separators", () => {
    expect(resolveRepeatItemStatePath("/items", 2)).toBe("/items/2");
    expect(resolveRepeatItemStatePath("/", 2)).toBe("/2");
    expect(resolveRepeatItemStatePath("items", 2)).toBe("items/2");
  });
});

describe("parseRepeatConfig", () => {
  it("reads every valid shape into one state", () => {
    expect(parseRepeatConfig(undefined)).toEqual({ status: "absent" });
    expect(parseRepeatConfig({ statePath: "/items" })).toEqual({
      status: "valid",
      statePath: "/items",
    });
    expect(parseRepeatConfig({ statePath: "/items", key: "id" })).toEqual({
      status: "valid",
      statePath: "/items",
      key: "id",
    });
    expect(parseRepeatConfig({ statePath: { $item: "subitems" } })).toEqual({
      status: "valid",
      statePath: { $item: "subitems" },
    });
    expect(parseRepeatConfig({ statePath: "/items", key: undefined })).toEqual({
      status: "valid",
      statePath: "/items",
    });
  });

  it("reports every malformed shape as invalid with a reason", () => {
    for (const repeat of [
      null,
      7,
      true,
      "/items",
      [],
      {},
      { statePath: null },
      { statePath: 7 },
      { statePath: [] },
      { statePath: { item: "items" } },
      { statePath: { $item: 7 } },
      { statePath: "/items", key: 42 },
    ]) {
      const parsed = parseRepeatConfig(repeat);
      expect(parsed.status).toBe("invalid");
      expect(parsed.status === "invalid" && parsed.reason).toBeTruthy();
    }
  });
});

describe("setByPath", () => {
  it("sets value at existing path", () => {
    const data: Record<string, unknown> = { user: { name: "John" } };

    setByPath(data, "/user/name", "Alice");

    expect((data.user as Record<string, unknown>).name).toBe("Alice");
  });

  it("creates intermediate objects for deep paths", () => {
    const data: Record<string, unknown> = {};

    setByPath(data, "/a/b/c", "deep");

    expect(
      ((data.a as Record<string, unknown>).b as Record<string, unknown>).c,
    ).toBe("deep");
  });

  it("handles paths without leading slash", () => {
    const data: Record<string, unknown> = {};

    setByPath(data, "user/name", "John");

    expect((data.user as Record<string, unknown>).name).toBe("John");
  });

  it("overwrites existing values", () => {
    const data: Record<string, unknown> = { count: 5 };

    setByPath(data, "/count", 10);

    expect(data.count).toBe(10);
  });

  it("handles array-like paths", () => {
    const data: Record<string, unknown> = { items: {} };

    setByPath(data, "/items/0", "first");

    expect((data.items as Record<string, unknown>)["0"]).toBe("first");
  });
});

describe("resolveDynamicValue", () => {
  it("resolves literal string values", () => {
    expect(resolveDynamicValue("hello", {})).toBe("hello");
  });

  it("resolves literal number values", () => {
    expect(resolveDynamicValue(42, {})).toBe(42);
  });

  it("resolves literal boolean values", () => {
    expect(resolveDynamicValue(true, {})).toBe(true);
    expect(resolveDynamicValue(false, {})).toBe(false);
  });

  it("resolves $state references", () => {
    const data = { user: { name: "Alice" } };

    expect(resolveDynamicValue({ $state: "/user/name" }, data)).toBe("Alice");
  });

  it("returns undefined for missing $state references", () => {
    const data = { user: { name: "Alice" } };

    expect(resolveDynamicValue({ $state: "/missing" }, data)).toBeUndefined();
  });

  it("returns undefined for null value", () => {
    expect(resolveDynamicValue(null as unknown as string, {})).toBeUndefined();
  });

  it("returns undefined for undefined value", () => {
    expect(
      resolveDynamicValue(undefined as unknown as string, {}),
    ).toBeUndefined();
  });
});

// =============================================================================
// JSON Pointer (RFC 6901) escaping
// =============================================================================

describe("JSON Pointer escaping (RFC 6901)", () => {
  it("getByPath unescapes ~1 to /", () => {
    const data = { "a/b": { c: 42 } };
    expect(getByPath(data, "/a~1b/c")).toBe(42);
  });

  it("getByPath unescapes ~0 to ~", () => {
    const data = { "a~b": 99 };
    expect(getByPath(data, "/a~0b")).toBe(99);
  });

  it("getByPath handles combined ~0 and ~1 escaping", () => {
    const data = { "a~/b": "found" };
    expect(getByPath(data, "/a~0~1b")).toBe("found");
  });

  it("setByPath unescapes ~1 to / in keys", () => {
    const data: Record<string, unknown> = {};
    setByPath(data, "/a~1b", "value");
    expect(data["a/b"]).toBe("value");
  });

  it("setByPath unescapes ~0 to ~ in keys", () => {
    const data: Record<string, unknown> = {};
    setByPath(data, "/a~0b", "value");
    expect(data["a~b"]).toBe("value");
  });

  it("getByPath reads array elements properly", () => {
    const data = { items: [10, 20, 30] };
    expect(getByPath(data, "/items/0")).toBe(10);
    expect(getByPath(data, "/items/2")).toBe(30);
  });
});

// =============================================================================
// addByPath (RFC 6902 "add" semantics)
// =============================================================================

describe("addByPath", () => {
  it("adds a property to an object", () => {
    const data: Record<string, unknown> = { a: 1 };
    addByPath(data, "/b", 2);
    expect(data.b).toBe(2);
  });

  it("replaces an existing object property (add semantics)", () => {
    const data: Record<string, unknown> = { a: 1 };
    addByPath(data, "/a", 99);
    expect(data.a).toBe(99);
  });

  it("inserts into an array at a specific index", () => {
    const data: Record<string, unknown> = { arr: [1, 2, 3] };
    addByPath(data, "/arr/1", 99);
    expect(data.arr).toEqual([1, 99, 2, 3]);
  });

  it("appends to an array with - (end-of-array)", () => {
    const data: Record<string, unknown> = { arr: [1, 2] };
    addByPath(data, "/arr/-", 3);
    expect(data.arr).toEqual([1, 2, 3]);
  });

  it("inserts at index 0 of an array", () => {
    const data: Record<string, unknown> = { arr: ["b", "c"] };
    addByPath(data, "/arr/0", "a");
    expect(data.arr).toEqual(["a", "b", "c"]);
  });

  it("creates intermediate objects", () => {
    const data: Record<string, unknown> = {};
    addByPath(data, "/x/y/z", "deep");
    expect(
      ((data.x as Record<string, unknown>).y as Record<string, unknown>).z,
    ).toBe("deep");
  });
});

// =============================================================================
// removeByPath (RFC 6902 "remove" semantics)
// =============================================================================

describe("removeByPath", () => {
  it("deletes an object property", () => {
    const data: Record<string, unknown> = { a: 1, b: 2 };
    removeByPath(data, "/a");
    expect(data).toEqual({ b: 2 });
    expect("a" in data).toBe(false);
  });

  it("removes an element from an array by index", () => {
    const data: Record<string, unknown> = { arr: [1, 2, 3] };
    removeByPath(data, "/arr/1");
    expect(data.arr).toEqual([1, 3]);
  });

  it("removes nested properties", () => {
    const data: Record<string, unknown> = { user: { name: "John", age: 30 } };
    removeByPath(data, "/user/age");
    expect(data.user).toEqual({ name: "John" });
  });

  it("is a no-op for non-existent paths", () => {
    const data: Record<string, unknown> = { a: 1 };
    removeByPath(data, "/b/c/d");
    expect(data).toEqual({ a: 1 });
  });
});

// =============================================================================
// applySpecStreamPatch - RFC 6902 operations
// =============================================================================

describe("path helpers on untrusted paths", () => {
  it("never writes to, reads from or deletes from Object.prototype", () => {
    const obj: Record<string, unknown> = {};
    setByPath(obj, "/__proto__/polluted", true);
    addByPath(obj, "/__proto__/polluted", true);
    removeByPath(obj, "/__proto__/toString");
    applySpecStreamPatch(obj, {
      op: "move",
      from: "/__proto__",
      path: "/alias",
    });
    applySpecStreamPatch(obj, {
      op: "add",
      path: "/alias/polluted",
      value: true,
    });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(typeof Object.prototype.toString).toBe("function");
  });

  it("ignores array indexes past the end instead of leaving holes", () => {
    const obj: Record<string, unknown> = { a: [0, {}, []] };
    setByPath(obj, "/a/9", 1);
    addByPath(obj, "a/1000000000/x", 1);
    addByPath(obj, "/a/-/1000000000/x", 1);
    applySpecStreamPatch(obj, {
      op: "move",
      from: "/a/0",
      path: "/a/1/1000000000/x",
    });
    expect((obj.a as unknown[]).length).toBe(2);
    expect((obj.a as unknown[])[1]).toEqual([]);
    addByPath(obj, "/a/2", "end");
    expect(obj.a).toEqual([{}, [], "end"]);
  });
});

describe("RFC 6902 array index grammar", () => {
  const malformedArrayIndexes = [
    "",
    "00",
    "01",
    "007",
    "1foo",
    "foo",
    "1.5",
    "1.",
    ".5",
    "-1",
    "-0",
    "+1",
    " 1",
    "1 ",
    "1e2",
    "0x10",
    "NaN",
    "Infinity",
    "9007199254740992",
    "999999999999999999999999",
  ];

  it.each([
    ["0", 0],
    ["1", 1],
    ["10", 10],
    [String(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER],
  ] as const)("parses canonical index %j", (token, expected) => {
    expect(parseArrayIndex(token)).toBe(expected);
  });

  it.each(malformedArrayIndexes)(
    "rejects malformed index token %j",
    (token) => {
      expect(parseArrayIndex(token)).toBeUndefined();
    },
  );

  it("does not parse the append token as an index", () => {
    expect(parseArrayIndex("-")).toBeUndefined();
  });

  describe("getByPath", () => {
    const data = { items: ["a", "b", "c"] };

    it.each(malformedArrayIndexes)(
      "returns undefined for malformed index %j",
      (token) => {
        expect(getByPath(data, `/items/${token}`)).toBeUndefined();
      },
    );

    it("returns undefined for the append token", () => {
      expect(getByPath(data, "/items/-")).toBeUndefined();
    });

    it("does not read numeric-looking array properties", () => {
      const items: unknown[] = ["a", "b"];
      (items as unknown as Record<string, unknown>)["01"] = "hidden";
      expect(getByPath({ items }, "/items/01")).toBeUndefined();
    });

    it("reads canonical indexes including multi-digit indexes", () => {
      const items = Array.from({ length: 11 }, (_, index) => `item-${index}`);
      expect(getByPath({ items }, "/items/0")).toBe("item-0");
      expect(getByPath({ items }, "/items/1")).toBe("item-1");
      expect(getByPath({ items }, "/items/10")).toBe("item-10");
    });
  });

  describe("setByPath", () => {
    it.each(malformedArrayIndexes)("ignores malformed index %j", (token) => {
      const data = { items: ["a", "b", "c"] };
      setByPath(data, `/items/${token}`, "x");
      expect(data.items).toEqual(["a", "b", "c"]);
    });

    it.each(["01", "1foo", "1.5", "-1", "+1", "9007199254740992"])(
      "does not traverse malformed intermediate index %j",
      (token) => {
        const data = { items: [{ value: "a" }, { value: "b" }] };
        setByPath(data, `/items/${token}/value`, "x");
        expect(data.items).toEqual([{ value: "a" }, { value: "b" }]);
      },
    );

    it("appends with a final append token", () => {
      const data = { items: ["a", "b"] };
      setByPath(data, "/items/-", "x");
      expect(data.items).toEqual(["a", "b", "x"]);
    });

    it("appends a streamed child to an element's children", () => {
      // Streaming renderers apply `add` patches such as
      // /elements/main/children/- by calling setByPath on the element.
      const element: Record<string, unknown> = {
        type: "Stack",
        props: {},
        children: [],
      };
      setByPath(element, "/children/-", "child-1");
      setByPath(element, "/children/-", "child-2");
      expect(element.children).toEqual(["child-1", "child-2"]);
    });

    it("creates a missing array for a final append token", () => {
      const data: Record<string, unknown> = {};
      setByPath(data, "/items/-", "x");
      expect(data.items).toEqual(["x"]);
    });

    it("rejects the append token before the final segment", () => {
      const data = { items: [{ value: "a" }] };
      setByPath(data, "/items/-/value", "x");
      expect(data.items).toEqual([{ value: "a" }]);
    });

    it("rejects the append token through a missing or plain object parent", () => {
      const empty: Record<string, unknown> = {};
      setByPath(empty, "/items/-/value", 1);
      expect(empty).toEqual({});

      const plain = { items: {} };
      setByPath(plain, "/items/-/value", 1);
      expect(plain).toEqual({ items: {} });
    });

    it("still writes through an object member that is called -", () => {
      const data = { "-": { value: "a" } };
      setByPath(data, "/-/value", "b");
      expect(data).toEqual({ "-": { value: "b" } });
    });

    it("rejects a non-final append token once the path resolves to nothing", () => {
      expect(hasNonFinalAppendToken({}, ["a", "b", "-", "c"])).toBe(true);
      expect(hasNonFinalAppendToken({ a: {} }, ["a", "-", "b"])).toBe(true);
      expect(hasNonFinalAppendToken({ a: 1 }, ["a", "-", "b", "-"])).toBe(true);
      expect(hasNonFinalAppendToken({ a: {} }, ["a", "b", "c"])).toBe(false);
    });

    it("accepts a non-final append token that walks a literal - member", () => {
      const data = { a: { "-": { "-": {} } } };
      expect(hasNonFinalAppendToken(data, ["a", "-", "-", "value"])).toBe(
        false,
      );

      setByPath(data, "/a/-/-/value", "x");
      expect(data).toEqual({ a: { "-": { "-": { value: "x" } } } });
    });

    it("walks a deep - chain in one pass", () => {
      // Every segment is a literal `-` member, so no token here can be
      // rejected early: validating the path visits the chain once instead of
      // re-walking a longer prefix for each token.
      const depth = 20_000;
      const root: Record<string, unknown> = {};
      let cursor = root;
      const segments: string[] = [];
      for (let i = 0; i < depth - 1; i++) {
        const next: Record<string, unknown> = {};
        cursor["-"] = next;
        cursor = next;
        segments.push("-");
      }
      segments.push("value");

      const started = performance.now();
      setByPath(root, `/${segments.join("/")}`, "leaf");
      const elapsed = performance.now() - started;

      expect(cursor.value).toBe("leaf");
      expect(elapsed).toBeLessThan(1_000);
    });

    it("sets values at canonical indexes", () => {
      const data = { items: ["a", "b", "c"] };
      setByPath(data, "/items/0", "A");
      setByPath(data, "/items/1", "B");
      expect(data.items).toEqual(["A", "B", "c"]);
    });

    it("sets a multi-digit index", () => {
      const items = Array.from({ length: 11 }, (_, index) => index);
      setByPath({ items }, "/items/10", "ten");
      expect(items[10]).toBe("ten");
      expect(items).toHaveLength(11);
    });
  });

  describe("addByPath", () => {
    it.each(malformedArrayIndexes)(
      "ignores malformed insert index %j",
      (token) => {
        const data = { items: ["a", "b", "c"] };
        addByPath(data, `/items/${token}`, "x");
        expect(data.items).toEqual(["a", "b", "c"]);
      },
    );

    it.each(["01", "1foo", "1.5", "-1", "+1", "9007199254740992"])(
      "does not traverse malformed intermediate index %j",
      (token) => {
        const data = { items: [{ value: "a" }, { value: "b" }] };
        addByPath(data, `/items/${token}/value`, "x");
        expect(data.items).toEqual([{ value: "a" }, { value: "b" }]);
      },
    );

    it("inserts at canonical indexes", () => {
      const data = { items: ["b", "c"] };
      addByPath(data, "/items/0", "a");
      addByPath(data, "/items/1", "between");
      expect(data.items).toEqual(["a", "between", "b", "c"]);
    });

    it("inserts at a multi-digit index", () => {
      const items = Array.from({ length: 11 }, (_, index) => index);
      addByPath({ items }, "/items/10", "ten");
      expect(items[10]).toBe("ten");
      expect(items).toHaveLength(12);
    });

    it("appends only with the RFC 6902 append token", () => {
      const data = { items: ["a", "b"] };
      addByPath(data, "/items/-", "c");
      expect(data.items).toEqual(["a", "b", "c"]);
    });

    it("creates a missing array for a canonical index or append token", () => {
      const indexed: Record<string, unknown> = {};
      addByPath(indexed, "/items/0", "a");
      expect(indexed.items).toEqual(["a"]);

      const appended: Record<string, unknown> = {};
      addByPath(appended, "/items/-", "a");
      expect(appended.items).toEqual(["a"]);
    });

    it("rejects the append token through a missing or plain object parent", () => {
      const empty: Record<string, unknown> = {};
      addByPath(empty, "/items/-/value", 1);
      expect(empty).toEqual({});

      const plain = { items: {} };
      addByPath(plain, "/items/-/value", 1);
      expect(plain).toEqual({ items: {} });
    });
  });

  describe("removeByPath", () => {
    it.each(malformedArrayIndexes)("ignores malformed index %j", (token) => {
      const data = { items: ["a", "b", "c"] };
      removeByPath(data, `/items/${token}`);
      expect(data.items).toEqual(["a", "b", "c"]);
    });

    it.each(["01", "1foo", "1.5", "-1", "+1", "9007199254740992"])(
      "does not traverse malformed intermediate index %j",
      (token) => {
        const data = { items: [{ value: "a" }, { value: "b" }] };
        removeByPath(data, `/items/${token}/value`);
        expect(data.items).toEqual([{ value: "a" }, { value: "b" }]);
      },
    );

    it("does not remove the append token", () => {
      const data = { items: ["a", "b"] };
      removeByPath(data, "/items/-");
      expect(data.items).toEqual(["a", "b"]);
    });

    it("removes canonical indexes", () => {
      const data = { items: ["a", "b", "c"] };
      removeByPath(data, "/items/1");
      expect(data.items).toEqual(["a", "c"]);
    });

    it("removes a multi-digit index", () => {
      const items = Array.from({ length: 11 }, (_, index) => index);
      removeByPath({ items }, "/items/10");
      expect(items).toHaveLength(10);
    });
  });

  describe("object member names", () => {
    it.each(["0", "01", "1foo", "1.5", "-1", "+1", " 1"])(
      "remains unrestricted for numeric-looking key %j",
      (token) => {
        expect(getByPath({ obj: { [token]: "v" } }, `/obj/${token}`)).toBe("v");

        const forSet: Record<string, unknown> = { obj: {} };
        setByPath(forSet, `/obj/${token}`, "set");
        expect((forSet.obj as Record<string, unknown>)[token]).toBe("set");

        const forAdd: Record<string, unknown> = { obj: {} };
        addByPath(forAdd, `/obj/${token}`, "add");
        expect((forAdd.obj as Record<string, unknown>)[token]).toBe("add");

        const forRemove: Record<string, unknown> = { obj: { [token]: 1 } };
        removeByPath(forRemove, `/obj/${token}`);
        expect(forRemove.obj).toEqual({});
      },
    );

    it("treats numeric tokens on the root object as member names", () => {
      const data: Record<string, unknown> = {};
      setByPath(data, "/0", "zero");
      expect(data).toEqual({ "0": "zero" });
    });

    it("walks through an object member called - but never invents one", () => {
      const existing = { "-": { value: "a" } };
      setByPath(existing, "/-/value", "b");
      addByPath(existing, "/-/other", 1);
      expect(existing).toEqual({ "-": { value: "b", other: 1 } });

      const invented: Record<string, unknown> = {};
      setByPath(invented, "/-/value", "b");
      addByPath(invented, "/-/value", "b");
      expect(invented).toEqual({});
    });
  });
});

describe("applySpecStreamPatch", () => {
  describe("add operation", () => {
    it("adds a new object property", () => {
      const obj: Record<string, unknown> = {};
      applySpecStreamPatch(obj, { op: "add", path: "/name", value: "Alice" });
      expect(obj.name).toBe("Alice");
    });

    it("adds nested properties creating intermediates", () => {
      const obj: Record<string, unknown> = {};
      applySpecStreamPatch(obj, {
        op: "add",
        path: "/user/name",
        value: "Bob",
      });
      expect((obj.user as Record<string, unknown>).name).toBe("Bob");
    });

    it("inserts into array at index", () => {
      const obj: Record<string, unknown> = { items: [1, 3] };
      applySpecStreamPatch(obj, { op: "add", path: "/items/1", value: 2 });
      expect(obj.items).toEqual([1, 2, 3]);
    });

    it("appends to array with -", () => {
      const obj: Record<string, unknown> = { items: [1, 2] };
      applySpecStreamPatch(obj, { op: "add", path: "/items/-", value: 3 });
      expect(obj.items).toEqual([1, 2, 3]);
    });
  });

  describe("remove operation", () => {
    it("removes an object property", () => {
      const obj: Record<string, unknown> = { name: "Alice", age: 30 };
      applySpecStreamPatch(obj, { op: "remove", path: "/age" });
      expect(obj).toEqual({ name: "Alice" });
      expect("age" in obj).toBe(false);
    });

    it("removes from array by index", () => {
      const obj: Record<string, unknown> = { items: ["a", "b", "c"] };
      applySpecStreamPatch(obj, { op: "remove", path: "/items/1" });
      expect(obj.items).toEqual(["a", "c"]);
    });
  });

  describe("replace operation", () => {
    it("replaces an existing value", () => {
      const obj: Record<string, unknown> = { name: "Alice" };
      applySpecStreamPatch(obj, {
        op: "replace",
        path: "/name",
        value: "Bob",
      });
      expect(obj.name).toBe("Bob");
    });

    it("replaces nested values", () => {
      const obj: Record<string, unknown> = { user: { name: "Alice" } };
      applySpecStreamPatch(obj, {
        op: "replace",
        path: "/user/name",
        value: "Bob",
      });
      expect((obj.user as Record<string, unknown>).name).toBe("Bob");
    });
  });

  describe("move operation", () => {
    it("moves a value from one path to another", () => {
      const obj: Record<string, unknown> = { a: 1, b: 2 };
      applySpecStreamPatch(obj, { op: "move", path: "/c", from: "/a" });
      expect(obj).toEqual({ b: 2, c: 1 });
      expect("a" in obj).toBe(false);
    });

    it("moves nested values", () => {
      const obj: Record<string, unknown> = {
        source: { val: 42 },
        target: {},
      };
      applySpecStreamPatch(obj, {
        op: "move",
        path: "/target/val",
        from: "/source/val",
      });
      expect((obj.target as Record<string, unknown>).val).toBe(42);
      expect("val" in (obj.source as Record<string, unknown>)).toBe(false);
    });

    it("is a no-op if from is missing", () => {
      const obj: Record<string, unknown> = { a: 1 };
      applySpecStreamPatch(obj, { op: "move", path: "/b" });
      expect(obj).toEqual({ a: 1 });
    });
  });

  describe("copy operation", () => {
    it("copies a value from one path to another", () => {
      const obj: Record<string, unknown> = { a: 1 };
      applySpecStreamPatch(obj, { op: "copy", path: "/b", from: "/a" });
      expect(obj).toEqual({ a: 1, b: 1 });
    });

    it("copies complex values", () => {
      const obj: Record<string, unknown> = {
        source: { nested: { value: 42 } },
      };
      applySpecStreamPatch(obj, {
        op: "copy",
        path: "/dest",
        from: "/source/nested",
      });
      expect(obj.dest).toEqual({ value: 42 });
      // Source should still exist
      expect((obj.source as Record<string, unknown>).nested).toEqual({
        value: 42,
      });
    });

    it("is a no-op if from is missing", () => {
      const obj: Record<string, unknown> = { a: 1 };
      applySpecStreamPatch(obj, { op: "copy", path: "/b" });
      expect(obj).toEqual({ a: 1 });
    });
  });

  describe("test operation", () => {
    it("succeeds when values match", () => {
      const obj: Record<string, unknown> = { name: "Alice" };
      expect(() =>
        applySpecStreamPatch(obj, {
          op: "test",
          path: "/name",
          value: "Alice",
        }),
      ).not.toThrow();
    });

    it("succeeds for matching objects", () => {
      const obj: Record<string, unknown> = { user: { name: "Alice", age: 30 } };
      expect(() =>
        applySpecStreamPatch(obj, {
          op: "test",
          path: "/user",
          value: { name: "Alice", age: 30 },
        }),
      ).not.toThrow();
    });

    it("succeeds for matching arrays", () => {
      const obj: Record<string, unknown> = { items: [1, 2, 3] };
      expect(() =>
        applySpecStreamPatch(obj, {
          op: "test",
          path: "/items",
          value: [1, 2, 3],
        }),
      ).not.toThrow();
    });

    it("throws when values do not match", () => {
      const obj: Record<string, unknown> = { name: "Alice" };
      expect(() =>
        applySpecStreamPatch(obj, {
          op: "test",
          path: "/name",
          value: "Bob",
        }),
      ).toThrow('Test operation failed: value at "/name" does not match');
    });

    it("throws when path does not exist", () => {
      const obj: Record<string, unknown> = {};
      expect(() =>
        applySpecStreamPatch(obj, {
          op: "test",
          path: "/missing",
          value: "anything",
        }),
      ).toThrow();
    });
  });
});

// =============================================================================
// compileSpecStream
// =============================================================================

describe("compileSpecStream", () => {
  it("compiles a series of add patches", () => {
    const stream = `{"op":"add","path":"/name","value":"Alice"}
{"op":"add","path":"/age","value":30}`;
    const result = compileSpecStream(stream);
    expect(result).toEqual({ name: "Alice", age: 30 });
  });

  it("handles remove operations", () => {
    const stream = `{"op":"add","path":"/a","value":1}
{"op":"add","path":"/b","value":2}
{"op":"remove","path":"/a"}`;
    const result = compileSpecStream(stream);
    expect(result).toEqual({ b: 2 });
    expect("a" in result).toBe(false);
  });

  it("handles replace operations", () => {
    const stream = `{"op":"add","path":"/name","value":"Alice"}
{"op":"replace","path":"/name","value":"Bob"}`;
    const result = compileSpecStream(stream);
    expect(result).toEqual({ name: "Bob" });
  });

  it("handles move operations", () => {
    const stream = `{"op":"add","path":"/old","value":"data"}
{"op":"move","path":"/new","from":"/old"}`;
    const result = compileSpecStream(stream);
    expect(result).toEqual({ new: "data" });
  });

  it("handles copy operations", () => {
    const stream = `{"op":"add","path":"/original","value":"data"}
{"op":"copy","path":"/duplicate","from":"/original"}`;
    const result = compileSpecStream(stream);
    expect(result).toEqual({ original: "data", duplicate: "data" });
  });

  it("skips empty lines", () => {
    const stream = `{"op":"add","path":"/a","value":1}

{"op":"add","path":"/b","value":2}`;
    const result = compileSpecStream(stream);
    expect(result).toEqual({ a: 1, b: 2 });
  });

  it("uses initial value", () => {
    const stream = `{"op":"add","path":"/b","value":2}`;
    const result = compileSpecStream(stream, { a: 1 });
    expect(result).toEqual({ a: 1, b: 2 });
  });
});

// =============================================================================
// createSpecStreamCompiler
// =============================================================================

describe("createSpecStreamCompiler", () => {
  it("processes chunks incrementally", () => {
    const compiler = createSpecStreamCompiler();
    const { result, newPatches } = compiler.push(
      '{"op":"add","path":"/name","value":"Alice"}\n',
    );
    expect(newPatches).toHaveLength(1);
    expect(result).toEqual({ name: "Alice" });
  });

  it("handles partial lines across chunks", () => {
    const compiler = createSpecStreamCompiler();

    // First chunk is incomplete
    const r1 = compiler.push('{"op":"add","path":"/na');
    expect(r1.newPatches).toHaveLength(0);

    // Complete the line
    const r2 = compiler.push('me","value":"Alice"}\n');
    expect(r2.newPatches).toHaveLength(1);
    expect(r2.result).toEqual({ name: "Alice" });
  });

  it("processes remaining buffer on getResult", () => {
    const compiler = createSpecStreamCompiler();
    compiler.push('{"op":"add","path":"/name","value":"Alice"}');
    // No newline, so not processed yet
    const result = compiler.getResult();
    expect(result).toEqual({ name: "Alice" });
  });

  it("resets to clean state", () => {
    const compiler = createSpecStreamCompiler();
    compiler.push('{"op":"add","path":"/name","value":"Alice"}\n');
    compiler.reset();
    const result = compiler.getResult();
    expect(result).toEqual({});
  });

  it("tracks all applied patches", () => {
    const compiler = createSpecStreamCompiler();
    compiler.push('{"op":"add","path":"/a","value":1}\n');
    compiler.push('{"op":"add","path":"/b","value":2}\n');
    const patches = compiler.getPatches();
    expect(patches).toHaveLength(2);
    expect(patches[0]!.op).toBe("add");
    expect(patches[1]!.op).toBe("add");
  });

  it("handles all RFC 6902 operations", () => {
    const compiler = createSpecStreamCompiler();
    compiler.push('{"op":"add","path":"/x","value":1}\n');
    compiler.push('{"op":"add","path":"/y","value":2}\n');
    compiler.push('{"op":"move","path":"/z","from":"/x"}\n');
    compiler.push('{"op":"copy","path":"/w","from":"/y"}\n');
    compiler.push('{"op":"remove","path":"/y"}\n');
    const result = compiler.getResult();
    expect(result).toEqual({ z: 1, w: 2 });
  });

  it("applies identical add-to-array lines twice", () => {
    const compiler = createSpecStreamCompiler();
    compiler.push('{"op":"add","path":"/items","value":[]}\n');
    const line = '{"op":"add","path":"/items/-","value":"apple"}\n';
    compiler.push(line);
    compiler.push(line);
    expect(compiler.getResult()).toEqual({ items: ["apple", "apple"] });
    expect(compiler.getPatches()).toHaveLength(3);
  });
});

// =============================================================================
// applySpecPatch
// =============================================================================

describe("applySpecPatch", () => {
  it("sets the root element", () => {
    const spec: Spec = { root: "", elements: {} };
    applySpecPatch(spec, { op: "add", path: "/root", value: "main" });
    expect(spec.root).toBe("main");
  });

  it("adds an element to the elements map", () => {
    const spec: Spec = { root: "main", elements: {} };
    applySpecPatch(spec, {
      op: "add",
      path: "/elements/main",
      value: { type: "Card", props: { title: "Hello" }, children: [] },
    });
    expect(spec.elements.main).toEqual({
      type: "Card",
      props: { title: "Hello" },
      children: [],
    });
  });

  it("replaces an existing element", () => {
    const spec: Spec = {
      root: "main",
      elements: {
        main: { type: "Card", props: { title: "Old" }, children: [] },
      },
    };
    applySpecPatch(spec, {
      op: "replace",
      path: "/elements/main/props/title",
      value: "New",
    });
    expect(spec.elements.main!.props.title).toBe("New");
  });

  it("removes an element", () => {
    const spec: Spec = {
      root: "main",
      elements: {
        main: { type: "Card", props: {}, children: [] },
        child: { type: "Text", props: {}, children: [] },
      },
    };
    applySpecPatch(spec, { op: "remove", path: "/elements/child" });
    expect(spec.elements.child).toBeUndefined();
    expect(spec.elements.main).toBeDefined();
  });

  it("adds state data", () => {
    const spec: Spec = { root: "main", elements: {} };
    applySpecPatch(spec, {
      op: "add",
      path: "/state",
      value: { count: 0 },
    });
    expect(spec.state).toEqual({ count: 0 });
  });

  it("returns the mutated spec", () => {
    const spec: Spec = { root: "", elements: {} };
    const result = applySpecPatch(spec, {
      op: "add",
      path: "/root",
      value: "main",
    });
    expect(result).toBe(spec);
  });
});

// =============================================================================
// createMixedStreamParser
// =============================================================================

describe("createMixedStreamParser", () => {
  it("classifies JSONL lines as patches", () => {
    const patches: SpecStreamLine[] = [];
    const texts: string[] = [];
    const parser = createMixedStreamParser({
      onPatch: (p) => patches.push(p),
      onText: (t) => texts.push(t),
    });

    parser.push('{"op":"add","path":"/root","value":"main"}\n');
    expect(patches).toHaveLength(1);
    expect(patches[0]!.op).toBe("add");
    expect(patches[0]!.path).toBe("/root");
    expect(texts).toHaveLength(0);
  });

  it("classifies non-JSONL lines as text", () => {
    const patches: SpecStreamLine[] = [];
    const texts: string[] = [];
    const parser = createMixedStreamParser({
      onPatch: (p) => patches.push(p),
      onText: (t) => texts.push(t),
    });

    parser.push("Hello, here is your UI:\n");
    expect(texts).toHaveLength(1);
    expect(texts[0]).toBe("Hello, here is your UI:\n");
    expect(patches).toHaveLength(0);
  });

  it("handles mixed text and JSONL", () => {
    const patches: SpecStreamLine[] = [];
    const texts: string[] = [];
    const parser = createMixedStreamParser({
      onPatch: (p) => patches.push(p),
      onText: (t) => texts.push(t),
    });

    parser.push(
      'Here is the dashboard:\n{"op":"add","path":"/root","value":"dash"}\n',
    );
    expect(texts).toHaveLength(1);
    expect(texts[0]).toBe("Here is the dashboard:\n");
    expect(patches).toHaveLength(1);
    expect(patches[0]!.path).toBe("/root");
  });

  it("buffers partial lines across chunks", () => {
    const patches: SpecStreamLine[] = [];
    const texts: string[] = [];
    const parser = createMixedStreamParser({
      onPatch: (p) => patches.push(p),
      onText: (t) => texts.push(t),
    });

    parser.push('{"op":"add","path":"/ro');
    expect(patches).toHaveLength(0);

    parser.push('ot","value":"main"}\n');
    expect(patches).toHaveLength(1);
    expect(patches[0]!.path).toBe("/root");
  });

  it("flushes remaining buffer on flush()", () => {
    const patches: SpecStreamLine[] = [];
    const texts: string[] = [];
    const parser = createMixedStreamParser({
      onPatch: (p) => patches.push(p),
      onText: (t) => texts.push(t),
    });

    // No trailing newline — stuck in buffer
    parser.push('{"op":"add","path":"/root","value":"main"}');
    expect(patches).toHaveLength(0);

    parser.flush();
    expect(patches).toHaveLength(1);
  });

  it("flushes text buffer on flush()", () => {
    const patches: SpecStreamLine[] = [];
    const texts: string[] = [];
    const parser = createMixedStreamParser({
      onPatch: (p) => patches.push(p),
      onText: (t) => texts.push(t),
    });

    parser.push("Some trailing text");
    expect(texts).toHaveLength(0);

    parser.flush();
    expect(texts).toHaveLength(1);
    expect(texts[0]).toBe("Some trailing text");
  });

  it("keeps blank lines as paragraph breaks", () => {
    const patches: SpecStreamLine[] = [];
    const texts: string[] = [];
    const parser = createMixedStreamParser({
      onPatch: (p) => patches.push(p),
      onText: (t) => texts.push(t),
    });

    parser.push("\n\n\n");
    expect(patches).toHaveLength(0);
    expect(texts).toEqual(["\n", "\n", "\n"]);
  });
});

// =============================================================================
// nestedToFlat
// =============================================================================

describe("nestedToFlat", () => {
  it("converts a single node with no children", () => {
    const spec = nestedToFlat({
      type: "Text",
      props: { content: "Hello" },
    });
    expect(spec.root).toBe("el-0");
    expect(spec.elements["el-0"]).toEqual({
      type: "Text",
      props: { content: "Hello" },
      children: [],
    });
  });

  it("converts a tree with children", () => {
    const spec = nestedToFlat({
      type: "Card",
      props: { title: "Hello" },
      children: [
        { type: "Text", props: { content: "World" }, children: [] },
        { type: "Button", props: { label: "Click" } },
      ],
    });

    expect(spec.root).toBe("el-0");
    expect(Object.keys(spec.elements)).toHaveLength(3);
    expect(spec.elements["el-0"]!.type).toBe("Card");
    expect(spec.elements["el-0"]!.children).toEqual(["el-1", "el-2"]);
    expect(spec.elements["el-1"]!.type).toBe("Text");
    expect(spec.elements["el-1"]!.children).toEqual([]);
    expect(spec.elements["el-2"]!.type).toBe("Button");
    expect(spec.elements["el-2"]!.children).toEqual([]);
  });

  it("converts nested named slots to flat element references", () => {
    const spec = nestedToFlat({
      type: "Layout",
      props: {},
      children: [{ type: "Text", props: { content: "Main" } }],
      slots: {
        header: [{ type: "Heading", props: { text: "Header" } }],
        footer: [{ type: "Button", props: { label: "Continue" } }],
      },
    });

    expect(Object.keys(spec.elements)).toHaveLength(4);
    expect(spec.elements["el-0"]!.children).toEqual(["el-1"]);
    expect(spec.elements["el-0"]!.slots).toEqual({
      header: ["el-2"],
      footer: ["el-3"],
    });
    expect(spec.elements["el-2"]!.type).toBe("Heading");
    expect(spec.elements["el-3"]!.type).toBe("Button");
  });

  it("hoists state from root node", () => {
    const spec = nestedToFlat({
      type: "Card",
      props: { title: "Hello" },
      children: [],
      state: { count: 0, items: [] },
    });

    expect(spec.state).toEqual({ count: 0, items: [] });
    // state should not appear as a field on the element
    expect(
      (spec.elements["el-0"] as Record<string, unknown>).state,
    ).toBeUndefined();
  });

  it("preserves extra fields like visible and on", () => {
    const spec = nestedToFlat({
      type: "Panel",
      props: {},
      visible: { $state: "/showPanel" },
      on: {
        press: { action: "setState", params: { statePath: "/x", value: 1 } },
      },
      children: [],
    });

    const el = spec.elements["el-0"] as Record<string, unknown>;
    expect(el.visible).toEqual({ $state: "/showPanel" });
    expect(el.on).toEqual({
      press: { action: "setState", params: { statePath: "/x", value: 1 } },
    });
  });

  it("handles deeply nested trees", () => {
    const spec = nestedToFlat({
      type: "A",
      props: {},
      children: [
        {
          type: "B",
          props: {},
          children: [
            {
              type: "C",
              props: {},
              children: [{ type: "D", props: {} }],
            },
          ],
        },
      ],
    });

    expect(Object.keys(spec.elements)).toHaveLength(4);
    expect(spec.elements["el-0"]!.children).toEqual(["el-1"]);
    expect(spec.elements["el-1"]!.children).toEqual(["el-2"]);
    expect(spec.elements["el-2"]!.children).toEqual(["el-3"]);
    expect(spec.elements["el-3"]!.children).toEqual([]);
  });

  it("returns empty elements for empty children array", () => {
    const spec = nestedToFlat({
      type: "Empty",
      props: {},
      children: [],
    });

    expect(Object.keys(spec.elements)).toHaveLength(1);
    expect(spec.elements["el-0"]!.children).toEqual([]);
  });

  it("does not hoist state from non-root nodes", () => {
    const spec = nestedToFlat({
      type: "Root",
      props: {},
      children: [{ type: "Child", props: {}, state: { shouldNotHoist: true } }],
    });

    // Only root state hoists to spec.state
    expect(spec.state).toBeUndefined();
    // The child's state is not a standard field, so it should not leak
    expect(
      (spec.elements["el-1"] as Record<string, unknown>).state,
    ).toBeUndefined();
  });
});

// =============================================================================
// createJsonRenderTransform
// =============================================================================

describe("createJsonRenderTransform", () => {
  async function transformChunks(input: StreamChunk[]): Promise<StreamChunk[]> {
    const transform = createJsonRenderTransform();
    const writer = transform.writable.getWriter();
    const reader = transform.readable.getReader();

    const chunks: StreamChunk[] = [];

    // Read and write concurrently to avoid backpressure deadlock
    const readAll = (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
    })();

    for (const chunk of input) await writer.write(chunk);
    await writer.close();

    await readAll;
    return chunks;
  }

  function transformText(text: string): Promise<StreamChunk[]> {
    return transformChunks([
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: text },
      { type: "text-end", id: "t1" },
    ]);
  }

  it("passes prose text through as text-delta", async () => {
    const chunks = await transformText("Hello world\n");
    const textChunks = chunks.filter((c) => c.type === "text-delta");
    const text = textChunks.map((c) => (c as { delta: string }).delta).join("");
    expect(text).toContain("Hello world");
  });

  it("classifies valid JSONL patches as data-spec (heuristic mode)", async () => {
    const patch = '{"op":"add","path":"/root","value":"main"}\n';
    const chunks = await transformText(patch);
    const specChunks = chunks.filter((c) => c.type === SPEC_DATA_PART_TYPE);
    expect(specChunks.length).toBe(1);
    expect((specChunks[0] as { data: { type: string } }).data.type).toBe(
      "patch",
    );
  });

  it("lines starting with { that are NOT patches are flushed as text", async () => {
    const line = '{"not":"a patch"}\n';
    const chunks = await transformText(line);
    const specChunks = chunks.filter((c) => c.type === SPEC_DATA_PART_TYPE);
    const textChunks = chunks.filter((c) => c.type === "text-delta");
    expect(specChunks.length).toBe(0);
    const text = textChunks.map((c) => (c as { delta: string }).delta).join("");
    expect(text).toContain('{"not":"a patch"}');
  });

  it("parses content inside ```spec fence as patches", async () => {
    const input = [
      "Here is some UI:\n",
      "```spec\n",
      '{"op":"add","path":"/root","value":"main"}\n',
      '{"op":"add","path":"/elements/main","value":{"type":"Card","props":{},"children":[]}}\n',
      "```\n",
      "Done!\n",
    ].join("");

    const chunks = await transformText(input);
    const specChunks = chunks.filter((c) => c.type === SPEC_DATA_PART_TYPE);
    expect(specChunks.length).toBe(2);

    // Prose before and after should come through
    const textChunks = chunks.filter((c) => c.type === "text-delta");
    const text = textChunks.map((c) => (c as { delta: string }).delta).join("");
    expect(text).toContain("Here is some UI:");
    expect(text).toContain("Done!");
    // Fence delimiters should NOT appear in text
    expect(text).not.toContain("```spec");
  });

  it.each(["text-end", "text-start", "start-step", "error", "abort"])(
    "resets an open spec fence at %s",
    async (boundary) => {
      const boundaryChunk: StreamChunk =
        boundary === "text-start"
          ? { type: "text-start", id: "t2" }
          : ({ type: boundary, id: "t1" } as StreamChunk);
      const input: StreamChunk[] = [
        { type: "text-start", id: "t1" },
        {
          type: "text-delta",
          id: "t1",
          delta:
            "```spec\n" +
            JSON.stringify({ op: "add", path: "/root", value: "main" }),
        },
        boundaryChunk,
      ];

      if (boundary !== "text-start") {
        input.push({ type: "text-start", id: "t2" });
      }
      input.push(
        { type: "text-delta", id: "t2", delta: "Plain prose.\n" },
        { type: "text-end", id: "t2" },
      );

      const chunks = await transformChunks(input);
      const specChunks = chunks.filter(
        (chunk) => chunk.type === SPEC_DATA_PART_TYPE,
      );
      const text = chunks
        .filter((chunk) => chunk.type === "text-delta")
        .map((chunk) => (chunk as { delta: string }).delta)
        .join("");

      expect(specChunks).toHaveLength(1);
      expect((specChunks[0] as { data: { type: string } }).data.type).toBe(
        "patch",
      );
      expect(text).toBe("Plain prose.\n");
    },
  );

  it("keeps an open fence across deltas within one block", async () => {
    const chunks = await transformChunks([
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "``" },
      { type: "text-delta", id: "t1", delta: "`spec\nHidden prose\n" },
      {
        type: "text-delta",
        id: "t1",
        delta: '{"op":"add","path":"/root",',
      },
      {
        type: "text-delta",
        id: "t1",
        delta: '"value":"main"}\n```\nDone.',
      },
      { type: "text-end", id: "t1" },
    ]);
    const specChunks = chunks.filter(
      (chunk) => chunk.type === SPEC_DATA_PART_TYPE,
    );
    const text = chunks
      .filter((chunk) => chunk.type === "text-delta")
      .map((chunk) => (chunk as { delta: string }).delta)
      .join("");

    expect(specChunks).toHaveLength(1);
    expect((specChunks[0] as { data: { type: string } }).data.type).toBe(
      "patch",
    );
    expect(text).toBe("Done.");
  });

  it("handles mixed text + heuristic patches in single stream", async () => {
    const input = [
      "Some text\n",
      '{"op":"add","path":"/root","value":"r"}\n',
      "More text\n",
    ].join("");

    const chunks = await transformText(input);
    const specChunks = chunks.filter((c) => c.type === SPEC_DATA_PART_TYPE);
    expect(specChunks.length).toBe(1);

    const textChunks = chunks.filter((c) => c.type === "text-delta");
    const text = textChunks.map((c) => (c as { delta: string }).delta).join("");
    expect(text).toContain("Some text");
    expect(text).toContain("More text");
  });

  it("non-text chunks pass through unchanged", async () => {
    const transform = createJsonRenderTransform();
    const writer = transform.writable.getWriter();
    const reader = transform.readable.getReader();

    const toolChunk = {
      type: "tool-call",
      toolCallId: "abc",
      toolName: "test",
    };

    const readPromise = reader.read();
    await writer.write(toolChunk as StreamChunk);
    await writer.close();

    const { value } = await readPromise;
    expect(value).toEqual(toolChunk);
  });

  it("flush behavior at end of stream", async () => {
    const transform = createJsonRenderTransform();
    const writer = transform.writable.getWriter();
    const reader = transform.readable.getReader();

    const chunks: StreamChunk[] = [];
    const readAll = (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
    })();

    // Write a text delta with no trailing newline
    await writer.write({ type: "text-start", id: "t1" });
    await writer.write({
      type: "text-delta",
      id: "t1",
      delta: '{"op":"add","path":"/root","value":"main"}',
    });
    await writer.write({ type: "text-end", id: "t1" });
    await writer.close();

    await readAll;

    // The buffered patch should be flushed on text-end
    const specChunks = chunks.filter((c) => c.type === SPEC_DATA_PART_TYPE);
    expect(specChunks.length).toBe(1);
  });

  // ===========================================================================
  // Text block splitting around spec data
  // ===========================================================================

  it("splits text blocks around spec data (text-start/text-end pairs)", async () => {
    const input = [
      "Some text\n",
      '{"op":"add","path":"/root","value":"r"}\n',
      "More text\n",
    ].join("");

    const chunks = await transformText(input);

    const textStarts = chunks.filter((c) => c.type === "text-start");
    const textEnds = chunks.filter((c) => c.type === "text-end");

    // There should be two text blocks: one before the patch and one after
    expect(textStarts.length).toBe(2);
    expect(textEnds.length).toBe(2);

    // Spec data should appear between the two text blocks
    const specChunks = chunks.filter((c) => c.type === SPEC_DATA_PART_TYPE);
    expect(specChunks.length).toBe(1);

    // Find the indices of the first text-end and the spec chunk
    const firstTextEndIdx = chunks.findIndex((c) => c.type === "text-end");
    const specIdx = chunks.findIndex((c) => c.type === SPEC_DATA_PART_TYPE);
    const secondTextStartIdx = chunks.findIndex(
      (c, i) => i > specIdx && c.type === "text-start",
    );
    expect(firstTextEndIdx).toBeLessThan(specIdx);
    expect(specIdx).toBeLessThan(secondTextStartIdx);
  });

  it("flush closes an open text block when stream ends without text-end", async () => {
    const transform = createJsonRenderTransform();
    const writer = transform.writable.getWriter();
    const reader = transform.readable.getReader();

    const chunks: StreamChunk[] = [];
    const readAll = (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
    })();

    // Write text-start + text-delta, then close WITHOUT text-end
    await writer.write({ type: "text-start", id: "t1" });
    await writer.write({
      type: "text-delta",
      id: "t1",
      delta: "Hello world\n",
    });
    await writer.close();

    await readAll;

    // The transform's flush should have emitted a text-end to close the block
    const textEnds = chunks.filter((c) => c.type === "text-end");
    expect(textEnds.length).toBe(1);

    // Text content should still be present
    const textChunks = chunks.filter((c) => c.type === "text-delta");
    const text = textChunks.map((c) => (c as { delta: string }).delta).join("");
    expect(text).toContain("Hello world");
  });

  it("consecutive patches do not produce empty text blocks", async () => {
    const input = [
      '{"op":"add","path":"/root","value":"r"}\n',
      '{"op":"add","path":"/elements/r","value":{"type":"Card","props":{},"children":[]}}\n',
    ].join("");

    const chunks = await transformText(input);

    const specChunks = chunks.filter((c) => c.type === SPEC_DATA_PART_TYPE);
    expect(specChunks.length).toBe(2);

    // There should be no text-start/text-end pairs between the two spec chunks
    // (the initial text-start from the upstream is forwarded, but no new empty ones)
    const textDeltas = chunks.filter((c) => c.type === "text-delta");
    const textContent = textDeltas
      .map((c) => (c as { delta: string }).delta)
      .join("")
      .trim();
    // No meaningful text content between the patches
    expect(textContent).toBe("");

    // Count text blocks: there should be at most 1 (the initial upstream one),
    // not extra empty ones inserted between patches
    const textStarts = chunks.filter((c) => c.type === "text-start");
    const textEnds = chunks.filter((c) => c.type === "text-end");
    expect(textStarts.length).toBeLessThanOrEqual(1);
    expect(textEnds.length).toBeLessThanOrEqual(1);
  });
});

// =============================================================================
// createMixedStreamParser - fence mode
// =============================================================================

describe("createMixedStreamParser - fence mode", () => {
  it("parses patches inside ```spec fence", () => {
    const patches: SpecStreamLine[] = [];
    const texts: string[] = [];
    const parser = createMixedStreamParser({
      onPatch: (p) => patches.push(p),
      onText: (t) => texts.push(t),
    });

    parser.push("Hello\n");
    parser.push("```spec\n");
    parser.push('{"op":"add","path":"/root","value":"main"}\n');
    parser.push("```\n");
    parser.push("Goodbye\n");
    parser.flush();

    expect(patches.length).toBe(1);
    expect(patches[0].op).toBe("add");
    expect(texts).toContain("Hello\n");
    expect(texts).toContain("Goodbye\n");
  });

  it("fence delimiters are not emitted as text or patches", () => {
    const patches: SpecStreamLine[] = [];
    const texts: string[] = [];
    const parser = createMixedStreamParser({
      onPatch: (p) => patches.push(p),
      onText: (t) => texts.push(t),
    });

    parser.push("```spec\n");
    parser.push('{"op":"add","path":"/root","value":"r"}\n');
    parser.push("```\n");
    parser.flush();

    expect(patches.length).toBe(1);
    expect(texts.length).toBe(0);
  });
});
