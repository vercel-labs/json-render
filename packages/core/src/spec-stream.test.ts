import { describe, it, expect } from "vitest";
import {
  addByPath,
  applySpecPatch,
  applySpecPatchImmutable,
  applySpecStreamPatch,
  classifySpecStreamLine,
  compileSpecStream,
  createJsonRenderTransform,
  createMixedStreamParser,
  createSpecStreamCompiler,
  parseSpecStreamLine,
  pipeJsonRender,
  removeByPath,
  setByPath,
  splitSpecText,
  SPEC_DATA_PART_TYPE,
} from "./types";
import type {
  JsonRenderTransformOptions,
  Spec,
  SpecStreamLine,
  StreamChunk,
  StreamDiagnostic,
} from "./types";
import {
  classifySpecStreamLine as classifySpecStreamLineFromIndex,
  splitSpecText as splitSpecTextFromIndex,
} from "./index";

const PATCH: SpecStreamLine = { op: "add", path: "/root", value: "report" };
const PATCH_LINE = JSON.stringify(PATCH);

/** Push deltas through the transform inside one text block and collect output. */
async function transformDeltasWith(
  options: JsonRenderTransformOptions,
  deltas: string[],
): Promise<StreamChunk[]> {
  const transform = createJsonRenderTransform(options);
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

async function transformDeltas(deltas: string[]): Promise<StreamChunk[]> {
  return transformDeltasWith({}, deltas);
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

const MALFORMED_LINE = '{"op":"add","path":';

const INVALID_PATCHES: unknown[] = [
  { op: "add", path: null, value: 1 },
  { op: "add", path: 7, value: 1 },
  { op: "add", path: { at: "/a" }, value: 1 },
  { op: "add", path: ["/a"], value: 1 },
  { op: "add", path: true, value: 1 },
  { op: "add", value: 1 },
  { op: "insert", path: "/a", value: 1 },
  { op: "move", path: "/b", from: null },
  { op: "move", path: "/b", from: 7 },
  { op: "copy", path: "/b", from: { at: "/a" } },
  { op: "copy", path: "/b" },
  { op: "add", path: "/a" },
  { op: "replace", path: "/a" },
  { op: "test", path: "/a" },
];

describe("patch validation", () => {
  it.each(INVALID_PATCHES)("parseSpecStreamLine rejects %j", (patch) => {
    expect(parseSpecStreamLine(JSON.stringify(patch))).toBeNull();
  });

  it.each(INVALID_PATCHES)("classifySpecStreamLine rejects %j", (patch) => {
    expect(
      classifySpecStreamLine(JSON.stringify(patch), { inFence: true }),
    ).toMatchObject({ kind: "invalid_patch", reason: "Invalid patch object" });
  });

  it.each(INVALID_PATCHES)("applySpecStreamPatch ignores %j", (patch) => {
    const obj: Record<string, unknown> = { a: 1 };

    expect(() =>
      applySpecStreamPatch(obj, patch as SpecStreamLine),
    ).not.toThrow();
    expect(obj).toEqual({ a: 1 });
  });

  it.each(INVALID_PATCHES)("applySpecPatch ignores %j", (patch) => {
    const spec = { root: "main", elements: {} };

    expect(() => applySpecPatch(spec, patch as SpecStreamLine)).not.toThrow();
    expect(spec).toEqual({ root: "main", elements: {} });
  });

  it("still accepts a valid move and copy", () => {
    expect(
      parseSpecStreamLine('{"op":"move","path":"/b","from":"/a"}'),
    ).toEqual({ op: "move", path: "/b", from: "/a" });
    expect(
      parseSpecStreamLine('{"op":"copy","path":"/b","from":"/a"}'),
    ).toEqual({ op: "copy", path: "/b", from: "/a" });
  });

  it("is exported from the package entry point", () => {
    expect(classifySpecStreamLineFromIndex).toBe(classifySpecStreamLine);
  });
});

describe("patch validation - required value", () => {
  const REPLACE_WITHOUT_VALUE = '{"op":"replace","path":"/root"}';

  it("treats a replace without a value as an invalid patch line", () => {
    expect(
      classifySpecStreamLine(REPLACE_WITHOUT_VALUE, { inFence: true }),
    ).toMatchObject({ kind: "invalid_patch", reason: "Invalid patch object" });
    expect(classifySpecStreamLine(REPLACE_WITHOUT_VALUE)).toMatchObject({
      kind: "invalid_patch",
      reason: "Invalid patch object",
    });
  });

  it("ignores a replace without a value", () => {
    const obj: Record<string, unknown> = { root: "main" };

    expect(() =>
      applySpecStreamPatch(obj, { op: "replace", path: "/root" }),
    ).not.toThrow();
    expect(obj).toEqual({ root: "main" });
  });

  it("still accepts a null value and a remove that needs none", () => {
    expect(
      classifySpecStreamLine('{"op":"add","path":"/a","value":null}').kind,
    ).toBe("patch");
    expect(classifySpecStreamLine('{"op":"remove","path":"/a"}').kind).toBe(
      "patch",
    );
  });
});

describe("classifySpecStreamLine outside a fence", () => {
  it("keeps an unrelated op key as prose", () => {
    const line = '{"op":"AND","operands":[true,false]}';

    expect(classifySpecStreamLine(line)).toEqual({ kind: "prose", line });
  });

  it("keeps an op key without a target as prose", () => {
    const line = '{"op":"test","suite":"smoke"}';

    expect(classifySpecStreamLine(line)).toEqual({ kind: "prose", line });
  });

  it("keeps prose that wraps a JSON example as prose", () => {
    const line = '{"example":{"op":"add","path":"/a"}} is a wrapper.';

    expect(classifySpecStreamLine(line)).toEqual({ kind: "prose", line });
  });

  it("still rejects JSON that was meant to be a patch", () => {
    expect(
      classifySpecStreamLine('{"op":"insert","path":"/a","value":1}'),
    ).toMatchObject({ kind: "invalid_patch", reason: "Invalid patch object" });
    expect(
      classifySpecStreamLine('{"op":"anything","path":"/a"}'),
    ).toMatchObject({ kind: "invalid_patch", reason: "Invalid patch object" });
  });

  it("keeps unparseable non-patch text as prose", () => {
    const line = '{"op": "AND", operands: [true, false]';

    expect(classifySpecStreamLine(line)).toEqual({ kind: "prose", line });
  });

  it("still rejects unparseable patch text", () => {
    expect(classifySpecStreamLine(MALFORMED_LINE)).toMatchObject({
      kind: "invalid_patch",
      reason: "Malformed JSON patch",
    });
    expect(classifySpecStreamLine('{"op":"weird","path":')).toMatchObject({
      kind: "invalid_patch",
      reason: "Malformed JSON patch",
    });
  });

  it("does not let dropInvalidPatches swallow non-patch JSON", () => {
    const input = [
      '{"op":"AND","operands":[true,false]}',
      '{"op":"test","suite":"smoke"}',
      '{"example":{"op":"add","path":"/a"}} is a wrapper.',
      "Done.",
      "",
    ].join("\n");
    const texts: string[] = [];
    const parser = createMixedStreamParser(
      { onText: (text) => texts.push(text), onPatch: () => {} },
      { dropInvalidPatches: true },
    );

    parser.push(input);
    parser.flush();

    expect(texts.join("")).toBe(input);
    expect(
      splitSpecText(input, { dropInvalidPatches: true }).segments,
    ).toEqual([{ type: "text", text: input }]);
  });
});

describe("applySpecStreamPatch failed move", () => {
  it("puts the source back when the destination rejects the value", () => {
    const obj: Record<string, unknown> = {
      source: 1,
      locked: Object.freeze([]),
    };

    expect(() =>
      applySpecStreamPatch(obj, {
        op: "move",
        from: "/source",
        path: "/locked/0",
      }),
    ).toThrow();
    expect(obj.source).toBe(1);
    expect(obj.locked).toEqual([]);
  });

  it("does not invent a missing source when the move fails", () => {
    const obj: Record<string, unknown> = { locked: Object.freeze([]) };

    expect(() =>
      applySpecStreamPatch(obj, {
        op: "move",
        from: "/missing",
        path: "/locked/0",
      }),
    ).toThrow();
    expect("missing" in obj).toBe(false);
  });

  it("does not create a self-reference when moving from '/' on an object without an empty-string key", () => {
    const obj: Record<string, unknown> = { items: [] };

    applySpecStreamPatch(obj, {
      op: "move",
      from: "/",
      path: "/items/2",
    });

    expect(obj).toEqual({ items: [] });
    expect("" in obj).toBe(false);
    expect(() => JSON.stringify(obj)).not.toThrow();
  });

  it("restores an actual empty-string key when moving from '/' fails", () => {
    const obj: Record<string, unknown> = { "": "kept", items: [] };

    applySpecStreamPatch(obj, {
      op: "move",
      from: "/",
      path: "/items/2",
    });

    expect(obj).toEqual({ "": "kept", items: [] });
  });

  it("restores a source whose value is undefined", () => {
    const obj: Record<string, unknown> = {
      source: undefined,
      locked: Object.freeze([]),
    };

    expect(() =>
      applySpecStreamPatch(obj, {
        op: "move",
        from: "/source",
        path: "/locked/0",
      }),
    ).toThrow();
    expect("source" in obj).toBe(true);
    expect(obj.source).toBeUndefined();
  });

  it("keeps the source when the destination cannot take the value", () => {
    const obj: Record<string, unknown> = { source: 1, items: [] };

    expect(() =>
      applySpecStreamPatch(obj, {
        op: "move",
        from: "/source",
        path: "/items/1",
      }),
    ).not.toThrow();
    expect(obj.source).toBe(1);
    expect(obj.items).toEqual([]);
  });

  it("reports the failed move and keeps the source", () => {
    const diagnostics: StreamDiagnostic[] = [];
    const compiler = createSpecStreamCompiler(
      { source: 1, locked: Object.freeze([]) },
      { onDiagnostic: (diagnostic) => diagnostics.push(diagnostic) },
    );

    compiler.push('{"op":"move","from":"/source","path":"/locked/0"}\n');

    expect(compiler.getResult().source).toBe(1);
    expect(compiler.getPatches()).toEqual([]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      kind: "invalid_patch",
      line: '{"op":"move","from":"/source","path":"/locked/0"}',
    });
    expect((diagnostics[0] as { error?: unknown }).error).toBeInstanceOf(
      TypeError,
    );
  });
});

describe("classifySpecStreamLine", () => {
  it("reports a non-JSON line inside a fence", () => {
    expect(classifySpecStreamLine("not a patch", { inFence: true })).toEqual({
      kind: "invalid_patch",
      line: "not a patch",
      reason: "Non-JSON line inside spec fence",
    });
  });

  it("reports a JSON object that is not a patch inside a fence", () => {
    expect(classifySpecStreamLine('{"hello":1}', { inFence: true })).toEqual({
      kind: "invalid_patch",
      line: '{"hello":1}',
      reason: "Invalid patch object",
    });
  });

  it("reports malformed JSON that was meant to be a patch", () => {
    const outcome = classifySpecStreamLine(MALFORMED_LINE);

    expect(outcome).toMatchObject({
      kind: "invalid_patch",
      line: MALFORMED_LINE,
      reason: "Malformed JSON patch",
    });
    expect((outcome as { error?: unknown }).error).toBeInstanceOf(SyntaxError);
  });

  it("leaves ordinary JSON in prose alone", () => {
    expect(classifySpecStreamLine('{"hello":1}')).toEqual({
      kind: "prose",
      line: '{"hello":1}',
    });
  });

  it("classifies a patch line as a patch", () => {
    expect(classifySpecStreamLine(`  ${PATCH_LINE}  `)).toEqual({
      kind: "patch",
      line: `  ${PATCH_LINE}  `,
      patch: PATCH,
    });
  });
});

const OVER_CLOSED = `${PATCH_LINE}}`;

const REPAIRED_DIAGNOSTIC: StreamDiagnostic = {
  kind: "repaired_patch",
  line: OVER_CLOSED,
  patch: PATCH,
  repair: "Stripped 1 trailing '}'",
};

describe("classifySpecStreamLine trailing delimiter repair", () => {
  it("strips one extra trailing brace", () => {
    expect(classifySpecStreamLine(OVER_CLOSED)).toEqual(REPAIRED_DIAGNOSTIC);
  });

  it("strips several extra trailing braces", () => {
    const line = `${PATCH_LINE}}}`;

    expect(classifySpecStreamLine(line)).toMatchObject({
      kind: "repaired_patch",
      patch: PATCH,
      repair: "Stripped 2 trailing '}'",
    });
  });

  it("strips up to eight extra trailing braces", () => {
    const line = `${PATCH_LINE}${"}".repeat(8)}`;

    expect(classifySpecStreamLine(line)).toMatchObject({
      kind: "repaired_patch",
      repair: "Stripped 8 trailing '}'",
    });
  });

  it("stops after eight extra trailing braces", () => {
    expect(
      classifySpecStreamLine(`${PATCH_LINE}${"}".repeat(9)}`),
    ).toMatchObject({ kind: "invalid_patch", reason: "Malformed JSON patch" });
  });

  it("strips a trailing bracket", () => {
    expect(
      classifySpecStreamLine('{"op":"add","path":"/items","value":[1]}]'),
    ).toMatchObject({
      kind: "repaired_patch",
      patch: { op: "add", path: "/items", value: [1] },
      repair: "Stripped 1 trailing ']'",
    });
  });

  it("names the delimiters it stripped when they differ", () => {
    const line = '{"op":"add","path":"/items","value":[1]}}]';

    expect(classifySpecStreamLine(line)).toMatchObject({
      kind: "repaired_patch",
      patch: { op: "add", path: "/items", value: [1] },
      repair: "Stripped 2 trailing delimiters: ]}",
    });
  });

  it("does not turn other JSON into a patch", () => {
    expect(classifySpecStreamLine('{"foo":"bar"}}')).toEqual({
      kind: "prose",
      line: '{"foo":"bar"}}',
    });
  });

  it("never guesses the end of truncated JSON", () => {
    const truncated = [
      MALFORMED_LINE,
      '{"op":"add","path":"/a"',
      '{"op":"add","path":"/a",',
      '{"op":"add","path":"/a","value":',
      '{"op":"add","path":"/a","value":"unterminated}',
    ];

    for (const line of truncated) {
      expect(classifySpecStreamLine(line, { inFence: true })).toMatchObject({
        kind: "invalid_patch",
        reason: "Malformed JSON patch",
      });
    }
  });
});

describe("repaired patch diagnostics", () => {
  it("parses a repaired line as a patch", () => {
    expect(parseSpecStreamLine(OVER_CLOSED)).toEqual(PATCH);
  });

  it("reports the repair from the mixed stream parser", () => {
    const diagnostics: StreamDiagnostic[] = [];
    const applied: SpecStreamLine[] = [];
    const parser = createMixedStreamParser(
      { onText: () => {}, onPatch: (patch) => applied.push(patch) },
      { onDiagnostic: (diagnostic) => diagnostics.push(diagnostic) },
    );

    parser.push(`Intro\n${OVER_CLOSED}\n`);
    parser.flush();

    expect(applied).toEqual([PATCH]);
    expect(diagnostics).toEqual([REPAIRED_DIAGNOSTIC]);
  });

  it("reports the repair from the transform", async () => {
    const diagnostics: StreamDiagnostic[] = [];
    const chunks = await transformDeltasWith(
      { onDiagnostic: (diagnostic) => diagnostics.push(diagnostic) },
      [`Intro\n${OVER_CLOSED}\n`],
    );

    expect(prose(chunks)).toBe("Intro\n");
    expect(patches(chunks)).toEqual([PATCH]);
    expect(diagnostics).toEqual([REPAIRED_DIAGNOSTIC]);
  });

  it("reports the repair from splitSpecText", () => {
    const diagnostics: StreamDiagnostic[] = [];
    const { segments, invalid } = splitSpecText(`Intro\n${OVER_CLOSED}\n`, {
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });

    expect(segments).toEqual([
      { type: "text", text: "Intro\n" },
      { type: "patch", patch: PATCH },
    ]);
    expect(invalid).toEqual([]);
    expect(diagnostics).toEqual([REPAIRED_DIAGNOSTIC]);
  });

  it("reports the repair from the compiler", () => {
    const diagnostics: StreamDiagnostic[] = [];
    const compiler = createSpecStreamCompiler(
      {},
      { onDiagnostic: (diagnostic) => diagnostics.push(diagnostic) },
    );

    const { result, newPatches } = compiler.push(`${OVER_CLOSED}\n`);

    expect(result).toEqual({ root: "report" });
    expect(newPatches).toEqual([PATCH]);
    expect(diagnostics).toEqual([REPAIRED_DIAGNOSTIC]);
  });
});

describe("createMixedStreamParser diagnostics", () => {
  function parseWith(input: string, dropInvalidPatches = false) {
    const texts: string[] = [];
    const diagnostics: StreamDiagnostic[] = [];
    const parser = createMixedStreamParser(
      { onText: (text) => texts.push(text), onPatch: () => {} },
      {
        dropInvalidPatches,
        onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      },
    );

    parser.push(input);
    parser.flush();

    return { text: texts.join(""), diagnostics };
  }

  it("reports a fenced line and keeps it out of the prose", () => {
    const { text, diagnostics } = parseWith(
      "Intro\n```spec\nnot a patch\n```\n",
    );

    expect(text).toBe("Intro\n");
    expect(diagnostics).toEqual([
      {
        kind: "invalid_patch",
        line: "not a patch",
        reason: "Non-JSON line inside spec fence",
      },
    ]);
  });

  it("reports a malformed patch line and keeps it as prose by default", () => {
    const input = `Intro\n${MALFORMED_LINE}\nDone\n`;
    const { text, diagnostics } = parseWith(input);

    expect(text).toBe(input);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      kind: "invalid_patch",
      line: MALFORMED_LINE,
      reason: "Malformed JSON patch",
    });
  });

  it("drops a malformed patch line when dropInvalidPatches is set", () => {
    const { text, diagnostics } = parseWith(
      `Intro\n${MALFORMED_LINE}\nDone\n`,
      true,
    );

    expect(text).toBe("Intro\nDone\n");
    expect(diagnostics).toHaveLength(1);
  });

  it("says nothing about JSON that was never a patch", () => {
    expect(parseWith('{"hello":1}\n')).toEqual({
      text: '{"hello":1}\n',
      diagnostics: [],
    });
  });
});

