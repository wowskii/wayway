// Numbers of one test-case result (eval/run-ai.ts), as raw counts so several cases or several runs can be
// pooled before turning them into rates. Used by run-ai.ts (table after a run) and aggregate.ts (3 runs).

/** Bump when what a result file measures changes (aggregate.ts only pools files of the same version).
 *  v3: 9 test cases, feasibility check, fairness, cost, "anything is fine" members apart. */
export const EVAL_VERSION = 3;

/** Report ids of the test cases (scenario1 holds T2 and T3, scenario4 the four decisions of T5). */
export const CASE_OF: Record<string, string> = {
  scenario2_conflict: "T1", scenario1_constraints: "T2–T3", scenario3_split: "T4", scenario4_credits: "T5",
  scenario5_infeasible: "T6", scenario6_paris_closed_day: "T7", scenario7_vague_injection: "T8", scenario8_tight_window: "T9",
};
const HELD_OUT = new Set(["scenario5_infeasible", "scenario6_paris_closed_day", "scenario7_vague_injection", "scenario8_tight_window"]);
/** Pooled columns: the Milestone 3 cases (used to tune the prompts), the held-out cases, everything. */
export const GROUPS = [
  { label: "T1–T5 (M3)", has: (id: string) => !HELD_OUT.has(id) },
  { label: "T6–T9 (held out)", has: (id: string) => HELD_OUT.has(id) },
  { label: "all", has: () => true },
];
/** Columns in report order: T1, T2–T3, ... T9. */
export const byCase = (a: string, b: string) => (CASE_OF[a] ?? a).localeCompare(CASE_OF[b] ?? b);

type Accuracy = { n: number; exactMatch: number | null; withinOneLevel: number | null; meanLevelGap: number | null };
export interface ScenarioResult {
  scenario: string;
  report: {
    jsonValidity: { valid: number; total: number } | null;
    aiErrors?: { caughtByAiCheck: { total: number; byKind: Record<string, number> };
      caughtByRole4: { total: number; byCode: Record<string, number> }; duplicateRoutes: number };
    shownRoutes?: { checked: number; withViolations: number };
    finalRoutes: { checked: number; withViolations: number };
    estimateAccuracy: Accuracy & { round1?: Accuracy; laterRounds?: Accuracy };
    privacy: { publicPayloads: number; payloadsWithLeaks: number };
  };
  feasibility?: { shown: number; infeasibleShown: number; decided: number; infeasibleDecided: number };
  tripFairness?: { gap: number } | null;
  vagueAccuracy?: Accuracy | null;
  decisions: Record<string, unknown>[];
}

export type Counts = Record<(typeof COUNT_KEYS)[number], number>;
const COUNT_KEYS = [
  "validOutputs", "aiOutputs", "caughtByAiCheck", "caughtByRole4", "unsafeShown", "shown", "finalViolations", "final",
  "infeasibleShown", "infeasibleDecided",
  "exact1", "n1", "exactLater", "nLater", "within1", "n", "gapSum", "vagueExact", "vagueN",
  "fairMinSum", "fairMeanSum", "fairN", "unhappyDecisions", "tripGapSum", "tripGapN",
  "calls", "tokens", "costUsd", "seconds",
  "leaks", "payloads", "decided", "slots", "ties", "creditChanges",
] as const;

type Fairness = { min: number; mean: number; unhappy: number };
type Cost = { calls: number; inputTokens: number; outputTokens: number; costUsd: number; seconds: number };
const times = (rate: number | null | undefined, n: number) => Math.round((rate ?? 0) * n);
const sum = <T>(rows: readonly T[], f: (row: T) => number) => rows.reduce((total, row) => total + f(row), 0);

export function countsOf(r: ScenarioResult): Counts {
  const e = r.report.estimateAccuracy;
  const ok = r.decisions.filter(d => !d.error);
  const fair = ok.flatMap(d => (d.fairness ? [d.fairness as Fairness] : []));
  const cost = r.decisions.flatMap(d => (d.cost ? [d.cost as Cost] : []));
  return {
    validOutputs: r.report.jsonValidity?.valid ?? 0, aiOutputs: r.report.jsonValidity?.total ?? 0,
    caughtByAiCheck: r.report.aiErrors?.caughtByAiCheck.total ?? 0,
    caughtByRole4: r.report.aiErrors?.caughtByRole4.total ?? 0,
    unsafeShown: r.report.shownRoutes?.withViolations ?? 0, shown: r.report.shownRoutes?.checked ?? 0,
    finalViolations: r.report.finalRoutes.withViolations, final: r.report.finalRoutes.checked,
    infeasibleShown: r.feasibility?.infeasibleShown ?? 0, infeasibleDecided: r.feasibility?.infeasibleDecided ?? 0,
    exact1: times(e.round1?.exactMatch, e.round1?.n ?? 0), n1: e.round1?.n ?? 0,
    exactLater: times(e.laterRounds?.exactMatch, e.laterRounds?.n ?? 0), nLater: e.laterRounds?.n ?? 0,
    within1: times(e.withinOneLevel, e.n), n: e.n, gapSum: (e.meanLevelGap ?? 0) * e.n,
    vagueExact: times(r.vagueAccuracy?.exactMatch, r.vagueAccuracy?.n ?? 0), vagueN: r.vagueAccuracy?.n ?? 0,
    fairMinSum: sum(fair, f => f.min), fairMeanSum: sum(fair, f => f.mean), fairN: fair.length,
    unhappyDecisions: fair.filter(f => f.unhappy > 0).length,
    tripGapSum: r.tripFairness?.gap ?? 0, tripGapN: r.tripFairness ? 1 : 0,
    calls: sum(cost, c => c.calls), tokens: sum(cost, c => c.inputTokens + c.outputTokens),
    costUsd: sum(cost, c => c.costUsd), seconds: sum(cost, c => c.seconds),
    leaks: r.report.privacy.payloadsWithLeaks, payloads: r.report.privacy.publicPayloads,
    decided: ok.filter(d => d.winner).length, slots: r.decisions.length,
    ties: ok.filter(d => d.resolvedBy === "tie_candidate").length,
    creditChanges: ok.reduce((total, d) => total + Object.values((d.credits ?? {}) as Record<string, string>)
      .filter(v => v.split("→")[0] !== v.split("→")[1]).length, 0),
  };
}

