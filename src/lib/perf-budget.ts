export const PERF_BUDGETS = {
  mountMs: 250,
  checkRunMs: 500,
  replayApplyMs: 100,
  maxConcurrentChecks: 2,
  maxOpsPer10s: 60,
} as const;

export type PerfMetric = "mountMs" | "checkRunMs" | "replayApplyMs";

export type BudgetResult = {
  metric: PerfMetric;
  measuredMs: number;
  budgetMs: number;
  status: "pass" | "warn" | "exceeded";
};

export function evaluatePerfBudget(metric: PerfMetric, measuredMs: number): BudgetResult {
  const budgetMs = PERF_BUDGETS[metric];
  const safe = Number.isFinite(measuredMs) && measuredMs >= 0 ? measuredMs : 0;
  const status = safe <= budgetMs ? "pass" : safe <= budgetMs * 1.5 ? "warn" : "exceeded";
  return { metric, measuredMs: Math.round(safe), budgetMs, status };
}
