import { createRoot } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { useChatUI, useUIStream } from "./hooks";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([
  ["useUIStream", useUIStream],
  ["useChatUI", useChatUI],
] as const)(
  "%s stays active when the previous fetch aborts",
  async (_, useStream) => {
    const { stream, dispose } = createRoot((dispose) => ({
      stream: useStream({ api: "/generate" }),
      dispose,
    }));
    let resolve!: (response: Response) => void;
    const next = new Promise<Response>((done) => {
      resolve = done;
    });
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementationOnce(
        (_, init) =>
          new Promise((_, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(init.signal?.reason),
            );
          }),
      )
      .mockReturnValueOnce(next);
    vi.stubGlobal("fetch", fetch);
    try {
      const first = stream.send("first");
      const second = stream.send("second");
      await first;
      expect(stream.isStreaming).toBe(true);
      expect(stream.error).toBeNull();

      resolve(new Response(""));
      await second;
      expect(stream.isStreaming).toBe(false);
    } finally {
      dispose();
    }
  },
);
