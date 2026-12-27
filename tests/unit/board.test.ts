import { describe, expect, it } from "vitest";
import {
  BOARD_SCHEMA_VERSION,
  createInitialBoard,
  DEFAULT_BOARD_ID,
  DEFAULT_BUNDLE_URL,
  DEFAULT_INSTANCE_ID,
  DEFAULT_TAG_NAME,
  DEFAULT_WORKSPACE_ID,
  initialBoard,
  INSTANCE_SCHEMA_VERSION,
  isBoard,
  isComponentInstance,
  isPin,
  isPinReply,
  isTargetPath,
  isTokenPreset,
  MAX_REPLIES_PER_PIN,
  MAX_TARGET_PATH_DEPTH,
  migrateBoard,
  PIN_SCHEMA_VERSION,
  TOKEN_PRESET_IDS,
  TOKEN_THEMES,
  type Pin,
  type PinReply,
} from "../../src/lib/board";
import { FINDING_SCHEMA_VERSION, type CheckFinding } from "../../src/lib/checks";

const validReply: PinReply = {
  id: "reply-1",
  authorId: "user-grace",
  authorName: "Grace Hopper",
  text: "Looks good!",
  createdAt: 1000,
};

const validPin: Pin = {
  schemaVersion: PIN_SCHEMA_VERSION,
  id: "pin-1",
  instanceId: DEFAULT_INSTANCE_ID,
  target: "heading",
  targetPath: ["card", "heading"],
  needsReattachment: false,
  fallbackX: 10,
  fallbackY: 20,
  text: "Tighten tracking slightly",
  authorId: "user-ada",
  authorName: "Ada Lovelace",
  createdAt: 500,
  resolved: false,
  resolvedBy: null,
  replies: [validReply],
};

