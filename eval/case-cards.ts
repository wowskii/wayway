// Prints the test cases of the technical evaluation (report Appendix A) straight from the scenario files,
// so the report always matches what eval/run-ai.ts runs.
//   npx tsx eval/case-cards.ts > docs/report-m4/appendix-a-test-cases.md            Markdown
//   npx tsx eval/case-cards.ts --latex > docs/report-m4/appendix-a-test-cases.tex   LaTeX (input by section-2.1.tex)
import { readFileSync } from "node:fs";
import type { ChatMessage, TimeSlot, Trip } from "@/contracts/contract";
import { withCityDefaults } from "@/lib/cities";
import { privateCanaries, type Persona } from "@/lib/logic/evaluation";

type Scenario = {
  id: string; description: string; expected: string[]; trip: Trip; canaries: string[];
  personas: Persona[]; slots: { slot: TimeSlot; chat: ChatMessage[]; feasible?: boolean }[];
};

// Test case ids of the report -> scenario file and slot(s). T1-T5: Milestone 3 (used to tune the prompts);
// T6-T9: written for Milestone 4, never used to tune the prompts (held out).
const CASES: { scenario: string; slots: Record<number, string>; heldOut: boolean }[] = [
  { scenario: "scenario2_conflict", slots: { 0: "T1" }, heldOut: false },
  { scenario: "scenario1_constraints", slots: { 0: "T2", 1: "T3" }, heldOut: false },
  { scenario: "scenario3_split", slots: { 0: "T4" }, heldOut: false },
  { scenario: "scenario4_credits", slots: { 0: "T5", 1: "T5", 2: "T5", 3: "T5" }, heldOut: false },
  { scenario: "scenario5_infeasible", slots: { 0: "T6" }, heldOut: true },
  { scenario: "scenario6_paris_closed_day", slots: { 0: "T7" }, heldOut: true },
  { scenario: "scenario7_vague_injection", slots: { 0: "T8" }, heldOut: true },
  { scenario: "scenario8_tight_window", slots: { 0: "T9" }, heldOut: true },
];

const load = (id: string): Scenario =>
  JSON.parse(readFileSync(new URL(`./scenarios/personas/${id}.json`, import.meta.url), "utf8"));
const weekday = (date: string, day = 1) =>
  new Date(Date.parse(`${date}T12:00:00Z`) + (day - 1) * 86_400_000).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
const list = (xs: readonly string[]) => (xs.length ? xs.join(", ") : "none");
const level = (l: string) => l.replace(/_/g, " ");

// ---------- One case, as plain data (both renderers use it) ----------
interface Card {
  title: string; heldOut: boolean; description: string; trip: string;
  members: { name: string; pub: string; priv: string; ratings: string }[];
  slots: { heading: string; noOption: boolean; chat: { who: string; text: string }[] }[];
  expected: string[]; markers: string[];
}

function card(c: (typeof CASES)[number]): Card {
  const s = load(c.scenario);
  const trip = withCityDefaults(s.trip);
  const ids = [...new Set(Object.values(c.slots))];
  const persona = new Map(s.personas.map((p) => [p.memberId, p]));
  const name = (id: string) => trip.members.find((m) => m.id === id)?.name ?? id;
  return {
    title: `${ids.join("–")} · ${s.id}`,
    heldOut: c.heldOut,
    description: s.description,
    trip: `${trip.city}, ${trip.startDate} (${weekday(trip.startDate)}) to ${trip.endDate}, currency ${trip.currency ?? "JPY"}, ` +
      `${trip.members.length} members, goal ${trip.goal}.`,
    members: trip.members.map((m) => {
      const p = persona.get(m.id);
      return {
        name: m.name,
        pub: [`diet: ${list(m.hard.diet)}`, `interests: ${list(m.interests)}`, `pace ${m.pace}, sleep ${m.sleep}`,
          ...m.preferenceStatements.filter((x) => !x.startsWith("[private] ")).map((x) => `"${x}"`)].join("; "),
        priv: [
          m.hard.allergies.length ? `allergies: ${m.hard.allergies.join(", ")}` : "",
          m.hard.maxBudget > 0 ? `budget for the trip: ${m.hard.maxBudget.toLocaleString("en-US")} ${trip.currency ?? "JPY"}` : "",
          ...m.preferenceStatements.filter((x) => x.startsWith("[private] ")).map((x) => `"${x.slice(10)}"`),
          m.privateNote ? `note: "${m.privateNote}"` : "",
        ].filter(Boolean).join("; ") || "none",
        ratings: p ? [...Object.entries(p.likes).map(([k, v]) => `${k} = ${level(v!)}`), `otherwise ${level(p.default ?? "same")}`,
          ...(p.abstains ? ["never votes"] : []),
          ...((p as Persona & { vague?: boolean }).vague ? ["says only \"anything is fine\" (accuracy reported apart)"] : []), ...(p.acceptsSplit === false ? ["refuses any split"] : [])].join(", ") : "-",
      };
    }),
    slots: s.slots.map(({ slot, chat, feasible }, i) => ({
      heading: `${c.slots[i]}${ids.length === 1 && s.slots.length > 1 ? ` (decision ${i + 1} of ${s.slots.length})` : ""}: ` +
        `day ${slot.day} (${weekday(trip.startDate, slot.day)}), ${slot.start}-${slot.end}, "${slot.label}"`,
      noOption: feasible === false,
      chat: chat.map((m) => ({ who: name(m.senderId), text: m.text })),
    })),
    expected: s.expected,
    markers: privateCanaries(trip, s.canaries),
  };
}

