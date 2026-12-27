import type { Pin } from "./board";
import type { Operation } from "./protocol";

export const MAX_HISTORY_SNAPSHOTS = 200;

export type HistoryEntry = {
  revision: number;
  actorId: string;
  actorName: string;
  summary: string;
  createdAt: number;
};

export function summarizeOperation(op: Operation): string {
  switch (op.type) {
    case "add-instance":
      return `Placed ${op.instance.packageName}@${op.instance.packageVersion}`;
    case "upgrade-instance":
      return `Upgraded ${op.instanceId} to v${op.packageVersion}`;
    case "remove-instance":
      return `Removed instance ${op.instanceId}`;
    case "move-instance":
      return `Moved ${op.instanceId} to (${op.x}, ${op.y})`;
    case "resize-instance":
      return `Resized ${op.instanceId} to ${op.width}px`;
    case "set-token":
      return `Set ${op.instanceId} theme to ${op.tokenPreset}`;
    case "add-pin":
      return `Pinned critique on #${op.pin.target}`;
    case "reply-pin":
      return `Replied to critique ${op.pinId.slice(0, 8)}`;
    case "resolve-pin":
      return op.resolved ? `Resolved critique ${op.pinId.slice(0, 8)}` : `Reopened critique ${op.pinId.slice(0, 8)}`;
    case "reattach-pin":
      return `Reattached critique to #${op.target}`;
    case "record-findings":
      return `Recorded ${op.findings.length} check findings on ${op.instanceId}`;
    case "triage-finding":
      return `Marked finding ${op.status}`;
    case "restore-snapshot":
      return `Restored board from rev ${op.targetRevision}`;
    case "reset":
      return "Reset board to default state";
  }
}

export function previewUpgradeDetachedPins(
  pins: readonly Pin[],
  instanceId: string,
  targetCritiqueIds: readonly string[],
): { attached: Pin[]; detached: Pin[] } {
  const present = new Set(targetCritiqueIds);
  const attached: Pin[] = [];
  const detached: Pin[] = [];
  for (const pin of pins) {
    if (pin.instanceId !== instanceId) continue;
    if (present.has(pin.target)) {
      attached.push(pin);
    } else {
      detached.push(pin);
    }
  }
  return { attached, detached };
}
