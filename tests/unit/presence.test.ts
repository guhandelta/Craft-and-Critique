import { describe, expect, it } from "vitest";
import {
  createPresenceEntry,
  pruneExpiredPresence,
  removePresence,
  shouldThrottlePresence,
  upsertPresence,
} from "../../src/lib/presence";

describe("presence helpers", () => {
  it("creates entries with expiry", () => {
    const entry = createPresenceEntry(
      {
        clientId: "c1",
        userId: "u1",
        userName: "Ada",
        role: "owner",
        x: 10,
        y: 20,
        selectedInstanceId: "i1",
        selectedTarget: "heading",
      },
      1_000,
      5_000,
    );
    expect(entry.updatedAt).toBe(1_000);
    expect(entry.expiresAt).toBe(6_000);
  });

  it("uses default TTL when omitted", () => {
    const entry = createPresenceEntry(
      {
        clientId: "c1",
        userId: "u1",
        userName: "Ada",
        role: "owner",
        x: 0,
        y: 0,
        selectedInstanceId: null,
        selectedTarget: null,
      },
      1_000,
    );
    expect(entry.expiresAt).toBeGreaterThan(1_000);
  });

  it("throttles pointer spam while bypassing on selection changes", () => {
    expect(shouldThrottlePresence(0, 100, false)).toBe(false);
    expect(shouldThrottlePresence(100, 120, false, 60)).toBe(true);
    expect(shouldThrottlePresence(100, 160, false, 60)).toBe(false);
    expect(shouldThrottlePresence(100, 120, true, 60)).toBe(false);
  });

  it("upserts, prunes expired entries, and removes disconnected peers", () => {
    const e1 = createPresenceEntry(
      {
        clientId: "c1",
        userId: "u1",
        userName: "Ada",
        role: "owner",
        x: 0,
        y: 0,
        selectedInstanceId: null,
        selectedTarget: null,
      },
      100,
      500,
    );
    const e2 = createPresenceEntry(
      {
        clientId: "c2",
        userId: "u2",
        userName: "Grace",
        role: "editor",
        x: 1,
        y: 1,
        selectedInstanceId: null,
        selectedTarget: null,
      },
      200,
      1_000,
    );
    const e3 = createPresenceEntry(
      {
        clientId: "c3",
        userId: "u3",
        userName: "Linus",
        role: "commenter",
        x: 2,
        y: 2,
        selectedInstanceId: null,
        selectedTarget: null,
      },
      300,
      2_000,
    );

    let map = upsertPresence({}, e1);
    map = upsertPresence(map, e2);
    map = upsertPresence(map, e3);

    const pruned = pruneExpiredPresence(map, 600);
    expect(pruned.expiredClientIds).toEqual(["c1"]);
    expect(Object.keys(pruned.active)).toEqual(["c2", "c3"]);
    expect(pruned.nextExpiryAt).toBe(1_200);

    const noneLeft = pruneExpiredPresence(map, 5_000);
    expect(noneLeft.active).toEqual({});
    expect(noneLeft.nextExpiryAt).toBeNull();

    expect(removePresence(map, "missing")).toBe(map);
    const removed = removePresence(map, "c2");
    expect("c2" in removed).toBe(false);
    expect("c1" in removed).toBe(true);
  });
});
