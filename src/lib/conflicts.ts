import type { Operation } from "./protocol";

export type ConflictNotice = {
  kind: "concurrent-overwrite" | "deleted-target";
  targetId: string;
  fieldGroup: string;
  baseRevision: number;
  serverRevision: number;
  resolution: "server-order-lww" | "delete-wins";
  message: string;
};

export type OpTouch = {
  targetId: string;
  fieldGroup: string;
  deleted?: boolean;
};

export function classifyOperationTouch(op: Operation): OpTouch | null {
  if (op.type === "move-instance") return { targetId: op.instanceId, fieldGroup: "position" };
  if (op.type === "resize-instance") return { targetId: op.instanceId, fieldGroup: "width" };
  if (op.type === "set-token") return { targetId: op.instanceId, fieldGroup: "token" };
  if (op.type === "upgrade-instance") return { targetId: op.instanceId, fieldGroup: "version" };
  if (op.type === "remove-instance") return { targetId: op.instanceId, fieldGroup: "instance", deleted: true };
  if (op.type === "resolve-pin") return { targetId: op.pinId, fieldGroup: "pin-status" };
  if (op.type === "reattach-pin") return { targetId: op.pinId, fieldGroup: "pin-target" };
  if (op.type === "triage-finding") return { targetId: op.findingId, fieldGroup: "finding-status" };
  return null;
}

export function detectConflict(
  incoming: Operation,
  baseRevision: number | undefined,
  currentRevision: number,
  intervening: ReadonlyArray<{ revision: number; actorId: string; op: Operation }>,
  actorId: string,
): ConflictNotice | null {
  if (baseRevision === undefined || baseRevision >= currentRevision) return null;
  const incomingTouch = classifyOperationTouch(incoming);
  if (!incomingTouch) return null;

  for (const entry of intervening) {
    if (entry.revision <= baseRevision) continue;
    const otherTouch = classifyOperationTouch(entry.op);
    if (!otherTouch || otherTouch.targetId !== incomingTouch.targetId) continue;
    if (otherTouch.deleted) {
      return {
        kind: "deleted-target",
        targetId: incomingTouch.targetId,
        fieldGroup: incomingTouch.fieldGroup,
        baseRevision,
        serverRevision: currentRevision,
        resolution: "delete-wins",
        message: `Target "${incomingTouch.targetId}" was deleted at rev ${entry.revision}; delete wins`,
      };
    }
    if (entry.actorId !== actorId && otherTouch.fieldGroup === incomingTouch.fieldGroup) {
      return {
        kind: "concurrent-overwrite",
        targetId: incomingTouch.targetId,
        fieldGroup: incomingTouch.fieldGroup,
        baseRevision,
        serverRevision: currentRevision,
        resolution: "server-order-lww",
        message: `Concurrent edit on "${incomingTouch.targetId}" (${incomingTouch.fieldGroup}) since rev ${baseRevision}; resolved by server order`,
      };
    }
  }
  return null;
}
