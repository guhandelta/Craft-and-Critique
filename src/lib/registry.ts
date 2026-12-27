export const MANIFEST_SCHEMA_VERSION = 1;
export const SUPPORTED_SOLID_VERSION = "2.0.6";
export const SUPPORTED_DESIGN_SYSTEM_VERSION = "1.0.0";
export const MAX_ENTRY_SOURCE_BYTES = 48_000;

export const ALLOWED_DEPENDENCIES = [
  "solid-js",
  "@solidjs/web",
  "@craft/design-system",
  "@craft/tokens",
] as const;

export type ComponentManifest = {
  schemaVersion: typeof MANIFEST_SCHEMA_VERSION;
  packageName: string;
  version: string;
  tagName: string;
  title: string;
  solidRange: string;
  designSystemRange: string;
  dependencies: Record<string, string>;
  critiqueIds: string[];
  tokenInputs: string[];
  fonts: string[];
  cssProperties: string[];
  capabilities?: string[];
  entrySource: string;
};

export type PublicationCheckId =
  | "solid-compat"
  | "design-system-compat"
  | "dependencies"
  | "unsafe-globals"
  | "mount"
  | "unmount"
  | "overlays"
  | "focus"
  | "keyboard"
  | "viewport-sizing"
  | "fonts"
  | "cleanup";

export type PublicationCheckResult = {
  id: PublicationCheckId;
  passed: boolean;
  message: string;
};

export type PublicationReport = {
  approved: boolean;
  checkedAt: number;
  checks: PublicationCheckResult[];
};

export type RegistryPackage = {
  packageName: string;
  version: string;
  tagName: string;
  title: string;
  status: "approved" | "rejected";
  bundleUrl: string;
  integrity: string;
  critiqueIds: string[];
  tokenInputs: string[];
  manifest: ComponentManifest;
  report: PublicationReport;
  publishedBy: string;
  publishedAt: number;
};

const PACKAGE_NAME_PATTERN = /^(@[a-z0-9-]+\/)?[a-z0-9][a-z0-9-]{0,60}$/;
const SEMVER_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;
const TAG_NAME_PATTERN = /^[a-z][a-z0-9]*-[a-z0-9-]+$/;
const ALLOWED_DEP_SET: ReadonlySet<string> = new Set(ALLOWED_DEPENDENCIES);
const IMMUTABLE_BUNDLE_PATTERN = /^\/api\/packages\/([A-Za-z0-9%._-]+)\/(\d+\.\d+\.\d+)\/bundle\.js$/;
const VIEWPORT_UNIT_PATTERN = /\b\d+(?:\.\d+)?(?:vw|vh|dvh|svh|lvh|vmin|vmax)\b|\bmin-h-screen\b/i;

const UNSAFE_GLOBAL_PATTERNS: ReadonlyArray<{ pattern: RegExp; label: string }> = [
  { pattern: /\beval\s*\(/, label: "eval()" },
  { pattern: /\bnew\s+Function\b/, label: "new Function" },
  { pattern: /\bdocument\.write\b/, label: "document.write" },
  { pattern: /\bdocument\.cookie\b/, label: "document.cookie" },
  { pattern: /\blocalStorage\b/, label: "localStorage" },
  { pattern: /\bsessionStorage\b/, label: "sessionStorage" },
  { pattern: /\bdocument\.body\b/, label: "document.body" },
  { pattern: /\bwindow\.addEventListener\b/, label: "window.addEventListener" },
  { pattern: /\bdocument\.addEventListener\b/, label: "document.addEventListener" },
  { pattern: /\bwindow\.open\b/, label: "window.open" },
  { pattern: /\bfetch\s*\(/, label: "fetch()" },
  { pattern: /\bXMLHttpRequest\b/, label: "XMLHttpRequest" },
  { pattern: /\bimportScripts\b/, label: "importScripts" },
  { pattern: /\btop\.location\b/, label: "top.location" },
  { pattern: /\bwindow\.location\b/, label: "window.location" },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown, maxItems: number, maxLen: number): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= maxItems &&
    value.every((entry) => typeof entry === "string" && entry.trim().length > 0 && entry.length <= maxLen)
  );
}

export function isPackageName(value: unknown): value is string {
  return typeof value === "string" && PACKAGE_NAME_PATTERN.test(value);
}

export function isSemver(value: unknown): value is string {
  return typeof value === "string" && SEMVER_PATTERN.test(value);
}

