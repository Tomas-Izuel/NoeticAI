import { z } from "zod";

/**
 * Strict LLM-JSON parser. Used by the syllabus extractor (opus tier) and the
 * audit verdict step (haiku tier). Centralising here so a behaviour change is
 * applied to both call sites at once.
 *
 * Behaviour:
 *   1. Strip ```json ... ``` or ``` ... ``` fences if present.
 *   2. Direct `JSON.parse` on the (possibly stripped) text.
 *   3. `schema.parse` the result.
 *   4. Throw with a head/tail snippet for diagnosis (zod issues included when
 *      the text parsed as JSON but failed schema validation).
 *
 * Bedrock-only: intentionally strict. This used to fall back to salvaging
 * truncated JSON and to extracting the outermost {...}/[...] block from
 * prose — dev leniency for gemma's noisier Ollama output. On Bedrock that
 * leniency only masks prompt-contract drift, so it now fails noisy instead.
 */
export function parseLlmJson<T>(raw: string, schema: z.ZodType<T>): T {
  let text = raw.trim();

  // Strip ```json ... ``` or ``` ... ``` fences if present.
  text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();

  try {
    const parsed: unknown = JSON.parse(text);
    return schema.parse(parsed);
  } catch (err) {
    if (err instanceof z.ZodError) {
      const issues = err.issues
        .slice(0, 5)
        .map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
        .join("; ");
      throw new Error(
        `LLM response parsed as JSON but failed schema validation. ` +
          `issues=[${issues}]. ` +
          `length=${raw.length}. ` +
          `head=${JSON.stringify(raw.slice(0, 200))}. ` +
          `tail=${JSON.stringify(raw.slice(-200))}.`,
      );
    }
    throw new Error(
      `LLM response could not be parsed as JSON. ` +
        `length=${raw.length}. ` +
        `head=${JSON.stringify(raw.slice(0, 200))}. ` +
        `tail=${JSON.stringify(raw.slice(-200))}.`,
    );
  }
}
