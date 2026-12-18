import { describe, expect, it } from "vitest";
import { shadcnComponentDefinitions, type ComponentDefinition } from "./catalog";

type PropSchema = { safeParse: (value: unknown) => { success: boolean } };
type Shape = Record<string, PropSchema>;

describe("shadcn catalog examples", () => {
  const definitions = shadcnComponentDefinitions as Record<
    string,
    ComponentDefinition
  >;

  it("gives every component an example with valid keys and values", () => {
    for (const [name, def] of Object.entries(definitions)) {
      const example = def.example;
      expect(example, name).toBeDefined();
      const entries = Object.entries(example ?? {});
      expect(entries.length, name).toBeGreaterThan(0);
      const shape = (def.props as unknown as { shape: Shape }).shape;

      for (const [key, value] of entries) {
        expect(Object.keys(shape), `${name}.${key}`).toContain(key);
        expect(shape[key]!.safeParse(value).success, `${name}.${key}`).toBe(
          true,
        );
      }

      for (const [key, schema] of Object.entries(shape)) {
        if (
          !schema.safeParse(null).success &&
          !schema.safeParse(undefined).success
        ) {
          expect(key in (example ?? {}), `${name}.${key}`).toBe(true);
        }
      }
    }
  });
});
