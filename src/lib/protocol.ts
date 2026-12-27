import type { AuthUser } from "./auth";
import {
  createInitialBoard,
  isBoard,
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
import {
  isCheckFinding,
  isFindingStatus,
  mergeDeduplicatedFindings,
  type CheckFinding,
  type FindingStatus,
} from "./checks";
import type { ConflictNotice } from "./conflicts";
import { evaluatePinAttachments } from "./inspector";
import type { BoardRole, MemberSummary } from "./permissions";
import type { PresenceEntry } from "./presence";
import { isImmutableBundleUrl, isPackageName, isSemver } from "./registry";

export const MAX_FINDINGS_PER_OP = 200;

type BaseOp = {
  schemaVersion: typeof OPERATION_SCHEMA_VERSION;
  id: string;
  baseRevision?: number;
};

export type Operation =
  | (BaseOp & {
      type: "add-instance";
      instance: ComponentInstance;
    })
  | (BaseOp & {
      type: "upgrade-instance";
      instanceId: string;
      packageName: string;
      packageVersion: string;
      tagName: string;
      bundleUrl: string;
      integrity: string;
      presentCritiqueIds: string[];
    })
  | (BaseOp & {
      type: "remove-instance";
      instanceId: string;
    })
  | (BaseOp & {
      type: "move-instance";
      instanceId: string;
      x: number;
      y: number;
    })
  | (BaseOp & {
      type: "resize-instance";
      instanceId: string;
      width: number;
    })
  | (BaseOp & {
      type: "set-token";
      instanceId: string;
      tokenPreset: TokenPresetId;
    })
  | (BaseOp & {
      type: "add-pin";
      pin: Pin;
    })
  | (BaseOp & {
      type: "reply-pin";
      pinId: string;
      reply: PinReply;
    })
  | (BaseOp & {
      type: "resolve-pin";
      pinId: string;
      resolved: boolean;
      resolvedBy?: string | null;
    })
  | (BaseOp & {
      type: "reattach-pin";
      pinId: string;
      target: string;
      targetPath: string[];
      fallbackX: number;
      fallbackY: number;
    })
  | (BaseOp & {
      type: "record-findings";
      instanceId: string;
      findings: CheckFinding[];
    })
  | (BaseOp & {
      type: "triage-finding";
      findingId: string;
      status: FindingStatus;
      reason: string;
      resolvedBy?: string | null;
      resolvedAt?: number | null;
    })
  | (BaseOp & {
      type: "restore-snapshot";
      targetRevision: number;
      board: Board;
    })
  | (BaseOp & {
      type: "reset";
    });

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
      conflict?: ConflictNotice | null;
    }
  | { type: "presence"; entry: PresenceEntry }
  | { type: "presence-left"; clientId: string }
  | { type: "members-updated"; members: MemberSummary[]; role: BoardRole }
  | { type: "error"; code: string; message: string; opId?: string }
  | { type: "pong"; ts: number };

function isNonEmptyId(value: unknown, maxLength = 120): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

function isFiniteCoord(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) < MAX_COORD;
}

function isOptionalBaseRevision(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
  );
}

export function applyOperation(board: Board, op: Operation): Board {
  if (op.type === "reset") {
    return createInitialBoard(board.id, board.workspaceId);
  }
  if (op.type === "restore-snapshot") {
    return {
      ...structuredClone(op.board),
      id: board.id,
      workspaceId: board.workspaceId,
    };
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
    return {
      ...board,
      findings: mergeDeduplicatedFindings(board.findings, op.findings, op.instanceId),
    };
  }
  if (op.type === "triage-finding") {
    if (!board.findings.some((finding) => finding.id === op.findingId)) return board;
    return {
      ...board,
      findings: board.findings.map((finding) =>
        finding.id === op.findingId
          ? {
              ...finding,
              status: op.status,
              resolutionReason: op.status === "open" ? null : op.reason.trim(),
              resolvedBy: op.status === "open" ? null : (op.resolvedBy ?? null),
              resolvedAt: op.status === "open" ? null : (op.resolvedAt ?? null),
            }
          : finding,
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
  if (op.type === "triage-finding") {
    return {
      ...op,
      resolvedBy: op.status === "open" ? null : actor.id,
      resolvedAt: op.status === "open" ? null : now,
    };
  }
  return op;
}

export function isOperation(input: unknown): input is Operation {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const op = input as Record<string, unknown>;
  if (
    op.schemaVersion !== OPERATION_SCHEMA_VERSION ||
    !isNonEmptyId(op.id, 80) ||
    !isOptionalBaseRevision(op.baseRevision)
  ) {
    return false;
  }
  if (op.type === "reset") return true;
  if (op.type === "restore-snapshot") {
    return (
      typeof op.targetRevision === "number" &&
      Number.isSafeInteger(op.targetRevision) &&
      op.targetRevision >= 0 &&
      isBoard(op.board)
    );
  }
  if (op.type === "add-instance") {
    return isComponentInstance(op.instance) && isImmutableBundleUrl(op.instance.bundleUrl);
  }
  if (op.type === "upgrade-instance") {
    return (
      isNonEmptyId(op.instanceId, 80) &&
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
    return isNonEmptyId(op.instanceId, 80);
  }
  if (op.type === "move-instance") {
    return isNonEmptyId(op.instanceId, 80) && isFiniteCoord(op.x) && isFiniteCoord(op.y);
  }
  if (op.type === "resize-instance") {
    return (
      isNonEmptyId(op.instanceId, 80) &&
      typeof op.width === "number" &&
      Number.isFinite(op.width) &&
      op.width >= MIN_INSTANCE_WIDTH &&
      op.width <= MAX_INSTANCE_WIDTH
    );
  }
  if (op.type === "set-token") {
    return isNonEmptyId(op.instanceId, 80) && isTokenPreset(op.tokenPreset);
  }
  if (op.type === "add-pin") {
    return isPin(op.pin);
  }
  if (op.type === "reply-pin") {
    return isNonEmptyId(op.pinId, 80) && isPinReply(op.reply);
  }
  if (op.type === "reattach-pin") {
    return (
      isNonEmptyId(op.pinId, 80) &&
      isNonEmptyId(op.target, 100) &&
      isTargetPath(op.targetPath) &&
      isFiniteCoord(op.fallbackX) &&
      isFiniteCoord(op.fallbackY)
    );
  }
  if (op.type === "record-findings") {
    return (
      isNonEmptyId(op.instanceId, 80) &&
      Array.isArray(op.findings) &&
      op.findings.length <= MAX_FINDINGS_PER_OP &&
      op.findings.every(isCheckFinding)
    );
  }
  if (op.type === "triage-finding") {
    const statusOk = isFindingStatus(op.status);
    const reasonOk =
      typeof op.reason === "string" &&
      op.reason.length <= 400 &&
      (op.status === "open" || op.reason.trim().length > 0);
    return isNonEmptyId(op.findingId, 120) && statusOk && reasonOk;
  }
  if (op.type === "resolve-pin") {
    return (
      isNonEmptyId(op.pinId, 80) &&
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
