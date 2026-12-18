import { describe, it, expect, vi, afterEach } from "vitest";
import {
  renderHook,
  act,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useChatUI, type UseChatUIReturn } from "./hooks";
import {
  JSONUIProvider,
  Renderer,
  type ComponentRenderProps,
} from "./renderer";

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

/** A response whose body the test writes one chunk at a time. */
function controlledStream() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController;
    },
  });
  return {
    response: new Response(body, { status: 200 }),
    write: (text: string) => controller.enqueue(encoder.encode(text)),
    close: () => controller.close(),
  };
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

function Stack({ children }: ComponentRenderProps) {
  return <div data-testid="stack">{children}</div>;
}

function Row({ element }: ComponentRenderProps<{ text: unknown }>) {
  return <span data-testid="row">{String(element.props.text)}</span>;
}

const listRegistry = { Stack, Row };

const LIST_HEAD = [
  {
    op: "add",
    path: "/elements/list",
    value: {
      type: "Stack",
      props: {},
      repeat: { statePath: "/items", key: "id" },
      children: ["row"],
    },
  },
  {
    op: "add",
    path: "/elements/row",
    value: { type: "Row", props: { text: { $item: "title" } } },
  },
  { op: "add", path: "/state/items", value: [] },
  { op: "replace", path: "/root", value: "list" },
]
  .map((patch) => JSON.stringify(patch))
  .join("\n");

function itemPatch(id: string, title: string): string {
  return JSON.stringify({
    op: "add",
    path: "/state/items/-",
    value: { id, title },
  });
}

function StreamedList({ chat }: { chat: UseChatUIReturn }) {
  const spec = chat.messages.find((message) => message.spec)?.spec;
  if (!spec) return <div data-testid="empty" />;
  return (
    <JSONUIProvider registry={listRegistry} initialState={spec.state ?? {}}>
      <Renderer spec={spec} registry={listRegistry} />
    </JSONUIProvider>
  );
}

function ChatView({ holder }: { holder: { chat?: UseChatUIReturn } }) {
  const chat = useChatUI({ api: "/api/chat" });
  holder.chat = chat;
  return <StreamedList chat={chat} />;
}

function renderedRows(): (string | null)[] {
  return screen.queryAllByTestId("row").map((node) => node.textContent);
}

describe("useChatUI streaming a repeated list", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders each item as the /state/items/- patches arrive", async () => {
    const link = controlledStream();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => link.response),
    );

    const holder: { chat?: UseChatUIReturn } = {};
    render(<ChatView holder={holder} />);

    let sending!: Promise<void>;
    await act(async () => {
      sending = holder.chat!.send("Build a list");
    });

    await act(async () => {
      link.write(`${LIST_HEAD}\n`);
    });
    await waitFor(() => expect(screen.getByTestId("stack")).toBeTruthy());
    expect(renderedRows()).toEqual([]);

    await act(async () => {
      link.write(`${itemPatch("1", "First")}\n`);
    });
    await waitFor(() => expect(renderedRows()).toEqual(["First"]));

    await act(async () => {
      link.write(`${itemPatch("2", "Second")}\n`);
    });
    await waitFor(() => expect(renderedRows()).toEqual(["First", "Second"]));

    await act(async () => {
      link.close();
      await sending;
    });
    expect(renderedRows()).toEqual(["First", "Second"]);
  });
});
