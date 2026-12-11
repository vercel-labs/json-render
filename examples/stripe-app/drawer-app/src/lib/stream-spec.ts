import { createSpecStreamCompiler } from "@json-render/core";
import type { Spec } from "@json-render/react";
import { stripeCatalog } from "./render/catalog";

/**
 * Fetch an AI generation endpoint and compile its SpecStream response
 * progressively via onPatch.
 */
export async function streamSpec(
  url: string,
  body: Record<string, unknown>,
  onPatch: (spec: Spec) => void,
): Promise<Spec> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    let msg = `API error: ${response.status}`;
    try {
      const errData = await response.json();
      if (errData.error) msg = errData.error;
    } catch {
      msg = `API error: ${response.status}`;
    }
    throw new Error(msg);
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error("No response body");

  const decoder = new TextDecoder();
  const compiler = createSpecStreamCompiler<Spec>(
    { root: "", elements: {} },
    stripeCatalog,
  );
  let spec: Spec = { root: "", elements: {} };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    const chunk = decoder.decode(value, { stream: true });
    if (!chunk) continue;

    const { result, newPatches } = compiler.push(chunk);
    if (newPatches.length > 0) {
      spec = {
        ...result,
        elements: { ...result.elements },
        ...(result.state ? { state: { ...result.state } } : {}),
      };
      onPatch(spec);
    }
  }

  const trailing = decoder.decode();
  const before = compiler.getPatches().length;
  if (trailing) compiler.push(trailing);
  const finalResult = compiler.getResult();
  if (compiler.getPatches().length > before) {
    spec = {
      ...finalResult,
      elements: { ...finalResult.elements },
      ...(finalResult.state ? { state: { ...finalResult.state } } : {}),
    };
    onPatch(spec);
  }

  return spec;
}
