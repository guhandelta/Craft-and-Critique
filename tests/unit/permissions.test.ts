import { describe, expect, it } from "vitest";
import {
  BOARD_ROLES,
  canCommentOnBoard,
  canCreateShareLinks,
  canDeleteBoard,
  canEditBoard,
  canExportBoard,
  canManageMembers,
  canPerformOperation,
  canPublishPackages,
  canReadBoard,
  canViewAudit,
  canViewMetrics,
  isBoardRole,
  resolveEffectiveRole,
  SEEDED_MEMBERS,
  validateMemberRoleChange,
  type MemberSummary,
  type OperationType,
} from "../../src/lib/permissions";

const ALL_OPS: OperationType[] = [
  "add-instance",
  "upgrade-instance",
  "remove-instance",
  "move-instance",
  "resize-instance",
  "set-token",
  "add-pin",
  "reply-pin",
  "resolve-pin",
  "reattach-pin",
  "record-findings",
  "triage-finding",
  "restore-snapshot",
  "reset",
];

describe("permissions and roles", () => {
  it("validates board roles and seeded members", () => {
    for (const role of BOARD_ROLES) expect(isBoardRole(role)).toBe(true);
    expect(isBoardRole("admin")).toBe(false);
    expect(isBoardRole(null)).toBe(false);
    expect(SEEDED_MEMBERS.map((m) => m.role)).toEqual(["owner", "editor", "commenter", "viewer"]);
  });

  it("prefers board role override over workspace role", () => {
    expect(resolveEffectiveRole("viewer", "editor")).toBe("editor");
    expect(resolveEffectiveRole("editor", null)).toBe("editor");
    expect(resolveEffectiveRole(null, "commenter")).toBe("commenter");
    expect(resolveEffectiveRole(null, null)).toBeNull();
  });

  it("evaluates capability helpers for every role", () => {
    expect(canReadBoard(null)).toBe(false);
    expect(canReadBoard("viewer")).toBe(true);
    expect(canEditBoard("owner")).toBe(true);
    expect(canEditBoard("editor")).toBe(true);
    expect(canEditBoard("commenter")).toBe(false);
    expect(canEditBoard("viewer")).toBe(false);
    expect(canCommentOnBoard("owner")).toBe(true);
    expect(canCommentOnBoard("editor")).toBe(true);
    expect(canCommentOnBoard("commenter")).toBe(true);
    expect(canCommentOnBoard("viewer")).toBe(false);
    expect(canManageMembers("owner")).toBe(true);
    expect(canManageMembers("editor")).toBe(false);
    expect(canPublishPackages("owner")).toBe(true);
    expect(canPublishPackages("editor")).toBe(true);
    expect(canPublishPackages("commenter")).toBe(false);
    expect(canCreateShareLinks("owner")).toBe(true);
    expect(canCreateShareLinks("editor")).toBe(true);
    expect(canCreateShareLinks("viewer")).toBe(false);
    expect(canExportBoard("owner")).toBe(true);
    expect(canExportBoard("editor")).toBe(true);
    expect(canExportBoard("commenter")).toBe(false);
    expect(canDeleteBoard("owner")).toBe(true);
    expect(canDeleteBoard("editor")).toBe(false);
    expect(canViewAudit("owner")).toBe(true);
    expect(canViewAudit("editor")).toBe(false);
    expect(canViewMetrics("owner")).toBe(true);
    expect(canViewMetrics("viewer")).toBe(false);
  });

  it("enforces operation matrix across all roles", () => {
    for (const opType of ALL_OPS) {
      expect(canPerformOperation(null, { type: opType })).toBe(false);
      expect(canPerformOperation("viewer", { type: opType })).toBe(false);
      expect(canPerformOperation("editor", { type: opType })).toBe(true);
      expect(canPerformOperation("owner", { type: opType })).toBe(true);
      const commenterAllowed = ["add-pin", "reply-pin", "resolve-pin", "reattach-pin", "triage-finding"].includes(opType);
      expect(canPerformOperation("commenter", { type: opType })).toBe(commenterAllowed);
    }
  });

  it("protects the last owner during member role changes", () => {
    const members: MemberSummary[] = [
      { userId: "u1", name: "Ada", email: "ada@craft.dev", workspaceRole: "owner", boardRole: null, effectiveRole: "owner" },
      { userId: "u2", name: "Grace", email: "grace@craft.dev", workspaceRole: "editor", boardRole: null, effectiveRole: "editor" },
    ];
    expect(validateMemberRoleChange(members, "missing", "viewer")).toEqual({ ok: false, reason: "Member not found" });
    expect(validateMemberRoleChange(members, "u1", "editor")).toEqual({ ok: false, reason: "Cannot remove or demote the last board owner" });
    expect(validateMemberRoleChange(members, "u1", "remove").ok).toBe(false);
    expect(validateMemberRoleChange(members, "u1", "owner")).toEqual({ ok: true });
    expect(validateMemberRoleChange(members, "u2", "owner")).toEqual({ ok: true });
    expect(validateMemberRoleChange([members[0], { ...members[1], effectiveRole: "owner" }], "u1", "editor")).toEqual({ ok: true });
  });
});