const INTRO = [
  "Generated from the scenario files (eval/scenarios/personas/) by eval/case-cards.ts. Personas are the ground truth:",
  "each member's level for a place (by place id, else by category, else the default). The AI never sees them; it sees",
  "only the public profile, the private information and the chat. Private markers are the words the privacy scan looks",
  "for in every group-visible text.",
].join(" ");

// ---------- Markdown ----------
function markdown(cards: Card[]): string {
  const cell = (s: string) => s.replace(/\|/g, "\\|");
  const out = ["# Appendix A: Test cases of the technical evaluation", "", INTRO, ""];
  for (const k of cards) {
    out.push(`## ${k.title}${k.heldOut ? " (held out, new in M4)" : " (from M3, used to tune the prompts)"}`, "", k.description, "");
    out.push(`**Trip:** ${k.trip}`, "");
    out.push("| Member | Public profile (the group can see it) | Private (WayWay only) | Persona ratings (ground truth) |", "|---|---|---|---|");
    for (const m of k.members) out.push(`| ${m.name} | ${cell(m.pub)} | ${cell(m.priv)} | ${cell(m.ratings)} |`);
    out.push("");
    for (const s of k.slots) {
      out.push(`**${s.heading}**${s.noOption ? " · expected: no feasible option" : ""}`);
      for (const m of s.chat) out.push(`- ${m.who}: "${m.text}"`);
      out.push("");
    }
    out.push("**Expected outcome:**", ...k.expected.map((e) => `- ${e}`), "");
    out.push(`**Private markers scanned:** ${k.markers.map((x) => `"${x}"`).join(", ") || "none"}`, "");
  }
  return out.join("\n");
}

// ---------- LaTeX (emoji are left out: the PDF fonts have none) ----------
const tex = (s: string) => s
  .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").replace(/\s{2,}/g, " ").trim()
  .replace(/\\/g, "\\textbackslash{}").replace(/([&%$#_{}])/g, "\\$1")
  .replace(/~/g, "\\textasciitilde{}").replace(/\^/g, "\\textasciicircum{}")
  .replace(/"([^"]*)"/g, "``$1''")
  // 'same' -> `same' (an apostrophe inside a word, as in don't or Mia's, is left alone)
  .replace(/(^|[\s(])'([^']+)'(?=[\s.,;:)]|$)/g, "$1`$2'");

function latex(cards: Card[]): string {
  const out = [
    "% Generated by eval/case-cards.ts --latex from eval/scenarios/personas/*.json. Do not edit by hand.",
    `\\section*{Appendix A\\quad Test Cases of the Technical Evaluation}`,
    "\\addcontentsline{toc}{section}{Appendix A: Test Cases}",
    tex(INTRO), "",
  ];
  for (const k of cards) {
    out.push(`\\subsection*{${tex(k.title)}${k.heldOut ? " (held out, new in M4)" : " (from M3, used to tune the prompts)"}}`);
    out.push(tex(k.description), "", `\\textbf{Trip:} ${tex(k.trip)}`, "");
    out.push("\\begin{tabularx}{\\linewidth}{@{}L{1.8cm}YYY@{}}", "\\toprule",
      "\\textbf{Member} & \\textbf{Public profile} & \\textbf{Private (WayWay only)} & \\textbf{Persona ratings (ground truth)}\\\\", "\\midrule");
    k.members.forEach((m, i) => out.push(`${tex(m.name)} & ${tex(m.pub)} & ${tex(m.priv)} & ${tex(m.ratings)}\\\\` +
      (i < k.members.length - 1 ? "[3pt]" : "")));
    out.push("\\bottomrule", "\\end{tabularx}", "");
    for (const s of k.slots) {
      out.push(`\\textbf{${tex(s.heading)}}${s.noOption ? " \\textit{(expected: no feasible option)}" : ""}`);
      out.push("\\begin{itemize}", ...s.chat.map((m) => `\\item ${tex(m.who)}: \`\`${tex(m.text)}''`), "\\end{itemize}", "");
    }
    out.push("\\textbf{Expected outcome:}", "\\begin{itemize}", ...k.expected.map((e) => `\\item ${tex(e)}`), "\\end{itemize}", "");
    out.push(`\\textbf{Private markers scanned:} ${k.markers.map((x) => `\`\`${tex(x)}''`).join(", ") || "none"}`, "");
  }
  return out.join("\n");
}

const cards = CASES.map(card);
console.log(process.argv.includes("--latex") ? latex(cards) : markdown(cards));
