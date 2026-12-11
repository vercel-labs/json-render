import { sanitizeTerminalUrl } from "@json-render/core";

/** Props a Link element may carry. */
export interface LinkTextProps {
  url?: unknown;
  label?: unknown;
}

/**
 * Text a Link element prints: the label, then the target in parentheses when
 * it differs.
 *
 * The URL comes from an untrusted spec and is written straight to the
 * terminal, so it goes through {@link sanitizeTerminalUrl} first: a URL that
 * uses an unsupported scheme, or that carries control characters an escape
 * sequence could hide behind, is not printed at all.
 */
export function linkText(props: LinkTextProps): {
  label: string;
  suffix: string;
} {
  const url = sanitizeTerminalUrl(props.url) ?? "";
  const label =
    props.label === undefined || props.label === null
      ? url
      : String(props.label);
  return { label, suffix: label !== url && url ? ` (${url})` : "" };
}
