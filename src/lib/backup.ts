import { isAuditEntry, type AuditEntry } from "./audit";
import { isBoard, type Board } from "./board";
import type { HistoryEntry } from "./history";

export const BACKUP_SCHEMA_VERSION = 1;

export type BoardBackup = {
  schemaVersion: typeof BACKUP_SCHEMA_VERSION;
  exportedAt: number;
  boardId: string;
  revision: number;
  board: Board;
  history: HistoryEntry[];
  auditLog: AuditEntry[];
  sha256: string;
};

function isHistoryEntry(value: unknown): value is HistoryEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.revision === "number" &&
    Number.isSafeInteger(entry.revision) &&
    entry.revision >= 0 &&
    typeof entry.actorId === "string" &&
    typeof entry.actorName === "string" &&
    typeof entry.summary === "string" &&
    typeof entry.createdAt === "number" &&
    Number.isFinite(entry.createdAt)
  );
}

export async function computeBackupChecksum(payload: Omit<BoardBackup, "sha256">): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function createBoardBackup(
  input: Omit<BoardBackup, "schemaVersion" | "sha256">,
): Promise<BoardBackup> {
  const payload: Omit<BoardBackup, "sha256"> = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: input.exportedAt,
    boardId: input.boardId,
    revision: input.revision,
    board: input.board,
    history: input.history,
    auditLog: input.auditLog,
  };
  const sha256 = await computeBackupChecksum(payload);
  return { ...payload, sha256 };
}

export async function verifyBoardBackup(
  input: unknown,
): Promise<{ ok: true; backup: BoardBackup } | { ok: false; reason: string }> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, reason: "Backup payload must be an object" };
  }
  const obj = input as Record<string, unknown>;
  if (obj.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    return { ok: false, reason: "Unsupported backup schemaVersion" };
  }
  if (
    typeof obj.exportedAt !== "number" ||
    !Number.isFinite(obj.exportedAt) ||
    typeof obj.boardId !== "string" ||
    !obj.boardId.trim() ||
    typeof obj.revision !== "number" ||
    !Number.isSafeInteger(obj.revision) ||
    obj.revision < 0 ||
    typeof obj.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(obj.sha256)
  ) {
    return { ok: false, reason: "Backup metadata is invalid" };
  }
  if (!isBoard(obj.board)) {
    return { ok: false, reason: "Backup board data failed schema validation" };
  }
  if (!Array.isArray(obj.history) || !obj.history.every(isHistoryEntry)) {
    return { ok: false, reason: "Backup history entries are invalid" };
  }
  if (!Array.isArray(obj.auditLog) || !obj.auditLog.every(isAuditEntry)) {
    return { ok: false, reason: "Backup audit entries are invalid" };
  }
  const payload: Omit<BoardBackup, "sha256"> = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: obj.exportedAt,
    boardId: obj.boardId,
    revision: obj.revision,
    board: obj.board,
    history: obj.history,
    auditLog: obj.auditLog,
  };
  const expected = await computeBackupChecksum(payload);
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ obj.sha256.charCodeAt(i);
  if (diff !== 0) {
    return { ok: false, reason: "Backup checksum mismatch (data corrupted or tampered)" };
  }
  return { ok: true, backup: { ...payload, sha256: obj.sha256 } };
}
