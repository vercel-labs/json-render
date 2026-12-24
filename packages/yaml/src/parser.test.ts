import { describe, it, expect } from "vitest";
import type { JsonPatch } from "@json-render/core";
import { parse } from "yaml";
import { diffToPatches } from "./diff";
import { createYamlStreamCompiler } from "./parser";

describe("createYamlStreamCompiler", () => {
  it("parses a simple YAML document incrementally", () => {
    const compiler = createYamlStreamCompiler();

    const r1 = compiler.push("root: main\n");
    expect(r1.newPatches.length).toBeGreaterThan(0);
    expect(r1.result).toHaveProperty("root", "main");
  });

  it("accumulates elements as lines arrive", () => {
    const compiler = createYamlStreamCompiler();

    compiler.push("root: main\n");
    compiler.push("elements:\n");
    compiler.push("  main:\n");
    compiler.push("    type: Card\n");

    const { result } = compiler.flush();
    expect(result).toHaveProperty("root", "main");

    const elements = result.elements as Record<string, Record<string, unknown>>;
    expect(elements.main).toBeDefined();
    expect(elements.main!.type).toBe("Card");
  });

  it("emits patches only for changes", () => {
    const compiler = createYamlStreamCompiler();

    const r1 = compiler.push("root: main\n");
    expect(r1.newPatches).toEqual([
      { op: "add", path: "/root", value: "main" },
    ]);

    // Pushing the same content again (no new complete line) should not emit patches
    const r2 = compiler.push("");
    expect(r2.newPatches).toEqual([]);
  });

  it("sends a finished list of objects once", () => {
    const compiler = createYamlStreamCompiler();
    compiler.push("state:\n  todos:\n    - id: 1\n    - id: 2\n");
    expect(compiler.push("root: main\n").newPatches).toEqual([
      { op: "add", path: "/root", value: "main" },
    ]);
  });

  it("tracks all patches via getPatches()", () => {
    const compiler = createYamlStreamCompiler();

    compiler.push("a: 1\n");
    compiler.push("b: 2\n");

    const allPatches = compiler.getPatches();
    expect(allPatches.length).toBe(2);
    expect(allPatches[0]).toEqual({ op: "add", path: "/a", value: 1 });
    expect(allPatches[1]).toEqual({ op: "add", path: "/b", value: 2 });
  });

  it("resets to initial state", () => {
    const compiler = createYamlStreamCompiler();

    compiler.push("root: main\n");
    expect(compiler.getResult()).toHaveProperty("root", "main");

    compiler.reset();
    expect(compiler.getResult()).toEqual({});
    expect(compiler.getPatches()).toEqual([]);
  });

  it("resets with initial value and diffs from it", () => {
    const compiler = createYamlStreamCompiler();

    compiler.reset({ root: "existing", elements: {} });

    // The YAML includes root, so the initial value is preserved in the diff base
    const { newPatches } = compiler.push(
      "root: existing\nelements:\n  main:\n    type: Card\n",
    );
    const { result } = compiler.flush();

    expect(result).toHaveProperty("root", "existing");
    expect(result).toHaveProperty("elements");
    // Only the new element should be patched, not root (unchanged)
    expect(newPatches.find((p) => p.path === "/root")).toBeUndefined();
    expect(newPatches.find((p) => p.path === "/elements/main")).toBeDefined();
  });

  it("handles a full spec YAML", () => {
    const compiler = createYamlStreamCompiler();

    const yaml = [
      "root: main\n",
      "elements:\n",
      "  main:\n",
      "    type: Card\n",
      "    props:\n",
      "      title: Dashboard\n",
      "    children:\n",
      "      - metric-1\n",
      "  metric-1:\n",
      "    type: Metric\n",
      "    props:\n",
      "      label: Revenue\n",
      '      value: "$1.2M"\n',
      "    children: []\n",
      "state:\n",
      "  revenue: 1200000\n",
    ];

    for (const line of yaml) {
      compiler.push(line);
    }
    const { result } = compiler.flush();

    expect(result.root).toBe("main");
    expect(result.state).toEqual({ revenue: 1200000 });

    const elements = result.elements as Record<string, Record<string, unknown>>;
    expect(elements.main).toBeDefined();
    expect(elements["metric-1"]).toBeDefined();
    expect((elements["metric-1"]!.props as Record<string, unknown>).label).toBe(
      "Revenue",
    );
  });

  it("does not crash on invalid YAML mid-stream", () => {
    const compiler = createYamlStreamCompiler();

    // Partial YAML that won't parse
    compiler.push("elements:\n");
    compiler.push("  main:\n");
    compiler.push("    type: "); // incomplete value — no newline yet

    // Should not throw, result should still be from last successful parse
    const r = compiler.push("\n");
    expect(r.result).toBeDefined();
  });

  it("YAML 1.2 does not coerce yes/no/on/off to booleans", () => {
    const compiler = createYamlStreamCompiler();

    compiler.push("active: yes\n");
    compiler.push("disabled: no\n");
    compiler.push("on_value: on\n");
    compiler.push("off_value: off\n");

    const { result } = compiler.flush();
    // YAML 1.2 (yaml v2 default) treats these as strings, not booleans
    expect(result.active).toBe("yes");
    expect(result.disabled).toBe("no");
    expect(result.on_value).toBe("on");
    expect(result.off_value).toBe("off");
  });
});