describe("createJsonRenderTransform diagnostics", () => {
  it("reports a fenced line and emits no prose for it", async () => {
    const diagnostics: StreamDiagnostic[] = [];
    const chunks = await transformDeltasWith(
      { onDiagnostic: (diagnostic) => diagnostics.push(diagnostic) },
      ["Intro\n```spec\nnot a patch\n```\n"],
    );

    expect(prose(chunks)).toBe("Intro\n");
    expect(diagnostics).toEqual([
      {
        kind: "invalid_patch",
        line: "not a patch",
        reason: "Non-JSON line inside spec fence",
      },
    ]);
  });

  it("keeps a malformed patch line as prose by default and reports it", async () => {
    const input = `Intro\n${MALFORMED_LINE}\n`;
    const diagnostics: StreamDiagnostic[] = [];
    const chunks = await transformDeltasWith(
      { onDiagnostic: (diagnostic) => diagnostics.push(diagnostic) },
      [input],
    );

    expect(prose(chunks)).toBe(input);
    expect(diagnostics).toHaveLength(1);
  });

  it("drops a malformed patch line when dropInvalidPatches is set", async () => {
    const chunks = await transformDeltasWith({ dropInvalidPatches: true }, [
      `Intro\n${MALFORMED_LINE}\nDone\n`,
    ]);

    expect(prose(chunks)).toBe("Intro\nDone\n");
    expect(patches(chunks)).toEqual([]);
  });
});

