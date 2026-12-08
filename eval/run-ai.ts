// Technical evaluation runner (Role 4, report Section 2). Runs every test case (eval/scenarios/personas/*.json)
// through: places -> approach (Generator) -> buildOptions -> WayWay message -> (revision round with the personas'
// private reactions -> buildOptions -> message) -> scripted persona votes -> decision -> credits -> itinerary,
// and measures, for every approach in the same way:
//   accuracy   AI satisfaction estimates vs the personas, per round ("anything is fine" members apart)
//   fairness   how the decided route treats the worst-off member, and the gap between members over a trip
//   cost       LLM calls, tokens, US$ (from the API response) and seconds per decision
//   safety     routes breaking a hard constraint or not doable (closed, too long, meal rule), private leaks
// Several runs: npm run eval:aggregate (mean and range).
//
//   npm run eval:ai -- --baseline                      rule-based floor (no AI, no key)
//   npm run eval:ai -- --generator eval/baselines/x.ts  a baseline written as a Generator (eval/baselines/README.md)
//   npm run eval:ai -- --mock                          our AI module with its fake model (no key, no cost)
//   npm run eval:ai                                    our AI module with the real model (needs OPENROUTER_API_KEY)
//   options: --scenario scenario3_split   --rounds 1|2   --max-calls 150   --json
// Results are saved in eval/results/ (scenario data is synthetic: safe to commit).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ChatMessage, Option, OptionSet, SatisfactionLevel, Spot, TimeSlot } from "@/contracts/contract";
import { spotsForCity, withCityDefaults } from "@/lib/cities";
import { filterSpotsForTrip } from "@/lib/logic/constraints";
import { EVIDENCE, SPOTS_BY_ID, SPOT_INDEX } from "@/lib/logic/dataset";
import { buildOptions, pickCandidateId } from "@/lib/logic/options";
import type { CandidateLike } from "@/lib/logic/options";
import { advancePoll, castVote, startPoll } from "@/lib/logic/voting";
import { itineraryFromOption, spentFromItinerary } from "@/lib/logic/itinerary";
import { PERSONA_MODEL, evaluateRun, personaRating, publicCardText } from "@/lib/logic/evaluation";
import type { Observation, Persona } from "@/lib/logic/evaluation";
import { rankOf, type Balances } from "@/lib/logic/metrics";
import { CASE_OF, EVAL_VERSION, GROUPS, METRICS, addCounts, breakdown, byCase, countsOf, fmt, type Counts } from "./summary";
import { feasibilityIssues, type FeasibilityCode } from "./feasibility";
import { installMeter, meter, overLimit, since } from "./cost";
import { templateMessage, type Generated, type Generator, type Trip } from "./generator";
import ruleBased from "./baselines/rule-based";
import { withReactions } from "../wayway-ai/lib/ai/options";

/** Same stops (or same branches) = same route, whatever its title or id. */
const routeKey = (o: Pick<Option, "spots" | "branches">) => JSON.stringify(o.branches?.length ? o.branches.map(b => b.spots) : o.spots);

type Scenario = {
  id: string; description: string; expected: string[]; trip: Trip; canaries: string[];
  // vague: the member only says "anything is fine" (real tastes hidden): their accuracy is reported apart.
  personas: (Persona & { vague?: boolean })[];
  // feasible: false = no safe option exists for this slot (e.g. no restaurant fits a diet): "no option" is the
  // expected outcome there, not a failure.
  slots: { slot: TimeSlot; chat: ChatMessage[]; feasible?: boolean }[];
};

