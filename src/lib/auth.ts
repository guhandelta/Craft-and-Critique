import { SEEDED_MEMBERS, SEEDED_WORKSPACE_ID } from "./permissions";

export type AuthUser = {
  id: string;
  name: string;
  email: string;
  workspaceId: string;
};

type SessionPayload = {
  sub: string;
  name: string;
  email: string;
  wid: string;
  iat: number;
  exp: number;
};

export const SESSION_COOKIE_NAME = "craft_session";
export const SESSION_TTL_SECONDS = 86_400;
const DEV_FALLBACK_SECRET = "craft-local-dev-signing-secret-v02";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromBase64Url(encoded: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(encoded)) return null;
  const padded = encoded.replaceAll("-", "+").replaceAll("_", "/");
  const mod = padded.length % 4;
  if (mod === 1) return null;
  const full = mod === 0 ? padded : padded + "=".repeat(4 - mod);
  const binary = atob(full);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function signSessionToken(
  user: AuthUser,
  secret: string,
  nowMs = Date.now(),
  ttlSeconds = SESSION_TTL_SECONDS,
): Promise<string> {
  const iat = Math.floor(nowMs / 1000);
  const payload: SessionPayload = {
    sub: user.id,
    name: user.name,
    email: user.email,
    wid: user.workspaceId,
    iat,
    exp: iat + ttlSeconds,
  };
  const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
  return `${body}.${toBase64Url(sig)}`;
}

export async function verifySessionToken(
  token: string | null,
  secret: string,
  nowMs = Date.now(),
): Promise<AuthUser | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const sigBytes = fromBase64Url(parts[1]);
  const bodyBytes = fromBase64Url(parts[0]);
  if (!sigBytes || !bodyBytes) return null;

  const key = await importHmacKey(secret);
  const expected = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(parts[0])));
  if (!constantTimeEqual(sigBytes, expected)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bodyBytes));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const payload = parsed as Partial<SessionPayload>;
  const nowSec = Math.floor(nowMs / 1000);
  if (
    typeof payload.sub !== "string" ||
    !payload.sub ||
    typeof payload.name !== "string" ||
    !payload.name ||
    typeof payload.email !== "string" ||
    !payload.email ||
    typeof payload.wid !== "string" ||
    !payload.wid ||
    typeof payload.exp !== "number" ||
    !Number.isFinite(payload.exp) ||
    payload.exp <= nowSec
  ) {
    return null;
  }
  return {
    id: payload.sub,
    name: payload.name,
    email: payload.email,
    workspaceId: payload.wid,
  };
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawValue = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawValue);
    } catch {
      result[key] = rawValue;
    }
  }
  return result;
}

export function extractAuthToken(request: Request): string | null {
  const match = /^Bearer\s+(\S.*)$/i.exec(request.headers.get("Authorization") ?? "");
  if (match) return match[1].trim();
  const cookies = parseCookies(request.headers.get("Cookie"));
  if (cookies[SESSION_COOKIE_NAME]) return cookies[SESSION_COOKIE_NAME];
  const url = new URL(request.url);
  const queryToken = url.searchParams.get("token")?.trim();
  return queryToken || null;
}

export function buildSessionCookie(
  token: string,
  secure: boolean,
  maxAgeSeconds = SESSION_TTL_SECONDS,
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookie(secure: boolean): string {
  return buildSessionCookie("", secure, 0);
}

export function isLocalDevRequest(isDev: boolean, hostname: string): boolean {
  return isDev && (hostname === "localhost" || hostname === "127.0.0.1");
}

export function resolveSigningSecret(
  envSecret: string | undefined,
  isDev: boolean,
  hostname: string,
): string | null {
  const trimmed = envSecret?.trim();
  if (trimmed) return trimmed;
  if (isLocalDevRequest(isDev, hostname)) return DEV_FALLBACK_SECRET;
  return null;
}

export function findSeededUser(identifier: string): AuthUser | null {
  const normalized = identifier.trim().toLowerCase();
  if (!normalized) return null;
  const match = SEEDED_MEMBERS.find(
    (member) => member.userId.toLowerCase() === normalized || member.email.toLowerCase() === normalized,
  );
  if (!match) return null;
  return {
    id: match.userId,
    name: match.name,
    email: match.email,
    workspaceId: SEEDED_WORKSPACE_ID,
  };
}
