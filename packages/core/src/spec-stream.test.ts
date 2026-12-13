import { describe, it, expect } from "vitest";
import { z } from "zod";
import { defineCatalog, defineSchema } from "./schema";
import {
  addByPath,
  applySpecPatch,
  applySpecStreamPatch,
  compileSpecStream,
  createJsonRenderTransform,
  createMixedStreamParser,
  createSpecStreamCompiler,
  createSpecStreamTransform,
  pipeJsonRender,
  removeByPath,
  setByPath,
  splitSpecText,
  SPEC_DATA_PART_TYPE,
} from "./types";
import type {
  Spec,
  SpecStreamLine,
  StreamCatalogLike,
  StreamChunk,
} from "./types";
import { splitSpecText as splitSpecTextFromIndex } from "./index";

const PATCH: SpecStreamLine = { op: "add", path: "/root", value: "report" };
const PATCH_LINE = JSON.stringify(PATCH);

/** Push deltas through the transform inside one text block and collect output. */
async function transformDeltas(deltas: string[]): Promise<StreamChunk[]> {
  const transform = createJsonRenderTransform();
  const writer = transform.writable.getWriter();
  const reader = transform.readable.getReader();

  const chunks: StreamChunk[] = [];
  const readAll = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
  })();

  await writer.write({ type: "text-start", id: "t1" });
  for (const delta of deltas) {
    await writer.write({ type: "text-delta", id: "t1", delta });
  }
  await writer.write({ type: "text-end", id: "t1" });
  await writer.close();
  await readAll;

  return chunks;
}

function textDeltas(chunks: StreamChunk[]): string[] {
  return chunks
    .filter((chunk) => chunk.type === "text-delta")
    .map((chunk) => chunk.delta as string);
}

function prose(chunks: StreamChunk[]): string {
  return textDeltas(chunks).join("");
}

function patches(chunks: StreamChunk[]): SpecStreamLine[] {
  return chunks
    .filter((chunk) => chunk.type === SPEC_DATA_PART_TYPE)
    .map((chunk) => (chunk.data as { patch: SpecStreamLine }).patch);
}

async function transformProse(text: string): Promise<string> {
  return prose(await transformDeltas([text]));
}

function splitProse(text: string): string {
  return splitSpecText(text)
    .segments.filter((segment) => segment.type === "text")
    .map((segment) => segment.text)
    .join("");
}

/** Push each block through its own text-start/text-end pair. */
async function transformBlocks(blocks: string[]): Promise<StreamChunk[]> {
  const transform = createJsonRenderTransform();
  const writer = transform.writable.getWriter();
  const reader = transform.readable.getReader();

  const chunks: StreamChunk[] = [];
  const readAll = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
  })();

  for (const [index, block] of blocks.entries()) {
    const id = `t${index + 1}`;
    await writer.write({ type: "text-start", id });
    await writer.write({ type: "text-delta", id, delta: block });
    await writer.write({ type: "text-end", id });
  }
  await writer.close();
  await readAll;

  return chunks;
}

async function transformBlockProse(blocks: string[]): Promise<string> {
  return prose(await transformBlocks(blocks));
}

function splitBlockProse(blocks: string[]): string {
  return splitSpecText(blocks)
    .segments.filter((segment) => segment.type === "text")
    .map((segment) => segment.text)
    .join("");
}

// =============================================================================
// #433 - a patch whose path passes through null must not throw
// =============================================================================

describe("path helpers when a parent on the path is null", () => {
  it("add creates the container the next segment needs", () => {
    const data: Record<string, unknown> = {
      elements: { main: { children: null } },
    };

    expect(() =>
      addByPath(data, "/elements/main/children/0", "a"),
    ).not.toThrow();
    expect(data).toEqual({ elements: { main: { children: ["a"] } } });
  });

  it("add replaces a null array element", () => {
    const data: Record<string, unknown> = { slots: [null] };

    addByPath(data, "/slots/0/title", "x");
    expect(data).toEqual({ slots: [{ title: "x" }] });
  });

  it("replace writes through a null parent", () => {
    const data: Record<string, unknown> = { state: { form: null } };

    expect(() => setByPath(data, "/state/form/name", "x")).not.toThrow();
    expect(data).toEqual({ state: { form: { name: "x" } } });
  });

  it("remove leaves a null parent alone", () => {
    const data: Record<string, unknown> = { state: { form: null } };

    expect(() => removeByPath(data, "/state/form/name")).not.toThrow();
    expect(data).toEqual({ state: { form: null } });
  });

  it("compileSpecStream applies a patch through a null parent", () => {
    const result = compileSpecStream(
      [
        '{"op":"add","path":"/elements/main","value":{"type":"Section","props":{},"children":null}}',
        '{"op":"add","path":"/elements/main/children/0","value":"a"}',
      ].join("\n"),
    );

    expect(result).toEqual({
      elements: { main: { type: "Section", props: {}, children: ["a"] } },
    });
  });

  it("compileSpecStream replaces and removes through a null parent", () => {
    const stream =
      '{"op":"add","path":"/state","value":{"form":null}}\n' +
      '{"op":"replace","path":"/state/form/name","value":"x"}';

    expect(compileSpecStream(stream)).toEqual({
      state: { form: { name: "x" } },
    });

    const removed = compileSpecStream(
      '{"op":"add","path":"/state","value":{"form":null}}\n' +
        '{"op":"remove","path":"/state/form/name"}',
    );
    expect(removed).toEqual({ state: { form: null } });
  });

  it("applySpecStreamPatch and applySpecPatch tolerate a null parent", () => {
    const data: Record<string, unknown> = { elements: { main: null } };
    expect(() =>
      applySpecStreamPatch(data, {
        op: "add",
        path: "/elements/main/children/0",
        value: "a",
      }),
    ).not.toThrow();
    expect(data).toEqual({ elements: { main: { children: ["a"] } } });

    const spec = { root: "", elements: {} };
    expect(() =>
      applySpecPatch(spec, { op: "add", path: "/root", value: "main" }),
    ).not.toThrow();
    expect(spec.root).toBe("main");
  });

  it("createSpecStreamCompiler tolerates a null parent", () => {
    const compiler = createSpecStreamCompiler();
    compiler.push(
      '{"op":"add","path":"/elements/main","value":{"type":"Section","children":null}}\n',
    );
    const { result, newPatches } = compiler.push(
      '{"op":"add","path":"/elements/main/children/0","value":"a"}\n',
    );

    expect(newPatches).toHaveLength(1);
    expect(result).toEqual({
      elements: { main: { type: "Section", children: ["a"] } },
    });
  });
});

// =============================================================================
// #421 - batch prose instead of one text-delta per character
// =============================================================================

describe("createJsonRenderTransform prose batching", () => {
  it("emits the prose of one delta as a single text-delta", async () => {
    const chunks = await transformDeltas(["Hello world.\n"]);

    expect(textDeltas(chunks)).toEqual(["Hello world.\n"]);
  });

  it("emits a multi-line reply as a single text-delta", async () => {
    const reply = Array.from({ length: 50 }, (_, i) => `Line ${i}.`).join("\n");

    expect(textDeltas(await transformDeltas([`${reply}\n`]))).toEqual([
      `${reply}\n`,
    ]);
  });

  it("emits at most one text-delta per incoming delta", async () => {
    const chunks = await transformDeltas(["Hello", " there", "!"]);
    expect(textDeltas(chunks)).toEqual(["Hello", " there", "!"]);
  });

  it("emits the prose of a delta before the patch that ends it", async () => {
    const chunks = await transformDeltas([`Intro\n${PATCH_LINE}\n`]);

    expect(textDeltas(chunks)).toEqual(["Intro\n"]);
    expect(patches(chunks)).toEqual([PATCH]);
  });
});

// =============================================================================
// #422 - indentation of a patch line must not leak into the prose
// =============================================================================

describe("createJsonRenderTransform patch indentation", () => {
  it("does not emit the indent of a patch line", async () => {
    const chunks = await transformDeltas([`x\n   ${PATCH_LINE}\ny`]);

    expect(prose(chunks)).toBe("x\ny");
    expect(patches(chunks)).toEqual([PATCH]);
  });

  it.each(["   ", "\t", " \t "])(
    "does not emit the indent %j of a fenced patch",
    async (indent) => {
      const chunks = await transformDeltas([
        `x\n${indent}\`\`\`spec\n${indent}${PATCH_LINE}\n${indent}\`\`\`\ny`,
      ]);

      expect(prose(chunks)).toBe("x\ny");
      expect(patches(chunks)).toEqual([PATCH]);
    },
  );

  it("keeps the indentation of a line that is not a patch", async () => {
    const input = 'x\n   {"not":"a patch"}\ny';

    expect(await transformProse(input)).toBe(input);
  });

  it("keeps the indentation of a fenced code block", async () => {
    const input = "  ```js\n  code\n  ```\n";

    expect(await transformProse(input)).toBe(input);
  });

  it("keeps blank lines and their indentation", async () => {
    const input = "a\n \t\nb\n";

    expect(await transformProse(input)).toBe(input);
  });

  it("classifies the same way at every chunk boundary", async () => {
    const input = `x\n \t${PATCH_LINE}\n  y`;

    for (let split = 0; split <= input.length; split++) {
      const chunks = await transformDeltas([
        input.slice(0, split),
        input.slice(split),
      ]);
      expect(prose(chunks)).toBe("x\n  y");
      expect(patches(chunks)).toEqual([PATCH]);
    }

    const chars = await transformDeltas(input.split(""));
    expect(prose(chars)).toBe("x\n  y");
    expect(patches(chars)).toEqual([PATCH]);
  });
});

