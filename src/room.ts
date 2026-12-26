import { DurableObject } from "cloudflare:workers";
import { initialBoard, type Board } from "./lib/board";
import { applyOperation, isOperation, type Operation, type RoomMessage } from "./lib/protocol";

export class BoardRoom extends DurableObject<unknown> {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS board (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, json TEXT NOT NULL)");
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, revision INTEGER NOT NULL)");
    this.ctx.storage.sql.exec("INSERT OR IGNORE INTO board (id, revision, json) VALUES (1, 0, ?)", JSON.stringify(initialBoard));
  }

  private snapshot(): { board: Board; revision: number } {
    const row = this.ctx.storage.sql.exec<{ revision: number; json: string }>("SELECT revision, json FROM board WHERE id = 1").one();
    return { board: JSON.parse(row.json) as Board, revision: row.revision };
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ clientId: new URL(request.url).searchParams.get("client") || crypto.randomUUID() });
      server.send(JSON.stringify({ type: "snapshot", ...this.snapshot() } satisfies RoomMessage));
      return new Response(null, { status: 101, webSocket: client });
    }
    if (request.method === "GET") return Response.json({ type: "snapshot", ...this.snapshot() } satisfies RoomMessage, { headers: { "Cache-Control": "no-store" } });
    return new Response("Method not allowed", { status: 405 });
  }

  async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== "string" || raw.length > 8192) return;
    let data: Record<string, unknown>;
    try { data = JSON.parse(raw) as Record<string, unknown>; } catch { return; }
    if (data.type === "presence") {
      const x = Number(data.x), y = Number(data.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const clientId = String((socket.deserializeAttachment() as { clientId?: string } | null)?.clientId || "guest");
      this.broadcast({ type: "presence", clientId, x, y }, socket);
      return;
    }
    if (data.type !== "operation" || !isOperation(data.op)) return;
    const op = data.op as Operation;
    const current = this.snapshot();
    if (this.ctx.storage.sql.exec("SELECT id FROM operations WHERE id = ?", op.id).toArray().length) {
      socket.send(JSON.stringify({ type: "snapshot", ...current } satisfies RoomMessage));
      return;
    }
    const next = applyOperation(current.board, op);
    const revision = current.revision + 1;
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("UPDATE board SET revision = ?, json = ? WHERE id = 1", revision, JSON.stringify(next));
      this.ctx.storage.sql.exec("INSERT INTO operations (id, revision) VALUES (?, ?)", op.id, revision);
    });
    this.broadcast({ type: "applied", op, revision });
  }

  async webSocketClose(socket: WebSocket, code: number, reason: string) {
    const clientId = String((socket.deserializeAttachment() as { clientId?: string } | null)?.clientId || "guest");
    this.broadcast({ type: "presence-left", clientId }, socket);
    if (code !== 1006 && socket.readyState !== WebSocket.CLOSED) socket.close(code, reason);
  }

  private broadcast(message: RoomMessage, except?: WebSocket) {
    const text = JSON.stringify(message);
    for (const peer of this.ctx.getWebSockets()) if (peer !== except) { try { peer.send(text); } catch { /* disconnected peer */ } }
  }
}
