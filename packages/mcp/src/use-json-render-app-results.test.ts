// @vitest-environment jsdom

import type { CallToolResult } from "@modelcontextprotocol/client";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useJsonRenderApp } from "./use-json-render-app";

type AppSession = {
  ontoolresult?: (result: CallToolResult) => void;
  onerror?: (error: Error) => void;
};

const { sessions, callServerTool } = vi.hoisted(() => ({
  sessions: [] as AppSession[],
  callServerTool: vi.fn<() => Promise<CallToolResult>>(),
}));

vi.mock("@modelcontextprotocol/ext-apps", () => ({
  App: class implements AppSession {
    ontoolresult?: AppSession["ontoolresult"];
    onerror?: AppSession["onerror"];
    connect = async () => {};
    close = async () => {};
    callServerTool = callServerTool;

    constructor() {
      sessions.push(this);
    }
  },
}));

const spec = {
  root: "heading",
  elements: {
    heading: { type: "Text", props: { text: "Dashboard" }, children: [] },
  },
};

beforeEach(() => {
  sessions.length = 0;
  callServerTool.mockReset();
});

describe("MCP tool result formats", () => {
  it("renders a wrapped structured notification with a plain text summary", async () => {
    const { result } = renderHook(() => useJsonRenderApp());

    await act(async () => {
      sessions[0]?.ontoolresult?.({
        content: [{ type: "text", text: "Dashboard ready" }],
        structuredContent: { spec },
      });
    });

    expect(result.current.spec).toEqual(spec);
    expect(result.current.loading).toBe(false);
  });

  it("renders a direct structured result when calling a server tool", async () => {
    callServerTool.mockResolvedValue({ content: [], structuredContent: spec });
    const { result } = renderHook(() => useJsonRenderApp());

    await act(async () => {
      await result.current.callServerTool("refresh-dashboard");
    });

    expect(callServerTool).toHaveBeenCalledWith({
      name: "refresh-dashboard",
      arguments: {},
    });
    expect(result.current.spec).toEqual(spec);
    expect(result.current.loading).toBe(false);
  });

  it("keeps using existing JSON text when structured metadata is unrelated", async () => {
    const { result } = renderHook(() => useJsonRenderApp());

    await act(async () => {
      sessions[0]?.ontoolresult?.({
        content: [{ type: "text", text: JSON.stringify({ spec }) }],
        structuredContent: { spec: { rows: 3 } },
      });
    });

    expect(result.current.spec).toEqual(spec);
    expect(result.current.loading).toBe(false);
  });

  it("prefers the existing text spec when both formats contain a spec", async () => {
    const { result } = renderHook(() => useJsonRenderApp());

    await act(async () => {
      sessions[0]?.ontoolresult?.({
        content: [{ type: "text", text: JSON.stringify(spec) }],
        structuredContent: { ...spec, state: { refreshed: true } },
      });
    });

    expect(result.current.spec).toEqual(spec);
  });

  it("prefers a structured spec over non-UI JSON in the text block", async () => {
    const { result } = renderHook(() => useJsonRenderApp());

    await act(async () => {
      sessions[0]?.ontoolresult?.({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              root: "workspace",
              elements: { workspace: { kind: "directory" } },
            }),
          },
        ],
        structuredContent: { spec },
      });
    });

    expect(result.current.spec).toEqual(spec);
    expect(result.current.loading).toBe(false);
  });

  it("ignores non-UI JSON in the text block without structured content", async () => {
    const { result } = renderHook(() => useJsonRenderApp());

    await act(async () => {
      sessions[0]?.ontoolresult?.({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              root: "workspace",
              elements: { workspace: { kind: "directory" } },
            }),
          },
        ],
      });
    });

    expect(result.current.spec).toBeNull();
  });

  it("keeps the current spec when a failed tool returns structured data", async () => {
    const { result } = renderHook(() => useJsonRenderApp());
    await act(async () => {
      sessions[0]?.ontoolresult?.({
        content: [{ type: "text", text: JSON.stringify(spec) }],
      });
    });

    callServerTool.mockResolvedValue({
      isError: true,
      content: [{ type: "text", text: "Refresh failed" }],
      structuredContent: { spec: { ...spec, state: { failed: true } } },
    });
    await act(async () => {
      await result.current.callServerTool("refresh-dashboard");
    });

    expect(result.current.spec).toEqual(spec);
    expect(result.current.loading).toBe(false);
  });

  const fire = (result: CallToolResult) =>
    act(async () => sessions[0]?.ontoolresult?.(result));

  it("keeps the spec when an error result has a text JSON spec", async () => {
    const { result } = renderHook(() => useJsonRenderApp());
    await fire({ content: [{ type: "text", text: JSON.stringify(spec) }] });
    await fire({
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({ ...spec, state: { error: true } }),
        },
      ],
    });
    expect([result.current.spec, result.current.loading]).toEqual([
      spec,
      false,
    ]);
  });

  it("surfaces host transport errors and clears them on the next tool result", async () => {
    const { result } = renderHook(() => useJsonRenderApp());
    await act(async () =>
      sessions[0]?.onerror?.(new Error("bad notification")),
    );
    expect([
      result.current.loading,
      result.current.connected,
      result.current.error?.message,
    ]).toEqual([false, true, "bad notification"]);
    await fire({ content: [], structuredContent: { spec } });
    expect([result.current.error, result.current.spec]).toEqual([null, spec]);
    const updated = { ...spec, state: { updated: true } };
    let resolve: (r: CallToolResult) => void = () => {};
    let pending = Promise.resolve();
    callServerTool.mockReturnValue(
      new Promise<CallToolResult>((r) => (resolve = r)),
    );
    await act(async () => {
      pending = result.current.callServerTool("refresh-dashboard");
    });
    await act(async () =>
      sessions[0]?.onerror?.(new Error("bad notification")),
    );
    await act(async () => {
      resolve({ content: [], structuredContent: { spec: updated } });
      await pending;
    });
    expect([
      result.current.error,
      result.current.loading,
      result.current.spec,
    ]).toEqual([null, false, updated]);
  });

  it("ignores structured data whose elements are not UI components", async () => {
    const { result } = renderHook(() => useJsonRenderApp());
    await act(async () => {
      sessions[0]?.ontoolresult?.({
        content: [],
        structuredContent: {
          root: "workspace",
          elements: { workspace: { kind: "directory" } },
        },
      });
    });

    expect(result.current.spec).toBeNull();
  });
});