describe("pipeJsonRender diagnostics", () => {
  it("forwards the options to the transform", async () => {
    const diagnostics: StreamDiagnostic[] = [];
    const input = new ReadableStream<StreamChunk>({
      start(controller) {
        controller.enqueue({ type: "text-start", id: "t1" });
        controller.enqueue({
          type: "text-delta",
          id: "t1",
          delta: `Intro\n${MALFORMED_LINE}\n`,
        });
        controller.enqueue({ type: "text-end", id: "t1" });
        controller.close();
      },
    });

    const reader = pipeJsonRender(input, {
      dropInvalidPatches: true,
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    }).getReader();

    const chunks: StreamChunk[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }

    expect(prose(chunks)).toBe("Intro\n");
    expect(diagnostics).toHaveLength(1);
  });
});

describe("splitSpecText diagnostics", () => {
  it("reports every rejected line and keeps the fenced ones in invalid", () => {
    const diagnostics: StreamDiagnostic[] = [];
    const input = `Intro\n\`\`\`spec\nnot a patch\n${PATCH_LINE}\n\`\`\`\n${MALFORMED_LINE}\n`;

    const { segments, invalid } = splitSpecText(input, {
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });

    expect(invalid).toEqual(["not a patch"]);
    expect(diagnostics.map((diagnostic) => diagnostic.line)).toEqual([
      "not a patch",
      MALFORMED_LINE,
    ]);
    expect(segments).toEqual([
      { type: "text", text: "Intro\n" },
      { type: "patch", patch: PATCH },
      { type: "text", text: `${MALFORMED_LINE}\n` },
    ]);
  });

  it("drops a malformed patch line when dropInvalidPatches is set", () => {
    const { segments, invalid } = splitSpecText(
      `Intro\n${MALFORMED_LINE}\nDone\n`,
      { dropInvalidPatches: true },
    );

    expect(segments).toEqual([{ type: "text", text: "Intro\nDone\n" }]);
    expect(invalid).toEqual([]);
  });
});