// =============================================================================
// #423 - mixed parser keeps line breaks, and a whole-text split matches the
// stream
// =============================================================================

const REPORT =
  'Here is your report.\n\n```spec\n{"op":"add","path":"/root","value":"report"}\n```\n\nLet me know.';
const REPORT_PROSE = "Here is your report.\n\n\nLet me know.";

describe("createMixedStreamParser line breaks", () => {
  it("keeps the line break of a prose line", () => {
    const texts: string[] = [];
    const parser = createMixedStreamParser({
      onText: (text) => texts.push(text),
      onPatch: () => {},
    });

    parser.push("Hello, here is your UI:\n");
    parser.flush();

    expect(texts).toEqual(["Hello, here is your UI:\n"]);
  });

  it("keeps blank lines as paragraph breaks", () => {
    const texts: string[] = [];
    const parser = createMixedStreamParser({
      onText: (text) => texts.push(text),
      onPatch: () => {},
    });

    parser.push("\n\n\n");
    parser.flush();

    expect(texts.join("")).toBe("\n\n\n");
  });

  it("keeps the newline of the line that precedes a patch", () => {
    const texts: string[] = [];
    const patchList: SpecStreamLine[] = [];
    const parser = createMixedStreamParser({
      onText: (text) => texts.push(text),
      onPatch: (patch) => patchList.push(patch),
    });

    parser.push(`Here is the dashboard:\n${PATCH_LINE}\n`);
    parser.flush();

    expect(texts).toEqual(["Here is the dashboard:\n"]);
    expect(patchList).toEqual([PATCH]);
  });

  it("reproduces the prose the transform streams for a fenced spec", async () => {
    const texts: string[] = [];
    const patchList: SpecStreamLine[] = [];
    const parser = createMixedStreamParser({
      onText: (text) => texts.push(text),
      onPatch: (patch) => patchList.push(patch),
    });

    parser.push(REPORT);
    parser.flush();

    expect(texts.join("")).toBe(REPORT_PROSE);
    expect(texts.join("")).toBe(await transformProse(REPORT));
    expect(patchList).toEqual([PATCH]);
  });
});

describe("splitSpecText", () => {
  it("splits a fenced spec into prose and patch segments", () => {
    const { segments, invalid } = splitSpecText(REPORT);

    expect(segments).toEqual([
      { type: "text", text: "Here is your report.\n\n" },
      { type: "patch", patch: PATCH },
      { type: "text", text: "\nLet me know." },
    ]);
    expect(invalid).toEqual([]);
  });

  it("splits heuristic patches without a fence", () => {
    const { segments } = splitSpecText(`Hi\n${PATCH_LINE}\nDone.\n`);

    expect(segments).toEqual([
      { type: "text", text: "Hi\n" },
      { type: "patch", patch: PATCH },
      { type: "text", text: "Done.\n" },
    ]);
  });

  it("reports lines inside a fence that are not patches", () => {
    const { segments, invalid } = splitSpecText(
      `Intro\n\`\`\`spec\nnot json\n${PATCH_LINE}\n\`\`\`\n`,
    );

    expect(invalid).toEqual(["not json"]);
    expect(segments).toEqual([
      { type: "text", text: "Intro\n" },
      { type: "patch", patch: PATCH },
    ]);
  });

  it("reports a fenced statement that only fails when the fence flushes", () => {
    const { segments, invalid } = splitSpecText("```spec\nStack(\n```");

    expect(segments).toEqual([]);
    expect(invalid).toEqual(["Stack("]);
  });

  it("returns no segments for empty text", () => {
    expect(splitSpecText("")).toEqual({ segments: [], invalid: [] });
  });

  it.each([
    REPORT,
    `x\n   ${PATCH_LINE}\ny`,
    "just prose",
    "prose with a trailing newline\n",
    "trailing whitespace\n \t",
    "a\n \t\nb\n",
    'x\n   {"not":"a patch"}\ny',
    "  ```js\n  code\n  ```\n",
    "x\n  ```spec\n  not a patch\n  ```\ny",
    `${PATCH_LINE}\n${PATCH_LINE}\n`,
  ])("matches the prose the transform streams for %j", async (input) => {
    expect(splitProse(input)).toBe(await transformProse(input));
  });

  it("is exported from the package entry point", () => {
    expect(splitSpecTextFromIndex).toBe(splitSpecText);
  });
});

describe("splitSpecText - multiple blocks", () => {
  it("replays a multi-block transcript like the transform", async () => {
    const blocks = [
      "Here is your report.\n",
      `\`\`\`spec\n${PATCH_LINE}\n\`\`\`\n`,
      "Let me know.",
    ];

    expect(splitBlockProse(blocks)).toBe(await transformBlockProse(blocks));
    expect(splitSpecText(blocks).segments).toEqual([
      { type: "text", text: "Here is your report.\n" },
      { type: "patch", patch: PATCH },
      { type: "text", text: "Let me know." },
    ]);
  });

  it("reads every block as starting on a fresh line", async () => {
    const blocks = ["Intro without a break", `${PATCH_LINE}\n`];

    expect(splitBlockProse(blocks)).toBe("Intro without a break");
    expect(await transformBlockProse(blocks)).toBe("Intro without a break");
    expect(splitSpecText(blocks).segments).toEqual([
      { type: "text", text: "Intro without a break" },
      { type: "patch", patch: PATCH },
    ]);
  });

  it("does not carry an open fence into the next block", async () => {
    const blocks = ["```spec\n", `${PATCH_LINE}\nOutro\n`];

    expect(splitSpecText(blocks).segments).toEqual([
      { type: "patch", patch: PATCH },
      { type: "text", text: "Outro\n" },
    ]);
    expect(splitBlockProse(blocks)).toBe(await transformBlockProse(blocks));
  });

  it("keeps the prose of every block in order", async () => {
    const blocks = ["One\n", "Two\n", "Three\n"];

    expect(splitBlockProse(blocks)).toBe("One\nTwo\nThree\n");
    expect(splitBlockProse(blocks)).toBe(await transformBlockProse(blocks));
  });

  it("reads a one-element array like a string", () => {
    for (const input of [
      REPORT,
      `Hi\n${PATCH_LINE}\nDone.\n`,
      "plain prose",
      "trailing whitespace\n \t",
    ]) {
      expect(splitSpecText([input])).toEqual(splitSpecText(input));
    }
  });

  it("returns no segments for no blocks", () => {
    expect(splitSpecText([])).toEqual({ segments: [], invalid: [] });
  });
});

// =============================================================================
// #424 - prose that carries blank lines must not gain more of them
// =============================================================================

describe("mixed blank-line stream", () => {
  const STREAM = "First\n\nSecond\n";

  /**
   * Push chunks through the parser and append `onText` verbatim, the way the
   * framework hooks do.
   */
  function accumulate(chunks: string[]): string {
    let accumulatedText = "";
    const parser = createMixedStreamParser({
      onText(text) {
        accumulatedText += text;
      },
      onPatch() {},
    });

    for (const chunk of chunks) {
      parser.push(chunk);
    }
    parser.flush();

    return accumulatedText;
  }

  it("keeps a single blank line when the stream arrives at once", () => {
    const text = accumulate([STREAM]);

    expect(text).toBe(STREAM);
    expect(text).not.toContain("\n\n\n");
  });

  it("keeps a single blank line at every chunk boundary", () => {
    for (let split = 0; split <= STREAM.length; split++) {
      expect(accumulate([STREAM.slice(0, split), STREAM.slice(split)])).toBe(
        STREAM,
      );
    }
    expect(accumulate(STREAM.split(""))).toBe(STREAM);
  });

  it("matches the prose the transform streams", async () => {
    expect(await transformProse(STREAM)).toBe(STREAM);
    expect(splitProse(STREAM)).toBe(STREAM);
  });

  it("keeps a blank line between prose and a patch", async () => {
    const input = `First\n\n${PATCH_LINE}\n\nSecond\n`;

    expect(accumulate([input])).toBe(await transformProse(input));
    expect(splitProse(input)).toBe(await transformProse(input));
  });
});

const streamSchema = defineSchema((s) => ({
  spec: s.object({
    root: s.string(),
    elements: s.record(
      s.object({
        type: s.ref("catalog.components"),
        props: s.propsOf("catalog.components"),
        children: s.array(s.string()),
        slots: { ...s.record(s.array(s.string())), ...s.optional() },
      }),
    ),
  }),
  catalog: s.object({
    components: s.map({
      props: s.zod(),
      slots: s.array(s.string()),
      description: s.string(),
    }),
    actions: s.map({ description: s.string() }),
  }),
}));

const streamCatalog = defineCatalog(streamSchema, {
  components: {
    Stack: {
      props: z.object({
        direction: z.string().optional(),
        gap: z.string().optional(),
      }),
      slots: [],
      description: "Vertical or horizontal stack",
    },
    Card: {
      props: z.object({ padding: z.string().optional() }),
      slots: ["header", "heading / title"],
      description: "Card",
    },
    Text: {
      props: z.object({
        content: z.string(),
        variant: z.string().optional(),
        weight: z.string().optional(),
      }),
      slots: [],
      description: "Text",
    },
    List: {
      props: z.object({ items: z.any() }),
      slots: [],
      description: "List",
    },
    Chart: {
      props: z.object({
        min: z.number().optional(),
        max: z.number().optional(),
      }),
      slots: [],
      description: "Chart",
    },
    Divider: { props: z.object({}), slots: [], description: "Divider" },
    Row: {
      props: z.object({ id: z.number().optional() }),
      slots: [],
      description: "Row",
    },
  },
  actions: {
    save: { description: "Save" },
    go: { description: "Go" },
    reset: { description: "Reset" },
  },
});

