import { describe, it, expect, vi } from "vitest";
import {
  createStateStore,
  createStoreAdapter,
  flattenToPointers,
  immutableSetByPath,
} from "./state-store";

describe("createStateStore", () => {
  it("creates a store with initial state", () => {
    const store = createStateStore({ name: "test" });
    expect(store.getSnapshot()).toEqual({ name: "test" });
    expect(store.get("/name")).toBe("test");
  });

  it("set notifies subscribers", () => {
    const store = createStateStore({});
    const listener = vi.fn();
    store.subscribe(listener);

    store.set("/x", 1);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get("/x")).toBe(1);
  });

  it("set skips notification when value is unchanged", () => {
    const store = createStateStore({ x: 1 });
    const listener = vi.fn();
    store.subscribe(listener);

    store.set("/x", 1);

    expect(listener).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toEqual({ x: 1 });
  });

  it("update notifies subscribers once", () => {
    const store = createStateStore({});
    const listener = vi.fn();
    store.subscribe(listener);

    store.update({ "/a": 1, "/b": 2 });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get("/a")).toBe(1);
    expect(store.get("/b")).toBe(2);
  });

  it("update skips notification when no values changed", () => {
    const store = createStateStore({ a: 1, b: 2 });
    const listener = vi.fn();
    store.subscribe(listener);

    store.update({ "/a": 1, "/b": 2 });

    expect(listener).not.toHaveBeenCalled();
  });

  it("unsubscribe stops notifications", () => {
    const store = createStateStore({});
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.set("/x", 1);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    store.set("/x", 2);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("getSnapshot returns a new reference after mutation", () => {
    const store = createStateStore({ x: 1 });
    const snap1 = store.getSnapshot();

    store.set("/x", 2);
    const snap2 = store.getSnapshot();

    expect(snap1).not.toBe(snap2);
    expect(snap2.x).toBe(2);
  });

  it("getSnapshot returns same reference when set is a no-op", () => {
    const store = createStateStore({ x: 1 });
    const snap1 = store.getSnapshot();

    store.set("/x", 1);
    const snap2 = store.getSnapshot();

    expect(snap1).toBe(snap2);
  });

  it("set on nested path does not mutate previous snapshot", () => {
    const store = createStateStore({ user: { name: "Alice", age: 30 } });
    const snap1 = store.getSnapshot();

    store.set("/user/name", "Bob");
    const snap2 = store.getSnapshot();

    expect(snap1.user).toEqual({ name: "Alice", age: 30 });
    expect((snap2.user as Record<string, unknown>).name).toBe("Bob");
    expect(snap1.user).not.toBe(snap2.user);
  });

  it("update on nested paths does not mutate previous snapshot", () => {
    const store = createStateStore({
      user: { name: "Alice" },
      meta: { version: 1 },
    });
    const snap1 = store.getSnapshot();

    store.update({ "/user/name": "Bob", "/meta/version": 2 });
    const snap2 = store.getSnapshot();

    expect((snap1.user as Record<string, unknown>).name).toBe("Alice");
    expect((snap1.meta as Record<string, unknown>).version).toBe(1);
    expect((snap2.user as Record<string, unknown>).name).toBe("Bob");
    expect((snap2.meta as Record<string, unknown>).version).toBe(2);
  });

  it("set preserves structural sharing for untouched branches", () => {
    const store = createStateStore({
      a: { x: 1 },
      b: { y: 2 },
    });
    const snap1 = store.getSnapshot();

    store.set("/a/x", 99);
    const snap2 = store.getSnapshot();

    expect(snap2.b).toBe(snap1.b);
    expect(snap2.a).not.toBe(snap1.a);
  });

  it("getServerSnapshot returns the same state as getSnapshot", () => {
    const store = createStateStore({ x: 1 });
    expect(store.getServerSnapshot!()).toBe(store.getSnapshot());

    store.set("/x", 2);
    expect(store.getServerSnapshot!()).toBe(store.getSnapshot());
  });
});