/** Parses the whole document on every push, which defines the expected patches. */
function wholeDocumentPatches(chunks: string[]): JsonPatch[][] {
  let text = "";
  let snapshot: Record<string, unknown> = {};
  return [...chunks, ""].map((chunk, index) => {
    text += chunk;
    if (index < chunks.length && !chunk.includes("\n")) return [];
    try {
      const parsed = parse(text);
      if (Object(parsed) !== parsed || Array.isArray(parsed)) return [];
      const patches = diffToPatches(snapshot, parsed);
      snapshot = parsed;
      return patches;
    } catch {
      return [];
    }
  });
}

function streamedPatches(chunks: string[]): JsonPatch[][] {
  const compiler = createYamlStreamCompiler();
  const patches = chunks.map((chunk) => compiler.push(chunk).newPatches);
  return [...patches, compiler.flush().newPatches];
}

function seededRandom(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * limit);
  };
}

const DOCUMENTS = {
  spec: `root: main
elements:
  main:
    type: Stack
    props: {}
    children: [title, list]
  title:
    props:
      text: "Total: 3 & rising"
  list:
    props:
      note: |
        first
          second:
      style: { gap: 2, tags: [a, b] }
state:
  todos:
    - id: 1
`,
  indented: `---
# four spaces
elements:
    a:
        type: Text

    # next
    b:
    1:
        type: Text
root: a
`,
  anchors: `elements:
  a: &base
    type: Text
  b:
  c: *base
`,
  repeated: `elements:
  a:
    type: Text
  b:
    type: Text
  a:
    type: Card
root: a
`,
  directive: "\uFEFF%YAML 1.1\n---\nelements:\n  a:\n  b:\n    enabled: yes\n",
  escaped:
    'elements:\n  a:\n  b:\n  "\\u005f_proto__": data\n  c:\n    n: .nan\n',
  recursive: "state: &loop\n  self: *loop\n  n: 1\nroot: main\n",
  quoted: `elements:
  a:
    text: "one
  a:
    two"
`,
};

describe("createYamlStreamCompiler incremental parsing", () => {
  it.each(Object.entries(DOCUMENTS))(
    "emits whole-document patches for %s, whatever the chunks",
    (_name, text) => {
      const lines = text.split(/(?<=\n)/);
      expect(streamedPatches(lines)).toEqual(wholeDocumentPatches(lines));
      for (let seed = 1; seed <= 150; seed++) {
        const random = seededRandom(seed);
        const damaged = lines
          .filter(() => random(12) > 0)
          .flatMap((line) => (random(12) === 0 ? [line, line] : [line]))
          .join("");
        const chunks: string[] = [];
        for (let at = 0; at < damaged.length; ) {
          const size = 1 + random(40);
          chunks.push(damaged.slice(at, at + size));
          at += size;
        }
        expect(streamedPatches(chunks)).toEqual(wholeDocumentPatches(chunks));
      }
    },
  );
});
