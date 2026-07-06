# 02 — Development log: AWS rollout track

> Extraído del merge (originalmente el agente del track AWS escribió acá; movido a su propio archivo).

# Backend development log — AWS rollout track

Agent: backend-engineer. Branch: `feat/aws-production-rollout` (isolated
worktree, based on `dev` @ `9039a06`). Scope: everything in
`docs/plans/2026-07-05-production-rollout-plan.md` EXCEPT the Bedrock-only
code migration (Etapa 1), which is a separate agent/branch
(`feat/bedrock-only-migration`). This log is self-contained for a future LLM
with no other context — read `04-aws-rollout.md` (same directory) first for
the operator runbook; this file is the "what changed and why" companion.

---

## 1. AWS audit (read-only, awsmcp tools)

Full findings are in `04-aws-rollout.md` §0. Headline surprises vs. the
plan's assumptions:

- IAM is **not** starting from zero: `noeticai-ec2-role` +
  `noeticai-ec2-policy` already exist and (per `iam_simulate_principal_policy`)
  already grant `bedrock:InvokeModel(+Stream)` and S3 CRUD on
  `noeticai-docs-prod`. Couldn't read the policy document itself (no
  `iam:GetPolicyVersion`-equivalent read tool) — flagged as a human
  verify-and-possibly-replace step, not assumed done.
- `.github/workflows/deploy.yml` **already exists** and implements the
  "build + deploy server to EC2" deliverable via SSM (not SSH). Did **not**
  create a redundant `deploy-server.yml` — see §4 below.
- `noeticai-github-deploy` (the OIDC role that `deploy.yml` assumes) has
  **zero** attached/inline policies — a real, previously-invisible gap that
  would make that workflow's `ssm send-command` step fail with
  AccessDenied. Fixed with a new IAM artifact (`infra/iam/noeticai-github-deploy-policy.json`).
- No RDS, ECS, Route53, or Lambda — confirmed, matches the plan.

## 2. Code changes (backend track)

### 2a. S3-backed PDF storage (Etapa 2c)

**Files:** `apps/server/src/storage/s3-client.ts` (new, shared),
`apps/server/src/syllabus/storage.ts`, `apps/server/src/bibliography/storage.ts`
(both rewritten), `apps/server/src/syllabus/job.ts`,
`apps/server/src/bibliography/job.ts`, `apps/server/src/bibliography/router.ts`
(call-site updates).

**Contract exposed:**
- `storeSyllabusPdf(opts)` / `storeSourcePdf(opts)` — same signature as
  before (`{ bytes, originalFilename }` → `Promise<StoredFile>`). `StoredFile`
  is now `{ relativePath, filename, bytes }` (the `absolutePath` field was
  dropped — nothing outside each storage.ts module read it). `relativePath`
  is now an **S3 object key** (`syllabuses/<uuid>-<name>.pdf` or
  `sources/<uuid>-<name>.pdf`), not a filesystem path — it's persisted
  verbatim in `syllabuses.source_path` / `sources.source_path`, unchanged at
  the DB-column level.
- New: `readSyllabusPdf(key)` / `readSourcePdf(key)` → `Promise<Uint8Array>`
  (S3 GetObject). `job.ts` files call these instead of
  `readFile(join(SERVER_ROOT, sourcePath))`.
- New: `deleteSourcePdf(key)` (S3 DeleteObject) — `bibliography/router.ts`'s
  DELETE route calls this instead of `unlink(resolveSourcePath(...))`. It
  does **not** swallow errors itself (the router's existing try/catch around
  the call preserves the prior "best-effort cleanup" semantics).
- Shared low-level module `apps/server/src/storage/s3-client.ts`: `getS3Client()`,
  `getBucketName()`, `putObject()`, `getObjectBytes()`, `deleteObject()`.
  Reads `NOETICAI_S3_BUCKET` from `process.env` directly (throws a clear
  error if unset) — **not** added to `apps/server/src/env.ts`'s zod schema,
  deliberately, to avoid a merge conflict with the parallel Bedrock-only
  migration branch, which owns that file for this rollout. Document the var
  in `04-aws-rollout.md` §5; fold it into `env.ts` properly post-merge.
- Added dependency: `@aws-sdk/client-s3` (`apps/server/package.json`),
  pinned to the same major as `@aws-sdk/client-bedrock-runtime`
  (`^3.717.0`, already used by `packages/ai`).

