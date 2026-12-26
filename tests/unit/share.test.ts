import { describe, expect, it } from "vitest";
import {
  buildShareUrl,
  DEFAULT_SHARE_TTL_MS,
  hashShareToken,
  isShareLinkActive,
  isShareToken,
} from "../../src/lib/share";

describe("share link helpers", () => {
  it("validates share token format", () => {
    expect(isShareToken("abcdef1234567890")).toBe(true);
    expect(isShareToken("short")).toBe(false);
    expect(isShareToken("has spaces inside token")).toBe(false);
    expect(isShareToken(123)).toBe(false);
  });

  it("hashes tokens deterministically with SHA-256 hex", async () => {
    const a = await hashShareToken("abcdef1234567890");
    const b = await hashShareToken("abcdef1234567890");
    const c = await hashShareToken("different1234567890");
    expect(a).toHaveLength(64);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("checks active vs expired vs revoked share links", () => {
    expect(DEFAULT_SHARE_TTL_MS).toBeGreaterThan(0);
    expect(isShareLinkActive(null, 100)).toBe(false);
    expect(isShareLinkActive({ revoked: true, expiresAt: 1000 }, 100)).toBe(false);
    expect(isShareLinkActive({ revoked: false, expiresAt: 100 }, 100)).toBe(false);
    expect(isShareLinkActive({ revoked: false, expiresAt: 1000 }, 100)).toBe(true);
    expect(isShareLinkActive({ revoked: false, expiresAt: Date.now() + 5000 })).toBe(true);
  });

  it("builds reproducible share URLs", () => {
    expect(buildShareUrl("http://127.0.0.1:5173", "welcome-card", "tok12345678901234")).toBe(
      "http://127.0.0.1:5173/?board=welcome-card&share=tok12345678901234",
    );
  });
});
