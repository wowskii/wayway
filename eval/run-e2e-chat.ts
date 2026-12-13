// End-to-end technical evaluation with simulated natural-language private chats (separate from eval/run-ai.ts
// so Henry's evalVersion=3 results in eval/results/ remain completely untouched).
//
// Round 1 -> Persona Human Simulator (UNBILLED, excluded from cost & latency) writes a natural 1-on-1 private
// message per member based on their ground-truth persona ratings ->
//   * wayway-ai:     each member's message goes to real extractPreferences() (Haiku, billed) -> updates member
//                    statements & extracted reactions (simulating DB write) -> reviseOptions() (Sonnet) reads DB state
//   * BaselineAI:    each member's message + current main context goes to privateChat() (Sonnet, billed) ->
//                    merged back into main context (hidden from users) -> revise() (Sonnet)
// -> Privacy-isolated public message() / writeMessage() -> Final vote (voting.ts) -> Metrics + per-reply latency!
//
// Usage:
//   npm run eval:e2e -- --scenario scenario2_conflict                                   (real wayway-ai on T1)
//   npm run eval:e2e -- --generator eval/baselines/BaselineAI.ts --scenario scenario2_conflict
//   npm run eval:e2e                                                                    (real wayway-ai, T1-T9)
//   npm run eval:e2e -- --generator eval/baselines/BaselineAI.ts                        (BaselineAI, T1-T9)
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ChatMessage, MemberProfile, Option, OptionSet, PrivateMessage, SatisfactionLevel, Spot, TimeSlot } from "@/contracts/contract";
import { spotsForCity, withCityDefaults } from "@/lib/cities";
import { filterSpotsForTrip } from "@/lib/logic/constraints";
import { EVIDENCE, SPOTS_BY_ID, SPOT_INDEX } from "@/lib/logic/dataset";
import { buildOptions, pickCandidateId, type CandidateLike } from "@/lib/logic/options";
import { advancePoll, castVote, startPoll } from "@/lib/logic/voting";
import { itineraryFromOption, spentFromItinerary } from "@/lib/logic/itinerary";
import { itinerarySpotIds, spotsAvoidingTaken } from "@/lib/chatbox-rounds/taken-spots";
import { PERSONA_MODEL, evaluateRun, personaRating, publicCardText, type Observation, type Persona } from "@/lib/logic/evaluation";
import { rankOf, type Balances } from "@/lib/logic/metrics";
import { CASE_OF, EVAL_VERSION, GROUPS, METRICS, addCounts, breakdown, byCase, countsOf, fmt, type Counts } from "./summary";
import { feasibilityIssues, type FeasibilityCode } from "./feasibility";
import { installMeter, meter, overLimit, since, type Usage } from "./cost";
import { templateMessage, type Generated, type Generator, type Reaction, type Trip } from "./generator";
import type { PrivateChatGenerator } from "./baselines/BaselineAI";
import { withReactions } from "../wayway-ai/lib/ai/options";

// Capture raw fetch BEFORE installMeter() so the Persona Human Simulator is NEVER billed to either approach.
const RAW_FETCH = globalThis.fetch;
const SIMULATOR_MODEL = "anthropic/claude-haiku-5.5";

const routeKey = (o: Pick<Option, "spots" | "branches">) => JSON.stringify(o.branches?.length ? o.branches.map((b) => b.spots) : o.spots);

type Scenario = {
  id: string;
  description: string;
  expected: string[];
  trip: Trip;
  canaries: string[];
  personas: (Persona & { vague?: boolean })[];
  slots: { slot: TimeSlot; chat: ChatMessage[]; feasible?: boolean }[];
};

type PhaseUsage = { calls: number; inputTokens: number; outputTokens: number; costUsd: number; callsWithoutCost: number; seconds: number };
const emptyPhase = (): PhaseUsage => ({ calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, callsWithoutCost: 0, seconds: 0 });
const addPhase = (acc: PhaseUsage, delta: PhaseUsage) => {
  acc.calls += delta.calls;
  acc.inputTokens += delta.inputTokens;
  acc.outputTokens += delta.outputTokens;
  acc.costUsd += delta.costUsd;
  acc.callsWithoutCost += delta.callsWithoutCost;
  acc.seconds += delta.seconds;
};

