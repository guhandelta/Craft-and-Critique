import type { BoardRole } from "./permissions";

export const PRESENCE_THROTTLE_MS = 60;
export const SERVER_PRESENCE_MIN_INTERVAL_MS = 30;
export const PRESENCE_TTL_MS = 15_000;

export type PresenceEntry = {
  clientId: string;
  userId: string;
  userName: string;
  role: BoardRole;
  x: number;
  y: number;
  selectedInstanceId: string | null;
  selectedTarget: string | null;
  updatedAt: number;
  expiresAt: number;
};

export function createPresenceEntry(
  params: Omit<PresenceEntry, "updatedAt" | "expiresAt">,
  now: number,
  ttlMs = PRESENCE_TTL_MS,
): PresenceEntry {
  return {
    ...params,
    updatedAt: now,
    expiresAt: now + ttlMs,
  };
}

export function shouldThrottlePresence(
  lastSentAt: number,
  now: number,
  selectionChanged: boolean,
  minIntervalMs = PRESENCE_THROTTLE_MS,
): boolean {
  if (selectionChanged || lastSentAt <= 0) return false;
  return now - lastSentAt < minIntervalMs;
}

export function pruneExpiredPresence(
  entries: Record<string, PresenceEntry>,
  now: number,
): {
  active: Record<string, PresenceEntry>;
  expiredClientIds: string[];
  nextExpiryAt: number | null;
} {
  const active: Record<string, PresenceEntry> = {};
  const expiredClientIds: string[] = [];
  let nextExpiryAt: number | null = null;
  for (const [clientId, entry] of Object.entries(entries)) {
    if (entry.expiresAt <= now) {
      expiredClientIds.push(clientId);
    } else {
      active[clientId] = entry;
      if (nextExpiryAt === null || entry.expiresAt < nextExpiryAt) {
        nextExpiryAt = entry.expiresAt;
      }
    }
  }
  return { active, expiredClientIds, nextExpiryAt };
}

export function upsertPresence(
  entries: Record<string, PresenceEntry>,
  entry: PresenceEntry,
): Record<string, PresenceEntry> {
  return { ...entries, [entry.clientId]: entry };
}

export function removePresence(
  entries: Record<string, PresenceEntry>,
  clientId: string,
): Record<string, PresenceEntry> {
  if (!(clientId in entries)) return entries;
  const next = { ...entries };
  delete next[clientId];
  return next;
}
