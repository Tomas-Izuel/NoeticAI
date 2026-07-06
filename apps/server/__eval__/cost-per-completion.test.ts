/**
 * Phase 5 eval gate — mean cost per completion < $0.005.
 *
 * Plan §8.3: reads the most recent 30 persisted completion rows produced by the
 * completion (sonnet) tier — now Amazon Nova Lite (`us.amazon.nova-lite-v1:0`) —
 * and computes mean cost using the Nova Lite pricing constants.
 *
 * Cost model (Nova Lite us-east-1, verified against the AWS Price List API,
 * price-list publication 2026-06-19; USD per 1K tokens):
 *   Fresh input:   $0.00006
 *   Output:        $0.00024
 *   Cache read:    $0.000015  (25% of input — 75% discount)
 *   Cache write:   $0.00      (Nova cache writes are a real $0 SKU)
 *
 * These constants are duplicated from apps/web/src/lib/cost-rates.ts (the FE
 * cost badge). When AWS publishes rate changes, update both files. The canonical
 * source is the FE file; this file is the eval harness copy.
 *
 * This test does NOT generate new completions — it reads rows persisted by
 * citation-precision.test.ts (or any live completion run). Run
 * citation-precision.test.ts first to populate the completions table.
 *
 * Requirements:
 *   NOETICAI_EVAL_LIVE=1          — opt-in gate; self-skips without it.
 *   Bedrock-only — cost rates below are Bedrock-specific.
 */
import { test, expect } from "bun:test";
import { pool } from "../src/db";

const LIVE = process.env.NOETICAI_EVAL_LIVE === "1";
const COST_GATE_USD = 0.005;
const MIN_ROWS = 5; // require at least 5 rows before enforcing the gate

// Nova Lite us-east-1 pricing (USD per 1K tokens).
// Canonical location: apps/web/src/lib/cost-rates.ts — keep in sync.
const SONNET_INPUT_USD_PER_1K = 0.00006;
const SONNET_OUTPUT_USD_PER_1K = 0.00024;
const SONNET_CACHE_READ_USD_PER_1K = 0.000015;
const SONNET_CACHE_WRITE_USD_PER_1K = 0;

function computeCostUsd(row: {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_write_input_tokens: number;
}): number {
  const freshInput =
    row.input_tokens - row.cache_read_input_tokens - row.cache_write_input_tokens;
  const freshCost = (Math.max(freshInput, 0) / 1000) * SONNET_INPUT_USD_PER_1K;
  const cacheReadCost = (row.cache_read_input_tokens / 1000) * SONNET_CACHE_READ_USD_PER_1K;
  const cacheWriteCost = (row.cache_write_input_tokens / 1000) * SONNET_CACHE_WRITE_USD_PER_1K;
  const outputCost = (row.output_tokens / 1000) * SONNET_OUTPUT_USD_PER_1K;
  return freshCost + cacheReadCost + cacheWriteCost + outputCost;
}

test("mean cost per completion < $0.005", async () => {
  if (!LIVE) {
    console.log("[eval:cost-per-completion] NOETICAI_EVAL_LIVE != 1 — skipping.");
    return;
  }

  // Read the most recent 30 persisted completions from the Nova Lite completion
  // tier. Matches the cross-region inference-profile prefix variants
  // (us./eu./apac.) as well as the bare model id. These are expected to be rows
  // produced by citation-precision.test.ts or a live completion run.
  const rows = await pool.query<{
    id: string;
    model_id: string;
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens: number;
    cache_write_input_tokens: number;
    status: string;
  }>(
    `SELECT id, model_id, input_tokens, output_tokens,
            cache_read_input_tokens, cache_write_input_tokens, status
     FROM completions
     WHERE model_id LIKE '%amazon.nova-lite-v1%'
       AND status NOT IN ('queued', 'running', 'failed')
     ORDER BY created_at DESC
     LIMIT 30`,
  );

  if (rows.rows.length === 0) {
    console.log(
      "[eval:cost-per-completion] FIXTURE NOT YET POPULATED — no persisted completions found " +
        "with model_id LIKE '%amazon.nova-lite-v1%'. " +
        "Run citation-precision.test.ts with NOETICAI_EVAL_LIVE=1 first " +
        "to populate the completions table.",
    );
    // Explicit skip — not a silent pass.
    expect(rows.rows.length).toBeGreaterThan(0);
    return;
  }

  if (rows.rows.length < MIN_ROWS) {
    console.warn(
      `[eval:cost-per-completion] only ${rows.rows.length} rows found (< ${MIN_ROWS} minimum). ` +
        `Run more completions to get a meaningful cost sample. Gate not enforced yet.`,
    );
    return;
  }

  let totalCost = 0;
  const costs: number[] = [];

  for (const row of rows.rows) {
    const cost = computeCostUsd(row);
    costs.push(cost);
    totalCost += cost;
    console.log(
      `[eval:cost-per-completion] id=${row.id} status=${row.status} model=${row.model_id} ` +
        `in=${row.input_tokens} out=${row.output_tokens} ` +
        `cacheRead=${row.cache_read_input_tokens} cacheWrite=${row.cache_write_input_tokens} ` +
        `cost=$${cost.toFixed(5)}`,
    );
  }

  const meanCost = totalCost / costs.length;
  const minCost = Math.min(...costs);
  const maxCost = Math.max(...costs);

  console.log(
    `[eval:cost-per-completion] backend=bedrock ` +
      `n=${costs.length} mean=$${meanCost.toFixed(5)} ` +
      `min=$${minCost.toFixed(5)} max=$${maxCost.toFixed(5)}`,
  );

  expect(meanCost).toBeLessThanOrEqual(COST_GATE_USD);
});
