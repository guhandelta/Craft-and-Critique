import { describe, expect, it } from "vitest";
import {
  COMPATIBILITY_MATRIX,
  isApprovedCapability,
  summarizeCompatibilityMatrix,
} from "../../src/lib/compatibility";

describe("compatibility matrix", () => {
  it("approves only listed capabilities", () => {
    for (const cap of COMPATIBILITY_MATRIX.allowedCapabilities) {
      expect(isApprovedCapability(cap)).toBe(true);
    }
    expect(isApprovedCapability("arbitrary-eval")).toBe(false);
    expect(isApprovedCapability(null)).toBe(false);
  });

  it("summarizes runtime and browser compatibility", () => {
    const summary = summarizeCompatibilityMatrix();
    expect(summary).toContain("Solid ^2.0.0");
    expect(summary).toContain("Chromium >=120");
    expect(summary).toContain("Firefox >=121");
    expect(summary).toContain("Safari / WebKit >=17.4");
  });
});