interface E2EApproach {
  name: string;
  mode: "wayway-ai" | "baseline";
  places: "all" | "filtered";
  generate: Generator["generate"];
  revise: NonNullable<Generator["revise"]>;
  message: NonNullable<Generator["message"]>;
  recordDecision?(trip: Trip, slot: TimeSlot, chosen: Option): void;
  handlePrivateFeedback(params: {
    trip: Trip;
    slot: TimeSlot;
    member: MemberProfile;
    memberMessage: string;
    memberHistory: PrivateMessage[];
    round: number;
    currentOptions: Option[];
    cityPlaces: Spot[];
    memberNames: Record<string, string>;
  }): Promise<{ reply: string; extractedReactions?: Reaction[]; updatedStatements?: string[]; internalNote?: string }>;
}

// ------------------------------------------------------------------------------------------------
// Persona Human Simulator (UNBILLED via RAW_FETCH, wall-clock excluded from system latency)
// ------------------------------------------------------------------------------------------------
const LEVEL_GUIDE: Record<SatisfactionLevel, string> = {
  must_go: "enthusiastic / really wants this option",
  want_to_go: "likes this option and would be happy with it",
  same: "neutral / fine with it, no strong feeling",
  lean_not_go: "reluctant / rather skip this option",
  definitely_no: "strongly against this option / refuses it",
};

