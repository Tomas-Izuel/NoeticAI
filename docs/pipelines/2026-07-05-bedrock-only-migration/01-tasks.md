# 01 — Tasks: Migración a Bedrock-only (Etapa 1 del rollout plan)

> Architect skippeado por decisión del usuario: el plan de arquitectura ya existe en
> `docs/plans/2026-07-05-production-rollout-plan.md` (Etapa 1). Este archivo es el contrato
> de tareas derivado de ese plan. Backend-engineer lo consume y loguea a `02-development-backend.md`.

## Contexto

Eliminar por completo el backend Ollama y dejar el sistema Bedrock-only, revirtiendo los
"atajos de dev" que existían por la salida ruidosa de gemma. Modelos Bedrock destino
(verificados disponibles en `us-east-1`, cuenta 445363793757):

- opus → Nova Pro `amazon.nova-pro-v1:0`
- sonnet → Nova Lite `amazon.nova-lite-v1:0`
- haiku → Nova Micro `amazon.nova-micro-v1:0`
- embed → Titan v2 `amazon.titan-embed-text-v2:0`

## Reglas de ejecución (importantes)

- **TDD**: donde haya tests (p.ej. `ai/json`), rojo→verde→refactor. Si borrás comportamiento,
  actualizá/eliminá los tests que lo cubrían.
- **Commit por task**: al cerrar cada task (con typecheck+tests verdes de lo tocado), hacé un
  commit atómico con mensaje `refactor(ai): <task>` y el footer `Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>`. Esto es un pedido explícito del usuario (difiere del pipe normal que commitea al final).
- **NO tocar** `apps/server/src/syllabus/storage.ts`, `bibliography/storage.ts`,
  `apps/server/src/index.ts` (CORS), `packages/ai/src/bedrock.ts`, `packages/ai/src/budget.ts`:
  esos son del track AWS rollout (agente independiente, worktree separado). Evitá colisión.

## Tasks

### T1 — Eliminar el cliente Ollama del paquete AI
- Borrar `packages/ai/src/ollama.ts`.
- `packages/ai/src/index.ts`: quitar el export `createOllamaLlm, createOllamaEmbed, OllamaConfig`.
- `apps/server/src/ai/index.ts`: eliminar el ternario y el `ollamaCfg`; siempre
  `createLlm({opusId, sonnetId, haikuId})` + `createEmbed({defaultModelId})`. Ajustar el log `[ai]`.
- Verificar que nada más importe de `./ollama`.

### T2 — Limpiar env + health del selector de backend
- `apps/server/src/env.ts`: eliminar `NOETICAI_AI_BACKEND`, `OLLAMA_BASE_URL`,
  `NOETICAI_OLLAMA_LLM_MODEL`, `NOETICAI_OLLAMA_EMBED_MODEL`. Actualizar el comentario de
  `NOETICAI_HEALTH_SKIP_BEDROCK` (ya no hay "whichever backend"). Fijar defaults de los 4 model IDs.
- `apps/server/src/health.ts`: `backend` pasa a literal `"bedrock"` (o quitar el campo union).
- `.env.example`: eliminar el bloque Ollama y `NOETICAI_AI_BACKEND`; dejar los 4 model IDs de arriba.

### T3 — Parser JSON estricto (revertir leniencia de gemma)
- `apps/server/src/ai/json.ts`: quitar `trySalvageTruncatedJson`, `computeClosingBrackets` y el
  fallback regex de bloque `{…}/[…]`. Dejar: trim + strip de fences ```` ```json ```` + `JSON.parse`
  directo + `schema.parse` + el reporte de error zod (head/tail). Que falle ruidoso ante drift.
- Actualizar `apps/server/src/ai/json.test.ts` (o donde estén): eliminar los tests de salvage/
  truncamiento; mantener/ajustar los de parse directo, fences y error de schema.

### T4 — Bajar maxTokens de extracción de syllabus
- `apps/server/src/syllabus/job.ts`: `maxTokens: 32768 → 8192`. Actualizar el comentario.
- **Mantener** el system prompt en inglés (`syllabus/prompt.ts`): es robusto cross-model, no es deuda.

### T5 — Fijar el similarity floor de retrieval
- `apps/server/src/completion/retrieve.ts`: `SIMILARITY_FLOOR = 0.55` constante. Quitar la rama
  `env.NOETICAI_AI_BACKEND === "ollama"` y el import de `env` si queda huérfano.

### T6 — Thresholds de auditoría siempre en prod
- `apps/server/src/audit/router.ts`: eliminar `DEV_OLLAMA_THRESHOLDS` y `thresholdsForBackend()`;
  usar `DEFAULT_THRESHOLDS` directo. En `models_json` (≈líneas 117–119) registrar siempre el
  ID de Nova Micro (`env.NOETICAI_BEDROCK_HAIKU_ID`), sin rama ollama.

### T7 — Evals con gates siempre activos
- En `apps/server/__eval__/*.test.ts`: eliminar los branches `env.NOETICAI_AI_BACKEND === "ollama"`
  que skipean o suavizan los gates (syllabus-extraction, verdicts, gaps, citation-precision,
  hallucination-guard, cache-hit-sweep, cost-per-completion). Los gates quedan activos cuando
  `NOETICAI_EVAL_LIVE=1`. Ajustar comentarios que mencionen Ollama. NO cambiar los umbrales.

## Definition of done
- `grep -rin "ollama" apps packages` → solo referencias históricas en docs, cero en código.
- `pnpm typecheck` limpio en todo el workspace.
- `bun test` (server + packages/ai) verde.
- Un commit atómico por task (7 commits) en `feat/bedrock-only-migration`.
- `02-development-backend.md` autocontenible (tasks, archivos, decisiones, cómo correr tests, follow-ups).
