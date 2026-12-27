import { describe, expect, it } from "vitest";
import { DEFAULT_INSTANCE_ID } from "../../src/lib/board";
import { classifyOperationTouch, detectConflict } from "../../src/lib/conflicts";
import type { Operation } from "../../src/lib/protocol";

const moveOp = (id: string, x: number, baseRevision?: number): Operation => ({
  schemaVersion: 4,
  id,
  type: "move-instance",
  instanceId: DEFAULT_INSTANCE_ID,
  x,
  y: 100,
  baseRevision,
});

describe("conflict detection", () => {
  it("classifies operation touches accurately", () => {
    expect(classifyOperationTouch(moveOp("m", 10))).toEqual({ targetId: DEFAULT_INSTANCE_ID, fieldGroup: "position" });
    expect(classifyOperationTouch({ schemaVersion: 4, id: "sz", type: "resize-instance", instanceId: "i1", width: 400 })).toEqual({ targetId: "i1", fieldGroup: "width" });
    expect(classifyOperationTouch({ schemaVersion: 4, id: "tk", type: "set-token", instanceId: "i1", tokenPreset: "sage" })).toEqual({ targetId: "i1", fieldGroup: "token" });
    expect(classifyOperationTouch({ schemaVersion: 4, id: "up", type: "upgrade-instance", instanceId: "i1", packageName: "@craft/a", packageVersion: "2.0.0", tagName: "critique-a", bundleUrl: "/api/packages/%40craft%2Fa/2.0.0/bundle.js", integrity: "s", presentCritiqueIds: ["c"] })).toEqual({ targetId: "i1", fieldGroup: "version" });
    expect(classifyOperationTouch({ schemaVersion: 4, id: "rm", type: "remove-instance", instanceId: "i1" })).toEqual({ targetId: "i1", fieldGroup: "instance", deleted: true });
    expect(classifyOperationTouch({ schemaVersion: 4, id: "rv", type: "resolve-pin", pinId: "p1", resolved: true })).toEqual({ targetId: "p1", fieldGroup: "pin-status" });
    expect(classifyOperationTouch({ schemaVersion: 4, id: "re", type: "reattach-pin", pinId: "p1", target: "badge", targetPath: ["badge"], fallbackX: 0, fallbackY: 0 })).toEqual({ targetId: "p1", fieldGroup: "pin-target" });
    expect(classifyOperationTouch({ schemaVersion: 4, id: "tf", type: "triage-finding", findingId: "f1", status: "resolved", reason: "ok" })).toEqual({ targetId: "f1", fieldGroup: "finding-status" });
    expect(classifyOperationTouch({ schemaVersion: 4, id: "rs", type: "reset" })).toBeNull();
  });

  it("detects concurrent overwrites, delete-wins, and ignores non-conflicting ops", () => {
    expect(detectConflict(moveOp("m1", 200), undefined, 5, [], "u1")).toBeNull();
    expect(detectConflict(moveOp("m1", 200, 5), 5, 5, [], "u1")).toBeNull();
    expect(detectConflict({ schemaVersion: 4, id: "r", type: "reset", baseRevision: 1 }, 1, 5, [], "u1")).toBeNull();

    const interveningMove = [
      { revision: 1, actorId: "u2", op: moveOp("old", 10) },
      { revision: 2, actorId: "u2", op: { schemaVersion: 4 as const, id: "rs", type: "reset" as const } },
      { revision: 3, actorId: "u1", op: moveOp("self", 50) },
      { revision: 4, actorId: "u2", op: moveOp("other", 300) },
    ];
    const overwrite = detectConflict(moveOp("m2", 250, 1), 1, 4, interveningMove, "u1");
    expect(overwrite?.kind).toBe("concurrent-overwrite");
    expect(overwrite?.resolution).toBe("server-order-lww");

    // Different field group does not conflict.
    expect(
      detectConflict(
        { schemaVersion: 4, id: "sz", type: "resize-instance", instanceId: DEFAULT_INSTANCE_ID, width: 420, baseRevision: 1 },
        1,
        4,
        interveningMove,
        "u1",
      ),
    ).toBeNull();

    // Delete wins over concurrent edit.
    const deleted = detectConflict(
      moveOp("m3", 250, 1),
      1,
      4,
      [{ revision: 2, actorId: "u2", op: { schemaVersion: 4, id: "rm", type: "remove-instance", instanceId: DEFAULT_INSTANCE_ID } }],
      "u1",
    );
    expect(deleted?.kind).toBe("deleted-target");
    expect(deleted?.resolution).toBe("delete-wins");
  });
});
