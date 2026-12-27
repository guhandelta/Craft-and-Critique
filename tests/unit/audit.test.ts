import { describe, expect, it } from "vitest";
import {
  AUDIT_ACTIONS,
  createAuditEntry,
  isAuditAction,
  isAuditEntry,
} from "../../src/lib/audit";

describe("audit records", () => {
  it("validates audit actions and entries", () => {
    for (const action of AUDIT_ACTIONS) expect(isAuditAction(action)).toBe(true);
    expect(isAuditAction("unknown")).toBe(false);
    expect(isAuditAction(42)).toBe(false);

    const entry = createAuditEntry({
      id: "a1",
      action: "package.published",
      actorId: "user-ada",
      actorName: "Ada Lovelace",
      target: "@craft/welcome-card@1.0.0",
      detail: "Approved",
      createdAt: 1000,
    });
    expect(isAuditEntry(entry)).toBe(true);
    expect(isAuditEntry(null)).toBe(false);
    expect(isAuditEntry([])).toBe(false);
    expect(isAuditEntry({ ...entry, action: "bad" })).toBe(false);
    expect(isAuditEntry({ ...entry, createdAt: -1 })).toBe(false);

    const auto = createAuditEntry({
      action: "board.deleted",
      actorId: "user-ada",
      actorName: "Ada Lovelace",
      target: "b1",
      detail: "x".repeat(600),
    });
    expect(auto.id.length).toBeGreaterThan(0);
    expect(auto.detail).toHaveLength(500);
  });
});
