import { describe, expect, it } from "vitest";
import {
  buildImmutableBundleUrl,
  computeContentIntegrity,
  isComponentManifest,
  isCustomElementTag,
  isImmutableBundleUrl,
  isPackageName,
  isSemver,
  isSemverRangeCompatible,
  runPublicationChecks,
  SAMPLE_REJECTED_PUBLISH_MANIFEST,
  SAMPLE_VALID_PUBLISH_MANIFEST,
  SEEDED_MANIFESTS,
  type ComponentManifest,
} from "../../src/lib/registry";

describe("registry identifiers and semver checks", () => {
  it("validates package names, semver, custom element tags, and immutable URLs", () => {
    expect(isPackageName("@craft/welcome-card")).toBe(true);
    expect(isPackageName("simple-card")).toBe(true);
    expect(isPackageName("INVALID")).toBe(false);
    expect(isPackageName(42)).toBe(false);

    expect(isSemver("1.2.3")).toBe(true);
    expect(isSemver("1.2")).toBe(false);
    expect(isSemver("latest")).toBe(false);

    expect(isCustomElementTag("critique-card-1-0-0")).toBe(true);
    expect(isCustomElementTag("card")).toBe(false);

    const url = buildImmutableBundleUrl("@craft/welcome-card", "1.0.0");
    expect(url).toBe("/api/packages/%40craft%2Fwelcome-card/1.0.0/bundle.js");
    expect(isImmutableBundleUrl(url)).toBe(true);
    expect(isImmutableBundleUrl("https://evil.example/bundle.js")).toBe(false);
    expect(isImmutableBundleUrl("/api/packages/%E0%A4%A/1.0.0/bundle.js")).toBe(false);
  });

  it("checks semver range compatibility strictly", () => {
    expect(isSemverRangeCompatible("^2.0.0", "2.0.6")).toBe(true);
    expect(isSemverRangeCompatible("^2.1.0", "2.0.6")).toBe(false);
    expect(isSemverRangeCompatible("^1.0.0", "2.0.6")).toBe(false);
    expect(isSemverRangeCompatible("^bad", "2.0.6")).toBe(false);
    expect(isSemverRangeCompatible("~2.0.1", "2.0.6")).toBe(true);
    expect(isSemverRangeCompatible("~2.1.0", "2.0.6")).toBe(false);
    expect(isSemverRangeCompatible("~bad", "2.0.6")).toBe(false);
    expect(isSemverRangeCompatible("2.x", "2.0.6")).toBe(true);
    expect(isSemverRangeCompatible("2.*", "2.0.6")).toBe(true);
    expect(isSemverRangeCompatible("1.x", "2.0.6")).toBe(false);
    expect(isSemverRangeCompatible("2.0.6", "2.0.6")).toBe(true);
    expect(isSemverRangeCompatible("2.0.5", "2.0.6")).toBe(false);
    expect(isSemverRangeCompatible("*", "2.0.6")).toBe(false);
    expect(isSemverRangeCompatible("latest", "2.0.6")).toBe(false);
    expect(isSemverRangeCompatible("not-a-range", "2.0.6")).toBe(false);
    expect(isSemverRangeCompatible("^2.0.0", "bad")).toBe(false);
  });

  it("computes deterministic sha256 content integrity", async () => {
    const a = await computeContentIntegrity("export const x = 1;");
    const b = await computeContentIntegrity("export const x = 1;");
    expect(a.startsWith("sha256-")).toBe(true);
    expect(a).toBe(b);
  });
});

