# 02 — Development log (backend): Bedrock-only migration

Branch: `feat/bedrock-only-migration` (base: `dev`). Run directory:
`docs/pipelines/2026-07-05-bedrock-only-migration/`. Architect stage was
intentionally skipped — the design source of truth is
`docs/plans/2026-07-05-production-rollout-plan.md` (Etapa 1), and the task
contract is `01-tasks.md` in this directory. This log covers T1–T7, all
implemented by the backend-engineer agent.

**Read this file if you are a future LLM picking up Etapa 2+ of the rollout
plan, or reviewing/debugging this branch.** It is self-contained.

## Summary

All 7 tasks from `01-tasks.md` are implemented, one atomic commit per task
(explicit user requirement — differs from the normal pipeline, which
commits once at the end). `pnpm typecheck` is clean across the whole
workspace and `bun test` is green in `apps/server` and `packages/ai`
(pre-existing, unrelated failures noted below). Ollama is fully removed from
the AI backend; the system is Bedrock-only.

## Commits (in order)

| Task | Commit | Summary |
|---|---|---|
| T1 | `62a8d20` | Remove Ollama client from `packages/ai`; `apps/server/src/ai/index.ts` always builds Bedrock llm/embed |
| T2 | `a08c9d7` | Remove backend selector from `env.ts` + `health.ts`; add defaults for the 4 Bedrock model IDs; clean `.env.example` |
| T3 | `ad2d687` | Strict `parseLlmJson` (drop truncation salvage + prose `{...}` regex fallback); new `apps/server/src/ai/json.test.ts`; delete obsolete `syllabus/parse.test.ts` |
| T4 | `6259c2c` | `syllabus/job.ts` `maxTokens: 32768 → 8192` |
| T5 | `20c77a7` | `completion/retrieve.ts`: `SIMILARITY_FLOOR` is a plain `0.55` constant, drop `env` import |
| T6 | `10d639c` | `audit/router.ts`: always `DEFAULT_THRESHOLDS`; `models_json.haiku` always the Bedrock Nova Micro id |
| T7 | `26b988f` | Evals always enforce gates under `NOETICAI_EVAL_LIVE=1`; sweep remaining historical Ollama comments out of production code |

All commits end with the required `Co-Authored-By: Claude Opus 4.8 (1M
context) <noreply@anthropic.com>` footer. Nothing was pushed; no PR opened
(per instructions).

## Task-by-task detail

### T1 — Remove Ollama client from the AI package
- Deleted `packages/ai/src/ollama.ts` (135 lines: `createOllamaLlm`,
  `createOllamaEmbed`, `OllamaConfig`).
- `packages/ai/src/index.ts`: dropped the `ollama` export line.
- `apps/server/src/ai/index.ts`: removed the `env.NOETICAI_AI_BACKEND`
  ternary and `ollamaCfg`. `llm`/`embed` are now built unconditionally from
  `createLlm({opusId, sonnetId, haikuId})` / `createEmbed({defaultModelId})`.
  The startup log is now a static `[ai] backend=bedrock`.
- Verified (grep) no other file imports `./ollama`.

### T2 — Clean env + health selector
- `apps/server/src/env.ts`: removed `NOETICAI_AI_BACKEND`,
  `OLLAMA_BASE_URL`, `NOETICAI_OLLAMA_LLM_MODEL`,
  `NOETICAI_OLLAMA_EMBED_MODEL`. Added `.default(...)` to
  `NOETICAI_BEDROCK_OPUS_ID` (`amazon.nova-pro-v1:0`),
  `NOETICAI_BEDROCK_SONNET_ID` (`amazon.nova-lite-v1:0`),
  `NOETICAI_BEDROCK_HAIKU_ID` (`amazon.nova-micro-v1:0`) — previously these
  three had no default and were hard-required, which is why local `bun
  test` runs without a `.env` used to blow up at `loadEnv()` for any test
  that transitively imports `env.ts`. `NOETICAI_BEDROCK_EMBED_ID` already
  defaulted to Titan v2 and is unchanged. Reworded the
  `NOETICAI_HEALTH_SKIP_BEDROCK` comment (no more "whichever backend").
