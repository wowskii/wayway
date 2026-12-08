// Is a route doable? Checked by the evaluation on every card, the same way for every approach (report 2.1,
// requirement 1). Our AI module checks this before showing a card; the code layer (checkOption) does not, so
// without this check a baseline's closed or too-long route would be counted as safe.
// Same rules as the AI module (wayway-ai/lib/ai/options.ts checkPath): visits in order from the slot start,
// travel time between stops, each stop open during its whole visit on that weekday, arrival by the end of the
// slot (or the rendezvous) + 15 min; a meal slot is exactly one restaurant, an activity slot has none.
import type { Option, Spot, TimeSlot, Trip } from "@/contracts/contract";
import { LIMITS } from "../wayway-ai/lib/ai/config";
import { isOpenDuring, slotKind, toMin, travelMin, weekdayOf } from "../wayway-ai/lib/ai/context";

export const FEASIBILITY_CODES = ["unknown_place", "closed", "too_late", "meal_rule"] as const;
export type FeasibilityCode = (typeof FEASIBILITY_CODES)[number];

export function feasibilityIssues(
  option: Pick<Option, "kind" | "spots" | "branches" | "rendezvous">, trip: Pick<Trip, "startDate">, slot: TimeSlot,
  places: ReadonlyMap<string, Spot>,
): FeasibilityCode[] {
  const weekday = weekdayOf(trip, slot.day);
  const meal = slotKind(slot) === "meal";
  const start = toMin(slot.start);
  const end = toMin(slot.end);
  const issues = new Set<FeasibilityCode>();

  const walk = (ids: readonly string[], limit: number, finalSpot?: Spot) => {
    if (!ids.length || (meal && ids.length !== 1)) issues.add("meal_rule");
    let t = start;
    let prev: Spot | undefined;
    for (const id of ids) {
      const spot = places.get(id);
      if (!spot) { issues.add("unknown_place"); continue; }
      if ((spot.category === "food") !== meal) issues.add("meal_rule");
      if (prev) t += travelMin(prev, spot);
      if (!isOpenDuring(spot, t, t + spot.durationMin, weekday)) issues.add("closed");
      t += spot.durationMin;
      prev = spot;
    }
    if (finalSpot && prev) t += travelMin(prev, finalSpot);
    if (t > limit + LIMITS.slotSlackMin) issues.add("too_late");
  };

  if (option.kind === "split") {
    const rv = option.rendezvous;
    const rvSpot = rv ? places.get(rv.spotId) : undefined;
    const at = rv && /^\d{2}:\d{2}$/.test(rv.time) ? toMin(rv.time) : NaN;
    if (!rvSpot || Number.isNaN(at) || at < start || at > end) {
      issues.add("unknown_place");
      for (const b of option.branches ?? []) walk(b.spots, end);
    } else {
      if (!isOpenDuring(rvSpot, at, Math.min(at + 15, end), weekday)) issues.add("closed");
      for (const b of option.branches ?? []) walk(b.spots, at, rvSpot);
    }
  } else {
    walk(option.spots, end);
  }
  return FEASIBILITY_CODES.filter(code => issues.has(code));
}
