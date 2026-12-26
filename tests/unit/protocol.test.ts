import { describe, expect, it } from "vitest";
import {
  createInitialBoard,
  DEFAULT_INSTANCE_ID,
  initialBoard,
  OPERATION_SCHEMA_VERSION,
  PIN_SCHEMA_VERSION,
  type Pin,
  type PinReply,
} from "../../src/lib/board";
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
  target: "heading",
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

describe("applyOperation", () => {
  it("resets to an independent initial board preserving board/workspace IDs", () => {
    const dirty = {
      ...createInitialBoard("room-1", "ws-9"),
      pins: [pin],
    };
    const next = applyOperation(dirty, {
      schemaVersion: OPERATION_SCHEMA_VERSION,
      id: "reset-1",
      type: "reset",
    });
    expect(next).toEqual(createInitialBoard("room-1", "ws-9"));
    expect(next).not.toBe(dirty);
  });

  it("moves, resizes, and switches tokens without mutating input or missing instances", () => {
    const moved = applyOperation(initialBoard, {
      schemaVersion: 2,
      id: "m1",
      type: "move-instance",
      instanceId: DEFAULT_INSTANCE_ID,
      x: 300,
      y: 250,
    });
    expect(moved.instances[0]).toMatchObject({ x: 300, y: 250 });
    expect(initialBoard.instances[0]).toMatchObject({ x: 170, y: 125 });

    const resized = applyOperation(moved, {
      schemaVersion: 2,
      id: "sz1",
      type: "resize-instance",
      instanceId: DEFAULT_INSTANCE_ID,
      width: 480,
    });
    expect(resized.instances[0].width).toBe(480);

    const themed = applyOperation(resized, {
      schemaVersion: 2,
      id: "tk1",
      type: "set-token",
      instanceId: DEFAULT_INSTANCE_ID,
      tokenPreset: "slate",
    });
    expect(themed.instances[0].tokenPreset).toBe("slate");

    // Unknown instance IDs leave the board untouched.
    expect(
      applyOperation(initialBoard, {
        schemaVersion: 2,
        id: "m-miss",
        type: "move-instance",
        instanceId: "missing",
        x: 0,
        y: 0,
      }),
    ).toBe(initialBoard);
    expect(
      applyOperation(initialBoard, {
        schemaVersion: 2,
        id: "sz-miss",
        type: "resize-instance",
        instanceId: "missing",
        width: 400,
      }),
    ).toBe(initialBoard);
    expect(
      applyOperation(initialBoard, {
        schemaVersion: 2,
        id: "tk-miss",
        type: "set-token",
        instanceId: "missing",
        tokenPreset: "sage",
      }),
    ).toBe(initialBoard);
  });

  it("handles multiple instances cleanly during updates", () => {
    const multi = {
      ...initialBoard,
      instances: [
        initialBoard.instances[0],
        { ...initialBoard.instances[0], id: "other-inst", width: 320 },
      ],
    };
    expect(
      applyOperation(multi, {
        schemaVersion: 2,
        id: "m2",
        type: "move-instance",
        instanceId: "other-inst",
        x: 50,
        y: 60,
      }).instances[0].x,
    ).toBe(170);
    expect(
      applyOperation(multi, {
        schemaVersion: 2,
        id: "sz2",
        type: "resize-instance",
        instanceId: "other-inst",
        width: 400,
      }).instances[0].width,
    ).toBe(360);
    expect(
      applyOperation(multi, {
        schemaVersion: 2,
        id: "tk2",
        type: "set-token",
        instanceId: "other-inst",
        tokenPreset: "sage",
      }).instances[0].tokenPreset,
    ).toBe("paper");
  });

  it("adds pins idempotently, replies idempotently, and resolves safely", () => {
    const addOp: Operation = { schemaVersion: 2, id: "a1", type: "add-pin", pin };
    expect(
      applyOperation(initialBoard, {
        schemaVersion: 2,
        id: "a-bad-inst",
        type: "add-pin",
        pin: { ...pin, instanceId: "missing" },
      }),
    ).toBe(initialBoard);

    const withPin = applyOperation(initialBoard, addOp);
    expect(withPin.pins).toEqual([pin]);
    expect(applyOperation(withPin, addOp)).toBe(withPin);

    const withSecond = applyOperation(withPin, {
      schemaVersion: 2,
      id: "a2",
      type: "add-pin",
      pin: { ...pin, id: "p2" },
    });

    const replyOp: Operation = { schemaVersion: 2, id: "rp1", type: "reply-pin", pinId: "p1", reply };
    const replied = applyOperation(withSecond, replyOp);
    expect(replied.pins[0].replies).toEqual([reply]);
    expect(replied.pins[1].replies).toEqual([]);
    expect(applyOperation(replied, replyOp)).toBe(replied);
    expect(
      applyOperation(replied, { schemaVersion: 2, id: "rp-miss", type: "reply-pin", pinId: "missing", reply }),
    ).toBe(replied);

    expect(
      applyOperation(replied, {
        schemaVersion: 2,
        id: "res-miss",
        type: "resolve-pin",
        pinId: "missing",
        resolved: true,
      }),
    ).toBe(replied);

    const resolved = applyOperation(replied, {
      schemaVersion: 2,
      id: "res-1",
      type: "resolve-pin",
      pinId: "p1",
      resolved: true,
      resolvedBy: "user-ada",
    });
    expect(resolved.pins[0]).toMatchObject({ resolved: true, resolvedBy: "user-ada" });
    expect(resolved.pins[1]).toMatchObject({ resolved: false, resolvedBy: null });

    const resolvedNull = applyOperation(replied, {
      schemaVersion: 2,
      id: "res-null",
      type: "resolve-pin",
      pinId: "p1",
      resolved: true,
    });
    expect(resolvedNull.pins[0]).toMatchObject({ resolved: true, resolvedBy: null });

    const reopened = applyOperation(resolved, {
      schemaVersion: 2,
      id: "res-2",
      type: "resolve-pin",
      pinId: "p1",
      resolved: false,
      resolvedBy: "user-grace",
    });
    expect(reopened.pins[0]).toMatchObject({ resolved: false, resolvedBy: null });
  });
});

