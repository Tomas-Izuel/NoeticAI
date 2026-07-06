/**
 * Unit tests for resolveAllowedOrigins (AWS rollout — CORS hardening).
 *
 * Requirement (docs/plans/2026-07-05-production-rollout-plan.md, Etapa 3):
 * remove localhost:* in production; drive allowed origins from env. This is
 * a pure function so index.ts's cors() middleware config is testable without
 * booting the whole Hono app.
 */
import { describe, test, expect } from "bun:test";
import { resolveAllowedOrigins } from "./cors";

describe("resolveAllowedOrigins", () => {
  test("non-production: includes WEB_URL and the landing dev origin (5173)", () => {
    const origins = resolveAllowedOrigins({
      webUrl: "http://localhost:3000",
      isProduction: false,
    });
    expect(origins).toContain("http://localhost:3000");
    expect(origins).toContain("http://localhost:5173");
  });

  test("production: excludes localhost entirely when no extra origins given", () => {
    const origins = resolveAllowedOrigins({
      webUrl: "https://app.noeticai.me",
      isProduction: true,
    });
    expect(origins).toEqual(["https://app.noeticai.me"]);
    expect(origins.some((o) => o.includes("localhost"))).toBe(false);
  });

  test("production: includes extra origins from a comma-separated csv, still no localhost", () => {
    const origins = resolveAllowedOrigins({
      webUrl: "https://app.noeticai.me",
      isProduction: true,
      extraOriginsCsv: "https://landing.noeticai.me, https://noeticai.me",
    });
    expect(origins).toEqual([
      "https://app.noeticai.me",
      "https://landing.noeticai.me",
      "https://noeticai.me",
    ]);
  });

  test("dedupes origins", () => {
    const origins = resolveAllowedOrigins({
      webUrl: "https://app.noeticai.me",
      isProduction: true,
      extraOriginsCsv: "https://app.noeticai.me",
    });
    expect(origins).toEqual(["https://app.noeticai.me"]);
  });

  test("ignores blank entries in the csv", () => {
    const origins = resolveAllowedOrigins({
      webUrl: "https://app.noeticai.me",
      isProduction: true,
      extraOriginsCsv: "  ,  ,https://landing.noeticai.me,",
    });
    expect(origins).toEqual(["https://app.noeticai.me", "https://landing.noeticai.me"]);
  });
});
