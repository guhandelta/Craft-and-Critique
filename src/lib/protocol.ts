import {
  createInitialBoard,
  isPin,
  isPinReply,
  isTokenPreset,
  MAX_COORD,
  MAX_INSTANCE_WIDTH,
  MIN_INSTANCE_WIDTH,
  OPERATION_SCHEMA_VERSION,
  type Board,
  type Pin,
  type PinReply,
  type TokenPresetId,
} from "./board";
import type { BoardRole, MemberSummary } from "./permissions";
import type { AuthUser } from "./auth";
import type { PresenceEntry } from "./presence";

export type Operation =
  | {
      schemaVersion: typeof OPERATION_SCHEMA_VERSION;
      id: string;
      type: "move-instance";
      instanceId: string;
      x: number;
      y: number;
    }
  | {
      schemaVersion: typeof OPERATION_SCHEMA_VERSION;
      id: string;
      type: "resize-instance";
      instanceId: string;
      width: number;
    }
  | {
      schemaVersion: typeof OPERATION_SCHEMA_VERSION;
      id: string;
      type: "set-token";
      instanceId: string;
      tokenPreset: TokenPresetId;
    }
  | {
      schemaVersion: typeof OPERATION_SCHEMA_VERSION;
      id: string;
      type: "add-pin";
      pin: Pin;
    }
  | {
      schemaVersion: typeof OPERATION_SCHEMA_VERSION;
      id: string;
      type: "reply-pin";
      pinId: string;
      reply: PinReply;
    }
  | {
      schemaVersion: typeof OPERATION_SCHEMA_VERSION;
      id: string;
      type: "resolve-pin";
      pinId: string;
      resolved: boolean;
      resolvedBy?: string | null;
    }
  | {
      schemaVersion: typeof OPERATION_SCHEMA_VERSION;
      id: string;
      type: "reset";
    };

export type StoredOperation = {
  revision: number;
  id: string;
  actorId: string;
  appliedAt: number;
  op: Operation;
};

export type ClientPresencePayload = {
  x: number;
  y: number;
  selectedInstanceId: string | null;
  selectedTarget: string | null;
};

export type RoomMessage =
  | {
      type: "snapshot";
      schemaVersion: typeof OPERATION_SCHEMA_VERSION;
      board: Board;
      revision: number;
      role: BoardRole;
      actor: AuthUser;
      members: MemberSummary[];
      presence: PresenceEntry[];
    }
  | {
      type: "replay";
      schemaVersion: typeof OPERATION_SCHEMA_VERSION;
      fromRevision: number;
      revision: number;
      operations: StoredOperation[];
      truncated: boolean;
    }
  | {
      type: "applied";
      schemaVersion: typeof OPERATION_SCHEMA_VERSION;
      op: Operation;
      revision: number;
      actorId: string;
      appliedAt: number;
      duplicate?: boolean;
    }
  | { type: "presence"; entry: PresenceEntry }
  | { type: "presence-left"; clientId: string }
  | { type: "members-updated"; members: MemberSummary[]; role: BoardRole }
  | { type: "error"; code: string; message: string; opId?: string }
  | { type: "pong"; ts: number };

function isNonEmptyId(value: unknown, maxLength = 80): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

function isFiniteCoord(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) < MAX_COORD;
}

