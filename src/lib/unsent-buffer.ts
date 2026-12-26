import { isOperation, type Operation } from "./protocol";

export const MAX_UNSENT_OPS = 100;

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function unsentBufferKey(boardId: string, userId: string): string {
  return `craft-unsent-ops-v2:${boardId}:${userId}`;
}

export function loadUnsentOps(storage: StorageLike | null, key: string): Operation[] {
  if (!storage) return [];
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return [];
  }
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isOperation).slice(-MAX_UNSENT_OPS);
  } catch {
    return [];
  }
}

export function saveUnsentOps(storage: StorageLike | null, key: string, ops: Operation[]): boolean {
  if (!storage) return false;
  try {
    if (ops.length === 0) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(ops.slice(-MAX_UNSENT_OPS)));
    }
    return true;
  } catch {
    return false;
  }
}

export function enqueueUnsentOp(storage: StorageLike | null, key: string, op: Operation): Operation[] {
  const existing = loadUnsentOps(storage, key).filter((entry) => entry.id !== op.id);
  const next = [...existing, op].slice(-MAX_UNSENT_OPS);
  saveUnsentOps(storage, key, next);
  return next;
}

export function removeUnsentOp(storage: StorageLike | null, key: string, opId: string): Operation[] {
  const next = loadUnsentOps(storage, key).filter((entry) => entry.id !== opId);
  saveUnsentOps(storage, key, next);
  return next;
}

export function clearUnsentOps(storage: StorageLike | null, key: string): void {
  saveUnsentOps(storage, key, []);
}
