import app from "virtual:solid-ssr-handler";
import {
  buildSessionCookie,
  clearSessionCookie,
  extractAuthToken,
  findSeededUser,
  isLocalDevRequest,
  resolveSigningSecret,
  signSessionToken,
  verifySessionToken,
} from "./lib/auth";
import { COMPATIBILITY_MATRIX } from "./lib/compatibility";
import { canPublishPackages, SEEDED_MEMBERS } from "./lib/permissions";
import { isShareToken } from "./lib/share";
export { BoardRoom } from "./room";
export { ComponentRegistry } from "./registry";

type RoomNamespace = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
};
type WorkerEnv = {
  SESSION_SECRET?: string;
  AUTH0_DOMAIN?: string;
  AUTH0_AUDIENCE?: string;
};
type WorkerContext = {
  exports: {
    BoardRoom: RoomNamespace;
    ComponentRegistry: RoomNamespace;
  };
};

const BOARD_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
const REGISTRY_ROOM_NAME = "global-component-registry";

function parseBoardPath(pathname: string): { boardId: string; subpath: string } | null {
  if (!pathname.startsWith("/api/boards/")) return null;
  const rest = pathname.slice("/api/boards/".length);
  const slashIndex = rest.indexOf("/");
  if (slashIndex === -1) return { boardId: rest, subpath: "" };
  return { boardId: rest.slice(0, slashIndex), subpath: rest.slice(slashIndex) };
}

