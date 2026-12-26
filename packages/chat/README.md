# @json-render/chat

Chat SDK renderer for json-render. An agent picks components from a catalog, and the spec renders as a native card on every Chat SDK adapter: Block Kit on Slack, Adaptive Cards on Teams, and the card format of each other platform.

## Install

```bash
npm install @json-render/core @json-render/chat chat zod
```

## Usage

```ts
import { defineCatalog } from "@json-render/core";
import {
  schema,
  standardComponentDefinitions,
  streamCard,
} from "@json-render/chat";
import { streamText } from "ai";

const catalog = defineCatalog(schema, {
  components: standardComponentDefinitions,
});

chat.onNewMention(async (thread, message) => {
  const result = streamText({
    model: "anthropic/claude-haiku-4.5",
    system: catalog.prompt(),
    prompt: message.text,
  });
  await streamCard(thread, result.textStream);
});
```

`streamCard` posts the card as soon as its root exists, edits it as elements arrive, and finishes with a validated card. Use `toCard(spec)` to convert a complete spec without streaming, and `cardToSpec(card)` to turn a card an adapter received back into a spec.

## Components

`Card` is the root. Inside it you can use `Section`, `Text`, `Fields` and `Field`, `Table`, `Chart` (pie, bar, line, area), `Divider`, `Image`, and `Actions` with `Button`, `LinkButton`, `Select` and `RadioSelect`. Additional portable components are `Columns`, `Carousel`, `TaskList` with `Task`, `Feedback` and `Link`. Each component maps to Chat SDK elements.

`Button` also accepts `actionType`, `disabled`, `tooltip` and `visibleTo`; `LinkButton` accepts `style`, `tooltip` and `visibleTo`. `Select` and `RadioSelect` take `id`, `label`, `options`, `initialOption`, `optional` and `dispatchAction`, and `Select` also takes `placeholder`.

`visibleTo` hides a control from other people on Slack, and the Web adapter strips it from the card it serves to everyone else and rejects an action that user never received. It is not authorization: other adapters show the control to everyone and Slack only hides it, so check permissions on the server. `actionType: "modal"` tells adapters that a click opens a dialog; your `onAction` handler still calls `openModal` with the modal spec.

Specs never carry `callbackUrl`. Chat SDK would POST interaction and form payloads to that URL before your handlers run, so a model-authored URL is an SSRF and data-exfiltration risk. Attach trusted webhook URLs to the returned `CardElement` or `ModalElement` in application code after validation.

## Portable composition