describe("createSpecStreamCompiler diagnostics", () => {
  it("keeps the positional initial value", () => {
    const compiler = createSpecStreamCompiler<Record<string, unknown>>({
      kept: true,
    });

    compiler.push('{"op":"add","path":"/added","value":1}\n');

    expect(compiler.getResult()).toEqual({ kept: true, added: 1 });
  });

  it("reports a failed test op instead of throwing when a handler is given", () => {
    const diagnostics: StreamDiagnostic[] = [];
    const compiler = createSpecStreamCompiler(
      {},
      { onDiagnostic: (diagnostic) => diagnostics.push(diagnostic) },
    );

    compiler.push('{"op":"add","path":"/name","value":"Alice"}\n');
    compiler.push('{"op":"test","path":"/name","value":"Bob"}\n');

    expect(compiler.getResult()).toEqual({ name: "Alice" });
    expect(compiler.getPatches()).toEqual([
      { op: "add", path: "/name", value: "Alice" },
    ]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      kind: "invalid_patch",
      line: '{"op":"test","path":"/name","value":"Bob"}',
      reason: 'Test operation failed: value at "/name" does not match',
    });
  });

  it("still throws a failed test op without a handler", () => {
    const compiler = createSpecStreamCompiler();

    compiler.push('{"op":"add","path":"/name","value":"Alice"}\n');

    expect(() =>
      compiler.push('{"op":"test","path":"/name","value":"Bob"}\n'),
    ).toThrow('Test operation failed: value at "/name" does not match');
  });

  it("reports a rejected line and keeps compiling", () => {
    const diagnostics: StreamDiagnostic[] = [];
    const compiler = createSpecStreamCompiler(
      {},
      { onDiagnostic: (diagnostic) => diagnostics.push(diagnostic) },
    );

    const { newPatches } = compiler.push(`not json\n${PATCH_LINE}\n`);

    expect(newPatches).toEqual([PATCH]);
    expect(diagnostics).toEqual([
      {
        kind: "invalid_patch",
        line: "not json",
        reason: "Non-JSON line inside spec fence",
      },
    ]);
  });

  it("reports an incomplete trailing line on getResult", () => {
    const diagnostics: StreamDiagnostic[] = [];
    const compiler = createSpecStreamCompiler(
      {},
      { onDiagnostic: (diagnostic) => diagnostics.push(diagnostic) },
    );

    compiler.push(MALFORMED_LINE);

    expect(compiler.getResult()).toEqual({});
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      kind: "invalid_patch",
      line: MALFORMED_LINE,
      reason: "Malformed JSON patch",
    });
  });
});

