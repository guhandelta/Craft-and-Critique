import type { TokenPresetId } from "./board";

export const FINDING_SCHEMA_VERSION = 1;

export const CHECK_RULE_IDS = [
  "text-contrast",
  "accessible-name",
  "keyboard-focus",
  "horizontal-overflow",
  "token-deviation",
] as const;

export type CheckRuleId = (typeof CHECK_RULE_IDS)[number];
export type FindingSeverity = "pass" | "warning" | "fail";

export type CheckFinding = {
  schemaVersion: typeof FINDING_SCHEMA_VERSION;
  id: string;
  instanceId: string;
  packageName: string;
  packageVersion: string;
  viewportWidth: number;
  theme: TokenPresetId;
  state: string;
  target: string;
  rule: CheckRuleId;
  severity: FindingSeverity;
  measured: string;
  expected: string;
  message: string;
  checkedAt: number;
};

export type CheckContext = {
  id: string;
  instanceId: string;
  packageName: string;
  packageVersion: string;
  viewportWidth: number;
  theme: TokenPresetId;
  state: string;
  target: string;
  checkedAt: number;
};

export type RgbColor = [number, number, number];

const VALID_SEVERITIES: ReadonlySet<string> = new Set(["pass", "warning", "fail"]);
const VALID_THEMES: ReadonlySet<string> = new Set(["paper", "sage", "slate"]);
const INTERACTIVE_TAGS: ReadonlySet<string> = new Set(["BUTTON", "A", "INPUT", "SELECT", "TEXTAREA"]);

function isNonEmptyString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

export function isCheckRuleId(value: unknown): value is CheckRuleId {
  return typeof value === "string" && (CHECK_RULE_IDS as readonly string[]).includes(value);
}

export function isCheckFinding(value: unknown): value is CheckFinding {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const f = value as Record<string, unknown>;
  return (
    f.schemaVersion === FINDING_SCHEMA_VERSION &&
    isNonEmptyString(f.id, 100) &&
    isNonEmptyString(f.instanceId, 80) &&
    isNonEmptyString(f.packageName, 120) &&
    isNonEmptyString(f.packageVersion, 40) &&
    typeof f.viewportWidth === "number" &&
    Number.isFinite(f.viewportWidth) &&
    f.viewportWidth > 0 &&
    f.viewportWidth <= 10_000 &&
    typeof f.theme === "string" &&
    VALID_THEMES.has(f.theme) &&
    isNonEmptyString(f.state, 60) &&
    isNonEmptyString(f.target, 120) &&
    isCheckRuleId(f.rule) &&
    typeof f.severity === "string" &&
    VALID_SEVERITIES.has(f.severity) &&
    isNonEmptyString(f.measured, 200) &&
    isNonEmptyString(f.expected, 200) &&
    isNonEmptyString(f.message, 400) &&
    typeof f.checkedAt === "number" &&
    Number.isFinite(f.checkedAt) &&
    f.checkedAt >= 0
  );
}

