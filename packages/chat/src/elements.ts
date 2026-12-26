import type {
  ActionsElement,
  ButtonElement,
  CardChild,
  CardElement,
  ChartElement,
  DateInputElement,
  DividerElement,
  FieldElement,
  FieldsElement,
  ImageElement,
  LinkButtonElement,
  LinkElement,
  ModalElement,
  NumberInputElement,
  RadioSelectElement,
  SectionElement,
  SelectElement,
  TableElement,
  TextElement,
  TextInputElement,
} from "chat";

// Plain object builders with the same shape as Chat SDK's card factories.
// `chat` is imported for types only: its main entry pulls in Node built-ins,
// and these builders keep the renderer usable in the browser.

// Optional props stay out of the plain object until they have a value, so
// adapters never see a key that is present but undefined.
const provided = <T extends object>(value: T): T =>
  Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  ) as T;

export const card = (
  options: Pick<CardElement, "title" | "subtitle" | "imageUrl"> & {
    children: CardChild[];
  },
): CardElement => ({ type: "card", ...options });

export const text = (
  content: string,
  style?: TextElement["style"],
): TextElement => ({ type: "text", content, style });

export const image = (url: string, alt?: string): ImageElement => ({
  type: "image",
  url,
  alt,
});

export const divider = (): DividerElement => ({ type: "divider" });

// Older Chat SDK adapters ignore layout hints and keep the section's content.
export type SectionLayout = "stack" | "columns" | "carousel";
export const section = (
  children: CardChild[],
  layout?: SectionLayout,
): SectionElement & { layout?: SectionLayout } => ({
  type: "section",
  children,
  ...(layout ? { layout } : {}),
});

export const link = (label: string, url: string): LinkElement => ({
  type: "link",
  label,
  url,
});

export const field = (label: string, value: string): FieldElement => ({
  type: "field",
  label,
  value,
});

export const fields = (children: FieldElement[]): FieldsElement => ({
  type: "fields",
  children,
});

export const table = (options: Omit<TableElement, "type">): TableElement => ({
  type: "table",
  ...options,
});

export const chart = (options: Omit<ChartElement, "type">): ChartElement => ({
  type: "chart",
  ...options,
});

export const button = (
  options: Pick<ButtonElement, "id" | "label" | "style" | "value"> &
    Partial<
      Pick<ButtonElement, "actionType" | "disabled" | "tooltip" | "visibleTo">
    >,
): ButtonElement => ({
  type: "button",
  ...provided(options),
});

export const linkButton = (
  options: Pick<LinkButtonElement, "id" | "label" | "url"> &
    Partial<Pick<LinkButtonElement, "style" | "tooltip" | "visibleTo">>,
): LinkButtonElement => ({
  type: "link-button",
  ...provided(options),
});

export const select = (
  options: Pick<SelectElement, "id" | "label" | "options"> &
    Partial<
      Pick<
        SelectElement,
        "initialOption" | "placeholder" | "optional" | "dispatchAction"
      >
    >,
): SelectElement => ({
  type: "select",
  ...provided(options),
});

export const radioSelect = (
  options: Pick<RadioSelectElement, "id" | "label" | "options"> &
    Partial<
      Pick<RadioSelectElement, "initialOption" | "optional" | "dispatchAction">
    >,
): RadioSelectElement => ({
  type: "radio_select",
  ...provided(options),
});

export const textInput = (
  options: Pick<TextInputElement, "id" | "label"> &
    Partial<
      Pick<
        TextInputElement,
        "placeholder" | "initialValue" | "multiline" | "maxLength" | "optional"
      >
    >,
): TextInputElement => ({
  type: "text_input",
  ...provided(options),
});

export const dateInput = (
  options: Pick<DateInputElement, "id" | "label"> &
    Partial<
      Pick<DateInputElement, "placeholder" | "initialValue" | "optional">
    >,
): DateInputElement => ({
  type: "date_input",
  ...provided(options),
});

export const numberInput = (
  options: Pick<NumberInputElement, "id" | "label"> &
    Partial<
      Pick<
        NumberInputElement,
        "placeholder" | "initialValue" | "min" | "max" | "decimal" | "optional"
      >
    >,
): NumberInputElement => ({
  type: "number_input",
  ...provided(options),
});

export const modal = (
  options: Pick<ModalElement, "callbackId" | "title" | "children"> &
    Partial<
      Pick<
        ModalElement,
        "submitLabel" | "closeLabel" | "notifyOnClose" | "privateMetadata"
      >
    >,
): ModalElement => ({
  type: "modal",
  ...provided(options),
});

export const actions = (
  children: ActionsElement["children"],
): ActionsElement => ({ type: "actions", children });
