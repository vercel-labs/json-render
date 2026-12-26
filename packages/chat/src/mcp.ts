import type { Spec } from "@json-render/core";
import type { CardElement, ModalElement } from "chat";
import { toCard } from "./render";
import { toModal, type ModalLimits } from "./modal";

// Bridge between MCP elicitation requests and Chat SDK modals and cards.
// The types mirror the MCP schema subset a chat form can collect, and the
// renderer stays browser safe: it imports `chat` for types only and adds no
// runtime dependency.

/** Primitive string field an MCP client can ask for. */
export interface McpStringSchema {
  type: "string";
  title?: string;
  description?: string;
  minLength?: number;
  maxLength?: number;
  format?: "email" | "uri" | "date" | "date-time";
  default?: string;
  enum?: string[];
  enumNames?: string[];
  oneOf?: Array<{ const: string; title: string }>;
}

/** Primitive numeric field an MCP client can ask for. */
export interface McpNumberSchema {
  type: "number" | "integer";
  title?: string;
  description?: string;
  minimum?: number;
  maximum?: number;
  default?: number;
}

/** Primitive boolean field an MCP client can ask for. */
export interface McpBooleanSchema {
  type: "boolean";
  title?: string;
  description?: string;
  default?: boolean;
}

/**
 * Multi-select enum shape SDK v2 allows. The bridge rejects it at runtime
 * because chat modals collect one value per input, but accepting the shape
 * keeps `ElicitRequestFormParams` assignable without a cast.
 */
export interface McpArraySchema {
  type: "array";
  [key: string]: unknown;
}

/** Any other primitive shape the bridge rejects at runtime. */
export interface McpUnsupportedSchema {
  type: string;
  [key: string]: unknown;
}

/** Flat primitive a chat form can collect. */
export type McpPrimitiveSchema =
  | McpStringSchema
  | McpNumberSchema
  | McpBooleanSchema;

/**
 * A property schema as it arrives from MCP. Includes array and unknown shapes
 * so SDK request types assign directly; `validateFlatElicitationSchema` rejects
 * everything outside `McpPrimitiveSchema`.
 */
export type McpPropertySchema =
  | McpPrimitiveSchema
  | McpArraySchema
  | McpUnsupportedSchema;

/** Form-mode elicitation request. */
export interface McpElicitationFormRequest {
  mode?: "form";
  message: string;
  requestedSchema: {
    type: "object";
    properties: Record<string, McpPropertySchema>;
    required?: string[];
  };
}

/** URL-mode elicitation request. */
export interface McpElicitationUrlRequest {
  mode: "url";
  message: string;
  url: string;
  elicitationId: string;
}

export type McpElicitationRequest =
  | McpElicitationFormRequest
  | McpElicitationUrlRequest;

/**
 * Result an MCP client reports for an elicitation request. The index signature
 * matches SDK v2's `ElicitResult`, which is built with a loose object schema.
 */
export interface McpElicitationResult {
  [key: string]: unknown;
  action: "accept" | "decline" | "cancel";
  content?: Record<string, string | number | boolean>;
}

/** Maps a Chat SDK modal input id to the schema property it fills. */
export interface ElicitationFieldMapping {
  inputId: string;
  property: string;
}

export interface ElicitationToModalOptions {
  /** Callback id the platform reports on submit. */
  callbackId: string;
  /** Modal title. Defaults to "Input required". */
  title?: string;
  /** Submit button label. */
  submitLabel?: string;
  /** Close button label. */
  closeLabel?: string;
  /**
   * Opaque caller-managed state handle, for example a signed session or
   * elicitation id stored in a Chat SDK StateAdapter. Never put a schema hash
   * or other untrusted input here.
   */
  privateMetadata?: string;
  /**
   * Report a dismissed modal through onModalClose. Defaults to true so the MCP
   * request is cancelled instead of hanging.
   */
  notifyOnClose?: boolean;
  /** Platform limits to enforce before opening the modal. */
  limits?: ModalLimits;
  /**
   * Allow `http:` in URL-mode elicitation. Defaults to false, which accepts
   * `https:` only. `mailto:`, `javascript:` and `data:` are always rejected.
   */
  allowHttpUrl?: boolean;
  /** Action id for the URL-mode card's Decline button. */
  declineActionId?: string;
}

/** A compiled elicitation: either a modal form or a URL card. */
export type ElicitationCompiled =
  | {
      kind: "modal";
      modal: ModalElement;
      spec: Spec;
      fieldMap: ElicitationFieldMapping[];
    }
  | {
      kind: "card";
      card: CardElement;
      spec: Spec;
      elicitationId: string;
    };

