import { describe, expect, it } from "vitest";
import {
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
  parseRgbColor,
  relativeLuminance,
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

describe("check evaluators and finding validation", () => {
  it("validates rule IDs and findings", () => {
    for (const id of CHECK_RULE_IDS) expect(isCheckRuleId(id)).toBe(true);
    expect(isCheckRuleId("unknown")).toBe(false);
    expect(isCheckFinding(null)).toBe(false);
    expect(isCheckFinding([])).toBe(false);
    const passing = evaluateHorizontalOverflow(ctx, { scrollWidth: 320, clientWidth: 320 });
    expect(isCheckFinding(passing)).toBe(true);
    expect(isCheckFinding({ ...passing, schemaVersion: 9 })).toBe(false);
    expect(isCheckFinding({ ...passing, severity: "critical" })).toBe(false);
    expect(isCheckFinding({ ...passing, viewportWidth: 0 })).toBe(false);
    expect(isCheckFinding({ ...passing, theme: "neon" })).toBe(false);
  });

  it("evaluates text contrast for normal, large, bold-large, fail, and unparseable colors", () => {
    expect(
      evaluateTextContrast(ctx, { fgColor: "#17221c", bgColor: "#ffffff", fontSizePx: 14, fontWeight: 400 }).severity,
    ).toBe("pass");
    expect(
      evaluateTextContrast(ctx, { fgColor: "#cccccc", bgColor: "#ffffff", fontSizePx: 14, fontWeight: 400 }).severity,
    ).toBe("fail");
    expect(
      evaluateTextContrast(ctx, { fgColor: "#888888", bgColor: "#ffffff", fontSizePx: 24, fontWeight: 400 }).severity,
    ).toBe("pass");
    expect(
      evaluateTextContrast(ctx, { fgColor: "#888888", bgColor: "#ffffff", fontSizePx: 19, fontWeight: 700 }).severity,
    ).toBe("pass");
    expect(
      evaluateTextContrast(ctx, { fgColor: "oklch(0.5 0.1 10)", bgColor: "#fff", fontSizePx: 14, fontWeight: 400 }).severity,
    ).toBe("warning");
  });

  it("evaluates accessible names for interactive and non-interactive elements", () => {
    expect(evaluateAccessibleName(ctx, { tagName: "DIV", accessibleName: "" }).severity).toBe("pass");
    expect(evaluateAccessibleName(ctx, { tagName: "DIV", accessibleName: "Card" }).measured).toBe("Card");
    expect(evaluateAccessibleName(ctx, { tagName: "BUTTON", accessibleName: "Get started" }).severity).toBe("pass");
    expect(evaluateAccessibleName(ctx, { tagName: "BUTTON", accessibleName: "   " }).severity).toBe("fail");
  });

  it("evaluates keyboard focus states", () => {
    expect(
      evaluateKeyboardFocus(ctx, { tabIndex: -1, disabled: true, outlineStyle: "none", boxShadow: "none" }).severity,
    ).toBe("pass");
    expect(
      evaluateKeyboardFocus(ctx, { tabIndex: 0, disabled: false, outlineStyle: "solid", boxShadow: "none" }).severity,
    ).toBe("pass");
    expect(
      evaluateKeyboardFocus(ctx, { tabIndex: 0, disabled: false, outlineStyle: "none", boxShadow: "0 0 0 2px red" }).severity,
    ).toBe("pass");
    expect(
      evaluateKeyboardFocus(ctx, { tabIndex: -1, disabled: false, outlineStyle: "solid", boxShadow: "none" }).severity,
    ).toBe("fail");
    expect(
      evaluateKeyboardFocus(ctx, { tabIndex: 0, disabled: false, outlineStyle: "none", boxShadow: "none" }).severity,
    ).toBe("fail");
  });

  it("evaluates horizontal overflow and token deviation", () => {
    expect(evaluateHorizontalOverflow(ctx, { scrollWidth: 361, clientWidth: 360 }).severity).toBe("pass");
    expect(evaluateHorizontalOverflow(ctx, { scrollWidth: 420, clientWidth: 360 }).severity).toBe("fail");
    expect(
      evaluateTokenDeviation(ctx, { actualSurface: "rgb(255, 255, 255)", expectedSurface: "#ffffff" }).severity,
    ).toBe("pass");
    expect(
      evaluateTokenDeviation(ctx, { actualSurface: "rgb(0, 0, 0)", expectedSurface: "#ffffff" }).severity,
    ).toBe("fail");
    expect(
      evaluateTokenDeviation(ctx, { actualSurface: "invalid", expectedSurface: "#ffffff" }).schemaVersion,
    ).toBe(FINDING_SCHEMA_VERSION);
  });
});
