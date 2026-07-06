# NoeticAI 1.0 — Estado de lanzamiento

> Documento de handoff. Resume TODO lo hecho hacia el launch de NoeticAI 1.0 y lo que
> falta, con datos verificados en vivo. Escrito el 2026-07-05.
> Cuenta AWS: **445363793757** · Región: **us-east-1**.

---

## TL;DR

- El producto está **funcionalmente completo** (Fases 1–6) y la migración a **Bedrock-only**
  está hecha, revisada (APPROVED) y **validada contra Bedrock real**.
- La infra de AWS existe pero está **apagada** (EC2 stopped) — **gasto real ~$0**.
- Falta: **integrar las 2 ramas**, ejecutar el **rollout de infra** (arrancar EC2 + deploy +
  DNS/TLS), registrar el redirect URI de Notion de prod, y correr la **validación de evals** en Bedrock.
- Trabajo restante estimado: **~2–3 días** (casi todo son acciones de operador sobre AWS/DNS, no código).

---

## 1. Qué se hizo en esta sesión

### 1a. Migración Bedrock-only — rama `feat/bedrock-only-migration` (10 commits) ✅
Eliminado el backend Ollama por completo y revertidos los atajos de dev de gemma.
- Borrado `packages/ai/src/ollama.ts`; `ai/index.ts` siempre construye Bedrock.
- `env.ts`/`health.ts` sin selector de backend; 4 model IDs por default.
- `parseLlmJson` estricto (sin salvage de JSON truncado ni regex fallback).
- `maxTokens` de syllabus 32768→8192; `SIMILARITY_FLOOR` fijo 0.55; thresholds siempre prod.
- Evals con gates siempre activos bajo `NOETICAI_EVAL_LIVE=1`.
- Fix del eval de costo → tarifas **Nova Lite** verificadas vs AWS Price List API (pub 2026-06-19).
- **code-reviewer: APPROVED**, sin blockers (`03-review.md`).
- **Validado contra Bedrock real**: `/health` con `llm`+`embed` en verde, y `/dev/smoke-llm`
  devolviendo una completion real `us.amazon.nova-lite-v1:0`. Signup + sesión + DB OK.

### 1b. AWS rollout — rama `feat/aws-production-rollout` (5 commits, worktree) ✅
- Storage de PDFs de disco local → **S3** (`noeticai-docs-prod`, prefijos `syllabuses/`, `sources/`).
- **CORS** endurecido (sin `localhost:*` en prod, drivable por env).
- Kill-switch `NOETICAI_NOVA_CACHE_DISABLED` para cachePoint.
- **Cost tracking real**: tabla `cost_events` (migración `0009`) reemplazando el stub de `budget.ts`.
- Artefactos en `infra/`: policies IAM, `docker-compose.prod.yml`, `Caddyfile`, backup a S3, alarmas CloudWatch.
- Runbook completo: `docs/pipelines/2026-07-05-bedrock-only-migration/04-aws-rollout.md`.

### 1c. Entorno local de prueba (listo)
- Docker: Postgres (pgvector) + Redis — `docker compose up -d postgres redis`.
- `apps/server/.env` en modo Bedrock-only (validado) + keys de Notion (movidas desde `./.env` raíz).
- Migraciones 0001→0008 aplicadas con `bun run apps/server/scripts/migrate.ts`.
- **Nota**: `BETTER_AUTH_SECRET` y `SECRET_BOX_KEY` locales fueron generados para el test —
  **NO son los de prod** (prod ya tiene los suyos en SSM, ver §3).

---

## 2. Estado real de AWS (verificado en vivo 2026-07-05)

| Recurso | Estado |
|---|---|
| EC2 `i-027491d6c98df7dfc` (`noeticai-prod`, t4g.medium) | ⏸️ **stopped** |
| Elastic IP `100.50.81.133` (`eipassoc-0521ac7c829ad1e11`) | atada a la instancia (persiste al reiniciar) |
| EBS `vol-04d7705f7396e96b3` (30 GB gp3) | in-use |
| S3 `noeticai-docs-prod` | existe, **vacío** |
| RDS / ECS / Lambda / Route53 | ❌ ninguno |
| Bedrock | Nova Pro/Lite/Micro (inference profiles `us.*`) + Titan v2 — habilitados |

**IAM:**
- `noeticai-ec2-role` — ✅ existe. Adjunta: `noeticai-ec2-policy`, `CloudWatchAgentServerPolicy`, `AmazonSSMManagedInstanceCore`.
- `noeticai-github-deploy` (rol OIDC que asume `deploy.yml`) — ⚠️ **cero permisos** → su `ssm send-command` falla hoy. Fix provisto en `infra/iam/noeticai-github-deploy-policy.json`.
- `noeticai-bootstrap` (usuario) — el que usa el MCP/CLI. Retirar del uso operativo post-launch.

**Costo:** gasto real del mes ~**$0** (créditos/free-tier). Idle teórico ~$6/mes (EIP ~$3.6 + EBS ~$2.4).
No hace falta apagar nada — la EC2 (el costo real) ya está off.

---

## 3. Secrets en AWS (SSM Parameter Store)

**Ya existen** params bajo `/noeticai/prod/` (alguien los cargó en un setup previo):
`NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET`, `NOTION_OAUTH_REDIRECT_URI`, `BETTER_AUTH_SECRET`,
`BETTER_AUTH_URL`, `SECRET_BOX_KEY`, `WEB_URL`, `DATABASE_URL`, `REDIS_URL`, `PORT`,
`GHCR_OWNER`, `GHCR_RO_TOKEN`, los 4 `NOETICAI_BEDROCK_*_ID`, `NOETICAI_HEALTH_SKIP_BEDROCK`,
y `NOETICAI_AI_BACKEND` ⚠️ (**stale** — borrar, ya no existe en el código).

