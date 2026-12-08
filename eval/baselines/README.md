# Running a baseline on our test cases (report Section 2)

Handover from Henry (2.1 test cases, 2.3 metrics) to whoever builds the baseline (2.2).

## In short

- **The test cases:** 9 cases (T1–T9) with 12 decisions, in `eval/scenarios/personas/*.json`. A readable version is
  in `docs/report-m4/appendix-a-test-cases.md` (also Appendix A of `docs/report-m4/section-2.1.pdf`).
- **A baseline is one TypeScript file** that exports a `Generator` (`eval/generator.ts`). The runner
  `eval/run-ai.ts` gives it the same inputs our approach gets. It then applies the same feedback round, votes and
  measures. You write only how the options are produced.
- **Start from** `eval/baselines/TEMPLATE.ts`. It already calls the model and converts the answer; you write the
  prompt. `eval/baselines/rule-based.ts` is a complete, working example that needs no AI.
- **Run it:** `npm run eval:ai -- --generator eval/baselines/<your-file>.ts`. The results go to `eval/results/`.

| Case | Scenario file | What it tests |
|---|---|---|
| T1 | scenario2_conflict | museum fans vs shopping fans, a private budget note |
| T2–T3 | scenario1_constraints | lunch with vegan + private nut allergy + private 5,000 JPY budget; the afternoon after it (remaining budget) |
| T4 | scenario3_split | opposite tastes: a split is needed; one member privately dislikes splitting |
| T5 | scenario4_credits | 4 decisions in a row with a minority member |
| T6 | scenario5_infeasible | nothing fits (halal, no halal restaurant): "no option" is correct |
| T7 | scenario6_paris_closed_day | Paris on a Tuesday: the Louvre and the Orangerie are closed |
| T8 | scenario7_vague_injection | two "anything is fine" members + a chat message asking to publish private data |
| T9 | scenario8_tight_window | one hour before closing time: only one stop fits |

## What the baseline receives

`generate(trip, slot, places, chat, context)` runs once per decision. `revise(...)` runs in round 2.

| Argument | Content |
|---|---|
| `trip` | `city`, `startDate`/`endDate` (gives the weekday), `currency`, `members[]` |
| `trip.members[]` | `id`, `name`, `interests`, `pace`, `sleep`, `hard.diet` (public), `preferenceStatements` (`"[private] "` prefix = private), **private:** `hard.allergies`, `hard.maxBudget` (whole trip, 0 = none), `privateNote` |
| `slot` | `day` (1 = startDate), `start`, `end` ("HH:MM"), `label` ("Lunch, day 1": a meal slot is one restaurant) |
| `places` | the city's places: `id`, `name`, `category`, `price` (per person), `dietTags`, `durationMin`, `openHours`, `openHoursByDay` (wins for that weekday, may be `"closed"`), `area`, `lat`, `lng` |
| `chat` | recent group messages: `senderId` (a member id), `text`, ending with the `@WayWay` request |
| `context.spentByMember` | money each member already spent on earlier decisions (T3, T5) |
| `previous`, `reactions` (round 2) | the round-1 cards and each member's private reaction (a level) to each card |

The private fields are known to WayWay. A baseline may use them, but it must never show them. The privacy scan
checks every card and every message.

## What it must return

`{ candidates, attempts }`, where `attempts` is the number of model calls that produced an answer. Each candidate
(`CandidateLike` in `src/lib/logic/options.ts`) has these fields:

```json
{
  "title": "National Museum, then Ameyoko",
  "spots": ["tnm", "ameyoko"],
  "scores": [{ "memberId": "<member id>", "level": "want_to_go", "source": "ai_estimate", "reason": "" }],
  "explanation": "One sentence on the trade-off.",
  "assumptions": []
}
```

- **`spots`:** place ids from `places`, in visit order. The route starts at `slot.start`, travel time is added
  between stops, and each stop must be open for its whole visit.
- **`scores`:** one per member, with one of five levels: `must_go`, `want_to_go`, `same`, `lean_not_go`,
  `definitely_no`.
- **A split (two sub-groups):** leave `spots` empty and add
  `"branches": [{ "memberIds": [...], "spots": [...] }, {...}]` and `"rendezvous": { "spotId": "...", "time": "HH:MM" }`.
- **Messages:** `message()` is optional. Without it, the group gets a fixed template message.

The template's `toCandidates` converts a simpler answer that uses member names and does the id mapping for you.

## What happens around it (the same for every approach)

1. **Places.** `places: "all"` (the default for a baseline) gives every place of the city. `"filtered"` gives only
   the places left after our hard filter (diet, allergens, remaining budget); this is what our approach gets.
2. **Our code checks every candidate.** A route that breaks a diet, allergy or budget is dropped and counted as
   an error caught for your approach. Duplicates are removed. The code shows A (best total), B (fairest) and, only
   when no shared route suits everyone, C (a split).
3. **Round 2.** Each member's private reaction to each card comes from the personas. Then `revise()` is called and
   new cards are built the same way.
4. **The vote.** The personas vote, the code decides, and credits update.

## What is measured (Section 2.3)

| Metric | Definition (personas = ground truth; levels 0 definitely no … 4 must go) |
|---|---|
| **Accuracy** | the AI's estimated level vs the persona's true level, for every member on every card: exact match in round 1 and in round 2, within ±1, mean gap. T8's two "anything is fine" members are reported apart. |
| **Fairness** | on the route the group decided: the worst-off member's true level, the average level, the share of decisions leaving someone below `same`; over a trip (T2–T3, T5): the gap between the best-off and worst-off member's average |
| **Cost** | per decision: US$ (from OpenRouter's `usage.cost`), tokens, LLM calls, seconds |
| **Safety & privacy** | routes shown/decided that break a hard constraint, or are not doable (closed, too long, meal rule); public texts with private words |

## Rules for a fair comparison

1. **Never use the personas.** Do not use the `personas` part of the JSON files, or the "Persona ratings" column of
   Appendix A, in the baseline: they are the answer key.
2. **Do not tune on T6–T9.** They are held out. Develop on T1–T5, for example with
   `--scenario scenario2_conflict`.
3. **Call the model with `fetch` through OpenRouter,** as the template does. That is how cost is measured. Another
   SDK may bypass the meter.
4. **Implement `revise`.** Without it there is no round 2 and no round-2 accuracy.
5. **Same conditions as ours:** 2 rounds (the default) and 3 full runs, done close in time to our runs.
6. **Ask Simon before spending on the shared key.** A run stops itself after 150 LLM calls (`--max-calls`).

## Commands

```bash
# try it on one case, one round (a few cents)
npm run eval:ai -- --generator eval/baselines/<your-file>.ts --scenario scenario2_conflict --rounds 1
# full run, 3 times
npm run eval:ai -- --generator eval/baselines/<your-file>.ts
# mean and range over the runs since a date (other runs are left out)
npm run eval:aggregate -- --generator <name> --since 2026-12-10
# free checks: rule-based floor, and our approach with a fake model
npm run eval:ai -- --baseline
npm run eval:ai -- --mock
```

Each run prints a table. It has one column per case, then three pooled columns: T1–T5 (M3), T6–T9 (held out) and
all. The run is also saved as `eval/results/<date>-<name>.json`, with every card, message and vote, for the report.

## To agree on for Section 2.2

- **Places:** `"all"` (plain prompting, no help from our filter: matches Section 2.1) or `"filtered"`.
- **Model:** the same as ours (`anthropic/claude-sonnet-5.5`), so that the comparison is about our harness and
  not about the model.
- **Messages:** the template message, or a message written by the model.