**Operational side effect worth flagging loudly:** local filesystem storage
is now **completely removed** — there is no fallback. Local dev syllabus/
source uploads now require either (a) real AWS credentials with S3 access to
a real bucket via `NOETICAI_S3_BUCKET`, or (b) a follow-up task to add an
S3-compatible local endpoint (MinIO/LocalStack) via an `AWS_ENDPOINT_URL`
override in `s3-client.ts` (not implemented — out of scope here, flagging
for whoever owns local-dev DX next). `apps/server/scripts/reset.ts` still
`rm -rf`s `apps/server/uploads/` — harmless no-op now (that directory is
permanently dead), left as-is; not worth a churny cleanup PR on its own.

### 2b. CORS hardening (Etapa 3, bloqueante)

**File:** `apps/server/src/http/cors.ts` (new, pure function),
`apps/server/src/index.ts` (wired in).

`resolveAllowedOrigins(opts?)` replaces the hardcoded
`[env.WEB_URL, "http://localhost:5173"]` origin list. Logic: always allow
`env.WEB_URL` (+ any comma-separated `NOETICAI_ALLOWED_ORIGINS`); only add
`http://localhost:5173` when NOT production. "Production" =
`process.env.NODE_ENV === "production"` — confirmed
`apps/server/Dockerfile` already sets this unconditionally at its runtime
stage, so no deploy-time config is needed for the localhost-stripping
behavior itself; `NOETICAI_ALLOWED_ORIGINS` is the only new var an operator
might set (for a separate prod landing domain, etc).

Pure-function design was a deliberate choice so this is unit-testable
without booting Hono — see `apps/server/src/http/cors.test.ts`.

### 2c. Bedrock cachePoint — NOETICAI_NOVA_CACHE_DISABLED guard (Etapa 3, bloqueante)

**File:** `packages/ai/src/bedrock.ts`.

**Correction to the task brief:** cachePoint wiring itself was **already
fully implemented** in `bedrock.ts` (confirmed via its pre-existing,
passing test suite covering system/subject/concept cache placement) — it is
not a stub. What was actually missing, and what this rollout adds, is the
kill-switch: `NOETICAI_NOVA_CACHE_DISABLED=1` now strips cachePoint markers
for any model id matching `^amazon\.nova-`, scoped so a future non-Nova
Bedrock model is unaffected. Implementation: each `wants*Cache` boolean is
now ANDed with `!cacheDisabled`, so the marker is simply never emitted
rather than emitted-then-stripped — same end result, simpler code path.
This is the mechanism the runbook's cachePoint smoke test (§8) falls back
to if a Nova tier 4xxs on cachePoint at go-live — flip the env var and
restart, no redeploy.

### 2d. Cost tracking (Etapa 3, recommended-before-real-load)

**Files:** `packages/ai/src/budget.ts` (rewritten),
`packages/ai/src/index.ts` (new exports), `apps/server/src/ai/pricing.ts`
(new), `apps/server/src/ai/cost-sink.ts` (new),
`packages/db/src/schema/cost.ts` (new),
`packages/db/migrations/0009_phase7_cost_events.sql` (new),
`apps/server/src/completion/job.ts` (one-line call-site update),
`apps/server/src/index.ts` (side-effect import).

**Design decision:** `packages/ai` has zero DB dependency today and this
rollout keeps it that way. `budget.ts` now exposes a pluggable sink:

```ts
export type UsageSink = (event: CostEvent) => void | Promise<void>;
export function setUsageSink(fn: UsageSink | null): void;
export function recordUsage(opts: { tier, modelId, usage, userId?, subjectId? }): void;
```

When no sink is registered, `recordUsage` falls back to the original
`console.log` stub — so `packages/ai`'s own tests, and any future
`packages/ai` consumer that hasn't wired a sink, keep working unchanged.
`recordUsage` is fire-and-forget and **never throws** — a failing sink logs
via `console.error` and is otherwise swallowed, because cost tracking must
never break a completion/audit/syllabus job.