/** Outcome of validating submitted values. Errors are keyed by input id. */
export type ElicitationValidation =
  | { ok: true; result: McpElicitationResult }
  | { ok: false; errors: Record<string, string> };

/** Raised when an elicitation request cannot become a chat form. */
export class ElicitationError extends Error {
  constructor(public readonly issues: string[]) {
    super(issues.join("\n"));
    this.name = "ElicitationError";
  }
}

const MAX_SCHEMA_PROPERTIES = 100;
const MAX_PROPERTY_NAME_LENGTH = 256;
const MAX_SCHEMA_OPTIONS = 100;
const MAX_DIAGNOSTIC_VALUE_LENGTH = 80;
const MAX_DIAGNOSTIC_LENGTH = 1024;
const MAX_DIAGNOSTICS = 32;
const MAX_DIAGNOSTIC_BYTES = 8192;
const DIAGNOSTIC_LIMIT =
  "Schema validation stopped: diagnostic budget exhausted";
const UTF8_ENCODER = new TextEncoder();

function diagnosticValue(value: unknown): string {
  if (typeof value === "string") {
    const preview =
      value.length > MAX_DIAGNOSTIC_VALUE_LENGTH
        ? `${value.slice(0, MAX_DIAGNOSTIC_VALUE_LENGTH)}...`
        : value;
    return JSON.stringify(preview);
  }
  if (typeof value === "object" && value !== null)
    return Array.isArray(value) ? "[array]" : "[object]";
  return String(value);
}

class SchemaDiagnostics {
  readonly values: string[] = [];
  private bytes = 0;

  push(issue: string): void {
    const bounded =
      issue.length > MAX_DIAGNOSTIC_LENGTH
        ? `${issue.slice(0, MAX_DIAGNOSTIC_LENGTH - 3)}...`
        : issue;
    const bytes = UTF8_ENCODER.encode(bounded).length + 1;
    if (
      this.values.length >= MAX_DIAGNOSTICS - 1 ||
      this.bytes + bytes + DIAGNOSTIC_LIMIT.length > MAX_DIAGNOSTIC_BYTES
    ) {
      throw new ElicitationError([...this.values, DIAGNOSTIC_LIMIT]);
    }
    this.values.push(bounded);
    this.bytes += bytes;
  }
}

const OPTION_VALUE_MAX = 150;
const MAX_MESSAGE_LENGTH = 3000;
const MAX_URL_LENGTH = 3000;
const MAX_ELICITATION_ID = 2000;
const MAX_SUBMITTED_STRING = 10_000;
const DEFAULT_TITLE = "Input required";
const DEFAULT_DECLINE_ACTION_ID = "mcp-elicit-decline";

const PROPERTY_TYPES = new Set(["string", "number", "integer", "boolean"]);
const STRING_FORMATS = new Set(["email", "uri", "date", "date-time"]);

// Teams strips these action ids from a dialog payload, so a Decline button
// using one would lose its value.
const TEAMS_RESERVED_ACTION_IDS = new Set([
  "__auto_submit",
  "actionId",
  "msteams",
  "value",
]);

// Object.prototype names corrupt a plain property bag, so refuse them before
// they reach a spec or a validation result.
const RESERVED_NAMES = new Set(["__proto__", "prototype", "constructor"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNonNegativeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isLeapYear = (year: number) =>
  year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isRealDate(year: number, month: number, day: number) {
  if (month < 1 || month > 12 || day < 1) return false;
  const max = month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1]!;
  return day <= max;
}

/** Strict `YYYY-MM-DD` with a real calendar day behind it. */
function isIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  return isRealDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

const ISO_DATE_TIME =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?:\.\d{1,9})?(?<zone>Z|(?<sign>[+-])(?<zoneHour>\d{2}):(?<zoneMinute>\d{2}))$/;

/** Strict RFC 3339 date-time with seconds, an optional fraction and a zone. */
function isIsoDateTime(value: string): boolean {
  const groups = ISO_DATE_TIME.exec(value)?.groups;
  if (!groups) return false;
  if (
    !isRealDate(Number(groups.year), Number(groups.month), Number(groups.day))
  )
    return false;
  if (
    Number(groups.hour) > 23 ||
    Number(groups.minute) > 59 ||
    Number(groups.second) > 59
  )
    return false;
  if (
    groups.zoneHour !== undefined &&
    (Number(groups.zoneHour) > 23 || Number(groups.zoneMinute) > 59)
  )
    return false;
  return true;
}