- `apps/server/src/health.ts`: `HealthReport.backend` is now the literal
  type `"bedrock"` (kept the field per the task's "or remove it" choice —
  removing it would be a breaking contract change for the frontend's
  `/dev/health` page with no benefit). The `env` import was dropped since it
  was only used for the removed ternary.
- `.env.example` (root): removed the Ollama block and `NOETICAI_AI_BACKEND`
  switch; the four Bedrock model IDs remain documented with their
  us-east-1-verified defaults.
- **Contract note for frontend**: `GET /health` (or wherever
  `healthReport()` is surfaced) now always returns `backend: "bedrock"`.
  `apps/web/src/routes/_auth/dev/health.tsx:14` still types this field as
  `"bedrock" | "ollama"` — harmless (a union is a valid supertype of the
  literal so nothing breaks at runtime or typecheck), but it's now stale and
  should be narrowed to the literal `"bedrock"` by whoever next touches that
  file. Not fixed here — it's `apps/web`, outside the backend lane.

### T3 — Strict JSON parser (TDD)
- Wrote `apps/server/src/ai/json.test.ts` **first**: direct-parse, array-
  rooted schemas, fence stripping (` ```json ` and plain ` ``` `),
  whitespace trimming, zod-error reporting (message includes the failing
  field name), a generic "could not be parsed" error with `head=`/`tail=`
  snippets, and two tests asserting the removed leniency is gone:
  - a truncated/cut-mid-object payload must throw (no more
    `trySalvageTruncatedJson`), and
  - a prose-wrapped JSON blob (`"Here you go: {...} — hope that helps!"`)
    must throw (no more outermost-`{...}` regex fallback).
  Ran against the pre-refactor `json.ts` to confirm red (the prose-fallback
  test failed as expected, proving the old behavior was live); the
  truncation test happened to already throw under the old code for that
  specific input (no matching closing brace to anchor the salvage), so it
  wasn't a red case, but it now locks in the strict behavior going forward.
- Rewrote `apps/server/src/ai/json.ts`: `parseLlmJson` now does — trim →
  strip fences → `JSON.parse` → `schema.parse` → on failure, throw with
  head/tail(200 chars) and, if it was a `ZodError`, the first 5 zod issues.
  Removed `trySalvageTruncatedJson` and `computeClosingBrackets` entirely
  (no remaining callers — confirmed by grep).
- Deleted `apps/server/src/syllabus/parse.test.ts`. It was **not** actually
  testing `apps/server/src/ai/json.ts` — it was a self-contained "mirrored
  copy" of the salvage algorithm (its own local `trySalvageTruncatedJson`/
  `computeClosingBrackets` functions) with a comment saying to replace it
  with a real import "if the real impl ever gets exported from job.ts". That
  never happened, and the salvage algorithm it tested no longer exists, so
  the whole file was dead weight — deleting it is the correct T3 action per
  "eliminar los tests de salvage/truncamiento".
- Callers of `parseLlmJson` (`syllabus/job.ts`, `audit/align.ts`,
  `completion/guard.ts`) were unaffected — they only ever used the
  `parseLlmJson` export, never the removed internals.

### T4 — Lower syllabus extraction maxTokens
- `apps/server/src/syllabus/job.ts`: `maxTokens: 32768 → 8192` on the
  `llm.opus(...)` call in `runSyllabusExtraction`. Updated the comment to
  explain the Bedrock-only budget rationale (Nova Pro emits ~2K tokens per
  syllabus per the plan; 8192 is headroom, not a tight fit).
- `apps/server/src/syllabus/prompt.ts` — **untouched**, per explicit
  instruction (system prompt stays in English; it's robust cross-model, not
  debt).
- `src/syllabus/__tests__/job.test.ts` mocks `llm.opus` entirely (doesn't
  assert on `maxTokens`), so no test changes were needed; it stayed green.

