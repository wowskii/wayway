// The interface every approach of the technical evaluation implements. eval/run-ai.ts runs it on every test case,
// so our approach (the wayway-ai module) and the baselines (eval/baselines/*.ts) face exactly the same cases,
// feedback, votes and measures. How to write a baseline: eval/baselines/README.md.
import type { ChatMessage, Option, SatisfactionLevel, Spot, TimeSlot, Trip } from "@/contracts/contract";
import type { CandidateLike } from "@/lib/logic/options";

export type { CandidateLike, ChatMessage, Option, SatisfactionLevel, Spot, TimeSlot, Trip };

/** One member's private reaction to one card of the previous round (given by the personas). */
export type Reaction = { memberId: string; optionId: Option["id"]; level: SatisfactionLevel; reason: string };

/** What the app knows besides the trip: money each member already spent on earlier decisions (trip currency). */
export type DecisionContext = { spentByMember: Record<string, number> };

/** attempts: model calls that produced an answer (1 + retries); rejected: problems found by the approach's own checks. */
export type Generated = { candidates: CandidateLike[]; attempts: number; rejected?: string[] };

export interface Generator {
  /** Shown in the results; put the model name in it, e.g. "direct-prompt (anthropic/claude-sonnet-5.5)". */
  name: string;
  /**
   * Which places the approach receives.
   *  "filtered": only the places left after our hard filter (diet, allergens, remaining budget): what our approach gets.
   *  "all":      every place of the city; the approach does its own filtering, or none. Default for a baseline.
   */
  places?: "all" | "filtered";
  /** Round 1: two or three candidate routes for the slot, each with a satisfaction estimate for every member. */
  generate(trip: Trip, slot: TimeSlot, places: Spot[], chat: ChatMessage[], context: DecisionContext): Promise<Generated>;
  /** Round 2: new candidates after each member's private reaction to each card (without it there is no round 2). */
  revise?(trip: Trip, slot: TimeSlot, places: Spot[], chat: ChatMessage[], previous: Option[], candidate: Option,
    reactions: Reaction[], context: DecisionContext): Promise<Generated>;
  /** WayWay's message to the group with the cards (scanned for private information). Default: a fixed template. */
  message?(trip: Trip, slot: TimeSlot, options: Option[], chat: ChatMessage[], favored?: string): Promise<string>;
}

export const templateMessage = (slot: TimeSlot, options: readonly Option[]) =>
  `Here are ${options.length} options for ${slot.label}: ${options.map(o => `${o.id}) ${o.title}`).join(", ")}.`;
