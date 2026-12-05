import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useChatUI } from "./hooks";

/** Serve `chunks` as the body of a streaming HTTP response. */
function streamResponse(chunks: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });

  return new Response(body, { status: 200 });
}

describe("useChatUI streaming", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps one blank line in the streamed prose", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => streamResponse(["First\n\n", "Second\n"])),
    );

    const { result } = renderHook(() => useChatUI({ api: "/api/chat" }));

    await act(async () => {
      await result.current.send("hi");
    });

    const assistant = result.current.messages.at(-1);
    expect(assistant?.role).toBe("assistant");
    expect(assistant?.text).toBe("First\n\nSecond\n");
    expect(assistant?.text).not.toContain("\n\n\n");
  });

  it("keeps the prose around a spec patch", async () => {
    const patch = '{"op":"add","path":"/root","value":"report"}';
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        streamResponse([
          `Here you go.\n\n\`\`\`spec\n${patch}\n\`\`\`\n\nDone.`,
        ]),
      ),
    );

    const { result } = renderHook(() => useChatUI({ api: "/api/chat" }));

    await act(async () => {
      await result.current.send("hi");
    });

    const assistant = result.current.messages.at(-1);
    expect(assistant?.text).toBe("Here you go.\n\n\nDone.");
    expect(assistant?.spec?.root).toBe("report");
  });
});
