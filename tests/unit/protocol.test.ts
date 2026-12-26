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

const reply: PinReply = {
  id: "r1",
  authorId: "user-grace",
  authorName: "Grace Hopper",
  text: "Agreed",
  createdAt: 200,
};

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

const secondInstance: ComponentInstance = {
  ...initialBoard.instances[0],
  id: "inst-2",
  title: "Second card",
  x: 600,
};

const finding: CheckFinding = {
  schemaVersion: FINDING_SCHEMA_VERSION,
  id: "f1",
  instanceId: DEFAULT_INSTANCE_ID,
  packageName: "@craft/welcome-card",
  packageVersion: "1.0.0",
  viewportWidth: 360,
  theme: "paper",
  state: "default",
  target: "heading",
  rule: "text-contrast",
  severity: "pass",
  measured: "12.00:1",
  expected: ">= 3.0:1",
  message: "Pass",
  checkedAt: 100,
};

describe("applyOperation", () => {
  it("resets to an independent initial board preserving board/workspace IDs", () => {
    const dirty = {
      ...createInitialBoard("room-1", "ws-9"),
      pins: [pin],
      findings: [finding],
    };
    const next = applyOperation(dirty, {
      schemaVersion: OPERATION_SCHEMA_VERSION,
      id: "reset-1",
      type: "reset",
    });
    expect(next).toEqual(createInitialBoard("room-1", "ws-9"));
    expect(next).not.toBe(dirty);
  });

  it("adds, upgrades, and removes instances cleanly", () => {
    const withSecond = applyOperation(initialBoard, {
      schemaVersion: 3,
      id: "add-inst-1",
      type: "add-instance",
      instance: secondInstance,
    });
    expect(withSecond.instances).toHaveLength(2);
    // Idempotent duplicate add-instance.
    expect(
      applyOperation(withSecond, {
        schemaVersion: 3,
        id: "add-inst-dup",
        type: "add-instance",
        instance: secondInstance,
      }),
    ).toBe(withSecond);

    // Add pin on eyebrow, then upgrade instance 1 to v2 (missing eyebrow).
    const withPin = applyOperation(withSecond, {
      schemaVersion: 3,
      id: "add-p",
      type: "add-pin",
      pin,
    });
    const withFindings = applyOperation(withPin, {
      schemaVersion: 3,
      id: "rf-1",
      type: "record-findings",
      instanceId: DEFAULT_INSTANCE_ID,
      findings: [finding],
    });
    const withFindings2 = applyOperation(withFindings, {
      schemaVersion: 3,
      id: "rf-2",
      type: "record-findings",
      instanceId: "inst-2",
      findings: [{ ...finding, id: "f2", instanceId: "inst-2" }],
    });

    // Upgrade missing instance is no-op.
    expect(
      applyOperation(withFindings2, {
        schemaVersion: 3,
        id: "up-miss",
        type: "upgrade-instance",
        instanceId: "missing",
        packageName: "@craft/welcome-card",
        packageVersion: "2.0.0",
        tagName: "critique-welcome-card-2-0-0",
        bundleUrl: "/api/packages/%40craft%2Fwelcome-card/2.0.0/bundle.js",
        integrity: "sha256-abc",
        presentCritiqueIds: ["card", "badge"],
      }),
    ).toBe(withFindings2);

    const upgraded = applyOperation(withFindings2, {
      schemaVersion: 3,
      id: "up-1",
      type: "upgrade-instance",
      instanceId: DEFAULT_INSTANCE_ID,
      packageName: "@craft/welcome-card",
      packageVersion: "2.0.0",
      tagName: "critique-welcome-card-2-0-0",
      bundleUrl: "/api/packages/%40craft%2Fwelcome-card/2.0.0/bundle.js",
      integrity: "sha256-abc",
      presentCritiqueIds: ["card", "badge"],
    });
    expect(upgraded.instances[0].packageVersion).toBe("2.0.0");
    expect(upgraded.instances[1].packageVersion).toBe("1.0.0");
    expect(upgraded.pins[0].needsReattachment).toBe(true);

    // Reattach missing pin is no-op; valid reattach clears flag.
    expect(
      applyOperation(upgraded, {
        schemaVersion: 3,
        id: "re-miss",
        type: "reattach-pin",
        pinId: "missing",
        target: "badge",
        targetPath: ["card", "badge"],
        fallbackX: 1,
        fallbackY: 2,
      }),
    ).toBe(upgraded);
    const withSecondPin = applyOperation(upgraded, {
      schemaVersion: 3,
      id: "add-p2",
      type: "add-pin",
      pin: { ...pin, id: "p2" },
    });
    const reattached = applyOperation(withSecondPin, {
      schemaVersion: 3,
      id: "re-1",
      type: "reattach-pin",
      pinId: "p1",
      target: "badge",
      targetPath: ["card", "badge"],
      fallbackX: 5,
      fallbackY: 6,
    });
    expect(reattached.pins[0]).toMatchObject({
      target: "badge",
      targetPath: ["card", "badge"],
      needsReattachment: false,
      fallbackX: 5,
      fallbackY: 6,
    });
    expect(reattached.pins[1].target).toBe("eyebrow");

    // Removing last instance or missing instance is no-op.
    expect(
      applyOperation(initialBoard, {
        schemaVersion: 3,
        id: "rm-only",
        type: "remove-instance",
        instanceId: DEFAULT_INSTANCE_ID,
      }),
    ).toBe(initialBoard);
    expect(
      applyOperation(reattached, {
        schemaVersion: 3,
        id: "rm-miss",
        type: "remove-instance",
        instanceId: "missing",
      }),
    ).toBe(reattached);

    const removed = applyOperation(reattached, {
      schemaVersion: 3,
      id: "rm-1",
      type: "remove-instance",
      instanceId: DEFAULT_INSTANCE_ID,
    });
    expect(removed.instances.map((i) => i.id)).toEqual(["inst-2"]);
    expect(removed.pins.every((p) => p.needsReattachment)).toBe(true);
    expect(removed.findings.map((f) => f.instanceId)).toEqual(["inst-2"]);

    // Add pin on another instance to cover remove-instance retaining unrelated pin.
    const withUnrelatedPin = applyOperation(reattached, {
      schemaVersion: 3,
      id: "add-p3",
      type: "add-pin",
      pin: { ...pin, id: "p3", instanceId: "inst-2", needsReattachment: false },
    });
    const removedKeepingOther = applyOperation(withUnrelatedPin, {
      schemaVersion: 3,
      id: "rm-2",
      type: "remove-instance",
      instanceId: DEFAULT_INSTANCE_ID,
    });
    expect(removedKeepingOther.pins.find((p) => p.id === "p3")?.needsReattachment).toBe(false);

    // record-findings on missing instance is no-op.
    expect(
      applyOperation(initialBoard, {
        schemaVersion: 3,
        id: "rf-miss",
        type: "record-findings",
        instanceId: "missing",
        findings: [finding],
      }),
    ).toBe(initialBoard);
  });

  it("moves, resizes, and switches tokens without mutating input or missing instances", () => {
    const multi = applyOperation(initialBoard, {
      schemaVersion: 3,
      id: "add-2",
      type: "add-instance",
      instance: secondInstance,
    });
    const moved = applyOperation(multi, {
      schemaVersion: 3,
      id: "m1",
      type: "move-instance",
      instanceId: DEFAULT_INSTANCE_ID,
      x: 300,
      y: 250,
    });
    expect(moved.instances[0]).toMatchObject({ x: 300, y: 250 });
    expect(moved.instances[1].x).toBe(600);

    const resized = applyOperation(moved, {
      schemaVersion: 3,
      id: "sz1",
      type: "resize-instance",
      instanceId: DEFAULT_INSTANCE_ID,
      width: 480,
    });
    expect(resized.instances[0].width).toBe(480);
    expect(resized.instances[1].width).toBe(360);

    const themed = applyOperation(resized, {
      schemaVersion: 3,
      id: "tk1",
      type: "set-token",
      instanceId: DEFAULT_INSTANCE_ID,
      tokenPreset: "slate",
    });
    expect(themed.instances[0].tokenPreset).toBe("slate");
    expect(themed.instances[1].tokenPreset).toBe("paper");

    expect(
      applyOperation(initialBoard, {
        schemaVersion: 3,
        id: "m-miss",
        type: "move-instance",
        instanceId: "missing",
        x: 0,
        y: 0,
      }),
    ).toBe(initialBoard);
    expect(
      applyOperation(initialBoard, {
        schemaVersion: 3,
        id: "sz-miss",
        type: "resize-instance",
        instanceId: "missing",
        width: 400,
      }),
    ).toBe(initialBoard);
    expect(
      applyOperation(initialBoard, {
        schemaVersion: 3,
        id: "tk-miss",
        type: "set-token",
        instanceId: "missing",
        tokenPreset: "sage",
      }),
    ).toBe(initialBoard);
  });

  it("adds pins idempotently, replies idempotently, and resolves safely", () => {
    const addOp: Operation = { schemaVersion: 3, id: "a1", type: "add-pin", pin };
    expect(
      applyOperation(initialBoard, {
        schemaVersion: 3,
        id: "a-bad-inst",
        type: "add-pin",
        pin: { ...pin, instanceId: "missing" },
      }),
    ).toBe(initialBoard);

    const withPin = applyOperation(initialBoard, addOp);
    expect(withPin.pins).toEqual([pin]);
    expect(applyOperation(withPin, addOp)).toBe(withPin);

    const withSecond = applyOperation(withPin, {
      schemaVersion: 3,
      id: "a2",
      type: "add-pin",
      pin: { ...pin, id: "p2" },
    });

    const replyOp: Operation = { schemaVersion: 3, id: "rp1", type: "reply-pin", pinId: "p1", reply };
    const replied = applyOperation(withSecond, replyOp);
    expect(replied.pins[0].replies).toEqual([reply]);
    expect(replied.pins[1].replies).toEqual([]);
    expect(applyOperation(replied, replyOp)).toBe(replied);
    expect(
      applyOperation(replied, { schemaVersion: 3, id: "rp-miss", type: "reply-pin", pinId: "missing", reply }),
    ).toBe(replied);
    expect(
      applyOperation(replied, { schemaVersion: 3, id: "res-miss", type: "resolve-pin", pinId: "missing", resolved: true }),
    ).toBe(replied);

    const resolved = applyOperation(replied, {
      schemaVersion: 3,
      id: "res-1",
      type: "resolve-pin",
      pinId: "p1",
      resolved: true,
      resolvedBy: "user-ada",
    });
    expect(resolved.pins[0]).toMatchObject({ resolved: true, resolvedBy: "user-ada" });
    expect(resolved.pins[1]).toMatchObject({ resolved: false, resolvedBy: null });

    const resolvedNull = applyOperation(replied, {
      schemaVersion: 3,
      id: "res-null",
      type: "resolve-pin",
      pinId: "p1",
      resolved: true,
    });
    expect(resolvedNull.pins[0].resolvedBy).toBeNull();

    const reopened = applyOperation(resolved, {
      schemaVersion: 3,
      id: "res-2",
      type: "resolve-pin",
      pinId: "p1",
      resolved: false,
      resolvedBy: "user-grace",
    });
    expect(reopened.pins[0]).toMatchObject({ resolved: false, resolvedBy: null });
  });
});

