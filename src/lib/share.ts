export const SHARE_TOKEN_PATTERN = /^[a-zA-Z0-9_-]{16,128}$/;
export const DEFAULT_SHARE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type ShareLinkRecord = {
  id: string;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  revoked: boolean;
  pinnedRevision: number;
};

export function isShareToken(value: unknown): value is string {
  return typeof value === "string" && SHARE_TOKEN_PATTERN.test(value);
}

export async function hashShareToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function isShareLinkActive(
  record: Pick<ShareLinkRecord, "expiresAt" | "revoked"> | null,
  nowMs = Date.now(),
): boolean {
  if (!record) return false;
  return !record.revoked && record.expiresAt > nowMs;
}

export function buildShareUrl(origin: string, boardId: string, shareToken: string): string {
  const url = new URL("/", origin);
  url.searchParams.set("board", boardId);
  url.searchParams.set("share", shareToken);
  return url.toString();
}
