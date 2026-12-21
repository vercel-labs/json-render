import { parse } from "yaml";
import type { JsonPatch } from "@json-render/core";
import { diffToPatches } from "./diff";

/**
 * Streaming YAML compiler that incrementally parses YAML text and emits
 * JSON Patch operations for each change detected.
 *
 * Same interface shape as `SpecStreamCompiler` from `@json-render/core`.
 */
export interface YamlStreamCompiler<T> {
  /** Push a chunk of text. Returns the current result and any new patches. */
  push(chunk: string): { result: T; newPatches: JsonPatch[] };
  /** Flush remaining buffer and return the final result. */
  flush(): { result: T; newPatches: JsonPatch[] };
  /** Get the current compiled result. */
  getResult(): T;
  /** Get all patches that have been applied. */
  getPatches(): JsonPatch[];
  /** Reset the compiler to initial state. */
  reset(initial?: Partial<T>): void;
}

type YamlDocument = Record<string, unknown>;

const SECTION = "elements:";
const ENTRY_HEADER = /^( +)([A-Za-z_][\w.-]*):[ \t]*$/;
const NEEDS_WHOLE_DOCUMENT = /(?:^|[\s,[{:-])&\S|^%|__proto__/m;

function isDocument(value: unknown): value is YamlDocument {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

type EntryHeader = { key: string; offset: number };

/**
 * Find the last line in `text` that opens an entry directly under `elements:`.
 * Everything above that line belongs to finished entries.
 */
function findLastEntry(text: string): EntryHeader | undefined {
  let inSection = false;
  let indent: string | undefined;
  let last: EntryHeader | undefined;
  let offset = 0;
  for (
    let end = text.indexOf("\n");
    end !== -1;
    offset = end + 1, end = text.indexOf("\n", offset)
  ) {
    const line = text.slice(offset, end).replace(/\r$/, "");
    const content = line.trimStart();
    if (content === "" || content.startsWith("#")) continue;
    if (content === line) {
      inSection = line.trimEnd() === SECTION;
      continue;
    }
    if (!inSection) continue;
    indent ??= line.slice(0, line.length - content.length);
    const header = ENTRY_HEADER.exec(line);
    if (header && header[1] === indent) last = { key: header[2]!, offset };
  }
  return last;
}

/** Keep `key` and the top-level sections that follow `elements`. */
function documentFrom(document: YamlDocument, key: string): YamlDocument {
  const elements = document.elements as YamlDocument;
  const names = Object.keys(document);
  const rest = names.slice(names.indexOf("elements") + 1);
  return {
    elements: { [key]: elements[key] },
    ...Object.fromEntries(rest.map((name) => [name, document[name]])),
  };
}

/** True when `next` adds a key that a finished part of the document already has. */
function repeatsKey(
  whole: YamlDocument,
  previous: YamlDocument,
  next: YamlDocument,
): boolean {
  return Object.keys(next).some(
    (key) => Object.hasOwn(whole, key) && !Object.hasOwn(previous, key),
  );
}

/** Replace the part of `whole` that `previous` described with `next`. */
function replacePart(
  whole: YamlDocument,
  previous: YamlDocument,
  next: YamlDocument,
): YamlDocument {
  const merged = { ...whole };
  for (const key of Object.keys(previous)) {
    if (!Object.hasOwn(next, key)) delete merged[key];
  }
  return Object.assign(merged, next);
}

/**
 * Create a streaming YAML compiler.
 *
 * Incrementally parses YAML text as it arrives and emits JSON Patch
 * operations by diffing each successful parse against the previous snapshot.
 *
 * Once an entry under `elements:` is followed by another one it is finished, so
 * later lines parse only from the last open entry. Text the shortcut cannot
 * read on its own, such as anchors, is parsed as a whole document.
 *
 * Uses `yaml.parse()` with YAML 1.2 defaults (the `yaml` v2 default).
 * YAML 1.2 does not coerce `yes`/`no`/`on`/`off` to booleans.
 *
 * @example
 * ```ts
 * const compiler = createYamlStreamCompiler<Spec>();
 * compiler.push("root: main\n");
 * compiler.push("elements:\n  main:\n    type: Card\n");
 * const { result } = compiler.flush();
 * ```
 */
export function createYamlStreamCompiler<
  T extends Record<string, unknown> = Record<string, unknown>,
>(initial?: Partial<T>): YamlStreamCompiler<T> {
  let accumulated = "";
  let snapshot: YamlDocument = initial ? { ...initial } : {};
  let result: T = { ...snapshot } as T;
  let tail: { text: string; document: YamlDocument } | undefined;
  let wholeDocumentOnly = false;
  const allPatches: JsonPatch[] = [];

  /**
   * Start the next parse at the last open entry, once parsing from there is
   * shown to give the same values as `document`.
   */
  function advanceTail(text: string, document: YamlDocument): void {
    if (tail) tail = { text, document };
    const entry = wholeDocumentOnly ? undefined : findLastEntry(text);
    if (!entry || !isDocument(document.elements)) return;
    if (!Object.hasOwn(document.elements, entry.key)) return;
    const open = `${SECTION}\n${text.slice(entry.offset)}`;
    if (open === text) return;
    const expected = documentFrom(document, entry.key);
    try {
      const parsed: unknown = parse(open);
      if (isDocument(parsed) && diffToPatches(expected, parsed).length === 0) {
        tail = { text: open, document: parsed };
      }
    } catch {
      return;
    }
  }

  function publish(patches: JsonPatch[]): {
    result: T;
    newPatches: JsonPatch[];
  } {
    if (patches.length > 0) {
      result = { ...snapshot } as T;
      allPatches.push(...patches);
    }
    return { result, newPatches: patches };
  }

  /** Parse only the open entry. Returns undefined when that is not enough. */
  function parseTail(): JsonPatch[] | undefined {
    if (!tail || wholeDocumentOnly) return undefined;
    let next: unknown;
    try {
      next = parse(tail.text);
    } catch {
      return undefined;
    }
    if (!isDocument(next) || !isDocument(next.elements)) return undefined;
    const previous = tail.document;
    const before = previous.elements as YamlDocument;
    const elements = snapshot.elements as YamlDocument;
    if (
      repeatsKey(snapshot, previous, next) ||
      repeatsKey(elements, before, next.elements)
    ) {
      return undefined;
    }
    const patches = diffToPatches(previous, next);
    if (patches.length > 0) {
      const copy = structuredClone(next);
      snapshot = replacePart(snapshot, previous, {
        ...copy,
        elements: replacePart(elements, before, copy.elements as YamlDocument),
      });
    }
    advanceTail(tail.text, next);
    return patches;
  }

  function parseDocument(): JsonPatch[] {
    tail = undefined;
    let parsed: unknown;
    try {
      parsed = parse(accumulated);
    } catch {
      return [];
    }
    if (!isDocument(parsed)) return [];
    const patches = diffToPatches(snapshot, parsed);
    if (patches.length > 0) snapshot = structuredClone(parsed);
    advanceTail(accumulated, parsed);
    return patches;
  }

  return {
    push(chunk: string): { result: T; newPatches: JsonPatch[] } {
      accumulated += chunk;
      if (tail) tail.text += chunk;

      // Only attempt parse when we have a complete line
      if (chunk.includes("\n")) {
        wholeDocumentOnly ||= NEEDS_WHOLE_DOCUMENT.test(
          tail?.text ?? accumulated,
        );
        return publish(parseTail() ?? parseDocument());
      }

      return { result, newPatches: [] };
    },

    flush(): { result: T; newPatches: JsonPatch[] } {
      return publish(parseDocument());
    },

    getResult(): T {
      return result;
    },

    getPatches(): JsonPatch[] {
      return [...allPatches];
    },

    reset(newInitial?: Partial<T>): void {
      accumulated = "";
      tail = undefined;
      wholeDocumentOnly = false;
      snapshot = newInitial
        ? { ...newInitial }
        : ({} as Record<string, unknown>);
      result = { ...snapshot } as T;
      allPatches.length = 0;
    },
  };
}
