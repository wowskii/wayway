// Rule-based floor (no AI, no key): one route per member's favourite category, every estimate "same".
// It shows the lowest level any approach should beat, and is a working example of a Generator.
//   npm run eval:ai -- --baseline        (same as --generator eval/baselines/rule-based.ts)
import type { Generator, Spot, TimeSlot } from "../generator";
import type { CandidateLike } from "@/lib/logic/options";
import { travelMin } from "@/lib/logic/itinerary";

const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const isMeal = (slot: TimeSlot) => /\b(breakfast|brunch|lunch|dinner|meal)\b/i.test(slot.label);

const ruleBased: Generator = {
  name: "baseline (rule-based, no AI)",
  places: "filtered",
  async generate(trip, slot, places) {
    const length = toMin(slot.end) - toMin(slot.start);
    const byId = new Map<string, Spot>(places.map(s => [s.id, s]));
    const pool = places.filter(s => (s.category === "food") === isMeal(slot) && s.durationMin <= length);
    const candidates: CandidateLike[] = [];
    const seen = new Set<string>();
    for (const m of trip.members) {
      const want = m.interests.join(" ").toLowerCase();
      const first = pool.find(s => want.includes(s.category) || want.includes(s.area.toLowerCase())) ?? pool[candidates.length];
      if (!first) continue;
      const second = isMeal(slot) ? undefined : pool.find(s => s !== first && s.area === first.area &&
        first.durationMin + travelMin(first, s) + s.durationMin <= length);
      const spots = second ? [first.id, second.id] : [first.id];
      const key = [...spots].sort().join();
      if (seen.has(key)) continue;           // same stops in another order = same route
      seen.add(key);
      candidates.push({ title: spots.map(id => byId.get(id)!.name).join(" + "), spots,
        scores: trip.members.map(x => ({ memberId: x.id, level: "same" as const, source: "ai_estimate" as const, reason: "baseline" })),
        explanation: "Baseline route.", assumptions: [] });
    }
    return { candidates, attempts: 1 };
  },
};

export default ruleBased;
