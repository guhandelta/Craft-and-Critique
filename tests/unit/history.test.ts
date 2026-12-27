import { describe, expect, it } from "vitest";
import { createInitialBoard, DEFAULT_INSTANCE_ID, PIN_SCHEMA_VERSION, type Pin } from "../../src/lib/board";
import {
  MAX_HISTORY_SNAPSHOTS,
  previewUpgradeDetachedPins,
  summarizeOperation,
} from "../../src/lib/history";

const pin: Pin = {
  schemaVersion: PIN_SCHEMA_VERSION,
  id: "p1",
  instanceId: DEFAULT_INSTANCE_ID,
  target: "eyebrow",
  targetPath: ["card", "eyebrow"],
  needsReattachment: false,
  fallbackX: 0,
  fallbackY: 0,
  text: "Note",
  authorId: "u1",
  authorName: "Ada",
  createdAt: 1,
  resolved: false,
  resolvedBy: null,
  replies: [],
};

describe("history helpers", () => {
  it("summarizes every v4 operation type", () => {
    const board = createInitialBoard();
    expect(MAX_HISTORY_SNAPSHOTS).toBe(200);
    expect(summarizeOperation({ schemaVersion: 4, id: "1", type: "add-instance", instance: board.instances[0] })).toContain("Placed");
    expect(summarizeOperation({ schemaVersion: 4, id: "2", type: "upgrade-instance", instanceId: "i1", packageName: "@craft/a", packageVersion: "2.0.0", tagName: "t", bundleUrl: "/api/packages/a/2.0.0/bundle.js", integrity: "s", presentCritiqueIds: [] })).toContain("v2.0.0");
    expect(summarizeOperation({ schemaVersion: 4, id: "3", type: "remove-instance", instanceId: "i1" })).toContain("Removed");
    expect(summarizeOperation({ schemaVersion: 4, id: "4", type: "move-instance", instanceId: "i1", x: 1, y: 2 })).toContain("(1, 2)");
    expect(summarizeOperation({ schemaVersion: 4, id: "5", type: "resize-instance", instanceId: "i1", width: 440 })).toContain("440px");
    expect(summarizeOperation({ schemaVersion: 4, id: "6", type: "set-token", instanceId: "i1", tokenPreset: "slate" })).toContain("slate");
    expect(summarizeOperation({ schemaVersion: 4, id: "7", type: "add-pin", pin })).toContain("#eyebrow");
    expect(summarizeOperation({ schemaVersion: 4, id: "8", type: "reply-pin", pinId: "pin-12345678", reply: { id: "r", authorId: "u", authorName: "A", text: "ok", createdAt: 1 } })).toContain("Replied");
    expect(summarizeOperation({ schemaVersion: 4, id: "9", type: "resolve-pin", pinId: "pin-1234", resolved: true })).toContain("Resolved");
    expect(summarizeOperation({ schemaVersion: 4, id: "10", type: "resolve-pin", pinId: "pin-1234", resolved: false })).toContain("Reopened");
    expect(summarizeOperation({ schemaVersion: 4, id: "11", type: "reattach-pin", pinId: "p1", target: "badge", targetPath: ["badge"], fallbackX: 0, fallbackY: 0 })).toContain("#badge");
    expect(summarizeOperation({ schemaVersion: 4, id: "12", type: "record-findings", instanceId: "i1", findings: [] })).toContain("0 check findings");
    expect(summarizeOperation({ schemaVersion: 4, id: "13", type: "triage-finding", findingId: "f1", status: "dismissed", reason: "ok" })).toContain("dismissed");
    expect(summarizeOperation({ schemaVersion: 4, id: "14", type: "restore-snapshot", targetRevision: 3, board })).toContain("rev 3");
    expect(summarizeOperation({ schemaVersion: 4, id: "15", type: "reset" })).toContain("Reset");
  });

  it("previews attached vs detached pins on upgrade", () => {
    const p2: Pin = { ...pin, id: "p2", target: "heading" };
    const p3: Pin = { ...pin, id: "p3", instanceId: "other-inst" };
    const preview = previewUpgradeDetachedPins([pin, p2, p3], DEFAULT_INSTANCE_ID, ["card", "heading"]);
    expect(preview.attached.map((p) => p.id)).toEqual(["p2"]);
    expect(preview.detached.map((p) => p.id)).toEqual(["p1"]);
  });
});
