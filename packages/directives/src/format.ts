import { z } from "zod";
import { defineDirective, resolvePropValue } from "@json-render/core";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parse a `YYYY-MM-DD` string as a UTC midnight calendar date, returning `undefined` when the day does not exist.
 */
function parseCalendarDate(text: string): Date | undefined {
  const [year, month, day] = text.split("-").map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year!, month! - 1, day!);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString().slice(0, 10) === text ? date : undefined;
}

export const formatDirective = defineDirective({
  name: "$format",
  description:
    'Locale-aware value formatting (date, currency, number, percent). Supports style: "relative" for relative dates.',
  schema: z.object({
    $format: z.enum(["date", "currency", "number", "percent"]),
    value: z.unknown(),
    locale: z.string().optional(),
    currency: z.string().optional(),
    notation: z.string().optional(),
    style: z.string().optional(),
    options: z.record(z.string(), z.unknown()).optional(),
    now: z.number().optional(),
  }),
  resolve(raw, ctx) {
    const value = resolvePropValue(raw.value, ctx);
    const locale = raw.locale ?? undefined;
    const extra = raw.options ?? {};

    switch (raw.$format) {
      case "date": {
        const calendar =
          typeof value === "string" && DATE_ONLY.test(value)
            ? value
            : undefined;
        const date = calendar
          ? parseCalendarDate(calendar)
          : value instanceof Date
            ? value
            : new Date(value as string | number);
        if (!date || Number.isNaN(date.getTime())) {
          return value == null ? "" : String(value);
        }
        if (raw.style === "relative") {
          const now = raw.now ?? Date.now();
          const diff = now - date.getTime();
          if (diff === 0) return "just now";
          const absDiff = Math.abs(diff);
          const suffix = diff > 0 ? "ago" : "from now";
          const seconds = Math.floor(absDiff / 1000);
          const minutes = Math.floor(seconds / 60);
          const hours = Math.floor(minutes / 60);
          const days = Math.floor(hours / 24);
          if (days > 0) return `${days}d ${suffix}`;
          if (hours > 0) return `${hours}h ${suffix}`;
          if (minutes > 0) return `${minutes}m ${suffix}`;
          return `${seconds}s ${suffix}`;
        }
        const dateOptions =
          calendar &&
          (raw.options as Intl.DateTimeFormatOptions | undefined)?.timeZone ===
            undefined
            ? { ...(extra as Intl.DateTimeFormatOptions), timeZone: "UTC" }
            : (raw.options as Intl.DateTimeFormatOptions | undefined);
        return new Intl.DateTimeFormat(locale, dateOptions).format(date);
      }
      case "currency":
        return new Intl.NumberFormat(locale, {
          style: "currency",
          currency: raw.currency ?? "USD",
          ...(extra as Intl.NumberFormatOptions),
        }).format(value as number);
      case "number":
        return new Intl.NumberFormat(locale, {
          ...(raw.notation
            ? {
                notation: raw.notation as Intl.NumberFormatOptions["notation"],
              }
            : {}),
          ...(extra as Intl.NumberFormatOptions),
        }).format(value as number);
      case "percent":
        return new Intl.NumberFormat(locale, {
          style: "percent",
          ...(extra as Intl.NumberFormatOptions),
        }).format(value as number);
      default:
        return value;
    }
  },
});
