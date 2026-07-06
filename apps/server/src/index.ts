import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { runMigrations } from "@noeticai/db";
import { env } from "./env";
import { pool } from "./db";
import { auth } from "./auth";
import { healthReport } from "./health";
import { resolveAllowedOrigins } from "./http/cors";
// Side-effect import: registers the Bedrock/Nova usage sink that persists
// cost_events rows (AWS rollout — packages/ai/src/budget.ts cost tracking).
import "./ai/cost-sink";
import { startWorkers } from "./queue";
import { smokeLlmRouter } from "./dev/smoke-llm";
import { ingestRouter } from "./dev/ingest";
import { retrieveRouter } from "./dev/retrieve";
import { jobsRouter } from "./jobs";
import { syllabusRouter } from "./syllabus/router";
import { auditRouter } from "./audit/router";
import { bibliographyRouter } from "./bibliography/router";
import { subjectsRouter } from "./subjects/router";
import { completionRouter } from "./completion";
import { oauthRouter } from "./oauth/router";
import { connectionsRouter } from "./connections/router";
import { ingestSubjectRouter } from "./subjects/ingest-router";

const app = new Hono();

app.use("*", logger());
app.use(
  "*",
  cors({
    // AWS rollout: localhost origins are only allowed outside production.
    // See ./http/cors.ts for the NODE_ENV / NOETICAI_ALLOWED_ORIGINS logic.
    origin: resolveAllowedOrigins(),
    credentials: true,
  }),
);

app.get("/", (c) => c.json({ name: "noeticai/server", ok: true }));

app.get("/health", async (c) => {
  const report = await healthReport();
  return c.json(report, report.status === "ok" ? 200 : 503);
});

app.on(["POST", "GET"], "/api/auth/*", (c) => auth.handler(c.req.raw));

app.get("/api/me", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "unauthenticated" }, 401);
  return c.json({ user: session.user });
});

app.route("/", smokeLlmRouter);
app.route("/", ingestRouter);
app.route("/", retrieveRouter);
app.route("/", jobsRouter);
app.route("/", syllabusRouter);
app.route("/", auditRouter);
app.route("/", bibliographyRouter);
app.route("/", subjectsRouter);
app.route("/", completionRouter);
app.route("/", oauthRouter);
app.route("/", connectionsRouter);
app.route("/", ingestSubjectRouter);

await runMigrations(pool);
startWorkers();

const port = env.PORT;

// eslint-disable-next-line no-console
console.log(`→ noeticai/server listening on http://localhost:${port}`);

export default {
  port,
  fetch: app.fetch,
};
