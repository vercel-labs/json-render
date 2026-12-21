"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import type {
  Spec,
  UIElement,
  FlatElement,
  JsonPatch,
  SpecDataPart,
} from "@json-render/core";
import { renewPatchedState } from "@json-render/core/store-utils";
import {
  patchPublishedSpec,
  publishSpec,
  renewPatchedElements,
} from "./published-spec";
import {
  setByPath,
  getByPath,
  addByPath,
  removeByPath,
  createMixedStreamParser,
  nestedToFlat,
  SPEC_DATA_PART_TYPE,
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
 * Parse result for a single line -- either a patch or usage metadata
 */
type ParsedLine =
  | { type: "patch"; patch: JsonPatch }
  | { type: "usage"; usage: TokenUsage }
  | null;

/**
 * Parse a single JSON line (patch or metadata)
 */
function parseLine(line: string): ParsedLine {
  try {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//")) {
      return null;
    }
    const parsed = JSON.parse(trimmed);

    // Check for usage metadata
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
 * Set a value at a spec path (for add/replace operations).
 */
function setSpecValue(newSpec: Spec, path: string, value: unknown): void {
  if (path === "/root") {
    newSpec.root = value as string;
    return;
  }

  if (path === "/state") {
    newSpec.state = value as Record<string, unknown>;
    return;
  }

  if (path.startsWith("/state/")) {
    if (!newSpec.state) newSpec.state = {};
    const statePath = path.slice("/state".length); // e.g. "/posts"
    setByPath(newSpec.state as Record<string, unknown>, statePath, value);
    return;
  }

  if (path.startsWith("/elements/")) {
    const pathParts = path.slice("/elements/".length).split("/");
    const elementKey = pathParts[0];
    if (!elementKey) return;

    if (pathParts.length === 1) {
      newSpec.elements[elementKey] = value as UIElement;
    } else {
      const element = newSpec.elements[elementKey];
      if (element) {
        const propPath = "/" + pathParts.slice(1).join("/");
        const newElement = { ...element };
        setByPath(
          newElement as unknown as Record<string, unknown>,
          propPath,
          value,
        );
        newSpec.elements[elementKey] = newElement;
      }
    }
  }
}

/**
 * Remove a value at a spec path.
 */
function removeSpecValue(newSpec: Spec, path: string): void {
  if (path === "/state") {
    delete newSpec.state;
    return;
  }

  if (path.startsWith("/state/") && newSpec.state) {
    const statePath = path.slice("/state".length);
    removeByPath(newSpec.state as Record<string, unknown>, statePath);
    return;
  }

  if (path.startsWith("/elements/")) {
    const pathParts = path.slice("/elements/".length).split("/");
    const elementKey = pathParts[0];
    if (!elementKey) return;

    if (pathParts.length === 1) {
      const { [elementKey]: _, ...rest } = newSpec.elements;
      newSpec.elements = rest;
    } else {
      const element = newSpec.elements[elementKey];
      if (element) {
        const propPath = "/" + pathParts.slice(1).join("/");
        const newElement = { ...element };
        removeByPath(
          newElement as unknown as Record<string, unknown>,
          propPath,
        );
        newSpec.elements[elementKey] = newElement;
      }
    }
  }
}

/**
 * Get a value at a spec path.
 */
function getSpecValue(spec: Spec, path: string): unknown {
  if (path === "/root") return spec.root;
  if (path === "/state") return spec.state;
  if (path.startsWith("/state/") && spec.state) {
    const statePath = path.slice("/state".length);
    return getByPath(spec.state as Record<string, unknown>, statePath);
  }
  return getByPath(spec as unknown as Record<string, unknown>, path);
}

/** Copy a spec so its next patches leave this version unchanged. */
function copySpec(spec: Spec): Spec {
  return { ...spec, elements: { ...spec.elements } };
}

/**
 * Apply an RFC 6902 JSON patch to a spec made by {@link copySpec}.
 * Supports add, remove, replace, move, copy, and test operations.
 */
function applyPatch(newSpec: Spec, patch: JsonPatch): void {
  renewPatchedState(newSpec, patch);
  renewPatchedElements(newSpec, patch);

  switch (patch.op) {
    case "add":
    case "replace": {
      setSpecValue(newSpec, patch.path, patch.value);
      break;
    }
    case "remove": {
      removeSpecValue(newSpec, patch.path);
      break;
    }
    case "move": {
      if (!patch.from) break;
      const moveValue = getSpecValue(newSpec, patch.from);
      removeSpecValue(newSpec, patch.from);
      setSpecValue(newSpec, patch.path, moveValue);
      break;
    }
    case "copy": {
      if (!patch.from) break;
      const copyValue = getSpecValue(newSpec, patch.from);
      setSpecValue(newSpec, patch.path, copyValue);
      break;
    }
    case "test": {
      // test is a no-op for rendering purposes (validation only)
      break;
    }
  }
}

/**
 * Options for useUIStream
 */
export interface UseUIStreamOptions {
  /** API endpoint */
  api: string;
  /** Callback when complete */
  onComplete?: (spec: Spec) => void;
  /** Callback on error */
  onError?: (error: Error) => void;
}

/**
 * Return type for useUIStream
 */
export interface UseUIStreamReturn {
  /** Current UI spec */
  spec: Spec | null;
  /** Whether currently streaming */
  isStreaming: boolean;
  /** Error if any */
  error: Error | null;
  /** Token usage from the last generation */
  usage: TokenUsage | null;
  /** Raw JSONL lines received from the stream (JSON patch lines) */
  rawLines: string[];
  /** Send a prompt to generate UI */
  send: (prompt: string, context?: Record<string, unknown>) => Promise<void>;
  /** Clear the current spec */
  clear: () => void;
}

/**
 * Hook for streaming UI generation
 */
export function useUIStream({
  api,
  onComplete,
  onError,
}: UseUIStreamOptions): UseUIStreamReturn {
  const [spec, setSpec] = useState<Spec | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [usage, setUsage] = useState<TokenUsage | null>(null);
  const [rawLines, setRawLines] = useState<string[]>([]);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Keep refs to callbacks so `send` doesn't recreate when consumers
  // pass inline arrow functions.
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const clear = useCallback(() => {
    setSpec(null);
    setError(null);
  }, []);

  const send = useCallback(
    async (prompt: string, context?: Record<string, unknown>) => {
      // Abort any existing request
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setIsStreaming(true);
      setError(null);
      setUsage(null);
      setRawLines([]);

      // Start with previous spec if provided, otherwise empty spec
      const previousSpec = context?.previousSpec as Spec | undefined;
      let currentSpec: Spec =
        previousSpec && previousSpec.root
          ? { ...previousSpec, elements: { ...previousSpec.elements } }
          : { root: "", elements: {} };
      setSpec(currentSpec);

      /** Apply the lines of one network chunk and publish them together. */
      const applyLines = (lines: string[]) => {
        const nextSpec = copySpec(currentSpec);
        const patchLines: string[] = [];
        try {
          for (const line of lines) {
            const trimmed = line.trim();
            const result = trimmed ? parseLine(trimmed) : null;
            if (result?.type === "usage") {
              setUsage(result.usage);
            } else if (result) {
              patchLines.push(trimmed);
              applyPatch(nextSpec, result.patch);
            }
          }
        } finally {
          if (patchLines.length > 0) {
            currentSpec = nextSpec;
            setRawLines((prev) => [...prev, ...patchLines]);
            setSpec(publishSpec(nextSpec));
          }
        }
      };

      try {
        const response = await fetch(api, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt,
            context,
            currentSpec,
          }),
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        if (!response.ok) {
          // Try to parse JSON error response for better error messages
          let errorMessage = `HTTP error: ${response.status}`;
          try {
            const errorData = await response.json();
            if (errorData.message) {
              errorMessage = errorData.message;
            } else if (errorData.error) {
              errorMessage = errorData.error;
            }
          } catch {
            // Ignore JSON parsing errors, use default message
          }
          throw new Error(errorMessage);
        }

        const reader = response.body?.getReader();
        if (!reader) {
          throw new Error("No response body");
        }

        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (controller.signal.aborted) return;
          if (done) break;

          buffer += decoder.decode(value, { stream: true });

          // Process complete lines
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          if (lines.length > 0) applyLines(lines);
        }

        applyLines([buffer]);

        if (controller.signal.aborted) return;
        onCompleteRef.current?.(currentSpec);
      } catch (err) {
        if (controller.signal.aborted || (err as Error).name === "AbortError") {
          return;
        }
        const error = err instanceof Error ? err : new Error(String(err));
        setError(error);
        onErrorRef.current?.(error);
      } finally {
        // A replacement request owns the streaming state; only the active
        // request may clear it.
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
          setIsStreaming(false);
        }
      }
    },
    [api],
  );

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  return {
    spec,
    isStreaming,
    error,
    usage,
    rawLines,
    send,
    clear,
  };
}

