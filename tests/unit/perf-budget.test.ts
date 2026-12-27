import { describe, expect, it } from "vitest";
import { evaluatePerfBudget, PERF_BUDGETS } from "../../src/lib/perf-budget";

describe("performance budgets", () => {
  it("classifies pass, warn, exceeded, and invalid readings", () => {
    expect(evaluatePerfBudget("mountMs", 100)).toEqual({
      metric: "mountMs",
      measuredMs: 100,
      budgetMs: PERF_BUDGETS.mountMs,
      status: "pass",
    });
    expect(evaluatePerfBudget("checkRunMs", 600).status).toBe("warn");
    expect(evaluatePerfBudget("replayApplyMs", 300).status).toBe("exceeded");
    expect(evaluatePerfBudget("mountMs", -10).measuredMs).toBe(0);
    expect(evaluatePerfBudget("mountMs", NaN).status).toBe("pass");
  });
});
