import { DEFAULT_WORKSPACE_ID } from "./board";

export const BOARD_ROLES = ["owner", "editor", "commenter", "viewer"] as const;
export type BoardRole = (typeof BOARD_ROLES)[number];

export const SEEDED_WORKSPACE_ID = DEFAULT_WORKSPACE_ID;

export type WorkspaceMember = {
  userId: string;
  name: string;
  email: string;
  role: BoardRole;
};

export type MemberSummary = {
  userId: string;
  name: string;
  email: string;
  workspaceRole: BoardRole;
  boardRole: BoardRole | null;
  effectiveRole: BoardRole;
};

export const SEEDED_MEMBERS: WorkspaceMember[] = [
  { userId: "user-ada", name: "Ada Lovelace", email: "ada@craft.dev", role: "owner" },
  { userId: "user-grace", name: "Grace Hopper", email: "grace@craft.dev", role: "editor" },
  { userId: "user-linus", name: "Linus Torvalds", email: "linus@craft.dev", role: "commenter" },
  { userId: "user-maya", name: "Maya Lin", email: "maya@craft.dev", role: "viewer" },
];

export type OperationType =
  | "add-instance"
  | "upgrade-instance"
  | "remove-instance"
  | "move-instance"
  | "resize-instance"
  | "set-token"
  | "add-pin"
  | "reply-pin"
  | "resolve-pin"
  | "reattach-pin"
  | "record-findings"
  | "triage-finding"
  | "restore-snapshot"
  | "reset";

const COMMENTER_OPS: ReadonlySet<OperationType> = new Set([
  "add-pin",
  "reply-pin",
  "resolve-pin",
  "reattach-pin",
  "triage-finding",
]);

export function isBoardRole(value: unknown): value is BoardRole {
  return typeof value === "string" && (BOARD_ROLES as readonly string[]).includes(value);
}

export function resolveEffectiveRole(
  workspaceRole: BoardRole | null,
  boardRole: BoardRole | null,
): BoardRole | null {
  return boardRole ?? workspaceRole;
}

export function canReadBoard(role: BoardRole | null): boolean {
  return role !== null;
}

export function canEditBoard(role: BoardRole | null): boolean {
  return role === "owner" || role === "editor";
}

export function canCommentOnBoard(role: BoardRole | null): boolean {
  return role === "owner" || role === "editor" || role === "commenter";
}

export function canManageMembers(role: BoardRole | null): boolean {
  return role === "owner";
}

export function canPublishPackages(role: BoardRole | null): boolean {
  return role === "owner" || role === "editor";
}

export function canCreateShareLinks(role: BoardRole | null): boolean {
  return role === "owner" || role === "editor";
}

export function canExportBoard(role: BoardRole | null): boolean {
  return role === "owner" || role === "editor";
}

export function canDeleteBoard(role: BoardRole | null): boolean {
  return role === "owner";
}

export function canViewAudit(role: BoardRole | null): boolean {
  return role === "owner";
}

export function canViewMetrics(role: BoardRole | null): boolean {
  return role === "owner";
}

export function canPerformOperation(
  role: BoardRole | null,
  op: { type: OperationType },
): boolean {
  if (role === null || role === "viewer") return false;
  if (role === "commenter") return COMMENTER_OPS.has(op.type);
  return true;
}

export function validateMemberRoleChange(
  members: MemberSummary[],
  targetUserId: string,
  nextRole: BoardRole | "remove",
): { ok: true } | { ok: false; reason: string } {
  const target = members.find((member) => member.userId === targetUserId);
  if (!target) {
    return { ok: false, reason: "Member not found" };
  }
  if (target.effectiveRole === "owner" && nextRole !== "owner") {
    const ownerCount = members.filter((member) => member.effectiveRole === "owner").length;
    if (ownerCount <= 1) {
      return { ok: false, reason: "Cannot remove or demote the last board owner" };
    }
  }
  return { ok: true };
}
