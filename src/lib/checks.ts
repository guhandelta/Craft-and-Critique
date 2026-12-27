import type { TokenPresetId } from "./board";

export const FINDING_SCHEMA_VERSION = 2;

export const CHECK_RULE_IDS = [
  "text-contrast",
  "accessible-name",
  "keyboard-focus",
  "horizontal-overflow",
  "token-deviation",
] as const;

export type CheckRuleId = (typeof CHECK_RULE_IDS)[number];
export type FindingSeverity = "pass" | "warning" | "fail";
export type FindingStatus = "open" | "resolved" | "dismissed";

export const CHECK_RULE_CATALOG: Record<
  CheckRuleId,
  { title: string; coverage: string; limits: string }
> = {
  "text-contrast": {
    title: "Text contrast (WCAG 2.1 AA)",
    coverage: "Measures foreground vs. effective background RGB luminance ratio on text elements.",
    limits: "Does not sample gradients, background images, or translucent overlapping layers.",
  },
  "accessible-name": {
    title: "Accessible name",
    coverage: "Checks that interactive controls (<button>, <a>, <input>, <select>, <textarea>) expose a non-empty name.",
    limits: "Does not verify name clarity, localization quality, or complex ARIA relationships.",
  },
  "keyboard-focus": {
    title: "Keyboard focus",
    coverage: "Checks tabIndex >= 0 and presence of visible focus outline or ring rules.",
    limits: "Does not replace full manual Tab/Shift+Tab, roving-tabindex, or focus-trap testing.",
  },
  "horizontal-overflow": {
    title: "Horizontal overflow",
    coverage: "Compares rendered surface scrollWidth against clientWidth at the current artboard width.",
    limits: "Only checks the active state and current artboard width preset.",
  },
  "token-deviation": {
    title: "Token deviation",
    coverage: "Compares rendered surface background color against the selected theme token value.",
    limits: "Does not inspect every nested sub-token or third-party font fallback.",
  },
};

