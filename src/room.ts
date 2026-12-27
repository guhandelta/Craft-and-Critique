import { DurableObject } from "cloudflare:workers";
import { createAuditEntry, type AuditEntry } from "./lib/audit";
import type { AuthUser } from "./lib/auth";
import { createBoardBackup, verifyBoardBackup } from "./lib/backup";
import {
  BOARD_SCHEMA_VERSION,
  createInitialBoard,
  DEFAULT_BOARD_ID,
  DEFAULT_WORKSPACE_ID,
  migrateBoard,
  OPERATION_SCHEMA_VERSION,
  type Board,
} from "./lib/board";
import { detectConflict, type ConflictNotice } from "./lib/conflicts";
import { MAX_HISTORY_SNAPSHOTS, summarizeOperation, type HistoryEntry } from "./lib/history";
import {
  canCreateShareLinks,
  canDeleteBoard,
  canExportBoard,
  canManageMembers,
  canPerformOperation,
  canViewAudit,
  canViewMetrics,
  isBoardRole,
  resolveEffectiveRole,
  SEEDED_MEMBERS,
  validateMemberRoleChange,
  type BoardRole,
  type MemberSummary,
} from "./lib/permissions";
import {
  createPresenceEntry,
  PRESENCE_TTL_MS,
  pruneExpiredPresence,
  SERVER_PRESENCE_MIN_INTERVAL_MS,
  shouldThrottlePresence,
  type PresenceEntry,
} from "./lib/presence";
import {
  applyOperation,
  isOperation,
  isPresencePayload,
  stampOperationActor,
  type Operation,
  type RoomMessage,
  type StoredOperation,
} from "./lib/protocol";
import {
  buildShareUrl,
  DEFAULT_SHARE_TTL_MS,
  hashShareToken,
  isShareLinkActive,
  isShareToken,
  type ShareLinkRecord,
} from "./lib/share";
import { checkRateLimit, createInitialMetrics, type RoomMetrics } from "./lib/telemetry";

const MAX_PAYLOAD_BYTES = 65_536;
const MAX_REPLAY_LIMIT = 500;
const MAX_ROOM_EVENTS = 200;
const REGISTRY_ROOM_NAME = "global-component-registry";

type RegistryStub = { fetch(request: Request): Promise<Response> };
type RegistryNamespace = { idFromName(name: string): unknown; get(id: unknown): RegistryStub };
type VerifiedPackage = {
  approved: true;
  packageName: string;
  version: string;
  tagName: string;
  bundleUrl: string;
  integrity: string;
  critiqueIds: string[];
};

type SocketAttachment = {
  clientId: string;
  boardId: string;
  userId: string;
  userName: string;
  workspaceId: string;
  role: BoardRole;
  shareLinkId: string | null;
  presence: PresenceEntry | null;
  lastPresenceAt: number;
};

type ActorContext = {
  user: AuthUser;
  boardId: string;
  role: BoardRole;
  shareMode: boolean;
  shareLinkId: string | null;
};

type ShareRow = {
  id: string;
  token_hash: string;
  created_by: string;
  created_at: number;
  expires_at: number;
  revoked: number;
  pinned_revision: number;
};

type SnapshotRow = {
  revision: number;
  actor_id: string;
  actor_name: string;
  summary: string;
  created_at: number;
  json: string;
};

type AuditRow = {
  id: string;
  action: AuditEntry["action"];
  actor_id: string;
  actor_name: string;
  target: string;
  detail: string;
  created_at: number;
};

type RoomEventRow = {
  id: string;
  level: string;
  code: string;
  message: string;
  actor_id: string | null;
  created_at: number;
};

function noStoreJson(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store", ...extraHeaders },
  });
}

function parseBoardPath(pathname: string): { boardId: string; subpath: string } {
  const prefix = "/api/boards/";
  if (!pathname.startsWith(prefix)) return { boardId: DEFAULT_BOARD_ID, subpath: "" };
  const rest = pathname.slice(prefix.length);
  const slashIndex = rest.indexOf("/");
  if (slashIndex === -1) return { boardId: rest, subpath: "" };
  return { boardId: rest.slice(0, slashIndex), subpath: rest.slice(slashIndex) };
}

