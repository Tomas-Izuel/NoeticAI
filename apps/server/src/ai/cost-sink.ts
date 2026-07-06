import { randomUUID } from "node:crypto";
import { setUsageSink, type CostEvent } from "@noeticai/ai";
import { pool } from "../db";
import { estimateCostUsd } from "./pricing";

/**
 * AWS rollout — cost tracking (docs/plans/2026-07-05-production-rollout-plan.md,
 * Etapa 3). Import this module once for its side effect: it registers a
 * packages/ai/src/budget.ts usage sink that inserts a row into cost_events
 * for every recordUsage() call (completion/job.ts today; future
 * audit/syllabus jobs can call recordUsage the same way).
 *
 * Imported from ../index.ts at server boot.
 */
setUsageSink(async (event: CostEvent) => {
  const costUsd = estimateCostUsd({
    modelId: event.modelId,
    inputTokens: event.usage.inputTokens,
    outputTokens: event.usage.outputTokens,
    cacheReadInputTokens: event.usage.cacheReadInputTokens,
    cacheWriteInputTokens: event.usage.cacheWriteInputTokens,
  });

  await pool.query(
    `INSERT INTO cost_events (
       id, user_id, subject_id, tier, model_id,
       input_tokens, output_tokens, cache_read_input_tokens, cache_write_input_tokens,
       cost_usd, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      randomUUID(),
      event.userId ?? null,
      event.subjectId ?? null,
      event.tier,
      event.modelId,
      event.usage.inputTokens,
      event.usage.outputTokens,
      event.usage.cacheReadInputTokens ?? 0,
      event.usage.cacheWriteInputTokens ?? 0,
      costUsd,
      event.timestamp,
    ],
  );
});
