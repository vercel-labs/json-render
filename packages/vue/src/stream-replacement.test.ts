import { mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { useChatUI, useUIStream } from "./hooks";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([
  ["useUIStream", useUIStream],
  ["useChatUI", useChatUI],
] as const)(
  "%s ignores an error body from a replaced request",
  async (_, useStream) => {
    const onError = vi.fn();
    let stream!: ReturnType<typeof useStream>;
    const wrapper = mount({
      setup() {
        stream = useStream({ api: "/generate", onError });
        return () => null;
      },
    });
    let finish!: () => void;
    const failure = new Response(
      new ReadableStream({
        start(controller) {
          finish = () => controller.close();
        },
      }),
      { status: 500 },
    );
    const json = vi.spyOn(failure, "json");
    let resolve!: (response: Response) => void;
    const next = new Promise<Response>((done) => {
      resolve = done;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(failure).mockReturnValueOnce(next),
    );
    try {
      const first = stream.send("first");
      await vi.waitFor(() => expect(json).toHaveBeenCalled());
      const second = stream.send("second");
      finish();
      await first;
      expect(stream.isStreaming.value).toBe(true);
      expect(stream.error.value).toBeNull();
      expect(onError).not.toHaveBeenCalled();

      resolve(new Response(""));
      await second;
      expect(stream.isStreaming.value).toBe(false);
    } finally {
      wrapper.unmount();
    }
  },
);