const EMAIL_LOCAL_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.!#$%&'*+/=?^_`{|}~-";

function isWhitespace(code: number): boolean {
  return (
    code === 9 ||
    code === 10 ||
    code === 11 ||
    code === 12 ||
    code === 13 ||
    code === 32 ||
    code === 0xa0 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function isAsciiDomainLabel(label: string): boolean {
  if (label.length === 0 || label.length > 63) return false;
  if (label.startsWith("-") || label.endsWith("-")) return false;
  for (const char of label) {
    const code = char.charCodeAt(0);
    const alphanumeric =
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122);
    if (!alphanumeric && char !== "-") return false;
  }
  return true;
}

/**
 * Linear-time email check with no backtracking: length cap, no whitespace,
 * exactly one `@`, a bounded local part, and dot-separated ASCII labels.
 */
function isEmail(value: string): boolean {
  if (value.length === 0 || value.length > 320) return false;
  for (const char of value) if (isWhitespace(char.charCodeAt(0))) return false;
  const parts = value.split("@");
  if (parts.length !== 2) return false;
  const [local = "", domain = ""] = parts;
  if (local.length === 0 || local.length > 64) return false;
  if (local.startsWith(".") || local.endsWith(".") || local.includes(".."))
    return false;
  for (const char of local) if (!EMAIL_LOCAL_CHARS.includes(char)) return false;
  if (domain.length === 0 || domain.length > 255) return false;
  const labels = domain.split(".");
  if (labels.length < 2) return false;
  for (const label of labels) if (!isAsciiDomainLabel(label)) return false;
  return true;
}

// Reject a decimal that a double cannot represent exactly, such as
// "1.00000000000000001", instead of silently rounding it.
function isExactDecimal(raw: string, value: number): boolean {
  if (!Number.isFinite(value) || Math.abs(value) >= 1e21) return false;
  const [integer = "", fraction = ""] = raw.split(".");
  if (fraction.length > 100) return false;
  const normalized = integer.replace(/^(-?)0+(?=\d)/, "$1");
  const expected = fraction.length ? `${normalized}.${fraction}` : normalized;
  const actual = fraction.length
    ? value.toFixed(fraction.length)
    : String(value);
  return actual === expected;
}

/** A number whose default can round-trip through a plain decimal string. */
function isPlainDecimal(value: number): boolean {
  if (!Number.isFinite(value)) return false;
  const text = String(value);
  return !text.includes("e") && !text.includes("E");
}

/** Any absolute URI `new URL` can parse, per RFC 3986. */
function isUri(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

function matchesStringFormat(format: string, value: string): boolean {
  switch (format) {
    case "date":
      return isIsoDate(value);
    case "email":
      return isEmail(value);
    case "uri":
      return isUri(value);
    case "date-time":
      return isIsoDateTime(value);
    default:
      return false;
  }
}

/** JSON Schema counts string lengths in Unicode code points, not UTF-16 units. */
function codePointLength(value: string): number {
  let count = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      i + 1 < value.length &&
      value.charCodeAt(i + 1) >= 0xdc00 &&
      value.charCodeAt(i + 1) <= 0xdfff
    ) {
      i += 1;
    }
    count += 1;
  }
  return count;
}

const MESSAGE_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  "[": "&#91;",
  "]": "&#93;",
};

/**
 * Neutralize markdown and Slack mrkdwn so a server message cannot inject a
 * link, a mention such as `<!channel>`, or raw HTML.
 */
function escapeMessage(value: string): string {
  return value.replace(/[&<>\[\]]/g, (char) => MESSAGE_ESCAPES[char]!);
}

function enumOptions(
  schema: McpStringSchema,
): Array<{ value: string; label: string }> | undefined {
  if (schema.oneOf) {
    return schema.oneOf.map((option) => ({
      value: option.const,
      label: option.title.trim() || option.const,
    }));
  }
  if (schema.enum) {
    return schema.enum.map((value, index) => ({
      value,
      label: schema.enumNames?.[index]?.trim() || value,
    }));
  }
  return undefined;
}

function validateOptions(
  options: unknown[],
  at: string,
  issues: SchemaDiagnostics,
): void {
  if (options.length === 0) {
    issues.push(`${at}: needs at least one option`);
    return;
  }
  const seen = new Set<string>();
  for (const option of options) {
    if (typeof option !== "string") {
      issues.push(`${at}: option values must be non-empty strings`);
      continue;
    }
    if (option.length > OPTION_VALUE_MAX) {
      issues.push(
        `${at}: option value is ${option.length} characters; at most ${OPTION_VALUE_MAX} are allowed`,
      );
      continue;
    }
    if (option.trim().length === 0) {
      issues.push(`${at}: option values must be non-empty strings`);
    } else if (seen.has(option)) {
      issues.push(`${at}: duplicate option value ${JSON.stringify(option)}`);
    } else {
      seen.add(option);
    }
  }
}

