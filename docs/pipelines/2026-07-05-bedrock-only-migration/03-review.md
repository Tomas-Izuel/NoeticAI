# 03 — Review: Bedrock-only migration

Reviewer: code-reviewer (opus). Branch: `feat/bedrock-only-migration` (base: `dev`).
Scope reviewed: full branch diff `git diff dev...HEAD`.

## Verdict: APPROVED

Clean, well-scoped deletion/refactor. Ollama is fully removed from application
code, the strict `parseLlmJson` is correct and safe for Bedrock Nova output,
the threshold/floor changes are correct, and the frontend↔backend `backend`
contract is consistent. Typecheck is clean and the new parser tests are green
(verified locally). No blockers.

One **major** documented follow-up (cost-per-completion eval) is recorded below
and should be fixed before the Etapa-4 live eval run. It does not block this
commit: the affected code is dormant, opt-in eval code (`NOETICAI_EVAL_LIVE=1`
+ live Bedrock + a populated DB), none of which exists until Etapa 4, and the
task contract (T7) explicitly scoped the filter change out. Because it directly
contradicts T7's stated intent ("gates always active when live"), it is called
out prominently rather than left as a silent deferral.

## Summary of the diff

29 files, +897 / −574. Substantive code changes:
- `packages/ai/src/ollama.ts` deleted (135 lines); `packages/ai/src/index.ts` export dropped.
- `apps/server/src/ai/index.ts` — unconditional Bedrock `llm`/`embed`; static `[ai] backend=bedrock` log.
- `apps/server/src/env.ts` — removed 4 Ollama/selector vars; opus/sonnet/haiku IDs gained Nova `.default(...)`.
- `apps/server/src/health.ts` + `apps/web/src/routes/_auth/dev/health.tsx` — `backend` narrowed to literal `"bedrock"` on both sides.
- `apps/server/src/ai/json.ts` — strict parser (salvage + prose-regex fallback removed, −74 net lines); new `json.test.ts` (9 tests).
- `apps/server/src/ai/json.test.ts` new; `apps/server/src/syllabus/parse.test.ts` deleted (dead mirror-copy).
- `completion/retrieve.ts` (floor `0.55` constant), `audit/router.ts` (always `DEFAULT_THRESHOLDS`), `syllabus/job.ts` (`maxTokens 32768→8192`), `audit/align.ts` (comment/msg), plus 7 `__eval__/*` files (gates always enforced under `EVAL_LIVE=1`).
- `.env.example`, `packages/db/src/schema/completion.ts` comment, docs.

Verification performed:
- `grep -rin ollama apps packages` (code) → only `packages/ai/src/bedrock.ts:52-53` (explicit do-not-touch, AWS-rollout track). Confirmed correctly out of scope.
- `grep` for `NOETICAI_AI_BACKEND` / `OLLAMA_*` / `trySalvageTruncatedJson` / `computeClosingBrackets` across code → zero hits. No dangling references or broken imports.
- `apps/server` `tsc --noEmit` → clean (exit 0).
- `bun test src/ai/json.test.ts` → 9 pass, 0 fail.

## Findings (most severe first)

### 1. MAJOR — `cost-per-completion` eval will hard-FAIL (not skip) when run live on Bedrock
`apps/server/__eval__/cost-per-completion.test.ts:73` still filters
`WHERE model_id LIKE 'anthropic.%'`, and lines 34-37 price with Anthropic
Sonnet constants (`SONNET_*_USD_PER_1K`). After this migration all completions
persist with `amazon.nova-*` model IDs, so the filter matches **zero rows**.

Failure scenario: run under `NOETICAI_EVAL_LIVE=1` on Bedrock after
`citation-precision.test.ts` populates Nova-tagged rows → the query returns 0
rows → `expect(rows.rows.length).toBeGreaterThan(0)` (line 89) **fails the
test**. Note this is stronger than the dev log's characterization ("hits the
FIXTURE NOT YET POPULATED skip path forever") — that assertion is a hard red,
not a skip, so the eval is guaranteed red on Bedrock. This directly defeats
T7's goal of "gates always active when live" for this one eval.