export function parseRgbColor(css: string): RgbColor | null {
  const input = css.trim().toLowerCase();
  const hexShort = /^#([0-9a-f]{3})$/.exec(input);
  if (hexShort) {
    const h = hexShort[1];
    return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
  }
  const hexLong = /^#([0-9a-f]{6})$/.exec(input);
  if (hexLong) {
    const h = hexLong[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/.exec(input);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    if (r <= 255 && g <= 255 && b <= 255) return [r, g, b];
  }
  return null;
}

function channelToLinear(channel: number): number {
  const s = channel / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(rgb: RgbColor): number {
  return 0.2126 * channelToLinear(rgb[0]) + 0.7152 * channelToLinear(rgb[1]) + 0.0722 * channelToLinear(rgb[2]);
}

export function contrastRatio(fg: RgbColor, bg: RgbColor): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return +((lighter + 0.05) / (darker + 0.05)).toFixed(2);
}

export function evaluateTextContrast(
  ctx: CheckContext,
  input: { fgColor: string; bgColor: string; fontSizePx: number; fontWeight: number },
): CheckFinding {
  const fg = parseRgbColor(input.fgColor);
  const bg = parseRgbColor(input.bgColor);
  const isLarge = input.fontSizePx >= 24 || (input.fontSizePx >= 18.66 && input.fontWeight >= 700);
  const required = isLarge ? 3.0 : 4.5;
  if (!fg || !bg) {
    return {
      schemaVersion: FINDING_SCHEMA_VERSION,
      ...ctx,
      rule: "text-contrast",
      severity: "warning",
      measured: `${input.fgColor} on ${input.bgColor}`,
      expected: `>= ${required.toFixed(1)}:1`,
      message: "Unable to parse foreground or background color for contrast calculation",
    };
  }
  const ratio = contrastRatio(fg, bg);
  const passed = ratio >= required;
  return {
    schemaVersion: FINDING_SCHEMA_VERSION,
    ...ctx,
    rule: "text-contrast",
    severity: passed ? "pass" : "fail",
    measured: `${ratio.toFixed(2)}:1`,
    expected: `>= ${required.toFixed(1)}:1`,
    message: passed
      ? `Text contrast meets WCAG AA (${ratio.toFixed(2)}:1)`
      : `Text contrast ${ratio.toFixed(2)}:1 is below ${required.toFixed(1)}:1 threshold`,
  };
}

export function evaluateAccessibleName(
  ctx: CheckContext,
  input: { tagName: string; accessibleName: string },
): CheckFinding {
  const tag = input.tagName.toUpperCase();
  const name = input.accessibleName.trim();
  const interactive = INTERACTIVE_TAGS.has(tag);
  if (!interactive) {
    return {
      schemaVersion: FINDING_SCHEMA_VERSION,
      ...ctx,
      rule: "accessible-name",
      severity: "pass",
      measured: name || tag.toLowerCase(),
      expected: "Non-interactive element",
      message: "Non-interactive element does not require an interactive accessible name",
    };
  }
  const passed = name.length > 0;
  return {
    schemaVersion: FINDING_SCHEMA_VERSION,
    ...ctx,
    rule: "accessible-name",
    severity: passed ? "pass" : "fail",
    measured: passed ? name : "(empty)",
    expected: "Non-empty accessible name",
    message: passed
      ? `Interactive ${tag.toLowerCase()} has accessible name "${name}"`
      : `Interactive ${tag.toLowerCase()} is missing an accessible name`,
  };
}

export function evaluateKeyboardFocus(
  ctx: CheckContext,
  input: { tabIndex: number; disabled: boolean; outlineStyle: string; boxShadow: string },
): CheckFinding {
  if (input.disabled) {
    return {
      schemaVersion: FINDING_SCHEMA_VERSION,
      ...ctx,
      rule: "keyboard-focus",
      severity: "pass",
      measured: "disabled",
      expected: "Skipped for disabled control",
      message: "Disabled control is excluded from keyboard focus checks",
    };
  }
  const hasVisibleIndicator = input.outlineStyle !== "none" || input.boxShadow !== "none";
  const passed = input.tabIndex >= 0 && hasVisibleIndicator;
  return {
    schemaVersion: FINDING_SCHEMA_VERSION,
    ...ctx,
    rule: "keyboard-focus",
    severity: passed ? "pass" : "fail",
    measured: `tabIndex=${input.tabIndex}, outline=${input.outlineStyle}, shadow=${input.boxShadow}`,
    expected: "tabIndex >= 0 with visible focus indicator",
    message: passed
      ? "Element is keyboard reachable with a visible focus indicator"
      : input.tabIndex < 0
        ? "Enabled interactive element has negative tabIndex"
        : "Enabled interactive element lacks a visible focus outline or ring",
  };
}

export function evaluateHorizontalOverflow(
  ctx: CheckContext,
  input: { scrollWidth: number; clientWidth: number },
): CheckFinding {
  const overflow = Math.max(0, Math.round(input.scrollWidth - input.clientWidth));
  const passed = input.scrollWidth <= input.clientWidth + 1;
  return {
    schemaVersion: FINDING_SCHEMA_VERSION,
    ...ctx,
    rule: "horizontal-overflow",
    severity: passed ? "pass" : "fail",
    measured: `${Math.round(input.scrollWidth)}px / ${Math.round(input.clientWidth)}px`,
    expected: "scrollWidth <= clientWidth",
    message: passed
      ? "No horizontal overflow detected at this artboard width"
      : `Horizontal overflow of ${overflow}px detected`,
  };
}

export function evaluateTokenDeviation(
  ctx: CheckContext,
  input: { actualSurface: string; expectedSurface: string },
): CheckFinding {
  const actual = parseRgbColor(input.actualSurface);
  const expected = parseRgbColor(input.expectedSurface);
  const matched =
    actual !== null &&
    expected !== null &&
    actual[0] === expected[0] &&
    actual[1] === expected[1] &&
    actual[2] === expected[2];
  return {
    schemaVersion: FINDING_SCHEMA_VERSION,
    ...ctx,
    rule: "token-deviation",
    severity: matched ? "pass" : "fail",
    measured: input.actualSurface,
    expected: input.expectedSurface,
    message: matched
      ? `Rendered surface matches ${ctx.theme} token`
      : `Rendered surface ${input.actualSurface} deviates from ${ctx.theme} token ${input.expectedSurface}`,
  };
}