/**
 * Reject any schema a chat form cannot render. Covers both compile time (in
 * `elicitationToModal`) and submission time, so a request that arrives without
 * a modal still fails loudly instead of silently accepting bad values.
 */
export function validateFlatElicitationSchema(
  request: McpElicitationFormRequest,
): void {
  const issues = new SchemaDiagnostics();
  const schema: unknown = request?.requestedSchema;
  if (!isRecord(schema)) {
    throw new ElicitationError(["requestedSchema must be an object"]);
  }
  if (schema.type !== "object")
    issues.push('requestedSchema.type must be "object"');
  const properties: unknown = schema.properties;
  if (!isRecord(properties)) {
    throw new ElicitationError([
      "requestedSchema.properties must be an object",
    ]);
  }
  const entries: Array<[string, unknown]> = [];
  for (const key in properties) {
    if (!Object.hasOwn(properties, key)) continue;
    if (entries.length >= MAX_SCHEMA_PROPERTIES)
      throw new ElicitationError([
        `requestedSchema.properties allows at most ${MAX_SCHEMA_PROPERTIES} properties`,
      ]);
    entries.push([key, properties[key]]);
  }
  if (entries.length === 0)
    issues.push("requestedSchema.properties is empty; a form needs an input");

  const required: unknown = schema.required;
  if (Array.isArray(required) && required.length > MAX_SCHEMA_PROPERTIES)
    throw new ElicitationError([
      `requestedSchema.required allows at most ${MAX_SCHEMA_PROPERTIES} names`,
    ]);
  if (required !== undefined) {
    if (
      !Array.isArray(required) ||
      required.some((name) => typeof name !== "string")
    )
      issues.push("requestedSchema.required must be an array of strings");
    else
      for (const name of required) {
        if (typeof name === "string" && name.length > MAX_PROPERTY_NAME_LENGTH)
          issues.push(
            `requestedSchema.required names allow at most ${MAX_PROPERTY_NAME_LENGTH} characters`,
          );
        else if (!Object.hasOwn(properties, name))
          issues.push(
            `requestedSchema.required references unknown property ${diagnosticValue(name)}`,
          );
      }
  }

  for (const [property, raw] of entries) {
    if (property.length > MAX_PROPERTY_NAME_LENGTH)
      throw new ElicitationError([
        `property names allow at most ${MAX_PROPERTY_NAME_LENGTH} characters`,
      ]);
    const at = `requestedSchema.properties[${diagnosticValue(property)}]`;
    if (RESERVED_NAMES.has(property))
      issues.push(`${at}: property name is reserved`);
    if (!isRecord(raw)) {
      issues.push(`${at}: must be a schema object`);
      continue;
    }
    for (const key of ["enum", "oneOf", "enumNames"] as const) {
      if (Array.isArray(raw[key]) && raw[key].length > MAX_SCHEMA_OPTIONS)
        throw new ElicitationError([
          `${at}.${key} allows at most ${MAX_SCHEMA_OPTIONS} options`,
        ]);
    }
    const type = raw.type;
    if (typeof type !== "string" || !PROPERTY_TYPES.has(type)) {
      issues.push(
        `${at}: unsupported type ${diagnosticValue(type)}; use string, number, integer or boolean`,
      );
      continue;
    }
    if (raw.title !== undefined && typeof raw.title !== "string")
      issues.push(`${at}.title must be a string`);
    if (raw.description !== undefined && typeof raw.description !== "string")
      issues.push(`${at}.description must be a string`);

    if (type === "string") {
      const { minLength, maxLength, format, default: fallback } = raw;
      if (minLength !== undefined && !isNonNegativeInteger(minLength))
        issues.push(`${at}.minLength must be a non-negative integer`);
      if (
        maxLength !== undefined &&
        (!isNonNegativeInteger(maxLength) || maxLength < 1)
      )
        issues.push(`${at}.maxLength must be a positive integer`);
      if (
        isNonNegativeInteger(minLength) &&
        isNonNegativeInteger(maxLength) &&
        minLength > maxLength
      )
        issues.push(`${at}: minLength is greater than maxLength`);
      if (
        format !== undefined &&
        (typeof format !== "string" || !STRING_FORMATS.has(format))
      )
        issues.push(
          `${at}.format must be email, uri, date or date-time when present`,
        );

      const hasEnum = raw.enum !== undefined;
      const hasOneOf = raw.oneOf !== undefined;
      if (hasEnum && hasOneOf)
        issues.push(`${at}: use either enum or oneOf, not both`);
      let allowed: string[] | undefined;
      if (hasEnum) {
        if (!Array.isArray(raw.enum))
          issues.push(`${at}.enum must be an array of strings`);
        else {
          validateOptions(raw.enum, `${at}.enum`, issues);
          allowed = raw.enum;
        }
        if (
          raw.enumNames !== undefined &&
          (!Array.isArray(raw.enumNames) ||
            raw.enumNames.some((name) => typeof name !== "string"))
        )
          issues.push(`${at}.enumNames must be an array of strings`);
      }
      if (hasOneOf) {
        if (!Array.isArray(raw.oneOf) || raw.oneOf.length === 0)
          issues.push(`${at}.oneOf must be a non-empty array`);
        else {
          const values: string[] = [];
          for (const [index, option] of (raw.oneOf as unknown[]).entries()) {
            const optionAt = `${at}.oneOf[${index}]`;
            if (!isRecord(option)) {
              issues.push(`${optionAt}: must be an object`);
              continue;
            }
            if (typeof option.const !== "string")
              issues.push(`${optionAt}.const must be a string`);
            else values.push(option.const);
            if (typeof option.title !== "string")
              issues.push(`${optionAt}.title must be a string`);
          }
          validateOptions(values, `${at}.oneOf`, issues);
          allowed = values;
        }
      }
      if (fallback !== undefined) {
        if (typeof fallback !== "string")
          issues.push(`${at}.default must be a string`);
        else {
          if (allowed && !allowed.includes(fallback))
            issues.push(
              `${at}.default must match one of the option values when the field has enum or oneOf`,
            );
          const fallbackLength =
            isNonNegativeInteger(minLength) ||
            (isNonNegativeInteger(maxLength) && maxLength >= 1)
              ? codePointLength(fallback)
              : 0;
          if (isNonNegativeInteger(minLength) && fallbackLength < minLength)
            issues.push(`${at}.default is shorter than minLength`);
          if (
            isNonNegativeInteger(maxLength) &&
            maxLength >= 1 &&
            fallbackLength > maxLength
          )
            issues.push(`${at}.default is longer than maxLength`);
          if (
            typeof format === "string" &&
            STRING_FORMATS.has(format) &&
            !matchesStringFormat(format, fallback)
          )
            issues.push(`${at}.default must be a valid ${format} value`);
        }
      }
    } else if (type === "number" || type === "integer") {
      if (raw.enum !== undefined || raw.oneOf !== undefined)
        issues.push(
          `${at}: enum and oneOf are only supported on string fields`,
        );
      const { minimum, maximum, default: fallback } = raw;
      if (minimum !== undefined && !isFiniteNumber(minimum))
        issues.push(`${at}.minimum must be a finite number`);
      if (maximum !== undefined && !isFiniteNumber(maximum))
        issues.push(`${at}.maximum must be a finite number`);
      if (isFiniteNumber(minimum) && isFiniteNumber(maximum)) {
        if (minimum > maximum)
          issues.push(`${at}: minimum is greater than maximum`);
        else if (type === "integer" && Math.ceil(minimum) > Math.floor(maximum))
          issues.push(`${at}: leaves no integer between minimum and maximum`);
      }
      if (fallback !== undefined) {
        if (!isFiniteNumber(fallback))
          issues.push(`${at}.default must be a finite number`);
        else if (type === "integer" && !Number.isSafeInteger(fallback))
          issues.push(`${at}.default must be an integer`);
        else if (!isPlainDecimal(fallback))
          issues.push(
            `${at}.default must be representable without exponent notation`,
          );
        else if (isFiniteNumber(minimum) && fallback < minimum)
          issues.push(`${at}.default is less than minimum`);
        else if (isFiniteNumber(maximum) && fallback > maximum)
          issues.push(`${at}.default is greater than maximum`);
      }
    } else if (type === "boolean") {
      if (raw.enum !== undefined || raw.oneOf !== undefined)
        issues.push(
          `${at}: enum and oneOf are only supported on string fields`,
        );
      const fallback = raw.default;
      if (fallback !== undefined && typeof fallback !== "boolean")
        issues.push(`${at}.default must be a boolean`);
    }
  }

  if (issues.values.length) throw new ElicitationError(issues.values);
}

