/**
 * Unit tests for packages/ai/src/budget.ts (AWS rollout — cost tracking).
 *
 * budget.ts stays free of any DB dependency (packages/ai has none today);
 * instead it exposes a pluggable "usage sink" that apps/server registers at
 * boot (see apps/server/src/ai/cost-sink.ts) to persist cost_events rows.
 * When no sink is registered, recordUsage falls back to the original
 * console.log stub — so existing callers (completion/job.ts) keep working
 * even before the server wires anything up.
 */
import { describe, test, expect, beforeEach, afterEach, mock, spyOn } from "bun:test";
import { recordUsage, setUsageSink, type CostEvent } from "./budget";

describe("recordUsage", () => {
  afterEach(() => {
    setUsageSink(null);
  });

  test("falls back to console.log when no sink is registered", () => {
    const logSpy = spyOn(console, "log").mockImplementation(() => {});
    recordUsage({
      tier: "sonnet",
      modelId: "amazon.nova-lite-v1:0",
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy.mock.calls[0]![0]).toContain("amazon.nova-lite-v1:0");
    logSpy.mockRestore();
  });

  test("invokes the registered sink with a fully-formed CostEvent instead of logging", () => {
    const sink = mock((_event: CostEvent) => {});
    setUsageSink(sink);
    const logSpy = spyOn(console, "log").mockImplementation(() => {});

    recordUsage({
      tier: "opus",
      modelId: "amazon.nova-pro-v1:0",
      usage: { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 20, cacheWriteInputTokens: 0 },
      userId: "user-1",
      subjectId: "subj-1",
    });

    expect(logSpy).not.toHaveBeenCalled();
    expect(sink).toHaveBeenCalledTimes(1);
    const event = sink.mock.calls[0]![0];
    expect(event.tier).toBe("opus");
    expect(event.modelId).toBe("amazon.nova-pro-v1:0");
    expect(event.usage.inputTokens).toBe(100);
    expect(event.usage.outputTokens).toBe(50);
    expect(event.usage.cacheReadInputTokens).toBe(20);
    expect(event.userId).toBe("user-1");
    expect(event.subjectId).toBe("subj-1");
    expect(event.timestamp).toBeInstanceOf(Date);

    logSpy.mockRestore();
  });

  test("userId/subjectId are optional", () => {
    const sink = mock((_event: CostEvent) => {});
    setUsageSink(sink);
    recordUsage({ tier: "haiku", modelId: "amazon.nova-micro-v1:0", usage: { inputTokens: 1, outputTokens: 1 } });
    const event = sink.mock.calls[0]![0];
    expect(event.userId).toBeUndefined();
    expect(event.subjectId).toBeUndefined();
  });

  test("a throwing sink does not propagate to the caller (best-effort — cost tracking must never break a completion)", async () => {
    const sink = mock(() => {
      throw new Error("db down");
    });
    setUsageSink(sink);
    const errSpy = spyOn(console, "error").mockImplementation(() => {});

    expect(() =>
      recordUsage({ tier: "sonnet", modelId: "amazon.nova-lite-v1:0", usage: { inputTokens: 1, outputTokens: 1 } }),
    ).not.toThrow();

    // Allow the microtask from the rejected/caught promise to flush.
    await Promise.resolve();
    await Promise.resolve();
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  test("setUsageSink(null) reverts to the console.log fallback", () => {
    setUsageSink(mock(() => {}));
    setUsageSink(null);
    const logSpy = spyOn(console, "log").mockImplementation(() => {});
    recordUsage({ tier: "sonnet", modelId: "m", usage: { inputTokens: 1, outputTokens: 1 } });
    expect(logSpy).toHaveBeenCalledTimes(1);
    logSpy.mockRestore();
  });
});
