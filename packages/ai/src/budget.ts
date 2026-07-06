import type { LlmTier, ConverseUsage } from "./types";

/**
 * AWS rollout — cost tracking (docs/plans/2026-07-05-production-rollout-plan.md,
 * Etapa 3 "recomendado antes de carga real": `budget.ts` → tabla `cost_events`).
 *
 * packages/ai has no DB dependency and none is added here — instead this
 * module exposes a pluggable sink. apps/server registers a sink at boot
 * (apps/server/src/ai/cost-sink.ts) that inserts into the cost_events table
 * (packages/db, migration 0009_phase7_cost_events.sql). When no sink is
 * registered (e.g. in packages/ai's own tests, or if the server hasn't
 * wired one up yet), recordUsage falls back to the original console.log
 * stub so existing callers never break.
 */

export interface CostEvent {
  tier: LlmTier;
  modelId: string;
  usage: ConverseUsage;
  /** Owning user, when known (aggregation key). */
  userId?: string;
  /** Subject the call was made on behalf of, when known (aggregation key). */
  subjectId?: string;
  timestamp: Date;
}

export type UsageSink = (event: CostEvent) => void | Promise<void>;

let sink: UsageSink | null = null;

/** Register (or clear, with null) the process-wide usage sink. */
export function setUsageSink(fn: UsageSink | null): void {
  sink = fn;
}

export function recordUsage(opts: {
  tier: LlmTier;
  modelId: string;
  usage: ConverseUsage;
  userId?: string;
  subjectId?: string;
}): void {
  if (!sink) {
    // eslint-disable-next-line no-console
    console.log(
      `[budget] tier=${opts.tier} model=${opts.modelId} in=${opts.usage.inputTokens} out=${opts.usage.outputTokens} cacheRead=${opts.usage.cacheReadInputTokens ?? 0} cacheWrite=${opts.usage.cacheWriteInputTokens ?? 0}`,
    );
    return;
  }

  const event: CostEvent = { ...opts, timestamp: new Date() };

  // Cost tracking must never break the caller (a completion/audit/syllabus
  // job) — run the sink best-effort and log failures instead of throwing.
  try {
    const result = sink(event);
    if (result instanceof Promise) {
      result.catch((err: unknown) => {
        // eslint-disable-next-line no-console
        console.error("[budget] usage sink failed:", err);
      });
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[budget] usage sink failed:", err);
  }
}
