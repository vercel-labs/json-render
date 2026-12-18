import type { Spec, JsonPatch } from "@json-render/core";
import {
  createMixedStreamParser,
  createSpecStreamCompiler,
} from "@json-render/core";

/**
 * Token usage metadata from AI generation
 */
export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/**
 * UI Stream state
 */
export interface UIStreamState {
  spec: Spec | null;
  isStreaming: boolean;
  error: Error | null;
  usage: TokenUsage | null;
  rawLines: string[];
}

/**
 * UI Stream return type
 */
export interface UIStreamReturn {
  readonly spec: Spec | null;
  readonly isStreaming: boolean;
  readonly error: Error | null;
  readonly usage: TokenUsage | null;
  readonly rawLines: string[];
  send: (prompt: string, context?: Record<string, unknown>) => Promise<void>;
  clear: () => void;
}

/**
 * Options for createUIStream
 */
export interface UIStreamOptions {
  api: string;
  onComplete?: (spec: Spec) => void;
  onError?: (error: Error) => void;
}

type ParsedLine =
  | { type: "patch"; patch: JsonPatch }
  | { type: "usage"; usage: TokenUsage }
  | null;

function parseLine(line: string): ParsedLine {
  try {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//")) {
      return null;
    }
    const parsed = JSON.parse(trimmed);

    if (parsed.__meta === "usage") {
      return {
        type: "usage",
        usage: {
          promptTokens: parsed.promptTokens ?? 0,
          completionTokens: parsed.completionTokens ?? 0,
          totalTokens: parsed.totalTokens ?? 0,
        },
      };
    }

    return { type: "patch", patch: parsed as JsonPatch };
  } catch {
    return null;
  }
}

/**
 * Create a streaming UI generator using Svelte 5 $state
 */
export function createUIStream({
  api,
  onComplete,
  onError,
}: UIStreamOptions): UIStreamReturn {
  let spec = $state<Spec | null>(null);
  let isStreaming = $state(false);
  let error = $state<Error | null>(null);
  let usage = $state<TokenUsage | null>(null);
  let rawLines = $state<string[]>([]);
  let abortController: AbortController | null = null;

  const clear = () => {
    spec = null;
    error = null;
    usage = null;
    rawLines = [];
  };

  const send = async (
    prompt: string,
    context?: Record<string, unknown>,
  ): Promise<void> => {
    abortController?.abort();
    abortController = new AbortController();

    isStreaming = true;
    error = null;
    usage = null;
    rawLines = [];

    const previousSpec = context?.previousSpec as Spec | undefined;
    const compiler = createSpecStreamCompiler<Spec>(
      previousSpec && previousSpec.root
        ? previousSpec
        : { root: "", elements: {} },
      { onDiagnostic: () => {} },
    );
    spec = compiler.getResult();

    try {
      const response = await fetch(api, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt,
          context,
          currentSpec: compiler.getResult(),
        }),
        signal: abortController.signal,
      });

      if (!response.ok) {
        let errorMessage = `HTTP error: ${response.status}`;
        try {
          const errorData = await response.json();
          if (errorData.message) errorMessage = errorData.message;
          else if (errorData.error) errorMessage = errorData.error;
        } catch {
          // Ignore
        }
        throw new Error(errorMessage);
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error("No response body");

      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const result = parseLine(trimmed);
          if (!result) continue;
          if (result.type === "usage") {
            usage = result.usage;
          } else {
            rawLines = [...rawLines, trimmed];
            spec = compiler.applyPatch(result.patch);
          }
        }
      }

      if (buffer.trim()) {
        const trimmed = buffer.trim();
        const result = parseLine(trimmed);
        if (result) {
          if (result.type === "usage") {
            usage = result.usage;
          } else {
            rawLines = [...rawLines, trimmed];
            spec = compiler.applyPatch(result.patch);
          }
        }
      }

      onComplete?.(compiler.getResult());
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      const e = err instanceof Error ? err : new Error(String(err));
      error = e;
      onError?.(e);
    } finally {
      isStreaming = false;
    }
  };

  return {
    get spec() {
      return spec;
    },
    get isStreaming() {
      return isStreaming;
    },
    get error() {
      return error;
    },
    get usage() {
      return usage;
    },
    get rawLines() {
      return rawLines;
    },
    send,
    clear,
  };
}

