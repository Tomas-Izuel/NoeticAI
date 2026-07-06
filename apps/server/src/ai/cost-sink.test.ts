/**
 * Unit tests for apps/server/src/ai/cost-sink.ts (AWS rollout — cost tracking).
 *
 * This module's only job is a side effect: importing it registers a
 * @noeticai/ai usage sink that inserts a row into cost_events via ../db's
 * pool. Both @noeticai/ai (setUsageSink) and ../db (pool) are mocked so this
 * test never touches a real DB.
 */
import { describe, test, expect, mock, beforeEach } from "bun:test";

let registeredSink: ((event: unknown) => void | Promise<void>) | null = null;
const setUsageSink = mock((fn: ((event: unknown) => void | Promise<void>) | null) => {
  registeredSink = fn;
});

mock.module("@noeticai/ai", () => ({ setUsageSink }));

const query = mock(async (_text: string, _params?: unknown[]) => ({ rows: [] }));
mock.module("../db", () => ({ pool: { query } }));

beforeEach(() => {
  query.mockClear();
});

// Side-effect import — registers the sink.
await import("./cost-sink");

describe("cost-sink", () => {
  test("registers a sink with @noeticai/ai on import", () => {
    expect(setUsageSink).toHaveBeenCalledTimes(1);
    expect(registeredSink).not.toBeNull();
  });

  test("inserts a cost_events row with the estimated cost on a usage event", async () => {
    await registeredSink!({
      tier: "sonnet",
      modelId: "amazon.nova-lite-v1:0",
      usage: { inputTokens: 1000, outputTokens: 500, cacheReadInputTokens: 0, cacheWriteInputTokens: 0 },
      userId: "user-1",
      subjectId: "subj-1",
      timestamp: new Date("2026-07-05T00:00:00Z"),
    });

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toContain("INSERT INTO cost_events");
    expect(params).toBeDefined();
    // id, userId, subjectId, tier, modelId, inputTokens, outputTokens, cacheRead, cacheWrite, costUsd, createdAt
    expect(params).toContain("user-1");
    expect(params).toContain("subj-1");
    expect(params).toContain("sonnet");
    expect(params).toContain("amazon.nova-lite-v1:0");
    expect(params).toContain(1000);
    expect(params).toContain(500);
  });

  test("defaults undefined userId/subjectId to null (FK columns are nullable)", async () => {
    await registeredSink!({
      tier: "haiku",
      modelId: "amazon.nova-micro-v1:0",
      usage: { inputTokens: 10, outputTokens: 5 },
      timestamp: new Date(),
    });
    const params = query.mock.calls[0]![1] as unknown[];
    expect(params).toContain(null);
  });
});
