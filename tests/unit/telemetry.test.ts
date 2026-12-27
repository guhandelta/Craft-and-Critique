import { describe, expect, it } from "vitest";
import {
  checkRateLimit,
  createInitialMetrics,
  recordReconnect,
} from "../../src/lib/telemetry";

describe("room telemetry and rate limiting", () => {
  it("initializes zeroed room metrics", () => {
    expect(createInitialMetrics()).toMatchObject({
      failedWrites: 0,
      roomErrors: 0,
      rateLimitHits: 0,
      conflicts: 0,
      reconnects: 0,
      activeSockets: 0,
      totalOps: 0,
      lastErrorCode: null,
      lastErrorAt: null,
    });
  });

  it("enforces sliding-window rate limits", () => {
    expect(checkRateLimit([], 1000).allowed).toBe(true);
    const first = checkRateLimit([100, 200], 1000, 3, 5000);
    expect(first.allowed).toBe(true);
    expect(first.nextTimestamps).toEqual([100, 200, 1000]);

    const blocked = checkRateLimit([100, 200, 300], 1000, 3, 5000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBe(4100);

    // Old timestamps expire cleanly.
    const expired = checkRateLimit([100, 200, 300], 6000, 3, 5000);
    expect(expired.allowed).toBe(true);
    expect(expired.nextTimestamps).toEqual([6000]);
  });

  it("detects reconnect loops", () => {
    expect(recordReconnect([], 1000).loopDetected).toBe(false);
    expect(recordReconnect([100, 200], 1000, 3, 5000).loopDetected).toBe(true);
    expect(recordReconnect([100, 200], 8000, 3, 5000).loopDetected).toBe(false);
  });
});