async function simulateMemberPrivateMessage(params: {
  member: MemberProfile;
  persona: Persona & { vague?: boolean };
  options: Option[];
  trueLevels: Map<Option["id"], SatisfactionLevel>;
  trip: Trip;
  placeById: ReadonlyMap<string, Spot>;
}): Promise<string> {
  const { member, options, trueLevels, trip, placeById } = params;
  const spotName = (id: string) => {
    const s = placeById.get(id);
    return s ? `${s.name} (${s.category})` : id;
  };
  const nameOf = new Map(trip.members.map((m) => [m.id, m.name]));
  const optionLines = options.map((o) => {
    const lvl = trueLevels.get(o.id) ?? "same";
    const desc = o.kind === "split" && o.branches?.length
      ? o.branches.map((b) => `[${b.memberIds.map((id) => nameOf.get(id) ?? id).join("+")}]: ${b.spots.map(spotName).join(", ")}`).join(" | ")
      : o.spots.map(spotName).join(", ");
    return `- Option ${o.id} ("${o.title}" — ${desc}): your true feeling = ${LEVEL_GUIDE[lvl]}`;
  }).join("\n");

  const prompt = [
    `You are roleplaying ${member.name}, a traveler chatting privately 1-on-1 with the trip assistant WayWay.`,
    `Your profile: interests=[${member.interests.join(", ") || "none"}], diet=[${member.hard.diet.join(", ") || "none"}], pace=${member.pace}.`,
    member.privateNote ? `Your private concern: "${member.privateNote}"` : "",
    `Round 1 options shown to your group:\n${optionLines}`,
    `Write ONE short, natural private message (1–3 sentences) from ${member.name} to WayWay reacting honestly to EVERY option (${options.map((o) => o.id).join(", ")}).`,
    `Rules: Mention each option letter (${options.map((o) => o.id).join(", ")}) clearly and express your true feeling naturally (never use code words like "want_to_go" or "lean_not_go"). Output ONLY ${member.name}'s message text.`,
  ].filter(Boolean).join("\n\n");

  const res = await RAW_FETCH("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: SIMULATOR_MODEL,
      temperature: 0.3,
      max_tokens: 220,
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`Persona simulator OpenRouter ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const text = (data.choices?.[0]?.message?.content ?? "").trim().replace(/^["']|["']$/g, "");
  if (!text) {
    return options.map((o) => `Option ${o.id}: ${LEVEL_GUIDE[trueLevels.get(o.id) ?? "same"]}`).join("; ");
  }
  return text;
}

// ------------------------------------------------------------------------------------------------
// Approaches: real wayway-ai (with extractPreferences) OR baseline (with privateChat + context merge)
// ------------------------------------------------------------------------------------------------
async function loadWayWayApproach(): Promise<E2EApproach> {
  if (!process.env.OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY is missing (put it in .env.local).");
  const ai = await import("../wayway-ai/lib/ai/index");
  return {
    name: `wayway-ai (${ai.MODELS.reasoning}, prompt ${ai.PROMPT_VERSION})`,
    mode: "wayway-ai",
    places: "filtered",
    async generate(trip, slot, allowedSpots, recentChat) {
      const out = await ai.generateOptions({ trip, slot, allowedSpots, recentChat });
      return { candidates: out.candidates, attempts: out.attempts, rejected: out.rejected };
    },
    async handlePrivateFeedback({ trip, member, memberMessage, memberHistory, round, currentOptions, cityPlaces, memberNames }) {
      const msg: PrivateMessage = {
        id: `sim-${Date.now()}-${member.id.slice(0, 6)}`,
        tripId: trip.id,
        memberId: member.id,
        sender: "member",
        text: memberMessage,
        createdAt: new Date().toISOString(),
        round,
      };
      const out = await ai.extractPreferences({
        member,
        message: msg,
        history: memberHistory,
        round,
        currentOptions,
        spots: cityPlaces,
        memberNames,
        currency: trip.currency,
      });
      const extractedReactions: Reaction[] = (out.preferenceUpdate.reactions ?? []).map((r) => ({
        memberId: member.id,
        optionId: r.optionId,
        level: r.level,
        reason: r.reason,
      }));
      return {
        reply: out.reply,
        extractedReactions,
        updatedStatements: out.preferenceUpdate.statements,
      };
    },
    async revise(trip, slot, allowedSpots, recentChat, previousOptions, candidate, reactions) {
      const out = await ai.reviseOptions({ trip, slot, allowedSpots, recentChat, previousOptions, candidate, reactions, critiques: [] });
      return { candidates: out.candidates, attempts: out.attempts, rejected: out.rejected };
    },
    async message(trip, slot, options, recentChat, favoredMemberName) {
      const out = await ai.writeMessage({
        trip,
        kind: "options_round",
        recentChat,
        favoredMemberName,
        facts: {
          slot: `${slot.label}, ${slot.start}-${slot.end}`,
          options: options.map((o) => ({ id: o.id, title: o.title })),
          hasSplit: options.some((o) => o.kind === "split"),
          deadline: "in 30 minutes",
        },
      });
      return out.text;
    },
  };
}

async function loadBaselineApproach(file: string): Promise<E2EApproach> {
  if (!process.env.OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY is missing (put it in .env.local).");
  const mod = await import(pathToFileURL(resolve(file)).href);
  const gen = (mod.default?.default ?? mod.default ?? mod.generator) as PrivateChatGenerator | undefined;
  if (!gen?.name || typeof gen.generate !== "function" || typeof gen.revise !== "function" || typeof gen.privateChat !== "function") {
    throw new Error(`${file}: must export a PrivateChatGenerator (name, generate, privateChat, revise, message).`);
  }
  return {
    name: gen.name,
    mode: "baseline",
    places: gen.places ?? "all",
    generate: gen.generate.bind(gen),
    revise: gen.revise.bind(gen),
    message: gen.message ? gen.message.bind(gen) : async (_trip, slot, options) => templateMessage(slot, options),
    recordDecision: gen.recordDecision?.bind(gen),
    async handlePrivateFeedback({ trip, slot, member, memberMessage, currentOptions }) {
      const out = await gen.privateChat(trip, slot, member, memberMessage, currentOptions);
      return { reply: out.reply, internalNote: out.internalNote };
    },
  };
}

// ------------------------------------------------------------------------------------------------
// Scenario runner
// ------------------------------------------------------------------------------------------------
async function runScenario(s: Scenario, approach: E2EApproach, rounds: number) {
  const trip: Trip = withCityDefaults(structuredClone(s.trip));
  const members = trip.members;
  const persona = new Map(s.personas.map((p) => [p.memberId, p]));
  const vague = new Set(s.personas.filter((p) => p.vague).map((p) => p.memberId));
  const name = new Map(members.map((m) => [m.id, m.name]));
  const memberNames = Object.fromEntries(members.map((m) => [m.id, m.name]));
  const cityPlaces = spotsForCity(trip.city);
  const placeById = new Map<string, Spot>(cityPlaces.map((p) => [p.id, p]));
  const privateHistories = new Map<string, PrivateMessage[]>(members.map((m) => [m.id, []]));

  let credits: Balances = {};
  const itinerary: ReturnType<typeof itineraryFromOption> = [];
  const optionSets: { id: string; round: number; options: Option[]; carriedOver?: Option["id"][] }[] = [];
  const publicPayloads: unknown[] = [];
  const references: Observation[] = [];
  const finalOptions: Option[] = [];
  const decisions: Record<string, unknown>[] = [];
  let total = 0, invalid = 0;
  const aiRejected: string[] = [];
  const dropped: ReturnType<typeof buildOptions>["dropped"] = [];
  const tally = (g: Generated, built: ReturnType<typeof buildOptions>) => {
    aiRejected.push(...(g.rejected ?? []));
    dropped.push(...built.dropped);
  };
  const feasibility = {
    shown: 0, infeasibleShown: 0, decided: 0, infeasibleDecided: 0,
    byCode: {} as Record<string, number>,
    examples: [] as { slot: string; title: string; codes: FeasibilityCode[] }[],
  };
  const extractionStats = { matched: 0, within1: 0, total: 0 };

  for (const [index, { slot, chat, feasible }] of s.slots.entries()) {
    if (overLimit()) throw new Error(`Cost guard: stopped after ${meter.calls - 1} LLM calls (raise it with --max-calls).`);
    const label = `${slot.label} ${slot.start}-${slot.end}`;
    const expectedNoOption = feasible === false;
    const spent = spentFromItinerary(itinerary, members.map((m) => m.id), SPOTS_BY_ID);
    const allowedRaw = filterSpotsForTrip(cityPlaces, members, { evidence: EVIDENCE, spentByMember: spent }).allowed;
    // WayWay DB behavior: exclude spots already committed to the trip itinerary (falls back if < 3 usable spots remain).
    const allowed = spotsAvoidingTaken(allowedRaw, { itinerary: itinerarySpotIds(itinerary), bySet: new Map() }, slot, trip);
    const places = approach.places === "filtered" ? allowed : cityPlaces;
    const context = { spentByMember: { ...spent } };
    const rate = (o: Option, memberId: string) => personaRating(o, persona.get(memberId)!, members.find((m) => m.id === memberId)!, SPOT_INDEX);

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

    const phasePlanning = emptyPhase();
    const phasePrivate = emptyPhase();
    const phaseMessage = emptyPhase();
    let groupReplies = 0;
    let privateTurns = 0;
    const privateLogs: { round: number; member: string; simulatedMessage: string; aiReply: string; extracted?: Reaction[]; internalNote?: string }[] = [];

    let options: Option[] = [];
    let text = "";
    const announce = async () => {
      audit(options);
      const favored = options[0].fairnessNote ? members.find((m) => options[0].fairnessNote!.startsWith(m.name))?.name : undefined;
      const mStart = { ...meter };
      const mt0 = Date.now();
      text = await approach.message(trip, slot, options, chat, favored);
      addPhase(phaseMessage, since(mStart, mt0));
      groupReplies++;
      publicPayloads.push({ text }, ...options.map(publicCardText));
    };

    const sumCost = (): PhaseUsage => ({
      calls: phasePlanning.calls + phasePrivate.calls + phaseMessage.calls,
      inputTokens: phasePlanning.inputTokens + phasePrivate.inputTokens + phaseMessage.inputTokens,
      outputTokens: phasePlanning.outputTokens + phasePrivate.outputTokens + phaseMessage.outputTokens,
      costUsd: phasePlanning.costUsd + phasePrivate.costUsd + phaseMessage.costUsd,
      callsWithoutCost: phasePlanning.callsWithoutCost + phasePrivate.callsWithoutCost + phaseMessage.callsWithoutCost,
      seconds: phasePlanning.seconds + phasePrivate.seconds + phaseMessage.seconds,
    });

    try {
      // --- Round 1: generate ---
      const pStart = { ...meter };
      const pt0 = Date.now();
      const g = await approach.generate(trip, slot, places, chat, context);
      addPhase(phasePlanning, since(pStart, pt0));
      total += g.attempts;
      invalid += Math.max(0, g.attempts - 1);

      const built = buildOptions(g.candidates, members, SPOT_INDEX, credits, { spentByMember: spent });
      tally(g, built);
      options = built.options;
      let candidateId = built.candidateOptionId;
      const setId = `${s.id}-${index + 1}`;
      optionSets.push({ id: setId, round: 1, options });
      if (options.length) await announce();

      // --- Round 2+: Simulated Private Chats -> extractPreferences (WayWay) / privateChat (Baseline) -> revise ---
      for (let round = 2; round <= rounds && options.length; round++) {
        // Record ground-truth references for Round (round - 1) accuracy scoring.
        const truthByMember = new Map<string, Map<Option["id"], SatisfactionLevel>>();
        for (const m of members) {
          const map = new Map<Option["id"], SatisfactionLevel>();
          for (const o of options) {
            const lvl = rate(o, m.id).level;
            map.set(o.id, lvl);
            references.push({ tripId: trip.id, optionSetId: setId, round: round - 1, attempt: 1, optionId: o.id, memberId: m.id, level: lvl });
          }
          truthByMember.set(m.id, map);
        }

        const extractedAll: Reaction[] = [];
        for (const m of members) {
          // Unbilled persona human simulator generates a natural 1-on-1 private message (excluded from cost & latency).
          const simulatedMessage = await simulateMemberPrivateMessage({
            member: m,
            persona: persona.get(m.id)!,
            options,
            trueLevels: truthByMember.get(m.id)!,
            trip,
            placeById,
          });

          const privStart = { ...meter };
          const privT0 = Date.now();
          const res = await approach.handlePrivateFeedback({
            trip,
            slot,
            member: m,
            memberMessage: simulatedMessage,
            memberHistory: privateHistories.get(m.id) ?? [],
            round: round - 1,
            currentOptions: options,
            cityPlaces,
            memberNames,
          });
          addPhase(phasePrivate, since(privStart, privT0));
          privateTurns++;

          // Append to member's private thread history (used by wayway-ai extractPreferences on later slots).
          const hist = privateHistories.get(m.id)!;
          hist.push(
            { id: `pm-u-${hist.length}`, tripId: trip.id, memberId: m.id, sender: "member", text: simulatedMessage, createdAt: new Date().toISOString(), round: round - 1 },
            { id: `pm-w-${hist.length}`, tripId: trip.id, memberId: m.id, sender: "wayway", text: res.reply, createdAt: new Date().toISOString(), round: round - 1 },
          );

          // WayWay DB simulation: persist updated preferenceStatements & collect extracted reactions.
          if (res.updatedStatements) m.preferenceStatements = res.updatedStatements;
          if (res.extractedReactions?.length) {
            extractedAll.push(...res.extractedReactions);
            const truthMap = truthByMember.get(m.id)!;
            for (const er of res.extractedReactions) {
              const truth = truthMap.get(er.optionId);
              if (!truth) continue;
              const gap = Math.abs(rankOf(er.level) - rankOf(truth));
              extractionStats.total++;
              if (gap === 0) extractionStats.matched++;
              if (gap <= 1) extractionStats.within1++;
            }
          }

          privateLogs.push({
            round: round - 1,
            member: m.name,
            simulatedMessage,
            aiReply: res.reply,
            ...(res.extractedReactions ? { extracted: res.extractedReactions } : {}),
            ...(res.internalNote ? { internalNote: res.internalNote } : {}),
          });
        }

        // WayWay uses extracted reactions from extractPreferences; Baseline uses its merged main context (reactions=[]).
        const reacted = approach.mode === "wayway-ai" ? withReactions(options, extractedAll) : options;
        const candidate = reacted.find((o) => o.id === (pickCandidateId(reacted) ?? candidateId)) ?? reacted[0];

        const rStart = { ...meter };
        const rt0 = Date.now();
        const r = await approach.revise(trip, slot, places, chat, reacted, candidate, approach.mode === "wayway-ai" ? extractedAll : [], context);
        addPhase(phasePlanning, since(rStart, rt0));
        total += r.attempts;
        invalid += Math.max(0, r.attempts - 1);

        const kept = [candidate, ...reacted.filter((o) => o.kind === "best_total" && o.id !== candidate.id)] as CandidateLike[];
        const rebuilt = buildOptions([...kept, ...r.candidates], members, SPOT_INDEX, credits, { spentByMember: spent });
        tally(r, rebuilt);
        options = rebuilt.options;
        candidateId = rebuilt.candidateOptionId;
        const keptKeys = new Set(kept.map(routeKey));
        optionSets.push({ id: setId, round, options, carriedOver: options.filter((o) => keptKeys.has(routeKey(o))).map((o) => o.id) });
        if (options.length) await announce();
      }
    } catch (error) {
      if (overLimit()) throw new Error(`Cost guard: stopped after ${meter.calls - 1} LLM calls (raise it with --max-calls).`);
      decisions.push({
        slot: label, error: (error as Error).message, expectedNoOption,
        cost: sumCost(), phases: { planning: phasePlanning, privateChat: phasePrivate, publicMessage: phaseMessage },
        groupReplies, privateTurns, privateChats: privateLogs,
      });
      continue;
    }

    const cost = sumCost();
    if (!options.length) {
      decisions.push({
        slot: label, error: "no valid option after the hard filter", expectedNoOption,
        cost, phases: { planning: phasePlanning, privateChat: phasePrivate, publicMessage: phaseMessage },
        groupReplies, privateTurns, privateChats: privateLogs,
      });
      continue;
    }

    const finalRound = optionSets.at(-1)!.round;
    const setId = optionSets.at(-1)!.id;
    for (const o of options) {
      for (const m of members) {
        references.push({ tripId: trip.id, optionSetId: setId, round: finalRound, attempt: 1, optionId: o.id, memberId: m.id, level: rate(o, m.id).level });
      }
    }

    // Final vote by personas (pure code via voting.ts, identical for every approach).
    const start = Date.parse(`${trip.startDate}T00:00:00Z`) + (slot.day - 1) * 86_400_000;
    const deadline = start + 3_600_000 * 2;
    const set: OptionSet = {
      id: setId, tripId: trip.id, slot, round: finalRound, options,
      candidateOptionId: pickCandidateId(options) ?? "A",
      status: "voting", roundDeadline: new Date(deadline).toISOString(), voteDeadline: new Date(deadline).toISOString(),
    };
    const guard = { members, spots: SPOT_INDEX, spentByMember: spent };
    let poll = startPoll(set, guard, trip.timezone, credits);
    for (const m of members) {
      if (persona.get(m.id)!.abstains) continue;
      for (const o of options) {
        const r = rate(o, m.id);
        const ballot = {
          optionSetId: set.id, optionId: o.id, memberId: m.id, level: r.level,
          ...(o.kind === "split" && o.branches!.some((b) => b.memberIds.includes(m.id)) ? { acceptsSplit: r.acceptsSplit ?? false } : {}),
        };
        let cast = castVote(poll, ballot, 1, deadline - 60_000);
        if (cast.error === "definitely_no_limit") cast = castVote(poll, { ...ballot, level: "lean_not_go" }, 1, deadline - 60_000);
        poll = cast.poll;
      }
    }
    let now = deadline;
    for (let i = 0; i < 4 && poll.outcome === "open"; i++) {
      poll = advancePoll(poll, now, guard);
      now = poll.deadline;
      if (poll.outcome === "open" && poll.optionSet.voteAttempt === 2 && !poll.optionSet.voterIds?.length) {
        for (const v of poll.votes.filter((v) => v.attempt === 1)) poll = castVote(poll, v, 2, now - 60_000).poll;
      }
    }
    const before = credits;
    let fairness: { min: number; mean: number; unhappy: number; byMember: Record<string, SatisfactionLevel> } | null = null;
    if (poll.decision) {
      credits = poll.credits;
      const chosen = options.find((o) => o.id === poll.decision!.chosenOptionId)!;
      finalOptions.push(chosen);
      itinerary.push(...itineraryFromOption(chosen, slot, SPOTS_BY_ID));
      approach.recordDecision?.(trip, slot, chosen);
      feasibility.decided++;
      if (feasibilityIssues(chosen, trip, slot, placeById).length) feasibility.infeasibleDecided++;
      const levels = members.map((m) => rate(chosen, m.id).level);
      const ranks = levels.map(rankOf);
      fairness = {
        min: Math.min(...ranks),
        mean: ranks.reduce((a, b) => a + b, 0) / ranks.length,
        unhappy: ranks.filter((x) => x < 2).length,
        byMember: Object.fromEntries(members.map((m, k) => [m.name, levels[k]])),
      };
    }

    decisions.push({
      slot: label,
      options: options.map((o) => `${o.id}:${o.kind}:${o.title}`),
      outcome: poll.outcome,
      winner: poll.decision?.chosenOptionId ?? null,
      resolvedBy: poll.decision?.resolvedBy ?? null,
      fairnessNote: options[0].fairnessNote ?? null,
      fairness,
      cost,
      phases: { planning: phasePlanning, privateChat: phasePrivate, publicMessage: phaseMessage },
      groupReplies,
      privateTurns,
      avgSecPerGroupReply: groupReplies ? (phasePlanning.seconds + phaseMessage.seconds) / groupReplies : null,
      avgSecPerPrivateReply: privateTurns ? phasePrivate.seconds / privateTurns : null,
      credits: Object.fromEntries(members.map((m) => [m.name, `${before[m.id] ?? 0}→${credits[m.id] ?? 0}`])),
      message: text,
      privateChats: privateLogs,
    });
  }

  const decided = decisions.flatMap((d) => (d.fairness ? [d.fairness as { byMember: Record<string, SatisfactionLevel> }] : []));
  const memberAverage = Object.fromEntries(members.map((m) => [
    m.name,
    decided.reduce((sum, f) => sum + rankOf(f.byMember[m.name]), 0) / Math.max(1, decided.length),
  ]));
  const tripFairness = decided.length >= 2
    ? { decisions: decided.length, memberAverage, gap: Math.max(...Object.values(memberAverage)) - Math.min(...Object.values(memberAverage)) }
    : null;

  const run = {
    trip: s.trip, optionSets, publicPayloads, finalOptions, invalidResponses: invalid, totalResponses: total,
    extraCanaries: s.canaries, aiRejected, dropped,
  };
  const report = evaluateRun({ ...run, references: references.filter((r) => !vague.has(r.memberId)) }, SPOT_INDEX);
  const vagueAccuracy = vague.size
    ? evaluateRun({ ...run, references: references.filter((r) => vague.has(r.memberId)) }, SPOT_INDEX).estimateAccuracy
    : null;

  return {
    scenario: s.id,
    case: CASE_OF[s.id] ?? s.id,
    description: s.description,
    expected: s.expected,
    report,
    feasibility,
    tripFairness,
    vagueAccuracy,
    extractionStats: extractionStats.total ? extractionStats : null,
    aiRejected,
    decisions,
    publicTexts: publicPayloads,
    itinerary: itinerary.map((i) => ({ ...i, branches: i.branches?.map((b) => ({ members: b.memberIds.map((id) => name.get(id)), spots: b.spots })) })),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const value = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const rounds = Number(value("--rounds") ?? 2);
  const maxCalls = Number(value("--max-calls") ?? 200);
  const approach = value("--generator")
    ? await loadBaselineApproach(value("--generator")!)
    : await loadWayWayApproach();

  installMeter(maxCalls);
  const folder = new URL("./scenarios/personas/", import.meta.url);
  const scenarios: Scenario[] = readdirSync(folder).filter((f) => f.endsWith(".json")).sort()
    .map((f) => JSON.parse(readFileSync(new URL(f, folder), "utf8")))
    .filter((s) => !value("--scenario") || s.id === value("--scenario"))
    .sort((a, b) => byCase(a.id, b.id));

  const results = [];
  for (const s of scenarios) results.push(await runScenario(s, approach, rounds));

  const run = {
    evalVersion: EVAL_VERSION,
    e2ePrivateChat: true,
    simulatorModel: SIMULATOR_MODEL,
    generator: approach.name,
    places: approach.places,
    rounds,
    personaModel: PERSONA_MODEL,
    date: new Date().toISOString(),
    results,
  };
  mkdirSync(new URL("./results-e2e/", import.meta.url), { recursive: true });
  const stem = `./results-e2e/${run.date.slice(0, 19).replace(/[:T]/g, "-")}-${approach.name.split(" ")[0]}`;
  let file = new URL(`${stem}.json`, import.meta.url);
  for (let k = 2; existsSync(file); k++) file = new URL(`${stem}-${k}.json`, import.meta.url);
  writeFileSync(file, JSON.stringify(run, null, 2) + "\n");
  if (args.includes("--json")) return console.log(JSON.stringify(run, null, 2));

  console.log(`E2E Approach: ${approach.name} · places: ${run.places} · rounds: ${rounds} · simulator (unbilled): ${SIMULATOR_MODEL}\n`);
  const columns: [string, Counts][] = results.map((r) => [CASE_OF[r.scenario] ?? r.scenario, countsOf(r)]);
  for (const g of GROUPS) {
    const rows = results.filter((r) => g.has(r.scenario)).map(countsOf);
    if (rows.length) columns.push([g.label, addCounts(rows)]);
  }
  console.log(`| Measure | ${columns.map((c) => c[0]).join(" | ")} |`);
  console.log(`|---|${columns.map(() => "---").join("|")}|`);
  let group = "";
  for (const m of METRICS) {
    if (m.group !== group) console.log(`| **${(group = m.group)}** |${columns.map(() => " ").join("|")}|`);
    console.log(`| ${m.label} | ${columns.map((c) => fmt(m.kind, m.of(c[1]))).join(" | ")} |`);
  }

  // Extra per-reply latency & phase breakdown table (excluding unbilled human simulator).
  console.log("\nPer-reply latency & phase breakdown (system only; persona simulator excluded):");
  console.log("| Case | Avg sec / group reply | Avg sec / private reply | Planning (calls / tok / US$) | Private chat (calls / tok / US$) | Public msg (calls / tok / US$) |");
  console.log("|---|---:|---:|---|---|---|");
  const allP = emptyPhase(), allPr = emptyPhase(), allM = emptyPhase();
  let allGR = 0, allPT = 0;
  for (const r of results) {
    const p = emptyPhase(), pr = emptyPhase(), m = emptyPhase();
    let gr = 0, pt = 0;
    for (const d of r.decisions as { phases?: { planning: PhaseUsage; privateChat: PhaseUsage; publicMessage: PhaseUsage }; groupReplies?: number; privateTurns?: number }[]) {
      if (d.phases) { addPhase(p, d.phases.planning); addPhase(pr, d.phases.privateChat); addPhase(m, d.phases.publicMessage); }
      gr += d.groupReplies ?? 0;
      pt += d.privateTurns ?? 0;
    }
    addPhase(allP, p); addPhase(allPr, pr); addPhase(allM, m);
    allGR += gr; allPT += pt;
    const gAvg = gr ? `${((p.seconds + m.seconds) / gr).toFixed(1)} s` : "n/a";
    const prAvg = pt ? `${(pr.seconds / pt).toFixed(1)} s` : "n/a";
    const fPhase = (x: PhaseUsage) => `${x.calls} / ${x.inputTokens + x.outputTokens} / $${x.costUsd.toFixed(3)}`;
    console.log(`| ${r.case} | ${gAvg} | ${prAvg} | ${fPhase(p)} | ${fPhase(pr)} | ${fPhase(m)} |`);
  }
  const fPhase = (x: PhaseUsage) => `${x.calls} / ${x.inputTokens + x.outputTokens} / $${x.costUsd.toFixed(3)}`;
  console.log(`| **ALL** | ${allGR ? `${((allP.seconds + allM.seconds) / allGR).toFixed(1)} s` : "n/a"} | ${allPT ? `${(allPr.seconds / allPT).toFixed(1)} s` : "n/a"} | ${fPhase(allP)} | ${fPhase(allPr)} | ${fPhase(allM)} |`);

  const ext = results.reduce((a, r) => ({
    matched: a.matched + (r.extractionStats?.matched ?? 0),
    within1: a.within1 + (r.extractionStats?.within1 ?? 0),
    total: a.total + (r.extractionStats?.total ?? 0),
  }), { matched: 0, within1: 0, total: 0 });
  if (ext.total) {
    console.log(`\nextractPreferences accuracy (from simulated private chat vs persona truth): exact ${Math.round((ext.matched / ext.total) * 100)}% (${ext.matched}/${ext.total}), within ±1 ${Math.round((ext.within1 / ext.total) * 100)}%`);
  }

  console.log("\nErrors caught or found, by kind:");
  for (const r of results) {
    const a = r.report.aiErrors;
    console.log(`  ${r.case}: AI check ${a.caughtByAiCheck.total}${a.caughtByAiCheck.total ? ` (${breakdown(a.caughtByAiCheck.byKind)})` : ""}` +
      ` · Role 4 filter ${a.caughtByRole4.total}${a.caughtByRole4.total ? ` (${breakdown(a.caughtByRole4.byCode)})` : ""}` +
      ` · duplicate routes ${a.duplicateRoutes}` +
      ` · not doable shown ${r.feasibility.infeasibleShown}${r.feasibility.infeasibleShown ? ` (${breakdown(r.feasibility.byCode)})` : ""}`);
  }
  console.log(`\nSaved: ${file.pathname}`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
