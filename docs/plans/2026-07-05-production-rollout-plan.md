# NoeticAI — Plan de salida a producción

Fecha: 2026-07-05
Estado: propuesto
Cuenta AWS: `445363793757` · Región: `us-east-1` · Usuario actual: `noeticai-bootstrap` (bootstrap — reemplazar por rol de servicio)

## Contexto

El producto está funcionalmente completo (Fases 1–6 del roadmap) pero corre íntegramente
sobre Ollama local. Los créditos AWS ya están activos y Bedrock tiene disponibles en
`us-east-1` los cuatro modelos que el código espera:

| Tier en código | Modelo Bedrock | ID |
|---|---|---|
| `llm.opus` (extracción syllabus) | Nova Pro | `amazon.nova-pro-v1:0` (preferir perfil `us.amazon.nova-pro-v1:0` si `list-inference-profiles` lo confirma) |
| `llm.sonnet` (completion fundamentado) | Nova Lite | `amazon.nova-lite-v1:0` |
| `llm.haiku` (verdicts de auditoría) | Nova Micro | `amazon.nova-micro-v1:0` |
| `embed` | Titan Text Embeddings V2 | `amazon.titan-embed-text-v2:0` |

Infra existente: EC2 `i-027491d6c98df7dfc` (`noeticai-prod`, t4g.medium, **stopped**, sin
Elastic IP), bucket S3 `noeticai-docs-prod`. No hay RDS, ECS, Route53 ni Lambdas.
Web + landing ya deployan a Vercel. La DB de dev fue eliminada — producción arranca
con migraciones desde cero (no hay re-embed que ejecutar).

Decisiones ya tomadas por el usuario: **limpieza completa** de los atajos de Ollama,
**DB nueva** desde migraciones, **Bedrock activo** para verificar end-to-end.

---

## Etapa 1 — Migración de código: Bedrock-only (~1 día)

Eliminar el backend Ollama y revertir los atajos de dev que existían por gemma.

### 1a. Switch de backend

- `packages/ai/src/ollama.ts` — **eliminar** (135 líneas).
- `packages/ai/src/index.ts` — quitar el export de `createOllamaLlm/createOllamaEmbed`.
- `apps/server/src/ai/index.ts` — quitar el ternario; siempre `createLlm(...)` + `createEmbed(...)`.
- `apps/server/src/env.ts` — eliminar `NOETICAI_AI_BACKEND`, `OLLAMA_BASE_URL`,
  `NOETICAI_OLLAMA_LLM_MODEL`, `NOETICAI_OLLAMA_EMBED_MODEL`. `AWS_REGION` ya es requerido;
  claves opcionales (instance role en prod).
- `apps/server/src/health.ts` — tipo `backend` queda `"bedrock"` literal (o se elimina el campo).
- `.env.example` — limpiar bloque Ollama; fijar los 4 model IDs de arriba.

### 1b. Reversión de atajos de dev (limpieza completa)

- `apps/server/src/ai/json.ts` — quitar `trySalvageTruncatedJson` y el fallback regex de
  bloque `{…}`. Mantener solo: strip de fences + `JSON.parse` estricto + reporte de errores
  zod. Que falle ruidoso: la leniencia enmascara drift de contrato de prompt.
- `apps/server/src/syllabus/job.ts` — `maxTokens: 32768 → 8192` (presupuesto de costos
  asume ~2K out por syllabus).
- `apps/server/src/completion/retrieve.ts` — `SIMILARITY_FLOOR = 0.55` constante; quitar
  import de `env`.
- `apps/server/src/audit/router.ts` — eliminar `DEV_OLLAMA_THRESHOLDS` y
  `thresholdsForBackend()`; usar `DEFAULT_THRESHOLDS`. `models_json` registra siempre el
  ID de Nova Micro (líneas 117–119).
- `apps/server/src/syllabus/prompt.ts` — **mantener** el system prompt en inglés (keys
  literales + valores en español); es robusto cross-model y no es deuda.
- Evals (`apps/server/__eval__/*.test.ts`) — quitar los branches `backend === "ollama"`
  (skip/soft-gates); los gates quedan siempre activos bajo `NOETICAI_EVAL_LIVE=1`.

Verificación de etapa: `pnpm typecheck` + `bun test` en server y packages/ai +
`grep -ri ollama` devuelve solo menciones históricas en prod-changes.md.

---

## Etapa 2 — Infraestructura AWS (~1–2 días)

### 2a. IAM (primero)

- Crear rol `noeticai-server` con política mínima: `bedrock:InvokeModel` sobre los 4
  model IDs (+ perfiles de inferencia `us.*`), `s3:GetObject/PutObject/DeleteObject` sobre
  `noeticai-docs-prod/*`. Asociarlo a la EC2 como instance profile → sin claves en el `.env`
  del servidor (el código ya soporta credenciales opcionales, `env.ts:32-36`).
- Retirar `noeticai-bootstrap` del uso operativo.

### 2b. Compute + datos

