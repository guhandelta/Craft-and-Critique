import { describe, expect, it } from "vitest";
import {
  BOARD_SCHEMA_VERSION,
  createInitialBoard,
  DEFAULT_BOARD_ID,
  DEFAULT_INSTANCE_ID,
  DEFAULT_WORKSPACE_ID,
  initialBoard,
  INSTANCE_SCHEMA_VERSION,
  isBoard,
  isComponentInstance,
  isPin,
  isPinReply,
  isTokenPreset,
  MAX_REPLIES_PER_PIN,
  migrateBoard,
  PIN_SCHEMA_VERSION,
  TOKEN_PRESET_IDS,
  TOKEN_THEMES,
  type Pin,
  type PinReply,
} from "../../src/lib/board";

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

  it("creates independent v2 boards", () => {
    const a = createInitialBoard("board-a", "ws-1");
    const b = createInitialBoard("board-b", "ws-2");
    expect(a.schemaVersion).toBe(BOARD_SCHEMA_VERSION);
    expect(a.id).toBe("board-a");
    expect(a.workspaceId).toBe("ws-1");
    expect(b.id).toBe("board-b");
    expect(initialBoard.id).toBe(DEFAULT_BOARD_ID);
    expect(initialBoard.workspaceId).toBe(DEFAULT_WORKSPACE_ID);
    expect(isBoard(a)).toBe(true);
  });
});

describe("schema validators", () => {
  it("validates component instances", () => {
    const inst = initialBoard.instances[0];
    expect(isComponentInstance(inst)).toBe(true);
    expect(isComponentInstance(null)).toBe(false);
    expect(isComponentInstance([])).toBe(false);
    expect(isComponentInstance({ ...inst, schemaVersion: 99 })).toBe(false);
    expect(isComponentInstance({ ...inst, id: "" })).toBe(false);
    expect(isComponentInstance({ ...inst, width: 100 })).toBe(false);
    expect(isComponentInstance({ ...inst, width: 900 })).toBe(false);
    expect(isComponentInstance({ ...inst, x: NaN })).toBe(false);
    expect(isComponentInstance({ ...inst, y: 200_000 })).toBe(false);
    expect(isComponentInstance({ ...inst, tokenPreset: "bad" })).toBe(false);
    expect(INSTANCE_SCHEMA_VERSION).toBe(1);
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

  it("validates boards", () => {
    expect(isBoard({ ...initialBoard, pins: [validPin] })).toBe(true);
    expect(isBoard(null)).toBe(false);
    expect(isBoard({ ...initialBoard, instances: [] })).toBe(false);
    expect(isBoard({ ...initialBoard, pins: [{ bad: true }] })).toBe(false);
    expect(isBoard({ ...initialBoard, schemaVersion: 1 })).toBe(false);
  });
});

describe("board migration", () => {
  it("clones valid v2 boards with normalized identifiers", () => {
    const input = { ...initialBoard, pins: [validPin] };
    const migrated = migrateBoard(input, "room-x", "ws-x");
    expect(migrated.id).toBe("room-x");
    expect(migrated.workspaceId).toBe("ws-x");
    expect(migrated.pins).toEqual([validPin]);
    expect(migrated).not.toBe(input);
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

  it("handles legacy objects with no pins array", () => {
    const migrated = migrateBoard({ x: 50, y: 80, width: 420 });
    expect(migrated.instances[0].x).toBe(50);
    expect(migrated.instances[0].y).toBe(80);
    expect(migrated.instances[0].width).toBe(420);
    expect(migrated.pins).toEqual([]);
  });

  it("falls back to initial board on corrupt inputs", () => {
    for (const raw of [null, undefined, 42, "corrupt", {}]) {
      expect(migrateBoard(raw, "fresh-id")).toEqual(createInitialBoard("fresh-id"));
    }
  });
});
