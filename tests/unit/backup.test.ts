import { describe, expect, it } from "vitest";
import { createAuditEntry } from "../../src/lib/audit";
import {
  BACKUP_SCHEMA_VERSION,
  createBoardBackup,
  verifyBoardBackup,
} from "../../src/lib/backup";
import { createInitialBoard } from "../../src/lib/board";

describe("board backup export and verification", () => {
  it("creates and verifies checksummed backups", async () => {
    const backup = await createBoardBackup({
      exportedAt: 1000,
      boardId: "b1",
      revision: 3,
      board: createInitialBoard("b1"),
      history: [{ revision: 0, actorId: "sys", actorName: "System", summary: "Init", createdAt: 100 }],
      auditLog: [
        createAuditEntry({
          id: "a1",
          action: "board.restored",
          actorId: "u1",
          actorName: "Ada",
          target: "b1",
          detail: "ok",
          createdAt: 200,
        }),
      ],
    });
    expect(backup.schemaVersion).toBe(BACKUP_SCHEMA_VERSION);
    expect(backup.sha256).toMatch(/^[0-9a-f]{64}$/);
    const verified = await verifyBoardBackup(backup);
    expect(verified.ok).toBe(true);
  });

  it("rejects tampered, corrupt, or invalid backup payloads", async () => {
    const backup = await createBoardBackup({
      exportedAt: 1000,
      boardId: "b1",
      revision: 1,
      board: createInitialBoard("b1"),
      history: [],
      auditLog: [],
    });

    expect((await verifyBoardBackup(null)).ok).toBe(false);
    expect((await verifyBoardBackup({ ...backup, schemaVersion: 9 })).ok).toBe(false);
    expect((await verifyBoardBackup({ ...backup, sha256: "short" })).ok).toBe(false);
    expect((await verifyBoardBackup({ ...backup, board: {} })).ok).toBe(false);
    expect((await verifyBoardBackup({ ...backup, history: [null] })).ok).toBe(false);
    expect((await verifyBoardBackup({ ...backup, history: [{}] })).ok).toBe(false);
    expect((await verifyBoardBackup({ ...backup, auditLog: [{}] })).ok).toBe(false);
    expect((await verifyBoardBackup({ ...backup, revision: 99 })).ok).toBe(false);
  });
});
