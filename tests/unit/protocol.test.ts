import { describe, expect, it } from "vitest";
import {
  createInitialBoard,
  DEFAULT_BUNDLE_URL,
  DEFAULT_INSTANCE_ID,
  initialBoard,
  OPERATION_SCHEMA_VERSION,
  PIN_SCHEMA_VERSION,
  type ComponentInstance,
  type Pin,
  type PinReply,
} from "../../src/lib/board";
import { FINDING_SCHEMA_VERSION, type CheckFinding } from "../../src/lib/checks";
import {
  applyOperation,
  applyReplay,
  isOperation,
  isPresencePayload,
  stampOperationActor,
  type Operation,
  type StoredOperation,
} from "../../src/lib/protocol";

const reply: PinReply = { id: "r1", authorId: "user-grace", authorName: "Grace Hopper", text: "Agreed", createdAt: 200 };

const pin: Pin = {
  schemaVersion: PIN_SCHEMA_VERSION,
  id: "p1",
  instanceId: DEFAULT_INSTANCE_ID,
  target: "eyebrow",
  targetPath: ["card", "eyebrow"],
  needsReattachment: false,
  fallbackX: 12,
  fallbackY: 24,
  text: "Please revise",
  authorId: "user-ada",
  authorName: "Ada Lovelace",
  createdAt: 100,
  resolved: false,
  resolvedBy: null,
  replies: [],
};

const secondInstance: ComponentInstance = { ...initialBoard.instances[0], id: "inst-2", title: "Second card", x: 600 };

const finding: CheckFinding = {
  schemaVersion: FINDING_SCHEMA_VERSION,
  id: "f1",
  dedupeKey: "welcome-card-1|1.0.0|360|paper|default|heading|text-contrast",
  instanceId: DEFAULT_INSTANCE_ID,
  packageName: "@craft/welcome-card",
  packageVersion: "1.0.0",
  viewportWidth: 360,
  theme: "paper",
  state: "default",
  target: "heading",
  rule: "text-contrast",
  severity: "pass",
  status: "open",
  resolutionReason: null,
  resolvedBy: null,
  resolvedAt: null,
  measured: "12.00:1",
  expected: ">= 3.0:1",
  message: "Pass",
  checkedAt: 100,
};