describe("state-store array paths", () => {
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

  it.each(malformedArrayIndexes)("get ignores malformed index %j", (token) => {
    const store = createStateStore({ items: ["a", "b", "c"] });
    expect(store.get(`/items/${token}`)).toBeUndefined();
  });

  it("get ignores the append token and numeric-looking array properties", () => {
    const items: unknown[] = ["a", "b"];
    (items as unknown as Record<string, unknown>)["01"] = "hidden";
    const store = createStateStore({ items });

    expect(store.get("/items/-")).toBeUndefined();
    expect(store.get("/items/01")).toBeUndefined();
  });

  it.each(malformedArrayIndexes)("set ignores malformed index %j", (token) => {
    const store = createStateStore({ items: ["a", "b", "c"] });
    const before = store.getSnapshot();

    store.set(`/items/${token}`, "x");

    expect(store.getSnapshot()).toBe(before);
    expect(store.getSnapshot().items).toEqual(["a", "b", "c"]);
  });

  it.each(malformedArrayIndexes)(
    "update ignores malformed index %j",
    (token) => {
      const store = createStateStore({ items: ["a", "b", "c"] });
      const before = store.getSnapshot();

      store.update({ [`/items/${token}`]: "x" });

      expect(store.getSnapshot()).toBe(before);
      expect(store.getSnapshot().items).toEqual(["a", "b", "c"]);
    },
  );

  it("set ignores the append token and does not disturb nested values", () => {
    const store = createStateStore({ items: [{ value: "a" }, { value: "b" }] });
    const before = store.getSnapshot();

    store.set("/items/-", { value: "c" });
    store.set("/items/01/value", "changed");
    store.set("/items/1foo/value", "changed");

    expect(store.getSnapshot()).toBe(before);
  });

  it("set writes canonical indexes including multi-digit indexes", () => {
    const items = Array.from({ length: 11 }, (_, index) => index);
    const store = createStateStore({ items });

    store.set("/items/0", "zero");
    store.set("/items/10", "ten");

    expect(store.getSnapshot().items).toEqual([
      "zero",
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      8,
      9,
      "ten",
    ]);
  });

  it("update writes canonical indexes", () => {
    const store = createStateStore({ items: ["a", "b", "c"] });

    store.update({ "/items/0": "A", "/items/2": "C" });

    expect(store.getSnapshot().items).toEqual(["A", "b", "C"]);
  });

  it("keeps object member names unrestricted", () => {
    const store = createStateStore({
      obj: { "01": "one", "1.5": "fraction" },
    });

    expect(store.get("/obj/01")).toBe("one");
    expect(store.get("/obj/1.5")).toBe("fraction");

    store.set("/obj/01", "updated");
    store.set("/obj/ 1", "spaced");

    expect(store.getSnapshot().obj).toEqual({
      "01": "updated",
      "1.5": "fraction",
      " 1": "spaced",
    });
  });

  describe("immutableSetByPath", () => {
    const root = { items: ["a", "b", "c"] };

    it.each(malformedArrayIndexes)(
      "returns the original root for malformed index %j",
      (token) => {
        expect(immutableSetByPath(root, `/items/${token}`, "x")).toBe(root);
      },
    );

    it("returns the original root for the append token", () => {
      expect(immutableSetByPath(root, "/items/-", "x")).toBe(root);
    });

    it("sets canonical indexes without mutating the input", () => {
      const next = immutableSetByPath(root, "/items/1", "B");

      expect(next).not.toBe(root);
      expect(next.items).toEqual(["a", "B", "c"]);
      expect(root.items).toEqual(["a", "b", "c"]);
    });

    it("creates arrays only for canonical indexes", () => {
      expect(immutableSetByPath({}, "/items/0", "a")).toEqual({
        items: ["a"],
      });
      expect(immutableSetByPath({}, "/items/01", "a")).toEqual({
        items: { "01": "a" },
      });
    });

    it("never writes to Object.prototype", () => {
      const target = {};
      expect(immutableSetByPath(target, "/__proto__/polluted", true)).toBe(
        target,
      );
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });
  });
});

