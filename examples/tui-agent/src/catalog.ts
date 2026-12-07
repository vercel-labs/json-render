import { defineCatalog } from "@json-render/core";
import { schema, standardComponentDefinitions } from "@json-render/tui/server";

export const catalog = defineCatalog(schema, {
  components: standardComponentDefinitions,
  actions: {},
});