describe("applyOperation", () => {
  it("resets and restores snapshots preserving board/workspace IDs", () => {
    const dirty = { ...createInitialBoard("room-1", "ws-9"), pins: [pin], findings: [finding] };
    expect(applyOperation(dirty, { schemaVersion: OPERATION_SCHEMA_VERSION, id: "reset-1", type: "reset" })).toEqual(createInitialBoard("room-1", "ws-9"));

    const restored = applyOperation(dirty, {
      schemaVersion: 4,
      id: "rs-1",
      type: "restore-snapshot",
      targetRevision: 0,
      board: createInitialBoard("other-room", "other-ws"),
    });
    expect(restored.id).toBe("room-1");
    expect(restored.workspaceId).toBe("ws-9");
    expect(restored.pins).toEqual([]);
  });

  it("adds, upgrades, removes instances and triages/deduplicates findings", () => {
    const withSecond = applyOperation(initialBoard, { schemaVersion: 4, id: "add-inst-1", type: "add-instance", instance: secondInstance });
    expect(withSecond.instances).toHaveLength(2);
    expect(applyOperation(withSecond, { schemaVersion: 4, id: "add-dup", type: "add-instance", instance: secondInstance })).toBe(withSecond);

    const withPin = applyOperation(withSecond, { schemaVersion: 4, id: "add-p", type: "add-pin", pin });
    const withFindings = applyOperation(withPin, { schemaVersion: 4, id: "rf-1", type: "record-findings", instanceId: DEFAULT_INSTANCE_ID, findings: [finding] });
    const withFindings2 = applyOperation(withFindings, {
      schemaVersion: 4,
      id: "rf-2",
      type: "record-findings",
      instanceId: "inst-2",
      findings: [{ ...finding, id: "f2", dedupeKey: "inst-2|k", instanceId: "inst-2" }],
    });

    // Triage finding missing is no-op; valid triage resolves/reopens and leaves other findings intact.
    expect(applyOperation(withFindings2, { schemaVersion: 4, id: "tf-miss", type: "triage-finding", findingId: "missing", status: "resolved", reason: "ok" })).toBe(withFindings2);
    const triaged = applyOperation(withFindings2, {
      schemaVersion: 4,
      id: "tf-1",
      type: "triage-finding",
      findingId: "f1",
      status: "resolved",
      reason: "Fixed token",
      resolvedBy: "user-ada",
      resolvedAt: 500,
    });
    expect(triaged.findings[0]).toMatchObject({ status: "resolved", resolutionReason: "Fixed token", resolvedBy: "user-ada", resolvedAt: 500 });
    expect(triaged.findings[1].status).toBe("open");

    const triagedNull = applyOperation(withFindings2, {
      schemaVersion: 4,
      id: "tf-null",
      type: "triage-finding",
      findingId: "f1",
      status: "dismissed",
      reason: "Accepted",
    });
    expect(triagedNull.findings[0]).toMatchObject({ status: "dismissed", resolvedBy: null, resolvedAt: null });

    const reopenedFinding = applyOperation(triaged, {
      schemaVersion: 4,
      id: "tf-reopen",
      type: "triage-finding",
      findingId: "f1",
      status: "open",
      reason: "",
    });
    expect(reopenedFinding.findings[0]).toMatchObject({ status: "open", resolutionReason: null, resolvedBy: null, resolvedAt: null });

    // Upgrade missing instance is no-op.
    expect(applyOperation(withFindings2, { schemaVersion: 4, id: "up-miss", type: "upgrade-instance", instanceId: "missing", packageName: "@craft/welcome-card", packageVersion: "2.0.0", tagName: "critique-welcome-card-2-0-0", bundleUrl: DEFAULT_BUNDLE_URL, integrity: "sha256-abc", presentCritiqueIds: ["card", "badge"] })).toBe(withFindings2);
    const upgraded = applyOperation(withFindings2, { schemaVersion: 4, id: "up-1", type: "upgrade-instance", instanceId: DEFAULT_INSTANCE_ID, packageName: "@craft/welcome-card", packageVersion: "2.0.0", tagName: "critique-welcome-card-2-0-0", bundleUrl: DEFAULT_BUNDLE_URL, integrity: "sha256-abc", presentCritiqueIds: ["card", "badge"] });
    expect(upgraded.instances[0].packageVersion).toBe("2.0.0");
    expect(upgraded.instances[1].packageVersion).toBe("1.0.0");
    expect(upgraded.pins[0].needsReattachment).toBe(true);

    expect(applyOperation(upgraded, { schemaVersion: 4, id: "re-miss", type: "reattach-pin", pinId: "missing", target: "badge", targetPath: ["card", "badge"], fallbackX: 1, fallbackY: 2 })).toBe(upgraded);
    const withSecondPin = applyOperation(upgraded, { schemaVersion: 4, id: "add-p2", type: "add-pin", pin: { ...pin, id: "p2" } });
    const reattached = applyOperation(withSecondPin, { schemaVersion: 4, id: "re-1", type: "reattach-pin", pinId: "p1", target: "badge", targetPath: ["card", "badge"], fallbackX: 5, fallbackY: 6 });
    expect(reattached.pins[0]).toMatchObject({ target: "badge", needsReattachment: false });
    expect(reattached.pins[1].target).toBe("eyebrow");

    expect(applyOperation(initialBoard, { schemaVersion: 4, id: "rm-only", type: "remove-instance", instanceId: DEFAULT_INSTANCE_ID })).toBe(initialBoard);
    expect(applyOperation(reattached, { schemaVersion: 4, id: "rm-miss", type: "remove-instance", instanceId: "missing" })).toBe(reattached);
    const withUnrelatedPin = applyOperation(reattached, { schemaVersion: 4, id: "add-p3", type: "add-pin", pin: { ...pin, id: "p3", instanceId: "inst-2", needsReattachment: false } });
    const removed = applyOperation(withUnrelatedPin, { schemaVersion: 4, id: "rm-1", type: "remove-instance", instanceId: DEFAULT_INSTANCE_ID });
    expect(removed.instances.map((i) => i.id)).toEqual(["inst-2"]);
    expect(removed.pins.find((p) => p.id === "p1")?.needsReattachment).toBe(true);
    expect(removed.pins.find((p) => p.id === "p3")?.needsReattachment).toBe(false);
    expect(removed.findings.map((f) => f.instanceId)).toEqual(["inst-2"]);

    expect(applyOperation(initialBoard, { schemaVersion: 4, id: "rf-miss", type: "record-findings", instanceId: "missing", findings: [finding] })).toBe(initialBoard);
  });

  it("moves, resizes, switches tokens, adds/replies/resolves pins safely", () => {
    const multi = applyOperation(initialBoard, { schemaVersion: 4, id: "add-2", type: "add-instance", instance: secondInstance });
    const moved = applyOperation(multi, { schemaVersion: 4, id: "m1", type: "move-instance", instanceId: DEFAULT_INSTANCE_ID, x: 300, y: 250 });
    expect(moved.instances[0]).toMatchObject({ x: 300, y: 250 });
    const resized = applyOperation(moved, { schemaVersion: 4, id: "sz1", type: "resize-instance", instanceId: DEFAULT_INSTANCE_ID, width: 480 });
    expect(resized.instances[0].width).toBe(480);
    const themed = applyOperation(resized, { schemaVersion: 4, id: "tk1", type: "set-token", instanceId: DEFAULT_INSTANCE_ID, tokenPreset: "slate" });
    expect(themed.instances[0].tokenPreset).toBe("slate");

    expect(applyOperation(initialBoard, { schemaVersion: 4, id: "m-miss", type: "move-instance", instanceId: "missing", x: 0, y: 0 })).toBe(initialBoard);
    expect(applyOperation(initialBoard, { schemaVersion: 4, id: "sz-miss", type: "resize-instance", instanceId: "missing", width: 400 })).toBe(initialBoard);
    expect(applyOperation(initialBoard, { schemaVersion: 4, id: "tk-miss", type: "set-token", instanceId: "missing", tokenPreset: "sage" })).toBe(initialBoard);

    const addOp: Operation = { schemaVersion: 4, id: "a1", type: "add-pin", pin };
    expect(applyOperation(initialBoard, { schemaVersion: 4, id: "a-bad-inst", type: "add-pin", pin: { ...pin, instanceId: "missing" } })).toBe(initialBoard);
    const withPin = applyOperation(initialBoard, addOp);
    expect(applyOperation(withPin, addOp)).toBe(withPin);

    const withSecond = applyOperation(withPin, { schemaVersion: 4, id: "a2", type: "add-pin", pin: { ...pin, id: "p2" } });
    const replyOp: Operation = { schemaVersion: 4, id: "rp1", type: "reply-pin", pinId: "p1", reply };
    const replied = applyOperation(withSecond, replyOp);
    expect(applyOperation(replied, replyOp)).toBe(replied);
    expect(applyOperation(replied, { schemaVersion: 4, id: "rp-miss", type: "reply-pin", pinId: "missing", reply })).toBe(replied);
    expect(applyOperation(replied, { schemaVersion: 4, id: "res-miss", type: "resolve-pin", pinId: "missing", resolved: true })).toBe(replied);

    const resolved = applyOperation(replied, { schemaVersion: 4, id: "res-1", type: "resolve-pin", pinId: "p1", resolved: true, resolvedBy: "user-ada" });
    expect(resolved.pins[0]).toMatchObject({ resolved: true, resolvedBy: "user-ada" });
    expect(applyOperation(replied, { schemaVersion: 4, id: "res-null", type: "resolve-pin", pinId: "p1", resolved: true }).pins[0].resolvedBy).toBeNull();
    expect(applyOperation(resolved, { schemaVersion: 4, id: "res-2", type: "resolve-pin", pinId: "p1", resolved: false }).pins[0]).toMatchObject({ resolved: false, resolvedBy: null });
  });
});