Suggested fix (defer to Etapa 4 or fix now, file is already touched): change
the filter to match the Bedrock models actually in use (e.g. `LIKE 'amazon.%'`
or the specific Nova tier IDs from `env`), and replace the Sonnet pricing
constants with the Nova per-1K rates. Recommend an ai-advisor consult on the
correct Nova rates and whether the filter should match any Bedrock model or a
specific tier before the eval is meaningfully run. (Pre-existing sibling: the
canonical FE source `apps/web/src/lib/cost-rates.ts` also holds Sonnet rates —
out of this lane, but the same correction belongs there.)

### 2. MINOR — Loss of fail-fast on missing prod model-ID config
`apps/server/src/env.ts:31-33`: `NOETICAI_BEDROCK_OPUS_ID/SONNET_ID/HAIKU_ID`
went from hard-required to `.default("amazon.nova-*")`. This is required by
T2 ("Fijar defaults de los 4 model IDs") and matches `.env.example`, so it is
accepted. Trade-off worth recording: a prod deploy that forgets these vars now
silently runs the plan defaults instead of crash-looping at `loadEnv()`. When
Etapa 2 formalizes prod env delivery (SSM/IAM), reconsider whether prod should
require these explicitly (e.g. the cross-region `us.amazon.nova-*` inference
profiles the `.env.example` note recommends for prod). No change needed now.

### 3. MINOR (test quality) — the "does NOT salvage truncated JSON" test is effectively vacuous
`apps/server/src/ai/json.test.ts:52-56` uses `{"name":"foo","cou` — this cuts
mid-string, so the *old* salvage code also threw on it (no anchorable closing
brace; `computeClosingBrackets` returns null while `inString`). Per the dev
log this test "wasn't a red case." It therefore locks in strict behavior but
does not prove the salvage removal. A genuinely red input would be
`{"name":"foo","count":3` (truncated but with a complete field) — the old
`trySalvageTruncatedJson` would synthesize `}` and return
`{name:"foo",count:3}`; the new strict parser must throw. Consider swapping to
that input to make the regression test meaningful. The prose-fallback test
(line 58-61) is genuinely red and correct.

### 4. NIT — stale dev-log follow-up + a leftover comment
- `02-development-backend.md` (§T2 note, Follow-up #1) states
  `apps/web/.../health.tsx:14` was left as a follow-up. The diff shows it was
  in fact narrowed to `backend: "bedrock"` in this branch — the log is stale on
  this point (the code is correct and consistent; only the doc is inaccurate).
- `apps/server/src/completion/retrieve.ts:31` comment says "Titan v2 / Cohere
  v3"; Cohere is not in use — cosmetic only.

## Blockers
None.

## What's good
- Genuinely strict parser: `JSON.parse` → `schema.parse`, ZodError vs. parse
  error cleanly distinguished, head/tail + first-5-zod-issue diagnostics
  preserved. Correct and safe for Nova (no leniency masking contract drift).
- Thorough dead-code removal — deleting `parse.test.ts` (a self-contained
  mirror copy of the salvage algorithm, not a test of `json.ts`) was the right
  call, and no orphaned imports were left behind (verified by grep + tsc).
- Contract consistency: `health.ts` and `dev/health.tsx` both narrowed to the
  literal `"bedrock"` in the same branch — FE and BE agree.
- Eval gates (syllabus-extraction, verdicts, gaps, citation-precision,
  hallucination-guard, cache-hit-sweep) now enforce unconditionally under
  `EVAL_LIVE=1` with thresholds untouched, and all still self-skip cleanly
  without the flag (CI stays green).
- Parameterized SQL throughout; no secret logging; defaults documented and
  sourced to the rollout plan. Atomic commit-per-task discipline honored.