describe("rejected array index writes are no-ops", () => {
  const rejectedPaths = ["/items/01", "/items/1foo", "/items/-"];

  describe("createStateStore", () => {
    it.each(rejectedPaths)("set(%s) does not notify subscribers", (path) => {
      const store = createStateStore({ items: ["a", "b", "c"] });
      const listener = vi.fn();
      store.subscribe(listener);
      const before = store.getSnapshot();

      store.set(path, "x");

      expect(listener).not.toHaveBeenCalled();
      expect(store.getSnapshot()).toBe(before);
    });

    it.each(rejectedPaths)("update(%s) does not notify subscribers", (path) => {
      const store = createStateStore({ items: ["a", "b", "c"] });
      const listener = vi.fn();
      store.subscribe(listener);
      const before = store.getSnapshot();

      store.update({ [path]: "x" });

      expect(listener).not.toHaveBeenCalled();
      expect(store.getSnapshot()).toBe(before);
    });

    it("notifies once when a rejected path is batched with an accepted one", () => {
      const store = createStateStore({ items: ["a", "b", "c"] });
      const listener = vi.fn();
      store.subscribe(listener);

      store.update({ "/items/01": "x", "/items/1": "B" });

      expect(listener).toHaveBeenCalledTimes(1);
      expect(store.getSnapshot().items).toEqual(["a", "B", "c"]);
    });
  });

  describe("createStoreAdapter", () => {
    function createAdapter() {
      let snapshot: { items: string[] } = { items: ["a", "b", "c"] };
      const setSnapshot = vi.fn((next: typeof snapshot) => {
        snapshot = next;
      });
      const adapter = createStoreAdapter({
        getSnapshot: () => snapshot,
        setSnapshot,
        subscribe: () => () => {},
      });
      return { adapter, setSnapshot };
    }

    it.each(rejectedPaths)("set(%s) does not call setSnapshot", (path) => {
      const { adapter, setSnapshot } = createAdapter();
      const before = adapter.getSnapshot();

      adapter.set(path, "x");

      expect(setSnapshot).not.toHaveBeenCalled();
      expect(adapter.getSnapshot()).toBe(before);
    });

    it.each(rejectedPaths)("update(%s) does not call setSnapshot", (path) => {
      const { adapter, setSnapshot } = createAdapter();
      const before = adapter.getSnapshot();

      adapter.update({ [path]: "x" });

      expect(setSnapshot).not.toHaveBeenCalled();
      expect(adapter.getSnapshot()).toBe(before);
    });

    it("writes accepted paths through setSnapshot", () => {
      const { adapter, setSnapshot } = createAdapter();

      adapter.set("/items/1", "B");
      expect(setSnapshot).toHaveBeenCalledTimes(1);
      expect(adapter.getSnapshot().items).toEqual(["a", "B", "c"]);

      adapter.update({ "/items/0": "A", "/items/2": "C" });
      expect(setSnapshot).toHaveBeenCalledTimes(2);
      expect(adapter.getSnapshot().items).toEqual(["A", "B", "C"]);
    });
  });
});

describe("flattenToPointers", () => {
  it("flattens top-level keys", () => {
    expect(flattenToPointers({ a: 1, b: "hello" })).toEqual({
      "/a": 1,
      "/b": "hello",
    });
  });

  it("flattens nested plain objects", () => {
    expect(flattenToPointers({ user: { name: "Alice", age: 30 } })).toEqual({
      "/user/name": "Alice",
      "/user/age": 30,
    });
  });

  it("preserves arrays as leaf values", () => {
    expect(flattenToPointers({ items: [1, 2, 3] })).toEqual({
      "/items": [1, 2, 3],
    });
  });

  it("preserves null as a leaf value", () => {
    expect(flattenToPointers({ x: null })).toEqual({ "/x": null });
  });

  it("handles deeply nested objects", () => {
    expect(flattenToPointers({ a: { b: { c: 42 } } })).toEqual({
      "/a/b/c": 42,
    });
  });

  it("returns empty object for empty input", () => {
    expect(flattenToPointers({})).toEqual({});
  });

  it("handles mixed nesting", () => {
    expect(
      flattenToPointers({
        count: 1,
        user: { name: "Alice" },
        tags: ["a", "b"],
      }),
    ).toEqual({
      "/count": 1,
      "/user/name": "Alice",
      "/tags": ["a", "b"],
    });
  });

  it("stops recursion on circular references via seen set", () => {
    const obj: Record<string, unknown> = { name: "root" };
    obj.self = obj;

    const result = flattenToPointers(obj);

    expect(result["/name"]).toBe("root");
    expect(result["/self/name"]).toBe("root");
    expect(result["/self/self"]).toBe(obj);
  });

  it("caps recursion at depth limit", () => {
    let current: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 25; i++) {
      current = { nested: current };
    }

    const result = flattenToPointers(current);

    const keys = Object.keys(result);
    expect(keys.length).toBe(1);
    const key = keys[0]!;
    expect(key.split("/").length).toBeLessThanOrEqual(22);
  });
});
