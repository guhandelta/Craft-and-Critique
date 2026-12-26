import type { Pin } from "./board";

export const MAX_SHADOW_DEPTH = 16;

export type InspectableRect = { left: number; top: number; width: number; height: number };

export type InspectableNode = {
  tagName?: string;
  getAttribute?(name: string): string | null;
  shadowRoot?: { children: ArrayLike<InspectableNode> } | null;
  children?: ArrayLike<InspectableNode>;
  getBoundingClientRect?(): InspectableRect;
};

export type InspectedTarget = {
  id: string;
  path: string[];
  depth: number;
  tagName: string;
  element: InspectableNode;
};

function readCritiqueId(node: unknown): string | null {
  if (!node || typeof node !== "object") return null;
  const candidate = node as InspectableNode;
  if (typeof candidate.getAttribute !== "function") return null;
  const id = candidate.getAttribute("data-critique-id");
  return typeof id === "string" && id.trim().length > 0 ? id.trim() : null;
}

export function collectShadowTargets(
  root: InspectableNode | { children: ArrayLike<InspectableNode> },
  basePath: string[] = [],
  depth = 0,
): InspectedTarget[] {
  if (depth > MAX_SHADOW_DEPTH) return [];
  const results: InspectedTarget[] = [];
  const children = root.children;
  if (!children) return results;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const critiqueId = readCritiqueId(child);
    const nextPath = critiqueId ? [...basePath, critiqueId] : basePath;
    if (critiqueId) {
      results.push({
        id: critiqueId,
        path: nextPath,
        depth,
        tagName: (child.tagName ?? "").toLowerCase(),
        element: child,
      });
    }
    if (child.shadowRoot) {
      results.push(...collectShadowTargets(child.shadowRoot, nextPath, depth + 1));
    }
    if (child.children && child.children.length > 0) {
      results.push(...collectShadowTargets(child as { children: ArrayLike<InspectableNode> }, nextPath, depth + 1));
    }
  }
  return results;
}

export function resolveTargetFromComposedPath(
  composedPath: readonly unknown[],
): { id: string; path: string[]; element: InspectableNode } | null {
  const matched: Array<{ id: string; element: InspectableNode }> = [];
  // composedPath goes inner -> outer; reverse to collect outer -> inner targetPath.
  for (let i = composedPath.length - 1; i >= 0; i--) {
    const entry = composedPath[i];
    const id = readCritiqueId(entry);
    if (id) matched.push({ id, element: entry as InspectableNode });
  }
  if (matched.length === 0) return null;
  const deepest = matched[matched.length - 1];
  return {
    id: deepest.id,
    path: matched.map((item) => item.id),
    element: deepest.element,
  };
}

export function findTargetInShadowTree(
  root: InspectableNode,
  targetId: string,
  targetPath?: readonly string[],
): InspectableNode | null {
  const targets = collectShadowTargets({ children: [root] });
  if (targetPath && targetPath.length > 0) {
    const exact = targets.find(
      (entry) =>
        entry.path.length === targetPath.length &&
        entry.path.every((segment, idx) => segment === targetPath[idx]),
    );
    if (exact) return exact.element;
  }
  const byId = targets.find((entry) => entry.id === targetId);
  return byId ? byId.element : null;
}

export function evaluatePinAttachments(
  pins: readonly Pin[],
  instanceId: string,
  presentIds: ReadonlySet<string>,
): Pin[] {
  return pins.map((pin) => {
    if (pin.instanceId !== instanceId) return pin;
    const missing = !presentIds.has(pin.target);
    return pin.needsReattachment === missing ? pin : { ...pin, needsReattachment: missing };
  });
}