interface BuildOptions {
  chunk?: number;
  catalog?: StreamCatalogLike;
}

/** Compile call-tree text, optionally in fixed-size chunks, and return the spec plus parse errors. */
function buildSpec(text: string, options: BuildOptions = {}) {
  const compiler = createSpecStreamCompiler<Record<string, unknown>>(
    {},
    options.catalog,
  );
  const chunk = options.chunk ?? 0;
  if (chunk > 0) {
    for (let i = 0; i < text.length; i += chunk) {
      compiler.push(text.slice(i, i + chunk));
    }
  } else {
    compiler.push(text);
  }
  compiler.flush();
  return { spec: compiler.getResult(), errors: compiler.getErrors() };
}

async function transformWithCatalog(deltas: string[]): Promise<StreamChunk[]> {
  const transform = streamCatalog.createStreamTransform();
  const writer = transform.writable.getWriter();
  const reader = transform.readable.getReader();

  const chunks: StreamChunk[] = [];
  const readAll = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value as unknown as StreamChunk);
    }
  })();

  for (const delta of deltas) {
    await writer.write(delta);
  }
  await writer.close();
  await readAll;

  return chunks;
}

describe("braced call tree", () => {
  it("builds a nested tree from positional and sparse keyword args", () => {
    const { spec, errors } = buildSpec(
      [
        'Stack(direction:"column", gap:"md"){',
        '  Card(padding:"lg"){',
        '    Text("Hello", weight:"bold")',
        "    Divider()",
        "  }",
        '  List(items:$state("/items")){',
        '    Text($item("/title"))',
        "  }",
        "}",
      ].join("\n"),
      { catalog: streamCatalog },
    );

    expect(errors).toEqual([]);
    expect(spec).toEqual({
      root: "e1",
      elements: {
        e1: {
          type: "Stack",
          props: { direction: "column", gap: "md" },
          children: ["e2", "e5"],
        },
        e2: { type: "Card", props: { padding: "lg" }, children: ["e3", "e4"] },
        e3: {
          type: "Text",
          props: { content: "Hello", weight: "bold" },
          children: [],
        },
        e4: { type: "Divider", props: {}, children: [] },
        e5: {
          type: "List",
          props: { items: { $state: "/items" } },
          children: ["e6"],
        },
        e6: {
          type: "Text",
          props: { content: { $item: "/title" } },
          children: [],
        },
      },
    });
  });

  it("accepts prop-less containers and prop-less leaves", () => {
    const { spec } = buildSpec('Stack{ Text("a") Divider() }', {
      catalog: streamCatalog,
    });

    expect(spec).toEqual({
      root: "e1",
      elements: {
        e1: { type: "Stack", props: {}, children: ["e2", "e3"] },
        e2: { type: "Text", props: { content: "a" }, children: [] },
        e3: { type: "Divider", props: {}, children: [] },
      },
    });
  });

  it("routes named slots, including quoted slot names", () => {
    const { spec, errors } = buildSpec(
      [
        'Card("body"){',
        '  @header{ Text("Title", weight:"bold") }',
        '  @"heading / title"{ Text("Second") }',
        '  Text("Body")',
        "}",
      ].join("\n"),
      { catalog: streamCatalog },
    );

    expect(errors).toEqual([]);
    expect(spec).toEqual({
      root: "e1",
      elements: {
        e1: {
          type: "Card",
          props: { padding: "body" },
          slots: { header: ["e2"], "heading / title": ["e3"] },
          children: ["e4"],
        },
        e2: {
          type: "Text",
          props: { content: "Title", weight: "bold" },
          children: [],
        },
        e3: { type: "Text", props: { content: "Second" }, children: [] },
        e4: { type: "Text", props: { content: "Body" }, children: [] },
      },
    });
  });

  it("accepts a quoted component name that is not an identifier", () => {
    const { spec, errors } = buildSpec(
      '"Reading / value"(42){\n  Text("inner")\n}',
      { catalog: streamCatalog },
    );

    expect(errors).toEqual([]);
    expect(spec).toEqual({
      root: "e1",
      elements: {
        e1: { type: "Reading / value", props: { _0: 42 }, children: ["e2"] },
        e2: { type: "Text", props: { content: "inner" }, children: [] },
      },
    });
  });

  it("records a parse error for an unknown root-level statement", () => {
    const { spec, errors } = buildSpec("@@@");

    expect(spec).toEqual({});
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe("indented call tree", () => {
  const TREE = [
    'Stack(direction:"vertical", gap:"md")',
    '  Card(padding:"lg")',
    '    Text(content:"Revenue", variant:"heading")',
    "    Row(id:1)",
    '      Text(content:{$cond:{$state:"/a"},$then:"A",$else:"B"})',
    '      Text(content:"More",$visible:{$state:"/show"})',
    "    Divider",
    '  List(items:{$state:"/items"},$repeat:["/items","id"])',
    '    Text(content:{$item:"title"},$on:{press:"save"})',
    "$ /a = 1",
    "$ = {b:{c:2}}",
  ].join("\n");

  const EXPECTED = {
    root: "e1",
    elements: {
      e1: {
        type: "Stack",
        props: { direction: "vertical", gap: "md" },
        children: ["e2", "e8"],
      },
      e2: {
        type: "Card",
        props: { padding: "lg" },
        children: ["e3", "e4", "e7"],
      },
      e3: {
        type: "Text",
        props: { content: "Revenue", variant: "heading" },
        children: [],
      },
      e4: { type: "Row", props: { id: 1 }, children: ["e5", "e6"] },
      e5: {
        type: "Text",
        props: {
          content: { $cond: { $state: "/a" }, $then: "A", $else: "B" },
        },
        children: [],
      },
      e6: {
        type: "Text",
        props: { content: "More" },
        visible: { $state: "/show" },
        children: [],
      },
      e7: { type: "Divider", props: {}, children: [] },
      e8: {
        type: "List",
        props: { items: { $state: "/items" } },
        repeat: { statePath: "/items", key: "id" },
        children: ["e9"],
      },
      e9: {
        type: "Text",
        props: { content: { $item: "title" } },
        on: { press: { action: "save" } },
        children: [],
      },
    },
    state: { b: { c: 2 } },
  };

  it("builds a four-level tree from indentation alone", () => {
    const { spec, errors } = buildSpec(TREE, { catalog: streamCatalog });

    expect(errors).toEqual([]);
    expect(spec).toEqual(EXPECTED);
  });

  it.each([
    ["single character", 1],
    ["three characters", 3],
    ["whole lines", 11],
  ])("keeps the tree identical for %s chunks", (_, size) => {
    const { spec, errors } = buildSpec(TREE, {
      chunk: size,
      catalog: streamCatalog,
    });

    expect(errors).toEqual([]);
    expect(spec).toEqual(EXPECTED);
  });

  it("keeps slots, multi-line props, and trailing state identical in any chunk", () => {
    const text = [
      'Stack(gap:"md")',
      '  Card(padding:"lg")',
      "    @header",
      '      Text(content:"Title")',
      "    @default",
      '      Text(content:"Body")',
      "  List(items:[",
      '    {label:"A", value:1},',
      '    {label:"B", value:2}',
      "  ])",
      '    Text(content:"row")',
      "  Chart(min:0, max:10)",
      '$ /active = "all"',
    ].join("\n");

    const single = buildSpec(text, { catalog: streamCatalog });
    expect(single.errors).toEqual([]);
    expect(single.spec).toEqual({
      root: "e1",
      elements: {
        e1: {
          type: "Stack",
          props: { gap: "md" },
          children: ["e2", "e5", "e7"],
        },
        e2: {
          type: "Card",
          props: { padding: "lg" },
          slots: { header: ["e3"], default: ["e4"] },
          children: [],
        },
        e3: { type: "Text", props: { content: "Title" }, children: [] },
        e4: { type: "Text", props: { content: "Body" }, children: [] },
        e5: {
          type: "List",
          props: {
            items: [
              { label: "A", value: 1 },
              { label: "B", value: 2 },
            ],
          },
          children: ["e6"],
        },
        e6: { type: "Text", props: { content: "row" }, children: [] },
        e7: { type: "Chart", props: { min: 0, max: 10 }, children: [] },
      },
      state: { active: "all" },
    });

    for (const size of [1, 2, 5, 13, 64]) {
      const chunked = buildSpec(text, {
        chunk: size,
        catalog: streamCatalog,
      });
      expect(chunked.errors).toEqual([]);
      expect(chunked.spec).toEqual(single.spec);
    }
  });

  it("counts a tab as two columns and accepts CRLF lines", () => {
    const text = ["Stack", "\tCard", '\t\tText(content:"a")', "\tDivider"].join(
      "\r\n",
    );

    const single = buildSpec(text, { catalog: streamCatalog });
    expect(single.errors).toEqual([]);
    expect(single.spec).toEqual({
      root: "e1",
      elements: {
        e1: { type: "Stack", props: {}, children: ["e2", "e4"] },
        e2: { type: "Card", props: {}, children: ["e3"] },
        e3: { type: "Text", props: { content: "a" }, children: [] },
        e4: { type: "Divider", props: {}, children: [] },
      },
    });

    for (const size of [1, 3, 9]) {
      expect(buildSpec(text, { chunk: size, catalog: streamCatalog })).toEqual(
        single,
      );
    }
  });

  it("accepts a prop-less leaf on the last line without a newline", () => {
    const { spec, errors } = buildSpec("Stack\n  Card\n  Divider", {
      catalog: streamCatalog,
    });

    expect(errors).toEqual([]);
    expect(spec).toEqual({
      root: "e1",
      elements: {
        e1: { type: "Stack", props: {}, children: ["e2", "e3"] },
        e2: { type: "Card", props: {}, children: [] },
        e3: { type: "Divider", props: {}, children: [] },
      },
    });
  });

  it("reports an indented slot with no parent", () => {
    const { errors } = buildSpec("@header\n  Divider", {
      catalog: streamCatalog,
    });

    expect(errors).toEqual(["Slot outside a container"]);
  });

  it("opens named slots from indented lines", () => {
    const { spec, errors } = buildSpec(
      [
        "Card",
        "  @header",
        '    Text(content:"Title")',
        "  @default",
        '    Text(content:"Body")',
        '    Text(content:"More")',
      ].join("\n"),
      { catalog: streamCatalog },
    );

    expect(errors).toEqual([]);
    expect(spec).toEqual({
      root: "e1",
      elements: {
        e1: {
          type: "Card",
          props: {},
          slots: { header: ["e2"], default: ["e3", "e4"] },
          children: [],
        },
        e2: { type: "Text", props: { content: "Title" }, children: [] },
        e3: { type: "Text", props: { content: "Body" }, children: [] },
        e4: { type: "Text", props: { content: "More" }, children: [] },
      },
    });
  });

  it("discards a second column-0 root with its indented children", () => {
    const { spec, errors } = buildSpec(
      [
        "Stack",
        "  Divider",
        "Row(id:2)",
        '  Text(content:"dropped")',
        '    Text(content:"also dropped")',
        "  @header",
        '    Text(content:"slot dropped")',
        "$ /kept = true",
      ].join("\n"),
      { catalog: streamCatalog },
    );

    expect(errors).toEqual([
      "Multiple top-level roots are not allowed; wrap children in a single root component",
    ]);
    expect(spec).toEqual({
      root: "e1",
      elements: {
        e1: { type: "Stack", props: {}, children: ["e2"] },
        e2: { type: "Divider", props: {}, children: [] },
      },
      state: { kept: true },
    });
  });

  it("keeps sloppy indentation inside braces from nesting siblings", () => {
    const { spec, errors } = buildSpec(
      [
        "Stack{",
        '  Card(padding:"lg")',
        '      Text(content:"a")',
        '        Text(content:"b")',
        "}",
      ].join("\n"),
      { catalog: streamCatalog },
    );

    expect(errors).toEqual([]);
    expect(spec).toEqual({
      root: "e1",
      elements: {
        e1: {
          type: "Stack",
          props: {},
          children: ["e2", "e3", "e4"],
        },
        e2: { type: "Card", props: { padding: "lg" }, children: [] },
        e3: { type: "Text", props: { content: "a" }, children: [] },
        e4: { type: "Text", props: { content: "b" }, children: [] },
      },
    });
  });

  it("mixes braced children under an indented parent", () => {
    const { spec, errors } = buildSpec(
      ["Stack", "  Card{", '    Text(content:"a")', "  }", "  Divider"].join(
        "\n",
      ),
      { catalog: streamCatalog },
    );

    expect(errors).toEqual([]);
    expect(spec).toEqual({
      root: "e1",
      elements: {
        e1: { type: "Stack", props: {}, children: ["e2", "e4"] },
        e2: { type: "Card", props: {}, children: ["e3"] },
        e3: { type: "Text", props: { content: "a" }, children: [] },
        e4: { type: "Divider", props: {}, children: [] },
      },
    });
  });

  it("parses an indented tree inside a spec fence", () => {
    const stream = [
      "Here is the panel.",
      "",
      "```spec",
      'Stack(direction:"vertical")',
      '  Text(content:"Total")',
      "  Divider",
      "$ /total = 42",
      "```",
    ].join("\n");

    const texts: string[] = [];
    const patchList: SpecStreamLine[] = [];
    const parser = createMixedStreamParser(
      {
        onText: (text) => texts.push(text),
        onPatch: (patch) => patchList.push(patch),
      },
      streamCatalog,
    );

    for (const char of stream) parser.push(char);
    parser.flush();

    const spec: Record<string, unknown> = {};
    for (const patch of patchList) {
      applySpecStreamPatch(spec, patch);
    }

    expect(texts.join("")).toBe("Here is the panel.\n\n");
    expect(spec).toEqual({
      root: "e1",
      elements: {
        e1: {
          type: "Stack",
          props: { direction: "vertical" },
          children: ["e2", "e3"],
        },
        e2: { type: "Text", props: { content: "Total" }, children: [] },
        e3: { type: "Divider", props: {}, children: [] },
      },
      state: { total: 42 },
    });

    const split = splitSpecText(stream);
    expect(split.invalid).toEqual([]);
    const splitSpec: Record<string, unknown> = {};
    for (const segment of split.segments) {
      if (segment.type === "patch")
        applySpecStreamPatch(splitSpec, segment.patch);
    }
    expect(splitSpec).toEqual(spec);
  });

  it("streams 2000 indented lines in linear time", () => {
    const lines = ["Stack"];
    for (let index = 0; index < 2000; index += 1) {
      lines.push(`  Text(content:"row ${index}")`);
    }
    const text = lines.join("\n");

    const compiler = createSpecStreamCompiler<Record<string, unknown>>(
      {},
      streamCatalog,
    );
    const started = Date.now();
    for (let index = 0; index < text.length; index += 64) {
      compiler.push(text.slice(index, index + 64));
    }
    compiler.flush();
    const elapsed = Date.now() - started;

    const elements = compiler.getResult().elements as Record<string, unknown>;
    expect(compiler.getErrors()).toEqual([]);
    expect(Object.keys(elements)).toHaveLength(2001);
    expect(elapsed).toBeLessThan(200);
  });
});

describe("streaming chunk boundaries", () => {
  const TREE = [
    'Stack(gap:"md"){',
    '  Card($visible:{"$cond":{"when":"/a","then":true}}){',
    '    Text("Hi", weight:"bold")',
    "    Chart(min:6.5, max:1e3)",
    "  }",
    "}",
  ].join("\n");

  const EXPECTED = {
    root: "e1",
    elements: {
      e1: { type: "Stack", props: { gap: "md" }, children: ["e2"] },
      e2: {
        type: "Card",
        props: {},
        visible: { $cond: { when: "/a", then: true } },
        children: ["e3", "e4"],
      },
      e3: {
        type: "Text",
        props: { content: "Hi", weight: "bold" },
        children: [],
      },
      e4: { type: "Chart", props: { min: 6.5, max: 1000 }, children: [] },
    },
  };

  it.each([1, 7])("produces the same tree for %i-character chunks", (size) => {
    const chunked = buildSpec(TREE, { chunk: size, catalog: streamCatalog });

    expect(chunked.errors).toEqual([]);
    expect(chunked.spec).toEqual(EXPECTED);
    expect(chunked.spec).toEqual(
      buildSpec(TREE, { catalog: streamCatalog }).spec,
    );
  });

  it("does not commit a number that continues in the next chunk", () => {
    const compiler = createSpecStreamCompiler<Record<string, unknown>>(
      {},
      streamCatalog,
    );

    const partial = compiler.push("Chart(min:6.");
    expect(partial.newPatches).toEqual([]);
    expect(partial.result).toEqual({});

    const completed = compiler.push("5)");
    expect(completed.result).toEqual({
      root: "e1",
      elements: { e1: { type: "Chart", props: { min: 6.5 }, children: [] } },
    });

    compiler.flush();
    expect(compiler.getErrors()).toEqual([]);
  });

  it("waits for a brace that arrives after the argument list", () => {
    const compiler = createSpecStreamCompiler<Record<string, unknown>>(
      {},
      streamCatalog,
    );

    compiler.push('Text("hi")');
    expect(compiler.getResult()).toEqual({
      root: "e1",
      elements: {
        e1: { type: "Text", props: { content: "hi" }, children: [] },
      },
    });

    compiler.push("{");
    compiler.push(' Text("child") ');
    compiler.push("}");
    compiler.flush();

    expect(compiler.getErrors()).toEqual([]);
    expect(compiler.getResult()).toEqual({
      root: "e1",
      elements: {
        e1: {
          type: "Text",
          props: { content: "hi" },
          children: ["e2"],
        },
        e2: { type: "Text", props: { content: "child" }, children: [] },
      },
    });
  });

  it("emits the root element before its children arrive", () => {
    const compiler = createSpecStreamCompiler<Record<string, unknown>>(
      {},
      streamCatalog,
    );

    const { result, newPatches } = compiler.push("Stack{\n");

    expect(newPatches).toEqual([
      {
        op: "add",
        path: "/elements/e1",
        value: { type: "Stack", props: {}, children: [] },
      },
      { op: "add", path: "/root", value: "e1" },
    ]);
    expect(result).toEqual({
      root: "e1",
      elements: { e1: { type: "Stack", props: {}, children: [] } },
    });
  });
});

describe("state statements", () => {
  it("replaces the whole state from a multi-line batch", () => {
    const { spec, errors } = buildSpec(
      ["$ = {", "  items: [],", "  count: 0", "}", 'Stack{ Text("x") }'].join(
        "\n",
      ),
      { catalog: streamCatalog },
    );

    expect(errors).toEqual([]);
    expect(spec.state).toEqual({ items: [], count: 0 });
    expect(spec.root).toBe("e1");
  });

  it("appends state lines progressively after the tree", () => {
    const { spec, errors } = buildSpec(
      [
        'Stack{ Text("x") }',
        "$ /items = []",
        '$ /items/- = {id:"1", title:"One"}',
        '$ /items/- = {id:"2", title:"Two"}',
        "$ /count = 2",
      ].join("\n"),
      { catalog: streamCatalog },
    );

    expect(errors).toEqual([]);
    expect(spec.state).toEqual({
      items: [
        { id: "1", title: "One" },
        { id: "2", title: "Two" },
      ],
      count: 2,
    });
  });

  it("creates missing containers on a deep state path", () => {
    const { spec, errors } = buildSpec(
      ["$ /form/fields/name = abc", "$ /form/fields/tags/- = one"].join("\n"),
    );

    expect(errors).toEqual([]);
    expect(spec.state).toEqual({
      form: { fields: { name: "abc", tags: ["one"] } },
    });
  });

  it("blocks prototype-pollution keys in batch state and state paths", () => {
    const batch = buildSpec('$ = { "__proto__": {"polluted": true}, ok: 1 }');

    expect(batch.errors).toEqual([]);
    expect(batch.spec.state).toEqual({ ok: 1 });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const path = buildSpec("$ /__proto__ = 1");
    expect(path.errors).toEqual(["Invalid state path"]);
    expect(path.spec).toEqual({});

    const nested = buildSpec("$ /a/constructor/b = 1");
    expect(nested.errors).toEqual(["Invalid state path"]);
    expect(nested.spec).toEqual({});
  });

  it("drops prototype-pollution keys from kwargs and prop objects", () => {
    const { spec, errors } = buildSpec(
      'Text("x", "__proto__": {"polluted": true}, $visible:{ok:1, "__proto__": 2})',
    );

    expect(errors).toEqual([]);
    const element = (spec.elements as Record<string, Record<string, unknown>>)
      .e1 as Record<string, unknown>;
    expect(element.props).toEqual({ _0: "x" });
    expect(element.visible).toEqual({ ok: 1 });
    expect(Object.hasOwn(element.props as object, "__proto__")).toBe(false);
  });
});

describe("expression sugar", () => {
  it("rewrites $-prefixed expressions into canonical prop objects", () => {
    const { spec, errors } = buildSpec(
      [
        "Row(",
        '  data:$state("/rows"),',
        '  label:$item("/name"),',
        '  onChange:$bind("/form/name"),',
        '  row:$bindItem("/draft"),',
        "  index:$index,",
        '  title:$t("greeting"),',
        "  formatted:$format(percent)",
        ")",
      ].join("\n"),
      { catalog: streamCatalog },
    );

    expect(errors).toEqual([]);
    expect(spec.elements).toEqual({
      e1: {
        type: "Row",
        props: {
          data: { $state: "/rows" },
          label: { $item: "/name" },
          onChange: { $bindState: "/form/name" },
          row: { $bindItem: "/draft" },
          index: { $index: true },
          title: { $template: "greeting" },
          formatted: { $format: "percent" },
        },
        children: [],
      },
    });
  });

  it("keeps canonical $cond and $computed objects intact", () => {
    const { spec, errors } = buildSpec(
      [
        "Card(",
        '  $visible:{"$cond":{"when":"/x","then":true}},',
        '  $on:{press:{"$computed":{"fn":"sum","args":[]}}}',
        ")",
      ].join("\n"),
      { catalog: streamCatalog },
    );

    expect(errors).toEqual([]);
    expect(spec.elements).toEqual({
      e1: {
        type: "Card",
        props: {},
        children: [],
        visible: { $cond: { when: "/x", then: true } },
        on: { press: { $computed: { fn: "sum", args: [] } } },
      },
    });
  });

  it("reads $visible, $on, $watch and $repeat shorthands and objects", () => {
    const { spec, errors } = buildSpec(
      [
        "Card(",
        '  $visible:"/show",',
        '  $on:{press:"save"},',
        '  $watch:{"/name":"reset"},',
        '  $repeat:["/items","id"]',
        ")",
      ].join("\n"),
      { catalog: streamCatalog },
    );

    expect(errors).toEqual([]);
    expect(spec.elements).toEqual({
      e1: {
        type: "Card",
        props: {},
        children: [],
        visible: "/show",
        on: { press: { action: "save" } },
        watch: { "/name": { action: "reset" } },
        repeat: { statePath: "/items", key: "id" },
      },
    });
  });

  it("reads the string form of $repeat", () => {
    const { spec } = buildSpec('Card($repeat:"/items")', {
      catalog: streamCatalog,
    });

    expect(spec.elements).toEqual({
      e1: {
        type: "Card",
        props: {},
        children: [],
        repeat: { statePath: "/items" },
      },
    });
  });
});

describe("turn-2 edits", () => {
  function turn2Spec() {
    return {
      root: "e1",
      elements: {
        e1: { type: "Stack", props: {}, children: ["e2"] },
        e2: { type: "Text", props: { _0: "a" } },
        e3: { type: "Card", props: {} },
      },
    };
  }

  it("applies patch lines and anchored appends without id collisions", () => {
    const compiler =
      createSpecStreamCompiler<Record<string, unknown>>(turn2Spec());

    compiler.push('@e2 + { Text("b") }\n');
    compiler.push(
      '{"op":"replace","path":"/elements/e2/props/_0","value":"A"}\n',
    );
    compiler.push("@e1:footer + Divider()\n");
    compiler.flush();

    expect(compiler.getErrors()).toEqual([]);
    expect(compiler.getResult()).toEqual({
      root: "e1",
      elements: {
        e1: {
          type: "Stack",
          props: {},
          children: ["e2"],
          slots: { footer: ["e5"] },
        },
        e2: {
          type: "Text",
          props: { _0: "A" },
          children: ["e4"],
        },
        e3: { type: "Card", props: {} },
        e4: { type: "Text", props: { _0: "b" }, children: [] },
        e5: { type: "Divider", props: {}, children: [] },
      },
    });
  });

  it("accepts a braced subtree after an anchor", () => {
    const compiler =
      createSpecStreamCompiler<Record<string, unknown>>(turn2Spec());

    compiler.push('@e1 + Card{ Text("c") }\n');
    compiler.flush();

    const result = compiler.getResult() as Record<string, unknown>;
    const elements = result.elements as Record<string, Record<string, unknown>>;

    expect(compiler.getErrors()).toEqual([]);
    expect(elements.e1.children).toEqual(["e2", "e4"]);
    expect(elements.e4).toEqual({ type: "Card", props: {}, children: ["e5"] });
    expect(elements.e5).toEqual({
      type: "Text",
      props: { _0: "c" },
      children: [],
    });
  });

  it("reports an anchor that does not exist", () => {
    const compiler =
      createSpecStreamCompiler<Record<string, unknown>>(turn2Spec());

    compiler.push('@missing + { Text("b") }\n');
    compiler.flush();

    expect(compiler.getErrors()).toEqual(["Unknown anchor missing"]);
    expect(compiler.getResult()).toEqual(turn2Spec());
  });
});

describe("catalog stream helpers", () => {
  it("maps positional args by the catalog prop order", () => {
    const compiler = streamCatalog.createStreamCompiler();
    compiler.push('Text("Hello", weight:"bold")\n');
    compiler.flush();

    expect(compiler.getResult().elements).toEqual({
      e1: {
        type: "Text",
        props: { content: "Hello", weight: "bold" },
        children: [],
      },
    });
  });

  it("emits patch lines for a call tree", async () => {
    const lines = await transformWithCatalog(['Text("Hi")\n']);

    expect(lines.map((line) => JSON.parse(line as string))).toEqual([
      {
        op: "add",
        path: "/elements/e1",
        value: { type: "Text", props: { content: "Hi" }, children: [] },
      },
      { op: "add", path: "/root", value: "e1" },
    ]);
  });

  it("passes meta, json edits and diff blocks through verbatim", async () => {
    const input = [
      "```diff",
      "--- a/spec.json",
      "+++ b/spec.json",
      "@@ -1,1 +1,1 @@",
      '-  "title": "Old"',
      '+  "title": "New"',
      "```",
      '{"__meta":{"title":"Report"}}',
      '{"__json_edit":true,"elements":{}}',
      "",
    ].join("\n");

    const lines = (await transformWithCatalog([input])) as string[];

    expect(lines.slice(0, 7)).toEqual([
      "```diff\n",
      "--- a/spec.json\n",
      "+++ b/spec.json\n",
      "@@ -1,1 +1,1 @@\n",
      '-  "title": "Old"\n',
      '+  "title": "New"\n',
      "```\n",
    ]);
    expect(lines[7]).toBe('{"__meta":{"title":"Report"}}\n');
    expect(lines[8]).toBe('{"__json_edit":true,"elements":{}}\n');
    expect(lines).toHaveLength(9);
  });
});

describe("inline chat mixed stream", () => {
  const STREAM = [
    "Here is your card.",
    "",
    "```spec",
    'Card(padding:"lg"){',
    '  Text("Hello")',
    "}",
    "```",
    "",
    "Let me know.",
  ].join("\n");

  it("emits patches for a fenced braced call tree", () => {
    const texts: string[] = [];
    const patchList: SpecStreamLine[] = [];
    const parser = createMixedStreamParser(
      {
        onText: (text) => texts.push(text),
        onPatch: (patch) => patchList.push(patch),
      },
      streamCatalog,
    );

    for (const char of STREAM) parser.push(char);
    parser.flush();

    expect(texts.join("")).toBe("Here is your card.\n\n\nLet me know.");
    expect(patchList.map((patch) => patch.path)).toEqual([
      "/elements/e1",
      "/root",
      "/elements/e2",
      "/elements/e1/children/-",
    ]);
    expect(patchList[0]).toEqual({
      op: "add",
      path: "/elements/e1",
      value: { type: "Card", props: { padding: "lg" }, children: [] },
    });
  });

  it("pipes the same stream through pipeJsonRender", async () => {
    const input = new ReadableStream<StreamChunk>({
      start(controller) {
        controller.enqueue({ type: "text-start", id: "t1" });
        controller.enqueue({
          type: "text-delta",
          id: "t1",
          delta: STREAM,
        });
        controller.enqueue({ type: "text-end", id: "t1" });
        controller.close();
      },
    });

    const output: StreamChunk[] = [];
    const reader = pipeJsonRender(input, streamCatalog).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      output.push(value);
    }

    expect(prose(output)).toBe("Here is your card.\n\n\nLet me know.");
    expect(patches(output).map((patch) => patch.path)).toEqual([
      "/elements/e1",
      "/root",
      "/elements/e2",
      "/elements/e1/children/-",
    ]);
  });
});

describe("string escapes in call args", () => {
  it("decodes newlines, tabs, unicode and unknown escapes", () => {
    const { spec, errors } = buildSpec(
      'Text("a\\nb", "c\\u0041d", "e\\qf", "g\\\\h", "i\\tb")',
    );

    expect(errors).toEqual([]);
    expect(spec.elements).toEqual({
      e1: {
        type: "Text",
        props: {
          _0: "a\nb",
          _1: "cAd",
          _2: "eqf",
          _3: "g\\h",
          _4: "i\tb",
        },
        children: [],
      },
    });
  });
});

describe("compiler security bounds", () => {
  const securityCatalog = {
    components: {
      Stack: { props: z.object({}) },
      Text: { props: z.object({ text: z.string() }) },
    },
  };

  it("allocates safely when initial elements contain IDs at or above MAX_SAFE_INTEGER", () => {
    const initial: Spec = {
      root: "e9007199254740992",
      elements: {
        e9007199254740991: { type: "Text", props: { text: "max" } },
        e9007199254740992: { type: "Stack", props: {}, children: [] },
        e99999999999999999999: { type: "Text", props: { text: "huge" } },
      },
    };
    const compiler = createSpecStreamCompiler<Spec>(initial, securityCatalog);
    const { result, newPatches } = compiler.push(
      '@e9007199254740992 + { Text("Safe") }\n',
    );
    compiler.flush();

    expect(compiler.getErrors()).toEqual([]);
    expect(newPatches.length).toBeGreaterThan(0);
    expect(result.elements.e1).toEqual({
      type: "Text",
      props: { text: "Safe" },
      children: [],
    });
    expect(result.elements.e9007199254740992?.children).toEqual(["e1"]);
  });

  it("collapses absent nested state paths into one subtree patch and rejects excessive depth or byte length", () => {
    const compiler = createSpecStreamCompiler<Spec>({}, securityCatalog);
    compiler.push("$ /a/b/c/d = 42\n");
    compiler.flush();

    expect(compiler.getErrors()).toEqual([]);
    expect(compiler.getResult().state).toEqual({ a: { b: { c: { d: 42 } } } });
    const statePatches = compiler
      .getPatches()
      .filter((p) => p.path.startsWith("/state"));
    expect(statePatches).toEqual([
      { op: "add", path: "/state", value: {} },
      { op: "add", path: "/state/a", value: { b: { c: { d: 42 } } } },
    ]);

    const deepPath = "/" + Array.from({ length: 40 }, () => "x").join("/");
    const deepCompiler = createSpecStreamCompiler<Spec>({}, securityCatalog);
    deepCompiler.push(`$ ${deepPath} = 1\n`);
    deepCompiler.flush();
    expect(deepCompiler.getPatches()).toEqual([]);
    expect(deepCompiler.getErrors()[0]).toContain("maximum depth");

    const longPath = "/" + "a".repeat(1100);
    const longCompiler = createSpecStreamCompiler<Spec>({}, securityCatalog);
    longCompiler.push(`$ ${longPath} = 1\n`);
    longCompiler.flush();
    expect(longCompiler.getPatches()).toEqual([]);
    expect(longCompiler.getErrors()[0]).toContain("maximum byte length");
  });

  it("bounds container nesting depth", () => {
    const open = Array.from({ length: 70 }, () => "Stack{").join("");
    const close = "}".repeat(70);
    const compiler = createSpecStreamCompiler<Spec>({}, securityCatalog);
    compiler.push(open + close);
    compiler.flush();

    expect(
      compiler.getErrors().some((e) => e.includes("nesting depth exceeded")),
    ).toBe(true);
  });

  it("rejects a patch that exceeds the clone budget without mutating the result", () => {
    const compiler = createSpecStreamCompiler<Record<string, unknown>>({});
    const value = Array.from({ length: 100_001 }, (_, index) => index);
    compiler.push(`${JSON.stringify({ op: "add", path: "/state", value })}\n`);
    compiler.flush();

    expect(compiler.getErrors()).toEqual(["Clone node budget exceeded"]);
    expect(compiler.getResult()).toEqual({});
    expect(compiler.getPatches()).toEqual([]);
  });
});

describe("stream error recovery", () => {
  function compileChunks(chunks: string[]) {
    const compiler = createSpecStreamCompiler<Record<string, unknown>>({});
    for (const chunk of chunks) compiler.push(chunk);
    compiler.flush();
    return {
      result: compiler.getResult(),
      errors: compiler.getErrors(),
      patches: compiler.getPatches(),
    };
  }

  it("discards a broken line the same way in every chunk split", () => {
    const text = 'Text(@bad) Text("stray")\n';
    const whole = compileChunks([text]);
    const afterArguments = compileChunks(["Text(@bad)", ' Text("stray")\n']);
    const perCharacter = compileChunks([...text]);

    expect(whole.result).toEqual({});
    expect(whole.errors).toHaveLength(1);
    expect(afterArguments).toEqual(whole);
    expect(perCharacter).toEqual(whole);
  });
});

const conformanceSchema = defineSchema((s) => ({
  spec: s.object({
    root: s.string(),
    elements: s.record(
      s.object({
        type: s.ref("catalog.components"),
        props: s.propsOf("catalog.components"),
        children: s.array(s.string()),
        slots: { ...s.record(s.array(s.string())), ...s.optional() },
        on: { ...s.eventsOf("catalog.components"), ...s.optional() },
        visible: { ...s.any(), ...s.optional() },
      }),
    ),
  }),
  catalog: s.object({
    components: s.map({
      props: s.zod(),
      slots: s.array(s.string()),
      events: s.array(s.string()),
      description: s.string(),
    }),
    actions: s.map({ description: s.string() }),
  }),
}));

const conformanceCatalog = defineCatalog(conformanceSchema, {
  components: {
    Stack: {
      props: z.object({ direction: z.string().optional() }),
      slots: [],
      events: [],
      description: "Stack",
    },
    Label: {
      props: z.object({
        text: z.string(),
        hint: z.string().nullable(),
        tone: z.string().optional(),
        note: z.string().nullish(),
      }),
      slots: [],
      events: [],
      description: "Label",
    },
  },
  actions: {},
});

describe("call tree against the flat-tree schema", () => {
  it("keeps leaves valid and materializes only required nullable props", () => {
    const compiler = conformanceCatalog.createStreamCompiler();
    compiler.push('Stack{ Label("hello") }');
    compiler.flush();

    const spec = compiler.getResult() as Record<string, unknown>;
    const elements = spec.elements as Record<string, Record<string, unknown>>;

    expect(compiler.getErrors()).toEqual([]);
    expect(compiler.getPatches().map((patch) => patch.path)).toEqual([
      "/elements/e1",
      "/root",
      "/elements/e2",
      "/elements/e1/children/-",
    ]);
    expect(elements.e1).toEqual({
      type: "Stack",
      props: {},
      children: ["e2"],
    });
    expect(elements.e2).toEqual({
      type: "Label",
      props: { text: "hello", hint: null },
      children: [],
    });
    expect(conformanceCatalog.validate(spec).success).toBe(true);
  });
});

describe("fenced patch followed by an anchored insert", () => {
  it("routes fenced JSON patches through the call-tree compiler", () => {
    const stream = [
      "```spec",
      '{"op":"add","path":"/elements/e1","value":{"type":"Stack","props":{},"children":[]}}',
      '{"op":"add","path":"/root","value":"e1"}',
      '@e1 + Text("Anchored")',
      'Text("Next")',
      "```",
    ].join("\n");

    const spec: Record<string, unknown> = {};
    const patches: SpecStreamLine[] = [];
    const parser = createMixedStreamParser(
      {
        onText: () => {},
        onPatch: (patch) => {
          patches.push(patch);
          applySpecStreamPatch(spec, patch);
        },
      },
      streamCatalog,
    );

    for (const char of stream) parser.push(char);
    parser.flush();

    const elements = spec.elements as Record<string, Record<string, unknown>>;

    expect(elements.e1).toEqual({
      type: "Stack",
      props: {},
      children: ["e2"],
    });
    expect(elements.e2).toEqual({
      type: "Text",
      props: { content: "Anchored" },
      children: [],
    });
    expect(elements.e3).toEqual({
      type: "Text",
      props: { content: "Next" },
      children: [],
    });
    expect(
      patches
        .filter((patch) => /^\/elements\/[^/]+$/.test(patch.path))
        .map((patch) => patch.path),
    ).toEqual(["/elements/e1", "/elements/e2", "/elements/e3"]);
  });
});

describe("unbraced anchored inserts", () => {
  function stackSpec(): Record<string, unknown> {
    return {
      root: "e1",
      elements: { e1: { type: "Stack", props: {}, children: [] } },
    };
  }

  it("attaches 70 sibling inserts without leaking the anchor frame", () => {
    const compiler = createSpecStreamCompiler<Record<string, unknown>>(
      stackSpec(),
      streamCatalog,
    );

    for (let index = 0; index < 70; index += 1) {
      compiler.push('@e1 + Text("item")\n');
    }
    compiler.flush();

    const elements = compiler.getResult().elements as Record<
      string,
      Record<string, unknown>
    >;
    const children = elements.e1?.children as string[];

    expect(compiler.getErrors()).toEqual([]);
    expect(children).toEqual(
      Array.from({ length: 70 }, (_, index) => `e${index + 2}`),
    );
    expect(children.map((id) => elements[id]?.props)).toEqual(
      Array.from({ length: 70 }, () => ({ content: "item" })),
    );
  });

  it("attaches a one-character-chunked insert and returns to the root frame", () => {
    const compiler = createSpecStreamCompiler<Record<string, unknown>>(
      stackSpec(),
      streamCatalog,
    );

    for (const char of '@e1 + Text("split")') compiler.push(char);
    compiler.push("\nDivider()\n");
    compiler.flush();

    const spec = compiler.getResult();
    const elements = spec.elements as Record<string, Record<string, unknown>>;

    expect(compiler.getErrors()).toEqual([]);
    expect(elements.e1?.children).toEqual(["e2"]);
    expect(elements.e2).toEqual({
      type: "Text",
      props: { content: "split" },
      children: [],
    });
    expect(elements.e3).toEqual({
      type: "Divider",
      props: {},
      children: [],
    });
    expect(spec.root).toBe("e3");
  });
});

describe("compiler initial spec isolation", () => {
  it("does not mutate the previous spec passed as the initial state", () => {
    const previousSpec = {
      root: "e1",
      elements: {
        e1: { type: "Stack", props: {}, children: ["e2"] },
        e2: { type: "Text", props: { _0: "a" }, children: [] as string[] },
      },
      state: { form: { fields: { name: "old" } } },
    };
    const snapshot = structuredClone(previousSpec);
    const compiler = createSpecStreamCompiler(previousSpec, streamCatalog);

    compiler.push('@e2 + Text("b")\n');
    compiler.push(
      '{"op":"replace","path":"/elements/e2/props/_0","value":"A"}\n',
    );
    compiler.push('$ /form/fields/name = "new"\n');
    compiler.flush();

    expect(compiler.getErrors()).toEqual([]);
    expect(previousSpec).toEqual(snapshot);
    expect(previousSpec.elements.e1.children).toEqual(["e2"]);
    expect(previousSpec.elements.e2.children).toEqual([]);
    expect(previousSpec.state.form.fields.name).toBe("old");

    compiler.reset(previousSpec);
    compiler.push("@e1 + Divider()\n");
    compiler.flush();

    expect(previousSpec).toEqual(snapshot);
  });

  it("clones shared copy-DAG graphs in linear time and rejects circular references", () => {
    let shared: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 40; i += 1) {
      shared = { left: shared, right: shared };
    }
    const previous = {
      root: "e1",
      elements: { e1: { type: "Card", props: {}, children: [] } },
      state: { graph: shared },
    };
    const compiler = createSpecStreamCompiler(previous);
    const cloned = compiler.getResult();
    const graph = cloned.state?.graph as Record<string, unknown>;
    expect(graph !== shared).toBe(true);
    expect(graph.left === graph.right).toBe(true);

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => createSpecStreamCompiler(cyclic)).toThrow(
      "Circular reference",
    );
  });
});

describe("bare literal values and expression aliases", () => {
  it("parses bare tokens starting with t, f, or n alongside booleans and null", () => {
    const { spec, errors } = buildSpec(
      "Frame(display:flex, overflow:none, position:top, width:full, visible:true, disabled:false, empty:null)",
    );

    expect(errors).toEqual([]);
    expect(spec.elements.e1?.props).toEqual({
      display: "flex",
      overflow: "none",
      position: "top",
      width: "full",
      visible: true,
      disabled: false,
      empty: null,
    });

    const chunked = createSpecStreamCompiler<Spec>();
    for (const ch of "Frame(display:flex,overflow:none,flag:true)") {
      chunked.push(ch);
    }
    chunked.flush();
    expect(chunked.getErrors()).toEqual([]);
    expect(chunked.getResult().elements.e1?.props).toEqual({
      display: "flex",
      overflow: "none",
      flag: true,
    });
  });

  it("normalizes $bind/$bindState and $t/$template in both call and object forms", () => {
    const { spec, errors } = buildSpec(
      'Form(a:$bind("/a"), b:$bindState("/b"), c:{"$bind":"/c"}, d:$t("Hi ${/a}"), e:$template("Bye ${/b}"), f:{"$t":"Hey ${/c}"})',
    );

    expect(errors).toEqual([]);
    expect(spec.elements.e1?.props).toEqual({
      a: { $bindState: "/a" },
      b: { $bindState: "/b" },
      c: { $bindState: "/c" },
      d: { $template: "Hi ${/a}" },
      e: { $template: "Bye ${/b}" },
      f: { $template: "Hey ${/c}" },
    });
  });

  it("accepts colon shorthand for expression values inside objects, positional args, and comments", () => {
    const { spec, errors } = buildSpec(
      '// Add button and input\nStack{\nInput("New task", $bindState:"/newTask",)\nButton("Add",$on:{press:{action:"pushState",params:{statePath:"/tasks",value:{id:"$id",title:$state:"/newTask"}}}})\n}',
    );

    expect(errors).toEqual([]);
    expect(spec.elements.e2?.props).toEqual({
      _0: "New task",
      _1: { $bindState: "/newTask" },
    });
    expect(spec.elements.e3?.on).toEqual({
      press: {
        action: "pushState",
        params: {
          statePath: "/tasks",
          value: {
            id: "$id",
            title: { $state: "/newTask" },
          },
        },
      },
    });
  });

  it("coerces primitive literals to matching Zod prop types while leaving expressions untouched", () => {
    const flatSchema = defineSchema((s) => ({
      spec: s.object({
        root: s.string(),
        elements: s.record(
          s.object({
            type: s.ref("catalog.components"),
            props: s.propsOf("catalog.components"),
            children: s.array(s.string()),
          }),
        ),
      }),
      catalog: s.object({
        components: s.map({
          props: s.zod(),
          slots: s.array(s.string()),
          description: s.string(),
        }),
      }),
    }));
    const cat = defineCatalog(flatSchema, {
      components: {
        Box: { props: z.object({}), slots: ["default"], description: "Box" },
        Heading: {
          props: z.object({
            text: z.string(),
            level: z.enum(["1", "2", "3"]).nullable(),
          }),
          slots: [],
          description: "Heading",
        },
        Metric: {
          props: z.object({
            label: z.string(),
            value: z.string(),
            size: z.union([z.literal("1"), z.literal("2")]).nullable(),
          }),
          slots: [],
          description: "Metric",
        },
        Meter: {
          props: z.object({
            value: z.number(),
            max: z.number().nullable(),
            active: z.boolean().nullable(),
          }),
          slots: [],
          description: "Meter",
        },
      },
    });

    const compiler = cat.createStreamCompiler();
    compiler.push(
      'Box{ Heading("Title", 1); Metric("Users", 12480, 2); Meter("75", "100", "true"); Meter($state("/v"), max:"200", active:"false") }\n',
    );
    const { result: spec } = compiler.flush();

    expect(compiler.getErrors()).toEqual([]);
    expect(spec.elements.e2?.props).toEqual({ text: "Title", level: "1" });
    expect(spec.elements.e3?.props).toEqual({
      label: "Users",
      value: "12480",
      size: "2",
    });
    expect(spec.elements.e4?.props).toEqual({
      value: 75,
      max: 100,
      active: true,
    });
    expect(spec.elements.e5?.props).toEqual({
      value: { $state: "/v" },
      max: 200,
      active: false,
    });
    expect(cat.validate(spec).success).toBe(true);
  });

  it("materializes required nullable keys inside nested object and array props", () => {
    const flatSchema = defineSchema((s) => ({
      spec: s.object({
        root: s.string(),
        elements: s.record(
          s.object({
            type: s.ref("catalog.components"),
            props: s.propsOf("catalog.components"),
            children: s.array(s.string()),
          }),
        ),
      }),
      catalog: s.object({
        components: s.map({
          props: s.zod(),
          slots: s.array(s.string()),
          description: s.string(),
        }),
      }),
    }));
    const cat = defineCatalog(flatSchema, {
      components: {
        Root: { props: z.object({}), slots: ["default"], description: "Root" },
        Table: {
          props: z.object({
            columns: z.array(
              z.object({
                header: z.string(),
                width: z.string().nullable(),
                align: z.enum(["left", "center", "right"]).nullable(),
              }),
            ),
          }),
          slots: [],
          description: "Table",
        },
        Mesh: {
          props: z.object({
            material: z
              .object({
                color: z.string().nullable(),
                metalness: z.number().nullable(),
                wireframe: z.boolean().nullable(),
              })
              .nullable(),
          }),
          slots: [],
          description: "Mesh",
        },
      },
    });

    const compiler = cat.createStreamCompiler();
    compiler.push(
      'Root{ Table([{header:"Item"},{header:"Qty",align:"right"}]); Mesh({color:"#fff",metalness:"0.5"}); Mesh($state("/mat")) }\n',
    );
    const { result: spec } = compiler.flush();

    expect(compiler.getErrors()).toEqual([]);
    expect(spec.elements.e2?.props).toEqual({
      columns: [
        { header: "Item", width: null, align: null },
        { header: "Qty", width: null, align: "right" },
      ],
    });
    expect(spec.elements.e3?.props).toEqual({
      material: { color: "#fff", metalness: 0.5, wireframe: null },
    });
    expect(spec.elements.e4?.props).toEqual({
      material: { $state: "/mat" },
    });
    expect(cat.validate(spec).success).toBe(true);
  });
});

describe("call tree diagnostics", () => {
  it("keeps the first root and drops a second top-level call with its children block", () => {
    const compiler = createSpecStreamCompiler<Record<string, unknown>>(
      {},
      streamCatalog,
    );
    compiler.push(
      'Stack{ Card("a") }\nText("stray"){ Divider() }\n$ /tab = "a"\n',
    );
    compiler.flush();

    expect(compiler.getErrors()).toEqual([
      "Multiple top-level roots are not allowed; wrap children in a single root component",
    ]);
    expect(compiler.getResult()).toEqual({
      root: "e1",
      elements: {
        e1: { type: "Stack", props: {}, children: ["e2"] },
        e2: { type: "Card", props: { padding: "a" }, children: [] },
      },
      state: { tab: "a" },
    });
  });

  it("still lets the first unanchored call replace a seeded root", () => {
    const compiler = createSpecStreamCompiler<Record<string, unknown>>(
      {
        root: "e1",
        elements: { e1: { type: "Stack", props: {}, children: [] } },
      },
      streamCatalog,
    );
    compiler.push('Card("a")\n');
    compiler.flush();

    expect(compiler.getErrors()).toEqual([]);
    expect(compiler.getResult().root).toBe("e2");
  });

  it("closes an open root block cleanly at EOF without losing emitted children", () => {
    const compiler = createSpecStreamCompiler<Record<string, unknown>>(
      {},
      streamCatalog,
    );
    compiler.push('Stack{ Text("a")\n$ = {"ready":true}');
    compiler.flush();

    expect(compiler.getErrors()).toEqual([]);
    const elements = compiler.getResult().elements as Record<
      string,
      Record<string, unknown>
    >;
    expect(elements.e1?.children).toEqual(["e2"]);
    expect(compiler.getResult().state).toEqual({ ready: true });
  });

  it("omits bare undefined so later positional and named props keep their slot", () => {
    const positional = conformanceCatalog.createStreamCompiler();
    positional.push('Stack{ Label("hello", undefined, "warm") }');
    positional.flush();

    expect(positional.getErrors()).toEqual([]);
    expect(
      (positional.getResult() as Record<string, unknown>).elements,
    ).toMatchObject({
      e2: { props: { text: "hello", hint: null, tone: "warm" } },
    });

    const named = conformanceCatalog.createStreamCompiler();
    named.push('Stack{ Label(text:"hi", hint:undefined, tone:"cool") }');
    named.flush();

    expect(named.getErrors()).toEqual([]);
    expect(
      (named.getResult() as Record<string, unknown>).elements,
    ).toMatchObject({
      e2: { props: { text: "hi", hint: null, tone: "cool" } },
    });
  });

  it('keeps quoted "undefined" a string and reports bare undefined for a required prop', () => {
    const quoted = conformanceCatalog.createStreamCompiler();
    quoted.push('Stack{ Label(text:"undefined", hint:"undefined") }');
    quoted.flush();

    expect(quoted.getErrors()).toEqual([]);
    expect(
      (quoted.getResult() as Record<string, unknown>).elements,
    ).toMatchObject({
      e2: { props: { text: "undefined", hint: "undefined" } },
    });

    const required = conformanceCatalog.createStreamCompiler();
    required.push("Stack{ Label(undefined) }");
    required.flush();

    expect(required.getErrors()).toEqual([
      'Label: bare undefined passed for required prop "text"',
    ]);
    expect(
      (required.getResult() as Record<string, unknown>).elements,
    ).toMatchObject({ e2: { props: { hint: null } } });
  });
});

describe("stream stress bounds", () => {
  const INVALID_JSON_LINE = '{"op":"add"}';

  it("caps retained fence errors and stays linear across thousands of invalid lines", () => {
    const count = 5_000;
    const stream = [
      "```spec\n",
      ...Array.from({ length: count }, () => `${INVALID_JSON_LINE}\n`),
      "```\n",
    ].join("");

    const parsedPatches: SpecStreamLine[] = [];
    const mixedStarted = performance.now();
    const parser = createMixedStreamParser({
      onText: () => {},
      onPatch: (patch) => parsedPatches.push(patch),
    });
    parser.push(stream);
    parser.flush();
    const mixedElapsed = performance.now() - mixedStarted;

    const splitStarted = performance.now();
    const { invalid } = splitSpecText(stream);
    const splitElapsed = performance.now() - splitStarted;

    const compiler = createSpecStreamCompiler<Record<string, unknown>>({});
    const compilerStarted = performance.now();
    for (let i = 0; i < count; i += 1) {
      compiler.push(`${INVALID_JSON_LINE}\n`);
    }
    compiler.flush();
    const compilerElapsed = performance.now() - compilerStarted;

    expect(parsedPatches).toEqual([]);
    expect(invalid).toHaveLength(count);
    expect(compiler.getErrors()).toHaveLength(1_000);
    expect(compiler.getErrors()[0]).toBe("Unrecognized JSON statement");
    expect(mixedElapsed).toBeLessThan(200);
    expect(splitElapsed).toBeLessThan(200);
    expect(compilerElapsed).toBeLessThan(200);
  });

  it("stays linear across two thousand one-line chunks of a multiline state batch", () => {
    const itemCount = 1_996;
    const padding = "padding ".repeat(9);
    const text = [
      "$ = {",
      '  "title": "say \\"hi\\"",',
      ...Array.from(
        { length: itemCount },
        (_, index) => `  "item${index}": "${padding}${index}",`,
      ),
      "}",
      "",
    ].join("\n");

    const lines = text
      .slice(0, -1)
      .split("\n")
      .map((line) => `${line}\n`);
    const escapeLine = lines.findIndex((line) => line.includes('\\"'));
    const escapeSplit = lines[escapeLine]!.indexOf('\\"') + 1;
    const chunks = [
      ...lines.slice(0, escapeLine),
      lines[escapeLine]!.slice(0, escapeSplit),
      lines[escapeLine]!.slice(escapeSplit),
      ...lines.slice(escapeLine + 1),
    ];

    const expected: Record<string, unknown> = { title: 'say "hi"' };
    for (let index = 0; index < itemCount; index += 1) {
      expected[`item${index}`] = `${padding}${index}`;
    }

    const compiler = createSpecStreamCompiler<Record<string, unknown>>({});
    const started = performance.now();
    for (const chunk of chunks) compiler.push(chunk);
    compiler.flush();
    const elapsed = performance.now() - started;

    expect(chunks).toHaveLength(2_000);
    expect(chunks[escapeLine]!.endsWith("\\")).toBe(true);
    expect(chunks[escapeLine + 1]!.startsWith('"')).toBe(true);
    expect(compiler.getErrors()).toEqual([]);
    expect(compiler.getResult().state).toEqual(expected);
    expect(elapsed).toBeLessThan(200);
  });

  it("stays linear across thousands of one-line chunks of an unterminated state statement", () => {
    const compiler = createSpecStreamCompiler<Record<string, unknown>>({});
    const started = performance.now();
    for (let i = 0; i < 8_000; i += 1) compiler.push("$ = {\n");
    compiler.flush();
    const elapsed = performance.now() - started;

    expect(compiler.getResult()).toEqual({});
    expect(compiler.getErrors().length).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(200);
  });

  it("stays linear across thousands of one-line chunks of an unterminated JSON patch", () => {
    const compiler = createSpecStreamCompiler<Record<string, unknown>>({});
    const started = performance.now();
    for (let i = 0; i < 8_000; i += 1) compiler.push('{"op":"add",\n');
    compiler.flush();
    const elapsed = performance.now() - started;

    expect(compiler.getResult()).toEqual({});
    expect(compiler.getErrors().length).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(200);
  });

  it("stays linear across block and line chunks of an unterminated argument list", () => {
    const chunked = (text: string, size: number) => {
      const compiler = createSpecStreamCompiler<Record<string, unknown>>({});
      const started = performance.now();
      for (let i = 0; i < text.length; i += size) {
        compiler.push(text.slice(i, i + size));
      }
      compiler.flush();
      return {
        elapsed: performance.now() - started,
        result: compiler.getResult(),
        errors: compiler.getErrors(),
      };
    };

    const megabyte = "Stack(\n".repeat(Math.ceil((1024 * 1024) / 7));
    const quarterMegabyte = "Stack(\n".repeat(Math.ceil((256 * 1024) / 7));
    const whole = chunked(quarterMegabyte, quarterMegabyte.length);
    const blocks = chunked(megabyte, 1024);
    const lines = chunked(quarterMegabyte, 7);

    expect(whole.elapsed).toBeLessThan(200);
    expect(blocks.elapsed).toBeLessThan(200);
    expect(lines.elapsed).toBeLessThan(200);
    expect(lines.result).toEqual(whole.result);
    expect(lines.errors).toEqual(whole.errors);
  });

  it("rejects oversized flat initial objects and strips unknown root keys in stream transforms", async () => {
    const oversized: Record<string, number> = {};
    for (let i = 0; i < 100_005; i += 1) oversized[`k${i}`] = i;
    expect(() => createSpecStreamCompiler(oversized)).toThrow(
      "Clone node budget exceeded",
    );

    const wideWithoutRoot: Record<string, unknown> = {};
    for (let i = 0; i < 10_000; i += 1) wideWithoutRoot[`junk${i}`] = i;
    const transform = createSpecStreamTransform(
      streamCatalog,
      wideWithoutRoot as Partial<Spec>,
    );
    const input = new ReadableStream<string>({
      start(controller) {
        controller.enqueue('Card("Hi"){ Text("ok") }\n');
        controller.close();
      },
    });
    const reader = input.pipeThrough(transform).getReader();
    const lines: string[] = [];
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) lines.push(value);
    }
    const spec = compileSpecStream<Spec>(lines.join(""));
    expect(spec.root).toBe("e1");
    expect(Object.keys(spec)).toEqual(["elements", "root"]);
  });
});
