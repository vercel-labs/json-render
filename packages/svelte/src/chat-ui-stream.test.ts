import { afterEach, describe, expect, it, vi } from "vitest";
import { createChatUI } from "./streaming.svelte.js";

/** Serve one spec patch, then fail like a dropped connection. */
function brokenStream(): Response {
  let sent = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) {
          controller.error(new Error("connection lost"));
          return;
        }
        sent = true;
        controller.enqueue(
          new TextEncoder().encode(
            '{"op":"add","path":"/root","value":"report"}\n',
          ),
        );
      },
    }),
  );
}

describe("createChatUI stream errors", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps a partly streamed spec when the stream fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(brokenStream()));
    const chat = createChatUI({ api: "/api/chat" });
    await chat.send("hi");

    expect(chat.error?.message).toBe("connection lost");
    expect(chat.messages.at(-1)?.role).toBe("assistant");
    expect(chat.messages.at(-1)?.spec?.root).toBe("report");
  });

  it("removes the assistant message when nothing was streamed", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const chat = createChatUI({ api: "/api/chat" });
    await chat.send("hi");

    expect(chat.messages.map((m) => m.role)).toEqual(["user"]);
  });
});
