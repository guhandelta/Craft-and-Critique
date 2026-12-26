import type { AuthUser } from "./auth";
import {
  createInitialBoard,
  isComponentInstance,
  isPin,
  isPinReply,
  isTargetPath,
  isTokenPreset,
  MAX_COORD,
  MAX_INSTANCE_WIDTH,
  MIN_INSTANCE_WIDTH,
  OPERATION_SCHEMA_VERSION,
  type Board,
  type ComponentInstance,
  type Pin,
  type PinReply,
  type TokenPresetId,
} from "./board";
import { isCheckFinding, type CheckFinding } from "./checks";
import { evaluatePinAttachments } from "./inspector";
import type { BoardRole, MemberSummary } from "./permissions";
import type { PresenceEntry } from "./presence";
import { isImmutableBundleUrl, isPackageName, isSemver } from "./registry";

export const MAX_FINDINGS_PER_OP = 200;

export type Operation =
  | {
      schemaVersion: typeof OPERATION_SCHEMA_VERSION;
      id: string;
      type: "add-instance";
      instance: ComponentInstance;
    }
  | {
      schemaVersion: typeof OPERATION_SCHEMA_VERSION;
      id: string;
      type: "upgrade-instance";
      instanceId: string;
      packageName: string;
      packageVersion: string;
      tagName: string;
      bundleUrl: string;
      integrity: string;
      presentCritiqueIds: string[];
    }
  | {
      schemaVersion: typeof OPERATION_SCHEMA_VERSION;
      id: string;
      type: "remove-instance";
      instanceId: string;
    }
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
      type: "reattach-pin";
      pinId: string;
      target: string;
      targetPath: string[];
      fallbackX: number;
      fallbackY: number;
    }
  | {
      schemaVersion: typeof OPERATION_SCHEMA_VERSION;
      id: string;
      type: "record-findings";
      instanceId: string;
      findings: CheckFinding[];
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
      shareMode?: boolean;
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
  if (op.type === "add-instance") {
    if (board.instances.some((inst) => inst.id === op.instance.id)) return board;
    return {
      ...board,
      instances: [...board.instances, { ...op.instance }],
    };
  }
  if (op.type === "upgrade-instance") {
    if (!board.instances.some((inst) => inst.id === op.instanceId)) return board;
    const present = new Set(op.presentCritiqueIds);
    return {
      ...board,
      instances: board.instances.map((inst) =>
        inst.id === op.instanceId
          ? {
              ...inst,
              packageName: op.packageName,
              packageVersion: op.packageVersion,
              tagName: op.tagName,
              bundleUrl: op.bundleUrl,
              integrity: op.integrity,
            }
          : inst,
      ),
      pins: evaluatePinAttachments(board.pins, op.instanceId, present),
    };
  }
  if (op.type === "remove-instance") {
    if (board.instances.length <= 1 || !board.instances.some((inst) => inst.id === op.instanceId)) {
      return board;
    }
    return {
      ...board,
      instances: board.instances.filter((inst) => inst.id !== op.instanceId),
      pins: board.pins.map((pin) =>
        pin.instanceId === op.instanceId ? { ...pin, needsReattachment: true } : pin,
      ),
      findings: board.findings.filter((finding) => finding.instanceId !== op.instanceId),
    };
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
      pins: [
        ...board.pins,
        { ...op.pin, targetPath: [...op.pin.targetPath], replies: [...op.pin.replies] },
      ],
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
  if (op.type === "reattach-pin") {
    if (!board.pins.some((pin) => pin.id === op.pinId)) return board;
    return {
      ...board,
      pins: board.pins.map((pin) =>
        pin.id === op.pinId
          ? {
              ...pin,
              target: op.target,
              targetPath: [...op.targetPath],
              fallbackX: op.fallbackX,
              fallbackY: op.fallbackY,
              needsReattachment: false,
            }
          : pin,
      ),
    };
  }
  if (op.type === "record-findings") {
    if (!board.instances.some((inst) => inst.id === op.instanceId)) return board;
    const retained = board.findings.filter((finding) => finding.instanceId !== op.instanceId);
    return {
      ...board,
      findings: [...retained, ...op.findings.map((finding) => ({ ...finding }))],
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
  if (op.type === "add-instance") {
    return isComponentInstance(op.instance) && isImmutableBundleUrl(op.instance.bundleUrl);
  }
  if (op.type === "upgrade-instance") {
    return (
      isNonEmptyId(op.instanceId) &&
      isPackageName(op.packageName) &&
      isSemver(op.packageVersion) &&
      isNonEmptyId(op.tagName, 100) &&
      typeof op.bundleUrl === "string" &&
      isImmutableBundleUrl(op.bundleUrl) &&
      isNonEmptyId(op.integrity, 160) &&
      Array.isArray(op.presentCritiqueIds) &&
      op.presentCritiqueIds.length <= 64 &&
      op.presentCritiqueIds.every((id) => isNonEmptyId(id, 100))
    );
  }
  if (op.type === "remove-instance") {
    return isNonEmptyId(op.instanceId);
  }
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
  if (op.type === "reattach-pin") {
    return (
      isNonEmptyId(op.pinId) &&
      isNonEmptyId(op.target, 100) &&
      isTargetPath(op.targetPath) &&
      isFiniteCoord(op.fallbackX) &&
      isFiniteCoord(op.fallbackY)
    );
  }
  if (op.type === "record-findings") {
    return (
      isNonEmptyId(op.instanceId) &&
      Array.isArray(op.findings) &&
      op.findings.length <= MAX_FINDINGS_PER_OP &&
      op.findings.every(isCheckFinding)
    );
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
