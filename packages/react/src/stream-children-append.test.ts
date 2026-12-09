import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useChatUI, useUIStream } from "./hooks";

const lines = [
  {
    op: "add",
    path: "/elements/main",
    value: { type: "Stack", props: {}, children: [] },
  },
  {
    op: "add",
    path: "/elements/first",
    value: { type: "Text", props: { text: "First" } },
  },
  { op: "add", path: "/elements/main/children/-", value: "first" },
  {
    op: "add",
    path: "/elements/second",
    value: { type: "Text", props: { text: "Second" } },
  },
  { op: "add", path: "/elements/main/children/-", value: "second" },
  { op: "replace", path: "/root", value: "main" },
]
  .map((line) => JSON.stringify(line))
  .join("\n");

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useUIStream children append", () => {
  it("appends streamed children with the - token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(lines)),
    );
    const { result } = renderHook(() => useUIStream({ api: "/generate" }));

    await act(async () => {
      await result.current.send("Build a stack");
    });

    expect(result.current.spec?.root).toBe("main");
    expect(result.current.spec?.elements.main?.children).toEqual([
      "first",
      "second",
    ]);
  });
});

describe("useChatUI children append", () => {
  it("appends streamed children with the - token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(lines)),
    );
    const { result } = renderHook(() => useChatUI({ api: "/generate" }));

    await act(async () => {
      await result.current.send("Build a stack");
    });

    const spec = result.current.messages.find((message) => message.spec)?.spec;
    expect(spec?.root).toBe("main");
    expect(spec?.elements.main?.children).toEqual(["first", "second"]);
  });
});