function parseNonNegativeInt(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return 0;
  if (!/^\d+$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export class BoardRoom extends DurableObject<unknown> {
  private metrics: RoomMetrics = createInitialMetrics();
  private rateBuckets = new Map<string, number[]>();

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.initializeSchema();
    });
  }

  private initializeSchema() {
    const sql = this.ctx.storage.sql;

    const boardCols = sql.exec<{ name: string }>("PRAGMA table_info(board)").toArray();
    if (boardCols.length > 0 && !boardCols.some((col) => col.name === "schema_version")) {
      const legacyRow = sql
        .exec<{ revision: number; json: string }>("SELECT revision, json FROM board WHERE id = 1")
        .toArray()[0];
      const migrated = legacyRow
        ? migrateBoard(safeJsonParse(legacyRow.json), DEFAULT_BOARD_ID, DEFAULT_WORKSPACE_ID)
        : createInitialBoard();
      const revision = legacyRow?.revision ?? 0;
      sql.exec("DROP TABLE board");
      sql.exec(
        "CREATE TABLE board (id INTEGER PRIMARY KEY CHECK (id = 1), schema_version INTEGER NOT NULL, revision INTEGER NOT NULL, json TEXT NOT NULL)",
      );
      sql.exec(
        "INSERT INTO board (id, schema_version, revision, json) VALUES (1, ?, ?, ?)",
        BOARD_SCHEMA_VERSION,
        revision,
        JSON.stringify(migrated),
      );
    } else {
      sql.exec(
        "CREATE TABLE IF NOT EXISTS board (id INTEGER PRIMARY KEY CHECK (id = 1), schema_version INTEGER NOT NULL, revision INTEGER NOT NULL, json TEXT NOT NULL)",
      );
      sql.exec(
        "INSERT OR IGNORE INTO board (id, schema_version, revision, json) VALUES (1, ?, 0, ?)",
        BOARD_SCHEMA_VERSION,
        JSON.stringify(createInitialBoard()),
      );
      const existing = sql
        .exec<{ schema_version: number; revision: number; json: string }>(
          "SELECT schema_version, revision, json FROM board WHERE id = 1",
        )
        .toArray()[0];
      if (existing && existing.schema_version < BOARD_SCHEMA_VERSION) {
        const migrated = migrateBoard(safeJsonParse(existing.json), DEFAULT_BOARD_ID, DEFAULT_WORKSPACE_ID);
        sql.exec(
          "UPDATE board SET schema_version = ?, json = ? WHERE id = 1",
          BOARD_SCHEMA_VERSION,
          JSON.stringify(migrated),
        );
      }
    }

    const opCols = sql.exec<{ name: string }>("PRAGMA table_info(operations)").toArray();
    if (opCols.length > 0 && !opCols.some((col) => col.name === "op_json")) {
      sql.exec("DROP TABLE operations");
    }
    sql.exec(
      "CREATE TABLE IF NOT EXISTS operations (revision INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, actor_id TEXT NOT NULL, applied_at INTEGER NOT NULL, op_json TEXT NOT NULL)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS board_meta (id INTEGER PRIMARY KEY CHECK (id = 1), deleted_at INTEGER, deleted_by TEXT)",
    );
    sql.exec("INSERT OR IGNORE INTO board_meta (id, deleted_at, deleted_by) VALUES (1, NULL, NULL)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS board_snapshots (revision INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, actor_name TEXT NOT NULL, summary TEXT NOT NULL, created_at INTEGER NOT NULL, json TEXT NOT NULL)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS audit_log (id TEXT PRIMARY KEY, action TEXT NOT NULL, actor_id TEXT NOT NULL, actor_name TEXT NOT NULL, target TEXT NOT NULL, detail TEXT NOT NULL, created_at INTEGER NOT NULL)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS room_events (id TEXT PRIMARY KEY, level TEXT NOT NULL, code TEXT NOT NULL, message TEXT NOT NULL, actor_id TEXT, created_at INTEGER NOT NULL)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS workspace_members (workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY (workspace_id, user_id))",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS board_members (user_id TEXT PRIMARY KEY, role TEXT NOT NULL)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS share_links (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, pinned_revision INTEGER NOT NULL)",
    );

    for (const member of SEEDED_MEMBERS) {
      sql.exec(
        "INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, name, email, role) VALUES (?, ?, ?, ?, ?)",
        DEFAULT_WORKSPACE_ID,
        member.userId,
        member.name,
        member.email,
        member.role,
      );
    }

    // Seed revision-0 snapshot so recovery always has a baseline entry.
    const snapCount = sql.exec<{ c: number }>("SELECT COUNT(*) as c FROM board_snapshots").one().c;
    if (snapCount === 0) {
      const row = sql.exec<{ revision: number; json: string }>("SELECT revision, json FROM board WHERE id = 1").one();
      sql.exec(
        "INSERT OR IGNORE INTO board_snapshots (revision, actor_id, actor_name, summary, created_at, json) VALUES (?, ?, ?, ?, ?, ?)",
        row.revision,
        "system",
        "System",
        "Initial board state",
        Date.now(),
        row.json,
      );
    }
  }

  private recordAudit(entry: AuditEntry) {
    this.ctx.storage.sql.exec(
      "INSERT INTO audit_log (id, action, actor_id, actor_name, target, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      entry.id,
      entry.action,
      entry.actorId,
      entry.actorName,
      entry.target,
      entry.detail,
      entry.createdAt,
    );
  }

  private recordEvent(level: "info" | "warn" | "error", code: string, message: string, actorId: string | null) {
    const now = Date.now();
    if (level === "error") {
      this.metrics.roomErrors++;
      this.metrics.lastErrorCode = code;
      this.metrics.lastErrorAt = now;
    }
    this.ctx.storage.sql.exec(
      "INSERT INTO room_events (id, level, code, message, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      crypto.randomUUID(),
      level,
      code,
      message.slice(0, 400),
      actorId,
      now,
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM room_events WHERE id NOT IN (SELECT id FROM room_events ORDER BY created_at DESC LIMIT ?)",
      MAX_ROOM_EVENTS,
    );
    console.log(JSON.stringify({ service: "BoardRoom", level, code, message, actorId, ts: now }));
  }

  private isDeleted(): { deletedAt: number | null; deletedBy: string | null } {
    const row = this.ctx.storage.sql
      .exec<{ deleted_at: number | null; deleted_by: string | null }>("SELECT deleted_at, deleted_by FROM board_meta WHERE id = 1")
      .one();
    return { deletedAt: row.deleted_at, deletedBy: row.deleted_by };
  }

  private listHistory(): HistoryEntry[] {
    const rows = this.ctx.storage.sql
      .exec<Pick<SnapshotRow, "revision" | "actor_id" | "actor_name" | "summary" | "created_at">>(
        "SELECT revision, actor_id, actor_name, summary, created_at FROM board_snapshots ORDER BY revision DESC LIMIT ?",
        MAX_HISTORY_SNAPSHOTS,
      )
      .toArray();
    return rows.map((row) => ({
      revision: row.revision,
      actorId: row.actor_id,
      actorName: row.actor_name,
      summary: row.summary,
      createdAt: row.created_at,
    }));
  }

  private listAudit(): AuditEntry[] {
    const rows = this.ctx.storage.sql
      .exec<AuditRow>("SELECT * FROM audit_log ORDER BY created_at DESC LIMIT 200")
      .toArray();
    return rows.map((row) => ({
      id: row.id,
      action: row.action,
      actorId: row.actor_id,
      actorName: row.actor_name,
      target: row.target,
      detail: row.detail,
      createdAt: row.created_at,
    }));
  }

  private listEvents(): RoomEventRow[] {
    return this.ctx.storage.sql
      .exec<RoomEventRow>("SELECT * FROM room_events ORDER BY created_at DESC LIMIT 50")
      .toArray();
  }

  private snapshot(boardId: string, workspaceId: string): { board: Board; revision: number } {
    const row = this.ctx.storage.sql
      .exec<{ revision: number; json: string }>("SELECT revision, json FROM board WHERE id = 1")
      .one();
    const board = migrateBoard(safeJsonParse(row.json), boardId, workspaceId);
    return { board, revision: row.revision };
  }

  private listMembers(workspaceId: string): MemberSummary[] {
    const wsRows = this.ctx.storage.sql
      .exec<{ user_id: string; name: string; email: string; role: string }>(
        "SELECT user_id, name, email, role FROM workspace_members WHERE workspace_id = ? ORDER BY rowid ASC",
        workspaceId,
      )
      .toArray();
    const boardRows = this.ctx.storage.sql
      .exec<{ user_id: string; role: string }>("SELECT user_id, role FROM board_members")
      .toArray();
    const overrides = new Map<string, BoardRole>();
    for (const row of boardRows) {
      if (isBoardRole(row.role)) overrides.set(row.user_id, row.role);
    }
    const members: MemberSummary[] = [];
    for (const row of wsRows) {
      if (!isBoardRole(row.role)) continue;
      const boardRole = overrides.get(row.user_id) ?? null;
      const effectiveRole = resolveEffectiveRole(row.role, boardRole) ?? row.role;
      members.push({
        userId: row.user_id,
        name: row.name,
        email: row.email,
        workspaceRole: row.role,
        boardRole,
        effectiveRole,
      });
    }
    return members;
  }

  private listShareLinks(): ShareLinkRecord[] {
    const rows = this.ctx.storage.sql
      .exec<ShareRow>("SELECT * FROM share_links ORDER BY created_at DESC")
      .toArray();
    return rows.map((row) => ({
      id: row.id,
      createdBy: row.created_by,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      revoked: row.revoked === 1,
      pinnedRevision: row.pinned_revision,
    }));
  }

  private resolveRole(userId: string, workspaceId: string): BoardRole | null {
    const wsRow = this.ctx.storage.sql
      .exec<{ role: string }>(
        "SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?",
        workspaceId,
        userId,
      )
      .toArray()[0];
    const boardRow = this.ctx.storage.sql
      .exec<{ role: string }>("SELECT role FROM board_members WHERE user_id = ?", userId)
      .toArray()[0];
    const workspaceRole = wsRow && isBoardRole(wsRow.role) ? wsRow.role : null;
    const boardRole = boardRow && isBoardRole(boardRow.role) ? boardRow.role : null;
    return resolveEffectiveRole(workspaceRole, boardRole);
  }

  private async resolveActor(request: Request, boardId: string): Promise<ActorContext | null | "forbidden"> {
    const id = request.headers.get("x-craft-user-id");
    const name = request.headers.get("x-craft-user-name");
    const email = request.headers.get("x-craft-user-email");
    const workspaceId = request.headers.get("x-craft-workspace-id");
    if (id && name && email && workspaceId) {
      const role = this.resolveRole(id, workspaceId);
      if (!role) return "forbidden";
      return {
        user: { id, name, email, workspaceId },
        boardId,
        role,
        shareMode: false,
        shareLinkId: null,
      };
    }

    const shareToken = request.headers.get("x-craft-share-token");
    if (shareToken && isShareToken(shareToken)) {
      const tokenHash = await hashShareToken(shareToken);
      const row = this.ctx.storage.sql
        .exec<ShareRow>("SELECT * FROM share_links WHERE token_hash = ?", tokenHash)
        .toArray()[0];
      if (!row || !isShareLinkActive({ expiresAt: row.expires_at, revoked: row.revoked === 1 })) {
        return null;
      }
      return {
        user: {
          id: `share:${row.id}`,
          name: "Shared Reviewer",
          email: "",
          workspaceId: DEFAULT_WORKSPACE_ID,
        },
        boardId,
        role: "viewer",
        shareMode: true,
        shareLinkId: row.id,
      };
    }

    return null;
  }

  private isShareLinkStillActive(shareLinkId: string): boolean {
    const row = this.ctx.storage.sql
      .exec<Pick<ShareRow, "expires_at" | "revoked">>(
        "SELECT expires_at, revoked FROM share_links WHERE id = ?",
        shareLinkId,
      )
      .toArray()[0];
    return isShareLinkActive(row ? { expiresAt: row.expires_at, revoked: row.revoked === 1 } : null);
  }

  private checkActorRateLimit(actorId: string): { allowed: boolean; retryAfterMs: number } {
    const now = Date.now();
    const bucket = this.rateBuckets.get(actorId) ?? [];
    const result = checkRateLimit(bucket, now);
    this.rateBuckets.set(actorId, result.nextTimestamps);
    if (!result.allowed) {
      this.metrics.rateLimitHits++;
      this.recordEvent("warn", "RATE_LIMITED", `Actor exceeded operation rate limit`, actorId);
    }
    return { allowed: result.allowed, retryAfterMs: result.retryAfterMs };
  }

  private async verifyApprovedPackage(
    packageName: string,
    version: string,
  ): Promise<VerifiedPackage | null> {
    const exportsMap = this.ctx.exports as unknown as { ComponentRegistry?: RegistryNamespace };
    const registryNs = exportsMap.ComponentRegistry;
    if (!registryNs) return null;
    const stub = registryNs.get(registryNs.idFromName(REGISTRY_ROOM_NAME));
    const url = new URL("https://registry.internal/internal/verify");
    url.searchParams.set("packageName", packageName);
    url.searchParams.set("version", version);
    const response = await stub.fetch(new Request(url.toString()));
    if (!response.ok) return null;
    const body = (await response.json()) as VerifiedPackage;
    return body.approved ? body : null;
  }

  private async authorizeAndStampOperation(
    op: Operation,
  ): Promise<{ ok: true; op: Operation } | { ok: false; code: string; message: string; status: number }> {
    if (op.type === "add-instance") {
      const verified = await this.verifyApprovedPackage(
        op.instance.packageName,
        op.instance.packageVersion,
      );
      if (!verified) {
        return {
          ok: false,
          code: "PACKAGE_NOT_APPROVED",
          message: `Package ${op.instance.packageName}@${op.instance.packageVersion} is not approved`,
          status: 403,
        };
      }
      return {
        ok: true,
        op: {
          ...op,
          instance: {
            ...op.instance,
            tagName: verified.tagName,
            bundleUrl: verified.bundleUrl,
            integrity: verified.integrity,
          },
        },
      };
    }
    if (op.type === "upgrade-instance") {
      const verified = await this.verifyApprovedPackage(op.packageName, op.packageVersion);
      if (!verified) {
        return {
          ok: false,
          code: "PACKAGE_NOT_APPROVED",
          message: `Package ${op.packageName}@${op.packageVersion} is not approved`,
          status: 403,
        };
      }
      return {
        ok: true,
        op: {
          ...op,
          tagName: verified.tagName,
          bundleUrl: verified.bundleUrl,
          integrity: verified.integrity,
          presentCritiqueIds: verified.critiqueIds,
        },
      };
    }
    return { ok: true, op };
  }

  private readOperationsSince(sinceRevision: number): {
    operations: StoredOperation[];
    truncated: boolean;
  } {
    const rows = this.ctx.storage.sql
      .exec<{ revision: number; id: string; actor_id: string; applied_at: number; op_json: string }>(
        "SELECT revision, id, actor_id, applied_at, op_json FROM operations WHERE revision > ? ORDER BY revision ASC LIMIT ?",
        sinceRevision,
        MAX_REPLAY_LIMIT + 1,
      )
      .toArray();
    const truncated = rows.length > MAX_REPLAY_LIMIT;
    const slice = truncated ? rows.slice(0, MAX_REPLAY_LIMIT) : rows;
    const operations: StoredOperation[] = [];
    for (const row of slice) {
      const parsed = safeJsonParse(row.op_json);
      if (isOperation(parsed)) {
        operations.push({
          revision: row.revision,
          id: row.id,
          actorId: row.actor_id,
          appliedAt: row.applied_at,
          op: parsed,
        });
      }
    }
    return { operations, truncated };
  }

  private collectActivePresence(now: number): PresenceEntry[] {
    const raw: Record<string, PresenceEntry> = {};
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = this.getAttachment(socket);
      if (attachment?.presence) {
        raw[attachment.clientId] = attachment.presence;
      }
    }
    const { active } = pruneExpiredPresence(raw, now);
    return Object.values(active);
  }

  private persistOperation(
    rawOp: Operation,
    actor: AuthUser,
    boardId: string,
  ): {
    op: Operation;
    revision: number;
    appliedAt: number;
    duplicate: boolean;
    conflict: ConflictNotice | null;
    board: Board;
  } {
    const current = this.snapshot(boardId, actor.workspaceId);
    const existing = this.ctx.storage.sql
      .exec<{ revision: number; applied_at: number; op_json: string }>(
        "SELECT revision, applied_at, op_json FROM operations WHERE id = ?",
        rawOp.id,
      )
      .toArray()[0];
    if (existing) {
      const storedOp = safeJsonParse(existing.op_json);
      return {
        op: isOperation(storedOp) ? storedOp : rawOp,
        revision: existing.revision,
        appliedAt: existing.applied_at,
        duplicate: true,
        conflict: null,
        board: current.board,
      };
    }

    let conflict: ConflictNotice | null = null;
    if (rawOp.baseRevision !== undefined && rawOp.baseRevision < current.revision) {
      const { operations: intervening } = this.readOperationsSince(rawOp.baseRevision);
      conflict = detectConflict(rawOp, rawOp.baseRevision, current.revision, intervening, actor.id);
      if (conflict) {
        this.metrics.conflicts++;
        this.recordEvent("warn", conflict.kind.toUpperCase(), conflict.message, actor.id);
      }
    }

    const now = Date.now();
    const stamped = stampOperationActor(rawOp, { id: actor.id, name: actor.name }, now);
    const next = conflict?.kind === "deleted-target" ? current.board : applyOperation(current.board, stamped);
    const revision = current.revision + 1;
    const summary = summarizeOperation(stamped);

    try {
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec(
          "UPDATE board SET schema_version = ?, revision = ?, json = ? WHERE id = 1",
          BOARD_SCHEMA_VERSION,
          revision,
          JSON.stringify(next),
        );
        this.ctx.storage.sql.exec(
          "INSERT INTO operations (revision, id, actor_id, applied_at, op_json) VALUES (?, ?, ?, ?, ?)",
          revision,
          stamped.id,
          actor.id,
          now,
          JSON.stringify(stamped),
        );
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO board_snapshots (revision, actor_id, actor_name, summary, created_at, json) VALUES (?, ?, ?, ?, ?, ?)",
          revision,
          actor.id,
          actor.name,
          summary,
          now,
          JSON.stringify(next),
        );
        this.ctx.storage.sql.exec(
          "DELETE FROM board_snapshots WHERE revision NOT IN (SELECT revision FROM board_snapshots ORDER BY revision DESC LIMIT ?)",
          MAX_HISTORY_SNAPSHOTS,
        );
      });
    } catch (err) {
      this.metrics.failedWrites++;
      this.recordEvent("error", "WRITE_FAILED", err instanceof Error ? err.message : "SQLite write failed", actor.id);
      throw err;
    }

    this.metrics.totalOps++;
    return { op: stamped, revision, appliedAt: now, duplicate: false, conflict, board: next };
  }

  private getAttachment(socket: WebSocket): SocketAttachment | null {
    return (socket.deserializeAttachment() as SocketAttachment | null) ?? null;
  }

  private async scheduleNextPresenceAlarm(now: number): Promise<void> {
    let earliest: number | null = null;
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = this.getAttachment(socket);
      const exp = attachment?.presence?.expiresAt;
      if (typeof exp === "number" && exp > now && (earliest === null || exp < earliest)) {
        earliest = exp;
      }
    }
    if (earliest !== null) {
      await this.ctx.storage.setAlarm(earliest);
    }
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    const expiredClientIds: string[] = [];
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = this.getAttachment(socket);
      if (attachment?.presence && attachment.presence.expiresAt <= now) {
        expiredClientIds.push(attachment.clientId);
        socket.serializeAttachment({ ...attachment, presence: null });
      }
    }
    for (const clientId of expiredClientIds) {
      this.broadcast({ type: "presence-left", clientId });
    }
    await this.scheduleNextPresenceAlarm(now);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const { boardId: pathBoardId, subpath } = parseBoardPath(url.pathname);
    const boardId = request.headers.get("x-craft-board-id") || pathBoardId;

    // Internal share-link & pinned-package verification used by Worker for /api/packages.
    if (url.pathname === "/internal/verify-share") {
      if (this.isDeleted().deletedAt !== null) {
        return noStoreJson({ valid: false, reason: "Board deleted" }, 410);
      }
      const shareToken = url.searchParams.get("share") ?? "";
      if (!isShareToken(shareToken)) {
        return noStoreJson({ valid: false, reason: "Invalid share token" }, 401);
      }
      const tokenHash = await hashShareToken(shareToken);
      const row = this.ctx.storage.sql
        .exec<ShareRow>("SELECT * FROM share_links WHERE token_hash = ?", tokenHash)
        .toArray()[0];
      if (!row || !isShareLinkActive({ expiresAt: row.expires_at, revoked: row.revoked === 1 })) {
        return noStoreJson({ valid: false, reason: "Share link expired or revoked" }, 401);
      }
      const snap = this.snapshot(boardId, DEFAULT_WORKSPACE_ID);
      const pinnedPackages = Array.from(
        new Set(snap.board.instances.map((inst) => `${inst.packageName}@${inst.packageVersion}`)),
      );
      const requestedPkg = url.searchParams.get("packageName");
      const requestedVer = url.searchParams.get("version");
      if (requestedPkg && requestedVer) {
        if (!pinnedPackages.includes(`${requestedPkg}@${requestedVer}`)) {
          return noStoreJson(
            { valid: false, code: "PACKAGE_NOT_PINNED", reason: "Package is not pinned on this shared board" },
            403,
          );
        }
      }
      return noStoreJson({ valid: true, pinnedPackages });
    }

    const actor = await this.resolveActor(request, boardId);
    if (actor === null) return noStoreJson({ error: "Authentication required" }, 401);
    if (actor === "forbidden") return noStoreJson({ error: "Forbidden", code: "FORBIDDEN" }, 403);

    const { role, shareMode, shareLinkId } = actor;

    // Owner audit & metrics remain accessible even after soft-delete.
    if (subpath === "/audit") {
      if (request.method !== "GET") return noStoreJson({ error: "Method not allowed" }, 405);
      if (shareMode || !canViewAudit(role)) {
        return noStoreJson({ error: "Only board owners can view audit logs", code: "FORBIDDEN" }, 403);
      }
      return noStoreJson({ entries: this.listAudit() });
    }
    if (subpath === "/metrics") {
      if (request.method !== "GET") return noStoreJson({ error: "Method not allowed" }, 405);
      if (shareMode || !canViewMetrics(role)) {
        return noStoreJson({ error: "Only board owners can view metrics", code: "FORBIDDEN" }, 403);
      }
      return noStoreJson({
        metrics: { ...this.metrics, activeSockets: this.ctx.getWebSockets().length },
        recentEvents: this.listEvents(),
      });
    }

    // Soft-deleted boards reject all other reads/writes/WebSockets.
    const meta = this.isDeleted();
    if (meta.deletedAt !== null) {
      return noStoreJson({ error: "Board has been deleted", code: "BOARD_DELETED", deletedAt: meta.deletedAt }, 410);
    }

    if (subpath === "" && request.method === "DELETE") {
      if (shareMode || !canDeleteBoard(role)) {
        return noStoreJson({ error: "Only board owners can delete a board", code: "FORBIDDEN" }, 403);
      }
      const now = Date.now();
      this.ctx.storage.sql.exec("UPDATE board_meta SET deleted_at = ?, deleted_by = ? WHERE id = 1", now, actor.user.id);
      this.recordAudit(
        createAuditEntry({
          action: "board.deleted",
          actorId: actor.user.id,
          actorName: actor.user.name,
          target: boardId,
          detail: "Soft-deleted board and closed active sessions",
          createdAt: now,
        }),
      );
      for (const peer of this.ctx.getWebSockets()) {
        try { peer.close(4010, "Board deleted"); } catch { /* already closed */ }
      }
      return noStoreJson({ deleted: true, deletedAt: now });
    }

    if (subpath === "" || subpath === "/snapshot") {
      if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
        if (request.method !== "GET") return noStoreJson({ error: "Method not allowed" }, 405);
        const pair = new WebSocketPair();
        const [client, server] = Object.values(pair);
        const clientId = url.searchParams.get("client")?.trim().slice(0, 80) || crypto.randomUUID();
        const attachment: SocketAttachment = {
          clientId,
          boardId: actor.boardId,
          userId: actor.user.id,
          userName: actor.user.name,
          workspaceId: actor.user.workspaceId,
          role,
          shareLinkId,
          presence: null,
          lastPresenceAt: 0,
        };
        this.ctx.acceptWebSocket(server);
        server.serializeAttachment(attachment);
        if (url.searchParams.get("reconnect") === "1") this.metrics.reconnects++;

        const snap = this.snapshot(actor.boardId, actor.user.workspaceId);
        const members = shareMode ? [] : this.listMembers(actor.user.workspaceId);
        const presence = this.collectActivePresence(Date.now());
        this.safeSend(server, {
          type: "snapshot",
          schemaVersion: OPERATION_SCHEMA_VERSION,
          board: snap.board,
          revision: snap.revision,
          role,
          actor: actor.user,
          members,
          presence,
          shareMode,
        });

        const since = parseNonNegativeInt(url.searchParams.get("since"));
        if (url.searchParams.has("since") && since !== null && since < snap.revision) {
          const { operations, truncated } = this.readOperationsSince(since);
          this.safeSend(server, {
            type: "replay",
            schemaVersion: OPERATION_SCHEMA_VERSION,
            fromRevision: since,
            revision: snap.revision,
            operations,
            truncated,
          });
        }
        return new Response(null, { status: 101, webSocket: client });
      }
      if (request.method !== "GET") return noStoreJson({ error: "Method not allowed" }, 405);
      const snap = this.snapshot(actor.boardId, actor.user.workspaceId);
      return noStoreJson({
        type: "snapshot",
        schemaVersion: OPERATION_SCHEMA_VERSION,
        board: snap.board,
        revision: snap.revision,
        role,
        actor: actor.user,
        members: shareMode ? [] : this.listMembers(actor.user.workspaceId),
        presence: this.collectActivePresence(Date.now()),
        shareMode,
      } satisfies RoomMessage);
    }

    if (subpath === "/history") {
      if (request.method !== "GET") return noStoreJson({ error: "Method not allowed" }, 405);
      if (shareMode || !canExportBoard(role)) {
        return noStoreJson({ error: "Only owners and editors can view board history", code: "FORBIDDEN" }, 403);
      }
      return noStoreJson({ history: this.listHistory() });
    }

    if (subpath === "/restore") {
      if (request.method !== "POST") return noStoreJson({ error: "Method not allowed" }, 405);
      if (shareMode || !canExportBoard(role)) {
        return noStoreJson({ error: "Only owners and editors can restore board history", code: "FORBIDDEN" }, 403);
      }
      const body = safeJsonParse(await request.text()) as { targetRevision?: unknown } | null;
      const targetRevision =
        body && typeof body.targetRevision === "number" && Number.isSafeInteger(body.targetRevision) && body.targetRevision >= 0
          ? body.targetRevision
          : null;
      if (targetRevision === null) {
        return noStoreJson({ error: "Invalid targetRevision", code: "INVALID_REVISION" }, 400);
      }
      const row = this.ctx.storage.sql
        .exec<SnapshotRow>("SELECT * FROM board_snapshots WHERE revision = ?", targetRevision)
        .toArray()[0];
      if (!row) {
        return noStoreJson({ error: `Snapshot for revision ${targetRevision} not found`, code: "NOT_FOUND" }, 404);
      }
      const targetBoard = migrateBoard(safeJsonParse(row.json), actor.boardId, actor.user.workspaceId);
      const op: Operation = {
        schemaVersion: OPERATION_SCHEMA_VERSION,
        id: `restore-${crypto.randomUUID()}`,
        type: "restore-snapshot",
        targetRevision,
        board: targetBoard,
      };
      const result = this.persistOperation(op, actor.user, actor.boardId);
      this.recordAudit(
        createAuditEntry({
          action: "board.restored",
          actorId: actor.user.id,
          actorName: actor.user.name,
          target: actor.boardId,
          detail: `Restored state from revision ${targetRevision} -> revision ${result.revision}`,
          createdAt: result.appliedAt,
        }),
      );
      const appliedMessage: RoomMessage = {
        type: "applied",
        schemaVersion: OPERATION_SCHEMA_VERSION,
        op: result.op,
        revision: result.revision,
        actorId: actor.user.id,
        appliedAt: result.appliedAt,
        duplicate: false,
        conflict: null,
      };
      this.broadcast(appliedMessage);
      return noStoreJson(appliedMessage, 200);
    }

    if (subpath === "/export") {
      if (request.method !== "GET") return noStoreJson({ error: "Method not allowed" }, 405);
      if (shareMode || !canExportBoard(role)) {
        return noStoreJson({ error: "Only owners and editors can export backups", code: "FORBIDDEN" }, 403);
      }
      const snap = this.snapshot(actor.boardId, actor.user.workspaceId);
      const backup = await createBoardBackup({
        exportedAt: Date.now(),
        boardId: actor.boardId,
        revision: snap.revision,
        board: snap.board,
        history: this.listHistory(),
        auditLog: this.listAudit(),
      });
      return noStoreJson(backup, 200, {
        "Content-Disposition": `attachment; filename="${actor.boardId}-rev-${snap.revision}-backup.json"`,
      });
    }

    if (subpath === "/import") {
      if (request.method !== "POST") return noStoreJson({ error: "Method not allowed" }, 405);
      if (shareMode || !canManageMembers(role)) {
        return noStoreJson({ error: "Only board owners can import backups", code: "FORBIDDEN" }, 403);
      }
      const text = await request.text();
      if (text.length > 512_000) {
        return noStoreJson({ error: "Backup payload too large", code: "PAYLOAD_TOO_LARGE" }, 413);
      }
      const verified = await verifyBoardBackup(safeJsonParse(text));
      if (!verified.ok) {
        return noStoreJson({ error: verified.reason, code: "INVALID_BACKUP" }, 400);
      }
      const op: Operation = {
        schemaVersion: OPERATION_SCHEMA_VERSION,
        id: `import-${crypto.randomUUID()}`,
        type: "restore-snapshot",
        targetRevision: verified.backup.revision,
        board: verified.backup.board,
      };
      const result = this.persistOperation(op, actor.user, actor.boardId);
      this.recordAudit(
        createAuditEntry({
          action: "board.imported",
          actorId: actor.user.id,
          actorName: actor.user.name,
          target: actor.boardId,
          detail: `Imported verified backup from rev ${verified.backup.revision} (sha256:${verified.backup.sha256.slice(0, 12)})`,
          createdAt: result.appliedAt,
        }),
      );
      const appliedMessage: RoomMessage = {
        type: "applied",
        schemaVersion: OPERATION_SCHEMA_VERSION,
        op: result.op,
        revision: result.revision,
        actorId: actor.user.id,
        appliedAt: result.appliedAt,
        duplicate: false,
        conflict: null,
      };
      this.broadcast(appliedMessage);
      return noStoreJson(appliedMessage, 200);
    }

    if (subpath === "/operations") {
      if (request.method === "GET") {
        const since = parseNonNegativeInt(url.searchParams.get("since"));
        if (since === null) {
          return noStoreJson({ error: "Invalid since revision", code: "INVALID_SINCE" }, 400);
        }
        const snap = this.snapshot(actor.boardId, actor.user.workspaceId);
        const { operations, truncated } = this.readOperationsSince(since);
        return noStoreJson({
          type: "replay",
          schemaVersion: OPERATION_SCHEMA_VERSION,
          fromRevision: since,
          revision: snap.revision,
          operations,
          truncated,
        } satisfies RoomMessage);
      }
      if (request.method === "POST") {
        const contentLength = Number(request.headers.get("content-length") ?? "0");
        if (Number.isFinite(contentLength) && contentLength > MAX_PAYLOAD_BYTES) {
          return noStoreJson({ error: "Payload too large", code: "PAYLOAD_TOO_LARGE" }, 413);
        }
        const text = await request.text();
        if (text.length > MAX_PAYLOAD_BYTES) {
          return noStoreJson({ error: "Payload too large", code: "PAYLOAD_TOO_LARGE" }, 413);
        }
        const parsed = safeJsonParse(text);
        if (!parsed || typeof parsed !== "object") {
          return noStoreJson({ error: "Malformed JSON", code: "INVALID_JSON" }, 400);
        }
        const candidate =
          "op" in (parsed as Record<string, unknown>)
            ? (parsed as Record<string, unknown>).op
            : parsed;
        if (!isOperation(candidate)) {
          return noStoreJson({ error: "Invalid operation", code: "INVALID_OPERATION" }, 400);
        }
        if (!canPerformOperation(role, candidate)) {
          return noStoreJson(
            { error: `Role '${role}' cannot perform '${candidate.type}'`, code: "FORBIDDEN" },
            403,
          );
        }
        const limit = this.checkActorRateLimit(actor.user.id);
        if (!limit.allowed) {
          return noStoreJson(
            { error: "Operation rate limit exceeded", code: "RATE_LIMITED", retryAfterMs: limit.retryAfterMs },
            429,
          );
        }
        const verified = await this.authorizeAndStampOperation(candidate);
        if (!verified.ok) {
          return noStoreJson({ error: verified.message, code: verified.code }, verified.status);
        }
        const result = this.persistOperation(verified.op, actor.user, actor.boardId);
        const appliedMessage: RoomMessage = {
          type: "applied",
          schemaVersion: OPERATION_SCHEMA_VERSION,
          op: result.op,
          revision: result.revision,
          actorId: actor.user.id,
          appliedAt: result.appliedAt,
          duplicate: result.duplicate,
          conflict: result.conflict,
        };
        if (!result.duplicate) {
          this.broadcast(appliedMessage);
        }
        return noStoreJson(appliedMessage, 200);
      }
      return noStoreJson({ error: "Method not allowed" }, 405);
    }

    if (subpath === "/members") {
      if (shareMode) {
        return noStoreJson({ error: "Forbidden", code: "FORBIDDEN" }, 403);
      }
      if (request.method === "GET") {
        return noStoreJson({ members: this.listMembers(actor.user.workspaceId), role });
      }
      if (request.method === "PUT") {
        if (!canManageMembers(role)) {
          return noStoreJson(
            { error: "Only board owners can manage permissions", code: "FORBIDDEN" },
            403,
          );
        }
        const text = await request.text();
        if (text.length > 4096) {
          return noStoreJson({ error: "Payload too large", code: "PAYLOAD_TOO_LARGE" }, 413);
        }
        const body = safeJsonParse(text) as { userId?: unknown; role?: unknown } | null;
        if (!body || typeof body.userId !== "string" || !body.userId.trim()) {
          return noStoreJson({ error: "Invalid userId", code: "INVALID_MEMBER" }, 400);
        }
        const nextRole = body.role === "remove" ? "remove" : isBoardRole(body.role) ? body.role : null;
        if (!nextRole) {
          return noStoreJson({ error: "Invalid role", code: "INVALID_ROLE" }, 400);
        }
        const members = this.listMembers(actor.user.workspaceId);
        const check = validateMemberRoleChange(members, body.userId, nextRole);
        if (!check.ok) {
          return noStoreJson({ error: check.reason, code: "INVALID_ROLE_CHANGE" }, 400);
        }
        if (nextRole === "remove") {
          this.ctx.storage.sql.exec("DELETE FROM board_members WHERE user_id = ?", body.userId);
        } else {
          this.ctx.storage.sql.exec(
            "INSERT INTO board_members (user_id, role) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET role = excluded.role",
            body.userId,
            nextRole,
          );
        }
        this.recordAudit(
          createAuditEntry({
            action: "access.role_changed",
            actorId: actor.user.id,
            actorName: actor.user.name,
            target: body.userId,
            detail: `Set board role to "${nextRole}"`,
          }),
        );
        const updatedMembers = this.listMembers(actor.user.workspaceId);
        const updatedSelfRole = this.resolveRole(actor.user.id, actor.user.workspaceId) ?? role;
        for (const peer of this.ctx.getWebSockets()) {
          const att = this.getAttachment(peer);
          if (!att || att.shareLinkId) continue;
          const peerRole = this.resolveRole(att.userId, att.workspaceId);
          if (!peerRole) {
            this.broadcast({ type: "presence-left", clientId: att.clientId }, peer);
            try { peer.close(4003, "Access revoked"); } catch { /* already closed */ }
            continue;
          }
          peer.serializeAttachment({ ...att, role: peerRole });
          this.safeSend(peer, {
            type: "members-updated",
            members: updatedMembers,
            role: peerRole,
          });
        }
        return noStoreJson({ members: updatedMembers, role: updatedSelfRole });
      }
      return noStoreJson({ error: "Method not allowed" }, 405);
    }

    if (subpath === "/share-links") {
      if (shareMode || !canCreateShareLinks(role)) {
        return noStoreJson({ error: "Forbidden", code: "FORBIDDEN" }, 403);
      }
      if (request.method === "GET") {
        return noStoreJson({ shareLinks: this.listShareLinks() });
      }
      if (request.method === "POST") {
        let ttlMs = DEFAULT_SHARE_TTL_MS;
        const rawText = await request.text();
        if (rawText.trim()) {
          const body = safeJsonParse(rawText) as { ttlMs?: unknown } | null;
          if (body && typeof body.ttlMs === "number" && Number.isFinite(body.ttlMs)) {
            ttlMs = Math.min(30 * 86_400_000, Math.max(60_000, Math.floor(body.ttlMs)));
          }
        }
        const snap = this.snapshot(actor.boardId, actor.user.workspaceId);
        const linkId = crypto.randomUUID();
        const shareToken = `${crypto.randomUUID().replaceAll("-", "")}${crypto.randomUUID().replaceAll("-", "")}`;
        const tokenHash = await hashShareToken(shareToken);
        const now = Date.now();
        const expiresAt = now + ttlMs;
        this.ctx.storage.sql.exec(
          "INSERT INTO share_links (id, token_hash, created_by, created_at, expires_at, revoked, pinned_revision) VALUES (?, ?, ?, ?, ?, 0, ?)",
          linkId,
          tokenHash,
          actor.user.id,
          now,
          expiresAt,
          snap.revision,
        );
        this.recordAudit(
          createAuditEntry({
            action: "access.share_created",
            actorId: actor.user.id,
            actorName: actor.user.name,
            target: linkId,
            detail: `Pinned rev ${snap.revision}, expires ${new Date(expiresAt).toISOString()}`,
            createdAt: now,
          }),
        );
        return noStoreJson(
          {
            id: linkId,
            shareToken,
            expiresAt,
            pinnedRevision: snap.revision,
            url: buildShareUrl(url.origin, actor.boardId, shareToken),
          },
          201,
        );
      }
      return noStoreJson({ error: "Method not allowed" }, 405);
    }

    const deleteShareMatch = /^\/share-links\/([^/]+)$/.exec(subpath);
    if (deleteShareMatch) {
      if (request.method !== "DELETE") return noStoreJson({ error: "Method not allowed" }, 405);
      if (shareMode || !canManageMembers(role)) {
        return noStoreJson({ error: "Only board owners can revoke share links", code: "FORBIDDEN" }, 403);
      }
      const linkId = deleteShareMatch[1];
      this.ctx.storage.sql.exec("UPDATE share_links SET revoked = 1 WHERE id = ?", linkId);
      this.recordAudit(
        createAuditEntry({
          action: "access.share_revoked",
          actorId: actor.user.id,
          actorName: actor.user.name,
          target: linkId,
          detail: "Revoked share link and closed active sessions",
        }),
      );
      for (const peer of this.ctx.getWebSockets()) {
        const att = this.getAttachment(peer);
        if (att?.shareLinkId === linkId) {
          this.broadcast({ type: "presence-left", clientId: att.clientId }, peer);
          try { peer.close(4003, "Share link revoked"); } catch { /* already closed */ }
        }
      }
      return noStoreJson({ ok: true });
    }

    return noStoreJson({ error: "Not found" }, 404);
  }

  async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== "string" || raw.length > MAX_PAYLOAD_BYTES) {
      this.recordEvent("warn", "PAYLOAD_TOO_LARGE", "WS message exceeded 64 KB limit", null);
      this.safeSend(socket, {
        type: "error",
        code: "PAYLOAD_TOO_LARGE",
        message: "Message must be UTF-8 text under 64 KB",
      });
      return;
    }

    const data = safeJsonParse(raw) as Record<string, unknown> | null;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      this.recordEvent("warn", "INVALID_JSON", "Malformed JSON frame received over WS", null);
      this.safeSend(socket, {
        type: "error",
        code: "INVALID_JSON",
        message: "Malformed JSON message",
      });
      return;
    }

    const attachment = this.getAttachment(socket);
    if (!attachment) return;

    if (data.type === "ping") {
      this.safeSend(socket, {
        type: "pong",
        ts: typeof data.ts === "number" && Number.isFinite(data.ts) ? data.ts : Date.now(),
      });
      return;
    }

    if (this.isDeleted().deletedAt !== null) {
      this.safeSend(socket, { type: "error", code: "BOARD_DELETED", message: "Board has been deleted" });
      try { socket.close(4010, "Board deleted"); } catch { /* already closed */ }
      return;
    }

    let role: BoardRole | null;
    if (attachment.shareLinkId) {
      role = this.isShareLinkStillActive(attachment.shareLinkId) ? "viewer" : null;
    } else {
      role = this.resolveRole(attachment.userId, attachment.workspaceId);
    }

    if (!role) {
      this.safeSend(socket, {
        type: "error",
        code: "FORBIDDEN",
        message: "Board access revoked",
      });
      try { socket.close(4003, "Access revoked"); } catch { /* already closed */ }
      return;
    }

    if (data.type === "sync") {
      const since =
        typeof data.since === "number" && Number.isSafeInteger(data.since) && data.since >= 0
          ? data.since
          : 0;
      const snap = this.snapshot(attachment.boardId, attachment.workspaceId);
      const { operations, truncated } = this.readOperationsSince(since);
      this.safeSend(socket, {
        type: "replay",
        schemaVersion: OPERATION_SCHEMA_VERSION,
        fromRevision: since,
        revision: snap.revision,
        operations,
        truncated,
      });
      return;
    }

    if (data.type === "presence") {
      if (!isPresencePayload(data)) {
        this.safeSend(socket, {
          type: "error",
          code: "INVALID_PRESENCE",
          message: "Invalid presence payload",
        });
        return;
      }
      const now = Date.now();
      const prev = attachment.presence;
      const selectionChanged =
        !prev ||
        prev.selectedInstanceId !== data.selectedInstanceId ||
        prev.selectedTarget !== data.selectedTarget;
      if (
        shouldThrottlePresence(
          attachment.lastPresenceAt,
          now,
          selectionChanged,
          SERVER_PRESENCE_MIN_INTERVAL_MS,
        )
      ) {
        return;
      }
      const entry = createPresenceEntry(
        {
          clientId: attachment.clientId,
          userId: attachment.userId,
          userName: attachment.userName,
          role,
          x: data.x,
          y: data.y,
          selectedInstanceId: data.selectedInstanceId,
          selectedTarget: data.selectedTarget,
        },
        now,
        PRESENCE_TTL_MS,
      );
      socket.serializeAttachment({
        ...attachment,
        role,
        presence: entry,
        lastPresenceAt: now,
      });
      this.broadcast({ type: "presence", entry }, socket);
      await this.scheduleNextPresenceAlarm(now);
      return;
    }

    if (data.type === "operation") {
      const rawOp = data.op as Record<string, unknown> | undefined;
      const opId = rawOp && typeof rawOp.id === "string" ? rawOp.id.slice(0, 80) : undefined;
      if (!isOperation(data.op)) {
        this.safeSend(socket, {
          type: "error",
          code: "INVALID_OPERATION",
          message: "Operation failed schema validation",
          opId,
        });
        return;
      }
      if (!canPerformOperation(role, data.op)) {
        this.safeSend(socket, {
          type: "error",
          code: "FORBIDDEN",
          message: `Role '${role}' cannot perform '${data.op.type}'`,
          opId: data.op.id,
        });
        return;
      }
      const limit = this.checkActorRateLimit(attachment.userId);
      if (!limit.allowed) {
        this.safeSend(socket, {
          type: "error",
          code: "RATE_LIMITED",
          message: `Rate limit exceeded; retry in ${limit.retryAfterMs}ms`,
          opId: data.op.id,
        });
        return;
      }
      const verified = await this.authorizeAndStampOperation(data.op);
      if (!verified.ok) {
        this.safeSend(socket, {
          type: "error",
          code: verified.code,
          message: verified.message,
          opId: data.op.id,
        });
        return;
      }
      const actor: AuthUser = {
        id: attachment.userId,
        name: attachment.userName,
        email: "",
        workspaceId: attachment.workspaceId,
      };
      const result = this.persistOperation(verified.op, actor, attachment.boardId);
      const message: RoomMessage = {
        type: "applied",
        schemaVersion: OPERATION_SCHEMA_VERSION,
        op: result.op,
        revision: result.revision,
        actorId: actor.id,
        appliedAt: result.appliedAt,
        duplicate: result.duplicate,
        conflict: result.conflict,
      };
      if (result.duplicate) {
        this.safeSend(socket, message);
      } else {
        this.broadcast(message);
      }
      return;
    }

    this.safeSend(socket, {
      type: "error",
      code: "UNKNOWN_MESSAGE",
      message: "Unsupported message type",
    });
  }

  async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void> {
    this.handleDisconnect(socket);
    if (code !== 1006 && socket.readyState !== WebSocket.CLOSED) {
      try { socket.close(code, reason); } catch { /* already closed */ }
    }
  }

  async webSocketError(socket: WebSocket): Promise<void> {
    this.handleDisconnect(socket);
  }

  private handleDisconnect(socket: WebSocket) {
    const attachment = this.getAttachment(socket);
    if (attachment) {
      socket.serializeAttachment({ ...attachment, presence: null });
      this.broadcast({ type: "presence-left", clientId: attachment.clientId }, socket);
    }
  }

  private safeSend(socket: WebSocket, message: RoomMessage) {
    try {
      socket.send(JSON.stringify(message));
    } catch {
      /* disconnected peer */
    }
  }

  private broadcast(message: RoomMessage, except?: WebSocket) {
    const text = JSON.stringify(message);
    for (const peer of this.ctx.getWebSockets()) {
      if (peer !== except) {
        try {
          peer.send(text);
        } catch {
          /* disconnected peer */
        }
      }
    }
  }
}