describe("manifest validation and publication checks", () => {
  it("validates component manifests", () => {
    expect(isComponentManifest(SAMPLE_VALID_PUBLISH_MANIFEST)).toBe(true);
    expect(isComponentManifest({ ...SAMPLE_VALID_PUBLISH_MANIFEST, capabilities: ["top-layer-reviewed"] })).toBe(true);
    expect(isComponentManifest({ ...SAMPLE_VALID_PUBLISH_MANIFEST, capabilities: [123] })).toBe(false);
    expect(isComponentManifest(null)).toBe(false);
    expect(isComponentManifest([])).toBe(false);
    expect(isComponentManifest({ ...SAMPLE_VALID_PUBLISH_MANIFEST, schemaVersion: 2 })).toBe(false);
    expect(isComponentManifest({ ...SAMPLE_VALID_PUBLISH_MANIFEST, critiqueIds: [] })).toBe(false);
    expect(isComponentManifest({ ...SAMPLE_VALID_PUBLISH_MANIFEST, dependencies: { a: 1 } })).toBe(false);
  });

  it("approves seeded manifests and valid v1.1.0 sample", () => {
    for (const manifest of [...SEEDED_MANIFESTS, SAMPLE_VALID_PUBLISH_MANIFEST]) {
      const report = runPublicationChecks(manifest, 1000);
      expect(report.approved).toBe(true);
      expect(report.checks).toHaveLength(12);
      expect(report.checkedAt).toBe(1000);
    }
  });

  it("rejects unsafe, incompatible, missing-critique-ID, and unscoped manifests", () => {
    const rejected = runPublicationChecks(SAMPLE_REJECTED_PUBLISH_MANIFEST);
    expect(rejected.approved).toBe(false);
    const failedIds = rejected.checks.filter((c) => !c.passed).map((c) => c.id);
    expect(failedIds).toContain("solid-compat");
    expect(failedIds).toContain("design-system-compat");
    expect(failedIds).toContain("dependencies");
    expect(failedIds).toContain("unsafe-globals");
    expect(failedIds).toContain("mount");
    expect(failedIds).toContain("unmount");
    expect(failedIds).toContain("focus");
    expect(failedIds).toContain("keyboard");
    expect(failedIds).toContain("viewport-sizing");
    expect(failedIds).toContain("fonts");

    // Mount contract failure when critique IDs are present but attachShadow is missing.
    const badMount: ComponentManifest = {
      ...SAMPLE_VALID_PUBLISH_MANIFEST,
      critiqueIds: ["card"],
      dependencies: {
        "solid-js": "2.x",
        "@solidjs/web": "^2.0.0",
        "@craft/design-system": "~1.0.0",
        "@craft/tokens": "1.0.0",
      },
      entrySource: `// card :host { font-family: Inter; } document.body.append(x); setInterval(()=>{},10); addEventListener("click",()=>{});`,
    };
    const badReport = runPublicationChecks(badMount);
    const failedBad = badReport.checks.filter((c) => !c.passed).map((c) => c.id);
    expect(failedBad).toContain("mount");
    expect(failedBad).toContain("overlays");
    expect(failedBad).toContain("cleanup");

    // Valid dep checks covering exact/tilde/wildcard and bad dep range.
    const badDepRange: ComponentManifest = {
      ...SAMPLE_VALID_PUBLISH_MANIFEST,
      dependencies: { "solid-js": "latest", "@craft/tokens": "1.0.0" },
      cssProperties: ["--unscoped-prop"],
      entrySource: SAMPLE_VALID_PUBLISH_MANIFEST.entrySource.replace("font-family:", "color:"),
    };
    const depReport = runPublicationChecks(badDepRange);
    expect(depReport.checks.find((c) => c.id === "dependencies")?.passed).toBe(false);
    expect(depReport.checks.find((c) => c.id === "fonts")?.passed).toBe(false);

    // Explicitly cover unscoped cssProperties branch when font-family IS present.
    const unscopedPropReport = runPublicationChecks({
      ...SAMPLE_VALID_PUBLISH_MANIFEST,
      cssProperties: ["--bad-prop"],
    });
    expect(unscopedPropReport.checks.find((c) => c.id === "fonts")?.message).toContain("--bad-prop");
    expect(runPublicationChecks({ ...SAMPLE_VALID_PUBLISH_MANIFEST, dependencies: { "solid-js": "" } }).checks.find((c) => c.id === "dependencies")?.passed).toBe(false);
    expect(runPublicationChecks({ ...SAMPLE_VALID_PUBLISH_MANIFEST, dependencies: { "solid-js": "2.x" } }).checks.find((c) => c.id === "dependencies")?.passed).toBe(true);
    expect(runPublicationChecks({ ...SAMPLE_VALID_PUBLISH_MANIFEST, dependencies: { "solid-js": "2.0.6" } }).checks.find((c) => c.id === "dependencies")?.passed).toBe(true);
    expect(runPublicationChecks({ ...SAMPLE_VALID_PUBLISH_MANIFEST, dependencies: { "solid-js": "~2.0.0" } }).checks.find((c) => c.id === "dependencies")?.passed).toBe(true);

    // v1.0 reliability checks: closed Shadow Root, unreviewed top-layer, positive tabindex,
    // outside-click without composedPath, and undeclared @property.
    const closedShadow = runPublicationChecks({
      ...SAMPLE_VALID_PUBLISH_MANIFEST,
      entrySource: SAMPLE_VALID_PUBLISH_MANIFEST.entrySource + `\nthis.attachShadow({ mode: "closed" });`,
    });
    expect(closedShadow.checks.find((c) => c.id === "mount")?.passed).toBe(false);

    const unreviewedTopLayer = runPublicationChecks({
      ...SAMPLE_VALID_PUBLISH_MANIFEST,
      entrySource: SAMPLE_VALID_PUBLISH_MANIFEST.entrySource + `\ndialog.showModal();`,
    });
    expect(unreviewedTopLayer.checks.find((c) => c.id === "overlays")?.passed).toBe(false);

    const reviewedTopLayer = runPublicationChecks({
      ...SAMPLE_VALID_PUBLISH_MANIFEST,
      capabilities: ["top-layer-reviewed"],
      entrySource: SAMPLE_VALID_PUBLISH_MANIFEST.entrySource + `\ndialog.showModal();`,
    });
    expect(reviewedTopLayer.checks.find((c) => c.id === "overlays")?.passed).toBe(true);

    const focusTrap = runPublicationChecks({
      ...SAMPLE_VALID_PUBLISH_MANIFEST,
      entrySource: SAMPLE_VALID_PUBLISH_MANIFEST.entrySource + `\n<div tabindex="5"></div>`,
    });
    expect(focusTrap.checks.find((c) => c.id === "focus")?.passed).toBe(false);

    const badOutsideClick = runPublicationChecks({
      ...SAMPLE_VALID_PUBLISH_MANIFEST,
      entrySource: SAMPLE_VALID_PUBLISH_MANIFEST.entrySource + `\nif (!this.contains(e.target)) close();`,
    });
    expect(badOutsideClick.checks.find((c) => c.id === "keyboard")?.passed).toBe(false);

    const undeclaredAtProp = runPublicationChecks({
      ...SAMPLE_VALID_PUBLISH_MANIFEST,
      entrySource: SAMPLE_VALID_PUBLISH_MANIFEST.entrySource + `\n@property --preview-extra { syntax: "<color>"; }`,
    });
    expect(undeclaredAtProp.checks.find((c) => c.id === "fonts")?.message).toContain("--preview-extra");
  });
});