/**
 * Convert a flat element list to a Spec.
 * Input elements use key/parentKey to establish identity and relationships.
 * Output spec uses the map-based format where key is the map entry key
 * and parent-child relationships are expressed through children arrays.
 */
export function flatToTree(elements: FlatElement[]): Spec {
  const elementMap: Record<string, UIElement> = {};
  let root = "";

  // First pass: add all elements to map
  for (const element of elements) {
    elementMap[element.key] = {
      type: element.type,
      props: element.props,
      children: [],
      visible: element.visible,
    };
  }

  // Second pass: build parent-child relationships
  for (const element of elements) {
    if (element.parentKey) {
      const parent = elementMap[element.parentKey];
      if (parent) {
        if (!parent.children) {
          parent.children = [];
        }
        parent.children.push(element.key);
      }
    } else {
      root = element.key;
    }
  }

  return { root, elements: elementMap };
}

// =============================================================================
// useBoundProp — Two-way binding helper for $bindState/$bindItem expressions
// =============================================================================

/**
 * Two-way binding helper shared with React Native. See
 * `@internal/react-state` for the implementation.
 */
export { useBoundProp } from "./contexts/state";

// =============================================================================
// buildSpecFromParts — Derive Spec from AI SDK data parts
// =============================================================================

/**
 * A single part from the AI SDK's `message.parts` array. This is a minimal
 * structural type so that library helpers do not depend on the AI SDK.
 * Fields are optional because different part types carry different data:
 * - Text parts have `text`
 * - Data parts have `data`
 */