/**
 * Chat message type
 */
export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  spec: Spec | null;
}

/**
 * Chat UI options
 */
export interface ChatUIOptions {
  api: string;
  onComplete?: (message: ChatMessage) => void;
  onError?: (error: Error) => void;
}

/**
 * Chat UI return type
 */
export interface ChatUIReturn {
  readonly messages: ChatMessage[];
  readonly isStreaming: boolean;
  readonly error: Error | null;
  send: (text: string) => Promise<void>;
  clear: () => void;
}

let chatMessageIdCounter = 0;
function generateChatId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  chatMessageIdCounter += 1;
  return `msg-${Date.now()}-${chatMessageIdCounter}`;
}

/**
 * Create a chat UI with streaming support
 */
export function createChatUI({
  api,
  onComplete,
  onError,
}: ChatUIOptions): ChatUIReturn {
  let messages = $state<ChatMessage[]>([]);
  let isStreaming = $state(false);
  let error = $state<Error | null>(null);
  let abortController: AbortController | null = null;

  const clear = () => {
    messages = [];
    error = null;
  };

  const send = async (text: string): Promise<void> => {
    if (!text.trim()) return;

    abortController?.abort();
    abortController = new AbortController();

    const userMessage: ChatMessage = {
      id: generateChatId(),
      role: "user",
      text: text.trim(),
      spec: null,
    };

    const assistantId = generateChatId();
    const assistantMessage: ChatMessage = {
      id: assistantId,
      role: "assistant",
      text: "",
      spec: null,
    };

    messages = [...messages, userMessage, assistantMessage];
    isStreaming = true;
    error = null;

    const historyForApi = messages
      .slice(0, -1)
      .map((m) => ({ role: m.role, content: m.text }));

    let accumulatedText = "";
    const compiler = createSpecStreamCompiler<Spec>(
      { root: "", elements: {} },
      { onDiagnostic: () => {} },
    );
    let hasSpec = false;

    try {
      const response = await fetch(api, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: historyForApi }),
        signal: abortController.signal,
      });

      if (!response.ok) {
        let errorMessage = `HTTP error: ${response.status}`;
        try {
          const errorData = await response.json();
          if (errorData.message) errorMessage = errorData.message;
          else if (errorData.error) errorMessage = errorData.error;
        } catch {
          // Ignore
        }
        throw new Error(errorMessage);
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error("No response body");

      const decoder = new TextDecoder();

      const parser = createMixedStreamParser({
        onPatch(patch) {
          hasSpec = true;
          const snapshot = compiler.applyPatch(patch);
          messages = messages.map((m) =>
            m.id === assistantId ? { ...m, spec: snapshot } : m,
          );
        },
        onText(text) {
          accumulatedText += text;
          messages = messages.map((m) =>
            m.id === assistantId ? { ...m, text: accumulatedText } : m,
          );
        },
      });

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
      parser.flush();

      const finalMessage: ChatMessage = {
        id: assistantId,
        role: "assistant",
        text: accumulatedText,
        spec: hasSpec ? compiler.getResult() : null,
      };
      onComplete?.(finalMessage);
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      const e = err instanceof Error ? err : new Error(String(err));
      error = e;
      messages = messages.filter(
        (m) => m.id !== assistantId || m.text.length > 0,
      );
      onError?.(e);
    } finally {
      isStreaming = false;
    }
  };

  return {
    get messages() {
      return messages;
    },
    get isStreaming() {
      return isStreaming;
    },
    get error() {
      return error;
    },
    send,
    clear,
  };
}
