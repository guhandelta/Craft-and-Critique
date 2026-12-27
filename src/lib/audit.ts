export const AUDIT_ACTIONS = [
  "package.published",
  "package.rejected",
  "access.role_changed",
  "access.share_created",
  "access.share_revoked",
  "board.restored",
  "board.imported",
  "board.deleted",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export type AuditEntry = {
  id: string;
  action: AuditAction;
  actorId: string;
  actorName: string;
  target: string;
  detail: string;
  createdAt: number;
};

const VALID_ACTIONS: ReadonlySet<string> = new Set(AUDIT_ACTIONS);

function isNonEmptyString(value: unknown, maxLen: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLen;
}

export function isAuditAction(value: unknown): value is AuditAction {
  return typeof value === "string" && VALID_ACTIONS.has(value);
}

export function isAuditEntry(value: unknown): value is AuditEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return (
    isNonEmptyString(entry.id, 100) &&
    isAuditAction(entry.action) &&
    isNonEmptyString(entry.actorId, 100) &&
    isNonEmptyString(entry.actorName, 120) &&
    isNonEmptyString(entry.target, 160) &&
    typeof entry.detail === "string" &&
    entry.detail.length <= 500 &&
    typeof entry.createdAt === "number" &&
    Number.isFinite(entry.createdAt) &&
    entry.createdAt >= 0
  );
}

export function createAuditEntry(input: Omit<AuditEntry, "id" | "createdAt"> & { id?: string; createdAt?: number }): AuditEntry {
  return {
    id: input.id ?? crypto.randomUUID(),
    action: input.action,
    actorId: input.actorId,
    actorName: input.actorName,
    target: input.target,
    detail: input.detail.slice(0, 500),
    createdAt: input.createdAt ?? Date.now(),
  };
}