export interface DataPart {
  type: string;
  text?: string;
  data?: unknown;
}

/**
 * Build a `Spec` by replaying all spec data parts from a message's
 * parts array. Returns `null` if no spec data parts are present.
 *
 * This function is designed to work with the AI SDK's `UIMessage.parts` array.
 * It picks out parts whose `type` is {@link SPEC_DATA_PART_TYPE} and processes them based
 * on the payload's `type` discriminator:
 *
 * - `"patch"`: Applies the JSON Patch operation incrementally via `applySpecPatch`.
 * - `"flat"`: Replaces the spec with the complete flat spec.
 * - `"nested"`: Assigns the nested spec directly (future: nested-to-flat conversion).
 *
 * The function has no AI SDK dependency — it operates on a generic array of
 * `{ type: string; data: unknown }` objects.
 *
 * @example
 * ```tsx
 * const spec = buildSpecFromParts(message.parts);
 * if (spec) {
 *   return <MyRenderer spec={spec} />;
 * }
 * ```
 */
/**
 * Type guard that validates a data part payload looks like a valid
 * {@link SpecDataPart} before we cast it. Returns `false` (and the
 * part is silently skipped) for malformed payloads.
 */
function isSpecDataPart(data: unknown): data is SpecDataPart {
  if (typeof data !== "object" || data === null) return false;
  const obj = data as Record<string, unknown>;
  switch (obj.type) {
    case "patch":
      return typeof obj.patch === "object" && obj.patch !== null;
    case "flat":
    case "nested":
      return typeof obj.spec === "object" && obj.spec !== null;
    default:
      return false;
  }
}

/** Deep-copies JSON part data, reading through framework proxies, so replaying parts never mutates them. */
function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Apply one spec part. `spec.elements` must not be shared. */
function applySpecPayload(spec: Spec, payload: SpecDataPart): void {
  if (payload.type === "patch") {
    patchPublishedSpec(spec, payload.patch);
  } else if (payload.type === "flat") {
    Object.assign(spec, payload.spec);
  } else if (payload.type === "nested") {
    Object.assign(spec, nestedToFlat(payload.spec));
  }
}

export function buildSpecFromParts(parts: DataPart[]): Spec | null {
  const spec: Spec = { root: "", elements: {} };
  let hasSpec = false;

  for (const part of parts) {
    if (part.type === SPEC_DATA_PART_TYPE && isSpecDataPart(part.data)) {
      hasSpec = true;
      applySpecPayload(spec, cloneJson(part.data));
    }
  }

  return hasSpec ? spec : null;
}

/** A message's spec and the spec parts it was built from, as JSON. */
interface SpecReplay {
  payloads: string[];
  spec: Spec | null;
}

/**
 * Build the spec for `parts`, continuing from `previous` when its spec parts
 * are unchanged and only new ones follow.
 */
function replaySpecParts(previous: SpecReplay, parts: DataPart[]): SpecReplay {
  const payloads = parts
    .filter(
      (part) => part.type === SPEC_DATA_PART_TYPE && isSpecDataPart(part.data),
    )
    .map((part) => JSON.stringify(part.data));
  const continues =
    payloads.length >= previous.payloads.length &&
    previous.payloads.every((payload, index) => payload === payloads[index]);
  const base = continues ? previous : { payloads: [], spec: null };
  const added = payloads.slice(base.payloads.length);
  if (added.length === 0) return { payloads, spec: base.spec };

  const spec = copySpec(base.spec ?? { root: "", elements: {} });
  for (const payload of added) applySpecPayload(spec, JSON.parse(payload));
  return { payloads, spec: publishSpec(spec) };
}