### T5 — Fix retrieval similarity floor
- `apps/server/src/completion/retrieve.ts`: `SIMILARITY_FLOOR` is now
  `export const SIMILARITY_FLOOR = 0.55;` — a plain constant, no branch.
  Removed the `import { env } from "../env"` (now orphaned — `env` had no
  other use in this file).
- `src/completion/__tests__/retrieve.test.ts` already asserted `>= 0.55`
  everywhere (it was written against the "backend=bedrock" branch value), so
  no test changes were required — it was already effectively testing the
  post-migration behavior.

### T6 — Audit thresholds always DEFAULT_THRESHOLDS
- `apps/server/src/audit/router.ts`: deleted `DEV_OLLAMA_THRESHOLDS` and
  `thresholdsForBackend()`. The `POST /api/audit/runs` handler now inserts
  `DEFAULT_THRESHOLDS` (from `@noeticai/audit-core`) directly into
  `audit_runs.thresholds_json`. `models_json.haiku` is now always
  `env.NOETICAI_BEDROCK_HAIKU_ID` (no more `ollama:${...}` string branch).
- No dedicated unit tests exist for `audit/router.ts` (confirmed — no
  `src/audit/*.test.ts` files), so there was nothing to update/re-green
  beyond the scoped `tsc --noEmit` check.

### T7 — Evals always enforce gates
Removed the `env.NOETICAI_AI_BACKEND === "ollama"` soft-skip/soft-gate
branches (and the now-unused `env` import where nothing else used it) from:
- `__eval__/syllabus-extraction.test.ts` — was `precision > 0` on Ollama,
  now always `>= 0.85`.
- `__eval__/verdicts.test.ts` — was accuracy unenforced on Ollama, now
  always `>= ACCURACY_GATE (0.85)`.
- `__eval__/gaps.test.ts` — was precision/recall unenforced on Ollama, now
  always `>= PRECISION_RECALL_GATE (0.85)`.
- `__eval__/citation-precision.test.ts` — dropped the early-return "kill
  criterion requires Bedrock" branch; the whole file already only makes
  sense against Bedrock. Gate (`>= 0.95`) unchanged.
- `__eval__/hallucination-guard.test.ts` — same pattern, `100%` null gate
  unchanged.
- `__eval__/cache-hit-sweep.test.ts` — same pattern, `>= 0.70` gate
  unchanged.
- `__eval__/cost-per-completion.test.ts` — dropped the ollama early-return
  (the cost math was already Bedrock-rate-specific and meaningless on
  Ollama; now it just runs straight through to the `< $0.05` gate).

No thresholds/gates were changed, per instruction. All `console.log`
backend-tag strings (`backend=${env.NOETICAI_AI_BACKEND}`) became the
literal `backend=bedrock` — cosmetic, since these are diagnostic logs, not
assertions.

**Additional cleanup beyond the T7 list**, needed to satisfy the DoD's
`grep -rin ollama` check (comments only, no behavior change):
- `apps/server/__eval__/source-recall.test.ts` — comment
  "Postgres + Redis + Ollama/Bedrock" → "Postgres + Redis + Bedrock". Not
  explicitly named in T7's file list but caught by the DoD grep.
- `apps/server/src/audit/align.ts` — removed the "gemma sometimes refuses
  array-output prompts" / "On Ollama, gemma occasionally refuses..." wording
  from a resilience comment and an error message. Behavior (catch + skip
  concept as off-topic) is unchanged.
- `apps/server/src/dev/retrieve.ts`, `apps/server/src/ingest/pipeline.ts` —
  reworded comments that contrasted "bge-m3 on Ollama" vs. the Bedrock
  model; now just reference the Bedrock model (Titan v2).
- `packages/db/src/schema/completion.ts` — trimmed an inline example comment
  on `completions.model_id` that showed `"ollama:gemma4:e4b"` as a sample
  value.
- `apps/server/src/ai/json.ts`'s own new doc comment (T3) was reworded to
  drop "gemma"/"Ollama" wording in favor of "a noisier local-dev model".