function compileUrlElicitation(
  request: McpElicitationUrlRequest,
  options: ElicitationToModalOptions,
): ElicitationCompiled {
  const rawUrl: unknown = request.url;
  if (typeof rawUrl !== "string")
    throw new ElicitationError(["url must be a string"]);
  if (rawUrl.length > MAX_URL_LENGTH)
    throw new ElicitationError([
      `url is too long; at most ${MAX_URL_LENGTH} characters are allowed`,
    ]);
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ElicitationError(["url is not a valid absolute URL"]);
  }
  if (parsed.username || parsed.password)
    throw new ElicitationError(["url must not include credentials"]);
  if (
    parsed.protocol !== "https:" &&
    !(options.allowHttpUrl === true && parsed.protocol === "http:")
  )
    throw new ElicitationError([
      `url must use https:${options.allowHttpUrl === true ? " or http:" : ""}, got ${diagnosticValue(parsed.protocol)}`,
    ]);

  const normalizedUrl = parsed.toString();
  if (normalizedUrl.length > MAX_URL_LENGTH)
    throw new ElicitationError([
      `url is too long; at most ${MAX_URL_LENGTH} characters are allowed`,
    ]);
  if (
    typeof request.elicitationId !== "string" ||
    request.elicitationId.length === 0
  )
    throw new ElicitationError(["elicitationId must be a non-empty string"]);
  if (request.elicitationId.length > MAX_ELICITATION_ID)
    throw new ElicitationError([
      `elicitationId allows at most ${MAX_ELICITATION_ID} characters`,
    ]);

  const declineActionId = options.declineActionId ?? DEFAULT_DECLINE_ACTION_ID;
  if (typeof declineActionId !== "string" || declineActionId.length === 0)
    throw new ElicitationError(["declineActionId must be a non-empty string"]);
  if (TEAMS_RESERVED_ACTION_IDS.has(declineActionId))
    throw new ElicitationError([
      `declineActionId ${JSON.stringify(declineActionId)} is reserved by Teams; choose another id`,
    ]);

  const hasMessage = request.message.trim().length > 0;
  const spec: Spec = {
    root: "card",
    elements: {
      card: {
        type: "Card",
        props: {},
        children: hasMessage
          ? ["message", "origin", "actions"]
          : ["origin", "actions"],
      },
      ...(hasMessage
        ? {
            message: {
              type: "Text",
              props: { content: escapeMessage(request.message) },
              children: [],
            },
          }
        : {}),
      origin: {
        type: "Text",
        props: { content: escapeMessage(parsed.origin), style: "muted" },
        children: [],
      },
      actions: {
        type: "Actions",
        props: {},
        children: ["open", "decline"],
      },
      open: {
        type: "LinkButton",
        props: { label: "Open link", url: normalizedUrl },
        children: [],
      },
      decline: {
        type: "Button",
        props: {
          id: declineActionId,
          label: "Decline",
          style: "danger",
          value: request.elicitationId,
        },
        children: [],
      },
    },
  };

  return {
    kind: "card",
    card: toCard(spec),
    spec,
    elicitationId: request.elicitationId,
  };
}

