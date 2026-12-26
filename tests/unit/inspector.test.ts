import { describe, expect, it } from "vitest";
import { PIN_SCHEMA_VERSION, type Pin } from "../../src/lib/board";
import {
  collectShadowTargets,
  evaluatePinAttachments,
  findTargetInShadowTree,
  MAX_SHADOW_DEPTH,
  resolveTargetFromComposedPath,
  type InspectableNode,
} from "../../src/lib/inspector";

function node(
  tagName: string,
  critiqueId: string | null,
  opts?: { children?: InspectableNode[]; shadowChildren?: InspectableNode[] },
): InspectableNode {
  return {
    tagName,
    getAttribute: (name) => (name === "data-critique-id" ? critiqueId : null),
    children: opts?.children ?? [],
    shadowRoot: opts?.shadowChildren ? { children: opts.shadowChildren } : null,
  };
}

describe("recursive Shadow DOM inspector", () => {
  const pillLabel = node("SPAN", "pill-label");
  const pillHost = node("CRITIQUE-STATUS-PILL", "status-pill", { shadowChildren: [pillLabel] });
  const heading = node("H2", "heading");
  const wrapper = node("DIV", null, { children: [heading, pillHost] });
  const card = node("SECTION", "card", { children: [wrapper] });
  const host = node("CRITIQUE-WELCOME-CARD", null, { shadowChildren: [card] });

  it("recursively collects targets across nested open Shadow Roots", () => {
    const targets = collectShadowTargets({ children: [host] });
    expect(targets.map((t) => ({ id: t.id, path: t.path }))).toEqual([
      { id: "card", path: ["card"] },
      { id: "heading", path: ["card", "heading"] },
      { id: "status-pill", path: ["card", "status-pill"] },
      { id: "pill-label", path: ["card", "status-pill", "pill-label"] },
    ]);
  });

  it("stops recursion beyond MAX_SHADOW_DEPTH and handles empty nodes", () => {
    expect(collectShadowTargets({ children: [node("DIV", "deep")] }, [], MAX_SHADOW_DEPTH + 1)).toEqual([]);
    expect(collectShadowTargets({})).toEqual([]);
    const minimal: InspectableNode = {};
    expect(collectShadowTargets({ children: [minimal] })).toEqual([]);
    expect(collectShadowTargets({ children: [{ getAttribute: () => "   " }] })).toEqual([]);
    expect(collectShadowTargets({ children: [{ getAttribute: () => "no-tag" }] })[0].tagName).toBe("");
  });

  it("resolves target and hierarchical path from composedPath", () => {
    expect(resolveTargetFromComposedPath([null, {}, pillLabel, pillHost, card, host])).toEqual({
      id: "pill-label",
      path: ["card", "status-pill", "pill-label"],
      element: pillLabel,
    });
    expect(resolveTargetFromComposedPath([null, host])).toBeNull();
  });

  it("finds targets by exact path first, then falls back to ID", () => {
    expect(findTargetInShadowTree(host, "pill-label", ["card", "status-pill", "pill-label"])).toBe(pillLabel);
    expect(findTargetInShadowTree(host, "heading", ["old", "path"])).toBe(heading);
    expect(findTargetInShadowTree(host, "heading")).toBe(heading);
    expect(findTargetInShadowTree(host, "missing")).toBeNull();
  });

  it("evaluates pin attachment flags after package upgrades", () => {
    const p1: Pin = {
      schemaVersion: PIN_SCHEMA_VERSION,
      id: "p1",
      instanceId: "i1",
      target: "eyebrow",
      targetPath: ["card", "eyebrow"],
      needsReattachment: false,
      fallbackX: 0,
      fallbackY: 0,
      text: "Check eyebrow",
      authorId: "u1",
      authorName: "Ada",
      createdAt: 1,
      resolved: false,
      resolvedBy: null,
      replies: [],
    };
    const p2: Pin = { ...p1, id: "p2", target: "heading", targetPath: ["card", "heading"] };
    const p3: Pin = { ...p1, id: "p3", instanceId: "i2" };

    const updated = evaluatePinAttachments([p1, p2, p3], "i1", new Set(["card", "heading"]));
    expect(updated[0].needsReattachment).toBe(true);
    expect(updated[1]).toBe(p2);
    expect(updated[2]).toBe(p3);
  });
});
