// Spots already taken by the trip, so WayWay does not propose them again:
//   - stops already in the itinerary (itinerary_items: shared stops and every group's stops of a split)
//   - spots on the cards of the OTHER option sets still being decided (feedback rounds or final vote)
// The set being revised keeps its own spots (the AI may tweak its current routes), unless they are
// in the itinerary or another set by now. Meeting points of splits are not "taken": only a place to meet.
//
// Applied to allowedSpots BEFORE the AI step (generateOptions / reviseOptions), so the AI's code and
// inputs stay unchanged. Options already on the cards are not touched (kept options stay as shown).
// If too few spots are left for the slot, the full list is used instead (better a repeat than no options).
// No "server-only": pure functions, testable with tsx.
import type { ItineraryItem, Option, Spot, TimeSlot, Trip } from "@/contracts/contract";
import { selectSpots, weekdayOf } from "../../../wayway-ai/lib/ai/context";

export interface TakenSpots {
  itinerary: Set<string>;
  /** option set id -> spots on its cards (open sets only) */
  bySet: Map<string, Set<string>>;
}

/** Fewer usable spots than this for the slot after removing the taken ones: use the full list. */
export const MIN_FRESH_SPOTS = 3;

/** Spots visited on an option set's cards: shared routes and both groups of a split (not the meeting point). */
export function optionSpotIds(options: readonly Option[]): Set<string> {
  return new Set(options.flatMap((o) => [...o.spots, ...(o.branches ?? []).flatMap((b) => b.spots)]));
}

export function itinerarySpotIds(items: readonly ItineraryItem[]): Set<string> {
  return new Set(items.flatMap((i) => [...(i.spotId ? [i.spotId] : []), ...(i.branches ?? []).flatMap((b) => b.spots)]));
}

/**
 * allowedSpots minus the taken ones, for a new set (no ownSetId) or for the set being revised.
 * Falls back to `allowed` when fewer than MIN_FRESH_SPOTS spots would be usable in this slot
 * (same selection as the AI's: slot kind, opening hours that weekday, duration).
 */
export function spotsAvoidingTaken<S extends Spot>(
  allowed: S[], taken: TakenSpots, slot: TimeSlot, trip: Pick<Trip, "startDate">, ownSetId?: string,
): S[] {
  const avoid = new Set(taken.itinerary);
  for (const [setId, spots] of taken.bySet) if (setId !== ownSetId) spots.forEach((id) => avoid.add(id));
  if (!avoid.size) return allowed;
  const fresh = allowed.filter((s) => !avoid.has(s.id));
  const usable = selectSpots(fresh, slot, { weekday: weekdayOf(trip, slot.day), max: Infinity }).length;
  if (usable < MIN_FRESH_SPOTS) {
    console.info(`[taken-spots] only ${usable} new spot(s) for ${slot.label}: using the full list (repeats possible)`);
    return allowed;
  }
  return fresh;
}