describe("applyReplay and stampOperationActor", () => {
  it("replays operations strictly after currentRevision in revision order", () => {
    const ops: StoredOperation[] = [
      { revision: 3, id: "op3", actorId: "u1", appliedAt: 3, op: { schemaVersion: 4, id: "op3", type: "set-token", instanceId: DEFAULT_INSTANCE_ID, tokenPreset: "slate" } },
      { revision: 1, id: "op1", actorId: "u1", appliedAt: 1, op: { schemaVersion: 4, id: "op1", type: "resize-instance", instanceId: DEFAULT_INSTANCE_ID, width: 400 } },
      { revision: 2, id: "op2", actorId: "u1", appliedAt: 2, op: { schemaVersion: 4, id: "op2", type: "resize-instance", instanceId: DEFAULT_INSTANCE_ID, width: 520 } },
    ];
    const result = applyReplay(initialBoard, 1, ops);
    expect(result.revision).toBe(3);
    expect(result.board.instances[0]).toMatchObject({ width: 520, tokenPreset: "slate" });
  });

  it("stamps authoritative actor info onto comment, resolve, and triage ops", () => {
    const actor = { id: "real-user", name: "Real User" };
    const stampedAdd = stampOperationActor({ schemaVersion: 4, id: "a", type: "add-pin", pin: { ...pin, authorId: "spoof", resolved: true } }, actor, 999);
    if (stampedAdd.type !== "add-pin") throw new Error("unexpected");
    expect(stampedAdd.pin).toMatchObject({ authorId: "real-user", resolvedBy: "real-user", createdAt: 999 });

    const stampedOpen = stampOperationActor({ schemaVersion: 4, id: "a2", type: "add-pin", pin: { ...pin, resolved: false } }, actor, 1000);
    if (stampedOpen.type !== "add-pin") throw new Error("unexpected");
    expect(stampedOpen.pin.resolvedBy).toBeNull();

    const stampedReply = stampOperationActor({ schemaVersion: 4, id: "rp", type: "reply-pin", pinId: "p1", reply: { ...reply, authorId: "spoof" } }, actor, 1001);
    if (stampedReply.type !== "reply-pin") throw new Error("unexpected");
    expect(stampedReply.reply).toMatchObject({ authorId: "real-user", createdAt: 1001 });

    expect(stampOperationActor({ schemaVersion: 4, id: "rv1", type: "resolve-pin", pinId: "p1", resolved: true }, actor, 1002)).toMatchObject({ resolvedBy: "real-user" });
    expect(stampOperationActor({ schemaVersion: 4, id: "rv2", type: "resolve-pin", pinId: "p1", resolved: false }, actor, 1002)).toMatchObject({ resolvedBy: null });

    expect(stampOperationActor({ schemaVersion: 4, id: "tf1", type: "triage-finding", findingId: "f1", status: "resolved", reason: "ok" }, actor, 1003)).toMatchObject({ resolvedBy: "real-user", resolvedAt: 1003 });
    expect(stampOperationActor({ schemaVersion: 4, id: "tf2", type: "triage-finding", findingId: "f1", status: "open", reason: "" }, actor, 1003)).toMatchObject({ resolvedBy: null, resolvedAt: null });

    const move: Operation = { schemaVersion: 4, id: "mv", type: "move-instance", instanceId: DEFAULT_INSTANCE_ID, x: 1, y: 2 };
    expect(stampOperationActor(move, actor, 1004)).toBe(move);
  });
});