Pendientes sobre secrets:
- [ ] **Borrar `/noeticai/prod/NOETICAI_AI_BACKEND`** (obsoleto tras la migración Bedrock-only).
- [ ] **Verificar valores dependientes del dominio de prod**: `BETTER_AUTH_URL`, `WEB_URL`,
  `NOTION_OAUTH_REDIRECT_URI` deben apuntar al dominio real (hoy pueden ser placeholders).
- [ ] **Puente SSM → app**: el `docker-compose.prod.yml` consume un archivo `.env.server`
  (`env_file`), NO lee SSM en runtime. El deploy debe hidratar ese archivo:
  `aws ssm get-parameters-by-path --path /noeticai/prod/ --recursive --with-decryption` → `.env.server`.
- [ ] Confirmar que los model IDs en SSM sean los inference profiles `us.amazon.nova-*` (los que se validaron).

> El MCP de AWS es **solo-lectura** (no escribe SSM/Secrets Manager). Cualquier cambio de params
> se hace por AWS CLI con el profile `noeticai` (write verificado OK).

---

## 4. Qué falta para el launch de 1.0

### 4a. Integración de código (rápido)
- [ ] **Mergear ambas ramas** a `dev` (o entre sí). Conflictos conocidos (triviales):
  - `packages/ai/src/index.ts` — bloque de exports (A quitó ollama, B agregó cost).
  - `docs/pipelines/.../02-development-backend.md` — add/add, concatenar.
  - `apps/server/src/syllabus/job.ts` auto-mergea limpio.
- [ ] Abrir PRs hacia `dev` (o una rama de integración `feat/prod-launch`).
- [ ] Ejecutar la suite con **`bun test --isolate`** (sin `--isolate` hay polución cross-file
  pre-existente en `dev`). Fallos pre-existentes conocidos: 3 en el router de `connections` (Notion),
  **no** relacionados con la migración.

### 4b. Rollout de infra (acciones de operador — ver `04-aws-rollout.md`)
- [ ] Aplicar el fix IAM del rol `noeticai-github-deploy` (hoy sin permisos → deploy falla).
- [ ] **Arrancar la EC2** (`aws ec2 start-instances`). La EIP `100.50.81.133` ya persiste, no hace falta reasignarla.
- [ ] Subir `infra/` a la instancia (vía S3 + SSM session; no hay SSH) y levantar `docker-compose.prod.yml`
  (Postgres + Redis + server + Caddy). Correr migraciones al bootear (el server lo hace en `index.ts`).
- [ ] **DNS + TLS**: apuntar el dominio a `100.50.81.133`; Caddy resuelve el TLS automático.
- [ ] Resolver la discrepancia de `deploy.yml`: deploya un servicio `web` a la EC2 aunque
  web/landing van por **Vercel** — decidir cuál gana.
- [ ] **Registrar el redirect URI de Notion de prod** en notion.so/my-integrations
  (`https://<dominio-api>/api/oauth/notion/callback` + `/api/auth/callback/notion`).
- [ ] Envs de prod en **Vercel** (web/landing) apuntando al dominio del server.

### 4c. Validación en Bedrock (Etapa 4)
- [ ] **cachePoint smoke test** en los 3 tiers Nova; si algún tier da 4xx → `NOETICAI_NOVA_CACHE_DISABLED=1`.
- [ ] **Eval harness en dos pasadas** (`NOETICAI_EVAL_LIVE=1`): primera pasada informacional
  (los thresholds se calibraron contra Claude/Cohere), re-tunear, segunda pasada = gate real.
  Orden: syllabus-extraction → verdicts → gaps → citation-precision → hallucination-guard →
  cache-hit-sweep → cost-per-completion. Kill criteria: verdicts ≥0.85, citas ≥0.95,
  hallucination-guard 100% null, cache-hit ≥70%, costo <$0.005/completion (ya recalibrado a Nova Lite).
- [ ] Tramitar **aumento de quotas** de Nova Lite/Micro en us-east-1 (el fan-out de auditoría es el pico).

### 4d. Hardening (recomendado antes de carga real, no bloqueante del go-live)
- [ ] Split de `apps/worker` (BullMQ fuera del proceso HTTP) — barato con compose (2do servicio).
- [ ] Logging estructurado + métricas → CloudWatch (hoy `console.log`).
- [ ] Dashboard de costos + spend-cap por org (Fase 7g completa; `cost_events` ya existe como base).

---

## 5. Cómo retomar (cheat sheet)

```bash
# Local, para seguir probando:
docker compose up -d postgres redis
pnpm dev:server        # :8080  (bootea + migra + conecta Bedrock real via profile noeticai)
pnpm dev:web           # :3000
# smoke: curl :8080/health  → llm/embed deben dar ok

# Ver ramas del trabajo:
git log --oneline dev..feat/bedrock-only-migration     # migración (10 commits)
git log --oneline dev..feat/aws-production-rollout      # infra + rollout (5 commits, worktree)

# AWS (solo lectura vía MCP; escritura vía CLI con profile noeticai):
export AWS_PROFILE=noeticai AWS_REGION=us-east-1
aws ec2 describe-instances --instance-ids i-027491d6c98df7dfc
aws ssm get-parameters-by-path --path /noeticai/prod/ --query "Parameters[].Name"
```

Documentos relacionados:
- `docs/plans/2026-07-05-production-rollout-plan.md` — el plan de rollout original (5 etapas).
- `docs/pipelines/2026-07-05-bedrock-only-migration/` — 01-tasks, 02-development-*, 03-review, 04-aws-rollout.
