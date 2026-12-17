import type { Spec } from "@json-render/core";
import type { ModalChild, ModalElement } from "chat";
import * as build from "./elements";
import { modalComponentDefinitions } from "./catalog";
import {
  ACTION_ID_MAX,
  DEFAULT_MAX_ELEMENTS,
  componentDef,
  isElementBudget,
  materialize,
  validateProps,
  type ComponentDefs,
  type Element,
} from "./materialize";

/**
 * Per-modal limits a platform enforces. Slack caps a title at 24 characters
 * and a view at 100 blocks, so passing limits makes toModal reject a spec the
 * platform would truncate or reject instead.
 */
export interface ModalLimits {
  /** Characters in the modal title. */
  title?: number;
  /** Characters in the submit button label. */
  submitLabel?: number;
  /** Characters in the close button label. */
  closeLabel?: number;
  /** Characters in private metadata. */
  privateMetadata?: number;
  /** Text, date and number inputs in the modal. Selects have their own limit. */
  inputs?: number;
  /** Fields per Fields element. */
  fields?: number;
  /** Blocks the modal renders at the top level, for example Slack's 100. */
  blocks?: number;
  /** Options per Select. */
  selectOptions?: number;
  /** Options per RadioSelect. */
  radioOptions?: number;
}

export interface ToModalOptions {
  /** Component definitions. Defaults to the modal components. */
  components?: ComponentDefs;
  /** Platform limits to enforce before opening the modal. */
  limits?: ModalLimits;
  /**
   * Maximum number of elements a spec may expand to after `repeat`. Defaults
   * to 1000.
   */
  maxElements?: number;
}

export class ModalSpecError extends Error {
  constructor(public readonly issues: string[]) {
    super(issues.join("\n"));
    this.name = "ModalSpecError";
  }
}

// What a Modal can hold. Buttons and tables have no place in a dialog, and a
// Field only makes sense inside Fields.
const MODAL_CHILDREN = new Set([
  "TextInput",
  "DateInput",
  "NumberInput",
  "Select",
  "RadioSelect",
  "Text",
  "Fields",
]);

const INPUT_TYPES = new Set(["TextInput", "DateInput", "NumberInput"]);

// Everything a submitted form reports back, keyed by id.
const FORM_CONTROLS = new Set([
  "TextInput",
  "DateInput",
  "NumberInput",
  "Select",
  "RadioSelect",
]);

// Teams strips these keys from the dialog submit payload, so a form field
// using one would lose its value.
const RESERVED_MODAL_IDS = new Set(["__callbackId", "__contextId", "msteams"]);

function validateStructure(
  spec: Spec,
  elements: Record<string, Element>,
  defs: ComponentDefs,
): string[] {
  const issues: string[] = [];
  const root = elements[spec.root];
  if (!root) {
    issues.push(`root "${spec.root}" is not an element`);
    return issues;
  }
  if (root.type !== "Modal") {
    issues.push("root must be a Modal");
    return issues;
  }

  const ids = new Set<string>();
  for (const [key, el] of Object.entries(elements)) {
    if (el.children.length && !componentDef(defs, el.type)?.slots?.length)
      issues.push(`${key}: ${el.type} cannot have children`);
    for (const childKey of el.children) {
      const child = elements[childKey];
      if (!child) {
        issues.push(`${key}: missing child "${childKey}"`);
        continue;
      }
      if (el.type === "Modal" && !MODAL_CHILDREN.has(child.type))
        issues.push(
          `${key}: Modal only holds TextInput, DateInput, NumberInput, Select, RadioSelect, Text and Fields elements`,
        );
      if (el.type === "Fields" && child.type !== "Field")
        issues.push(`${key}: Fields only holds Field elements`);
    }
    if (!FORM_CONTROLS.has(el.type)) continue;
    const id = el.props.id;
    if (typeof id !== "string") continue;
    if (RESERVED_MODAL_IDS.has(id))
      issues.push(
        `${key}: input id ${JSON.stringify(id)} is reserved by Teams; choose another id`,
      );
    if (ids.has(id))
      issues.push(
        `${key}: input id ${JSON.stringify(id)} is used more than once in one Modal; give each input a distinct id`,
      );
    ids.add(id);
    if (id.length > ACTION_ID_MAX)
      issues.push(
        `${key}: input id is ${id.length} characters; an action_id allows at most ${ACTION_ID_MAX}`,
      );
  }
  return issues;
}

/**
 * Drop Fields left without children, for example after a repeat over an empty
 * array. A dialog cannot show an empty field group.
 */
function pruneEmptyGroups(root: Element, elements: Record<string, Element>) {
  root.children = root.children.filter((key) => {
    const el = elements[key];
    return el !== undefined && (el.type !== "Fields" || el.children.length > 0);
  });
}