function inputElement(
  property: string,
  schema: McpPrimitiveSchema,
  inputId: string,
  optional: boolean,
): { type: string; props: Record<string, unknown> } {
  const label = schema.title?.trim() || property;
  const placeholder =
    schema.description && schema.description.trim()
      ? schema.description
      : undefined;
  const base = {
    id: inputId,
    label,
    optional,
    ...(placeholder === undefined ? {} : { placeholder }),
  };

  if (schema.type === "boolean") {
    return {
      type: "RadioSelect",
      props: {
        ...base,
        options: [
          { label: "Yes", value: "true" },
          { label: "No", value: "false" },
        ],
        ...(schema.default === undefined
          ? {}
          : { initialOption: String(schema.default) }),
      },
    };
  }

  if (schema.type !== "string") {
    return {
      type: "NumberInput",
      props: {
        ...base,
        decimal: schema.type === "number",
        ...(schema.default === undefined
          ? {}
          : { initialValue: schema.default }),
        ...(schema.minimum === undefined ? {} : { min: schema.minimum }),
        ...(schema.maximum === undefined ? {} : { max: schema.maximum }),
      },
    };
  }

  const options = enumOptions(schema);
  if (options) {
    const type = options.length <= 3 ? "RadioSelect" : "Select";
    return {
      type,
      props: {
        ...base,
        options:
          type === "RadioSelect"
            ? options.map((option) => ({
                ...option,
                label: escapeMessage(option.label),
              }))
            : options,
        ...(schema.default === undefined
          ? {}
          : { initialOption: schema.default }),
      },
    };
  }

  if (schema.format === "date") {
    return {
      type: "DateInput",
      props: {
        ...base,
        ...(schema.default !== undefined && isIsoDate(schema.default)
          ? { initialValue: schema.default }
          : {}),
      },
    };
  }

  return {
    type: "TextInput",
    props: {
      ...base,
      multiline:
        schema.maxLength !== undefined && schema.maxLength > 200
          ? true
          : undefined,
      ...(schema.maxLength === undefined
        ? {}
        : { maxLength: schema.maxLength }),
      ...(schema.default === undefined ? {} : { initialValue: schema.default }),
    },
  };
}

