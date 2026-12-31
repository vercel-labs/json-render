import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useUIStream } from "./hooks";

function pendingResponse(status = 200) {
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        body = controller;
      },
    }),
    { status },
  );
  return {
    response,
    finish(text: string) {
      body.enqueue(new TextEncoder().encode(text));
      body.close();
    },
  };
}

const patch = (root: string) =>
  JSON.stringify({ op: "add", path: "/root", value: root });

describe("useUIStream request replacement", () => {
  it.each([200, 500])("ignores a late HTTP %i body", async (status) => {
    const previous = pendingResponse(status);
    const next = pendingResponse();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(previous.response)
      .mockResolvedValueOnce(next.response);
    const onComplete = vi.fn();
    const onError = vi.fn();
    const { result } = renderHook(() =>
      useUIStream({ api: "/generate", fetch, onComplete, onError }),
    );

    let first!: Promise<void>;
    await act(async () => {
      first = result.current.send("first");
    });
    expect(previous.response.bodyUsed).toBe(true);

    let second!: Promise<void>;
    await act(async () => {
      second = result.current.send("second");
      previous.finish(status === 200 ? patch("old") + "\n" : "Server error");
      await first;
    });

    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(result.current.isStreaming).toBe(true);
    expect(result.current.spec?.root).toBe("");
    expect(result.current.rawLines).toEqual([]);
    expect(result.current.error).toBeNull();
    expect(onComplete).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();

    await act(async () => {
      next.finish(patch("new"));
      await second;
    });
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.spec?.root).toBe("new");
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("keeps a stream started by onComplete active until stopped", async () => {
    const next = pendingResponse();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(patch("first")))
      .mockResolvedValueOnce(next.response);
    let second!: Promise<void>;
    const onComplete = vi.fn().mockImplementationOnce(() => {
      second = result.current.send("second");
    });
    const { result } = renderHook(() =>
      useUIStream({ api: "/generate", fetch, onComplete }),
    );

    await act(() => result.current.send("first"));
    expect(result.current.isStreaming).toBe(true);

    await act(async () => {
      result.current.stop();
      next.finish(patch("stopped"));
      await second;
    });
    expect(fetch.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.rawLines).toEqual([]);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("does not retry a malformed stream replaced during reader cancellation", async () => {
    let finishCancel!: () => void;
    const malformed = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{broken\n"));
      },
      cancel() {
        return new Promise<void>((resolve) => {
          finishCancel = resolve;
        });
      },
    });
    const next = pendingResponse();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(malformed))
      .mockResolvedValueOnce(next.response)
      .mockResolvedValueOnce(new Response(""));
    const { result } = renderHook(() =>
      useUIStream({ api: "/generate", fetch, validate: true }),
    );
    let first!: Promise<void>;
    await act(async () => {
      first = result.current.send("first");
    });
    let second!: Promise<void>;
    await act(async () => {
      second = result.current.send("second");
      finishCancel();
      await first;
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.current.isStreaming).toBe(true);
    await act(async () => {
      next.finish("{broken\n");
      await second;
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls[2]?.[1]?.signal).toBe(
      fetch.mock.calls[1]?.[1]?.signal,
    );
    expect(result.current.error).toBeNull();
  });
});
