import app from "virtual:solid-ssr-handler";
export { BoardRoom } from "./room";

type RoomNamespace = { idFromName(name: string): unknown; get(id: unknown): { fetch(request: Request): Promise<Response> } };
type WorkerContext = { exports: { BoardRoom: RoomNamespace } };

export default {
  async fetch(request: Request, env: unknown, ctx: WorkerContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/boards/")) {
      const boardId = url.pathname.slice("/api/boards/".length);
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(boardId)) return new Response("Invalid board ID", { status: 400 });
      // OAuth is intentionally deferred. The development room is unavailable on deployed domains.
      if (!(import.meta.env.DEV && ["localhost", "127.0.0.1"].includes(url.hostname))) {
        return Response.json({ error: "Auth0 board access is not configured" }, { status: 401 });
      }
      const room = ctx.exports.BoardRoom;
      return room.get(room.idFromName(boardId)).fetch(request);
    }
    return app.fetch(request, env, ctx);
  },
};