`apps/server/src/ai/cost-sink.ts` is the concrete sink: imported once (as a
side effect, from `apps/server/src/index.ts`) at server boot, it registers
a function that estimates `cost_usd` via `apps/server/src/ai/pricing.ts`
and `INSERT`s into the new `cost_events` table (id, user_id, subject_id,
tier, model_id, input/output/cache-read/cache-write tokens, cost_usd,
created_at — both `user_id`/`subject_id` are nullable FKs with `ON DELETE
SET NULL`, so deleting a user/subject doesn't erase spend history).

**Pricing table caveat (read `apps/server/src/ai/pricing.ts`'s header):**
rates are approximate Bedrock on-demand pricing captured at rollout time,
verified against the AWS `bedrock_get_foundation_model` MCP tool for model
existence only (that tool doesn't return pricing). Cache read/write
multipliers (0.25x / 1x of the input rate) are modeled on the common
Bedrock prompt-caching pattern, not confirmed per-model. **Re-tune after the
go-live cachePoint smoke test** — this is cost *visibility*, not a billing
source of truth. Cross-region inference profile ids (`us.amazon.nova-*`)
are normalized to their base model id's rate before lookup.

`completion/job.ts`'s existing `recordUsage({ tier: "sonnet", modelId,
usage })` call now also passes `subjectId` (already in scope, zero extra
queries) as an aggregation key. `userId` was **not** wired through here —
the subject lookup query in that file only selects `name, course`; adding
`user_id` would mean touching one more line of a query I didn't otherwise
need to change. Left as a documented gap: `cost_events.user_id` will be
`NULL` for all `completion/job.ts`-sourced rows until a follow-up adds it.
Aggregation by `subject_id` (and joining to `subjects.user_id` at query
time) works today as a substitute.

**Migration:** `packages/db/migrations/0009_phase7_cost_events.sql`,
applied and verified locally against the docker-compose Postgres
(`_migrations` table confirms `0009_phase7_cost_events.sql` applied
cleanly on top of `0001`–`0008`). No backfill needed — `cost_events` starts
empty (DB was wiped, prod starts from migrations, per the rollout's stated
constraints).

## 3. Infra artifacts (`infra/`)

New top-level `infra/` directory — not tied to any pnpm workspace package
(no `package.json` there), pure ops artifacts:

- `infra/iam/noeticai-server-policy.json` + `noeticai-server-trust-policy.json`
  + `noeticai-github-deploy-policy.json` + `README.md` — see §1 above for
  the reasoning; README documents exactly what's already provisioned vs.
  what these files are meant to fix/replace, and the exact `aws iam ...`
  commands to apply them (all marked **[HUMAN]** in the runbook — the
  awsmcp tools available for this task are read-only).
- `infra/docker-compose.prod.yml` — postgres (pgvector/pgvector:pg16),
  redis:7, `server` (GHCR image), `web` (GHCR image, kept only for
  compatibility with the existing `deploy.yml` — see the discrepancy note
  in the runbook §0 about Vercel vs. dockerized web), and `caddy` for
  reverse proxy + automatic TLS. Validated with `docker compose config`
  (both the bare syntax and a fully-populated env pass).
  **Load-bearing gotcha documented inline:** `apps/server/Dockerfile` bakes
  `PGSSLROOTCERT` unconditionally (for a future RDS TLS path), which would
  otherwise force `node-postgres` to require TLS against the non-TLS
  compose Postgres used here — the `server` service overrides it to `""`.
- `infra/Caddyfile` — placeholder hostname `api.noeticai.example`
  (deliberately not guessing the real domain — see the Vercel-vs-EC2-web
  discrepancy in the runbook).
- `infra/.env.server.example` — template for the compose stack's
  `env_file`.
- `infra/backup/pg-backup.sh` — daily `pg_dump | gzip` → S3, executable,
  `bash -n`-validated; crontab line documented inline and in the runbook.
- `infra/cloudwatch/alarms.md` — exact `aws cloudwatch put-metric-alarm`
  commands for EC2 CPU/memory, server 5xx (log-metric-filter on Caddy's
  JSON access log — no ALB in this topology), and Bedrock throttling
  (`InvocationThrottles` per model id, tied explicitly to the quota-increase
  ask in Etapa 2d).

## 4. Deliberate deviation from the task brief

**Did not create `.github/workflows/deploy-server.yml`.** The audit found
`.github/workflows/deploy.yml` already does this — same OIDC role, same
GHCR/arm64 build, SSM-based deploy (arguably better than raw SSH: no open
port 22, no key management). Creating a second, near-duplicate workflow
would run redundant CI and risk the two colliding on the same
`docker-compose.prod.yml`. Instead: `infra/docker-compose.prod.yml` matches
`deploy.yml`'s expected service names/images exactly (`server`, `web`,
`ghcr.io/tomas-izuel/noeticai-*:latest`), and the missing IAM permissions
that would make `deploy.yml`'s SSM step actually work were added as an
artifact. Flagged prominently in the runbook so this isn't mistaken for an
unfinished deliverable.

## 5. Tests written — how to run them

All new/changed test files are TDD (test written first, confirmed red,
then implemented to green). Full list:

- `apps/server/src/storage/s3-client.test.ts`
- `apps/server/src/syllabus/storage.test.ts`
- `apps/server/src/bibliography/storage.test.ts`
- `apps/server/src/syllabus/__tests__/job.test.ts` (existing file, updated
  mock: `node:fs/promises` → `../storage`'s `readSyllabusPdf`)
- `apps/server/src/http/cors.test.ts`
- `apps/server/src/ai/pricing.test.ts`
- `apps/server/src/ai/cost-sink.test.ts`
- `packages/ai/src/bedrock.test.ts` (existing file, added the
  `NOETICAI_NOVA_CACHE_DISABLED` describe block — 4 new cases)
- `packages/ai/src/budget.test.ts` (new)

Run:

```bash
cd apps/server && bun test --isolate src
cd packages/ai && bun test --isolate src
```

**Use `--isolate`.** Without it, `bun test src` at the whole-directory level
has **pre-existing** cross-file `mock.module` pollution in this repo
(confirmed against a clean `dev` checkout, unrelated to this branch: 12
failures on `dev`, all in `completion/__tests__/*` and
`subjects/__tests__/router.test.ts`, caused by other test files'
`mock.module("../../db", ...)` / `mock.module("../../ai", ...)` calls
leaking into files that expect the real modules, since Bun does not reset
the module registry between files by default in this bun version
(`1.3.14`)). `--isolate` runs each test file in a fresh global object and
fixes this completely for the affected files. **With `--isolate`, this
branch is 205 passing / 0 new failures** (baseline `dev` is 176 passing / 3
pre-existing failures in `connections/__tests__/router-discovery.test.ts`,
confirmed failing even standalone on `dev` — unrelated to this branch,
not touched here). Recommend the team add `--isolate` to
`apps/server/package.json`'s `"test"` script and to CI as a follow-up (not
done here — out of scope, and this repo's `eval.yml` CI doesn't currently
run `bun test src` at all, only `bun test __eval__`, so this pre-existing
issue has simply never been caught).

Migrations were applied and verified against a local docker-compose
Postgres (`docker ps` showed `noeticai-postgres-1` / `noeticai-redis-1`
already running in this environment) — `_migrations` table confirmed
`0009_phase7_cost_events.sql` applied cleanly.

`pnpm -r run typecheck` — all 7 workspace projects pass clean.
`pnpm -r run lint` — no `lint` script exists anywhere in this repo yet
(pre-existing, not introduced or fixed here).

## 6. Deferrals / follow-ups (explicitly out of scope for this branch)

- Fold `NOETICAI_S3_BUCKET`, `NOETICAI_ALLOWED_ORIGINS`,
  `NOETICAI_NOVA_CACHE_DISABLED` into `apps/server/src/env.ts`'s zod schema
  once this branch and `feat/bedrock-only-migration` both merge to `dev`
  (both currently avoid touching `env.ts` to prevent a merge conflict).
- Local dev S3 story (MinIO/LocalStack + `AWS_ENDPOINT_URL` override in
  `apps/server/src/storage/s3-client.ts`) — local filesystem storage is
  fully gone now; flagged above, not implemented.
- `cost_events.user_id` is not populated from `completion/job.ts` (only
  `subject_id` is) — see §2d.
- `--isolate` (or `--parallel`, which implies it) should be adopted in
  `apps/server/package.json`'s `"test"` script and CI, to fix the
  pre-existing cross-file mock pollution described in §5. Not changed here
  since it's a repo-wide testing-infrastructure decision beyond this
  rollout's scope, but strongly recommended.
- `connections/__tests__/router-discovery.test.ts` fails even standalone on
  a clean `dev` checkout — pre-existing bug, not investigated or fixed
  (out of scope: not a file this branch touches).
- Cost dashboard / per-org spend caps (Fase 7g) — deferred per the plan.
- pino → CloudWatch structured logging (Fase 7g) — deferred per the plan;
  `infra/cloudwatch/alarms.md`'s server-5xx alarm uses a Caddy-access-log
  metric filter as the beta-appropriate interim signal instead.
- `apps/server/scripts/reset.ts` still references `apps/server/uploads/`
  (now permanently dead — storage is S3-only). Harmless no-op, not cleaned
  up here to avoid unrelated churn.