## Known remaining `ollama` grep hits (both out of scope for this lane)

Final `grep -rin "ollama" apps packages` (excluding `node_modules`) returns
exactly two files, both intentionally untouched:

1. **`packages/ai/src/bedrock.ts:52-53`** — a doc comment referencing
   `createOllamaLlm`. This file is on the explicit **do-not-touch** list for
   this branch (owned by the parallel AWS-rollout track agent, separate
   worktree, to avoid merge collisions). Whoever lands that track's work
   should strip this comment as part of their own pass, or a follow-up
   commit after both tracks merge.
2. **`apps/web/src/routes/_auth/dev/health.tsx:14`** — `backend: "bedrock" |
   "ollama"` type annotation for the `/dev/health` debug page. This is
   `apps/web`, the frontend lane — out of scope for backend-engineer. It's
   not a build/runtime break (a union is a valid consumer-side type for a
   narrower literal the API now always returns), but it should be narrowed
   to `"bedrock"` by the frontend track. Flagging here so the orchestrator
   can route it.

If a fully zero-hit `grep -rin ollama apps packages` (code) is required
before merge, these two need a small follow-up PR/commit once the
AWS-rollout branch and the frontend lane are also touched — they were left
alone here specifically to avoid stepping on those tracks per the task
brief's collision-avoidance list.

## Test / verification commands

```bash
# Workspace-wide typecheck (clean after all 7 commits)
pnpm typecheck

# Server unit tests (bun)
cd apps/server && bun test src

# packages/ai unit tests (bun)
cd packages/ai && bun test src

# Eval harness — self-skips everything without NOETICAI_EVAL_LIVE=1
cd apps/server && bun test __eval__
```

### Test results at hand-off

- `pnpm typecheck` — **clean**, 0 errors, across all 7 workspace packages
  that ship a `typecheck` script (`apps/landing`, `apps/web`, `packages/ai`,
  `packages/audit-core`, `packages/connector-core`, `packages/db`,
  `apps/server`).
- `packages/ai`: `bun test src` → **8 pass, 0 fail**.
- `apps/server`: `bun test src` → **150 pass, 14 fail** (164 total). The 14
  failures are **pre-existing and unrelated to this migration** — see next
  section for how this was verified.
- `apps/server`: `bun test __eval__` → **11 pass, 0 fail** (all self-skip
  without `NOETICAI_EVAL_LIVE=1`, confirming the T7 changes didn't break the
  skip path).

### Note on the 14 pre-existing `apps/server` test failures

While working this branch, a **live local Postgres + Redis became reachable**
at `localhost:5432`/`localhost:6379` partway through (an `apps/server/.env`
appeared on disk mid-session, not created by this agent — most likely
`docker-compose` started by the parallel AWS-rollout track agent working in
the same environment). This is contrary to the task brief's stated
assumption ("Docker is NOT running locally and there is no
`apps/server/.env`") — that assumption held at task start but not by the
end. It does not affect anything committed on this branch (no `.env` or
infra config was touched or is part of any commit here); it only affects the
observed local `bun test` pass count on this machine.

To confirm none of T1–T7 introduced a regression, I diffed against the
pre-migration commit (`23514b1`) using a throwaway git worktree with the
*same* ambient `.env` copied in:
- Pre-migration (`23514b1`) + ambient `.env`: **115 pass, 26 fail, 5 errors**
  (141 tests).
- Post-migration (this branch, `26b988f`) + same ambient `.env`: **150 pass,
  14 fail, 0 errors** (164 tests, +9 from the new `json.test.ts`, −6 from
  the deleted `parse.test.ts` mirror-copy test file).

The post-migration numbers are strictly better (more passes, fewer
failures, no unhandled errors) — largely because T2's env defaults (Bedrock
opus/sonnet/haiku IDs) let `env.ts` parse successfully in more test files
that previously blew up entirely on `loadEnv()`. The remaining 14 failures
are `pool.query`/`pool.end` errors against a Postgres that is reachable but
has no migrations applied (`relation "source_chunk_embeddings" does not
exist`, etc.) and the same 3 `GET /api/subjects` failures present in **both**
the baseline and post-migration runs — i.e., infra/fixture gaps, not
anything this branch's code changes broke. These will self-resolve once a
migrated database is available (Etapa 4 of the rollout plan) or continue to
self-skip in CI/environments without a live Postgres (which is the state
the task brief described).

