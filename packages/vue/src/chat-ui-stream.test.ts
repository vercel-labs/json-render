import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { defineComponent, h } from "vue";
import { useChatUI } from "./hooks";

/** Mount a component and return its `useChatUI` result. */
function mountChat() {
  let chat!: ReturnType<typeof useChatUI>;
  mount(
    defineComponent({
      setup() {
        chat = useChatUI({ api: "/api/chat" });
        return () => h("div");
      },
    }),
  );
  return chat;
}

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

describe("useChatUI stream errors", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps a partly streamed spec when the stream fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(brokenStream()));
    const chat = mountChat();
    await chat.send("hi");

    expect(chat.error.value?.message).toBe("connection lost");
    expect(chat.messages.value.at(-1)?.role).toBe("assistant");
    expect(chat.messages.value.at(-1)?.spec?.root).toBe("report");
  });

  it("removes the assistant message when nothing was streamed", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const chat = mountChat();
    await chat.send("hi");

    expect(chat.messages.value.map((m) => m.role)).toEqual(["user"]);
  });
});
