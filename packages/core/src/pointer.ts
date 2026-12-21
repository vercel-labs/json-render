/**
 * Escape one JSON Pointer token per RFC 6901. `~` becomes `~0` before `/`
 * becomes `~1`, so a key containing either character stays one segment and
 * reads back through {@link getByPath}.
 */
export function escapePointerToken(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

/**
 * Unescape one JSON Pointer token per RFC 6901 Section 4. `~1` is decoded
 * before `~0` so `~01` reads as `~1` rather than `/`.
 */
export function unescapePointerToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

/**
 * Parse a JSON Pointer path into unescaped segments. A pointer without a
 * leading `/` is split as written, and `""` yields a single empty segment.
 */
export function parseJsonPointer(path: string): string[] {
  const raw = path.startsWith("/") ? path.slice(1).split("/") : path.split("/");
  return raw.map(unescapePointerToken);
}

/**
 * Build a JSON Pointer from unescaped segments. An empty list is the whole
 * document, which is the empty string.
 */
export function formatJsonPointer(segments: readonly string[]): string {
  if (segments.length === 0) return "";
  return `/${segments.map(escapePointerToken).join("/")}`;
}

/**
 * Append one raw object key to a pointer, escaping it so keys holding `/` or
 * `~` addressed by the result read back through {@link getByPath}. Pass `""`
 * for the document root; `"/"` already addresses the empty-string key `""`.
 */
export function appendPointerSegment(pointer: string, segment: string): string {
  return `${pointer}/${escapePointerToken(segment)}`;
}

const ARRAY_INDEX_PATTERN = /^(?:0|[1-9]\d*)$/;

/**
 * Parse an RFC 6902 array index token.
 *
 * An array index is `"0"` or a non-zero digit followed by digits, and it must
 * be a safe integer. Everything else (`"01"`, `"1foo"`, `"1.5"`, `"-1"`,
 * `" 1"`, `"+1"`, values beyond `Number.MAX_SAFE_INTEGER`) is rejected.
 *
 * `"-"` is not an index. {@link addByPath} and {@link setByPath} treat it as
 * append syntax when it is the final token; reads and removes reject it.
 */
export function parseArrayIndex(segment: string): number | undefined {
  if (!ARRAY_INDEX_PATTERN.test(segment)) return undefined;
  const index = Number(segment);
  return Number.isSafeInteger(index) ? index : undefined;
}

/**
 * Get a value from an object by JSON Pointer path (RFC 6901)
 */
export function getByPath(obj: unknown, path: string): unknown {
  if (!path || path === "/") {
    return obj;
  }

  const segments = parseJsonPointer(path);

  let current: unknown = obj;

  for (const segment of segments) {
    if (current === null || current === undefined) {
      return undefined;
    }

    if (Array.isArray(current)) {
      const index = parseArrayIndex(segment);
      if (index === undefined) return undefined;
      current = current[index];
    } else if (typeof current === "object" && Object.hasOwn(current, segment)) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }

  return current;
}

/** Returns the index a segment names in `arr`, or undefined unless it is a canonical safe index no larger than the length, so writes never leave holes. */
function denseIndex(arr: unknown[], segment: string): number | undefined {
  const index = parseArrayIndex(segment);
  return index !== undefined && index <= arr.length ? index : undefined;
}

/**
 * True for values a path can be walked into.
 *
 * `typeof null === "object"`, so a plain typeof test keeps walking into `null`
 * and the next property access throws. A `null` member is treated like a
 * missing one: callers replace it with the container the next segment needs, or
 * stop when the path cannot be walked.
 */
function isContainer(
  value: unknown,
): value is Record<string, unknown> | unknown[] {
  return typeof value === "object" && value !== null;
}

/**
 * True when `segments` use the append token `"-"` before the final segment
 * without addressing an existing literal member named `-`.
 *
 * RFC 6901 allows `-` as an object key, so a path may walk through a member
 * that really is named `-`. `"-"` is append syntax only as the final token of
 * an array write, so every other occurrence is a malformed path: the write
 * helpers reject it instead of inventing a `"-"` container.
 *
 * The data is walked in one pass, reading only existing members, so validating
 * a path costs the same as walking it. A spec is untrusted input, and a value
 * that resolves to nothing ends the walk: a `"-"` left in the segments after it
 * is one this path cannot address either, so it is rejected just as well
 * without descending again for every token.
 */
export function hasNonFinalAppendToken(
  obj: unknown,
  segments: string[],
): boolean {
  const lastIndex = segments.length - 1;
  let current: unknown = obj;

  for (let i = 0; i < lastIndex; i++) {
    const segment = segments[i]!;

    if (Array.isArray(current)) {
      const index = parseArrayIndex(segment);
      current =
        index === undefined || index >= current.length
          ? undefined
          : current[index];
    } else if (isContainer(current) && Object.hasOwn(current, segment)) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      current = undefined;
    }

    if (segment === "-" && !isContainer(current)) return true;

    if (current === undefined) {
      for (let rest = i + 1; rest < lastIndex; rest++) {
        if (segments[rest] === "-") return true;
      }
      return false;
    }
  }

  return false;
}

/**
 * Set a value in an object by JSON Pointer path (RFC 6901).
 * Automatically creates arrays when the next path segment is an array slot.
 *
 * Array segments must be canonical RFC 6902 indexes (see
 * {@link parseArrayIndex}); malformed tokens leave the target unchanged. A
 * final `"-"` token appends to the array, because the streaming renderers
 * apply `add` patches such as `/elements/main/children/-` through this
 * function. `"-"` anywhere other than the final token is rejected, unless it
 * names an object member that really is called `-`.
 */
