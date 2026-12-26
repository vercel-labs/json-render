import { describe, it, expect } from "vitest";
import {
  appendPointerSegment,
  escapePointerToken,
  formatJsonPointer,
  getByPath,
  parseArrayIndex,
  parseJsonPointer,
  setByPath,
  unescapePointerToken,
} from "./pointer";

const tokens = [
  "",
  "a",
  "/",
  "~",
  "~/",
  "~0",
  "~1",
  "a/b",
  "c~d",
  "~0/~1",
  "é😀",
];

describe("escapePointerToken", () => {
  it.each(tokens)("round-trips %j", (token) => {
    expect(unescapePointerToken(escapePointerToken(token))).toBe(token);
  });

  it("escapes `~` before `/`", () => {
    expect(escapePointerToken("~1")).toBe("~01");
    expect(escapePointerToken("a/b~c")).toBe("a~1b~0c");
  });

  it("leaves tokens without `~` or `/` alone", () => {
    expect(escapePointerToken("plain-único")).toBe("plain-único");
  });
});

describe("unescapePointerToken", () => {
  it("decodes `~1` before `~0`", () => {
    expect(unescapePointerToken("~01")).toBe("~1");
    expect(unescapePointerToken("~1")).toBe("/");
    expect(unescapePointerToken("~0")).toBe("~");
  });

  it("leaves a `~` that starts no escape sequence alone", () => {
    expect(unescapePointerToken("~2")).toBe("~2");
    expect(unescapePointerToken("tail~")).toBe("tail~");
  });
});

describe("parseJsonPointer", () => {
  it("splits a pointer into unescaped segments", () => {
    expect(parseJsonPointer("/a/b")).toEqual(["a", "b"]);
    expect(parseJsonPointer("/a~1b/c~0d")).toEqual(["a/b", "c~d"]);
  });

  it('keeps the single empty segment for `""` and `"/"`', () => {
    expect(parseJsonPointer("")).toEqual([""]);
    expect(parseJsonPointer("/")).toEqual([""]);
  });

  it("keeps an empty trailing segment", () => {
    expect(parseJsonPointer("/a/")).toEqual(["a", ""]);
    expect(parseJsonPointer("/a//b")).toEqual(["a", "", "b"]);
  });

  it("splits a pointer without a leading slash as written", () => {
    expect(parseJsonPointer("a/b")).toEqual(["a", "b"]);
  });
});

describe("formatJsonPointer", () => {
  it("escapes every segment", () => {
    expect(formatJsonPointer(["a/b"])).toBe("/a~1b");
    expect(formatJsonPointer(["c~d"])).toBe("/c~0d");
    expect(formatJsonPointer(["~0/~1"])).toBe("/~00~1~01");
  });

  it("formats an empty list as the whole document", () => {
    expect(formatJsonPointer([])).toBe("");
  });

  it("round-trips the segments it is given", () => {
    for (const segments of [["a", "b"], [""], ["a/b", "c~d"], ["é😀"]]) {
      expect(parseJsonPointer(formatJsonPointer(segments))).toEqual(segments);
    }
  });
});

describe("appendPointerSegment", () => {
  it("appends and escapes one raw key", () => {
    expect(appendPointerSegment("", "a")).toBe("/a");
    expect(appendPointerSegment("/a", "b")).toBe("/a/b");
    expect(appendPointerSegment("", "a/b")).toBe("/a~1b");
    expect(appendPointerSegment("/a", "c~d")).toBe("/a/c~0d");
    expect(appendPointerSegment("/a", "~0/~1")).toBe("/a/~00~1~01");
  });

  it('treats `""` as root and preserves `"/"` as an empty-key segment', () => {
    expect(appendPointerSegment("", "b")).toBe("/b");
    expect(appendPointerSegment("/", "b")).toBe("//b");
    expect(
      getByPath({ "": { b: 1 }, b: 9 }, appendPointerSegment("/", "b")),
    ).toBe(1);
  });

  it("appends a key that is itself empty", () => {
    expect(appendPointerSegment("", "")).toBe("/");
    expect(appendPointerSegment("/a", "")).toBe("/a/");
  });

  it("keeps keys holding `/` addressable through getByPath", () => {
    const state = { "a/b": 1, nested: { "c~d": 2 } };
    const flat = appendPointerSegment(
      appendPointerSegment("", "nested"),
      "c~d",
    );

    expect(getByPath(state, appendPointerSegment("", "a/b"))).toBe(1);
    expect(getByPath(state, flat)).toBe(2);
  });
});

describe("parseArrayIndex", () => {
  it.each([
    ["0", 0],
    ["1", 1],
    ["10", 10],
    [String(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER],
  ] as const)("accepts canonical index %j", (token, expected) => {
    expect(parseArrayIndex(token)).toBe(expected);
  });

  it.each(["01", "-", "-0", "1.5", "9007199254740992"])(
    "rejects %j",
    (token) => {
      expect(parseArrayIndex(token)).toBeUndefined();
    },
  );
});

describe("getByPath with escaped keys", () => {
  const state = {
    "a/b": 1,
    "c~d": 2,
    "~0/~1": 3,
    "": 4,
    list: [{ "k/l": 5 }],
  };

  it("reads keys containing `/` and `~` through their escaped pointer", () => {
    expect(getByPath(state, "/a~1b")).toBe(1);
    expect(getByPath(state, "/c~0d")).toBe(2);
    expect(getByPath(state, "/~00~1~01")).toBe(3);
    expect(getByPath(state, "/list/0/k~1l")).toBe(5);
  });

  it("does not treat an unescaped `/` inside a key as part of the key", () => {
    expect(getByPath(state, "/a/b")).toBeUndefined();
  });

  it('returns the whole document for `""` and `"/"`', () => {
    expect(getByPath(state, "")).toBe(state);
    expect(getByPath(state, "/")).toBe(state);
  });
});

describe("setByPath with escaped keys", () => {
  it("writes keys containing `/` and `~` verbatim", () => {
    const target: Record<string, unknown> = {};

    setByPath(target, "/a~1b", 1);
    setByPath(target, "/c~0d", 2);
    setByPath(target, "/~00~1~01", 3);

    expect(target).toEqual({ "a/b": 1, "c~d": 2, "~0/~1": 3 });
  });

  it("writes nested escaped keys and reads them back", () => {
    const target: Record<string, unknown> = {};

    setByPath(
      target,
      appendPointerSegment(appendPointerSegment("", "nested"), "x/y"),
      { "k~1l": 4 },
    );

    expect(target).toEqual({ nested: { "x/y": { "k~1l": 4 } } });
    expect(getByPath(target, "/nested/x~1y/k~01l")).toBe(4);
  });
});