function noStoreJson(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function stripCraftHeaders(source: Headers): Headers {
  const headers = new Headers(source);
  for (const key of [...headers.keys()]) {
    if (key.toLowerCase().startsWith("x-craft-")) headers.delete(key);
  }
  return headers;
}

async function handleAuthRoute(
  request: Request,
  url: URL,
  env: WorkerEnv | undefined,
): Promise<Response> {
  const devAuthEnabled = isLocalDevRequest(import.meta.env.DEV, url.hostname);
  const secret = resolveSigningSecret(env?.SESSION_SECRET, import.meta.env.DEV, url.hostname);
  const secure = url.protocol === "https:";

  if (url.pathname === "/api/auth/me") {
    if (request.method !== "GET") return noStoreJson({ error: "Method not allowed" }, 405);
    const token = extractAuthToken(request);
    const user = secret && token ? await verifySessionToken(token, secret) : null;
    return noStoreJson({
      authenticated: user !== null,
      user,
      devAuthEnabled,
      ...(devAuthEnabled
        ? {
            seededUsers: SEEDED_MEMBERS.map((member) => ({
              userId: member.userId,
              name: member.name,
              email: member.email,
              role: member.role,
            })),
          }
        : {}),
    });
  }

  if (url.pathname === "/api/auth/session") {
    if (request.method !== "POST") return noStoreJson({ error: "Method not allowed" }, 405);
    if (!devAuthEnabled || !secret) {
      return noStoreJson({ error: "Auth0 authentication is required in production" }, 401);
    }
    let body: { email?: unknown; userId?: unknown };
    try {
      const text = await request.text();
      if (text.length > 4096) return noStoreJson({ error: "Payload too large" }, 413);
      body = JSON.parse(text) as { email?: unknown; userId?: unknown };
    } catch {
      return noStoreJson({ error: "Invalid JSON body" }, 400);
    }
    const identifier =
      typeof body.userId === "string"
        ? body.userId
        : typeof body.email === "string"
          ? body.email
          : "";
    const user = findSeededUser(identifier);
    if (!user) return noStoreJson({ error: "Unknown development user" }, 400);
    const token = await signSessionToken(user, secret);
    return noStoreJson(
      { user, token },
      200,
      { "Set-Cookie": buildSessionCookie(token, secure) },
    );
  }

  if (url.pathname === "/api/auth/logout") {
    if (request.method !== "POST") return noStoreJson({ error: "Method not allowed" }, 405);
    return noStoreJson(
      { ok: true },
      200,
      { "Set-Cookie": clearSessionCookie(secure) },
    );
  }

  return noStoreJson({ error: "Not found" }, 404);
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: WorkerContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/compatibility" && request.method === "GET") {
      return noStoreJson(COMPATIBILITY_MATRIX);
    }

    if (url.pathname.startsWith("/api/auth/")) {
      return handleAuthRoute(request, url, env);
    }

    if (url.pathname === "/api/packages" || url.pathname.startsWith("/api/packages/")) {
      const secret = resolveSigningSecret(env?.SESSION_SECRET, import.meta.env.DEV, url.hostname);
      if (!secret) {
        return noStoreJson({ error: "Auth0 board access is not configured" }, 401);
      }
      const token = extractAuthToken(request);
      const user = await verifySessionToken(token, secret);
      const shareParam = url.searchParams.get("share");
      const boardParam = url.searchParams.get("board");

      if (url.pathname === "/api/packages/audit") {
        if (!user) return noStoreJson({ error: "Authentication required" }, 401);
        const member = SEEDED_MEMBERS.find((entry) => entry.userId === user.id);
        if (!member || !canPublishPackages(member.role)) {
          return noStoreJson({ error: "Only owners and editors can view registry audit logs", code: "FORBIDDEN" }, 403);
        }
        const registry = ctx.exports.ComponentRegistry;
        return registry.get(registry.idFromName(REGISTRY_ROOM_NAME)).fetch(request);
      }

      if (request.method === "POST") {
        if (!user) return noStoreJson({ error: "Authentication required" }, 401);
        const member = SEEDED_MEMBERS.find((entry) => entry.userId === user.id);
        if (!member || !canPublishPackages(member.role)) {
          return noStoreJson(
            { error: "Only owners and editors can publish packages", code: "FORBIDDEN" },
            403,
          );
        }
      } else if (!user) {
        if (!isShareToken(shareParam) || !boardParam || !BOARD_ID_PATTERN.test(boardParam)) {
          return noStoreJson({ error: "Authentication required" }, 401);
        }
        const verifyUrl = new URL("https://room.internal/internal/verify-share");
        verifyUrl.searchParams.set("share", shareParam);
        const bundleMatch = /^\/api\/packages\/([^/]+)\/([^/]+)\/bundle\.js$/.exec(url.pathname);
        if (bundleMatch) {
          try {
            verifyUrl.searchParams.set("packageName", decodeURIComponent(bundleMatch[1]));
            verifyUrl.searchParams.set("version", decodeURIComponent(bundleMatch[2]));
          } catch {
            return noStoreJson({ error: "Invalid package URL encoding" }, 400);
          }
        }
        const room = ctx.exports.BoardRoom;
        const verifyRes = await room.get(room.idFromName(boardParam)).fetch(new Request(verifyUrl.toString()));
        if (!verifyRes.ok) {
          const err = (await verifyRes.json().catch(() => ({}))) as { reason?: string; code?: string };
          return noStoreJson(
            { error: err.reason || "Share link cannot access this package", code: err.code || "FORBIDDEN" },
            verifyRes.status,
          );
        }
        const verifyData = (await verifyRes.json()) as { pinnedPackages?: string[] };
        if (url.pathname === "/api/packages") {
          const filteredUrl = new URL(url.toString());
          filteredUrl.searchParams.set("pinnedOnly", "1");
          filteredUrl.searchParams.set("pinned", JSON.stringify(verifyData.pinnedPackages ?? []));
          const registry = ctx.exports.ComponentRegistry;
          return registry
            .get(registry.idFromName(REGISTRY_ROOM_NAME))
            .fetch(new Request(filteredUrl.toString(), { method: "GET" }));
        }
      }

      const headers = stripCraftHeaders(request.headers);
      if (user) {
        headers.set("x-craft-user-id", user.id);
        headers.set("x-craft-user-name", user.name);
        headers.set("x-craft-user-email", user.email);
        headers.set("x-craft-workspace-id", user.workspaceId);
      }
      const registry = ctx.exports.ComponentRegistry;
      return registry.get(registry.idFromName(REGISTRY_ROOM_NAME)).fetch(new Request(request, { headers }));
    }

    const parsed = parseBoardPath(url.pathname);
    if (parsed) {
      if (!BOARD_ID_PATTERN.test(parsed.boardId)) {
        return noStoreJson({ error: "Invalid board ID" }, 400);
      }
      const validSubpath =
        [
          "",
          "/snapshot",
          "/operations",
          "/members",
          "/share-links",
          "/history",
          "/restore",
          "/export",
          "/import",
          "/audit",
          "/metrics",
        ].includes(parsed.subpath) ||
        /^\/share-links\/[a-zA-Z0-9_-]{1,80}$/.test(parsed.subpath);
      if (!validSubpath) {
        return noStoreJson({ error: "Not found" }, 404);
      }
      const secret = resolveSigningSecret(env?.SESSION_SECRET, import.meta.env.DEV, url.hostname);
      if (!secret) {
        return noStoreJson({ error: "Auth0 board access is not configured" }, 401);
      }
      const token = extractAuthToken(request);
      const user = await verifySessionToken(token, secret);
      const shareParam = url.searchParams.get("share");

      const headers = stripCraftHeaders(request.headers);
      if (user) {
        headers.set("x-craft-user-id", user.id);
        headers.set("x-craft-user-name", user.name);
        headers.set("x-craft-user-email", user.email);
        headers.set("x-craft-workspace-id", user.workspaceId);
      } else if (isShareToken(shareParam)) {
        headers.set("x-craft-share-token", shareParam);
      } else {
        return noStoreJson({ error: "Authentication required" }, 401);
      }
      headers.set("x-craft-board-id", parsed.boardId);

      const forwarded = new Request(request, { headers });
      const room = ctx.exports.BoardRoom;
      return room.get(room.idFromName(parsed.boardId)).fetch(forwarded);
    }

    return app.fetch(request, env, ctx);
  },
};
