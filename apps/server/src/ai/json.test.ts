import { describe, test, expect } from "bun:test";
import { z } from "zod";
import { parseLlmJson } from "./json";

const Schema = z.object({ name: z.string(), count: z.number() });

describe("parseLlmJson — strict Bedrock-only parser", () => {
  test("parses a direct JSON object against the schema", () => {
    const raw = `{"name":"foo","count":3}`;
    expect(parseLlmJson(raw, Schema)).toEqual({ name: "foo", count: 3 });
  });

  test("parses an array-rooted schema directly", () => {
    const ArraySchema = z.array(z.object({ id: z.string() }));
    const raw = `[{"id":"a"},{"id":"b"}]`;
    expect(parseLlmJson(raw, ArraySchema)).toEqual([{ id: "a" }, { id: "b" }]);
  });

  test("strips ```json ... ``` fences", () => {
    const raw = "```json\n{\"name\":\"foo\",\"count\":3}\n```";
    expect(parseLlmJson(raw, Schema)).toEqual({ name: "foo", count: 3 });
  });

  test("strips plain ``` ... ``` fences", () => {
    const raw = "```\n{\"name\":\"foo\",\"count\":3}\n```";
    expect(parseLlmJson(raw, Schema)).toEqual({ name: "foo", count: 3 });
  });

  test("trims surrounding whitespace before parsing", () => {
    const raw = `   {"name":"foo","count":3}   \n`;
    expect(parseLlmJson(raw, Schema)).toEqual({ name: "foo", count: 3 });
  });

  test("throws with zod issue details when JSON parses but fails schema", () => {
    const raw = `{"name":"foo"}`; // missing "count"
    expect(() => parseLlmJson(raw, Schema)).toThrow(/failed schema validation/);
    expect(() => parseLlmJson(raw, Schema)).toThrow(/count/);
  });

  test("throws with head/tail snippet when input is not JSON at all", () => {
    const raw = "Sure, here is the answer you requested: not json.";
    expect(() => parseLlmJson(raw, Schema)).toThrow(/could not be parsed as JSON/);
    expect(() => parseLlmJson(raw, Schema)).toThrow(/head=/);
    expect(() => parseLlmJson(raw, Schema)).toThrow(/tail=/);
  });

  test("does NOT salvage truncated JSON (strict, fails noisy on drift)", () => {
    // Cut mid-output — previously the lenient parser synthesised closing
    // brackets and returned a partial object. Bedrock-only: this must throw.
    const truncated = `{"name":"foo","cou`;
    expect(() => parseLlmJson(truncated, Schema)).toThrow();
  });

  test("does NOT fall back to an embedded {...} block when the outer text is prose-wrapped", () => {
    // Previously a regex fallback would extract the outermost {...}/[...]
    // block from prose. Strict mode: JSON.parse on the raw (trimmed,
    // fence-stripped) text is the only path — prose-wrapped JSON must throw.
    const raw = `Here you go: {"name":"foo","count":3} — hope that helps!`;
    expect(() => parseLlmJson(raw, Schema)).toThrow(/could not be parsed as JSON/);
  });
});
