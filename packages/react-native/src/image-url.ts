import { sanitizeUrl } from "@json-render/core";

/**
 * Return an image URI that is safe to pass to React Native, or `undefined`.
 * See {@link sanitizeUrl} for the schemes that are allowed.
 */
export function safeImageSource(src: unknown): string | undefined {
  return sanitizeUrl(src);
}
