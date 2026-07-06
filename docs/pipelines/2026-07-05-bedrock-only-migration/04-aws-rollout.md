# AWS rollout runbook

Owner: backend-engineer (AWS rollout track). Companion to
`docs/plans/2026-07-05-production-rollout-plan.md` (Etapas 2–5). This
document is self-contained: a future operator or LLM with no other context
should be able to execute the whole rollout from here, using the artifacts
in `infra/` and the code changes on branch `feat/aws-production-rollout`.

Scope boundary: this branch does **everything except** the Bedrock-only code
migration (Etapa 1 — Ollama removal, `ai/json.ts` leniency removal,
`audit/router.ts` threshold cleanup, etc.), which is a separate agent/branch
(`feat/bedrock-only-migration`). Do not merge this runbook's steps as a
substitute for that work — they're independent lanes that both land on
`dev` before go-live.

Every step below is marked **[HUMAN]** (mutating AWS/DNS/billing action —
the awsmcp tools used for this audit are read-only, so nothing here was
actually applied) or **[AUTOMATED]** (already true once this branch is
merged and deployed, or executed by existing CI).

---

## 0. AWS audit findings (read-only, awsmcp tools, account 445363793757 / us-east-1)

Everything below was confirmed live on 2026-07-05. Treat this as the ground
truth for what already exists — several things assumed absent by the plan
turned out to be partially provisioned.

### Identity & existing IAM (bigger head start than expected)

