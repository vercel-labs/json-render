import { describe, it, expect } from "vitest";
import {
  addByPath,
  applySpecPatch,
  applySpecStreamPatch,
  compileSpecStream,
  createJsonRenderTransform,
  createMixedStreamParser,
  createSpecStreamCompiler,
  parseSpecStreamLine,
  removeByPath,
  setByPath,
  splitSpecText,
  SPEC_DATA_PART_TYPE,
} from "./types";
import type { SpecStreamLine, StreamChunk } from "./types";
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

// =============================================================================
// A patch line whose path or from is not a string is not a patch
// =============================================================================

describe("parseSpecStreamLine with a non-string path or from", () => {
  it.each([
    '{"op":"add","path":7,"value":"x"}',
    '{"op":"add","path":null,"value":"x"}',
    '{"op":"replace","path":["root"],"value":"x"}',
    '{"op":"copy","path":"/b","from":7}',
    '{"op":"move","path":"/b","from":true}',
  ])("returns null for %s", (line) => {
    expect(parseSpecStreamLine(line)).toBeNull();
  });

  it("keeps an empty path and a string from", () => {
    expect(parseSpecStreamLine('{"op":"add","path":"","value":{}}')).toEqual({
      op: "add",
      path: "",
      value: {},
    });
    expect(
      parseSpecStreamLine('{"op":"copy","path":"/b","from":"/a"}'),
    ).toEqual({ op: "copy", path: "/b", from: "/a" });
  });

  it("compileSpecStream skips the line instead of throwing", () => {
    const stream = [
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":7,"value":"x"}',
      '{"op":"copy","path":"/copy","from":7}',
      '{"op":"add","path":"/title","value":"ok"}',
    ].join("\n");

    expect(compileSpecStream(stream)).toEqual({ root: "main", title: "ok" });
  });

  it("createJsonRenderTransform does not emit it as a patch", async () => {
    const chunks = await transformDeltas([
      "```spec\n",
      '{"op":"add","path":7,"value":"x"}\n',
      `${PATCH_LINE}\n`,
      "```\n",
    ]);

    expect(patches(chunks)).toEqual([PATCH]);
  });
});