/**
 * Compile an MCP elicitation request into a Chat SDK modal or card.
 *
 * Form mode becomes a `ModalElement` with one input per flat schema property.
 * URL mode becomes a `CardElement` that links out and reports a decline.
 * Throws `ElicitationError` for a schema that cannot be a chat form, and lets
 * `ModalSpecError` and `CardSpecError` propagate when the compiled spec breaks
 * a platform limit.
 */
export function elicitationToModal(
  request: McpElicitationRequest,
  options: ElicitationToModalOptions,
): ElicitationCompiled {
  if (typeof request.message !== "string")
    throw new ElicitationError(["message must be a string"]);
  if (request.message.length > MAX_MESSAGE_LENGTH)
    throw new ElicitationError([
      `message allows at most ${MAX_MESSAGE_LENGTH} characters`,
    ]);
  if (request.mode === "url") return compileUrlElicitation(request, options);
  if (request.mode !== undefined && request.mode !== "form")
    throw new ElicitationError([
      `unsupported elicitation mode ${diagnosticValue(request.mode)}`,
    ]);

  const form = request as McpElicitationFormRequest;
  validateFlatElicitationSchema(form);

  const required = new Set(form.requestedSchema.required ?? []);
  const elements: Spec["elements"] = {};
  const children: string[] = [];
  const fieldMap: ElicitationFieldMapping[] = [];

  let index = 0;
  for (const [property, schema] of Object.entries(
    form.requestedSchema.properties,
  )) {
    const inputId = `f_${index}`;
    index += 1;
    elements[inputId] = {
      ...inputElement(
        property,
        schema as McpPrimitiveSchema,
        inputId,
        !required.has(property),
      ),
      children: [],
    };
    children.push(inputId);
    fieldMap.push({ inputId, property });
  }

  if (form.message.trim()) {
    elements.message = {
      type: "Text",
      props: { content: escapeMessage(form.message) },
      children: [],
    };
    children.unshift("message");
  }

  elements.modal = {
    type: "Modal",
    props: {
      callbackId: options.callbackId,
      title: options.title ?? DEFAULT_TITLE,
      notifyOnClose: options.notifyOnClose ?? true,
      ...(options.submitLabel === undefined
        ? {}
        : { submitLabel: options.submitLabel }),
      ...(options.closeLabel === undefined
        ? {}
        : { closeLabel: options.closeLabel }),
      ...(options.privateMetadata === undefined
        ? {}
        : { privateMetadata: options.privateMetadata }),
    },
    children,
  };

  const spec: Spec = { root: "modal", elements };
  const modal = toModal(spec, { limits: options.limits });
  return { kind: "modal", modal, spec, fieldMap };
}

function submissionError(label: string, message: string): string {
  return `${label} ${message}`;
}

function formatDescription(format: string): string {
  switch (format) {
    case "date":
      return "must be a YYYY-MM-DD date";
    case "email":
      return "must be a valid email address";
    case "uri":
      return "must be a valid URI";
    case "date-time":
      return "must be an RFC 3339 date-time with a timezone";
    default:
      return "has an invalid format";
  }
}

/**
 * Validate values submitted by a Chat SDK modal against a form elicitation.
 *
 * Values are keyed by input id (`f_0`, `f_1`, ...). Accepted content is keyed
 * by schema property name, and errors are keyed by input id so they can be
 * returned as `{ action: "errors", errors }`. Unknown and inherited keys are
 * dropped.
 */