/**
 * Extract and join all text content from a message's parts array.
 *
 * Filters for parts with `type === "text"`, trims each one, and joins them
 * with double newlines so that text from separate agent steps renders as
 * distinct paragraphs in markdown.
 *
 * Has no AI SDK dependency — operates on a generic `DataPart[]`.
 *
 * @example
 * ```tsx
 * const text = getTextFromParts(message.parts);
 * if (text) {
 *   return <Streamdown>{text}</Streamdown>;
 * }
 * ```
 */
export function getTextFromParts(parts: DataPart[]): string {
  return parts
    .filter(
      (p): p is DataPart & { text: string } =>
        p.type === "text" && typeof p.text === "string",
    )
    .map((p) => p.text.trim())
    .filter(Boolean)
    .join("\n\n");
}

// =============================================================================
// useJsonRenderMessage — extract spec + text from message parts
// =============================================================================

/**
 * Hook that extracts both the json-render spec and text content from a
 * message's parts array. Combines `buildSpecFromParts` and `getTextFromParts`
 * into a single call with memoized results.
 *
 * **Memoization behavior:** Results are recomputed only when the `parts` array
 * reference changes **and** either the length differs or the last element is a
 * different object. This is optimized for the typical AI SDK streaming pattern
 * where parts are appended incrementally. Mid-array edits (e.g. replacing an
 * earlier part without appending) may not trigger recomputation. If you need to
 * force a recompute after such edits, pass a new array reference with a
 * different last element.
 *
 * @example
 * ```tsx
 * import { useJsonRenderMessage } from "@json-render/react";
 *
 * function MessageBubble({ message }) {
 *   const { spec, text, hasSpec } = useJsonRenderMessage(message.parts);
 *
 *   return (
 *     <div>
 *       {text && <Markdown>{text}</Markdown>}
 *       {hasSpec && <MyRenderer spec={spec} />}
 *     </div>
 *   );
 * }
 * ```
 */
export function useJsonRenderMessage(parts: DataPart[]) {
  const prevPartsRef = useRef<DataPart[]>([]);
  const replayRef = useRef<SpecReplay>({ payloads: [], spec: null });
  const textRef = useRef("");

  // Recompute only when parts actually change (by length + last element identity).
  // AI SDK typically appends to the parts array during streaming, so checking
  // length and the last element covers both "new array reference with same
  // content" (no recompute) and "new part appended" (recompute).
  const partsChanged =
    parts !== prevPartsRef.current &&
    (parts.length !== prevPartsRef.current.length ||
      parts[parts.length - 1] !==
        prevPartsRef.current[prevPartsRef.current.length - 1]);

  if (partsChanged || prevPartsRef.current.length === 0) {
    prevPartsRef.current = parts;
    replayRef.current = replaySpecParts(replayRef.current, parts);
    textRef.current = getTextFromParts(parts);
  }

  const { spec } = replayRef.current;
  const text = textRef.current;
  const hasSpec = spec !== null && Object.keys(spec.elements || {}).length > 0;
  return { spec, text, hasSpec };
}

// =============================================================================
// useChatUI — Chat + GenUI hook
// =============================================================================

/**
 * A single message in the chat, which may contain text, a rendered UI spec, or both.
 */
export interface ChatMessage {
  /** Unique message ID */
  id: string;
  /** Who sent this message */
  role: "user" | "assistant";
  /** Text content (conversational prose) */
  text: string;
  /** json-render Spec built from JSONL patches (null if no UI was generated) */
  spec: Spec | null;
}

/**
 * Options for useChatUI
 */
export interface UseChatUIOptions {
  /** API endpoint that accepts `{ messages: Array<{ role, content }> }` and returns a text stream */
  api: string;
  /** Callback when streaming completes for a message */
  onComplete?: (message: ChatMessage) => void;
  /** Callback on error */
  onError?: (error: Error) => void;
}

/**
 * Return type for useChatUI
 */
