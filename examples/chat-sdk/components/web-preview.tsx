"use client";

import { Fragment, useId, useMemo, useState, type ReactNode } from "react";
import type { Spec } from "@json-render/core";
import type { CardElement } from "chat";
import { cardToSpec } from "@json-render/chat";

// Mirrors the data-card palette the web client uses, in series order.
const PALETTE = [
  "rgb(0, 122, 90)",
  "rgb(214, 96, 20)",
  "rgb(97, 60, 190)",
  "rgb(14, 140, 190)",
  "rgb(200, 40, 90)",
];

type Element = {
  type: string;
  props: Record<string, any>;
  children: string[];
};

type ActionPayload = {
  messageId: string;
  actionId: string;
  value?: string;
  values?: Record<string, string>;
};

type Values = Record<string, string>;

// The part id a browser sends back with `sendAction`, standing in for the
// `id` of the `data-card` part the adapter streamed.
const MESSAGE_ID = "msg_01h9w";

// A viewer who is not on any visibleTo list, so the preview can show what the
// adapter strips before a card reaches someone else.
const OTHER_VIEWER = "U02VIEWER";

type MarkdownToken =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "link"; text: string; href: string }
  | { kind: "break" };

const isSafeHref = (value: string) => {
  try {
    const { protocol } = new URL(value);
    return (
      protocol === "http:" || protocol === "https:" || protocol === "mailto:"
    );
  } catch {
    return false;
  }
};

/**
 * Read a `[label](target)` link that starts at `start`. The label may escape a
 * bracket with a backslash, and the target may carry balanced parentheses or
 * percent-encoded ones.
 */
function parseLink(input: string, start: number) {
  let index = start + 1;
  let label = "";
  while (index < input.length) {
    const char = input[index]!;
    if (char === "\\" && index + 1 < input.length) {
      label += input[index + 1];
      index += 2;
      continue;
    }
    if (char === "]") break;
    label += char;
    index += 1;
  }
  if (input[index] !== "]" || input[index + 1] !== "(") return null;

  let href = "";
  let depth = 0;
  index += 2;
  while (index < input.length) {
    const char = input[index]!;
    if (char === "\\" && index + 1 < input.length) {
      href += input[index + 1];
      index += 2;
      continue;
    }
    if (/\s/.test(char)) return null;
    if (char === "(") depth += 1;
    if (char === ")") {
      if (depth === 0) break;
      depth -= 1;
    }
    href += char;
    index += 1;
  }
  if (input[index] !== ")" || depth !== 0) return null;
  return { label: label || href, href, end: index + 1 };
}

/** Card text is markdown: inline code, bold, links and line breaks. */
function tokenizeMarkdown(input: string): MarkdownToken[] {
  const tokens: MarkdownToken[] = [];
  let text = "";
  let index = 0;

  const flush = () => {
    if (text) tokens.push({ kind: "text", text });
    text = "";
  };
  const span = (marker: string, kind: "code" | "strong") => {
    const end = input.indexOf(marker, index + marker.length);
    if (end === -1) return false;
    const body = input.slice(index + marker.length, end);
    if (!body) return false;
    flush();
    tokens.push({ kind, text: body });
    index = end + marker.length;
    return true;
  };

  while (index < input.length) {
    const rest = input.slice(index);
    if (rest.startsWith("`") && span("`", "code")) continue;
    if (rest.startsWith("**") && span("**", "strong")) continue;
    if (rest.startsWith("[")) {
      const link = parseLink(input, index);
      if (link) {
        flush();
        tokens.push(
          isSafeHref(link.href)
            ? { kind: "link", text: link.label, href: link.href }
            : { kind: "text", text: link.label },
        );
        index = link.end;
        continue;
      }
    }
    if (rest.startsWith("\n")) {
      flush();
      tokens.push({ kind: "break" });
      index += 1;
      continue;
    }
    text += input[index];
    index += 1;
  }
  flush();
  return tokens;
}

function renderMarkdown(text: string): ReactNode[] {
  return tokenizeMarkdown(text).map((token, index) => {
    switch (token.kind) {
      case "code":
        return <code key={index}>{token.text}</code>;
      case "strong":
        return <strong key={index}>{token.text}</strong>;
      case "link":
        return (
          <a key={index} href={token.href} target="_blank" rel="noreferrer">
            {token.text}
          </a>
        );
      case "break":
        return <br key={index} />;
      default:
        return <Fragment key={index}>{token.text}</Fragment>;
    }
  });
}

