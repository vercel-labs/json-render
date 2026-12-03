import { z } from "zod";
import { defineDirective, resolvePropValue } from "@json-render/core";

export const truncateDirective = defineDirective({
  name: "$truncate",
  description: "Truncate text to a max length with a suffix.",
  schema: z.object({
    $truncate: z.unknown(),
    length: z.number().optional(),
    suffix: z.string().optional(),
  }),
  resolve(raw, ctx) {
    const resolved = resolvePropValue(raw.$truncate, ctx);
    const text = resolved != null ? String(resolved) : "";
    const maxLength = raw.length ?? 100;
    const suffix = raw.suffix ?? "...";

    // `text.length` counts UTF-16 code units, which bounds the code point
    // count from above, so text that fits by code units cannot be truncated.
    if (text.length <= maxLength) return text;

    // Count code points, not code units, so a surrogate pair (emoji, CJK
    // supplementary characters) is never split. Fractional, negative, NaN,
    // and infinite limits keep `String#slice` semantics.
    const limit = Math.trunc(maxLength);
    let keep = limit;
    if (Number.isNaN(limit)) {
      keep = 0;
    } else if (limit < 0) {
      // Negative limits count back from the end of the text.
      keep = Math.max(0, codePointCount(text) + limit);
    }

    let end = 0;
    for (let count = 0; count < keep && end < text.length; count++) {
      end += text.codePointAt(end)! > 0xffff ? 2 : 1;
    }

    // With a negative limit the text is always shortened, so the end-of-text
    // fast path would drop the suffix (`{ $truncate: "", length: -1 }` must
    // stay `"..."`, not `""`). NaN keeps its original behavior.
    if (end === text.length && !(maxLength < 0)) return text;
    return text.slice(0, end) + suffix;
  },
});

/** Number of unicode code points in `text`. */
function codePointCount(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}
