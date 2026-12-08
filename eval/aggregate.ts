// Mean and range over several evaluation runs (eval/results/*.json from eval/run-ai.ts).
//   npm run eval:aggregate                          every run of the current eval version, grouped by approach
//   npm run eval:aggregate -- --generator wayway-ai --since 2026-12-10
//   npm run eval:aggregate -- eval/results/a.json eval/results/b.json      exact files
// Runs are only pooled when approach, places, rounds and persona model are the same (otherwise not comparable).
import { readFileSync, readdirSync } from "node:fs";
import { CASE_OF, EVAL_VERSION, GROUPS, METRICS, addCounts, byCase, countsOf, fmt } from "./summary";
import type { Counts, ScenarioResult } from "./summary";

type Run = { evalVersion?: number; generator: string; places?: string; rounds: number; personaModel?: string; date: string;
  results: ScenarioResult[]; file: string };

const args = process.argv.slice(2);
const value = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
const flagValues = new Set(["--generator", "--since"].map(value));
const explicit = args.filter(a => a.endsWith(".json") && !flagValues.has(a));

const folder = new URL("./results/", import.meta.url);
const files = explicit.length ? explicit : readdirSync(folder).filter(f => f.endsWith(".json")).sort().map(f => new URL(f, folder).pathname);
const runs: Run[] = files.map(file => ({ ...JSON.parse(readFileSync(file, "utf8")), file }))
  .filter(r => explicit.length || r.evalVersion === EVAL_VERSION)
  .filter(r => !value("--generator") || r.generator.includes(value("--generator")!))
  .filter(r => !value("--since") || r.date >= value("--since")!);
if (!runs.length) {
  console.log(`No run found (eval version ${EVAL_VERSION}${value("--generator") ? `, generator ~ ${value("--generator")}` : ""}` +
    `${value("--since") ? `, since ${value("--since")}` : ""}). Run npm run eval:ai first.`);
  process.exit(0);
}

const groups = new Map<string, Run[]>();
for (const run of runs) {
  const key = `${run.generator} · places ${run.places ?? "filtered"} · rounds ${run.rounds} · persona model ${run.personaModel ?? "?"}`;
  groups.set(key, [...(groups.get(key) ?? []), run]);
}

/** "68% (60–75%)" = mean over runs, then min–max. */
function cell(kind: string, values: (number | null)[]) {
  const xs = values.filter((x): x is number => x !== null);
  if (!xs.length) return "n/a";
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const lo = Math.min(...xs), hi = Math.max(...xs);
  return xs.length === 1 || fmt(kind, lo) === fmt(kind, hi) ? fmt(kind, mean) : `${fmt(kind, mean)} (${fmt(kind, lo)}–${fmt(kind, hi)})`;
}

for (const [key, group] of groups) {
  console.log(`\n## ${key} — ${group.length} run(s)`);
  for (const run of group) console.log(`- ${run.date.slice(0, 19)} · ${run.file.split("/").pop()}`);
  const scenarios = [...new Set(group.flatMap(run => run.results.map(r => r.scenario)))].sort(byCase);
  // Per run: counts per test case, plus the pooled columns (M3 cases, held-out cases, all).
  const columns = [...scenarios.map(s => CASE_OF[s] ?? s), ...GROUPS.map(g => g.label)];
  const perRun = group.map(run => {
    const rows = new Map<string, Counts>(run.results.map(r => [CASE_OF[r.scenario] ?? r.scenario, countsOf(r)]));
    for (const g of GROUPS) {
      const inGroup = run.results.filter(r => g.has(r.scenario)).map(countsOf);
      if (inGroup.length) rows.set(g.label, addCounts(inGroup));
    }
    return rows;
  });
  console.log(`\n| Measure | ${columns.join(" | ")} |`);
  console.log(`|---|${columns.map(() => "---").join("|")}|`);
  let section = "";
  for (const m of METRICS) {
    if (m.group !== section) console.log(`| **${(section = m.group)}** |${columns.map(() => " ").join("|")}|`);
    const cells = columns.map(c => cell(m.kind, perRun.map(rows => (rows.has(c) ? m.of(rows.get(c)!) : null))));
    console.log(`| ${m.label} | ${cells.join(" | ")} |`);
  }
}
console.log("\nCells: mean over the runs (min–max). Counts are per run; rates pool all observations of a run first.");
