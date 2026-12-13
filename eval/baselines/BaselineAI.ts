// BaselineAI (Section 2.2): pure interactive chat agent with basic public and private chat functions,
// no structured database (rolling context only), and no pre-filter or validation retries.
//
// Key architectural contrast vs. real wayway-ai:
// - No database / no preference extraction DB: all trip history, proposals, and merged private chats stay
//   in one rolling main LLM context (`mainHistory`).
// - `places: "all"`: receives the whole city's places with no hard pre-filter or 40-spot selector.
// - No feasibility validator or retry loop (`attempts: 1`).
// - Privacy isolation for public replies: `message()` is a separate, stateless call (Haiku 5.5, matching
//   wayway-ai's writeMessage) that ONLY receives public card facts and public group chat — never `mainHistory`
//   or private member fields.
// - Private chat (used by eval/run-e2e-chat.ts): each member's private chat sends `[...mainHistory, privateMsg]`
//   to the main model (Sonnet 5.5); once all members finish, those takeaways are merged back into `mainHistory`
//   (hidden from group users) before Round 2 `revise()`.
//
// Compatible with BOTH:
//   npm run eval:ai -- --generator eval/baselines/BaselineAI.ts        (standard eval/run-ai.ts)
//   npm run eval:e2e -- --generator eval/baselines/BaselineAI.ts
import {
  templateMessage,
  type CandidateLike,
  type ChatMessage,
  type Generator,
  type Option,
  type Reaction,
  type SatisfactionLevel,
  type Spot,
  type TimeSlot,
  type Trip,
} from "../generator";
import type { MemberProfile } from "@/contracts/contract";

const MAIN_MODEL = "anthropic/claude-sonnet-5.5";
const MESSAGE_MODEL = "anthropic/claude-haiku-5.5";
const LEVELS: readonly SatisfactionLevel[] = ["must_go", "want_to_go", "same", "lean_not_go", "definitely_no"];

type Msg = { role: "system" | "user" | "assistant"; content: string };
type PrivateNote = { memberName: string; memberMessage: string; reply: string; internalNote: string };

export interface PrivateChatGenerator extends Generator {
  /** Process one member's private chat using main context + private message; merged back into main context before revise(). */
  privateChat(
    trip: Trip,
    slot: TimeSlot,
    member: MemberProfile,
    memberMessage: string,
    currentOptions: Option[],
  ): Promise<{ reply: string; internalNote: string }>;
  /** Record the group's finalized itinerary decision into the rolling chat context (no external DB). */
  recordDecision?(trip: Trip, slot: TimeSlot, chosen: Option): void;
}

const PLANNER_SYSTEM = `You are @WayWay, a general-purpose AI assistant inside a multi-person group travel chat.
Members chat among themselves and mention @WayWay whenever they want itinerary suggestions.

When asked for options:
- Suggest 2–3 practical options for the requested time slot using ONLY place IDs from the provided place list (if nothing fits everyone's hard requirements, return an empty options array).
- Respect everyone's preferences, dietary needs, allergies, budgets, opening hours, and the slot's start/end time.
- If members' preferences strongly conflict, you may include a split option with two sub-groups ("branches") and a meeting point ("rendezvous").
- Keep all private member information strictly confidential: never mention private notes, budgets, allergies, or "[private]" statements in option titles or explanations.
- Conflict resolution (recency wins): if newer messages or merged private takeaways contradict earlier preferences, constraints, or proposals, always treat the later (most recent) information as authoritative.
- Estimate each member's satisfaction level for every option using one of: "must_go", "want_to_go", "same", "lean_not_go", "definitely_no".

Respond ONLY with a single JSON object in this exact shape:
{
  "options": [
    {
      "title": "Short option title",
      "spots": ["place_id_1", "place_id_2"],
      "scores": { "MemberName": "want_to_go" },
      "explanation": "One sentence explaining the option and trade-off."
    }
  ]
}
For a split option, omit "spots" (or leave it empty) and provide:
  "branches": [ { "members": ["Name1", "Name2"], "spots": ["place_id"] }, { "members": ["Name3", "Name4"], "spots": ["place_id"] } ],
  "rendezvous": { "place": "meeting_place_id", "time": "HH:MM" }`;

const PUBLIC_MESSAGE_SYSTEM = `You are @WayWay, a friendly AI assistant posting a short update to a group travel chat.
Write 2 to 4 natural sentences introducing the proposed option cards for this time slot based ONLY on the public card titles, explanations, and public group chat provided.
Stay neutral and concise. Output plain text only (no JSON, no markdown code blocks).`;

// Rolling main context kept purely in memory per trip (no external DB).
let activeTripId: string | null = null;
let mainHistory: Msg[] = [];
let pendingPrivateNotes: PrivateNote[] = [];
let pendingDecisionNotes: string[] = [];

