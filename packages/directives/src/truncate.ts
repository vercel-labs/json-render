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
    const suffix = raw.suffix == null ? "..." : String(raw.suffix);

    const limit = Math.trunc(maxLength);
    if (Number.isNaN(limit) || limit <= 0) return "";

    if (text.length <= limit) return text;
    if (countCodePointsUpTo(text, limit + 1) <= limit) return text;

    const suffixLength = countCodePointsUpTo(suffix, limit);
    const keep = limit - suffixLength;
    if (keep <= 0) return takeCodePoints(suffix, limit);

    return takeCodePoints(text, keep) + suffix;
  },
});

/** Count unicode code points in `text`, stopping once `max` is reached. */
function countCodePointsUpTo(text: string, max: number): number {
  let count = 0;
  for (let index = 0; index < text.length && count < max; count++) {
    index += text.codePointAt(index)! > 0xffff ? 2 : 1;
  }
  return count;
}

/** First `count` unicode code points of `text`, never splitting a surrogate pair. */
function takeCodePoints(text: string, count: number): string {
  let end = 0;
  for (let taken = 0; taken < count && end < text.length; taken++) {
    end += text.codePointAt(end)! > 0xffff ? 2 : 1;
  }
  return text.slice(0, end);
}
