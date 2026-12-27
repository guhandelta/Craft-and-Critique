export const COMPATIBILITY_MATRIX = {
  browsers: [
    {
      name: "Chromium",
      minVersion: "120",
      features: ["open-shadow-dom", "adoptedStyleSheets", "container-queries", "composedPath", "focus-visible"],
    },
    {
      name: "Firefox",
      minVersion: "121",
      features: ["open-shadow-dom", "adoptedStyleSheets", "container-queries", "composedPath", "focus-visible"],
    },
    {
      name: "Safari / WebKit",
      minVersion: "17.4",
      features: ["open-shadow-dom", "adoptedStyleSheets", "container-queries", "composedPath", "focus-visible"],
    },
  ],
  solid: {
    current: "2.0.6",
    supportedRange: "^2.0.0",
  },
  designSystem: {
    current: "1.0.0",
    supportedRange: "^1.0.0",
  },
  allowedCapabilities: [
    "open-shadow-dom",
    "scoped-overlays",
    "container-queries",
    "design-tokens",
    "nested-shadow-roots",
    "top-layer-reviewed",
  ],
  disallowedCapabilities: [
    "unreviewed-top-layer",
    "global-window-listeners",
    "unscoped-css-properties",
    "viewport-locked-units",
    "arbitrary-eval",
  ],
} as const;

const ALLOWED_CAP_SET: ReadonlySet<string> = new Set(COMPATIBILITY_MATRIX.allowedCapabilities);

export function isApprovedCapability(cap: unknown): boolean {
  return typeof cap === "string" && ALLOWED_CAP_SET.has(cap);
}

export function summarizeCompatibilityMatrix(): string {
  const browsers = COMPATIBILITY_MATRIX.browsers.map((b) => `${b.name} >=${b.minVersion}`).join(", ");
  return `Solid ${COMPATIBILITY_MATRIX.solid.supportedRange}, DS ${COMPATIBILITY_MATRIX.designSystem.supportedRange} · Browsers: ${browsers}`;
}