export interface UseChatUIReturn {
  /** All messages in the conversation */
  messages: ChatMessage[];
  /** Whether currently streaming an assistant response */
  isStreaming: boolean;
  /** Error from the last request, if any */
  error: Error | null;
  /** Send a user message */
  send: (text: string) => Promise<void>;
  /** Clear all messages and reset the conversation */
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
 * Hook for chat + GenUI experiences.
 *
 * Manages a multi-turn conversation where each assistant message can contain
 * both conversational text and a json-render UI spec. The hook sends the full
 * message history to the API endpoint, reads the streamed response, and
 * separates text lines from JSONL patch lines using `createMixedStreamParser`.
 *
 * @example
 * ```tsx
 * const { messages, isStreaming, send, clear } = useChatUI({
 *   api: "/api/chat",
 * });
 *
 * // Send a message
 * await send("Compare weather in NYC and Tokyo");
 *
 * // Render messages
 * {messages.map((msg) => (
 *   <div key={msg.id}>
 *     {msg.text && <p>{msg.text}</p>}
 *     {msg.spec && <MyRenderer spec={msg.spec} />}
 *   </div>
 * ))}
 * ```
 */
export function useChatUI({
  api,
  onComplete,
  onError,
}: UseChatUIOptions): UseChatUIReturn {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  // Keep a ref to the latest messages so `send` always reads the
  // current history, avoiding stale closure issues.
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  // Keep refs to callbacks so `send` doesn't recreate when consumers
  // pass inline arrow functions.
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const clear = useCallback(() => {
    setMessages([]);
    setError(null);
  }, []);

  const send = useCallback(
    async (text: string) => {
      if (!text.trim()) return;

      // Abort any existing request
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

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

      // Append user message and empty assistant placeholder
      setMessages((prev) => [...prev, userMessage, assistantMessage]);
      setIsStreaming(true);
      setError(null);

      // Build messages array for the API (full conversation history + new message).
      // Read from ref to always get the latest messages (avoids stale closure).
      const historyForApi = [
        ...messagesRef.current.map((m) => ({
          role: m.role,
          content: m.text,
        })),
        { role: "user" as const, content: text.trim() },
      ];

      // Mutable state for accumulating the assistant response
      let accumulatedText = "";
      let currentSpec: Spec = { root: "", elements: {} };
      let hasSpec = false;
      let specChanged = false;
      const snapshotSpec = (): Spec => ({
        root: currentSpec.root,
        elements: { ...currentSpec.elements },
        ...(currentSpec.state ? { state: currentSpec.state } : {}),
      });

      try {
        const response = await fetch(api, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages: historyForApi }),
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        if (!response.ok) {
          let errorMessage = `HTTP error: ${response.status}`;
          try {
            const errorData = await response.json();
            if (errorData.message) {
              errorMessage = errorData.message;
            } else if (errorData.error) {
              errorMessage = errorData.error;
            }
          } catch {
            // Ignore JSON parsing errors
          }
          throw new Error(errorMessage);
        }

        const reader = response.body?.getReader();
        if (!reader) {
          throw new Error("No response body");
        }

        const decoder = new TextDecoder();

        // Use createMixedStreamParser to classify lines
        const parser = createMixedStreamParser({
          onPatch(patch) {
            patchPublishedSpec(currentSpec, patch);
            hasSpec = true;
            specChanged = true;
          },
          onText(text) {
            accumulatedText += text;
          },
        });

        /** Run the parser, then publish everything it reported together. */
        const publishAfter = (parse: () => void) => {
          const previousText = accumulatedText;
          specChanged = false;
          try {
            parse();
          } finally {
            if (specChanged || accumulatedText !== previousText) {
              const update = {
                text: accumulatedText,
                ...(specChanged ? { spec: publishSpec(snapshotSpec()) } : {}),
              };
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, ...update } : m,
                ),
              );
            }
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (controller.signal.aborted) return;
          if (done) break;
          publishAfter(() =>
            parser.push(decoder.decode(value, { stream: true })),
          );
        }
        if (controller.signal.aborted) return;
        publishAfter(() => parser.flush());

        // Build final message for onComplete callback
        const finalMessage: ChatMessage = {
          id: assistantId,
          role: "assistant",
          text: accumulatedText,
          spec: hasSpec ? snapshotSpec() : null,
        };
        onCompleteRef.current?.(finalMessage);
      } catch (err) {
        if (controller.signal.aborted || (err as Error).name === "AbortError") {
          return;
        }
        const resolvedError =
          err instanceof Error ? err : new Error(String(err));
        setError(resolvedError);
        // Remove empty assistant message on error
        setMessages((prev) =>
          prev.filter((m) => m.id !== assistantId || m.text.length > 0),
        );
        onErrorRef.current?.(resolvedError);
      } finally {
        // A replacement request owns the streaming state; only the active
        // request may clear it.
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
          setIsStreaming(false);
        }
      }
    },
    [api],
  );

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  return {
    messages,
    isStreaming,
    error,
    send,
    clear,
  };
}
