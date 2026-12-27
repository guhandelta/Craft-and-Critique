import { describe, expect, it } from "vitest";
import {
  buildFindingDedupeKey,
  CHECK_RULE_CATALOG,
  CHECK_RULE_IDS,
  contrastRatio,
  evaluateAccessibleName,
  evaluateHorizontalOverflow,
  evaluateKeyboardFocus,
  evaluateTextContrast,
  evaluateTokenDeviation,
  FINDING_SCHEMA_VERSION,
  isCheckFinding,
  isCheckRuleId,
  isFindingStatus,
  mergeDeduplicatedFindings,
  migrateFinding,
  parseRgbColor,
  relativeLuminance,
  summarizeCheckRunOutcome,
  type CheckContext,
} from "../../src/lib/checks";

const ctx: CheckContext = {
  id: "f1",
  instanceId: "inst-1",
  packageName: "@craft/welcome-card",
  packageVersion: "1.0.0",
  viewportWidth: 360,
  theme: "paper",
  state: "default",
  target: "heading",
  checkedAt: 123,
};

describe("color parsing and contrast math", () => {
  it("parses hex, rgb, rgba, and rejects invalid colors", () => {
    expect(parseRgbColor("#fff")).toEqual([255, 255, 255]);
    expect(parseRgbColor("#18221e")).toEqual([24, 34, 30]);
    expect(parseRgbColor("rgb(23, 34, 28)")).toEqual([23, 34, 28]);
    expect(parseRgbColor("rgba(255, 0, 128, 0.5)")).toEqual([255, 0, 128]);
    expect(parseRgbColor("rgb(300, 0, 0)")).toBeNull();
    expect(parseRgbColor("hsl(0, 0%, 50%)")).toBeNull();
  });

  it("computes luminance and contrast ratios", () => {
    expect(relativeLuminance([0, 0, 0])).toBe(0);
    expect(relativeLuminance([255, 255, 255])).toBeCloseTo(1, 5);
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBe(21);
    expect(contrastRatio([255, 255, 255], [0, 0, 0])).toBe(21);
  });
});

describe("rule catalog, dedupe, migration, and triage", () => {
  it("documents every check rule and validates statuses", () => {
    for (const id of CHECK_RULE_IDS) {
      expect(isCheckRuleId(id)).toBe(true);
      expect(CHECK_RULE_CATALOG[id].limits.length).toBeGreaterThan(0);
    }
    expect(isCheckRuleId("unknown")).toBe(false);
    expect(isFindingStatus("open")).toBe(true);
    expect(isFindingStatus("resolved")).toBe(true);
    expect(isFindingStatus("dismissed")).toBe(true);
    expect(isFindingStatus("ignored")).toBe(false);
  });

  it("deduplicates repeated findings and preserves prior triage state", () => {
    const f1 = evaluateHorizontalOverflow(ctx, { scrollWidth: 360, clientWidth: 360 });
    const otherInst = evaluateHorizontalOverflow({ ...ctx, id: "f-other", instanceId: "inst-2" }, { scrollWidth: 360, clientWidth: 360 });
    const triaged = { ...f1, status: "dismissed" as const, resolutionReason: "Accepted", resolvedBy: "u1", resolvedAt: 500 };

    const merged = mergeDeduplicatedFindings(
      [otherInst, triaged],
      [{ ...f1, id: "f1-new" }, { ...f1, id: "f1-dup" }],
      "inst-1",
    );
    expect(merged).toHaveLength(2);
    const kept = merged.find((f) => f.instanceId === "inst-1")!;
    expect(kept.id).toBe("f1");
    expect(kept.status).toBe("dismissed");
    expect(kept.resolutionReason).toBe("Accepted");

    const openMerged = mergeDeduplicatedFindings([f1], [{ ...f1, id: "f1-fresh" }], "inst-1");
    expect(openMerged[0].id).toBe("f1-fresh");
  });

  it("migrates v1 findings to v2 and rejects invalid payloads", () => {
    const v2 = evaluateHorizontalOverflow(ctx, { scrollWidth: 360, clientWidth: 360 });
    expect(migrateFinding(v2)).toEqual(v2);
    expect(migrateFinding(null)).toBeNull();
    expect(migrateFinding({ schemaVersion: 99 })).toBeNull();

    const migrated = migrateFinding({
      schemaVersion: 1,
      id: "old",
      instanceId: "inst-1",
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
    });
    expect(migrated?.schemaVersion).toBe(FINDING_SCHEMA_VERSION);
    expect(migrated?.dedupeKey).toBe(buildFindingDedupeKey(ctx, "text-contrast"));
    expect(migrated?.status).toBe("open");
  });
});