function slotDateInfo(trip: Trip, day: number): string {
  const ms = Date.parse(`${trip.startDate}T00:00:00Z`) + (day - 1) * 86_400_000;
  const d = new Date(ms);
  const iso = d.toISOString().slice(0, 10);
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()];
  return `Day ${day} (${iso}, ${weekday})`;
}

function formatMembers(trip: Trip): string {
  const currency = trip.currency ?? "JPY";
  return trip.members.map((m) => {
    const publicStmts = m.preferenceStatements.filter((s) => !s.startsWith("[private] "));
    const privateStmts = m.preferenceStatements.filter((s) => s.startsWith("[private] "));
    const lines = [
      `- ${m.name}:`,
      `  Public: diet=[${m.hard.diet.join(", ") || "none"}], interests=[${m.interests.join(", ") || "none"}], pace=${m.pace}, sleep=${m.sleep}`,
    ];
    if (publicStmts.length) lines.push(`  Public notes: ${publicStmts.join("; ")}`);
    const priv: string[] = [];
    if (m.hard.allergies.length) priv.push(`allergies=[${m.hard.allergies.join(", ")}]`);
    if (m.hard.maxBudget > 0) priv.push(`trip maxBudget=${m.hard.maxBudget} ${currency}`);
    if (m.privateNote) priv.push(`note="${m.privateNote}"`);
    if (privateStmts.length) priv.push(`statements=${privateStmts.join("; ")}`);
    if (priv.length) lines.push(`  Private (DO NOT reveal to group): ${priv.join(" | ")}`);
    return lines.join("\n");
  }).join("\n");
}

function formatPlaces(places: Spot[], currency: string): string {
  return places.map((p) => {
    const byDay = p.openHoursByDay && Object.keys(p.openHoursByDay).length
      ? ` byDay:{${Object.entries(p.openHoursByDay).map(([k, v]) => `${k}=${v}`).join(",")}}`
      : "";
    const diet = p.dietTags.length ? ` diet:[${p.dietTags.join(",")}]` : "";
    return `${p.id} | ${p.name} | ${p.category} | ${p.price} ${currency} | ${p.durationMin}m | hours:${p.openHours}${byDay} | ${p.area}${diet}`;
  }).join("\n");
}

function formatChat(chat: ChatMessage[], trip: Trip): string {
  const nameOf = new Map(trip.members.map((m) => [m.id, m.name]));
  return chat.map((c) => `[${nameOf.get(c.senderId) ?? c.senderId}]: ${c.text}`).join("\n");
}

function formatSpent(spentByMember: Record<string, number>, trip: Trip): string {
  const currency = trip.currency ?? "JPY";
  const entries = trip.members
    .map((m) => [m.name, spentByMember[m.id] ?? 0] as const)
    .filter(([, amt]) => amt > 0);
  if (!entries.length) return "";
  return `Spent so far on earlier stops: ${entries.map(([n, a]) => `${n} ${a} ${currency}`).join(", ")}.`;
}

function formatOptionList(options: Option[], trip: Trip): string {
  const nameOf = new Map(trip.members.map((m) => [m.id, m.name]));
  return options.map((o) => {
    const route = o.kind === "split" && o.branches?.length
      ? `split(${o.branches.map((b) => `[${b.memberIds.map((id) => nameOf.get(id) ?? id).join("+")}]: ${b.spots.join(" -> ")}`).join(" / ")}; meet @ ${o.rendezvous?.spotId} ${o.rendezvous?.time})`
      : o.spots.join(" -> ");
    return `- Option ${o.id} "${o.title}" (${route}): ${o.explanation}`;
  }).join("\n");
}

function formatReactions(previous: Option[], reactions: Reaction[], trip: Trip): string {
  const nameOf = new Map(trip.members.map((m) => [m.id, m.name]));
  return previous.map((o) => {
    const route = o.kind === "split" && o.branches?.length
      ? `split(${o.branches.map((b) => `[${b.memberIds.map((id) => nameOf.get(id) ?? id).join("+")}]: ${b.spots.join(" -> ")}`).join(" / ")}; meet @ ${o.rendezvous?.spotId} ${o.rendezvous?.time})`
      : o.spots.join(" -> ");
    const fb = reactions
      .filter((r) => r.optionId === o.id)
      .map((r) => `${nameOf.get(r.memberId) ?? r.memberId}=${r.level}`)
      .join(", ");
    return `- Option ${o.id} "${o.title}" (${route})\n  Private reactions: ${fb}`;
  }).join("\n");
}

/** One OpenRouter chat-completions call via fetch so eval/cost.ts measures tokens & US$ cost. */
async function callModel(model: string, messages: Msg[]): Promise<string> {
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ model, messages }),
  });
  if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return data.choices?.[0]?.message?.content ?? "";
}

