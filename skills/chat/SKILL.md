---
name: chat
description: Chat SDK renderer for json-render that turns JSON specs into native chat cards (Block Kit on Slack, Adaptive Cards on Teams, and the card format of other Chat SDK adapters). Use when working with @json-render/chat, building bots that post rich messages with tables, charts, fields, selects, or buttons, opening a modal form dialog, streaming a generated card into a chat thread, or when the user mentions Chat SDK, Slack Block Kit, or Teams Adaptive Cards together with json-render.
metadata:
  tags: chat, chat-sdk, slack, block-kit, teams, adaptive-cards, discord, json-render, modal
---

# @json-render/chat

Renders json-render specs as Chat SDK `CardElement` objects, and modal specs as `ModalElement` objects. Each Chat SDK adapter converts them to its platform format.

## Quick start

```typescript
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

`streamCard(target, textStream, options)` posts the card once the root exists, edits it every `updateIntervalMs` (default 500) as elements arrive, and finishes with a validated card. `toCard(spec, options)` converts a complete spec. `toPartialCard(spec)` returns a best-effort card for a streaming spec, or `null` before the root exists.

## Spec structure

Same flat tree as other renderers: `root` plus `elements`, with optional `state`. The root must be a `Card`. An inner `Card` renders as a titled section, because chat cards cannot nest.

Standard components: `Card`, `Section`, `Text` (markdown), `Fields` with `Field`, `Table`, `Chart` (`pie` with `segments`, or `bar`, `line`, `area` with `categories` and `series[].values`), `Divider`, `Image`, and `Actions` with `Button`, `LinkButton`, `Select` and `RadioSelect`.

```json
{
  "root": "card",
  "elements": {
    "card": {
      "type": "Card",
      "props": { "title": "Weekly deploys" },
      "children": ["kpis", "chart"]
    },
    "kpis": { "type": "Fields", "props": {}, "children": ["total"] },
    "total": {
      "type": "Field",
      "props": { "label": "Deploys", "value": "985" },
      "children": []
    },
    "chart": {
      "type": "Chart",
      "props": {
        "title": "Deploys per day",
        "chart": {
          "type": "bar",
          "categories": ["Mon", "Tue"],
          "series": [{ "name": "Deploys", "values": [180, 210] }]
        }
      },
      "children": []
    }
  }
}
```

`Button` accepts `actionType`, `disabled`, `tooltip` and `visibleTo`; `LinkButton` accepts `style`, `tooltip` and `visibleTo`. `Select` and `RadioSelect` take `id`, `label`, `options`, `initialOption`, `optional` and `dispatchAction`; `Select` also takes `placeholder`. Option values must be unique, and `initialOption` must match one of them.

`visibleTo` only hides a control from other people in Slack; it is not authorization and other adapters show it to everyone. `actionType: "modal"` tells adapters a click opens a dialog, but your `onAction` handler still calls `openModal`. Specs never carry `callbackUrl`: Chat SDK would POST to it before your handlers run, so attach trusted webhook URLs to the returned `CardElement` or `ModalElement` in application code after validation.

`Select` and `RadioSelect` ids must be unique across the whole card, because Teams merges every card input into one payload, and they cannot use `actionId`, `msteams` or `value`.

## Modals

A modal is a form dialog. Use `modalSchema` with `modalComponentDefinitions`, then convert with `toModal` and open it with `event.openModal`.

```typescript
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

The root must be a `Modal`. Its children are `TextInput`, `DateInput`, `NumberInput`, `Select`, `RadioSelect`, `Text` and `Fields`; `Field` is only valid inside `Fields`. Input ids must be unique across the modal, at most 255 characters, and must not use the ids Teams reserves (`__callbackId`, `__contextId`, `msteams`). `DateInput` values use `YYYY-MM-DD`. `NumberInput` holds integers unless `decimal` is true, `initialValue` must stay within `min` and `max`, and an integer field needs at least one integer between `min` and `max`. `toModal` resolves state expressions, drops `Fields` left empty, and throws `ModalSpecError` with one issue per problem. It never copies a `callbackUrl` from a spec.

## MCP elicitation

`@json-render/chat/mcp` bridges MCP elicitation to Chat SDK modals and cards with no extra dependency. Use it when a server asks the user for input or for an out-of-band URL.

```typescript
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

Form mode builds one input per flat property and `fieldMap` maps each input id (`f_0`, `f_1`, ...) back to the property. URL mode builds a card with the message, destination origin, an Open link button, and a Decline button carrying the `elicitationId`.

Keep the pending `{ request, fieldMap }` in the Chat SDK state adapter and pass an opaque key such as a signed session or elicitation id as `privateMetadata`, never the schema. Return only the responses Chat SDK accepts: `{ action: "errors", errors }` to keep the dialog open, and `undefined` once your own resolver has completed the MCP request.

```typescript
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

Slack round-trips `privateMetadata` on submit and close. Teams omits it on dialog submit, so the sample falls back to `${callbackId}:${user.userId}` and your stored state; also expire pending requests with a timeout. A URL-mode card only opens the destination; the elicitation completes when your completion webhook or callback resolves it, not when the user clicks Open link.

Server messages are escaped before rendering, so they cannot inject links or mentions. URL mode shows the normalized origin, rejects credentials, and accepts `https:` by default, `http:` only with `allowHttpUrl: true`, and never `mailto:`, `javascript:` or `data:`.

`elicitationToModal` throws `ElicitationError` for nested objects, arrays, unknown types, reserved property names, invalid ranges, invalid defaults, and malformed enum options, and lets `ModalSpecError` and `CardSpecError` propagate when a platform limit fails.

## State, repeat, and visibility

`$state`, `$item`, `$index`, and `$template` resolve against `spec.state`. `visible` conditions drop elements. `repeat` renders an element's children once per item. A repeated `Table` expands its rows as a template, and object rows map to headers by key name. `$bindState` and `$bindItem` have no effect because posted messages have no inputs. Expansion stops at `maxElements` (default 1000 elements and table rows); `toCard` throws past it.

## Validation and limits

`toCard` throws `CardSpecError` with an `issues` array (one entry per problem). Send the issues back to the model to repair the spec. When `streamCard` throws `CardSpecError` after it posted the card, `postedMessage` is the message showing the partial card; edit it rather than posting a second one. Other errors propagate unchanged. Pass `limits` to reject specs that a platform would degrade, for example `{ tables: 1, charts: 2 }` for Slack. Available limits: `tables`, `charts`, `fields`, `tableRows`, `tableColumns`, `chartTitle`, `chartLabel`, `chartSeries`, `chartPoints`, `selectOptions`, `radioOptions`.

`toModal` throws `ModalSpecError` the same way. `ModalLimits` covers `title`, `submitLabel`, `closeLabel`, `privateMetadata`, `inputs` (text, date and number), `fields`, `blocks` (top-level blocks, e.g. Slack's 100), `selectOptions` and `radioOptions`.

## Runtime

The renderer imports `chat` for types only, so it runs in the browser and on the server. Convert a card for a specific platform with the adapter, for example `cardToSlackBlocks` from `@chat-adapter/slack/blocks` or `cardToAdaptiveCard` from `@chat-adapter/teams/cards`. For modals, use `modalToAdaptiveCard` from `@chat-adapter/teams/modals`, or call the adapter's `openModal`, which converts the element to a Block Kit view.
