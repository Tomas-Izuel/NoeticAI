/**
 * Unit tests for apps/server/src/ai/pricing.ts (AWS rollout — cost tracking).
 *
 * Pricing is a pure lookup table + calculator so it's testable without any
 * AWS/DB dependency. Rates are approximate Bedrock on-demand pricing for
 * us-east-1 at rollout time — see the file header for the verification note.
 */
import { describe, test, expect } from "bun:test";
import { estimateCostUsd } from "./pricing";

describe("estimateCostUsd", () => {
  test("computes cost for a known model using its input/output rates", () => {
    const cost = estimateCostUsd({
      modelId: "amazon.nova-micro-v1:0",
      inputTokens: 1000,
      outputTokens: 1000,
    });
    expect(cost).toBeGreaterThan(0);
  });

  test("cache reads are cheaper per-token than fresh input tokens", () => {
    const withoutCache = estimateCostUsd({
      modelId: "amazon.nova-lite-v1:0",
      inputTokens: 1000,
      outputTokens: 0,
    });
    const withCache = estimateCostUsd({
      modelId: "amazon.nova-lite-v1:0",
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 1000,
    });
    expect(withCache).toBeLessThan(withoutCache);
    expect(withCache).toBeGreaterThan(0);
  });

  test("Nova Pro costs more per token than Nova Micro for the same usage", () => {
    const usage = { inputTokens: 1000, outputTokens: 1000 };
    const pro = estimateCostUsd({ modelId: "amazon.nova-pro-v1:0", ...usage });
    const micro = estimateCostUsd({ modelId: "amazon.nova-micro-v1:0", ...usage });
    expect(pro).toBeGreaterThan(micro);
  });

  test("resolves cross-region inference profile ids (us.amazon.nova-*) to the same rate as the base model", () => {
    const usage = { inputTokens: 1000, outputTokens: 1000 };
    const base = estimateCostUsd({ modelId: "amazon.nova-lite-v1:0", ...usage });
    const profile = estimateCostUsd({ modelId: "us.amazon.nova-lite-v1:0", ...usage });
    expect(profile).toBe(base);
  });

  test("falls back to 0 (and does not throw) for an unknown model id", () => {
    const cost = estimateCostUsd({ modelId: "some-future-model", inputTokens: 1000, outputTokens: 1000 });
    expect(cost).toBe(0);
  });

  test("defaults missing cache token counts to 0", () => {
    const cost = estimateCostUsd({ modelId: "amazon.titan-embed-text-v2:0", inputTokens: 1000, outputTokens: 0 });
    expect(cost).toBeGreaterThan(0);
  });
});