export function isCustomElementTag(value: unknown): value is string {
  return typeof value === "string" && value.length <= 80 && TAG_NAME_PATTERN.test(value);
}

function parseSemver(version: string): [number, number, number] | null {
  const match = SEMVER_PATTERN.exec(version.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function isSemverRangeCompatible(range: string, target: string): boolean {
  const targetParts = parseSemver(target);
  if (!targetParts) return false;
  const trimmed = range.trim();
  if (!trimmed || trimmed === "*" || trimmed.toLowerCase() === "latest") return false;
  const [tMaj, tMin, tPat] = targetParts;

  if (trimmed.startsWith("^")) {
    const base = parseSemver(trimmed.slice(1));
    if (!base) return false;
    const [bMaj, bMin, bPat] = base;
    if (bMaj !== tMaj) return false;
    return tMin > bMin || (tMin === bMin && tPat >= bPat);
  }
  if (trimmed.startsWith("~")) {
    const base = parseSemver(trimmed.slice(1));
    if (!base) return false;
    const [bMaj, bMin, bPat] = base;
    return bMaj === tMaj && bMin === tMin && tPat >= bPat;
  }
  const minorWild = /^(\d+)\.(?:x|\*)$/.exec(trimmed);
  if (minorWild) {
    return Number(minorWild[1]) === tMaj;
  }
  const exact = parseSemver(trimmed);
  if (!exact) return false;
  return exact[0] === tMaj && exact[1] === tMin && exact[2] === tPat;
}

export function buildImmutableBundleUrl(packageName: string, version: string): string {
  return `/api/packages/${encodeURIComponent(packageName)}/${encodeURIComponent(version)}/bundle.js`;
}

export function isImmutableBundleUrl(url: string): boolean {
  const match = IMMUTABLE_BUNDLE_PATTERN.exec(url);
  if (!match) return false;
  try {
    return isPackageName(decodeURIComponent(match[1])) && isSemver(match[2]);
  } catch {
    return false;
  }
}

export async function computeContentIntegrity(source: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  const hex = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `sha256-${hex}`;
}

export function isComponentManifest(input: unknown): input is ComponentManifest {
  if (!isRecord(input)) return false;
  if (
    input.schemaVersion !== MANIFEST_SCHEMA_VERSION ||
    !isPackageName(input.packageName) ||
    !isSemver(input.version) ||
    !isCustomElementTag(input.tagName) ||
    typeof input.title !== "string" ||
    input.title.trim().length === 0 ||
    input.title.length > 120 ||
    typeof input.solidRange !== "string" ||
    typeof input.designSystemRange !== "string" ||
    !isRecord(input.dependencies) ||
    !isStringArray(input.critiqueIds, 64, 100) ||
    input.critiqueIds.length === 0 ||
    !isStringArray(input.tokenInputs, 40, 80) ||
    !isStringArray(input.fonts, 20, 80) ||
    !isStringArray(input.cssProperties, 40, 80) ||
    typeof input.entrySource !== "string" ||
    input.entrySource.trim().length === 0 ||
    input.entrySource.length > MAX_ENTRY_SOURCE_BYTES
  ) {
    return false;
  }
  return (
    Object.values(input.dependencies).every((value) => typeof value === "string") &&
    (input.capabilities === undefined || isStringArray(input.capabilities, 20, 60))
  );
}

function isValidDepRange(range: string): boolean {
  const trimmed = range.trim();
  if (!trimmed || trimmed === "*" || trimmed.toLowerCase() === "latest") return false;
  if (trimmed.startsWith("^") || trimmed.startsWith("~")) return isSemver(trimmed.slice(1));
  if (/^\d+\.(?:x|\*)$/.test(trimmed)) return true;
  return isSemver(trimmed);
}

export function runPublicationChecks(manifest: ComponentManifest, nowMs = Date.now()): PublicationReport {
  const src = manifest.entrySource;
  const checks: PublicationCheckResult[] = [];

  const solidOk = isSemverRangeCompatible(manifest.solidRange, SUPPORTED_SOLID_VERSION);
  checks.push({
    id: "solid-compat",
    passed: solidOk,
    message: solidOk
      ? `Compatible with Solid ${SUPPORTED_SOLID_VERSION}`
      : `solidRange "${manifest.solidRange}" is incompatible with Solid ${SUPPORTED_SOLID_VERSION}`,
  });

  const dsOk = isSemverRangeCompatible(manifest.designSystemRange, SUPPORTED_DESIGN_SYSTEM_VERSION);
  checks.push({
    id: "design-system-compat",
    passed: dsOk,
    message: dsOk
      ? `Compatible with design system ${SUPPORTED_DESIGN_SYSTEM_VERSION}`
      : `designSystemRange "${manifest.designSystemRange}" is incompatible with ${SUPPORTED_DESIGN_SYSTEM_VERSION}`,
  });

  const badDeps: string[] = [];
  for (const [dep, range] of Object.entries(manifest.dependencies)) {
    if (!ALLOWED_DEP_SET.has(dep) || !isValidDepRange(range)) {
      badDeps.push(`${dep}@${range}`);
    }
  }
  checks.push({
    id: "dependencies",
    passed: badDeps.length === 0,
    message:
      badDeps.length === 0
        ? "All dependencies are allowlisted with bounded semver ranges"
        : `Unsupported dependencies: ${badDeps.join(", ")}`,
  });

  const unsafeHits = UNSAFE_GLOBAL_PATTERNS.filter((entry) => entry.pattern.test(src)).map(
    (entry) => entry.label,
  );
  checks.push({
    id: "unsafe-globals",
    passed: unsafeHits.length === 0,
    message:
      unsafeHits.length === 0
        ? "No unsafe global APIs detected"
        : `Unsafe global behavior detected: ${unsafeHits.join(", ")}`,
  });

  const missingCritiqueIds = manifest.critiqueIds.filter((id) => !src.includes(id));
  const usesClosedShadow = /attachShadow\s*\(\s*\{\s*mode\s*:\s*["']closed["']\s*\}\s*\)/.test(src);
  const hasMountContract =
    /attachShadow\s*\(\s*\{\s*mode\s*:\s*["']open["']\s*\}\s*\)/.test(src) &&
    !usesClosedShadow &&
    src.includes("connectedCallback") &&
    src.includes("customElements.define") &&
    missingCritiqueIds.length === 0;
  checks.push({
    id: "mount",
    passed: hasMountContract,
    message: hasMountContract
      ? "Open Shadow Root mount contract and all critique IDs verified"
      : usesClosedShadow
        ? "Closed Shadow Roots are not allowed without an approved contract"
        : missingCritiqueIds.length > 0
          ? `Missing critique IDs in entrySource: ${missingCritiqueIds.join(", ")}`
          : "Entry must attach an open Shadow Root, implement connectedCallback, and call customElements.define",
  });

  const hasUnmount = src.includes("disconnectedCallback");
  checks.push({
    id: "unmount",
    passed: hasUnmount,
    message: hasUnmount
      ? "disconnectedCallback lifecycle implemented"
      : "Missing disconnectedCallback for safe unmounting",
  });

  const topLayerReviewed = manifest.capabilities?.includes("top-layer-reviewed") ?? false;
  const usesUnreviewedTopLayer =
    !topLayerReviewed && (/\.showModal\s*\(/.test(src) || /\bpopover\s*=/i.test(src));
  const escapesOverlay =
    /\bdocument\.body\.append/.test(src) || /position\s*:\s*fixed\b/i.test(src) || usesUnreviewedTopLayer;
  checks.push({
    id: "overlays",
    passed: !escapesOverlay,
    message: !escapesOverlay
      ? "Overlays remain scoped inside the artboard Shadow Root"
      : usesUnreviewedTopLayer
        ? "Top-layer primitive (.showModal / popover) requires top-layer-reviewed capability"
        : "Overlay escapes Shadow Root via document.body.append or position: fixed",
  });

  const hasFocusTrapTabindex = /\btabindex\s*=\s*["']?[1-9]/i.test(src);
  const hasFocusStyle = /:focus-visible\b|:focus\b/.test(src) && !hasFocusTrapTabindex;
  checks.push({
    id: "focus",
    passed: hasFocusStyle,
    message: hasFocusStyle
      ? "Visible focus styling declared with no positive tabindex trap"
      : hasFocusTrapTabindex
        ? "Positive tabindex detected (risk of keyboard focus trap)"
        : "Missing :focus-visible or :focus style rule",
  });

  const hasOutsideClickTargetBug =
    /\.contains\s*\(\s*\w+\.target\s*\)/.test(src) && !src.includes("composedPath");
  const hasKeyboard =
    (/<button\b|tabindex=/i.test(src) || /\bkeydown\b/.test(src)) && !hasOutsideClickTargetBug;
  checks.push({
    id: "keyboard",
    passed: hasKeyboard,
    message: hasKeyboard
      ? "Semantic interactive controls / keyboard handling detected"
      : hasOutsideClickTargetBug
        ? "Outside-click handler must use event.composedPath() across Shadow boundaries"
        : "No semantic interactive control (<button>, tabindex) or keydown handler detected",
  });

  const hasViewportUnits = VIEWPORT_UNIT_PATTERN.test(src);
  checks.push({
    id: "viewport-sizing",
    passed: !hasViewportUnits,
    message: !hasViewportUnits
      ? "Uses container-safe sizing with no viewport-locked CSS units"
      : "Detected viewport-dependent CSS unit (vw/vh/dvh/min-h-screen)",
  });

  const hasFontBaseline = /:host\b[\s\S]*?font-family\s*:/.test(src);
  const declaredProps = new Set(manifest.cssProperties);
  const cssAtProps = Array.from(src.matchAll(/@property\s+(--[a-zA-Z0-9_-]+)/g)).map((m) => m[1]);
  const undeclaredAtProps = cssAtProps.filter((prop) => !declaredProps.has(prop));
  const badProps = [...manifest.cssProperties, ...cssAtProps].filter(
    (prop) => !prop.startsWith("--craft-") && !prop.startsWith("--preview-"),
  );
  const fontsOk = hasFontBaseline && badProps.length === 0 && undeclaredAtProps.length === 0;
  checks.push({
    id: "fonts",
    passed: fontsOk,
    message: fontsOk
      ? "Host font baseline declared and CSS properties are properly scoped"
      : !hasFontBaseline
        ? "Missing explicit font-family baseline on :host"
        : undeclaredAtProps.length > 0
          ? `Undeclared @property definitions: ${undeclaredAtProps.join(", ")}`
          : `Unscoped CSS properties: ${badProps.join(", ")}`,
  });

  const listenersPaired = !src.includes("addEventListener") || src.includes("removeEventListener");
  const timeoutsPaired = !src.includes("setTimeout") || src.includes("clearTimeout");
  const intervalsPaired = !src.includes("setInterval") || src.includes("clearInterval");
  const cleanupOk = listenersPaired && timeoutsPaired && intervalsPaired;
  checks.push({
    id: "cleanup",
    passed: cleanupOk,
    message: cleanupOk
      ? "Event listeners and timers are paired with cleanup calls"
      : "Unpaired addEventListener/removeEventListener or timer/clear calls detected",
  });

  return {
    approved: checks.every((check) => check.passed),
    checkedAt: nowMs,
    checks,
  };
}

function buildWelcomeCardSource(opts: {
  cardTag: string;
  pillTag: string;
  classSuffix: string;
  badgeText: string;
  headingText: string;
  descriptionText: string;
  useBadgeInsteadOfEyebrow: boolean;
  pillText: string;
}): string {
  const eyebrowMarkup = opts.useBadgeInsteadOfEyebrow
    ? `<div class="badge" data-critique-id="badge">${opts.badgeText}</div>`
    : `<div class="eyebrow" data-critique-id="eyebrow">${opts.badgeText}</div>`;

  return `const pillCss = \`
  :host { display:inline-block; font-family:Inter,ui-sans-serif,system-ui,sans-serif; }
  .pill { display:inline-flex; align-items:center; gap:5px; padding:3px 8px; border-radius:999px; font-size:10px; font-weight:800; letter-spacing:.04em; background:var(--preview-accent-soft,#e8f1e9); color:var(--preview-accent,#255b39); border:1px solid var(--preview-border,#e0e5dd); }
\`;

class StatusPill${opts.classSuffix} extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(pillCss);
    root.adoptedStyleSheets = [sheet];
    root.innerHTML = \`<span class="pill" data-critique-id="pill-label">${opts.pillText}</span>\`;
  }
}

if (!customElements.get("${opts.pillTag}")) {
  customElements.define("${opts.pillTag}", StatusPill${opts.classSuffix});
}

const css = \`
  :host { display:block; box-sizing:border-box; font-family:Inter,ui-sans-serif,system-ui,sans-serif; color:var(--preview-ink,#17221c); cursor:default; }
  *, *::before, *::after { box-sizing:border-box; }
  .surface { min-height:270px; background:var(--preview-surface,#ffffff); border:1px solid var(--preview-border,#e0e5dd); border-radius:18px; padding:22px; box-shadow:0 14px 32px #183e2512; position:relative; color:var(--preview-ink,#17221c); overflow-wrap:break-word; }
  .meta-row { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
  .eyebrow { color:var(--preview-accent,#255b39); font-size:11px; font-weight:800; letter-spacing:.13em; text-transform:uppercase; }
  .badge { color:var(--preview-accent,#255b39); background:var(--preview-accent-soft,#e8f1e9); border-radius:6px; padding:4px 8px; font-size:11px; font-weight:800; letter-spacing:.06em; text-transform:uppercase; }
  h2 { font-size:clamp(20px,5cqw,28px); letter-spacing:-.045em; margin:13px 0 8px; line-height:1.1; color:var(--preview-ink,#17221c); }
  p { color:var(--preview-muted,#607168); font-size:13px; line-height:1.5; margin:0 0 22px; }
  .actions { display:flex; gap:8px; flex-wrap:wrap; }
  button { border:0; border-radius:9px; padding:10px 14px; font:inherit; font-size:12px; font-weight:700; cursor:pointer; }
  .primary { background:var(--preview-accent,#255b39); color:#ffffff; }
  .secondary { color:var(--preview-accent,#255b39); background:var(--preview-accent-soft,#e8f1e9); }
  button:focus-visible { outline:3px solid #ecab46; outline-offset:2px; }
  .overlay { position:absolute; right:14px; bottom:14px; padding:12px; border-radius:10px; background:#173a28; color:#ffffff; font-size:12px; box-shadow:0 8px 20px #0003; }
\`;

class WelcomeCard${opts.classSuffix} extends HTMLElement {
  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
    this.overlayTimer = undefined;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    this.root.adoptedStyleSheets = [sheet];
  }
  connectedCallback() {
    this.root.innerHTML = \`<section class="surface" data-critique-id="card"><div class="meta-row">${eyebrowMarkup}<${opts.pillTag} data-critique-id="status-pill"></${opts.pillTag}></div><h2 data-critique-id="heading">${opts.headingText}</h2><p data-critique-id="description">${opts.descriptionText}</p><div class="actions"><button class="primary" type="button" data-critique-id="primary-action">Get started</button><button class="secondary" type="button" data-critique-id="secondary-action">Learn more</button></div><div id="overlay-root"></div></section>\`;
    this.root.querySelector(".secondary")?.addEventListener("click", this.showOverlay);
    this.root.addEventListener("keydown", this.onKeyDown);
  }
  disconnectedCallback() {
    this.root.querySelector(".secondary")?.removeEventListener("click", this.showOverlay);
    this.root.removeEventListener("keydown", this.onKeyDown);
    if (this.overlayTimer !== undefined) {
      clearTimeout(this.overlayTimer);
      this.overlayTimer = undefined;
    }
  }
  onKeyDown = (event) => {
    if (event.key === "Escape") this.root.getElementById("overlay-root")?.replaceChildren();
  };
  showOverlay = () => {
    const mount = this.root.getElementById("overlay-root");
    if (!mount) return;
    mount.innerHTML = \`<div class="overlay" role="status" data-critique-id="overlay">An overlay mounted inside this artboard.</div>\`;
    if (this.overlayTimer !== undefined) clearTimeout(this.overlayTimer);
    this.overlayTimer = setTimeout(() => {
      if (mount.isConnected) mount.replaceChildren();
    }, 2800);
  };
}

if (!customElements.get("${opts.cardTag}")) {
  customElements.define("${opts.cardTag}", WelcomeCard${opts.classSuffix});
}
`;
}

export const SEEDED_MANIFESTS: ComponentManifest[] = [
  {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    packageName: "@craft/welcome-card",
    version: "1.0.0",
    tagName: "critique-welcome-card-1-0-0",
    title: "Welcome card",
    solidRange: "^2.0.0",
    designSystemRange: "^1.0.0",
    dependencies: {
      "@craft/design-system": "^1.0.0",
      "@craft/tokens": "^1.0.0",
    },
    critiqueIds: [
      "card",
      "eyebrow",
      "status-pill",
      "pill-label",
      "heading",
      "description",
      "primary-action",
      "secondary-action",
      "overlay",
    ],
    tokenInputs: [
      "--preview-surface",
      "--preview-ink",
      "--preview-muted",
      "--preview-border",
      "--preview-accent",
      "--preview-accent-soft",
    ],
    fonts: ["Inter"],
    cssProperties: ["--preview-surface", "--preview-accent"],
    entrySource: buildWelcomeCardSource({
      cardTag: "critique-welcome-card-1-0-0",
      pillTag: "critique-status-pill-1-0-0",
      classSuffix: "V100",
      badgeText: "New release",
      headingText: "A calmer way to plan your day.",
      descriptionText: "Bring your notes, tasks, and ideas into one focused place.",
      useBadgeInsteadOfEyebrow: false,
      pillText: "Stable",
    }),
  },
  {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    packageName: "@craft/welcome-card",
    version: "2.0.0",
    tagName: "critique-welcome-card-2-0-0",
    title: "Welcome card v2",
    solidRange: "^2.0.0",
    designSystemRange: "^1.0.0",
    dependencies: {
      "@craft/design-system": "^1.0.0",
      "@craft/tokens": "^1.0.0",
    },
    critiqueIds: [
      "card",
      "badge",
      "status-pill",
      "pill-label",
      "heading",
      "description",
      "primary-action",
      "secondary-action",
      "overlay",
    ],
    tokenInputs: [
      "--preview-surface",
      "--preview-ink",
      "--preview-muted",
      "--preview-border",
      "--preview-accent",
      "--preview-accent-soft",
    ],
    fonts: ["Inter"],
    cssProperties: ["--preview-surface", "--preview-accent"],
    entrySource: buildWelcomeCardSource({
      cardTag: "critique-welcome-card-2-0-0",
      pillTag: "critique-status-pill-2-0-0",
      classSuffix: "V200",
      badgeText: "v2.0 Beta",
      headingText: "Plan your day with clear spatial focus.",
      descriptionText: "Review tokens, layout, and feedback in one shared room.",
      useBadgeInsteadOfEyebrow: true,
      pillText: "Updated",
    }),
  },
];

export const SAMPLE_VALID_PUBLISH_MANIFEST: ComponentManifest = {
  schemaVersion: MANIFEST_SCHEMA_VERSION,
  packageName: "@craft/welcome-card",
  version: "1.1.0",
  tagName: "critique-welcome-card-1-1-0",
  title: "Welcome card v1.1",
  solidRange: "^2.0.0",
  designSystemRange: "^1.0.0",
  dependencies: {
    "@craft/design-system": "^1.0.0",
    "@craft/tokens": "^1.0.0",
  },
  critiqueIds: [
    "card",
    "eyebrow",
    "status-pill",
    "pill-label",
    "heading",
    "description",
    "primary-action",
    "secondary-action",
    "overlay",
  ],
  tokenInputs: [
    "--preview-surface",
    "--preview-ink",
    "--preview-muted",
    "--preview-border",
    "--preview-accent",
    "--preview-accent-soft",
  ],
  fonts: ["Inter"],
  cssProperties: ["--preview-surface", "--preview-accent"],
  entrySource: buildWelcomeCardSource({
    cardTag: "critique-welcome-card-1-1-0",
    pillTag: "critique-status-pill-1-1-0",
    classSuffix: "V110",
    badgeText: "Release 1.1",
    headingText: "A calmer way to review UI together.",
    descriptionText: "Approved, immutable packages with scoped Shadow DOM.",
    useBadgeInsteadOfEyebrow: false,
    pillText: "Verified",
  }),
};

export const SAMPLE_REJECTED_PUBLISH_MANIFEST: ComponentManifest = {
  schemaVersion: MANIFEST_SCHEMA_VERSION,
  packageName: "@craft/unsafe-widget",
  version: "1.0.0",
  tagName: "critique-unsafe-widget-1-0-0",
  title: "Unsafe widget",
  solidRange: "^1.8.0",
  designSystemRange: "^2.0.0",
  dependencies: {
    "left-pad": "*",
  },
  critiqueIds: ["unsafe-root"],
  tokenInputs: [],
  fonts: [],
  cssProperties: ["--bad-global"],
  entrySource: `class Unsafe extends HTMLElement { connectedCallback() { localStorage.setItem("x","1"); this.style.height = "100vh"; } }`,
};