export type CheckFinding = {
  schemaVersion: typeof FINDING_SCHEMA_VERSION;
  id: string;
  dedupeKey: string;
  instanceId: string;
  packageName: string;
  packageVersion: string;
  viewportWidth: number;
  theme: TokenPresetId;
  state: string;
  target: string;
  rule: CheckRuleId;
  severity: FindingSeverity;
  status: FindingStatus;
  resolutionReason: string | null;
  resolvedBy: string | null;
  resolvedAt: number | null;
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
const VALID_STATUSES: ReadonlySet<string> = new Set(["open", "resolved", "dismissed"]);
const VALID_THEMES: ReadonlySet<string> = new Set(["paper", "sage", "slate"]);
const INTERACTIVE_TAGS: ReadonlySet<string> = new Set(["BUTTON", "A", "INPUT", "SELECT", "TEXTAREA"]);

function isNonEmptyString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

export function isCheckRuleId(value: unknown): value is CheckRuleId {
  return typeof value === "string" && (CHECK_RULE_IDS as readonly string[]).includes(value);
}

export function isFindingStatus(value: unknown): value is FindingStatus {
  return typeof value === "string" && VALID_STATUSES.has(value);
}

export function buildFindingDedupeKey(
  ctx: Pick<
    CheckContext,
    "instanceId" | "packageVersion" | "viewportWidth" | "theme" | "state" | "target"
  >,
  rule: CheckRuleId,
): string {
  return [
    ctx.instanceId,
    ctx.packageVersion,
    ctx.viewportWidth,
    ctx.theme,
    ctx.state,
    ctx.target,
    rule,
  ].join("|");
}

export function mergeDeduplicatedFindings(
  existing: readonly CheckFinding[],
  incoming: readonly CheckFinding[],
  instanceId: string,
): CheckFinding[] {
  const retained = existing.filter((finding) => finding.instanceId !== instanceId);
  const priorByKey = new Map<string, CheckFinding>();
  for (const finding of existing) {
    if (finding.instanceId === instanceId) {
      priorByKey.set(finding.dedupeKey, finding);
    }
  }
  const seen = new Set<string>();
  const merged: CheckFinding[] = [];
  for (const item of incoming) {
    if (seen.has(item.dedupeKey)) continue;
    seen.add(item.dedupeKey);
    const prior = priorByKey.get(item.dedupeKey);
    if (prior && prior.status !== "open") {
      merged.push({
        ...item,
        id: prior.id,
        status: prior.status,
        resolutionReason: prior.resolutionReason,
        resolvedBy: prior.resolvedBy,
        resolvedAt: prior.resolvedAt,
      });
    } else {
      merged.push({ ...item });
    }
  }
  return [...retained, ...merged];
}

export function isCheckFinding(value: unknown): value is CheckFinding {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const f = value as Record<string, unknown>;
  return (
    f.schemaVersion === FINDING_SCHEMA_VERSION &&
    isNonEmptyString(f.id, 120) &&
    isNonEmptyString(f.dedupeKey, 300) &&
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
    isFindingStatus(f.status) &&
    (f.resolutionReason === null || isNonEmptyString(f.resolutionReason, 400)) &&
    (f.resolvedBy === null || isNonEmptyString(f.resolvedBy, 100)) &&
    (f.resolvedAt === null || (typeof f.resolvedAt === "number" && Number.isFinite(f.resolvedAt) && f.resolvedAt >= 0)) &&
    isNonEmptyString(f.measured, 200) &&
    isNonEmptyString(f.expected, 200) &&
    isNonEmptyString(f.message, 400) &&
    typeof f.checkedAt === "number" &&
    Number.isFinite(f.checkedAt) &&
    f.checkedAt >= 0
  );
}

export function migrateFinding(raw: unknown): CheckFinding | null {
  if (isCheckFinding(raw)) return { ...raw };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const f = raw as Record<string, unknown>;
  if (
    f.schemaVersion === 1 &&
    isNonEmptyString(f.id, 120) &&
    isNonEmptyString(f.instanceId, 80) &&
    isNonEmptyString(f.packageName, 120) &&
    isNonEmptyString(f.packageVersion, 40) &&
    typeof f.viewportWidth === "number" &&
    Number.isFinite(f.viewportWidth) &&
    f.viewportWidth > 0 &&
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
  ) {
    const theme = f.theme as TokenPresetId;
    return {
      schemaVersion: FINDING_SCHEMA_VERSION,
      id: f.id,
      dedupeKey: buildFindingDedupeKey(
        {
          instanceId: f.instanceId,
          packageVersion: f.packageVersion,
          viewportWidth: f.viewportWidth,
          theme,
          state: f.state,
          target: f.target,
        },
        f.rule,
      ),
      instanceId: f.instanceId,
      packageName: f.packageName,
      packageVersion: f.packageVersion,
      viewportWidth: f.viewportWidth,
      theme,
      state: f.state,
      target: f.target,
      rule: f.rule,
      severity: f.severity as FindingSeverity,
      status: "open",
      resolutionReason: null,
      resolvedBy: null,
      resolvedAt: null,
      measured: f.measured,
      expected: f.expected,
      message: f.message,
      checkedAt: f.checkedAt,
    };
  }
  return null;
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

function createFinding(
  ctx: CheckContext,
  rule: CheckRuleId,
  severity: FindingSeverity,
  measured: string,
  expected: string,
  message: string,
): CheckFinding {
  return {
    schemaVersion: FINDING_SCHEMA_VERSION,
    ...ctx,
    dedupeKey: buildFindingDedupeKey(ctx, rule),
    rule,
    severity,
    status: "open",
    resolutionReason: null,
    resolvedBy: null,
    resolvedAt: null,
    measured,
    expected,
    message,
  };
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
    return createFinding(
      ctx,
      "text-contrast",
      "warning",
      `${input.fgColor} on ${input.bgColor}`,
      `>= ${required.toFixed(1)}:1`,
      "Unable to parse foreground or background color for contrast calculation",
    );
  }
  const ratio = contrastRatio(fg, bg);
  const passed = ratio >= required;
  return createFinding(
    ctx,
    "text-contrast",
    passed ? "pass" : "fail",
    `${ratio.toFixed(2)}:1`,
    `>= ${required.toFixed(1)}:1`,
    passed
      ? `Text contrast meets WCAG AA (${ratio.toFixed(2)}:1)`
      : `Text contrast ${ratio.toFixed(2)}:1 is below ${required.toFixed(1)}:1 threshold`,
  );
}

export function evaluateAccessibleName(
  ctx: CheckContext,
  input: { tagName: string; accessibleName: string },
): CheckFinding {
  const tag = input.tagName.toUpperCase();
  const name = input.accessibleName.trim();
  if (!INTERACTIVE_TAGS.has(tag)) {
    return createFinding(
      ctx,
      "accessible-name",
      "pass",
      name || tag.toLowerCase(),
      "Non-interactive element",
      "Non-interactive element does not require an interactive accessible name",
    );
  }
  const passed = name.length > 0;
  return createFinding(
    ctx,
    "accessible-name",
    passed ? "pass" : "fail",
    passed ? name : "(empty)",
    "Non-empty accessible name",
    passed
      ? `Interactive ${tag.toLowerCase()} has accessible name "${name}"`
      : `Interactive ${tag.toLowerCase()} is missing an accessible name`,
  );
}

export function evaluateKeyboardFocus(
  ctx: CheckContext,
  input: { tabIndex: number; disabled: boolean; outlineStyle: string; boxShadow: string },
): CheckFinding {
  if (input.disabled) {
    return createFinding(
      ctx,
      "keyboard-focus",
      "pass",
      "disabled",
      "Skipped for disabled control",
      "Disabled control is excluded from keyboard focus checks",
    );
  }
  const hasVisibleIndicator = input.outlineStyle !== "none" || input.boxShadow !== "none";
  const passed = input.tabIndex >= 0 && hasVisibleIndicator;
  return createFinding(
    ctx,
    "keyboard-focus",
    passed ? "pass" : "fail",
    `tabIndex=${input.tabIndex}, outline=${input.outlineStyle}, shadow=${input.boxShadow}`,
    "tabIndex >= 0 with visible focus indicator",
    passed
      ? "Element is keyboard reachable with a visible focus indicator"
      : input.tabIndex < 0
        ? "Enabled interactive element has negative tabIndex"
        : "Enabled interactive element lacks a visible focus outline or ring",
  );
}

export function evaluateHorizontalOverflow(
  ctx: CheckContext,
  input: { scrollWidth: number; clientWidth: number },
): CheckFinding {
  const overflow = Math.max(0, Math.round(input.scrollWidth - input.clientWidth));
  const passed = input.scrollWidth <= input.clientWidth + 1;
  return createFinding(
    ctx,
    "horizontal-overflow",
    passed ? "pass" : "fail",
    `${Math.round(input.scrollWidth)}px / ${Math.round(input.clientWidth)}px`,
    "scrollWidth <= clientWidth",
    passed
      ? "No horizontal overflow detected at this artboard width"
      : `Horizontal overflow of ${overflow}px detected`,
  );
}

export function summarizeCheckRunOutcome(
  results: readonly { status: "fulfilled" | "rejected"; reason?: unknown }[],
): { succeeded: number; failed: number; errorMessage: string | null } {
  let succeeded = 0;
  let failed = 0;
  const reasons: string[] = [];
  for (const result of results) {
    if (result.status === "fulfilled") {
      succeeded++;
      continue;
    }
    failed++;
    if (result.reason instanceof Error && result.reason.message.trim().length > 0) {
      reasons.push(result.reason.message.trim());
    } else if (typeof result.reason === "string" && result.reason.trim().length > 0) {
      reasons.push(result.reason.trim());
    } else {
      reasons.push("Unexpected check runner error");
    }
  }
  return {
    succeeded,
    failed,
    errorMessage:
      failed > 0
        ? `${failed} check task${failed === 1 ? "" : "s"} failed: ${reasons.join("; ")}`
        : null,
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
  return createFinding(
    ctx,
    "token-deviation",
    matched ? "pass" : "fail",
    input.actualSurface,
    input.expectedSurface,
    matched
      ? `Rendered surface matches ${ctx.theme} token`
      : `Rendered surface ${input.actualSurface} deviates from ${ctx.theme} token ${input.expectedSurface}`,
  );
}