describe("applyReplay", () => {
  it("replays operations strictly after currentRevision in revision order", () => {
    const ops: StoredOperation[] = [
      {
        revision: 3,
        id: "op3",
        actorId: "u1",
        appliedAt: 3,
        op: { schemaVersion: 2, id: "op3", type: "set-token", instanceId: DEFAULT_INSTANCE_ID, tokenPreset: "slate" },
      },
      {
        revision: 1,
        id: "op1",
        actorId: "u1",
        appliedAt: 1,
        op: { schemaVersion: 2, id: "op1", type: "resize-instance", instanceId: DEFAULT_INSTANCE_ID, width: 400 },
      },
      {
        revision: 2,
        id: "op2",
        actorId: "u1",
        appliedAt: 2,
        op: { schemaVersion: 2, id: "op2", type: "resize-instance", instanceId: DEFAULT_INSTANCE_ID, width: 520 },
      },
    ];
    const result = applyReplay(initialBoard, 1, ops);
    expect(result.revision).toBe(3);
    expect(result.board.instances[0]).toMatchObject({ width: 520, tokenPreset: "slate" });
  });
});

describe("stampOperationActor", () => {
  const actor = { id: "real-user", name: "Real User" };

  it("stamps authoritative actor info onto comment and resolve operations", () => {
    const stampedAdd = stampOperationActor(
      { schemaVersion: 2, id: "a", type: "add-pin", pin: { ...pin, authorId: "spoof", resolved: true } },
      actor,
      999,
    );
    if (stampedAdd.type !== "add-pin") throw new Error("unexpected");
    expect(stampedAdd.pin).toMatchObject({
      authorId: "real-user",
      authorName: "Real User",
      createdAt: 999,
      resolvedBy: "real-user",
    });

    const stampedOpen = stampOperationActor(
      { schemaVersion: 2, id: "a2", type: "add-pin", pin: { ...pin, resolved: false } },
      actor,
      1000,
    );
    if (stampedOpen.type !== "add-pin") throw new Error("unexpected");
    expect(stampedOpen.pin.resolvedBy).toBeNull();

    const stampedReply = stampOperationActor(
      { schemaVersion: 2, id: "rp", type: "reply-pin", pinId: "p1", reply: { ...reply, authorId: "spoof" } },
      actor,
      1001,
    );
    if (stampedReply.type !== "reply-pin") throw new Error("unexpected");
    expect(stampedReply.reply).toMatchObject({ authorId: "real-user", authorName: "Real User", createdAt: 1001 });

    expect(
      stampOperationActor({ schemaVersion: 2, id: "rv1", type: "resolve-pin", pinId: "p1", resolved: true }, actor, 1002),
    ).toMatchObject({ resolvedBy: "real-user" });
    expect(
      stampOperationActor({ schemaVersion: 2, id: "rv2", type: "resolve-pin", pinId: "p1", resolved: false }, actor, 1002),
    ).toMatchObject({ resolvedBy: null });

    const move: Operation = {
      schemaVersion: 2,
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
  it("rejects malformed operation envelopes", () => {
    for (const bad of [
      null,
      1,
      "x",
      [],
      {},
      { schemaVersion: 1, id: "x", type: "reset" },
      { schemaVersion: 2, id: "", type: "reset" },
      { schemaVersion: 2, id: "x".repeat(81), type: "reset" },
      { schemaVersion: 2, id: "x", type: "unknown" },
    ]) {
      expect(isOperation(bad)).toBe(false);
    }
  });

  it("validates every v2 operation variant", () => {
    expect(isOperation({ schemaVersion: 2, id: "r", type: "reset" })).toBe(true);
    expect(
      isOperation({ schemaVersion: 2, id: "m", type: "move-instance", instanceId: "i1", x: 10, y: 20 }),
    ).toBe(true);
    expect(
      isOperation({ schemaVersion: 2, id: "m", type: "move-instance", instanceId: "i1", x: NaN, y: 20 }),
    ).toBe(false);
    expect(
      isOperation({ schemaVersion: 2, id: "sz", type: "resize-instance", instanceId: "i1", width: 400 }),
    ).toBe(true);
    expect(
      isOperation({ schemaVersion: 2, id: "sz", type: "resize-instance", instanceId: "i1", width: 100 }),
    ).toBe(false);
    expect(
      isOperation({ schemaVersion: 2, id: "tk", type: "set-token", instanceId: "i1", tokenPreset: "sage" }),
    ).toBe(true);
    expect(
      isOperation({ schemaVersion: 2, id: "tk", type: "set-token", instanceId: "i1", tokenPreset: "gold" }),
    ).toBe(false);
    expect(isOperation({ schemaVersion: 2, id: "a", type: "add-pin", pin })).toBe(true);
    expect(isOperation({ schemaVersion: 2, id: "a", type: "add-pin", pin: {} })).toBe(false);
    expect(isOperation({ schemaVersion: 2, id: "rp", type: "reply-pin", pinId: "p1", reply })).toBe(true);
    expect(isOperation({ schemaVersion: 2, id: "rp", type: "reply-pin", pinId: "p1", reply: {} })).toBe(false);
    expect(isOperation({ schemaVersion: 2, id: "rv", type: "resolve-pin", pinId: "p1", resolved: true })).toBe(true);
    expect(
      isOperation({ schemaVersion: 2, id: "rv", type: "resolve-pin", pinId: "p1", resolved: true, resolvedBy: "u1" }),
    ).toBe(true);
    expect(
      isOperation({ schemaVersion: 2, id: "rv", type: "resolve-pin", pinId: "p1", resolved: true, resolvedBy: 99 }),
    ).toBe(false);
  });

  it("validates presence payloads", () => {
    expect(
      isPresencePayload({ x: 10, y: 20, selectedInstanceId: null, selectedTarget: null }),
    ).toBe(true);
    expect(
      isPresencePayload({ x: 10, y: 20, selectedInstanceId: "i1", selectedTarget: "heading" }),
    ).toBe(true);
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
