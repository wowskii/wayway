// TEMPLATE for a baseline: copy it to eval/baselines/<your-name>.ts and fill in the two TODOs (model, prompt).
// Only the plumbing is here (calling the model, turning its JSON into candidates); the baseline itself is yours.
// Read eval/baselines/README.md first. Try it on one case and one round before a full run:
//   npm run eval:ai -- --generator eval/baselines/<your-name>.ts --scenario scenario2_conflict --rounds 1
import type { CandidateLike, ChatMessage, Generator, Option, Reaction, SatisfactionLevel, Spot, TimeSlot, Trip } from "../generator";

const MODEL = "anthropic/claude-sonnet-5.5";   // TODO: the model of the baseline (ours uses this one for options)

/** TODO: the baseline's prompt. Use only these arguments: never the personas (they are the answer key). */
function prompt(trip: Trip, slot: TimeSlot, places: Spot[], chat: ChatMessage[], spentByMember: Record<string, number>,
  feedback?: { previous: Option[]; reactions: Reaction[] }): string {
  void trip; void slot; void places; void chat; void spentByMember; void feedback;
  throw new Error("TODO: write the baseline prompt (it must ask for the JSON shape described in toCandidates below).");
}

// ---------- Plumbing: no need to change below ----------
const LEVELS: readonly SatisfactionLevel[] = ["must_go", "want_to_go", "same", "lean_not_go", "definitely_no"];

/** One model call through OpenRouter with fetch, so eval/run-ai.ts measures its tokens and US$ cost. */
async function ask(text: string): Promise<unknown> {
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: MODEL, messages: [{ role: "user", content: text }] }),
  });
  if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${await res.text()}`);
  const data = await res.json() as { choices?: { message?: { content?: string } }[] };
  const content = data.choices?.[0]?.message?.content ?? "";
  const json = content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1);   // tolerate text around the JSON
  return JSON.parse(json);
}

/**
 * Expected answer (member NAMES, place IDS):
 * { "options": [ { "title": "...", "spots": ["tnm", "ameyoko"],
 *                  "scores": { "Mia": "want_to_go", "Tom": "same", ... },   one level per member
 *                  "explanation": "one sentence on the trade-off" } ] }
 * A split instead of "spots": "branches": [ { "members": ["Mia", "Sarah"], "spots": ["tnm"] }, { ... } ],
 *                             "rendezvous": { "place": "ueno_park", "time": "16:30" }
 * Malformed options are skipped (no retry: retries and checks belong to our approach, not to a plain baseline).
 */
function toCandidates(answer: unknown, trip: Trip): CandidateLike[] {
  const idOf = new Map(trip.members.map(m => [m.name.toLowerCase(), m.id]));
  const options = (answer as { options?: unknown[] })?.options ?? [];
  const out: CandidateLike[] = [];
  for (const raw of options) {
    const o = raw as { title?: string; spots?: string[]; scores?: Record<string, string>; explanation?: string;
      branches?: { members?: string[]; spots?: string[] }[]; rendezvous?: { place?: string; time?: string } };
    const scores = trip.members.map(m => ({ memberId: m.id, level: o.scores?.[m.name] as SatisfactionLevel,
      source: "ai_estimate" as const, reason: "" }));
    if (!o.title || scores.some(s => !LEVELS.includes(s.level))) continue;
    const branches = o.branches?.map(b => ({ memberIds: (b.members ?? []).map(n => idOf.get(n.toLowerCase()) ?? n), spots: b.spots ?? [] }));
    out.push({
      title: o.title, spots: branches?.length ? [] : o.spots ?? [], scores, explanation: o.explanation ?? "", assumptions: [],
      ...(branches?.length && o.rendezvous?.place && o.rendezvous.time
        ? { branches, rendezvous: { spotId: o.rendezvous.place, time: o.rendezvous.time } } : {}),
    });
  }
  return out;
}

const baseline: Generator = {
  name: `direct-prompt (${MODEL})`,   // TODO: a name for the report
  places: "all",                     // every place of the city; "filtered" = after our hard filter (README)
  async generate(trip, slot, places, chat, context) {
    return { candidates: toCandidates(await ask(prompt(trip, slot, places, chat, context.spentByMember)), trip), attempts: 1 };
  },
  async revise(trip, slot, places, chat, previous, _candidate, reactions, context) {
    const text = prompt(trip, slot, places, chat, context.spentByMember, { previous, reactions });
    return { candidates: toCandidates(await ask(text), trip), attempts: 1 };
  },
  // message: left out = a fixed template ("Here are 2 options for ...: A) ..., B) ...").
};

export default baseline;
