import { z } from "zod";
import { defineDirective, resolvePropValue } from "@json-render/core";
import type { DirectiveDefinition } from "@json-render/core";

export interface I18nConfig {
  /** Current locale (e.g. "en", "es") */
  locale: string;
  /** Map of locale → key → translated string */
  messages: Record<string, Record<string, string>>;
  /** Fallback locale when a key is missing in the current locale */
  fallbackLocale?: string;
}

/**
 * Create a `$t` directive for internationalization.
 *
 * @example
 * ```ts
 * const t = createI18nDirective({
 *   locale: 'en',
 *   messages: {
 *     en: { "greeting": "Hello, {{name}}!" },
 *     es: { "greeting": "Hola, {{name}}!" },
 *   },
 * });
 * ```
 */
export function createI18nDirective(config: I18nConfig): DirectiveDefinition {
  return defineDirective({
    name: "$t",
    description: "Translated text with {{param}} interpolation.",
    schema: z.object({
      $t: z.string(),
      params: z.record(z.string(), z.unknown()).optional(),
    }),
    resolve(raw, ctx) {
      const key = raw.$t;

      const localeMessages = config.messages[config.locale];
      const fallbackMessages = config.fallbackLocale
        ? config.messages[config.fallbackLocale]
        : undefined;
      const template = localeMessages?.[key] ?? fallbackMessages?.[key] ?? key;

      if (!raw.params) return template;

      // Resolve every param before touching the template so values are
      // inserted verbatim: `$` replacement patterns stay literal, `{{...}}`
      // text inside a value is never scanned again, and keys are matched
      // literally instead of being compiled as regular expression source.
      const values = new Map<string, string>();
      for (const [paramKey, paramValue] of Object.entries(raw.params)) {
        const resolved = resolvePropValue(paramValue, ctx);
        values.set(paramKey, resolved != null ? String(resolved) : "");
      }

      if (values.size === 0) return template;

      // Build one matcher from the provided keys instead of a
      // `{{([^{}]*)}}` placeholder pattern, which cannot match keys that
      // themselves contain braces (e.g. `{{customer{primary}}}`). Keys are
      // regex-escaped so metacharacters never throw, and the longest keys are
      // tried first so overlapping keys match deterministically.
      const alternatives = [...values.keys()]
        .sort((a, b) => b.length - a.length)
        .map(escapeRegExp)
        .join("|");
      const matcher = new RegExp(`\\{\\{(?:${alternatives})\\}\\}`, "g");

      return template.replace(
        matcher,
        (placeholder: string) => values.get(placeholder.slice(2, -2))!,
      );
    },
  });
}

/** Escape a literal string so it can be used as regular expression source. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
