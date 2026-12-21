import { describe, expect, it, vi } from "vitest";
import { createDirectiveRegistry, defineDirective } from "./directives";
import { resolveElementProps } from "./props";
import { collectStatePaths, createStateObserver } from "./state-observer";
import { createStateStore } from "./state-store";
import { evaluateVisibility } from "./visibility";
import { z } from "zod";

const ELEMENTS = [
  { props: { value: { $bindState: "form/a~1b" } } },
  { props: { done: { $bindItem: "done" }, all: { $bindItem: "" } } },
  {
    props: {
      text: { $template: "${/user/name} has ${count} of ${/todos/1/title}" },
    },
  },
  { props: { all: { $state: "/" } } },
  { props: { size: { $state: "/todos/length" } } },
  {
    props: {
      tone: {
        $cond: { $state: "/count", gt: { $state: "/user/limit" } },
        $then: { $state: "/todos/0/title" },
      },
    },
  },
  { props: { sum: { $computed: "size", args: {} } } },
  {
    props: { text: "static" },
    visible: { $or: [{ $state: "/user/name" }, { $state: "/count", eq: 2 }] },
  },
];

const WRITES: Array<[string, unknown]> = [
  ["/user/name", "Ada"],
  ["/user", { limit: 1 }],
  ["/count", 2],
  ["/form/a~1b", "typed"],
  ["/form", undefined],
  ["/todos/0/done", true],
  ["/todos/1", { title: "second" }],
  ["/todos/-", { title: "last", done: true }],
  ["/todos", []],
  ["/todos", { length: 0 }],
];

describe("createStateObserver", () => {
  it("resolves every element as if it read the live state after each write", () => {
    const store = createStateStore({ user: { name: "A" }, todos: [{}] });
    const observer = createStateObserver(store);
    const resolve = (index: number, stateModel: Record<string, unknown>) => {
      const { props, visible } = ELEMENTS[index]!;
      const functions = { size: () => JSON.stringify(stateModel).length };
      const context = { stateModel, repeatBasePath: "/todos/0", functions };
      return [
        resolveElementProps(props, context),
        evaluateVisibility(visible, context),
      ];
    };
    const observed = ELEMENTS.map((element) => {
      const observation = observer.observe(
        collectStatePaths(element, { repeatBasePath: "/todos/0" }),
      );
      const seen = { state: observation.getSnapshot() };
      observation.subscribe(() => (seen.state = observation.getSnapshot()));
      return seen;
    });

    for (let step = 0; step < 600; step++) {
      const [path, value] =
        WRITES[(step * 5 + Math.floor(step / 13)) % WRITES.length]!;
      store.set(path, value);
      if (step % 5 === 0) store.set("/user", { name: `U${step}`, limit: 2 });
      ELEMENTS.forEach((_, index) => {
        expect(resolve(index, observed[index]!.state)).toEqual(
          resolve(index, store.getSnapshot()),
        );
      });
    }
  });

  it("notifies only the readers of a changed path, once per update", () => {
    const store = createStateStore({ a: { x: 1, y: 1 }, b: 1 });
    const observer = createStateObserver(store);
    const [x, both] = [vi.fn(), vi.fn()];
    const stop = observer.observe(["/a/x"]).subscribe(x);
    observer.observe(["/a/y", "/b"]).subscribe(both);

    store.update({ "/a/y": 2, "/b": 2 });
    expect(x).not.toHaveBeenCalled();
    expect(both).toHaveBeenCalledTimes(1);

    store.set("/a", { x: 3, y: 2 });
    expect(x).toHaveBeenCalledTimes(1);
    stop();
    store.set("/a/x", 4);
    expect(x).toHaveBeenCalledTimes(1);
  });
});

describe("collectStatePaths", () => {
  it("treats custom directives as reading all of the state", () => {
    const directive = defineDirective({
      name: "$total",
      schema: z.object({ $total: z.string() }),
      resolve: () => 0,
    });
    const directives = createDirectiveRegistry([directive]);
    const props = { a: { $state: "/a" }, b: { $total: "cart" } };
    expect(collectStatePaths(props, { directives })).toEqual([""]);
    expect(collectStatePaths(props)).toEqual(["/a"]);
  });
});