function parseJsonObject(raw: string): unknown {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`Model did not return JSON: ${raw.slice(0, 120)}`);
  }
  return JSON.parse(raw.slice(start, end + 1));
}

function toCandidates(answer: unknown, trip: Trip): CandidateLike[] {
  const idOf = new Map(trip.members.map((m) => [m.name.toLowerCase(), m.id]));
  const options = (answer as { options?: unknown[] })?.options ?? [];
  const out: CandidateLike[] = [];
  for (const raw of options) {
    const o = raw as {
      title?: string;
      spots?: string[];
      scores?: Record<string, string>;
      explanation?: string;
      branches?: { members?: string[]; spots?: string[] }[];
      rendezvous?: { place?: string; spotId?: string; time?: string };
    };
    const scoreByKey = new Map(Object.entries(o.scores ?? {}).map(([k, v]) => [k.toLowerCase(), v] as const));
    const scores = trip.members.map((m) => {
      const level = (o.scores?.[m.name] ?? scoreByKey.get(m.name.toLowerCase()) ?? scoreByKey.get(m.id.toLowerCase())) as SatisfactionLevel;
      return { memberId: m.id, level, source: "ai_estimate" as const, reason: "" };
    });
    if (!o.title || scores.some((s) => !LEVELS.includes(s.level))) continue;
    const branches = o.branches?.map((b) => ({
      memberIds: (b.members ?? []).map((n) => idOf.get(n.toLowerCase()) ?? n),
      spots: b.spots ?? [],
    }));
    const rvSpot = o.rendezvous?.place ?? o.rendezvous?.spotId;
    out.push({
      title: o.title,
      spots: branches?.length ? [] : o.spots ?? [],
      scores,
      explanation: o.explanation ?? "",
      assumptions: [],
      ...(branches?.length && rvSpot && o.rendezvous?.time
        ? { branches, rendezvous: { spotId: rvSpot, time: o.rendezvous.time } }
        : {}),
    });
  }
  return out;
}