export function validateElicitationSubmission(
  request: McpElicitationFormRequest,
  values: Record<string, string | undefined>,
): ElicitationValidation {
  validateFlatElicitationSchema(request);

  const errors: Record<string, string> = {};
  const content: Record<string, string | number | boolean> = Object.create(
    null,
  ) as Record<string, string | number | boolean>;
  const required = new Set(request.requestedSchema.required ?? []);
  const entries = Object.entries(request.requestedSchema.properties);
  const source = (values ?? {}) as Record<string, unknown>;

  const fail = (inputId: string, message: string) => {
    if (!Object.hasOwn(errors, inputId)) errors[inputId] = message;
  };

  entries.forEach(([property, rawSchema], index) => {
    const inputId = `f_${index}`;
    const schema = rawSchema as McpPrimitiveSchema;
    const label = schema.title?.trim() || property;

    const own = Object.hasOwn(source, inputId);
    const submitted: unknown = own ? source[inputId] : undefined;
    if (submitted !== undefined && typeof submitted !== "string") {
      fail(inputId, `${label} must be a string`);
      return;
    }
    const raw = submitted as string | undefined;
    if (raw === undefined) {
      if (required.has(property)) fail(inputId, `${label} is required`);
      return;
    }

    const declaredMaxLength =
      schema.type === "string" ? schema.maxLength : undefined;
    // Fast UTF-16 unit guard before trimming, counting code points, or parsing:
    // every code point takes at most two UTF-16 code units.
    const unitCap =
      declaredMaxLength !== undefined
        ? Math.min(declaredMaxLength * 2, MAX_SUBMITTED_STRING * 2)
        : MAX_SUBMITTED_STRING;
    if (raw.length > unitCap) {
      fail(
        inputId,
        submissionError(
          label,
          declaredMaxLength !== undefined
            ? `must be at most ${declaredMaxLength} characters`
            : "is too long",
        ),
      );
      return;
    }

    if (raw.trim() === "") {
      if (required.has(property)) fail(inputId, `${label} is required`);
      return;
    }

    if (schema.type === "boolean") {
      if (raw === "true") content[property] = true;
      else if (raw === "false") content[property] = false;
      else fail(inputId, submissionError(label, "must be true or false"));
      return;
    }

    if (schema.type !== "string") {
      const pattern = schema.type === "integer" ? /^-?\d+$/ : /^-?\d+(\.\d+)?$/;
      if (!pattern.test(raw)) {
        fail(
          inputId,
          submissionError(
            label,
            schema.type === "integer"
              ? "must be a whole number"
              : "must be a decimal number",
          ),
        );
        return;
      }
      const value = Number(raw);
      if (
        (schema.type === "integer" && !Number.isSafeInteger(value)) ||
        (schema.type === "number" && !isExactDecimal(raw, value))
      ) {
        fail(inputId, submissionError(label, "must be a number"));
        return;
      }
      if (schema.minimum !== undefined && value < schema.minimum) {
        fail(
          inputId,
          submissionError(label, `must be at least ${schema.minimum}`),
        );
        return;
      }
      if (schema.maximum !== undefined && value > schema.maximum) {
        fail(
          inputId,
          submissionError(label, `must be at most ${schema.maximum}`),
        );
        return;
      }
      content[property] = value;
      return;
    }

    const options = enumOptions(schema);
    if (options) {
      const allowed = new Set(options.map((option) => option.value));
      if (!allowed.has(raw)) {
        fail(
          inputId,
          submissionError(
            label,
            `must be one of ${options.map((option) => option.value).join(", ")}`,
          ),
        );
        return;
      }
    }

    const charLength =
      schema.minLength !== undefined || schema.maxLength !== undefined
        ? codePointLength(raw)
        : 0;
    if (schema.minLength !== undefined && charLength < schema.minLength) {
      fail(
        inputId,
        submissionError(
          label,
          `must be at least ${schema.minLength} characters`,
        ),
      );
      return;
    }
    if (schema.maxLength !== undefined && charLength > schema.maxLength) {
      fail(
        inputId,
        submissionError(
          label,
          `must be at most ${schema.maxLength} characters`,
        ),
      );
      return;
    }
    if (
      schema.format !== undefined &&
      !matchesStringFormat(schema.format, raw)
    ) {
      fail(inputId, submissionError(label, formatDescription(schema.format)));
      return;
    }
    content[property] = raw;
  });

  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, result: { action: "accept", content } };
}

/** Result that cancels the pending MCP request. */
export function elicitationCancelledResult(): McpElicitationResult {
  return { action: "cancel" };
}

/** Result that declines the pending MCP request. */
export function elicitationDeclinedResult(): McpElicitationResult {
  return { action: "decline" };
}