describe("isOperation and isPresencePayload", () => {
  it("validates every v4 operation variant and rejects malformed inputs", () => {
    for (const bad of [null, 1, "x", [], {}, { schemaVersion: 3, id: "x", type: "reset" }, { schemaVersion: 4, id: "", type: "reset" }, { schemaVersion: 4, id: "x", type: "reset", baseRevision: -1 }, { schemaVersion: 4, id: "x", type: "unknown" }]) {
      expect(isOperation(bad)).toBe(false);
    }
    expect(isOperation({ schemaVersion: 4, id: "r", type: "reset", baseRevision: 0 })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "rs", type: "restore-snapshot", targetRevision: 1, board: initialBoard })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "rs-bad", type: "restore-snapshot", targetRevision: -1, board: initialBoard })).toBe(false);
    expect(isOperation({ schemaVersion: 4, id: "ai", type: "add-instance", instance: secondInstance })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "ai-bad", type: "add-instance", instance: { ...secondInstance, bundleUrl: "https://evil.example/x.js" } })).toBe(false);
    expect(isOperation({ schemaVersion: 4, id: "up", type: "upgrade-instance", instanceId: "i1", packageName: "@craft/welcome-card", packageVersion: "2.0.0", tagName: "critique-welcome-card-2-0-0", bundleUrl: DEFAULT_BUNDLE_URL, integrity: "sha256-abc", presentCritiqueIds: ["card"] })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "up-bad", type: "upgrade-instance", instanceId: "i1", packageName: "@craft/welcome-card", packageVersion: "2.0.0", tagName: "critique-welcome-card-2-0-0", bundleUrl: 123, integrity: "sha256-abc", presentCritiqueIds: ["card"] })).toBe(false);
    expect(isOperation({ schemaVersion: 4, id: "rm", type: "remove-instance", instanceId: "i1" })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "mv", type: "move-instance", instanceId: "i1", x: 1, y: 2 })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "sz", type: "resize-instance", instanceId: "i1", width: 400 })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "sz-bad", type: "resize-instance", instanceId: "i1", width: 100 })).toBe(false);
    expect(isOperation({ schemaVersion: 4, id: "tk", type: "set-token", instanceId: "i1", tokenPreset: "sage" })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "ap", type: "add-pin", pin })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "rp", type: "reply-pin", pinId: "p1", reply })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "re", type: "reattach-pin", pinId: "p1", target: "badge", targetPath: ["card", "badge"], fallbackX: 1, fallbackY: 2 })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "rf", type: "record-findings", instanceId: DEFAULT_INSTANCE_ID, findings: [finding] })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "rf-bad", type: "record-findings", instanceId: DEFAULT_INSTANCE_ID, findings: [{ bad: true }] })).toBe(false);
    expect(isOperation({ schemaVersion: 4, id: "tf", type: "triage-finding", findingId: "f1", status: "resolved", reason: "Fixed" })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "tf-open", type: "triage-finding", findingId: "f1", status: "open", reason: "" })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "tf-bad", type: "triage-finding", findingId: "f1", status: "resolved", reason: "  " })).toBe(false);
    expect(isOperation({ schemaVersion: 4, id: "rv", type: "resolve-pin", pinId: "p1", resolved: true })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "rv-n", type: "resolve-pin", pinId: "p1", resolved: true, resolvedBy: null })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "rv-s", type: "resolve-pin", pinId: "p1", resolved: true, resolvedBy: "u1" })).toBe(true);
    expect(isOperation({ schemaVersion: 4, id: "rv-bad", type: "resolve-pin", pinId: "p1", resolved: true, resolvedBy: 99 })).toBe(false);
  });

  it("validates presence payloads", () => {
    expect(isPresencePayload({ x: 10, y: 20, selectedInstanceId: null, selectedTarget: null })).toBe(true);
    expect(isPresencePayload({ x: 10, y: 20, selectedInstanceId: "i1", selectedTarget: "heading" })).toBe(true);
    for (const bad of [null, [], { x: Infinity, y: 0, selectedInstanceId: null, selectedTarget: null }, { x: 0, y: 0, selectedInstanceId: 123, selectedTarget: null }, { x: 0, y: 0, selectedInstanceId: null, selectedTarget: "" }]) {
      expect(isPresencePayload(bad)).toBe(false);
    }
  });
});