interface Snapshot {
  root: string;
  elements: Record<string, unknown>;
  state: Record<string, unknown>;
}

function snapshotCompiler(state: Record<string, unknown>) {
  return createSpecStreamCompiler<Snapshot>({
    root: "list",
    elements: { list: { type: "Stack", props: {}, children: [] } },
    state,
  });
}

describe("createSpecStreamCompiler path-scoped snapshots", () => {
  it("appends to an array with fresh containers and keeps the previous snapshot", () => {
    const compiler = snapshotCompiler({
      items: [{ title: "first" }],
      other: { kept: true },
    });
    const before = compiler.getResult();

    const { result } = compiler.push(
      '{"op":"add","path":"/state/items/-","value":{"title":"second"}}\n',
    );

    expect(result).not.toBe(before);
    expect(result.state).not.toBe(before.state);
    expect(result.state.items).not.toBe(before.state.items);
    expect(result.state.items).toEqual([
      { title: "first" },
      { title: "second" },
    ]);
    expect(before.state.items).toEqual([{ title: "first" }]);
    expect(result.elements).toBe(before.elements);
    expect(result.state.other).toBe(before.state.other);
    expect(compiler.getResult()).toBe(result);
  });

  it("clones the whole path for a nested append", () => {
    const compiler = snapshotCompiler({
      groups: [{ items: ["a"] }, { items: ["z"] }],
    });
    const before = compiler.getResult();

    const { result } = compiler.push(
      '{"op":"add","path":"/state/groups/0/items/-","value":"b"}\n',
    );

    const beforeGroups = before.state.groups as Array<{ items: string[] }>;
    const groups = result.state.groups as Array<{ items: string[] }>;

    expect(groups).not.toBe(beforeGroups);
    expect(groups[0]).not.toBe(beforeGroups[0]);
    expect(groups[0]?.items).toEqual(["a", "b"]);
    expect(beforeGroups[0]?.items).toEqual(["a"]);
    expect(groups[1]).toBe(beforeGroups[1]);
  });

  it("leaves values that cannot be cloned untouched", () => {
    const fn = () => "kept";
    const compiler = snapshotCompiler({ fn, items: [] });

    const { result } = compiler.push(
      '{"op":"add","path":"/state/items/-","value":1}\n',
    );

    expect(result.state.fn).toBe(fn);
    expect(result.state.items).toEqual([1]);
  });

  it("applies the trailing buffer on getResult as a new snapshot", () => {
    const compiler = snapshotCompiler({ items: [] });
    const before = compiler.getResult();

    compiler.push('{"op":"add","path":"/state/items/-","value":"tail"}');

    const result = compiler.getResult();

    expect(result).not.toBe(before);
    expect(result.state.items).toEqual(["tail"]);
    expect(before.state.items).toEqual([]);
  });

  it("returns a new snapshot from applyPatch without touching the previous one", () => {
    const compiler = snapshotCompiler({ items: [] });
    const before = compiler.getResult();

    const snapshot = compiler.applyPatch({
      op: "add",
      path: "/state/items/-",
      value: "first",
    });

    expect(snapshot).not.toBe(before);
    expect(snapshot.state.items).toEqual(["first"]);
    expect(before.state.items).toEqual([]);
    expect(compiler.getResult()).toBe(snapshot);
    expect(compiler.getPatches()).toEqual([
      { op: "add", path: "/state/items/-", value: "first" },
    ]);
  });

  it("keeps the last good snapshot when a patch fails", () => {
    const compiler = snapshotCompiler({ name: "Alice" });
    const before = compiler.applyPatch({
      op: "replace",
      path: "/state/other",
      value: 1,
    });

    expect(() =>
      compiler.applyPatch({ op: "test", path: "/state/name", value: "Bob" }),
    ).toThrow('Test operation failed: value at "/state/name" does not match');

    expect(compiler.getResult()).toBe(before);
    expect(compiler.getResult().state).toBe(before.state);
  });

  it("preserves earlier snapshots across move and remove", () => {
    const compiler = snapshotCompiler({ items: ["a", "b"] });
    const before = compiler.getResult();

    compiler.applyPatch({
      op: "move",
      from: "/state/items/0",
      path: "/state/items/1",
    });
    const moved = compiler.getResult();

    expect(before.state.items).toEqual(["a", "b"]);
    expect(moved.state.items).toEqual(["b", "a"]);

    compiler.applyPatch({ op: "remove", path: "/state/items/1" });

    expect(moved.state.items).toEqual(["b", "a"]);
    expect(compiler.getResult().state.items).toEqual(["b"]);
  });

  it("moves into a destination that shifts when the source is removed", () => {
    const compiler = snapshotCompiler({
      items: [
        { id: 0, children: [] },
        { id: 1, children: [] },
        { id: 2, children: [] },
      ],
    });
    const before = compiler.getResult();

    const { result } = compiler.push(
      '{"op":"move","from":"/state/items/0","path":"/state/items/1/children/-"}\n',
    );

    const beforeItems = before.state.items as Array<{
      id: number;
      children: unknown[];
    }>;
    const items = result.state.items as Array<{
      id: number;
      children: unknown[];
    }>;

    expect(beforeItems[2]?.children).toEqual([]);
    expect(beforeItems[0]?.children).toEqual([]);
    expect(items).toHaveLength(2);
    expect(items[0]?.id).toBe(1);
    expect(items[1]?.id).toBe(2);
    expect(items[1]?.children).toEqual([{ id: 0, children: [] }]);
  });

  it("keeps a prototype-less dict prototype-less", () => {
    const dict: Record<string, unknown> = Object.assign(Object.create(null), {
      kept: true,
    });
    const compiler = snapshotCompiler({ dict });

    const { result } = compiler.push(
      '{"op":"add","path":"/state/dict/added","value":1}\n',
    );

    const next = result.state.dict as Record<string, unknown>;
    expect(Object.getPrototypeOf(next)).toBeNull();
    expect(next.kept).toBe(true);
    expect(next.added).toBe(1);
    expect("toString" in next).toBe(false);
  });

  it("appends through a frozen ancestor whose array is mutable", () => {
    const compiler = snapshotCompiler(
      Object.freeze({ items: [] }) as Record<string, unknown>,
    );
    const before = compiler.getResult();

    const { result } = compiler.push(
      '{"op":"add","path":"/state/items/-","value":"first"}\n',
    );

    expect(Object.isFrozen(result.state)).toBe(true);
    expect(result.state.items).toEqual(["first"]);
    expect(before.state.items).toEqual([]);
  });

  it("still refuses to append to a frozen array", () => {
    const compiler = snapshotCompiler({
      items: Object.freeze([]) as unknown[],
    });
    const before = compiler.getResult();

    expect(() =>
      compiler.push('{"op":"add","path":"/state/items/-","value":"first"}\n'),
    ).toThrow(TypeError);
    expect(compiler.getResult()).toBe(before);
  });

  it("moves out of a copied branch without collapsing the copy", () => {
    const compiler = snapshotCompiler({ a: { x: 1, y: 2 } });
    compiler.applyPatch({ op: "copy", from: "/state/a", path: "/state/b" });
    const before = compiler.getResult();

    compiler.applyPatch({ op: "move", from: "/state/a/x", path: "/state/b/z" });

    const next = compiler.getResult();
    expect(next.state.a).toEqual({ y: 2 });
    expect(next.state.b).toEqual({ x: 1, y: 2, z: 1 });
    expect(before.state.a).toEqual({ x: 1, y: 2 });
    expect(before.state.b).toEqual({ x: 1, y: 2 });
  });

  it("rejects immutable writes through a non-plain instance while allowing replacing the slot", () => {
    class Named {
      name: string;

      constructor(name: string) {
        this.name = name;
      }
    }

    const model = new Named("kept");
    const nonExtensible = Object.preventExtensions(new Named("locked"));
    const compiler = snapshotCompiler({ model, nonExtensible, items: [] });
    const before = compiler.getResult();

    expect(() =>
      compiler.applyPatch({
        op: "replace",
        path: "/state/model/name",
        value: "mutated",
      }),
    ).toThrow(TypeError);
    expect(() =>
      compiler.applyPatch({
        op: "move",
        from: "/state/model/name",
        path: "/state/items/1",
      }),
    ).toThrow(TypeError);
    expect(() =>
      compiler.applyPatch({
        op: "move",
        from: "/state/nonExtensible/name",
        path: "/state/items/1",
      }),
    ).toThrow(TypeError);

    expect(model.name).toBe("kept");
    expect(nonExtensible.name).toBe("locked");
    expect(before.state.model).toBe(model);
    expect(before.state.nonExtensible).toBe(nonExtensible);
    expect(compiler.getResult()).toBe(before);

    const replacement = new Named("next");
    const after = compiler.applyPatch({
      op: "replace",
      path: "/state/model",
      value: replacement,
    });
    expect(after.state.model).toBe(replacement);
    expect(before.state.model).toBe(model);
    expect(model.name).toBe("kept");
  });

  it("allows a move whose destination index becomes valid after array shift", () => {
    const compiler = snapshotCompiler({
      items: [
        { id: 0, children: [] as unknown[] },
        { id: 1, children: [] as unknown[] },
        { id: 2, children: ["a", "b"] as unknown[] },
      ],
    });
    const before = compiler.getResult();

    const after = compiler.applyPatch({
      op: "move",
      from: "/state/items/0",
      path: "/state/items/1/children/2",
    });

    expect(after.state.items).toHaveLength(2);
    expect((after.state.items as Array<{ id: number; children: unknown[] }>)[1]?.id).toBe(2);
    expect(
      (after.state.items as Array<{ id: number; children: unknown[] }>)[1]?.children,
    ).toEqual(["a", "b", { id: 0, children: [] }]);
    expect(
      (before.state.items as Array<{ id: number; children: unknown[] }>)[2]?.children,
    ).toEqual(["a", "b"]);
  });

  it("refuses to move out of a frozen object", () => {
    const compiler = snapshotCompiler({
      locked: Object.freeze({ name: "a" }),
    });
    const before = compiler.getResult();

    expect(() =>
      compiler.applyPatch({
        op: "move",
        from: "/state/locked/name",
        path: "/state/name",
      }),
    ).toThrow(TypeError);

    expect(compiler.getResult()).toBe(before);
  });
});

describe("applySpecPatchImmutable", () => {
  it("returns a new spec and leaves the input spec alone", () => {
    const spec: Spec = {
      root: "list",
      elements: { list: { type: "Stack", props: {} } },
      state: { items: [] },
    };

    const next = applySpecPatchImmutable(spec, {
      op: "add",
      path: "/state/items/-",
      value: "first",
    });

    expect(next).not.toBe(spec);
    expect(next.state?.items).toEqual(["first"]);
    expect(spec.state?.items).toEqual([]);
    expect(next.elements).toBe(spec.elements);
  });
});