describe("applyReplay and stampOperationActor", () => {
  it("replays operations strictly after currentRevision in revision order", () => {
    const ops: StoredOperation[] = [
      {
        revision: 3,
        id: "op3",
        actorId: "u1",
        appliedAt: 3,
        op: { schemaVersion: 3, id: "op3", type: "set-token", instanceId: DEFAULT_INSTANCE_ID, tokenPreset: "slate" },
      },
      {
        revision: 1,
        id: "op1",
        actorId: "u1",
        appliedAt: 1,
        op: { schemaVersion: 3, id: "op1", type: "resize-instance", instanceId: DEFAULT_INSTANCE_ID, width: 400 },
      },
      {
        revision: 2,
        id: "op2",
        actorId: "u1",
        appliedAt: 2,
        op: { schemaVersion: 3, id: "op2", type: "resize-instance", instanceId: DEFAULT_INSTANCE_ID, width: 520 },
      },
    ];
    const result = applyReplay(initialBoard, 1, ops);
    expect(result.revision).toBe(3);
    expect(result.board.instances[0]).toMatchObject({ width: 520, tokenPreset: "slate" });
  });

  it("stamps authoritative actor info onto comment and resolve operations", () => {
    const actor = { id: "real-user", name: "Real User" };
    const stampedAdd = stampOperationActor(
      { schemaVersion: 3, id: "a", type: "add-pin", pin: { ...pin, authorId: "spoof", resolved: true } },
      actor,
      999,
    );
    if (stampedAdd.type !== "add-pin") throw new Error("unexpected");
    expect(stampedAdd.pin).toMatchObject({ authorId: "real-user", resolvedBy: "real-user", createdAt: 999 });

    const stampedOpen = stampOperationActor(
      { schemaVersion: 3, id: "a2", type: "add-pin", pin: { ...pin, resolved: false } },
      actor,
      1000,
    );
    if (stampedOpen.type !== "add-pin") throw new Error("unexpected");
    expect(stampedOpen.pin.resolvedBy).toBeNull();

    const stampedReply = stampOperationActor(
      { schemaVersion: 3, id: "rp", type: "reply-pin", pinId: "p1", reply: { ...reply, authorId: "spoof" } },
      actor,
      1001,
    );
    if (stampedReply.type !== "reply-pin") throw new Error("unexpected");
    expect(stampedReply.reply).toMatchObject({ authorId: "real-user", createdAt: 1001 });

    expect(
      stampOperationActor({ schemaVersion: 3, id: "rv1", type: "resolve-pin", pinId: "p1", resolved: true }, actor, 1002),
    ).toMatchObject({ resolvedBy: "real-user" });
    expect(
      stampOperationActor({ schemaVersion: 3, id: "rv2", type: "resolve-pin", pinId: "p1", resolved: false }, actor, 1002),
    ).toMatchObject({ resolvedBy: null });

    const move: Operation = {
      schemaVersion: 3,
      id: "mv",
      type: "move-instance",
      instanceId: DEFAULT_INSTANCE_ID,
      x: 1,
      y: 2,
    };
    expect(stampOperationActor(move, actor, 1003)).toBe(move);
  });
});

