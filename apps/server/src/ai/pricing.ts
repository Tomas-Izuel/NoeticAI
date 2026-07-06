/**
 * AWS rollout — Bedrock pricing table for cost tracking (packages/ai/src/budget.ts
 * cost_events sink, apps/server/src/ai/cost-sink.ts).
 *
 * Rates are USD per 1,000 tokens, on-demand, us-east-1, captured at rollout
 * time (2026-07). VERIFY against the live AWS Bedrock pricing page
 * (https://aws.amazon.com/bedrock/pricing/) before treating cost_events as
 * billing-accurate — this table is for internal cost *visibility* and the
 * < $0.05/completion eval gate (plan.md Etapa 4), not an invoice.
 *
 * cacheReadInputTokens / cacheWriteInputTokens rates are modeled relative to
 * the input rate (cache read ≈ 0.25x, cache write ≈ 1x — the common Bedrock
 * prompt-caching pattern) since per-model cache pricing isn't in the
 * bedrock_get_foundation_model MCP tool's response. Re-tune once the go-live
 * cachePoint smoke test (Etapa 3) confirms actual behavior.
 */

interface ModelRate {
  /** USD per 1,000 input tokens. */
  input: number;
  /** USD per 1,000 output tokens. */
  output: number;
}

// Cross-region inference profile ids (us.amazon.nova-*) bill at the same
// rate as the base foundation model id — strip the "us." prefix before
// lookup.
const INFERENCE_PROFILE_PREFIX_RE = /^us\./;

const RATES: Record<string, ModelRate> = {
  "amazon.nova-micro-v1:0": { input: 0.000035, output: 0.00014 },
  "amazon.nova-lite-v1:0": { input: 0.00006, output: 0.00024 },
  "amazon.nova-pro-v1:0": { input: 0.0008, output: 0.0032 },
  // Titan embeddings have no output tokens; embed calls pass outputTokens=0.
  "amazon.titan-embed-text-v2:0": { input: 0.00002, output: 0 },
};

const CACHE_READ_MULTIPLIER = 0.25;
const CACHE_WRITE_MULTIPLIER = 1;

export function estimateCostUsd(opts: {
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens?: number;
  cacheWriteInputTokens?: number;
}): number {
  const baseModelId = opts.modelId.replace(INFERENCE_PROFILE_PREFIX_RE, "");
  const rate = RATES[baseModelId];
  if (!rate) return 0;

  const cacheRead = opts.cacheReadInputTokens ?? 0;
  const cacheWrite = opts.cacheWriteInputTokens ?? 0;

  const cost =
    (opts.inputTokens / 1000) * rate.input +
    (opts.outputTokens / 1000) * rate.output +
    (cacheRead / 1000) * rate.input * CACHE_READ_MULTIPLIER +
    (cacheWrite / 1000) * rate.input * CACHE_WRITE_MULTIPLIER;

  return cost;
}