describe("check evaluators and finding validation", () => {
  it("validates findings", () => {
    expect(isCheckFinding(null)).toBe(false);
    expect(isCheckFinding([])).toBe(false);
    const passing = evaluateHorizontalOverflow(ctx, { scrollWidth: 320, clientWidth: 320 });
    expect(isCheckFinding(passing)).toBe(true);
    expect(
      isCheckFinding({
        ...passing,
        status: "resolved",
        resolutionReason: "Verified",
        resolvedBy: "user-ada",
        resolvedAt: 500,
      }),
    ).toBe(true);
    expect(isCheckFinding({ ...passing, schemaVersion: 1 })).toBe(false);
    expect(isCheckFinding({ ...passing, severity: "critical" })).toBe(false);
    expect(isCheckFinding({ ...passing, status: "bad" })).toBe(false);
    expect(isCheckFinding({ ...passing, viewportWidth: 0 })).toBe(false);
    expect(isCheckFinding({ ...passing, theme: "neon" })).toBe(false);
  });

  it("evaluates text contrast, accessible names, keyboard focus, overflow, and token deviation", () => {
    expect(evaluateTextContrast(ctx, { fgColor: "#17221c", bgColor: "#ffffff", fontSizePx: 14, fontWeight: 400 }).severity).toBe("pass");
    expect(evaluateTextContrast(ctx, { fgColor: "#cccccc", bgColor: "#ffffff", fontSizePx: 14, fontWeight: 400 }).severity).toBe("fail");
    expect(evaluateTextContrast(ctx, { fgColor: "#888888", bgColor: "#ffffff", fontSizePx: 24, fontWeight: 400 }).severity).toBe("pass");
    expect(evaluateTextContrast(ctx, { fgColor: "#888888", bgColor: "#ffffff", fontSizePx: 19, fontWeight: 700 }).severity).toBe("pass");
    expect(evaluateTextContrast(ctx, { fgColor: "oklch(0.5 0.1 10)", bgColor: "#fff", fontSizePx: 14, fontWeight: 400 }).severity).toBe("warning");

    expect(evaluateAccessibleName(ctx, { tagName: "DIV", accessibleName: "" }).severity).toBe("pass");
    expect(evaluateAccessibleName(ctx, { tagName: "DIV", accessibleName: "Card" }).measured).toBe("Card");
    expect(evaluateAccessibleName(ctx, { tagName: "BUTTON", accessibleName: "Get started" }).severity).toBe("pass");
    expect(evaluateAccessibleName(ctx, { tagName: "BUTTON", accessibleName: "   " }).severity).toBe("fail");

    expect(evaluateKeyboardFocus(ctx, { tabIndex: -1, disabled: true, outlineStyle: "none", boxShadow: "none" }).severity).toBe("pass");
    expect(evaluateKeyboardFocus(ctx, { tabIndex: 0, disabled: false, outlineStyle: "solid", boxShadow: "none" }).severity).toBe("pass");
    expect(evaluateKeyboardFocus(ctx, { tabIndex: 0, disabled: false, outlineStyle: "none", boxShadow: "0 0 0 2px red" }).severity).toBe("pass");
    expect(evaluateKeyboardFocus(ctx, { tabIndex: -1, disabled: false, outlineStyle: "solid", boxShadow: "none" }).severity).toBe("fail");
    expect(evaluateKeyboardFocus(ctx, { tabIndex: 0, disabled: false, outlineStyle: "none", boxShadow: "none" }).severity).toBe("fail");

    expect(evaluateHorizontalOverflow(ctx, { scrollWidth: 361, clientWidth: 360 }).severity).toBe("pass");
    expect(evaluateHorizontalOverflow(ctx, { scrollWidth: 420, clientWidth: 360 }).severity).toBe("fail");
    expect(evaluateTokenDeviation(ctx, { actualSurface: "rgb(255, 255, 255)", expectedSurface: "#ffffff" }).severity).toBe("pass");
    expect(evaluateTokenDeviation(ctx, { actualSurface: "rgb(0, 0, 0)", expectedSurface: "#ffffff" }).severity).toBe("fail");
    expect(evaluateTokenDeviation(ctx, { actualSurface: "invalid", expectedSurface: "#ffffff" }).schemaVersion).toBe(FINDING_SCHEMA_VERSION);
  });

  it("summarizes check run outcomes across fulfilled and rejected branches", () => {
    expect(summarizeCheckRunOutcome([{ status: "fulfilled" }, { status: "fulfilled" }])).toEqual({
      succeeded: 2,
      failed: 0,
      errorMessage: null,
    });
    expect(
      summarizeCheckRunOutcome([
        { status: "rejected", reason: new Error("Simulated check runner crash") },
      ]),
    ).toEqual({
      succeeded: 0,
      failed: 1,
      errorMessage: "1 check task failed: Simulated check runner crash",
    });
    expect(
      summarizeCheckRunOutcome([
        { status: "fulfilled" },
        { status: "rejected", reason: "DOM detached" },
        { status: "rejected", reason: { code: 500 } },
      ]),
    ).toEqual({
      succeeded: 1,
      failed: 2,
      errorMessage: "2 check tasks failed: DOM detached; Unexpected check runner error",
    });
  });
});
