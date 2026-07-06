import { pgTable, text, integer, numeric, timestamp, index } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { subjects } from "./ingest";

// AWS rollout — cost tracking (Phase 7 minimal version per
// docs/plans/2026-07-05-production-rollout-plan.md, Etapa 3). Written by
// apps/server/src/ai/cost-sink.ts, which registers itself as the
// packages/ai/src/budget.ts usage sink at server boot.
export const costEvents = pgTable(
  "cost_events",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    subjectId: text("subject_id").references(() => subjects.id, { onDelete: "set null" }),
    tier: text("tier").notNull(), // opus|sonnet|haiku
    modelId: text("model_id").notNull(), // e.g. "amazon.nova-lite-v1:0"
    inputTokens: integer("input_tokens").notNull(),
    outputTokens: integer("output_tokens").notNull(),
    cacheReadInputTokens: integer("cache_read_input_tokens").notNull().default(0),
    cacheWriteInputTokens: integer("cache_write_input_tokens").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 8 }).notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    byUser: index("cost_events_user_created_idx").on(t.userId, t.createdAt),
    bySubject: index("cost_events_subject_created_idx").on(t.subjectId, t.createdAt),
    byModel: index("cost_events_model_created_idx").on(t.modelId, t.createdAt),
    byCreated: index("cost_events_created_idx").on(t.createdAt),
  }),
);
