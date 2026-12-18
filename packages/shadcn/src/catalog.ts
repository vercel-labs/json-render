import { z } from "zod";

// =============================================================================
// Shared validation schemas used across form components
// =============================================================================

const validationCheckSchema = z
  .array(
    z.object({
      type: z.string(),
      message: z.string(),
      args: z.record(z.string(), z.unknown()).optional(),
    }),
  )
  .nullable();

const validateOnSchema = z.enum(["change", "blur", "submit"]).nullable();

// =============================================================================
// shadcn/ui Component Definitions
// =============================================================================

/**
 * shadcn/ui component definitions for json-render catalogs.
 *
 * These can be used directly or extended with custom components.
 * All components are built using Radix UI primitives + Tailwind CSS.
 */
export const shadcnComponentDefinitions = {
  // ==========================================================================
  // Layout Components
  // ==========================================================================

  Card: {
    props: z.object({
      title: z.string().nullable(),
      description: z.string().nullable(),
      maxWidth: z.enum(["sm", "md", "lg", "full"]).nullable(),
      centered: z.boolean().nullable(),
      gap: z.enum(["none", "sm", "md", "lg"]).nullish(),
      className: z.string().nullable().describe("Additional CSS classes"),
    }),
    slots: ["default"],
    description:
      "Container card for content sections. Use for forms/content boxes, NOT for page headers.",
    example: { title: "Overview", description: "Your account summary" },
  },

  Stack: {
    props: z.object({
      direction: z.enum(["horizontal", "vertical"]).nullable(),
      gap: z.enum(["none", "sm", "md", "lg", "xl"]).nullable(),
      align: z.enum(["start", "center", "end", "stretch"]).nullable(),
      justify: z
        .enum(["start", "center", "end", "between", "around"])
        .nullable(),
      className: z.string().nullable().describe("Additional CSS classes"),
    }),
    slots: ["default"],
    description: "Flex container for layouts",
    example: { direction: "vertical", gap: "md" },
  },

  Grid: {
    props: z.object({
      columns: z.number().nullable(),
      gap: z.enum(["sm", "md", "lg", "xl"]).nullable(),
      className: z.string().nullable().describe("Additional CSS classes"),
    }),
    slots: ["default"],
    description: "Grid layout (1-6 columns)",
    example: { columns: 3, gap: "md" },
  },

  Separator: {
    props: z.object({
      orientation: z.enum(["horizontal", "vertical"]).nullable(),
    }),
    description: "Visual separator line",
    example: { orientation: "horizontal" },
  },

  Tabs: {
    props: z.object({
      tabs: z.array(
        z.object({
          label: z.string(),
          value: z.string(),
        }),
      ),
      defaultValue: z.string().nullable(),
      value: z.string().nullable(),
    }),
    slots: ["default"],
    events: ["change"],
    description:
      "Tab navigation. Use { $bindState } on value for active tab binding.",
    example: {
      tabs: [
        { label: "Overview", value: "overview" },
        { label: "Settings", value: "settings" },
      ],
    },
  },

  Accordion: {
    props: z.object({
      items: z.array(
        z.object({
          title: z.string(),
          content: z.string(),
        }),
      ),
      type: z.enum(["single", "multiple"]).nullable(),
    }),
    description:
      "Collapsible sections. Items as [{title, content}]. Type 'single' (default) or 'multiple'.",
    example: {
      items: [
        { title: "Shipping", content: "Ships in 2-3 days." },
        { title: "Returns", content: "30-day return policy." },
      ],
      type: "single",
    },
  },

  Collapsible: {
    props: z.object({
      title: z.string(),
      defaultOpen: z.boolean().nullable(),
    }),
    slots: ["default"],
    description: "Collapsible section with trigger. Children render inside.",
    example: { title: "Advanced settings", defaultOpen: false },
  },

  Dialog: {
    props: z.object({
      title: z.string(),
      description: z.string().nullable(),
      openPath: z.string(),
    }),
    slots: ["default"],
    description:
      "Modal dialog. Set openPath to a boolean state path. Use setState to toggle.",
    example: { title: "Edit profile", openPath: "/dialog/open" },
  },

  Drawer: {
    props: z.object({
      title: z.string(),
      description: z.string().nullable(),
      openPath: z.string(),
    }),
    slots: ["default"],
    description:
      "Bottom sheet drawer. Set openPath to a boolean state path. Use setState to toggle.",
    example: { title: "Filters", openPath: "/drawer/open" },
  },

  Carousel: {
    props: z.object({
      items: z.array(
        z.object({
          title: z.string().nullable(),
          description: z.string().nullable(),
        }),
      ),
    }),
    description: "Horizontally scrollable carousel of cards.",
    example: {
      items: [
        { title: "Slide 1", description: "First slide" },
        { title: "Slide 2", description: "Second slide" },
      ],
    },
  },

  // ==========================================================================
  // Data Display Components
  // ==========================================================================

  Table: {
    props: z.object({
      columns: z.array(z.string()),
      rows: z.array(z.array(z.string())),
      caption: z.string().nullable(),
    }),
    description:
      'Data table. columns: header labels. rows: 2D array of cell strings, e.g. [["Alice","admin"],["Bob","user"]].',
    example: {
      columns: ["Name", "Role"],
      rows: [
        ["Alice", "Admin"],
        ["Bob", "User"],
      ],
    },
  },

  Heading: {
    props: z.object({
      text: z.string(),
      level: z.enum(["h1", "h2", "h3", "h4"]).nullable(),
    }),
    description: "Heading text (h1-h4)",
    example: { text: "Welcome", level: "h1" },
  },

  Text: {
    props: z.object({
      text: z.string(),
      variant: z.enum(["body", "caption", "muted", "lead", "code"]).nullable(),
    }),
    description: "Paragraph text",
    example: { text: "Hello, world!" },
  },

  Image: {
    props: z.object({
      src: z.string().nullable(),
      alt: z.string(),
      width: z.number().nullable(),
      height: z.number().nullable(),
    }),
    description:
      "Image component. Renders an img tag when src is provided, otherwise a placeholder.",
    example: { src: "/hero.png", alt: "Product preview" },
  },

  Avatar: {
    props: z.object({
      src: z.string().nullable(),
      name: z.string(),
      size: z.enum(["sm", "md", "lg"]).nullable(),
    }),
    description: "User avatar with fallback initials",
    example: { name: "Jane Doe", size: "md" },
  },

  Badge: {
    props: z.object({
      text: z.string(),
      variant: z
        .enum(["default", "secondary", "destructive", "outline"])
        .nullable(),
    }),
    description: "Status badge",
    example: { text: "Active", variant: "default" },
  },

  Alert: {
    props: z.object({
      title: z.string(),
      message: z.string().nullable(),
      type: z.enum(["info", "success", "warning", "error"]).nullable(),
    }),
    description: "Alert banner",
    example: {
      title: "Note",
      message: "Your changes have been saved.",
      type: "success",
    },
  },

  Progress: {
    props: z.object({
      value: z.number(),
      max: z.number().nullable(),
      label: z.string().nullable(),
    }),
    description: "Progress bar (value 0-100)",
    example: { value: 65, max: 100, label: "Upload progress" },
  },

  Skeleton: {
    props: z.object({
      width: z.string().nullable(),
      height: z.string().nullable(),
      rounded: z.boolean().nullable(),
    }),
    description: "Loading placeholder skeleton",
    example: { width: "100%", height: "1rem", rounded: true },
  },

  Spinner: {
    props: z.object({
      size: z.enum(["sm", "md", "lg"]).nullable(),
      label: z.string().nullable(),
    }),
    description: "Loading spinner indicator",
    example: { size: "md", label: "Loading" },
  },

  Tooltip: {
    props: z.object({
      content: z.string(),
      text: z.string(),
    }),
    description: "Hover tooltip. Shows content on hover over text.",
    example: { text: "Help", content: "Opens the help center" },
  },

  Popover: {
    props: z.object({
      trigger: z.string(),
      content: z.string(),
    }),
    description: "Popover that appears on click of trigger.",
    example: { trigger: "Details", content: "Additional item information." },
  },

  // ==========================================================================
  // Form Input Components
  // ==========================================================================

  Input: {
    props: z.object({
      label: z.string(),
      name: z.string(),
      type: z.enum(["text", "email", "password", "number"]).nullable(),
      placeholder: z.string().nullable(),
      value: z.string().nullable(),
      checks: validationCheckSchema,
      validateOn: validateOnSchema,
    }),
    events: ["submit", "focus", "blur"],
    description:
      "Text input field. Use { $bindState } on value for two-way binding. Use checks for validation (e.g. required, email, minLength). validateOn controls timing (default: blur).",
    example: {
      label: "Email",
      name: "email",
      type: "email",
      placeholder: "you@example.com",
    },
  },

  Textarea: {
    props: z.object({
      label: z.string(),
      name: z.string(),
      placeholder: z.string().nullable(),
      rows: z.number().nullable(),
      value: z.string().nullable(),
      checks: validationCheckSchema,
      validateOn: validateOnSchema,
    }),
    description:
      "Multi-line text input. Use { $bindState } on value for binding. Use checks for validation. validateOn controls timing (default: blur).",
    example: {
      label: "Message",
      name: "message",
      placeholder: "Write your message",
      rows: 4,
    },
  },

  Select: {
    props: z.object({
      label: z.string(),
      name: z.string(),
      options: z.array(z.string()),
      placeholder: z.string().nullable(),
      value: z.string().nullable(),
      checks: validationCheckSchema,
      validateOn: validateOnSchema,
    }),
    events: ["change"],
    description:
      "Dropdown select input. Use { $bindState } on value for binding. Use checks for validation. validateOn controls timing (default: change).",
    example: {
      label: "Country",
      name: "country",
      options: ["United States", "Canada"],
    },
  },

  Checkbox: {
    props: z.object({
      label: z.string(),
      name: z.string(),
      checked: z.boolean().nullable(),
      checks: validationCheckSchema,
      validateOn: validateOnSchema,
    }),
    events: ["change"],
    description:
      "Checkbox input. Use { $bindState } on checked for binding. Use checks for validation. validateOn controls timing (default: change).",
    example: { label: "Subscribe", name: "subscribe" },
  },

  Radio: {
    props: z.object({
      label: z.string(),
      name: z.string(),
      options: z.array(z.string()),
      value: z.string().nullable(),
      checks: validationCheckSchema,
      validateOn: validateOnSchema,
      direction: z.enum(["vertical", "horizontal"]).nullish(),
    }),
    events: ["change"],
    description:
      "Radio button group. Use { $bindState } on value for binding. Use checks for validation. validateOn controls timing (default: change).",
    example: { label: "Plan", name: "plan", options: ["Free", "Pro"] },
  },

  Switch: {
    props: z.object({
      label: z.string(),
      name: z.string(),
      checked: z.boolean().nullable(),
      checks: validationCheckSchema,
      validateOn: validateOnSchema,
    }),
    events: ["change"],
    description:
      "Toggle switch. Use { $bindState } on checked for binding. Use checks for validation. validateOn controls timing (default: change).",
    example: { label: "Notifications", name: "notifications" },
  },

  Slider: {
    props: z.object({
      label: z.string().nullable(),
      min: z.number().nullable(),
      max: z.number().nullable(),
      step: z.number().nullable(),
      value: z.number().nullable(),
    }),
    events: ["change"],
    description: "Range slider input. Use { $bindState } on value for binding.",
    example: { label: "Volume", min: 0, max: 100, step: 1 },
  },

  // ==========================================================================
  // Action Components
  // ==========================================================================

  Button: {
    props: z.object({
      label: z.string(),
      variant: z.enum(["primary", "secondary", "danger"]).nullable(),
      disabled: z.boolean().nullable(),
    }),
    events: ["press"],
    description: "Clickable button. Bind on.press for handler.",
    example: { label: "Submit", variant: "primary" },
  },

  Link: {
    props: z.object({
      label: z.string(),
      href: z.string(),
      target: z.enum(["_self", "_blank"]).nullish(),
    }),
    events: ["press"],
    description:
      'Anchor link. Set target to "_blank" to open a new tab with rel="noopener noreferrer". Bind on.press for click handler.',
    example: { label: "Learn more", href: "https://example.com" },
  },

  DropdownMenu: {
    props: z.object({
      label: z.string(),
      items: z.array(
        z.object({
          label: z.string(),
          value: z.string(),
        }),
      ),
      value: z.string().nullable(),
    }),
    events: ["select"],
    description:
      "Dropdown menu with trigger button and selectable items. Use { $bindState } on value for selected item binding.",
    example: {
      label: "Actions",
      items: [
        { label: "Edit", value: "edit" },
        { label: "Delete", value: "delete" },
      ],
    },
  },

  Toggle: {
    props: z.object({
      label: z.string(),
      pressed: z.boolean().nullable(),
      variant: z.enum(["default", "outline"]).nullable(),
    }),
    events: ["change"],
    description:
      "Toggle button. Use { $bindState } on pressed for state binding.",
    example: { label: "Bold", pressed: false },
  },

  ToggleGroup: {
    props: z.object({
      items: z.array(
        z.object({
          label: z.string(),
          value: z.string(),
        }),
      ),
      type: z.enum(["single", "multiple"]).nullable(),
      value: z.string().nullable(),
    }),
    events: ["change"],
    description:
      "Group of toggle buttons. Type 'single' (default) or 'multiple'. Use { $bindState } on value.",
    example: {
      items: [
        { label: "List", value: "list" },
        { label: "Grid", value: "grid" },
      ],
      type: "single",
    },
  },

  ButtonGroup: {
    props: z.object({
      buttons: z.array(
        z.object({
          label: z.string(),
          value: z.string(),
        }),
      ),
      selected: z.string().nullable(),
    }),
    events: ["change"],
    description:
      "Segmented button group. Use { $bindState } on selected for selected value.",
    example: {
      buttons: [
        { label: "Day", value: "day" },
        { label: "Week", value: "week" },
      ],
    },
  },

  Pagination: {
    props: z.object({
      totalPages: z.number(),
      page: z.number().nullable(),
    }),
    events: ["change"],
    description:
      "Page navigation. Use { $bindState } on page for current page number.",
    example: { totalPages: 5, page: 1 },
  },
};

// =============================================================================
// Types
// =============================================================================

/**
 * Type for a component definition
 */
export type ComponentDefinition = {
  props: z.ZodType;
  slots?: string[];
  events?: string[];
  description: string;
  example?: Record<string, unknown>;
};

/**
 * Infer the props type for a shadcn component by name.
 * Derives the TypeScript type directly from the Zod schema,
 * so component implementations stay in sync with catalog definitions.
 *
 * @example
 * ```ts
 * type CardProps = ShadcnProps<"Card">;
 * // { title: string | null; description: string | null; ... }
 * ```
 */
export type ShadcnProps<K extends keyof typeof shadcnComponentDefinitions> =
  z.output<(typeof shadcnComponentDefinitions)[K]["props"]>;