## Decisions & trade-offs

- **`health.ts`'s `backend` field kept, narrowed to a literal** rather than
  removed outright — smaller contract change for any frontend consumer,
  same JSON shape, just a narrower type.
- **`.env.example` embed section keeps its existing Titan v2 default** — it
  was already correct before this migration; only the Ollama block and
  backend switch needed removing.
- **`env.ts` opus/sonnet/haiku IDs gained `.default(...)`** (not explicitly
  spelled out character-for-character in the task file, but required by
  "Fijar defaults de los 4 model IDs" in T2). This is a meaningful behavior
  change beyond pure deletion: previously these 3 vars were **required**
  (no default), so a misconfigured prod deploy without them would fail fast
  at boot. Now they default to the Nova IDs from the rollout plan, so a
  deploy with a missing env var silently uses the plan's default instead of
  crash-looping. This trade-off matches the task's explicit instruction and
  the `.env.example` values, but flagging it because "fail fast on missing
  config" vs. "sane defaults" is a real trade-off or the AI advisor may have
  a stronger opinion when Etapa 2 (IAM/infra) formalizes prod env delivery.
- **`cost-per-completion.test.ts`'s `model_id LIKE 'anthropic.%'` filter was
  left unchanged** — out of scope for T7 (task said "no cambiar los
  umbrales" and didn't mention this filter). This is worth flagging as a
  **follow-up bug**: once the system is fully on Nova models, this eval will
  find zero rows (Nova model IDs are `amazon.nova-*`, not `anthropic.*`),
  and will keep hitting its "FIXTURE NOT YET POPULATED" skip path forever.
  Whoever runs Etapa 4 (Bedrock validation) should update this filter (and
  the pricing constants right below it, which are Anthropic Sonnet rates,
  not Nova rates) to match the actual models in use. This is an AI/cost
  question — worth a quick ai-advisor consult before that eval is
  meaningfully run.
- **Did not touch** `apps/server/src/syllabus/storage.ts`,
  `apps/server/src/bibliography/storage.ts`, `apps/server/src/index.ts`
  (CORS), `packages/ai/src/bedrock.ts`, `packages/ai/src/budget.ts` — per
  explicit collision-avoidance instructions (owned by a parallel AWS-rollout
  track agent on a separate branch/worktree).

## Follow-ups (for orchestrator / next agents)

1. **Frontend**: narrow `apps/web/src/routes/_auth/dev/health.tsx:14`'s
   `backend: "bedrock" | "ollama"` to `backend: "bedrock"` to match the new
   `/health` contract. Cosmetic/type-only, not urgent.
2. **AWS-rollout track**: `packages/ai/src/bedrock.ts:52-53` still has a
   doc-comment reference to `createOllamaLlm`/"ollama" — clean up once that
   track's changes land, or in a small joint follow-up commit after both
   branches merge, to get `grep -rin ollama apps packages` to a true zero
   outside docs.
3. **cost-per-completion eval** (`apps/server/__eval__/cost-per-completion.test.ts`):
   `model_id LIKE 'anthropic.%'` filter and the Sonnet-rate pricing
   constants need updating to Nova model IDs/rates before Etapa 4's eval run
   is meaningful. Recommend an ai-advisor consult on the right Nova pricing
   constants and whether the filter should match any Bedrock model or a
   specific tier.
4. **Etapa 4 validation** (per the rollout plan): once a migrated Postgres
   is available, re-run `bun test src` in `apps/server` to confirm the 14
   currently-failing tests (all `relation ... does not exist` / stale
   `GET /api/subjects` fixture issues) go green — they are not blocked on
   anything in this branch.