Use `Columns` and `Carousel` to group `Section` or nested `Card` items. They produce ordinary Chat SDK sections with a layout hint. Adapters that do not support the hint keep their existing vertical rendering; all items remain in source order. Native rendering of these hints is proposed in [Chat SDK PR #1126](https://github.com/vercel/chat/pull/1126). The released adapters currently used here stack the items; this package does not require an unreleased SDK dependency.

`Select` and `RadioSelect` option values must be unique, and `initialOption` must match one of them. Interaction and submission behavior follow the adapter: Slack reports selections as actions, Teams uses its card submission flow, and support on other platforms follows Chat SDK and the adapter configuration. For example, Discord select controls require Components V2; the existing Embeds format does not render them.

`Feedback` produces ordinary buttons with action IDs `<id>:positive` and `<id>:negative`, and values `positive` and `negative`. Optional `label`, `positiveLabel`, and `negativeLabel` customize their text. Handle these through Chat SDK's normal action handlers.

`TaskList` holds `Task` children and accepts an optional `title`. Tasks take `title`, `status` (`pending`, `in_progress`, `complete`, or `error`), and optional `details` and `output`. They render as text sections representing a snapshot. For a live plan with lifecycle methods, use Chat SDK's `Plan` API directly. `Link` takes `label` and `url` and renders an inline link.

```json
{
  "root": "report",
  "elements": {
    "report": { "type": "Card", "props": { "title": "Deployment" }, "children": ["tasks", "rating"] },
    "tasks": { "type": "TaskList", "props": { "title": "Progress" }, "children": ["build"] },
    "build": { "type": "Task", "props": { "title": "Build", "status": "complete", "output": "Build passed" }, "children": [] },
    "rating": { "type": "Feedback", "props": { "id": "deployment-rating", "label": "Was this helpful?" }, "children": [] }
  }
}
```

Post these specs with `thread.post(toCard(spec))`, or use `streamCard` to stream them. State expressions, visibility, repeats, validation, and expansion budgets apply as for the existing components. Nested cards retain their title, subtitle, image, and children. A `Columns`, `Carousel`, or untitled `TaskList` with no visible children is omitted.

## Cards in the browser

`@chat-adapter/web` streams a posted or edited card to the browser as a `data-card` part of the message. Convert that part back into a spec and render it with any json-render renderer:

```tsx
import { useChat, type WebUIMessage } from "@chat-adapter/web/react";
import { cardToSpec } from "@json-render/chat";
import { Renderer } from "@json-render/react";

const chat = useChat<WebUIMessage>({ threadId });

for (const part of message.parts) {
  if (part.type !== "data-card" || !part.id) continue;
  const spec = cardToSpec(part.data);
  // <Renderer spec={spec} registry={registry} />
}
```

`cardToSpec` is pure and runs in the browser, because the renderer imports `chat` for types only. It sanitizes every URL with `sanitizeUrl`, drops `Fields`, `Actions` and `Section` groups left empty, and stops at `maxElements` (1000 by default). A `text_input` has no card component, so it is dropped.

A card and its spec round trip through `toCard`, minus what the catalog cannot express: the card width hint, table layout options, a link button's own id, and `callbackUrl`. `Columns` and `Carousel` come back as a plain `Section`, and a `Link` comes back as `Text` with a markdown link.

Card controls post back through `sendAction` from the same hook:

```tsx
await chat.sendAction({
  messageId: part.id,
  actionId: "approve",
  value: "approved",
  values: { rollout: "canary" },
});
```

The adapter checks `actionId`, `value` and `values` against the card it issued to that user and answers a tampered payload with a 403. Controls that set `visibleTo` are removed from the card before it reaches anyone else, so the browser never sees them.

## Approvals

`chat/workflow` posts an approval card and suspends the workflow until someone decides. Pass a card built from a spec to keep its charts, tables and selects:

```ts
import { requestApproval } from "chat/workflow";

const result = await requestApproval(thread, {
  card: toCard(spec),
  approvers: ["U01APPROVER"],
  timeout: "24h",
});

if (result.approved) await deploy(result.values?.rollout ?? "canary");
```

`requestApproval` must run inside a `"use workflow"` function. `Button` elements with the ids `approve` and `deny` become the decision, and a card without them gets an `Approve` and `Deny` row appended. `values` holds the `Select` and `RadioSelect` choices from the card, taken from the click Chat SDK recorded rather than from the webhook request. With 1 to 10 `approvers`, both buttons get `visibleTo` so Slack hides them from everyone else, while the check itself stays server-side.

`buildApprovalCard({ card: toCard(spec), approvers }, webhookUrl)` and `buildResolvedCard({ card: toCard(spec) }, outcome)` build the pending and resolved cards without a workflow, which keeps tests and previews simple.

## Modals

A modal is a form dialog. Build it from `modalSchema` and `modalComponentDefinitions`, then open it from a slash command or an action:

```ts
import {
  createSpecStreamCompiler,
  defineCatalog,
  type Spec,
} from "@json-render/core";
import {
  modalSchema,
  modalComponentDefinitions,
  toModal,
} from "@json-render/chat";

const modalCatalog = defineCatalog(modalSchema, {
  components: modalComponentDefinitions,
});

chat.onSlashCommand("/edit", async (event) => {
  const result = streamText({
    model: "anthropic/claude-haiku-4.5",
    system: modalCatalog.prompt(),
    prompt: event.text,
  });
  const compiler = createSpecStreamCompiler<Spec>();
  for await (const chunk of result.textStream) compiler.push(chunk);
  await event.openModal(toModal(compiler.getResult()));
});
```

A `Modal` holds `TextInput`, `DateInput`, `NumberInput`, `Select`, `RadioSelect`, `Text` and `Fields`. `toModal` resolves the same state expressions as `toCard`, drops `Fields` left empty, and throws `ModalSpecError` with one issue per problem. Input ids must be unique across the modal and at most 255 characters, and `DateInput` values use `YYYY-MM-DD`.

Pass `limits` to reject a modal that a platform would truncate:

```ts
toModal(spec, { limits: { title: 24, blocks: 100, inputs: 10 } });
```

Available limits: `title`, `submitLabel`, `closeLabel`, `privateMetadata`, `inputs` (text, date and number inputs), `fields`, `blocks` (top-level blocks, e.g. Slack's 100), `selectOptions`, `radioOptions`.

## MCP elicitation

`@json-render/chat/mcp` turns an MCP elicitation request into a Chat SDK modal or card. It is a separate entry point with no additional dependency:

```ts
import {
  elicitationCancelledResult,
  elicitationToModal,
  validateElicitationSubmission,
} from "@json-render/chat/mcp";

const callbackId = "mcp_elicit";
const key = `${callbackId}:${event.user.userId}`;
const compiled = elicitationToModal(request, {
  callbackId,
  privateMetadata: key,
});

if (compiled.kind === "card") {
  await thread.post(compiled.card);
} else {
  await store.set(`elicitation:${key}`, {
    request,
    fieldMap: compiled.fieldMap,
  });
  await event.openModal(compiled.modal);
}
```

Form mode becomes a `Modal` with one input per flat schema property, and `fieldMap` maps each input id (`f_0`, `f_1`, and so on) back to its property. URL mode becomes a card that shows the message and destination origin, an Open link button, and a Decline button carrying the `elicitationId`.

Store the pending `{ request, fieldMap }` in your state adapter and put an opaque key, such as a signed session or elicitation id, in `privateMetadata`. Do not put the schema itself there. Handle the submit with only the responses Chat SDK accepts: `{ action: "errors", errors }` to keep the dialog open with field errors, and `undefined` once your own resolver has completed the pending MCP request.

```ts
chat.onModalSubmit("mcp_elicit", async (event) => {
  const key = event.privateMetadata ?? `${event.callbackId}:${event.user.userId}`;
  const pending = await store.get(`elicitation:${key}`);
  if (!pending)
    return { action: "errors", errors: { f_0: "This request expired" } };

  const outcome = validateElicitationSubmission(pending.request, event.values);
  if (!outcome.ok) return { action: "errors", errors: outcome.errors };

  await resolvePendingElicitation(pending, outcome.result);
});

chat.onModalClose("mcp_elicit", async (event) => {
  const key = event.privateMetadata ?? `${event.callbackId}:${event.user.userId}`;
  const pending = await store.get(`elicitation:${key}`);
  if (pending)
    await resolvePendingElicitation(pending, elicitationCancelledResult());
});
```

`resolvePendingElicitation` stands for your own resolver that completes the MCP request. `onModalClose` returns nothing after resolving. `notifyOnClose` defaults to `true` so a dismissed modal cancels the request instead of hanging it.

Slack round-trips `privateMetadata` on submit and close. Teams omits it on dialog submit, so the sample falls back to `${callbackId}:${user.userId}` and your stored state; also expire pending requests with a timeout. A URL-mode card only opens the destination; the elicitation completes when your completion webhook or callback resolves it, not when the user clicks Open link.

Server messages are escaped before rendering, so they cannot inject links or mentions. URL mode shows the normalized origin, rejects credentials, and accepts `https:` by default, `http:` only with `allowHttpUrl: true`, and never `mailto:`, `javascript:` or `data:`.

`elicitationToModal` throws `ElicitationError` for a schema a chat form cannot collect: nested objects, arrays, unknown types, reserved property names, invalid ranges, invalid defaults, and bad enum options. `ModalSpecError` and `CardSpecError` still propagate when a platform limit fails.

Form schema validation, including submission validation, allows at most 100 properties, 100 required names, 256 characters per property name, and 100 entries in each `enum`, `oneOf`, or `enumNames` array. Schemas past those limits throw `ElicitationError`, and schema errors are truncated and bounded. Platform modal limits still apply.

## State and repeat

`toCard` and `toModal` resolve `$state`, `$item`, `$index`, and `$template` expressions against `spec.state`, honor `visible` conditions, and expand `repeat`. Selections report events to the bot; `$bindState` and `$bindItem` do not create local form state. Expansion stops at `maxElements` (1000 elements and table rows by default), and a separate work budget bounds child-reference validation and traversal, including duplicate, missing, and hidden references. `toCard` throws `CardSpecError` and `toModal` throws `ModalSpecError` past either budget, even when the spec has few unique elements.

## Validation and limits

`toCard` validates the props of every element and the structure of the spec, and throws `CardSpecError` with one issue per problem, so you can send the issues back to the model. `Button` ids must be unique within one `Actions` group, because Slack rejects an `actions` block that repeats an `action_id`. `Select` and `RadioSelect` ids must be unique across the whole card, because Teams merges every card input into one payload, and they cannot use the ids Teams reserves (`actionId`, `msteams`, `value`). `toPartialCard` keeps the first control of each id and drops misplaced elements, so a card that is still streaming posts a valid message. When `streamCard` throws `CardSpecError` after it posted the card, the error's `postedMessage` is the message showing the partial card, so you can edit it. Other errors propagate unchanged.

Platforms cap what a message can hold, and Chat SDK adapters degrade content past those caps. Pass `limits` to reject the spec instead:

```ts
toCard(spec, { limits: { tables: 1, charts: 2 } });
```

Available limits: `tables`, `charts`, `fields`, `tableRows`, `tableColumns`, `chartTitle`, `chartLabel`, `chartSeries`, `chartPoints`, `selectOptions`, `radioOptions`.