export function applyOperation(board: Board, op: Operation): Board {
  if (op.type === "reset") {
    return createInitialBoard(board.id, board.workspaceId);
  }
  if (op.type === "move-instance") {
    if (!board.instances.some((inst) => inst.id === op.instanceId)) return board;
    return {
      ...board,
      instances: board.instances.map((inst) =>
        inst.id === op.instanceId ? { ...inst, x: op.x, y: op.y } : inst,
      ),
    };
  }
  if (op.type === "resize-instance") {
    if (!board.instances.some((inst) => inst.id === op.instanceId)) return board;
    return {
      ...board,
      instances: board.instances.map((inst) =>
        inst.id === op.instanceId ? { ...inst, width: op.width } : inst,
      ),
    };
  }
  if (op.type === "set-token") {
    if (!board.instances.some((inst) => inst.id === op.instanceId)) return board;
    return {
      ...board,
      instances: board.instances.map((inst) =>
        inst.id === op.instanceId ? { ...inst, tokenPreset: op.tokenPreset } : inst,
      ),
    };
  }
  if (op.type === "add-pin") {
    if (!board.instances.some((inst) => inst.id === op.pin.instanceId)) return board;
    if (board.pins.some((pin) => pin.id === op.pin.id)) return board;
    return {
      ...board,
      pins: [...board.pins, { ...op.pin, replies: [...op.pin.replies] }],
    };
  }
  if (op.type === "reply-pin") {
    const target = board.pins.find((pin) => pin.id === op.pinId);
    if (!target || target.replies.some((reply) => reply.id === op.reply.id)) return board;
    return {
      ...board,
      pins: board.pins.map((pin) =>
        pin.id === op.pinId ? { ...pin, replies: [...pin.replies, { ...op.reply }] } : pin,
      ),
    };
  }
  if (!board.pins.some((pin) => pin.id === op.pinId)) return board;
  return {
    ...board,
    pins: board.pins.map((pin) =>
      pin.id === op.pinId
        ? { ...pin, resolved: op.resolved, resolvedBy: op.resolved ? (op.resolvedBy ?? null) : null }
        : pin,
    ),
  };
}

export function applyReplay(
  board: Board,
  currentRevision: number,
  operations: StoredOperation[],
): { board: Board; revision: number } {
  const pending = operations
    .filter((entry) => entry.revision > currentRevision)
    .sort((a, b) => a.revision - b.revision);
  let nextBoard = board;
  let nextRevision = currentRevision;
  for (const entry of pending) {
    nextBoard = applyOperation(nextBoard, entry.op);
    nextRevision = entry.revision;
  }
  return { board: nextBoard, revision: nextRevision };
}

export function stampOperationActor(
  op: Operation,
  actor: { id: string; name: string },
  now: number,
): Operation {
  if (op.type === "add-pin") {
    return {
      ...op,
      pin: {
        ...op.pin,
        authorId: actor.id,
        authorName: actor.name,
        createdAt: now,
        resolvedBy: op.pin.resolved ? actor.id : null,
      },
    };
  }
  if (op.type === "reply-pin") {
    return {
      ...op,
      reply: {
        ...op.reply,
        authorId: actor.id,
        authorName: actor.name,
        createdAt: now,
      },
    };
  }
  if (op.type === "resolve-pin") {
    return {
      ...op,
      resolvedBy: op.resolved ? actor.id : null,
    };
  }
  return op;
}

export function isOperation(input: unknown): input is Operation {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const op = input as Record<string, unknown>;
  if (op.schemaVersion !== OPERATION_SCHEMA_VERSION || !isNonEmptyId(op.id)) return false;
  if (op.type === "reset") return true;
  if (op.type === "move-instance") {
    return isNonEmptyId(op.instanceId) && isFiniteCoord(op.x) && isFiniteCoord(op.y);
  }
  if (op.type === "resize-instance") {
    return (
      isNonEmptyId(op.instanceId) &&
      typeof op.width === "number" &&
      Number.isFinite(op.width) &&
      op.width >= MIN_INSTANCE_WIDTH &&
      op.width <= MAX_INSTANCE_WIDTH
    );
  }
  if (op.type === "set-token") {
    return isNonEmptyId(op.instanceId) && isTokenPreset(op.tokenPreset);
  }
  if (op.type === "add-pin") {
    return isPin(op.pin);
  }
  if (op.type === "reply-pin") {
    return isNonEmptyId(op.pinId) && isPinReply(op.reply);
  }
  if (op.type === "resolve-pin") {
    return (
      isNonEmptyId(op.pinId) &&
      typeof op.resolved === "boolean" &&
      (op.resolvedBy === undefined || op.resolvedBy === null || isNonEmptyId(op.resolvedBy, 100))
    );
  }
  return false;
}

export function isPresencePayload(input: unknown): input is ClientPresencePayload {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const payload = input as Record<string, unknown>;
  return (
    isFiniteCoord(payload.x) &&
    isFiniteCoord(payload.y) &&
    (payload.selectedInstanceId === null || isNonEmptyId(payload.selectedInstanceId, 80)) &&
    (payload.selectedTarget === null || isNonEmptyId(payload.selectedTarget, 100))
  );
}
