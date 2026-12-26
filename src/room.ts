import { DurableObject } from "cloudflare:workers";
import type { AuthUser } from "./lib/auth";
import {
  BOARD_SCHEMA_VERSION,
  createInitialBoard,
  DEFAULT_BOARD_ID,
  DEFAULT_WORKSPACE_ID,
  migrateBoard,
  OPERATION_SCHEMA_VERSION,
  type Board,
} from "./lib/board";
import {
  canManageMembers,
  canPerformOperation,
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

const MAX_PAYLOAD_BYTES = 16_384;
const MAX_REPLAY_LIMIT = 500;

type SocketAttachment = {
  clientId: string;
  boardId: string;
  userId: string;
  userName: string;
  workspaceId: string;
  role: BoardRole;
  presence: PresenceEntry | null;
  lastPresenceAt: number;
};

type ActorContext = {
  user: AuthUser;
  boardId: string;
};

function noStoreJson(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function readActorFromRequest(request: Request): ActorContext | null {
  const id = request.headers.get("x-craft-user-id");
  const name = request.headers.get("x-craft-user-name");
  const email = request.headers.get("x-craft-user-email");
  const workspaceId = request.headers.get("x-craft-workspace-id");
  const boardId = request.headers.get("x-craft-board-id");
  if (!id || !name || !email || !workspaceId || !boardId) return null;
  return { user: { id, name, email, workspaceId }, boardId };
}

function parseSubpath(pathname: string): string {
  const prefix = "/api/boards/";
  if (!pathname.startsWith(prefix)) return "";
  const rest = pathname.slice(prefix.length);
  const slashIndex = rest.indexOf("/");
  return slashIndex === -1 ? "" : rest.slice(slashIndex);
}

function parseNonNegativeInt(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return 0;
  if (!/^\d+$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export class BoardRoom extends DurableObject<unknown> {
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
    }

    const opCols = sql.exec<{ name: string }>("PRAGMA table_info(operations)").toArray();
    if (opCols.length > 0 && !opCols.some((col) => col.name === "op_json")) {
      sql.exec("DROP TABLE operations");
    }
    sql.exec(
      "CREATE TABLE IF NOT EXISTS operations (revision INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, actor_id TEXT NOT NULL, applied_at INTEGER NOT NULL, op_json TEXT NOT NULL)",
    );

    sql.exec(
      "CREATE TABLE IF NOT EXISTS workspace_members (workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY (workspace_id, user_id))",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS board_members (user_id TEXT PRIMARY KEY, role TEXT NOT NULL)",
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
        board: current.board,
      };
    }

    const now = Date.now();
    const stamped = stampOperationActor(rawOp, { id: actor.id, name: actor.name }, now);
    const next = applyOperation(current.board, stamped);
    const revision = current.revision + 1;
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
    });
    return { op: stamped, revision, appliedAt: now, duplicate: false, board: next };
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
    const actor = readActorFromRequest(request);
    if (!actor) return noStoreJson({ error: "Authentication required" }, 401);

    const role = this.resolveRole(actor.user.id, actor.user.workspaceId);
    if (!role) return noStoreJson({ error: "Forbidden", code: "FORBIDDEN" }, 403);

    const url = new URL(request.url);
    const subpath = parseSubpath(url.pathname);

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
          presence: null,
          lastPresenceAt: 0,
        };
        this.ctx.acceptWebSocket(server);
        server.serializeAttachment(attachment);

        const snap = this.snapshot(actor.boardId, actor.user.workspaceId);
        const members = this.listMembers(actor.user.workspaceId);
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
        members: this.listMembers(actor.user.workspaceId),
        presence: this.collectActivePresence(Date.now()),
      } satisfies RoomMessage);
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
        const candidate = "op" in (parsed as Record<string, unknown>)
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
        const result = this.persistOperation(candidate, actor.user, actor.boardId);
        const appliedMessage: RoomMessage = {
          type: "applied",
          schemaVersion: OPERATION_SCHEMA_VERSION,
          op: result.op,
          revision: result.revision,
          actorId: actor.user.id,
          appliedAt: result.appliedAt,
          duplicate: result.duplicate,
        };
        if (!result.duplicate) {
          this.broadcast(appliedMessage);
        }
        return noStoreJson(appliedMessage, 200);
      }
      return noStoreJson({ error: "Method not allowed" }, 405);
    }

    if (subpath === "/members") {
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
        const updatedMembers = this.listMembers(actor.user.workspaceId);
        const updatedSelfRole = this.resolveRole(actor.user.id, actor.user.workspaceId) ?? role;
        for (const peer of this.ctx.getWebSockets()) {
          const att = this.getAttachment(peer);
          if (!att) continue;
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

    return noStoreJson({ error: "Not found" }, 404);
  }

  async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== "string" || raw.length > MAX_PAYLOAD_BYTES) {
      this.safeSend(socket, {
        type: "error",
        code: "PAYLOAD_TOO_LARGE",
        message: "Message must be UTF-8 text under 16 KB",
      });
      return;
    }

    const data = safeJsonParse(raw) as Record<string, unknown> | null;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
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

    const role = this.resolveRole(attachment.userId, attachment.workspaceId);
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
      const actor: AuthUser = {
        id: attachment.userId,
        name: attachment.userName,
        email: "",
        workspaceId: attachment.workspaceId,
      };
      const result = this.persistOperation(data.op, actor, attachment.boardId);
      const message: RoomMessage = {
        type: "applied",
        schemaVersion: OPERATION_SCHEMA_VERSION,
        op: result.op,
        revision: result.revision,
        actorId: actor.id,
        appliedAt: result.appliedAt,
        duplicate: result.duplicate,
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

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