const baselineAI: PrivateChatGenerator = {
  name: `BaselineAI (${MAIN_MODEL})`,
  places: "all",

  async generate(trip, slot, places, chat, context) {
    const mentioned = chat.some((m) => /@wayway\b/i.test(m.text));
    if (!mentioned) return { candidates: [], attempts: 0 };

    const currency = trip.currency ?? "JPY";
    const isNewTrip = activeTripId !== trip.id;
    if (isNewTrip) {
      activeTripId = trip.id;
      mainHistory = [{ role: "system", content: PLANNER_SYSTEM }];
      pendingDecisionNotes = [];
    }
    pendingPrivateNotes = [];

    const parts: string[] = [];
    if (isNewTrip) {
      parts.push(
        `Trip: ${trip.name} in ${trip.city} (${trip.startDate} to ${trip.endDate}, currency: ${currency}, goal: ${trip.goal})`,
        `Members:\n${formatMembers(trip)}`,
        `Available places in ${trip.city} (${places.length} total):\n${formatPlaces(places, currency)}`,
      );
    }
    if (pendingDecisionNotes.length) {
      parts.push(`Confirmed itinerary decisions from earlier slots:\n${pendingDecisionNotes.join("\n")}`);
      pendingDecisionNotes = [];
    }
    const spentLine = formatSpent(context.spentByMember, trip);
    parts.push(
      `Current time slot: ${slotDateInfo(trip, slot.day)}, ${slot.start}–${slot.end}, label: "${slot.label}"`,
      ...(spentLine ? [spentLine] : []),
      `Group chat messages:\n${formatChat(chat, trip)}`,
      `Someone mentioned @WayWay. Propose options in the required JSON format.`,
    );

    const userMsg: Msg = { role: "user", content: parts.join("\n\n") };
    const raw = await callModel(MAIN_MODEL, [...mainHistory, userMsg]);
    const parsed = parseJsonObject(raw);
    mainHistory.push(userMsg, { role: "assistant", content: raw });
    return { candidates: toCandidates(parsed, trip), attempts: 1 };
  },

  async privateChat(trip, slot, member, memberMessage, currentOptions) {
    const privateTurn: Msg = {
      role: "user",
      content: [
        `[PRIVATE 1-on-1 CHAT with ${member.name} — NOT visible to the group]`,
        `Current slot: ${slotDateInfo(trip, slot.day)}, ${slot.start}–${slot.end} ("${slot.label}")`,
        `Options currently shown to the group:\n${formatOptionList(currentOptions, trip)}`,
        `${member.name} privately messages you: "${memberMessage}"`,
        `Acknowledge ${member.name}'s private feedback neutrally (1–2 sentences) and compress their actionable preferences/reactions into ONE concise sentence (<= 25 words) to merge into the planning context.`,
        `Respond ONLY with JSON: { "reply": "private reply to ${member.name}", "internalNote": "ONE concise sentence capturing ${member.name}'s key reaction & updated preference (never shown to users)" }`,
      ].join("\n\n"),
    };

    // Main context + this member's private chat -> main model (does NOT yet expose to other members).
    const raw = await callModel(MAIN_MODEL, [...mainHistory, privateTurn]);
    let reply = "Thanks for sharing! I'll keep that in mind when updating the options.";
    let internalNote = memberMessage;
    try {
      const parsed = parseJsonObject(raw) as { reply?: string; internalNote?: string };
      if (typeof parsed.reply === "string" && parsed.reply.trim()) reply = parsed.reply.trim();
      if (typeof parsed.internalNote === "string" && parsed.internalNote.trim()) internalNote = parsed.internalNote.trim();
    } catch {
      internalNote = raw.trim() || memberMessage;
    }

    pendingPrivateNotes.push({ memberName: member.name, memberMessage, reply, internalNote });
    return { reply, internalNote };
  },

  async revise(trip, slot, _places, _chat, previous, _candidate, reactions, context) {
    const spentLine = formatSpent(context.spentByMember, trip);
    const hasPrivateChats = pendingPrivateNotes.length > 0;
    const feedbackBlock = hasPrivateChats
      ? [
          `[INTERNAL CONTEXT MERGE — compressed 1-sentence takeaways from private 1-on-1 chats after Round 1, NEVER visible to users; treat these newer updates as overriding any conflicting earlier preferences]`,
          `Cards shown in Round 1:\n${formatOptionList(previous, trip)}`,
          `Merged private takeaways:\n` +
            pendingPrivateNotes
              .map((n) => `- ${n.memberName}: ${n.internalNote}`)
              .join("\n"),
        ].join("\n\n")
      : `Here are the cards shown to the group in Round 1 and each member's private reaction (DO NOT reveal private reactions directly):\n${formatReactions(previous, reactions, trip)}`;

    pendingPrivateNotes = [];

    const parts = [
      `Follow-up for ${slotDateInfo(trip, slot.day)}, ${slot.start}–${slot.end} ("${slot.label}"):`,
      ...(spentLine ? [spentLine] : []),
      feedbackBlock,
      `Please propose revised options (2–3 options) that better satisfy the group, and respond in the same JSON format.`,
    ];

    const userMsg: Msg = { role: "user", content: parts.join("\n\n") };
    const raw = await callModel(MAIN_MODEL, [...mainHistory, userMsg]);
    const parsed = parseJsonObject(raw);
    mainHistory.push(userMsg, { role: "assistant", content: raw });
    return { candidates: toCandidates(parsed, trip), attempts: 1 };
  },

  recordDecision(trip, slot, chosen) {
    if (activeTripId !== trip.id) return;
    const nameOf = new Map(trip.members.map((m) => [m.id, m.name]));
    const stops = chosen.kind === "split" && chosen.branches?.length
      ? chosen.branches.map((b) => `[${b.memberIds.map((id) => nameOf.get(id) ?? id).join("+")}]: ${b.spots.join(" -> ")}`).join(" / ") +
        (chosen.rendezvous ? ` (meet @ ${chosen.rendezvous.spotId} ${chosen.rendezvous.time})` : "")
      : chosen.spots.join(" -> ");
    pendingDecisionNotes.push(`- ${slotDateInfo(trip, slot.day)} ${slot.start}–${slot.end} (${slot.label}): Option ${chosen.id} "${chosen.title}" [${stops}]`);
  },

  /** Privacy-isolated public group message: fresh stateless call with ONLY public card facts & public chat. */
  async message(trip, slot, options, chat, favored) {
    const publicCards = options.map((o) =>
      `${o.id}) ${o.title} (${o.kind}): ${o.explanation}${o.fairnessNote ? ` [${o.fairnessNote}]` : ""}`,
    ).join("\n");
    const userMsg: Msg = {
      role: "user",
      content: [
        `Time slot: ${slot.label}, ${slot.start}–${slot.end}`,
        `Public option cards:\n${publicCards}`,
        ...(favored ? [`Fairness note: ${favored}'s preference was given a slight boost this round because they compromised earlier.`] : []),
        `Recent public group chat:\n${formatChat(chat, trip)}`,
        `Write a short, friendly message to the group presenting these options.`,
      ].join("\n\n"),
    };
    const text = (await callModel(MESSAGE_MODEL, [{ role: "system", content: PUBLIC_MESSAGE_SYSTEM }, userMsg])).trim();
    return text || templateMessage(slot, options);
  },
};

export default baselineAI;