const validFinding: CheckFinding = {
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

describe("token presets and initial board", () => {
  it("defines valid token themes", () => {
    for (const id of TOKEN_PRESET_IDS) {
      expect(isTokenPreset(id)).toBe(true);
      expect(TOKEN_THEMES[id].id).toBe(id);
      expect(TOKEN_THEMES[id].vars["--preview-surface"]).toBeTruthy();
    }
    expect(isTokenPreset("neon")).toBe(false);
    expect(isTokenPreset(123)).toBe(false);
  });

  it("creates independent v4 boards", () => {
    const a = createInitialBoard("board-a", "ws-1");
    const b = createInitialBoard("board-b", "ws-2");
    expect(a.schemaVersion).toBe(BOARD_SCHEMA_VERSION);
    expect(a.id).toBe("board-a");
    expect(a.workspaceId).toBe("ws-1");
    expect(b.id).toBe("board-b");
    expect(initialBoard.id).toBe(DEFAULT_BOARD_ID);
    expect(initialBoard.workspaceId).toBe(DEFAULT_WORKSPACE_ID);
    expect(initialBoard.instances[0].bundleUrl).toBe(DEFAULT_BUNDLE_URL);
    expect(isBoard(a)).toBe(true);
  });
});

describe("schema validators", () => {
  it("validates target paths", () => {
    expect(isTargetPath(["card", "heading"])).toBe(true);
    expect(isTargetPath([])).toBe(false);
    expect(isTargetPath(Array.from({ length: MAX_TARGET_PATH_DEPTH + 1 }, () => "x"))).toBe(false);
    expect(isTargetPath(["card", ""])).toBe(false);
    expect(isTargetPath("card")).toBe(false);
  });

  it("validates component instances", () => {
    const inst = initialBoard.instances[0];
    expect(isComponentInstance(inst)).toBe(true);
    expect(isComponentInstance(null)).toBe(false);
    expect(isComponentInstance([])).toBe(false);
    expect(isComponentInstance({ ...inst, schemaVersion: 99 })).toBe(false);
    expect(isComponentInstance({ ...inst, bundleUrl: "" })).toBe(false);
    expect(isComponentInstance({ ...inst, width: 100 })).toBe(false);
    expect(isComponentInstance({ ...inst, width: 900 })).toBe(false);
    expect(isComponentInstance({ ...inst, x: NaN })).toBe(false);
    expect(isComponentInstance({ ...inst, y: 200_000 })).toBe(false);
    expect(isComponentInstance({ ...inst, tokenPreset: "bad" })).toBe(false);
    expect(INSTANCE_SCHEMA_VERSION).toBe(2);
  });

  it("validates pin replies", () => {
    expect(isPinReply(validReply)).toBe(true);
    expect(isPinReply(null)).toBe(false);
    expect(isPinReply({ ...validReply, text: "   " })).toBe(false);
    expect(isPinReply({ ...validReply, createdAt: -1 })).toBe(false);
    expect(isPinReply({ ...validReply, authorName: "x".repeat(101) })).toBe(false);
  });

  it("validates pins and replies length limits", () => {
    expect(isPin(validPin)).toBe(true);
    expect(isPin({ ...validPin, resolved: true, resolvedBy: "user-ada" })).toBe(true);
    expect(isPin(null)).toBe(false);
    expect(isPin({ ...validPin, schemaVersion: 1 })).toBe(false);
    expect(isPin({ ...validPin, targetPath: [] })).toBe(false);
    expect(isPin({ ...validPin, needsReattachment: "no" })).toBe(false);
    expect(isPin({ ...validPin, resolvedBy: 42 })).toBe(false);
    expect(isPin({ ...validPin, replies: "nope" })).toBe(false);
    expect(
      isPin({
        ...validPin,
        replies: Array.from({ length: MAX_REPLIES_PER_PIN + 1 }, (_, i) => ({
          ...validReply,
          id: `r-${i}`,
        })),
      }),
    ).toBe(false);
    expect(isPin({ ...validPin, replies: [{ bad: true }] })).toBe(false);
  });

  it("validates boards including findings", () => {
    expect(isBoard({ ...initialBoard, pins: [validPin], findings: [validFinding] })).toBe(true);
    expect(isBoard(null)).toBe(false);
    expect(isBoard({ ...initialBoard, instances: [] })).toBe(false);
    expect(isBoard({ ...initialBoard, pins: [{ bad: true }] })).toBe(false);
    expect(isBoard({ ...initialBoard, findings: [{ bad: true }] })).toBe(false);
    expect(isBoard({ ...initialBoard, schemaVersion: 2 })).toBe(false);
  });
});

describe("board migration", () => {
  it("clones valid v4 boards with normalized identifiers", () => {
    const input = { ...initialBoard, pins: [validPin], findings: [validFinding] };
    const migrated = migrateBoard(input, "room-x", "ws-x");
    expect(migrated.id).toBe("room-x");
    expect(migrated.workspaceId).toBe("ws-x");
    expect(migrated.pins).toEqual([validPin]);
    expect(migrated.findings).toEqual([validFinding]);
    expect(migrated).not.toBe(input);
  });

  it("migrates v3 boards to v4 including v1 finding migration", () => {
    const v3 = {
      schemaVersion: 3,
      title: "v3 board",
      instances: [initialBoard.instances[0]],
      pins: [validPin],
      findings: [
        {
          schemaVersion: 1,
          id: "old-f",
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
        },
        { bad: true },
      ],
    };
    const migrated = migrateBoard(v3, "v3-room", "ws-3");
    expect(migrated.schemaVersion).toBe(4);
    expect(migrated.findings).toHaveLength(1);
    expect(migrated.findings[0].schemaVersion).toBe(2);
    expect(migrated.findings[0].status).toBe("open");

    const emptyV3 = migrateBoard({ schemaVersion: 3, title: "", instances: [] });
    expect(emptyV3.instances).toHaveLength(1);
    expect(emptyV3.pins).toEqual([]);
    expect(emptyV3.findings).toEqual([]);
  });

  it("migrates v2 boards to v4 including legacy tag mapping, pins, and fallbacks", () => {
    const v2 = {
      schemaVersion: 2,
      title: "",
      instances: [
        { bad: true },
        {
          id: "inst-1",
          tagName: "critique-sample-card",
          packageName: "@craft/welcome-card",
          packageVersion: "1.0.0",
          title: "Welcome card",
          x: 220,
          y: 140,
          width: 440,
          tokenPreset: "slate",
        },
        {
          id: "inst-2",
          tagName: "",
          packageName: "",
          packageVersion: "",
          title: "",
          x: "bad",
          y: -999_999,
          width: 900,
          tokenPreset: "invalid",
        },
      ],
      pins: [
        {
          id: "p1",
          instanceId: "inst-1",
          target: "heading",
          fallbackX: 5,
          fallbackY: 10,
          text: "Note",
          authorId: "user-ada",
          authorName: "Ada Lovelace",
          createdAt: 42,
          resolved: true,
          resolvedBy: "user-ada",
          replies: [validReply],
        },
        {
          id: "p1",
          target: "heading",
          text: "Duplicate",
        },
        {
          id: "p2",
          target: "eyebrow",
          text: "Resolved without resolvedBy",
          resolved: true,
          replies: "bad",
        },
      ],
    };
    const migrated = migrateBoard(v2, "v2-room", "ws-2");
    expect(migrated.schemaVersion).toBe(4);
    expect(migrated.instances).toHaveLength(2);
    expect(migrated.instances[0].tagName).toBe(DEFAULT_TAG_NAME);
    expect(migrated.instances[0].bundleUrl).toBe(DEFAULT_BUNDLE_URL);
    expect(migrated.instances[0].tokenPreset).toBe("slate");
    expect(migrated.instances[1].tagName).toBe(DEFAULT_TAG_NAME);
    expect(migrated.instances[1].y).toBe(-100_000);
    expect(migrated.instances[1].width).toBe(600);
    expect(migrated.instances[1].tokenPreset).toBe("paper");
    expect(migrated.pins).toHaveLength(2);
    expect(migrated.pins[0].targetPath).toEqual(["heading"]);
    expect(migrated.pins[0].replies).toEqual([validReply]);
    expect(migrated.pins[1].resolvedBy).toBe("legacy");
    expect(migrated.pins[1].replies).toEqual([]);

    const emptyV2 = migrateBoard({ schemaVersion: 2, title: "My board", instances: [] });
    expect(emptyV2.title).toBe("My board");
    expect(emptyV2.instances).toHaveLength(1);
    expect(emptyV2.pins).toEqual([]);
  });

  it("migrates legacy v1 boards safely with clamping and deduping", () => {
    const legacy = {
      x: 999_999,
      y: "bad",
      width: 100,
      pins: [
        { id: "p1", target: "heading", text: "Legacy note", author: "You", resolved: true },
        { id: "p1", target: "heading", text: "Duplicate", author: "You", resolved: false },
        { id: "p2", target: "eyebrow", text: "Open note", author: 99, resolved: "nope" },
        { id: "bad-pin" },
        null,
      ],
    };
    const migrated = migrateBoard(legacy, "legacy-room", "ws-1");
    expect(migrated.schemaVersion).toBe(BOARD_SCHEMA_VERSION);
    expect(migrated.instances[0].x).toBe(100_000);
    expect(migrated.instances[0].y).toBe(125);
    expect(migrated.instances[0].width).toBe(240);
    expect(migrated.pins).toHaveLength(2);
    expect(migrated.pins[0]).toMatchObject({
      id: "p1",
      authorName: "You",
      targetPath: ["heading"],
      needsReattachment: false,
      resolved: true,
      resolvedBy: "legacy",
    });
    expect(migrated.pins[1]).toMatchObject({
      id: "p2",
      authorName: "Legacy reviewer",
      resolved: false,
      resolvedBy: null,
    });
  });

  it("handles legacy objects with no pins array and corrupt inputs", () => {
    const migrated = migrateBoard({ x: 50, y: 80, width: 420 });
    expect(migrated.instances[0].x).toBe(50);
    expect(migrated.pins).toEqual([]);
    for (const raw of [null, undefined, 42, "corrupt", {}]) {
      expect(migrateBoard(raw, "fresh-id")).toEqual(createInitialBoard("fresh-id"));
    }
  });
});