| Resource | State |
|---|---|
| Current caller | IAM user `noeticai-bootstrap` — retire from operational use once the roles below are confirmed working. |
| `noeticai-ec2-role` | Exists. Trust: `ec2.amazonaws.com`. Attached: `noeticai-ec2-policy` (customer-managed), `CloudWatchAgentServerPolicy`, `AmazonSSMManagedInstanceCore`. |
| `noeticai-ec2-policy` | Exists (v2, 1 attachment). **Its statement content could not be read** with the available read-only tools (`iam_get_policy` returns metadata only; there's no `iam:GetPolicyVersion` equivalent exposed). `iam_simulate_principal_policy` against `noeticai-ec2-role` shows `bedrock:InvokeModel`/`InvokeModelWithResponseStream` and `s3:GetObject`/`PutObject`/`DeleteObject`/`ListBucket` on `noeticai-docs-prod` **already evaluate to `allowed`** — i.e. the Bedrock+S3 access this rollout needs may already exist. **[HUMAN]** verify the actual scope (`aws iam get-policy-version ...`) before assuming it's least-privilege; see `infra/iam/README.md`. |
| `noeticai-github-deploy` | Exists. Trust: GitHub OIDC, restricted to `repo:Tomas-Izuel/NoeticAI:ref:refs/heads/prod`. **Zero attached/inline policies** — a real gap (see §2 below). |
| Whether `noeticai-ec2-role` is actually associated with the instance | **Unconfirmed** — `ec2_describe_instances` didn't surface an instance-profile field. **[HUMAN]** verify with `aws ec2 describe-iam-instance-profile-associations --filters Name=instance-id,Values=i-027491d6c98df7dfc` and associate if missing. |

### Compute / network

| Resource | State |
|---|---|
| EC2 `i-027491d6c98df7dfc` ("noeticai-prod") | `t4g.medium`, **stopped**, no Elastic IP, `us-east-1d`, public IP `100.50.81.133` (will change on next start unless an EIP is allocated — see §3). |
| VPC | `vpc-0478e68631f5411cf` (default VPC, `172.31.0.0/16`), 6 subnets across all `us-east-1` AZs. |
| Security groups | `noeticai-ec2` (2 ingress / 1 egress rules), `noeticai-rds` (1 ingress / 1 egress — pre-provisioned for the future RDS upgrade path mentioned in the plan, even though no RDS instance exists yet), `default`. |
| RDS | None (confirmed via `rds_describe_instances` — 0 results). The `AWSServiceRoleForRDS` service-linked role exists but no instance was ever created, or it was already torn down. |
| S3 | 1 bucket: `noeticai-docs-prod`. |
| Route53 | None. |

### Bedrock models

All 4 model ids the code expects resolve successfully in `us-east-1`:
`amazon.nova-pro-v1:0`, `amazon.nova-lite-v1:0`, `amazon.nova-micro-v1:0`,
`amazon.titan-embed-text-v2:0`.

### Cost

Month-to-date (2026-07-01 to 07-05): effectively $0 across all services
(everything is stopped/idle). 30-day forecast from an idle baseline:
**~$6.08**. This will rise once the EC2 instance runs continuously
(~$24/mo for t4g.medium per the plan) plus actual Bedrock usage.

### Existing CI/CD — more is already built than the plan assumed

`.github/workflows/deploy.yml` **already exists and implements the
"build server image, deploy to EC2" deliverable**, using SSM
`send-command`/`get-command-invocation` (not raw SSH) via
`noeticai-github-deploy`'s OIDC role — arguably a better pattern than raw
SSH since it needs no open port 22 or key management. It:

- Triggers on push to `prod`.
- Builds + pushes **both** `server` and `web` arm64 images to GHCR.
- Runs `docker compose -f docker-compose.prod.yml pull/up server web` on the
  instance via SSM.
- Health-checks `https://app.noeticai.me/api/auth/get-session`.

**Because this already exists and matches conventions, this rollout does
NOT add a new `.github/workflows/deploy-server.yml`** — that would be a
redundant, conflicting pipeline. Instead:

1. `infra/iam/noeticai-github-deploy-policy.json` fixes the real gap found
   above (the OIDC role has zero permissions, so the existing `ssm
   send-command` step would fail with AccessDenied today).
2. `infra/docker-compose.prod.yml` (this rollout's deliverable) uses the
   exact service names (`server`, `web`) and image tags
   (`ghcr.io/tomas-izuel/noeticai-server:latest`,
   `ghcr.io/tomas-izuel/noeticai-web:latest`) that `deploy.yml` already
   expects, so it drops in without editing the workflow.

**Discrepancy to reconcile [HUMAN decision]:** the verified rollout facts
for this task state "web + landing deploy to Vercel," but `deploy.yml` also
builds+deploys a dockerized `web` service to this same EC2 instance, and its
health check hits `https://app.noeticai.me/...` — a domain that isn't
Route53-managed per this audit (so it's DNS'd elsewhere, or is itself a
Vercel domain proxying `/api/*` back to this EC2 box). Pick one before
go-live:
  - **(a)** Vercel is canonical for web/landing; drop the `web` build/deploy
    steps from `deploy.yml` and the `web` service from
    `infra/docker-compose.prod.yml`, and point Caddy's API host (see §4) at
    whatever the real API subdomain is instead of the `api.noeticai.example`
    placeholder used here.
  - **(b)** Keep both running (Vercel + the dockerized `web` on this box) as
    an interim state during migration — `infra/docker-compose.prod.yml`
    supports this as-is (see the `web` service's comment block).

This runbook doesn't assume an answer — it uses a placeholder hostname
throughout and flags every place the real domain choice matters.

---

## 1. Code changes landing with this branch (already implemented, tested)

These are **[AUTOMATED]** once `feat/aws-production-rollout` merges to `dev`
and deploys — no manual step needed beyond the env vars listed in §5.

- **S3-backed PDF storage** — `apps/server/src/syllabus/storage.ts` and
  `apps/server/src/bibliography/storage.ts` now read/write
  `s3://noeticai-docs-prod/{syllabuses,sources}/...` instead of the local
  filesystem. `syllabus/job.ts` and `bibliography/job.ts` were updated to
  call the new `readSyllabusPdf`/`readSourcePdf` instead of
  `readFile(absolutePath)`; `bibliography/router.ts`'s delete route calls
  `deleteSourcePdf` instead of `unlink`. See §5 for the required
  `NOETICAI_S3_BUCKET` env var and §7 for IAM.
- **CORS hardening** — `apps/server/src/http/cors.ts` (new) removes
  `localhost:*` in production; `apps/server/src/index.ts` now calls
  `resolveAllowedOrigins()`. "Production" = `NODE_ENV=production`, which
  `apps/server/Dockerfile` already sets unconditionally at the runtime
  stage — no deploy-time config needed for that part. Extra prod origins
  (e.g. a separate landing domain) go in `NOETICAI_ALLOWED_ORIGINS`
  (comma-separated).
- **Bedrock cachePoint wiring** — was already implemented in
  `packages/ai/src/bedrock.ts` (not a stub, contrary to the original task
  brief — verified via its existing test suite). What this rollout added:
  the `NOETICAI_NOVA_CACHE_DISABLED` guard — set to `"1"` to strip
  cachePoint markers for any `^amazon\.nova-` model id without a redeploy,
  if the go-live smoke test (§8) shows a 4xx.
- **Cost tracking** — `packages/ai/src/budget.ts`'s `recordUsage` now
  supports a pluggable sink (`setUsageSink`) instead of only
  `console.log`. `apps/server/src/ai/cost-sink.ts` (new) registers a sink at
  server boot that inserts into a new `cost_events` table (migration
  `packages/db/migrations/0009_phase7_cost_events.sql`), using
  `apps/server/src/ai/pricing.ts` (new, approximate Bedrock on-demand rates
  — verify against the live pricing page, see that file's header) to
  estimate `cost_usd`. `completion/job.ts`'s `recordUsage` call now also
  passes `subjectId` for aggregation. No dashboard yet (Fase 7g, deferred).

---

## 2. IAM — apply first

See `infra/iam/README.md` for full context. Summary of what to run:

```bash
# [HUMAN] Diff noeticai-ec2-policy's actual document against
# infra/iam/noeticai-server-policy.json first (see README) — only replace
# it if it's not already scoped this tightly.
aws iam create-policy-version \
  --policy-arn arn:aws:iam::445363793757:policy/noeticai-ec2-policy \
  --policy-document file://infra/iam/noeticai-server-policy.json \
  --set-as-default

# [HUMAN] Confirm the instance profile is attached to the EC2 instance;
# associate if the describe call comes back empty.
aws ec2 describe-iam-instance-profile-associations \
  --filters Name=instance-id,Values=i-027491d6c98df7dfc

# [HUMAN] Fix the real gap: noeticai-github-deploy has zero permissions,
# so the existing deploy.yml's `aws ssm send-command` step will fail
# without this.
aws iam put-role-policy \
  --role-name noeticai-github-deploy \
  --policy-name noeticai-github-deploy-inline \
  --policy-document file://infra/iam/noeticai-github-deploy-policy.json
```

After this, retire `noeticai-bootstrap` from operational use (rotate/disable
its access key once everything below is confirmed working).

---

## 3. Compute — start the EC2 instance + Elastic IP

```bash
# [HUMAN]
aws ec2 start-instances --instance-ids i-027491d6c98df7dfc

# [HUMAN] Allocate + associate an Elastic IP (today the public IP changes
# on every stop/start — this is what the plan flags as the #1 EC2 gap).
aws ec2 allocate-address --domain vpc --tag-specifications \
  'ResourceType=elastic-ip,Tags=[{Key=Name,Value=noeticai-prod}]'
# Note the returned AllocationId, then:
aws ec2 associate-address --instance-id i-027491d6c98df7dfc \
  --allocation-id <AllocationId-from-above>
```

Verify the security group `noeticai-ec2` allows inbound 80/443 (for
Caddy/ACME) — the audit only confirmed rule *counts* (2 ingress rules), not
their content; **[HUMAN]** check with:

```bash
aws ec2 describe-security-groups --group-ids sg-0e8412f71be3a690e \
  --query 'SecurityGroups[0].IpPermissions'
```

Note: SSH (port 22) is **not required** for deploys — `deploy.yml` uses SSM
Session Manager (`noeticai-ec2-role` already has
`AmazonSSMManagedInstanceCore`), which tunnels over the AWS API, not a
public SSH port. Only open 22 if you want interactive shell access for
debugging; prefer `aws ssm start-session --target i-027491d6c98df7dfc`
instead, which needs no inbound rule at all.

---

## 4. Deploy artifacts to the instance

```bash
# [HUMAN] One-time: create the compose project directory and copy the
# infra/ artifacts (via SSM, since there's no SSH):
aws ssm start-session --target i-027491d6c98df7dfc
#   (in the session)
mkdir -p /home/ec2-user/noeticai
exit
# From your machine, use S3 as the transfer medium (SSM has no scp):
aws s3 cp infra/docker-compose.prod.yml s3://noeticai-docs-prod/deploy-staging/
aws s3 cp infra/Caddyfile s3://noeticai-docs-prod/deploy-staging/
aws s3 cp infra/backup/pg-backup.sh s3://noeticai-docs-prod/deploy-staging/
# Then, in an SSM session on the instance:
aws s3 cp s3://noeticai-docs-prod/deploy-staging/docker-compose.prod.yml /home/ec2-user/noeticai/
aws s3 cp s3://noeticai-docs-prod/deploy-staging/Caddyfile /home/ec2-user/noeticai/
aws s3 cp s3://noeticai-docs-prod/deploy-staging/pg-backup.sh /home/ec2-user/noeticai/
chmod +x /home/ec2-user/noeticai/pg-backup.sh
# Clean up the staging copies once transferred:
aws s3 rm s3://noeticai-docs-prod/deploy-staging/ --recursive
```

**[HUMAN]** Before first boot, edit on the instance:

1. `infra/Caddyfile`'s placeholder hostname `api.noeticai.example` → the
   real API domain (see the discrepancy note in §0 — resolve the
   Vercel-vs-EC2-web question first, it affects what this domain even is).
2. Create `/home/ec2-user/noeticai/.env.server` from
   `infra/.env.server.example`, filling in real secrets (`BETTER_AUTH_SECRET`,
   `SECRET_BOX_KEY`, Notion/Google OAuth credentials, `POSTGRES_PASSWORD` as
   a shell-exported var or a `.env` next to the compose file — compose reads
   `POSTGRES_PASSWORD` from the environment, so either `export` it in the
   deploying shell or put it in a plain `.env` file in the same directory as
   `docker-compose.prod.yml`, which `docker compose` auto-loads).
3. Do **not** remove the `server.environment.PGSSLROOTCERT: ""` override in
   `docker-compose.prod.yml` — see that file's header comment. It exists
   because `apps/server/Dockerfile` bakes a non-empty `PGSSLROOTCERT` for a
   future RDS TLS path, which would otherwise break the plain
   (non-TLS) compose Postgres used here.

## 5. Required environment variables (new, this rollout — not in env.ts)

These are read defensively via `process.env` (not zod-validated in
`apps/server/src/env.ts`, intentionally — that file is owned by the
parallel Bedrock-only migration branch for this rollout window; fold them
into `env.ts` properly once both branches merge to `dev`):

| Var | Required | Default if unset | Used by |
|---|---|---|---|
| `NOETICAI_S3_BUCKET` | Yes in prod | none — throws | `apps/server/src/storage/s3-client.ts` |
| `NOETICAI_ALLOWED_ORIGINS` | No | empty (only `WEB_URL` allowed) | `apps/server/src/http/cors.ts` |
| `NOETICAI_NOVA_CACHE_DISABLED` | No | unset = cachePoints active | `packages/ai/src/bedrock.ts` |
| `NODE_ENV` | Effectively yes | already `production` in the Docker image | `apps/server/src/http/cors.ts` |

All other required vars are the existing `apps/server/.env.example` set
(`DATABASE_URL`, `REDIS_URL`, `AWS_REGION`, the 4 `NOETICAI_BEDROCK_*_ID`
vars, `BETTER_AUTH_SECRET`, `SECRET_BOX_KEY`, etc.) — `AWS_ACCESS_KEY_ID` /
`AWS_SECRET_ACCESS_KEY` should be **left unset** in prod so the SDK falls
through to the EC2 instance profile.

## 6. Start the stack + apply migrations

```bash
# [AUTOMATED once deploy.yml's SSM step runs — or run this manually the
# first time, in an SSM session on the instance]
cd /home/ec2-user/noeticai
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml ps
```

**Migrations apply automatically.** `apps/server/src/index.ts` calls
`runMigrations(pool)` (the hand-rolled SQL runner in
`packages/db/src/migrate.ts`) before the server starts listening — there is
**no separate `drizzle:migrate` step to run in production** (that script
uses drizzle-kit's schema diffing, which per `migrate.ts`'s own comment
can't generate the vector/HNSW DDL this schema needs; it's a dev-only
convenience for iterating on `schema/*.ts`, not the deploy-time mechanism).
Confirm migrations applied:

```bash
docker compose -f docker-compose.prod.yml exec postgres \
  psql -U postgres -d noeticai -c "SELECT name FROM _migrations ORDER BY name;"
# Expect 0001_phase0_auth.sql through 0009_phase7_cost_events.sql.
```

Install the backup cron (as `ec2-user`, in an SSM session):

```bash
crontab -e
# Add: 15 3 * * * /home/ec2-user/noeticai/pg-backup.sh >> /home/ec2-user/noeticai/pg-backup.log 2>&1
```

## 7. DNS + TLS

**[HUMAN — depends on the §0 Vercel-vs-EC2 discrepancy being resolved
first.]**

1. Point an A record for the chosen API hostname at the Elastic IP from
   §3, at whatever DNS provider hosts the domain (confirmed: not
   Route53 — no hosted zone exists in this account).
2. Nothing else to configure for TLS — Caddy issues and renews a Let's
   Encrypt certificate automatically on first request to that hostname,
   as long as DNS resolves and ports 80/443 are reachable (ACME HTTP-01).
3. Update `BETTER_AUTH_URL` and the Notion/Google OAuth redirect URIs in
   `.env.server` to the real hostname, and register those redirect URIs in
   the Notion and Google OAuth console apps — required before those
   sign-in/connect flows will work in prod.

## 8. cachePoint smoke test (bloqueante, per the plan's Etapa 3)

**[HUMAN, run once against the live prod Bedrock endpoint after deploy.]**
Confirm all 3 Nova tiers accept `cachePoint` blocks without a 4xx. Fastest
path is the existing dev smoke route (`apps/server/src/dev/smoke-llm.ts`) if
it's reachable in this environment, or a one-off script:

```bash
bun -e '
import { converse } from "@noeticai/ai";
for (const modelId of [
  "amazon.nova-pro-v1:0", "amazon.nova-lite-v1:0", "amazon.nova-micro-v1:0",
]) {
  try {
    const r = await converse({
      modelId, messages: [],
      system: "You are a test.",
      cachePoints: ["system"],
      maxTokens: 8,
    });
    console.log(modelId, "OK", r.stopReason);
  } catch (err) {
    console.error(modelId, "FAILED", err);
  }
}
'
```

If any tier fails with a 4xx mentioning cachePoint/prompt caching, set
`NOETICAI_NOVA_CACHE_DISABLED=1` in `.env.server` and restart the `server`
container — no code change or redeploy needed (see §1).

## 9. Bedrock quota increase tickets [HUMAN — file via AWS Support Console]

Per the plan's Etapa 2d: request a ~5x increase on **on-demand inference
requests/min** and **tokens/min** for **Nova Lite** and **Nova Micro** in
`us-east-1` (the audit fan-out is the peak load: ~80 concepts × ~20
candidates). Nova Pro stays at default (syllabus extraction is low-volume).
File via: AWS Console → Service Quotas → Amazon Bedrock → search "Nova
Lite"/"Nova Micro" on-demand quotas → Request increase. Do this *before* a
real beta cohort onboards — quota increases can take hours to days.

## 10. Eval validation order [HUMAN judgment call on pass/fail, automated run]

Per Etapa 4, with `NOETICAI_EVAL_LIVE=1` against the real Bedrock endpoint,
in this order: syllabus-extraction → verdicts → gaps → citation-precision →
hallucination-guard → cache-hit-sweep → cost-per-completion. Treat the
**first run as informational** (prior calibration was against
Claude/Cohere, not Nova) — capture deltas, re-tune thresholds, and only gate
on the **second** run. Kill criteria: verdicts ≥ 0.85, citation ≥ 0.95,
hallucination-guard 100% null, cache-hit ≥ 70%, cost < $0.05/completion (the
new `cost_events` table from this rollout is what makes that last number
observable — query it directly:
`SELECT AVG(cost_usd) FROM cost_events WHERE tier = 'sonnet';` post-eval).

Watch `apps/server/src/ai/json.ts`'s now-strict `parseLlmJson` (the other
branch's change) during this run — if Nova wraps JSON in prose, fix the
prompt, don't re-add leniency (per the plan's explicit instruction).

## 11. Go-live checklist

- [ ] §2 IAM applied and verified (policy diffed/replaced, instance profile
      attached, github-deploy gap fixed).
- [ ] §3 EC2 running with an Elastic IP.
- [ ] §4/§5 compose stack deployed with all required env vars set.
- [ ] §6 migrations confirmed applied (`_migrations` table has all 9 rows).
- [ ] §7 DNS + TLS live, OAuth redirect URIs registered in Notion/Google.
- [ ] §8 cachePoint smoke test passed (or the disable flag set as a
      fallback).
- [ ] §9 Bedrock quota increase tickets filed (don't block go-live on
      approval, but file before real user load).
- [ ] §10 eval second run passed all kill criteria.
- [ ] §0's Vercel-vs-EC2-web discrepancy explicitly resolved (not left
      ambiguous).
- [ ] `infra/cloudwatch/alarms.md`'s 4 alarm groups created.
- [ ] `noeticai-bootstrap` retired from operational use.
- [ ] Backup cron installed and one manual `pg-backup.sh` run verified to
      land a file in `s3://noeticai-docs-prod/backups/`.
