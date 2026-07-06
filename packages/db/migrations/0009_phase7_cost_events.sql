-- Phase 7 (AWS rollout) — cost tracking. Replaces the console.log stub in
-- packages/ai/src/budget.ts with a durable, aggregate-friendly ledger.
-- One row per Bedrock Converse/embed call. user_id/subject_id are nullable
-- and ON DELETE SET NULL so a deleted user/subject doesn't erase spend
-- history — cost_events is the source of truth for the < $0.05/completion
-- gate (plan.md Etapa 4) and future spend-cap dashboards (Fase 7g).

CREATE TABLE IF NOT EXISTS cost_events (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  subject_id TEXT REFERENCES subjects(id) ON DELETE SET NULL,
  tier TEXT NOT NULL,               -- opus|sonnet|haiku
  model_id TEXT NOT NULL,           -- e.g. amazon.nova-lite-v1:0
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_input_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_input_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd NUMERIC(12, 8) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS cost_events_user_created_idx ON cost_events(user_id, created_at);
CREATE INDEX IF NOT EXISTS cost_events_subject_created_idx ON cost_events(subject_id, created_at);
CREATE INDEX IF NOT EXISTS cost_events_model_created_idx ON cost_events(model_id, created_at);
CREATE INDEX IF NOT EXISTS cost_events_created_idx ON cost_events(created_at);