describe("isOperation and isPresencePayload", () => {
  it("validates every v3 operation variant and rejects malformed inputs", () => {
    for (const bad of [
      null,
      1,
      "x",
      [],
      {},
      { schemaVersion: 2, id: "x", type: "reset" },
      { schemaVersion: 3, id: "", type: "reset" },
      { schemaVersion: 3, id: "x", type: "unknown" },
    ]) {
      expect(isOperation(bad)).toBe(false);
    }

    expect(isOperation({ schemaVersion: 3, id: "r", type: "reset" })).toBe(true);
    expect(isOperation({ schemaVersion: 3, id: "ai", type: "add-instance", instance: secondInstance })).toBe(true);
    expect(
      isOperation({
        schemaVersion: 3,
        id: "ai-bad",
        type: "add-instance",
        instance: { ...secondInstance, bundleUrl: "https://evil.example/x.js" },
      }),
    ).toBe(false);
    expect(
      isOperation({
        schemaVersion: 3,
        id: "up",
        type: "upgrade-instance",
        instanceId: "i1",
        packageName: "@craft/welcome-card",
        packageVersion: "2.0.0",
        tagName: "critique-welcome-card-2-0-0",
        bundleUrl: DEFAULT_BUNDLE_URL,
        integrity: "sha256-abc",
        presentCritiqueIds: ["card"],
      }),
    ).toBe(true);
    expect(
      isOperation({
        schemaVersion: 3,
        id: "up-bad",
        type: "upgrade-instance",
        instanceId: "i1",
        packageName: "@craft/welcome-card",
        packageVersion: "2.0.0",
        tagName: "critique-welcome-card-2-0-0",
        bundleUrl: 123,
        integrity: "sha256-abc",
        presentCritiqueIds: ["card"],
      }),
    ).toBe(false);
    expect(isOperation({ schemaVersion: 3, id: "rm", type: "remove-instance", instanceId: "i1" })).toBe(true);
    expect(isOperation({ schemaVersion: 3, id: "mv", type: "move-instance", instanceId: "i1", x: 1, y: 2 })).toBe(true);
    expect(isOperation({ schemaVersion: 3, id: "sz", type: "resize-instance", instanceId: "i1", width: 400 })).toBe(true);
    expect(isOperation({ schemaVersion: 3, id: "sz-bad", type: "resize-instance", instanceId: "i1", width: 100 })).toBe(false);
    expect(isOperation({ schemaVersion: 3, id: "tk", type: "set-token", instanceId: "i1", tokenPreset: "sage" })).toBe(true);
    expect(isOperation({ schemaVersion: 3, id: "ap", type: "add-pin", pin })).toBe(true);
    expect(isOperation({ schemaVersion: 3, id: "rp", type: "reply-pin", pinId: "p1", reply })).toBe(true);
    expect(
      isOperation({
        schemaVersion: 3,
        id: "re",
        type: "reattach-pin",
        pinId: "p1",
        target: "badge",
        targetPath: ["card", "badge"],
        fallbackX: 1,
        fallbackY: 2,
      }),
    ).toBe(true);
    expect(
      isOperation({
        schemaVersion: 3,
        id: "rf",
        type: "record-findings",
        instanceId: DEFAULT_INSTANCE_ID,
        findings: [finding],
      }),
    ).toBe(true);
    expect(
      isOperation({
        schemaVersion: 3,
        id: "rf-bad",
        type: "record-findings",
        instanceId: DEFAULT_INSTANCE_ID,
        findings: [{ bad: true }],
      }),
    ).toBe(false);
    expect(isOperation({ schemaVersion: 3, id: "rv", type: "resolve-pin", pinId: "p1", resolved: true })).toBe(true);
    expect(isOperation({ schemaVersion: 3, id: "rv-n", type: "resolve-pin", pinId: "p1", resolved: true, resolvedBy: null })).toBe(true);
    expect(isOperation({ schemaVersion: 3, id: "rv-s", type: "resolve-pin", pinId: "p1", resolved: true, resolvedBy: "u1" })).toBe(true);
    expect(isOperation({ schemaVersion: 3, id: "rv-bad", type: "resolve-pin", pinId: "p1", resolved: true, resolvedBy: 99 })).toBe(false);
  });

  it("validates presence payloads", () => {
    expect(isPresencePayload({ x: 10, y: 20, selectedInstanceId: null, selectedTarget: null })).toBe(true);
    expect(isPresencePayload({ x: 10, y: 20, selectedInstanceId: "i1", selectedTarget: "heading" })).toBe(true);
    for (const bad of [
      null,
      [],
      { x: Infinity, y: 0, selectedInstanceId: null, selectedTarget: null },
      { x: 0, y: 0, selectedInstanceId: 123, selectedTarget: null },
      { x: 0, y: 0, selectedInstanceId: null, selectedTarget: "" },
    ]) {
      expect(isPresencePayload(bad)).toBe(false);
    }
  });
});