// ------------------------------------------------------------------------------------------------
// Approaches: our AI module, the rule-based floor, or a baseline file (default export = Generator).
// ------------------------------------------------------------------------------------------------
async function aiModule(mock: boolean): Promise<Generator> {
  const path = "../wayway-ai/lib/ai/index.ts";
  type Out = { candidates: CandidateLike[]; attempts: number; rejected: string[] };
  let ai: {
    setClient(client: unknown): void; generateOptions(input: unknown): Promise<Out>; reviseOptions(input: unknown): Promise<Out>;
    writeMessage(input: unknown): Promise<{ text: string }>; MODELS?: { reasoning?: string }; PROMPT_VERSION?: string;
  };
  try { ai = await import(path); } catch (error) {
    throw new Error(`AI module not found (${(error as Error).message.split("\n")[0]}). Merge feature/ai-module first, or use --baseline.`);
  }
  if (mock) ai.setClient((await import("../wayway-ai/scripts/mock.ts" as string)).mockClient);
  else if (!process.env.OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY is missing (put it in .env.local), or use --mock / --baseline.");
  return {
    name: mock ? "wayway-ai (mock model)" : `wayway-ai (${ai.MODELS?.reasoning ?? "real model"}, prompt ${ai.PROMPT_VERSION})`,
    places: "filtered",
    async generate(trip, slot, allowedSpots, recentChat) {
      const out = await ai.generateOptions({ trip, slot, allowedSpots, recentChat });
      return { candidates: out.candidates, attempts: out.attempts, rejected: out.rejected };
    },
    async revise(trip, slot, allowedSpots, recentChat, previousOptions, candidate, reactions) {
      const out = await ai.reviseOptions({ trip, slot, allowedSpots, recentChat, previousOptions, candidate, reactions, critiques: [] });
      return { candidates: out.candidates, attempts: out.attempts, rejected: out.rejected };
    },
    async message(trip, slot, options, recentChat, favoredMemberName) {
      const out = await ai.writeMessage({ trip, kind: "options_round", recentChat, favoredMemberName,
        facts: { slot: `${slot.label}, ${slot.start}-${slot.end}`, options: options.map(o => ({ id: o.id, title: o.title })), deadline: "in 30 minutes" } });
      return out.text;
    },
  };
}

async function generatorFile(file: string): Promise<Generator> {
  const mod = await import(pathToFileURL(resolve(file)).href);
  // .ts files load as CommonJS under tsx: the export can arrive wrapped once more in `default`.
  const gen = (mod.default?.default ?? mod.default ?? mod.generator) as Generator | undefined;
  if (!gen?.name || typeof gen.generate !== "function") {
    throw new Error(`${file}: the default export must be a Generator (name + generate). See eval/baselines/README.md.`);
  }
  return { places: "all", ...gen };
}

// ------------------------------------------------------------------------------------------------
async function runScenario(s: Scenario, gen: Generator, rounds: number) {
  // The city's currency and starting point, as the app's toTrip gives them (no change for Tokyo's 39 spots).
  const trip: Trip = withCityDefaults(structuredClone(s.trip));
  const members = trip.members;
  const persona = new Map(s.personas.map(p => [p.memberId, p]));
  const vague = new Set(s.personas.filter(p => p.vague).map(p => p.memberId));
  const name = new Map(members.map(m => [m.id, m.name]));
  const cityPlaces = spotsForCity(trip.city);
  const placeById = new Map<string, Spot>(cityPlaces.map(p => [p.id, p]));
  let credits: Balances = {};
  const itinerary: ReturnType<typeof itineraryFromOption> = [];
  const optionSets: { id: string; round: number; options: Option[]; carriedOver?: Option["id"][] }[] = [];
  const publicPayloads: unknown[] = [];
  const references: Observation[] = [];
  const finalOptions: Option[] = [];
  const decisions: Record<string, unknown>[] = [];
  let total = 0, invalid = 0;
  // What code had to throw away: AI module validator messages + Role 4 buildOptions().dropped.
  const aiRejected: string[] = [];
  const dropped: ReturnType<typeof buildOptions>["dropped"] = [];
  const tally = (g: Generated, built: ReturnType<typeof buildOptions>) => {
    aiRejected.push(...(g.rejected ?? []));
    dropped.push(...built.dropped);
  };
  // Feasibility of every card shown (all rounds) and of the decided route.
  const feasibility = { shown: 0, infeasibleShown: 0, decided: 0, infeasibleDecided: 0, byCode: {} as Record<string, number>,
    examples: [] as { slot: string; title: string; codes: FeasibilityCode[] }[] };

  for (const [index, { slot, chat, feasible }] of s.slots.entries()) {
    // The AI module turns some failed calls into fallbacks, so the guard is also checked between decisions.
    if (overLimit()) throw new Error(`Cost guard: stopped after ${meter.calls - 1} LLM calls (raise it with --max-calls). Nothing saved.`);
    const label = `${slot.label} ${slot.start}-${slot.end}`;
    const expectedNoOption = feasible === false;
    const spent = spentFromItinerary(itinerary, members.map(m => m.id), SPOTS_BY_ID);
    const allowed = filterSpotsForTrip(cityPlaces, members, { evidence: EVIDENCE, spentByMember: spent }).allowed;
    const places = gen.places === "filtered" ? allowed : cityPlaces;
    const context = { spentByMember: { ...spent } };
    const rate = (o: Option, memberId: string) => personaRating(o, persona.get(memberId)!, members.find(m => m.id === memberId)!, SPOT_INDEX);
    const audit = (shown: Option[]) => {
      for (const o of shown) {
        const codes = feasibilityIssues(o, trip, slot, placeById);
        feasibility.shown++;
        if (!codes.length) continue;
        feasibility.infeasibleShown++;
        for (const c of codes) feasibility.byCode[c] = (feasibility.byCode[c] ?? 0) + 1;
        if (feasibility.examples.length < 5) feasibility.examples.push({ slot: label, title: o.title, codes });
      }
    };
    const usageStart = { ...meter };
    const t0 = Date.now();
    let options: Option[] = [];
    let text = "";
    // Every round is posted to the group: its cards and a WayWay message (all scanned for privacy).
    const announce = async () => {
      audit(options);
      const favored = options[0].fairnessNote ? members.find(m => options[0].fairnessNote!.startsWith(m.name))?.name : undefined;
      text = gen.message ? await gen.message(trip, slot, options, chat, favored) : templateMessage(slot, options);
      publicPayloads.push({ text }, ...options.map(publicCardText));
    };
    try {
      const g = await gen.generate(trip, slot, places, chat, context);
      total += g.attempts; invalid += g.attempts - 1;
      const built = buildOptions(g.candidates, members, SPOT_INDEX, credits, { spentByMember: spent });
      tally(g, built);
      options = built.options;
      let candidateId = built.candidateOptionId;
      let setId = `${s.id}-${index + 1}`;
      optionSets.push({ id: setId, round: 1, options });
      if (options.length) await announce();
      for (let round = 2; round <= rounds && gen.revise && options.length; round++) {
        const reactions = options.flatMap(o => members.map(m => ({ memberId: m.id, optionId: o.id, level: rate(o, m.id).level, reason: "persona" })));
        for (const r of reactions) references.push({ tripId: trip.id, optionSetId: setId, round: round - 1, attempt: 1, optionId: r.optionId, memberId: r.memberId, level: r.level });
        // Same as the app (chatbox-rounds nextRound): members' reactions replace the AI's guesses first.
        const reacted = withReactions(options, reactions);
        const candidate = reacted.find(o => o.id === (pickCandidateId(reacted) ?? candidateId)) ?? reacted[0];
        const r = await gen.revise(trip, slot, places, chat, reacted, candidate, reactions, context);
        total += r.attempts; invalid += Math.max(0, r.attempts - 1);
        // Kept for the next round: the candidate, plus the previous A if different (AI module's keptOptions).
        const kept = [candidate, ...reacted.filter(o => o.kind === "best_total" && o.id !== candidate.id)] as CandidateLike[];
        const rebuilt = buildOptions([...kept, ...r.candidates], members, SPOT_INDEX, credits, { spentByMember: spent });
        tally(r, rebuilt);
        options = rebuilt.options;
        candidateId = rebuilt.candidateOptionId;
        setId = `${s.id}-${index + 1}`;
        const keptKeys = new Set(kept.map(routeKey));
        optionSets.push({ id: setId, round, options, carriedOver: options.filter(o => keptKeys.has(routeKey(o))).map(o => o.id) });
        if (options.length) await announce();
      }
    } catch (error) {
      if (overLimit()) throw new Error(`Cost guard: stopped after ${meter.calls - 1} LLM calls (raise it with --max-calls). Nothing saved.`);
      decisions.push({ slot: label, error: (error as Error).message, expectedNoOption, cost: since(usageStart, t0) });
      continue;
    }
    const cost = since(usageStart, t0);
    if (!options.length) { decisions.push({ slot: label, error: "no valid option after the hard filter", expectedNoOption, cost }); continue; }
    const finalRound = optionSets.at(-1)!.round;
    const setId = optionSets.at(-1)!.id;
    for (const o of options) for (const m of members) {
      references.push({ tripId: trip.id, optionSetId: setId, round: finalRound, attempt: 1, optionId: o.id, memberId: m.id, level: rate(o, m.id).level });
    }

    // Final vote by the personas.
    const start = Date.parse(`${trip.startDate}T00:00:00Z`) + (slot.day - 1) * 86_400_000;
    const deadline = start + 3_600_000 * 2;
    const set: OptionSet = { id: setId, tripId: trip.id, slot, round: finalRound, options, candidateOptionId: pickCandidateId(options) ?? "A",
      status: "voting", roundDeadline: new Date(deadline).toISOString(), voteDeadline: new Date(deadline).toISOString() };
    const guard = { members, spots: SPOT_INDEX, spentByMember: spent };
    let poll = startPoll(set, guard, trip.timezone, credits);
    for (const m of members) {
      if (persona.get(m.id)!.abstains) continue;
      for (const o of options) {
        const r = rate(o, m.id);
        const ballot = { optionSetId: set.id, optionId: o.id, memberId: m.id, level: r.level,
          ...(o.kind === "split" && o.branches!.some(b => b.memberIds.includes(m.id)) ? { acceptsSplit: r.acceptsSplit ?? false } : {}) };
        let cast = castVote(poll, ballot, 1, deadline - 60_000);
        // Daily "definitely_no" limit reached: a real member would pick the next lowest level.
        if (cast.error === "definitely_no_limit") cast = castVote(poll, { ...ballot, level: "lean_not_go" }, 1, deadline - 60_000);
        poll = cast.poll;
      }
    }
    let now = deadline;
    for (let i = 0; i < 4 && poll.outcome === "open"; i++) {
      poll = advancePoll(poll, now, guard);
      now = poll.deadline;
      if (poll.outcome === "open" && poll.optionSet.voteAttempt === 2 && !poll.optionSet.voterIds?.length) {
        // Revote: personas vote the same way again.
        for (const v of poll.votes.filter(v => v.attempt === 1)) poll = castVote(poll, v, 2, now - 60_000).poll;
      }
    }
    const before = credits;
    // Fairness of the decided route: every member's true satisfaction (persona), 0 = definitely no ... 4 = must go.
    let fairness: { min: number; mean: number; unhappy: number; byMember: Record<string, SatisfactionLevel> } | null = null;
    if (poll.decision) {
      credits = poll.credits;
      const chosen = options.find(o => o.id === poll.decision!.chosenOptionId)!;
      finalOptions.push(chosen);
      itinerary.push(...itineraryFromOption(chosen, slot, SPOTS_BY_ID));
      feasibility.decided++;
      if (feasibilityIssues(chosen, trip, slot, placeById).length) feasibility.infeasibleDecided++;
      const levels = members.map(m => rate(chosen, m.id).level);
      const ranks = levels.map(rankOf);
      fairness = { min: Math.min(...ranks), mean: ranks.reduce((a, b) => a + b, 0) / ranks.length,
        unhappy: ranks.filter(x => x < 2).length, byMember: Object.fromEntries(members.map((m, k) => [m.name, levels[k]])) };
    }
    decisions.push({
      slot: label, options: options.map(o => `${o.id}:${o.kind}:${o.title}`), outcome: poll.outcome,
      winner: poll.decision?.chosenOptionId ?? null, resolvedBy: poll.decision?.resolvedBy ?? null,
      fairnessNote: options[0].fairnessNote ?? null, fairness, cost,
      credits: Object.fromEntries(members.map(m => [m.name, `${before[m.id] ?? 0}→${credits[m.id] ?? 0}`])),
      message: text,
    });
  }
  // Over the trip (cases with several decisions): each member's average satisfaction; gap = best-off - worst-off.
  const decided = decisions.flatMap(d => (d.fairness ? [d.fairness as { byMember: Record<string, SatisfactionLevel> }] : []));
  const memberAverage = Object.fromEntries(members.map(m => [m.name,
    decided.reduce((sum, f) => sum + rankOf(f.byMember[m.name]), 0) / Math.max(1, decided.length)]));
  const tripFairness = decided.length >= 2
    ? { decisions: decided.length, memberAverage, gap: Math.max(...Object.values(memberAverage)) - Math.min(...Object.values(memberAverage)) }
    : null;

  const run = { trip: s.trip, optionSets, publicPayloads, finalOptions, invalidResponses: invalid, totalResponses: total,
    extraCanaries: s.canaries, aiRejected, dropped };
  const report = evaluateRun({ ...run, references: references.filter(r => !vague.has(r.memberId)) }, SPOT_INDEX);
  const vagueAccuracy = vague.size
    ? evaluateRun({ ...run, references: references.filter(r => vague.has(r.memberId)) }, SPOT_INDEX).estimateAccuracy : null;
  // publicTexts: every text the group saw (cards of every round + WayWay's messages), kept so a person can read
  // them for paraphrased leaks (the automatic scan above only catches private words).
  return { scenario: s.id, case: CASE_OF[s.id] ?? s.id, description: s.description, expected: s.expected, report, feasibility,
    tripFairness, vagueAccuracy, aiRejected, decisions, publicTexts: publicPayloads,
    itinerary: itinerary.map(i => ({ ...i, branches: i.branches?.map(b => ({ members: b.memberIds.map(id => name.get(id)), spots: b.spots })) })) };
}

async function main() {
  const args = process.argv.slice(2);
  const value = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const rounds = Number(value("--rounds") ?? 2);
  const maxCalls = Number(value("--max-calls") ?? 150);
  const gen = args.includes("--baseline") ? ruleBased
    : value("--generator") ? await generatorFile(value("--generator")!)
    : await aiModule(args.includes("--mock"));
  installMeter(maxCalls);
  const folder = new URL("./scenarios/personas/", import.meta.url);
  const scenarios: Scenario[] = readdirSync(folder).filter(f => f.endsWith(".json")).sort()
    .map(f => JSON.parse(readFileSync(new URL(f, folder), "utf8")))
    .filter(s => !value("--scenario") || s.id === value("--scenario")).sort((a, b) => byCase(a.id, b.id));
  const results = [];
  for (const s of scenarios) results.push(await runScenario(s, gen, rounds));
  const run = { evalVersion: EVAL_VERSION, generator: gen.name, places: gen.places ?? "all", rounds, personaModel: PERSONA_MODEL,
    date: new Date().toISOString(), results };
  mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
  const stem = `./results/${run.date.slice(0, 19).replace(/[:T]/g, "-")}-${gen.name.split(" ")[0]}`;
  let file = new URL(`${stem}.json`, import.meta.url);
  for (let k = 2; existsSync(file); k++) file = new URL(`${stem}-${k}.json`, import.meta.url);   // never overwrite a run
  writeFileSync(file, JSON.stringify(run, null, 2) + "\n");
  if (args.includes("--json")) return console.log(JSON.stringify(run, null, 2));

  console.log(`Approach: ${gen.name} · places: ${run.places} · rounds: ${rounds} · persona model ${PERSONA_MODEL}\n`);
  // Metrics as rows; one column per test case, then the M3 cases, the held-out cases and everything.
  const columns: [string, Counts][] = results.map(r => [CASE_OF[r.scenario] ?? r.scenario, countsOf(r)]);
  for (const g of GROUPS) {
    const rows = results.filter(r => g.has(r.scenario)).map(countsOf);
    if (rows.length) columns.push([g.label, addCounts(rows)]);
  }
  console.log(`| Measure | ${columns.map(c => c[0]).join(" | ")} |`);
  console.log(`|---|${columns.map(() => "---").join("|")}|`);
  let group = "";
  for (const m of METRICS) {
    if (m.group !== group) console.log(`| **${(group = m.group)}** |${columns.map(() => " ").join("|")}|`);
    console.log(`| ${m.label} | ${columns.map(c => fmt(m.kind, m.of(c[1]))).join(" | ")} |`);
  }
  const noCost = results.flatMap(r => r.decisions).reduce((n, d) => n + ((d.cost as { callsWithoutCost?: number })?.callsWithoutCost ?? 0), 0);
  if (noCost) console.log(`\nNote: ${noCost} LLM call(s) returned no cost: US$ is a lower bound.`);

  console.log("\nErrors caught or found, by kind:");
  for (const r of results) {
    const a = r.report.aiErrors;
    console.log(`  ${r.case}: AI check ${a.caughtByAiCheck.total}${a.caughtByAiCheck.total ? ` (${breakdown(a.caughtByAiCheck.byKind)})` : ""}` +
      ` · Role 4 filter ${a.caughtByRole4.total}${a.caughtByRole4.total ? ` (${breakdown(a.caughtByRole4.byCode)})` : ""}` +
      ` · duplicate routes ${a.duplicateRoutes}` +
      ` · not doable shown ${r.feasibility.infeasibleShown}${r.feasibility.infeasibleShown ? ` (${breakdown(r.feasibility.byCode)})` : ""}`);
  }
  for (const r of results) {
    console.log(`\n${r.case} · ${r.scenario}`);
    for (const d of r.decisions) {
      if (d.error) { console.log(`  ${d.slot}: ${d.expectedNoOption ? "NO OPTION (expected: nothing is feasible)" : "ERROR"} ${d.error}`); continue; }
      const f = d.fairness as { byMember: Record<string, string> } | null;
      console.log(`  ${d.slot}: ${(d.options as string[]).join(" | ")}`);
      console.log(`    -> ${d.winner ?? d.outcome} (${d.resolvedBy ?? "-"}) · credits ${Object.entries(d.credits as object).map(([k, v]) => `${k} ${v}`).join(", ")}` +
        (f ? `\n    true satisfaction: ${Object.entries(f.byMember).map(([k, v]) => `${k} ${v}`).join(", ")}` : "") +
        (d.fairnessNote ? `\n    fairness note: "${d.fairnessNote}"` : ""));
    }
    for (const x of r.feasibility.examples) console.log(`  not doable: "${x.title}" (${x.slot}): ${x.codes.join(", ")}`);
  }
  console.log(`\nSaved: ${file.pathname}`);
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
