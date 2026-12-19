import type { Spec } from "@json-render/core";
import { describe, expect, it } from "vitest";
import { standardComponentDefinitions } from "./catalog";
import { toCard } from "./render";
import { schema } from "./schema";

const catalog = schema.createCatalog({
  components: standardComponentDefinitions as never,
});

const spec: Spec = {
  root: "card",
  state: {
    rows: [
      { label: "Owner", value: "ana" },
      { label: "Team", value: "infra" },
    ],
  },
  elements: {
    card: { type: "Card", props: { title: "Report" }, children: ["kpis"] },
    kpis: {
      type: "Fields",
      props: {},
      repeat: { statePath: "/rows" },
      children: ["field"],
    },
    field: {
      type: "Field",
      props: { label: { $item: "label" }, value: { $item: "value" } },
      children: [],
    },
  },
};

describe("chat schema validation", () => {
  it("keeps spec state so validated cards still expand repeat", () => {
    const result = catalog.validate(spec);
    expect(result.success).toBe(true);
    expect(result.data?.state).toEqual(spec.state);

    const card = toCard(result.data as Spec);
    expect(card.children).toEqual([
      {
        type: "fields",
        children: [
          { type: "field", label: "Owner", value: "ana" },
          { type: "field", label: "Team", value: "infra" },
        ],
      },
    ]);
  });
});
