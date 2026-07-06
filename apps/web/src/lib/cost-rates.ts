// Nova Lite us-east-1 rates, verified against the AWS Price List API
// (AmazonBedrock/us-east-1, price-list publication 2026-06-19).
// Promote to a server-config endpoint when the cost_events table lands (Phase 7g).
// SONNET_* names are tier-role labels (sonnet = default completion tier);
// the underlying family is now Amazon Nova, not Anthropic Claude.
// AWS publishes explicit Nova cache SKUs: cache-read = 25% of input (75% off)
// and cache-write is a real $0 SKU (unlike Anthropic-on-Bedrock's +25% surcharge).
export const SONNET_INPUT_USD_PER_1K = 0.00006;
export const SONNET_OUTPUT_USD_PER_1K = 0.00024;
export const SONNET_CACHE_READ_USD_PER_1K = 0.000015; // 25% of input rate
export const SONNET_CACHE_WRITE_USD_PER_1K = 0;        // Nova cache writes are free

export interface CompletionTokens {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheWriteInputTokens: number;
}

/** Returns cost in US cents. */
export function computeCents(c: CompletionTokens): number {
  const freshInput =
    (c.inputTokens - c.cacheReadInputTokens - c.cacheWriteInputTokens) /
    1000 *
    SONNET_INPUT_USD_PER_1K;
  const cacheR = (c.cacheReadInputTokens / 1000) * SONNET_CACHE_READ_USD_PER_1K;
  const cacheW = (c.cacheWriteInputTokens / 1000) * SONNET_CACHE_WRITE_USD_PER_1K;
  const out = (c.outputTokens / 1000) * SONNET_OUTPUT_USD_PER_1K;
  return (freshInput + cacheR + cacheW + out) * 100;
}