function MiniChart({
  title,
  chart,
}: {
  title: string;
  chart: { type: string; [key: string]: any };
}) {
  if (chart.type === "pie") {
    const segments: { label: string; value: number }[] = chart.segments ?? [];
    const total =
      segments.reduce((sum, segment) => sum + segment.value, 0) || 1;
    return (
      <figure className="wb-chart">
        <figcaption>{title}</figcaption>
        <div className="wb-pie">
          {segments.map((segment, index) => (
            <span
              key={segment.label}
              style={{
                width: `${(segment.value / total) * 100}%`,
                background: PALETTE[index % PALETTE.length],
              }}
            />
          ))}
        </div>
        <ul className="wb-legend">
          {segments.map((segment, index) => (
            <li key={segment.label}>
              <i style={{ background: PALETTE[index % PALETTE.length] }} />
              {segment.label}
              <span>{Math.round((segment.value / total) * 100)}%</span>
            </li>
          ))}
        </ul>
      </figure>
    );
  }

  const categories: string[] = chart.categories ?? [];
  const series: { name: string; values: number[] }[] = chart.series ?? [];
  // A signed scale keeps negative values visible instead of clamping them.
  const values = series.flatMap((item) =>
    item.values.filter((value) => Number.isFinite(value)),
  );
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  // Normalize before subtracting so opposite-sign extremes never overflow to Infinity.
  const scale = Math.max(Math.abs(max), Math.abs(min), 1);
  const nMin = min / scale;
  const nRange = max / scale - nMin || 1;
  const W = 100;
  const H = 40;
  const y = (value: number) => H - ((value / scale - nMin) / nRange) * H;
  const zero = y(0);
  const x = (index: number) =>
    categories.length > 1 ? (index / (categories.length - 1)) * W : W / 2;
  const band = W / Math.max(1, categories.length);
  const barWidth = (band * 0.6) / Math.max(1, series.length);
  const gap = series.length > 1 ? Math.min(1, barWidth * 0.2) : 0;
  const rectWidth = Math.max(0.25, barWidth - gap);

  return (
    <figure className="wb-chart">
      <figcaption>{title}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img">
        {chart.type === "bar"
          ? series.map((item, seriesIndex) =>
              item.values.map((value, index) => {
                if (!Number.isFinite(value)) return null;
                const height = Math.abs(y(value) - zero);
                return (
                  <rect
                    key={`${seriesIndex}-${index}`}
                    x={
                      index * band +
                      band / 2 -
                      (barWidth * series.length) / 2 +
                      barWidth * seriesIndex +
                      gap / 2
                    }
                    y={Math.min(y(value), zero)}
                    width={rectWidth}
                    height={height}
                    rx={Math.min(1, rectWidth / 2, height / 2)}
                    fill={PALETTE[seriesIndex % PALETTE.length]}
                  />
                );
              }),
            )
          : series.map((item, seriesIndex) => {
              const points = item.values
                .map(
                  (value, index) =>
                    `${x(index)},${y(Number.isFinite(value) ? value : 0)}`,
                )
                .join(" ");
              return (
                <polyline
                  key={item.name}
                  points={points}
                  fill="none"
                  stroke={PALETTE[seriesIndex % PALETTE.length]}
                  strokeWidth={1.5}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
      </svg>
      <div className="wb-axis">
        {categories.map((category, index) => (
          <span key={`${category}-${index}`}>{category}</span>
        ))}
      </div>
      <ul className="wb-legend">
        {series.map((item, index) => (
          <li key={item.name}>
            <i style={{ background: PALETTE[index % PALETTE.length] }} />
            {item.name}
          </li>
        ))}
      </ul>
    </figure>
  );
}

const emptyValues = (): Values => Object.create(null) as Values;

export function WebPreview({
  card,
  theme,
}: {
  card: CardElement | null;
  theme: "light" | "dark";
}) {
  const radios = useId();
  const spec: Spec | null = useMemo(
    () => (card ? cardToSpec(card) : null),
    [card],
  );
  const elements = useMemo(
    () => (spec?.elements ?? {}) as Record<string, Element>,
    [spec],
  );
  const root = spec ? elements[spec.root] : undefined;

  // Any button that lists viewers narrows the preview to one of them, the way
  // the adapter filters the card per user before it reaches the browser.
  const viewers = useMemo(() => {
    const ids = new Set<string>();
    for (const element of Object.values(elements)) {
      if (element.type !== "Button" && element.type !== "LinkButton") continue;
      for (const id of element.props.visibleTo ?? []) ids.add(String(id));
    }
    if (ids.size && !ids.has(OTHER_VIEWER)) ids.add(OTHER_VIEWER);
    return [...ids];
  }, [elements]);

  const initialValues = useMemo(() => {
    const next = emptyValues();
    for (const element of Object.values(elements)) {
      if (element.type !== "Select" && element.type !== "RadioSelect") continue;
      if (typeof element.props.initialOption === "string")
        next[String(element.props.id)] = element.props.initialOption;
    }
    return next;
  }, [elements]);

  const [values, setValues] = useState<Values>(initialValues);
  const [seen, setSeen] = useState(initialValues);
  const [action, setAction] = useState<ActionPayload | null>(null);
  const [viewer, setViewer] = useState<string | null>(null);

  // A new card starts a new conversation turn: reset the controls to their
  // initial options, the chosen viewer and the last action.
  if (seen !== initialValues) {
    setSeen(initialValues);
    setValues(initialValues);
    setAction(null);
    setViewer(null);
  }

  const canSee = (element: Element) => {
    const visibleTo: string[] = element.props.visibleTo ?? [];
    if (!viewer || !visibleTo.length) return true;
    return visibleTo.includes(viewer);
  };

  const payload = (
    actionId: string,
    value: string | undefined,
    nextValues: Values,
  ): ActionPayload => {
    const filled: Values = emptyValues();
    for (const [key, entry] of Object.entries(nextValues))
      if (entry !== "") filled[key] = entry;
    return {
      messageId: MESSAGE_ID,
      actionId,
      ...(value ? { value } : {}),
      ...(Object.keys(filled).length ? { values: filled } : {}),
    };
  };

  const setInput = (id: string, value: string) => {
    const next = Object.assign(emptyValues(), values);
    if (value) next[id] = value;
    else delete next[id];
    setValues(next);
    setAction(payload(id, value || undefined, next));
  };

  if (!card || !root)
    return (
      <div className="wb-root" data-theme={theme}>
        <div className="wb-empty">no card yet</div>
      </div>
    );

  const renderChildren = (keys: string[], depth: number): ReactNode =>
    keys.map((key) => (
      <Fragment key={key}>{renderElement(key, depth + 1)}</Fragment>
    ));

  const renderActions = (element: Element) => {
    const controls = element.children
      .map((key) => elements[key])
      .filter((control): control is Element => control !== undefined)
      .filter(canSee);
    if (!controls.length) return null;
    return (
      <div className="wb-actions">
        {controls.map((control, index) => {
          const props = control.props;
          if (control.type === "Select")
            return (
              <label key={index} className="wb-field">
                <span>{props.label}</span>
                <select
                  value={values[String(props.id)] ?? ""}
                  onChange={(event) =>
                    setInput(String(props.id), event.target.value)
                  }
                >
                  {props.placeholder && (
                    <option value="">{props.placeholder}</option>
                  )}
                  {(props.options ?? []).map(
                    (option: { label: string; value: string }) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ),
                  )}
                </select>
              </label>
            );
          if (control.type === "RadioSelect")
            return (
              <fieldset key={index} className="wb-radio">
                <legend>{props.label}</legend>
                {(props.options ?? []).map(
                  (option: { label: string; value: string }) => (
                    <label key={option.value}>
                      <input
                        type="radio"
                        name={`${radios}-${props.id}`}
                        value={option.value}
                        checked={values[String(props.id)] === option.value}
                        onChange={() =>
                          setInput(String(props.id), option.value)
                        }
                      />
                      {option.label}
                    </label>
                  ),
                )}
              </fieldset>
            );
          if (control.type === "LinkButton")
            return (
              <a
                key={index}
                className={`wb-button ${props.style ?? ""}`}
                href={props.url}
                target="_blank"
                rel="noreferrer"
              >
                {props.label}
              </a>
            );
          return (
            <button
              key={index}
              type="button"
              className={`wb-button ${props.style ?? ""}`}
              disabled={props.disabled === true}
              title={props.tooltip}
              onClick={() =>
                setAction(payload(String(props.id), props.value, values))
              }
            >
              {props.label}
            </button>
          );
        })}
      </div>
    );
  };

  const renderElement = (key: string, depth: number): ReactNode => {
    const element = elements[key];
    if (!element || depth > 12) return null;
    const props = element.props;
    switch (element.type) {
      case "Section":
        return (
          <div className="wb-section">
            {renderChildren(element.children, depth)}
          </div>
        );
      case "Text":
        return (
          <p className={`wb-text${props.style ? ` ${props.style}` : ""}`}>
            {renderMarkdown(String(props.content ?? ""))}
          </p>
        );
      case "Link":
        return (
          <p className="wb-text">
            <a href={props.url} target="_blank" rel="noreferrer">
              {props.label}
            </a>
          </p>
        );
      case "Divider":
        return <hr className="wb-divider" />;
      case "Image":
        return (
          <div className="wb-image">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={props.url} alt={props.alt} />
          </div>
        );
      case "Fields":
        return (
          <div className="wb-fields">
            {element.children.map((child) => {
              const field = elements[child];
              if (!field) return null;
              return (
                <div key={child}>
                  <span>{field.props.label}</span>
                  <strong>{String(field.props.value ?? "")}</strong>
                </div>
              );
            })}
          </div>
        );
      case "Table":
        return (
          <div className="wb-table">
            <table>
              <thead>
                <tr>
                  {(props.headers ?? []).map((header: string) => (
                    <th key={header}>{header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(props.rows ?? []).map((row: string[], rowIndex: number) => (
                  <tr key={rowIndex}>
                    {row.map((cell, cellIndex) => (
                      <td key={cellIndex}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "Chart":
        return <MiniChart title={props.title} chart={props.chart} />;
      case "Actions":
        return renderActions(element);
      default:
        return null;
    }
  };

  const viewerLabel = (id: string | null) =>
    id === null ? "unfiltered" : id === OTHER_VIEWER ? `${id} (unlisted)` : id;

  return (
    <div className="wb-root" data-theme={theme}>
      <div className="wb-msg">
        <div className="wb-avatar">J</div>
        <div className="wb-body">
          <div className="wb-meta">
            <span className="wb-name">json-render</span>
            <span className="wb-badge">BOT</span>
            <span className="wb-ts">now</span>
          </div>
          <div className="wb-card">
            {root.props.imageUrl && (
              <div className="wb-cover">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={root.props.imageUrl} alt="" />
              </div>
            )}
            {(root.props.title || root.props.subtitle) && (
              <div className="wb-header">
                {root.props.title && <h2>{root.props.title}</h2>}
                {root.props.subtitle && <p>{root.props.subtitle}</p>}
              </div>
            )}
            {renderChildren(root.children, 0)}
          </div>
          <p className="wb-hint">
            data-card received, cardToSpec() converted it into a spec. Buttons
            and selects post through sendAction.
          </p>
        </div>
      </div>

      {viewers.length > 0 && (
        <div className="wb-viewers">
          <span>viewing as</span>
          <div className="wb-segment">
            <button
              type="button"
              className={viewer === null ? "on" : ""}
              onClick={() => setViewer(null)}
            >
              {viewerLabel(null)}
            </button>
            {viewers.map((id) => (
              <button
                key={id}
                type="button"
                className={viewer === id ? "on" : ""}
                title={
                  id === OTHER_VIEWER
                    ? "a viewer the card hides its buttons from"
                    : undefined
                }
                onClick={() => setViewer(id)}
              >
                {viewerLabel(id)}
              </button>
            ))}
          </div>
          <span className="wb-note">
            the adapter strips visibleTo controls server-side
          </span>
        </div>
      )}

      <div className="wb-footer">
        <div className="wb-values">
          values <code>{JSON.stringify(values)}</code>
        </div>
        <pre className="wb-payload">
          {action
            ? `sendAction(${JSON.stringify(action, null, 2)})`
            : "// click a button or change a select to see the sendAction payload"}
        </pre>
      </div>
    </div>
  );
}
