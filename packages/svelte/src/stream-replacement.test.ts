import { afterEach, expect, it, vi } from "vitest";
import { createChatUI, createUIStream } from "./streaming.svelte.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([
  ["createUIStream", createUIStream],
  ["createChatUI", createChatUI],
] as const)(
  "%s keeps a request started by onComplete active",
  async (_, createStream) => {
    let resolve!: (response: Response) => void;
    const next = new Promise<Response>((done) => {
      resolve = done;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(new Response("")).mockReturnValueOnce(next),
    );
    let second: Promise<void> | undefined;
    const stream = createStream({
      api: "/generate",
      onComplete() {
        second ??= stream.send("second");
      },
    });

    await stream.send("first");
    expect(second).toBeDefined();
    expect(stream.isStreaming).toBe(true);
    resolve(new Response(""));
    await second;
    expect(stream.isStreaming).toBe(false);
  },
);