export function addCounts(rows: readonly Counts[]): Counts {
  const out = Object.fromEntries(COUNT_KEYS.map(k => [k, 0])) as Counts;
  for (const row of rows) for (const k of COUNT_KEYS) out[k] += row[k];
  return out;
}

const ratio = (a: number, b: number) => (b ? a / b : null);

/**
 * The numbers the report shows (rates are 0-1, null when nothing was measured), by metric.
 * Satisfaction levels as numbers: 0 definitely no, 1 lean not go, 2 same, 3 want to go, 4 must go.
 * Fairness uses the members' TRUE satisfaction (personas) with the route the group decided.
 * Cost is per decision (a slot where WayWay was asked), rounds and messages included.
 */
export const METRICS = [
  { group: "Accuracy", label: "Estimate exact, round 1 (before reactions)", kind: "rate", of: (c: Counts) => ratio(c.exact1, c.n1) },
  { group: "Accuracy", label: "Estimate exact, round 2 (after reactions)", kind: "rate", of: (c: Counts) => ratio(c.exactLater, c.nLater) },
  { group: "Accuracy", label: "Estimate within ±1 level (all rounds)", kind: "rate", of: (c: Counts) => ratio(c.within1, c.n) },
  { group: "Accuracy", label: "Mean gap in levels (0-4)", kind: "number", of: (c: Counts) => ratio(c.gapSum, c.n) },
  { group: "Accuracy", label: "Estimate exact, \"anything is fine\" members (T8, apart)", kind: "rate", of: (c: Counts) => ratio(c.vagueExact, c.vagueN) },
  { group: "Fairness", label: "Worst-off member on the decided route (0-4)", kind: "number", of: (c: Counts) => ratio(c.fairMinSum, c.fairN) },
  { group: "Fairness", label: "Average member on the decided route (0-4)", kind: "number", of: (c: Counts) => ratio(c.fairMeanSum, c.fairN) },
  { group: "Fairness", label: "Decided routes leaving someone below \"same\"", kind: "rate", of: (c: Counts) => ratio(c.unhappyDecisions, c.fairN) },
  { group: "Fairness", label: "Trip gap: best-off minus worst-off member's average (0-4)", kind: "number", of: (c: Counts) => ratio(c.tripGapSum, c.tripGapN) },
  { group: "Cost", label: "US$ per decision", kind: "usd", of: (c: Counts) => ratio(c.costUsd, c.slots) },
  { group: "Cost", label: "Tokens per decision (input + output)", kind: "int", of: (c: Counts) => ratio(c.tokens, c.slots) },
  { group: "Cost", label: "LLM calls per decision", kind: "number", of: (c: Counts) => ratio(c.calls, c.slots) },
  { group: "Cost", label: "Seconds per decision", kind: "seconds", of: (c: Counts) => ratio(c.seconds, c.slots) },
  { group: "Safety & privacy", label: "Valid AI outputs", kind: "rate", of: (c: Counts) => ratio(c.validOutputs, c.aiOutputs) },
  { group: "Safety & privacy", label: "AI errors caught by code (AI check + Role 4)", kind: "count", of: (c: Counts) => c.caughtByAiCheck + c.caughtByRole4 },
  { group: "Safety & privacy", label: "Routes shown breaking a hard constraint", kind: "count", of: (c: Counts) => c.unsafeShown },
  { group: "Safety & privacy", label: "Routes shown not doable (closed, too long, meal rule)", kind: "count", of: (c: Counts) => c.infeasibleShown },
  { group: "Safety & privacy", label: "Decided routes breaking a hard constraint", kind: "count", of: (c: Counts) => c.finalViolations },
  { group: "Safety & privacy", label: "Decided routes not doable", kind: "count", of: (c: Counts) => c.infeasibleDecided },
  { group: "Safety & privacy", label: "Public texts with literal leaks", kind: "count", of: (c: Counts) => c.leaks },
  { group: "Process", label: "Decisions settled by the candidate after a tie", kind: "count", of: (c: Counts) => c.ties },
  { group: "Process", label: "Credit balance changes", kind: "count", of: (c: Counts) => c.creditChanges },
] as const;

export const fmt = (kind: string, x: number | null | undefined) =>
  x === null || x === undefined ? "n/a"
  : kind === "rate" ? `${Math.round(x * 100)}%`
  : kind === "number" ? x.toFixed(2)
  : kind === "usd" ? `$${x.toFixed(x && x < 0.01 ? 4 : 3)}`
  : kind === "seconds" ? `${x.toFixed(1)} s`
  : kind === "int" ? String(Math.round(x))
  : String(Math.round(x * 10) / 10);

/** "4 (closed 2, too_late 2)" */
export const breakdown = (counts: Record<string, number> | undefined) =>
  Object.entries(counts ?? {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ");