function validateLimits(
  root: Element,
  elements: Record<string, Element>,
  limits: ModalLimits,
): string[] {
  const issues: string[] = [];
  const over = (value: number, max: number | undefined) =>
    max !== undefined && value > max;
  const p = root.props;

  if (over(p.title.length, limits.title))
    issues.push(`title longer than ${limits.title} characters`);
  if (p.submitLabel && over(p.submitLabel.length, limits.submitLabel))
    issues.push(`submitLabel longer than ${limits.submitLabel} characters`);
  if (p.closeLabel && over(p.closeLabel.length, limits.closeLabel))
    issues.push(`closeLabel longer than ${limits.closeLabel} characters`);
  // Slack keeps private_metadata under 3000 characters.
  if (
    p.privateMetadata &&
    over(p.privateMetadata.length, limits.privateMetadata)
  )
    issues.push(
      `privateMetadata longer than ${limits.privateMetadata} characters`,
    );

  const inputs = Object.values(elements).filter((el) =>
    INPUT_TYPES.has(el.type),
  ).length;
  if (over(inputs, limits.inputs))
    issues.push(`at most ${limits.inputs} inputs`);
  if (over(root.children.length, limits.blocks))
    issues.push(`at most ${limits.blocks} blocks`);
  for (const [key, el] of Object.entries(elements)) {
    if (el.type === "Fields" && over(el.children.length, limits.fields))
      issues.push(`${key}: at most ${limits.fields} fields`);
    if (
      el.type === "Select" &&
      over(el.props.options.length, limits.selectOptions)
    )
      issues.push(`${key}: at most ${limits.selectOptions} options`);
    if (
      el.type === "RadioSelect" &&
      over(el.props.options.length, limits.radioOptions)
    )
      issues.push(`${key}: at most ${limits.radioOptions} options`);
  }
  return issues;
}

function toChild(key: string, elements: Record<string, Element>): ModalChild {
  const el = elements[key]!;
  const p = el.props;
  switch (el.type) {
    case "Text":
      return build.text(p.content, p.style ?? undefined);
    case "Fields":
      return build.fields(
        el.children.map((child) =>
          build.field(
            elements[child]!.props.label,
            elements[child]!.props.value,
          ),
        ),
      );
    case "TextInput":
      return build.textInput({
        id: p.id,
        label: p.label,
        placeholder: p.placeholder ?? undefined,
        initialValue: p.initialValue ?? undefined,
        multiline: p.multiline ?? undefined,
        maxLength: p.maxLength ?? undefined,
        optional: p.optional ?? undefined,
      });
    case "DateInput":
      return build.dateInput({
        id: p.id,
        label: p.label,
        placeholder: p.placeholder ?? undefined,
        initialValue: p.initialValue ?? undefined,
        optional: p.optional ?? undefined,
      });
    case "NumberInput":
      return build.numberInput({
        id: p.id,
        label: p.label,
        placeholder: p.placeholder ?? undefined,
        initialValue: p.initialValue ?? undefined,
        min: p.min ?? undefined,
        max: p.max ?? undefined,
        decimal: p.decimal ?? undefined,
        optional: p.optional ?? undefined,
      });
    case "Select":
      return build.select({
        id: p.id,
        label: p.label,
        options: p.options,
        initialOption: p.initialOption ?? undefined,
        placeholder: p.placeholder ?? undefined,
        optional: p.optional ?? undefined,
        dispatchAction: p.dispatchAction ?? undefined,
      });
    case "RadioSelect":
      return build.radioSelect({
        id: p.id,
        label: p.label,
        options: p.options,
        initialOption: p.initialOption ?? undefined,
        optional: p.optional ?? undefined,
        dispatchAction: p.dispatchAction ?? undefined,
      });
    default:
      throw new ModalSpecError([`${key}: ${el.type} cannot be nested here`]);
  }
}

/**
 * Validate a modal spec and convert it to a Chat SDK ModalElement, which
 * Chat SDK's `openModal` opens as a native dialog on each adapter.
 *
 * Throws ModalSpecError with one readable issue per problem, which is meant to
 * go back to the model so it can correct the spec.
 */
export function toModal(
  spec: Spec,
  options: ToModalOptions = {},
): ModalElement {
  const defs = options.components ?? modalComponentDefinitions;
  if (!spec || typeof spec.root !== "string" || !spec.elements)
    throw new ModalSpecError(["spec needs a root and elements"]);
  const maxElements = options.maxElements ?? DEFAULT_MAX_ELEMENTS;
  if (!isElementBudget(maxElements))
    throw new ModalSpecError(["maxElements must be a positive safe integer"]);
  const {
    elements,
    missing,
    issues: shapeIssues,
    overflowReason,
  } = materialize(spec, maxElements);
  if (overflowReason === "elements")
    throw new ModalSpecError([
      `the spec expands to more than ${maxElements} elements`,
    ]);
  if (overflowReason === "work")
    throw new ModalSpecError([
      "the spec expands past the work budget; reduce child references or repeat sizes",
    ]);
  // Structure and props are independent mistakes, so report both at once.
  let issues = [
    ...shapeIssues,
    ...validateProps(elements, defs as ComponentDefs),
    ...missing.map((key) => `missing element "${key}"`),
    ...validateStructure(spec, elements, defs as ComponentDefs),
  ];
  const root = elements[spec.root];
  if (!issues.length && root) {
    pruneEmptyGroups(root, elements);
    if (!root.children.length)
      issues.push("the Modal needs at least one child");
  }
  if (!issues.length && root && options.limits)
    issues = validateLimits(root, elements, options.limits);
  if (issues.length) throw new ModalSpecError(issues);
  const p = root!.props;
  return build.modal({
    callbackId: p.callbackId,
    title: p.title,
    children: root!.children.map((key) => toChild(key, elements)),
    submitLabel: p.submitLabel ?? undefined,
    closeLabel: p.closeLabel ?? undefined,
    notifyOnClose: p.notifyOnClose ?? undefined,
    privateMetadata: p.privateMetadata ?? undefined,
  });
}