Recomendación para la beta: **docker-compose en la EC2 existente** — Postgres
(`pgvector/pgvector:pg16`) + Redis 7 + server Bun detrás de Caddy (TLS automático).
La t4g.medium (4 GB) alcanza para beta; el camino de upgrade es RDS `db.t4g.micro`
cuando haya usuarios reales (el DATABASE_URL es lo único que cambia).

- Arrancar la EC2 y **asignar Elastic IP** (hoy la IP pública se pierde en cada stop/start).
- Backups: `pg_dump` diario a `noeticai-docs-prod/backups/` (cron en la instancia).
- DNS: zona en Route53 (no existe) o el proveedor actual del dominio → A record a la
  Elastic IP; TLS por Caddy.

### 2c. Storage de PDFs (código + infra)

- `apps/server/src/syllabus/storage.ts` y `apps/server/src/bibliography/storage.ts`:
  swap de filesystem local a S3 (`noeticai-docs-prod`, prefijos `syllabuses/` y `sources/`).
  `storeSyllabusPdf` es el único call site del lado syllabus. `syllabus/job.ts:113-114`
  lee con `readFile(absolutePath)` — pasa a `GetObject`.

### 2d. Cuotas

- Pedir aumento (~5×) de "on-demand inference requests/min" y "tokens/min" para
  **Nova Lite** y **Nova Micro** en us-east-1 (el fan-out de auditoría es el pico:
  80 conceptos × ~20 candidatos). Nova Pro queda con default.

---

## Etapa 3 — Hardening mínimo para prod (~1–2 días)

Del punch list, lo que es bloqueante vs. diferible:

**Bloqueante:**
- **CORS** (`apps/server/src/index.ts`): quitar `localhost:*`; solo hostnames de prod.
- **Env de prod**: `BETTER_AUTH_URL`, `WEB_URL`, redirect URIs de Notion/Google OAuth
  apuntando al dominio real (registrar en las consolas de Notion y Google).
- **Smoke de cachePoint Nova**: llamada Converse con `cachePoint` a los 3 tiers; si algún
  tier da 4xx → `NOETICAI_NOVA_CACHE_DISABLED=1` + stripper defensivo en
  `packages/ai/src/bedrock.ts`. El wiring real de `cachePoints` (hoy stub) se hace acá.

**Recomendado antes de carga real, no bloqueante del go-live:**
- Split `apps/worker` (BullMQ fuera del proceso HTTP). Con compose es barato: mismo
  código, segundo servicio con entrypoint de workers.
- `budget.ts` → tabla `cost_events` (versión mínima: insert por llamada; dashboard después).

**Diferible (post-launch):**
- Logging estructurado + métricas (pino → CloudWatch).
- Dashboard de costos y spend-cap por org (Fase 7g completa).

---

## Etapa 4 — Validación en Bedrock (~1 día)

1. DB nueva: `pnpm --filter @noeticai/db drizzle:migrate` contra el Postgres de prod.
2. Smoke e2e local apuntando a Bedrock real: signup → conectar Notion → syllabus →
   ingest → audit → completion con citas.
3. Eval harness (`NOETICAI_EVAL_LIVE=1`, orden: syllabus-extraction → verdicts → gaps →
   citation-precision → hallucination-guard → cache-hit-sweep → cost-per-completion).
   **Primera corrida = informacional** (calibración era contra Claude/Cohere; ver
   prod-changes.md §2): capturar deltas, re-tunear thresholds, segunda corrida = gate real.
   - Kill criteria a sostener: verdicts ≥ 0.85, citation ≥ 0.95, hallucination-guard 100%
     null, cache-hit ≥ 70%, costo < $0.05/completion.
4. Vigilar el punto frágil conocido: `parseLlmJson` ahora estricto — si Nova envuelve el
   JSON en prosa, se corrige el prompt, no se re-agrega leniencia.

---

## Etapa 5 — Deploy + go-live (~1 día)

- GH Actions: build de imagen del server → deploy a la EC2 (ya hay CI/CD para Vercel).
- Variables de prod en Vercel (`VITE_API_URL` → dominio del server).
- Alarmas CloudWatch básicas: CPU/memoria EC2, 5xx del server, throttling de Bedrock.
- Checklist final: ir tachando ítems de `prod-changes.md` a medida que se verifican.

## Secuencia y dependencias

```
Etapa 1 (código Bedrock-only)  ──┐
Etapa 2a IAM ── 2b compute/DB ───┼── Etapa 3 (hardening) ── Etapa 4 (evals) ── Etapa 5 (go-live)
        └────── 2c S3 storage ───┘
```

Total estimado: **4–6 días de trabajo**. Etapas 1 y 2 pueden ir en paralelo.

## Costos a vigilar

- EC2 t4g.medium ~$24/mes + EBS; Elastic IP gratis mientras esté asociada.
- Bedrock: el costo por auditoría domina (fan-out Nova Micro). El gate de
  < $0.05/completion es la referencia; sin `cost_events` no hay visibilidad — por eso
  la versión mínima entra en Etapa 3.
