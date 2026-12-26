import { describe, expect, it } from "vitest";
import {
  buildSessionCookie,
  clearSessionCookie,
  extractAuthToken,
  findSeededUser,
  isLocalDevRequest,
  parseCookies,
  resolveSigningSecret,
  SESSION_COOKIE_NAME,
  signSessionToken,
  verifySessionToken,
  type AuthUser,
} from "../../src/lib/auth";
import { auth0Ready, auth0Settings, readAuth0Settings } from "../../src/lib/auth-config";

const user: AuthUser = {
  id: "user-ada",
  name: "Ada Lovelace",
  email: "ada@craft.dev",
  workspaceId: "default-workspace",
};

describe("session token signing and verification", () => {
  it("signs and verifies a valid token", async () => {
    const token = await signSessionToken(user, "secret-1", 10_000, 60);
    expect(await verifySessionToken(token, "secret-1", 20_000)).toEqual(user);
  });

  it("rejects null, malformed, tampered, wrong-secret, and expired tokens", async () => {
    const token = await signSessionToken(user, "secret-1", 10_000, 60);
    const [body, sig] = token.split(".");
    expect(await verifySessionToken(null, "secret-1")).toBeNull();
    expect(await verifySessionToken("not-a-token", "secret-1")).toBeNull();
    expect(await verifySessionToken(`${body}.!!!`, "secret-1")).toBeNull();
    expect(await verifySessionToken(`${body}.a`, "secret-1")).toBeNull();
    expect(await verifySessionToken(token, "wrong-secret", 20_000)).toBeNull();
    expect(await verifySessionToken(`${body}.${sig.slice(0, -1)}A`, "secret-1", 20_000)).toBeNull();
    expect(await verifySessionToken(`${body}.${sig}AAA`, "secret-1", 20_000)).toBeNull();
    expect(await verifySessionToken(token, "secret-1", 80_000)).toBeNull();

    // Valid signature over non-JSON body.
    const rawKey = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode("secret-1"),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const badJsonBody = btoa("not-json").replaceAll("=", "");
    const badJsonSig = btoa(
      String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", rawKey, new TextEncoder().encode(badJsonBody)))),
    )
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
    expect(await verifySessionToken(`${badJsonBody}.${badJsonSig}`, "secret-1")).toBeNull();

    // Valid signature over null JSON and incomplete payload.
    const nullBody = btoa("null").replaceAll("=", "");
    const nullSig = btoa(
      String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", rawKey, new TextEncoder().encode(nullBody)))),
    )
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
    expect(await verifySessionToken(`${nullBody}.${nullSig}`, "secret-1")).toBeNull();

    const incompleteBody = btoa(JSON.stringify({ sub: "u1" })).replaceAll("=", "");
    const incompleteSig = btoa(
      String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", rawKey, new TextEncoder().encode(incompleteBody)))),
    )
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
    expect(await verifySessionToken(`${incompleteBody}.${incompleteSig}`, "secret-1")).toBeNull();

    // Cover base64url length % 4 === 2 padding branch.
    const twoPadUser: AuthUser = { id: "a", name: "b", email: "c@d.e", workspaceId: "w" };
    const token2 = await signSessionToken(twoPadUser, "secret-1", 10_000, 60);
    expect(await verifySessionToken(token2, "secret-1", 20_000)).toEqual(twoPadUser);

    // Cover base64url length % 4 === 3 padding branch.
    const threePadUser: AuthUser = { id: "ab", name: "b", email: "c@d.e", workspaceId: "w" };
    const token3 = await signSessionToken(threePadUser, "secret-1", 10_000, 60);
    expect(await verifySessionToken(token3, "secret-1", 20_000)).toEqual(threePadUser);
  });
});

describe("cookies, extraction, and environment guards", () => {
  it("parses cookies safely including malformed percent-encoding", () => {
    expect(parseCookies(null)).toEqual({});
    expect(parseCookies("noequals; =empty; a=1; b=hello%20world; bad=%E0%A4%A")).toEqual({
      a: "1",
      b: "hello world",
      bad: "%E0%A4%A",
    });
  });

  it("extracts auth tokens from Bearer header, cookie, or query string", () => {
    expect(
      extractAuthToken(
        new Request("http://127.0.0.1/api", {
          headers: { Authorization: "Bearer header-tok" },
        }),
      ),
    ).toBe("header-tok");
    expect(
      extractAuthToken(
        new Request("http://127.0.0.1/api", {
          headers: { Authorization: "Bearer   " },
        }),
      ),
    ).toBeNull();
    expect(
      extractAuthToken(
        new Request("http://127.0.0.1/api", {
          headers: { Cookie: `${SESSION_COOKIE_NAME}=cookie-tok` },
        }),
      ),
    ).toBe("cookie-tok");
    expect(extractAuthToken(new Request("http://127.0.0.1/api?token=query-tok"))).toBe("query-tok");
    expect(extractAuthToken(new Request("http://127.0.0.1/api?token=   "))).toBeNull();
  });

  it("builds and clears session cookies", () => {
    expect(buildSessionCookie("abc", false)).toContain(`${SESSION_COOKIE_NAME}=abc`);
    expect(buildSessionCookie("abc", false)).not.toContain("Secure");
    expect(buildSessionCookie("abc", true, 30)).toContain("Secure");
    expect(clearSessionCookie(true)).toContain("Max-Age=0");
  });

  it("resolves local dev mode, signing secret, and seeded users", () => {
    expect(isLocalDevRequest(true, "127.0.0.1")).toBe(true);
    expect(isLocalDevRequest(true, "localhost")).toBe(true);
    expect(isLocalDevRequest(true, "example.com")).toBe(false);
    expect(isLocalDevRequest(false, "127.0.0.1")).toBe(false);

    expect(resolveSigningSecret(" env-secret ", false, "example.com")).toBe("env-secret");
    expect(resolveSigningSecret(undefined, true, "127.0.0.1")).toBeTruthy();
    expect(resolveSigningSecret(undefined, false, "example.com")).toBeNull();

    expect(findSeededUser("user-ada")).toEqual(user);
    expect(findSeededUser("ADA@CRAFT.DEV")).toEqual(user);
    expect(findSeededUser(" ")).toBeNull();
    expect(findSeededUser("unknown@example.com")).toBeNull();
  });
});

describe("auth0 config helper", () => {
  it("reads Auth0 settings and computes readiness", () => {
    expect(readAuth0Settings({})).toEqual({
      domain: "",
      clientId: "",
      audience: "",
      ready: false,
    });
    expect(
      readAuth0Settings({
        VITE_AUTH0_DOMAIN: " tenant.auth0.com ",
        VITE_AUTH0_CLIENT_ID: "client",
        VITE_AUTH0_AUDIENCE: "https://api.craft.dev",
      }),
    ).toEqual({
      domain: "tenant.auth0.com",
      clientId: "client",
      audience: "https://api.craft.dev",
      ready: true,
    });
    expect(auth0Settings.ready).toBe(auth0Ready);
  });
});
