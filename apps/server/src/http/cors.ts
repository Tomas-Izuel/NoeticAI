import { env } from "../env";

/**
 * AWS rollout — CORS hardening (docs/plans/2026-07-05-production-rollout-plan.md,
 * Etapa 3, "bloqueante"). Removes the hardcoded localhost:5173 origin in
 * production; keeps it for local dev (landing runs on 5173, web on 3000 via
 * env.WEB_URL).
 *
 * Extra production origins (e.g. a marketing/landing domain) are read from
 * NOETICAI_ALLOWED_ORIGINS, a comma-separated list. This env var is
 * intentionally NOT added to apps/server/src/env.ts's zod schema — that file
 * is owned by the parallel Bedrock-only migration branch for this rollout.
 * Read it defensively here instead; documented in
 * docs/pipelines/2026-07-05-bedrock-only-migration/04-aws-rollout.md.
 *
 * "Production" is detected via NODE_ENV=production, which the server's
 * Dockerfile already sets unconditionally at the runtime stage
 * (apps/server/Dockerfile: `ENV NODE_ENV=production`) — no extra deploy-time
 * configuration needed.
 */
export function resolveAllowedOrigins(opts?: {
  webUrl?: string;
  isProduction?: boolean;
  extraOriginsCsv?: string;
}): string[] {
  const webUrl = opts?.webUrl ?? env.WEB_URL;
  const isProduction = opts?.isProduction ?? process.env.NODE_ENV === "production";
  const extraCsv = opts?.extraOriginsCsv ?? process.env.NOETICAI_ALLOWED_ORIGINS ?? "";

  const extra = extraCsv
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const origins = new Set<string>([webUrl, ...extra]);

  if (!isProduction) {
    // Landing (apps/landing) runs on 5173 in local dev.
    origins.add("http://localhost:5173");
  }

  return Array.from(origins);
}
