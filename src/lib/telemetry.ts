export const RATE_LIMIT_MAX_OPS = 60;
export const RATE_LIMIT_WINDOW_MS = 10_000;
export const RECONNECT_LOOP_THRESHOLD = 5;
export const RECONNECT_LOOP_WINDOW_MS = 15_000;

export type RoomMetrics = {
  failedWrites: number;
  roomErrors: number;
  rateLimitHits: number;
  conflicts: number;
  reconnects: number;
  activeSockets: number;
  totalOps: number;
  lastErrorCode: string | null;
  lastErrorAt: number | null;
};

export function createInitialMetrics(): RoomMetrics {
  return {
    failedWrites: 0,
    roomErrors: 0,
    rateLimitHits: 0,
    conflicts: 0,
    reconnects: 0,
    activeSockets: 0,
    totalOps: 0,
    lastErrorCode: null,
    lastErrorAt: null,
  };
}

export function checkRateLimit(
  timestamps: readonly number[],
  nowMs: number,
  maxOps = RATE_LIMIT_MAX_OPS,
  windowMs = RATE_LIMIT_WINDOW_MS,
): { allowed: boolean; nextTimestamps: number[]; retryAfterMs: number } {
  const cutoff = nowMs - windowMs;
  const recent = timestamps.filter((ts) => ts > cutoff);
  if (recent.length >= maxOps) {
    const oldest = recent[0];
    return {
      allowed: false,
      nextTimestamps: recent,
      retryAfterMs: Math.max(1, oldest + windowMs - nowMs),
    };
  }
  return {
    allowed: true,
    nextTimestamps: [...recent, nowMs],
    retryAfterMs: 0,
  };
}

export function recordReconnect(
  timestamps: readonly number[],
  nowMs: number,
  threshold = RECONNECT_LOOP_THRESHOLD,
  windowMs = RECONNECT_LOOP_WINDOW_MS,
): { loopDetected: boolean; nextTimestamps: number[] } {
  const cutoff = nowMs - windowMs;
  const nextTimestamps = [...timestamps.filter((ts) => ts > cutoff), nowMs];
  return {
    loopDetected: nextTimestamps.length >= threshold,
    nextTimestamps,
  };
}