export function setByPath(
  obj: Record<string, unknown>,
  path: string,
  value: unknown,
): void {
  const segments = parseJsonPointer(path);

  if (
    segments.length === 0 ||
    segments.includes("__proto__") ||
    hasNonFinalAppendToken(obj, segments)
  ) {
    return;
  }

  let current: Record<string, unknown> | unknown[] = obj;

  for (let i = 0; i < segments.length - 1; i++) {
    const segment = segments[i]!;
    const nextSegment = segments[i + 1];
    const nextIsArraySlot =
      nextSegment !== undefined &&
      (parseArrayIndex(nextSegment) !== undefined ||
        (nextSegment === "-" && i + 1 === segments.length - 1));

    if (Array.isArray(current)) {
      const index = denseIndex(current, segment);
      if (index === undefined) return;
      if (current[index] === undefined || !isContainer(current[index])) {
        current[index] = nextIsArraySlot ? [] : {};
      }
      current = current[index] as Record<string, unknown> | unknown[];
    } else {
      if (!Object.hasOwn(current, segment) || !isContainer(current[segment])) {
        current[segment] = nextIsArraySlot ? [] : {};
      }
      current = current[segment] as Record<string, unknown> | unknown[];
    }
  }

  const lastSegment = segments[segments.length - 1]!;
  if (Array.isArray(current)) {
    if (lastSegment === "-") {
      current.push(value);
      return;
    }
    const index = denseIndex(current, lastSegment);
    if (index !== undefined) current[index] = value;
  } else {
    current[lastSegment] = value;
  }
}

/**
 * Add a value per RFC 6902 "add" semantics.
 * For objects: create-or-replace the member.
 * For arrays: insert before the given index, or append if "-".
 *
 * A final `"-"` token appends to the array; `"-"` anywhere earlier is rejected
 * unless it names an object member that really is called `-`.
 */
export function addByPath(
  obj: Record<string, unknown>,
  path: string,
  value: unknown,
): void {
  const segments = parseJsonPointer(path);

  if (
    segments.length === 0 ||
    segments.includes("__proto__") ||
    hasNonFinalAppendToken(obj, segments)
  ) {
    return;
  }

  let current: Record<string, unknown> | unknown[] = obj;

  for (let i = 0; i < segments.length - 1; i++) {
    const segment = segments[i]!;
    const nextSegment = segments[i + 1];
    const nextIsArraySlot =
      nextSegment !== undefined &&
      (parseArrayIndex(nextSegment) !== undefined ||
        (nextSegment === "-" && i + 1 === segments.length - 1));

    if (Array.isArray(current)) {
      const index = denseIndex(current, segment);
      if (index === undefined) return;
      if (current[index] === undefined || !isContainer(current[index])) {
        current[index] = nextIsArraySlot ? [] : {};
      }
      current = current[index] as Record<string, unknown> | unknown[];
    } else {
      if (!Object.hasOwn(current, segment) || !isContainer(current[segment])) {
        current[segment] = nextIsArraySlot ? [] : {};
      }
      current = current[segment] as Record<string, unknown> | unknown[];
    }
  }

  const lastSegment = segments[segments.length - 1]!;
  if (Array.isArray(current)) {
    if (lastSegment === "-") {
      current.push(value);
    } else {
      const index = denseIndex(current, lastSegment);
      if (index !== undefined) current.splice(index, 0, value);
    }
  } else {
    current[lastSegment] = value;
  }
}

/**
 * Remove a value per RFC 6902 "remove" semantics.
 * For objects: delete the property.
 * For arrays: splice out the element at the given index.
 */
export function removeByPath(obj: Record<string, unknown>, path: string): void {
  const segments = parseJsonPointer(path);

  if (segments.length === 0 || segments.includes("__proto__")) return;

  let current: Record<string, unknown> | unknown[] = obj;

  for (let i = 0; i < segments.length - 1; i++) {
    const segment = segments[i]!;

    if (Array.isArray(current)) {
      const index = parseArrayIndex(segment);
      if (
        index === undefined ||
        current[index] === undefined ||
        !isContainer(current[index])
      ) {
        return;
      }
      current = current[index] as Record<string, unknown> | unknown[];
    } else {
      if (!Object.hasOwn(current, segment) || !isContainer(current[segment])) {
        return;
      }
      current = current[segment] as Record<string, unknown> | unknown[];
    }
  }

  const lastSegment = segments[segments.length - 1]!;
  if (Array.isArray(current)) {
    const index = parseArrayIndex(lastSegment);
    if (index !== undefined && index < current.length) {
      current.splice(index, 1);
    }
  } else {
    delete current[lastSegment];
  }
}

/**
 * Replace every container on the way to `path` with a shallow copy, so an
 * in-place write to that path still gives changed containers a new reference.
 */
export function renewContainers(
  obj: Record<string, unknown>,
  path: string,
): void {
  const segments = parseJsonPointer(path);
  if (segments.includes("__proto__")) return;
  let parent: Record<string, unknown> | unknown[] = obj;
  for (const segment of segments.slice(0, -1)) {
    const key = Array.isArray(parent) ? parseArrayIndex(segment) : segment;
    if (key === undefined || !Object.hasOwn(parent, key)) return;
    const child: unknown = (parent as Record<string | number, unknown>)[key];
    if (!isContainer(child)) return;
    const copy: Record<string, unknown> | unknown[] = Array.isArray(child)
      ? [...child]
      : { ...child };
    (parent as Record<string | number, unknown>)[key] = copy;
    parent = copy;
  }
}
