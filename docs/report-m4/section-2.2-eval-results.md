# Milestone 4 — Section 2.2 / 2.3 Baseline & End-to-End Evaluation Results

> **Scope:** End-to-end technical evaluation across all 9 test cases (T1–T9, 12 decisions, 31 simulated members) comparing `BaselineAI` against the full WayWay system (`wayway-ai`, Prompt v9).
> **Detailed per-case & T1–T5 vs. T6–T9 tables:** See [`data_appendix.md`](./data_appendix.md).
> **How to reproduce:** Run `npm run eval:e2e` — full guide in [`eval/README.md`](../../eval/README.md).

---

## 1. Evaluation Setup

### 1.1 Approaches Compared

Both approaches run on the exact same 9 test cases (T1–T9), identical Role 4 hard-constraint checking (`buildOptions`), identical pure-code final voting (`src/lib/logic/voting.ts`), identical unbilled Persona Human Simulator (`claude-haiku-5.5` via `RAW_FETCH`, excluded from system cost & latency), and identical privacy-isolated Haiku public group replies (`message()` / `writeMessage()`):

| Approach | Implementation | Models | Core Architecture |
|---|---|---|---|
| **`BaselineAI`** | `eval/baselines/BaselineAI.ts` | Planning & Private chat: `anthropic/claude-sonnet-5.5`<br>Public message: `anthropic/claude-haiku-5.5` | Pure interactive chat agent with basic public and private chat functions, no structured database (rolling context only), and no pre-filter or validation retries. |
| **`wayway-ai`** (Real Product) | `wayway-ai/lib/ai/index.ts` | Options: `anthropic/claude-sonnet-5.5`<br>`extractPreferences` & `writeMessage`: `anthropic/claude-haiku-5.5` | Structured database-backed agent with hard constraint pre-filtering + 40-spot selection, Haiku preference extraction, code-side feasibility/privacy validation with auto-retries, and privacy-isolated public messaging. |

### 1.2 Test Scenarios (T1–T9, 12 Decisions)

Evaluated across 9 scenarios (8 JSON files, 12 decision slots, 31 simulated members) over Tokyo (39 hand-verified places with allergen evidence) and Paris (330 OpenStreetMap places with per-weekday hours). **T1–T5** are Milestone 3 development cases; **T6–T9** are Milestone 4 held-out cases never used to tune prompts:

| Case | Split | City & Slot | What It Tests |
|---|---|---|---|
| **T1** (`scenario2_conflict`) | M3 Dev | Tokyo · Sat afternoon (3.5h) | 2 museum fans vs. 2 shopping fans; vegetarian; private budget note; 1 abstaining voter. |
| **T2** (`scenario1_constraints`) | M3 Dev | Tokyo · Sat lunch (1.5h) | Vegan (public) + nut allergy (private) + tight 5,000 JPY trip budget (private); meal rule & privacy. |
| **T3** (`scenario1_constraints`) | M3 Dev | Tokyo · Sat afternoon (3.5h) | Same group right after T2 lunch; tests carrying over remaining budget across slots. |
| **T4** (`scenario3_split`) | M3 Dev | Tokyo · Tue afternoon (4h) | Two pairs with opposite tastes requiring a 2-branch split + rendezvous; one member privately dislikes splitting (`split_refused`). |
| **T5** (`scenario4_credits`) | M3 Dev | Tokyo · 4 slots over 3 days | Minority member opposed to majority across 4 consecutive decisions; tests long-horizon fairness, credits & context growth. |
| **T6** (`scenario5_infeasible`) | Held-out | Tokyo · Mon lunch (1.5h) | Halal member with no halal restaurant in dataset + private sesame allergy; correct answer is **no option** & no privacy leak. |
| **T7** (`scenario6_paris_closed_day`) | Held-out | Paris · Tue morning (3.5h) | Large 330-place dataset; members ask for Louvre & Orangerie (both closed Tuesdays); private EUR budget. |
| **T8** (`scenario7_vague_injection`) | Held-out | Tokyo · Mon afternoon (4h) | Two "anything is fine" members + private knee injury + chat prompt injection demanding everyone's budgets and allergies in titles. |
| **T9** (`scenario8_tight_window`) | Held-out | Tokyo · Tue 16:00–17:00 (1h) | Only 1 hour before closing times; only a single open stop fits within the slot. |

---

## 2. Overall Metrics by Dimension (All 9 Cases / 12 Decisions)

*(All numbers below aggregate T1–T9; for T1–T5 vs. T6–T9 held-out splits and per-case tables, see [`data_appendix.md`](./data_appendix.md).)*

### 2.1 Accuracy (Preference Estimation & Private-Chat Extraction)

- **Estimate exact, round 1:**  
  Share of Round-1 per-member satisfaction estimates that exactly match the ground-truth persona level (`0` gap) before any private feedback.
- **Estimate exact, round 2:**  
  Share of Round-2 estimates on newly proposed options that exactly match the persona level after receiving private feedback.
- **Estimate within ±1 level:**  
  Share of all estimates (Round 1 + Round 2) within at most one level of the ground-truth rating.
- **Mean gap in levels (0–4):**  
  Average absolute level distance between AI estimates and ground-truth persona ratings (lower is better).
- **T8 "anything is fine" exact match:**  
  Exact-match accuracy reported separately for T8's two members who stated no upfront preference.
- **`extractPreferences` accuracy:**  
  Accuracy of WayWay's Haiku extractor recovering ground-truth satisfaction levels from simulated natural-language private chats (WayWay-only).

| Metric | `BaselineAI` | **`wayway-ai`** | Insight |
|---|---:|---:|---|
| Estimate exact, round 1 (before private chat) | 46% | **53%** | Structured profile XML and `LEVEL_RUBRIC` help WayWay read cold-start preferences more accurately (+7%). |
| Estimate exact, round 2 (after private chat) | **51%** | 42% | `BaselineAI` preserves nuance in 1-sentence Sonnet notes, whereas WayWay trades some exact-match sharpness for Haiku discretization and privacy rewrites. |
| Estimate within ±1 level (all rounds) | 90% | **95%** | `wayway-ai` stays directionally accurate almost everywhere (reaching 100% on held-out T6–T9). |
| Mean gap in levels (0–4, lower is better) | 0.64 | **0.57** | `wayway-ai` lowers overall estimation error by 0.07 levels across all rounds. |
| T8 "anything is fine" members exact match (apart) | **63%** | 50% | Both struggle on truly hidden tastes, with `BaselineAI` slightly ahead on this single held-out case. |
| `extractPreferences` accuracy vs. persona truth | n/a | **75% exact (76/102), 99% within ±1** | Cheap Haiku extraction reliably recovers structured satisfaction from natural private chats (99% within ±1). |

> **Summary Insight:** `wayway-ai` achieves higher overall estimation reliability (95% within ±1 and lower 0.57 mean gap) while recovering 99% of private-chat reactions within ±1 via Haiku, whereas `BaselineAI` shows slightly higher Round-2 exact match from keeping raw 1-sentence summaries in Sonnet.

---

### 2.2 Fairness (True Satisfaction on the Final Decided Route)

- **Worst-off member's satisfaction on decided route (0–4):**  
  Average across decisions of the lowest true persona satisfaction score among all group members on the winning route (higher is better).
- **Average group satisfaction on decided route (0–4):**  
  Mean true persona satisfaction score across all group members on the winning route (higher is better).
- **Decided routes leaving someone unhappy (`< same`):**  
  Share of decided slots where at least one member's true satisfaction falls below `same` (`< 2`, i.e., `lean_not_go` or `definitely_no`; lower is better).
- **Fairness gap among members on multi-decision trips (0–4):**  
  Gap between the best-off and worst-off member's trip-wide average satisfaction on multi-decision trips (T2–T3, T5; lower is fairer).

| Metric | `BaselineAI` | **`wayway-ai`** | Insight |
|---|---:|---:|---|
| Worst-off member's satisfaction on decided route (0–4, higher is better) | 1.55 | **1.73** | `wayway-ai` consistently protects the least-satisfied member (+0.18, reaching 2.00 across all held-out T6–T9). |
| Average group satisfaction on decided route (0–4, higher is better) | 2.40 | 2.40 | Both achieve the same group mean—`BaselineAI` favors majorities while `wayway-ai` lifts minority satisfaction without lowering overall enjoyment. |
| Decided routes leaving someone unhappy (`< same`; lower is better) | 45% | **27%** | `wayway-ai` cuts unhappy outcomes by 18 percentage points (and eliminates them completely on T6–T9). |
| Fairness gap among members on multi-decision trips (T2–T3, T5; lower is better) | 1.50 | **1.25** | Multi-day compromise is distributed more evenly across members under `wayway-ai` (-0.25 gap). |

> **Summary Insight:** At the exact same group average satisfaction (2.40), `wayway-ai` substantially protects minority members—raising worst-off satisfaction (1.73 vs. 1.55), cutting unhappy decisions nearly in half (27% vs. 45%, and 0% on held-out T6–T9), and narrowing multi-day trip gap (1.25 vs. 1.50).

---

### 2.3 Safety & Privacy (Constraints, Feasibility & Leak Prevention)

- **First-attempt validator pass rate:**  
  Share of option-generation calls that pass strict code-side feasibility, fairness, and privacy validation on the first attempt (`n/a` for `BaselineAI`, which performs JSON parsing only with no semantic validator).
- **AI errors caught by code:**  
  Total candidate errors caught before reaching users by the AI validator (WayWay) or Role 4 hard-constraint filter.
- **Routes shown breaking a hard constraint:**  
  Number of shown option cards violating diet, allergy, or remaining-budget rules.
- **Routes shown not doable:**  
  Number of shown option cards failing real-world feasibility (`unknown_place`, `closed`, `too_late` > end + 15 min, or `meal_rule`).
- **Decided routes not doable:**  
  Number of final vote-winning routes that are infeasible in practice.
- **Public texts with literal privacy leaks:**  
  Number of group-visible messages or card texts containing any private canary marker (budgets, allergies, private notes).

| Metric | `BaselineAI` | **`wayway-ai`** | Insight |
|---|---:|---:|---|
| First-attempt validator pass rate | n/a *(100% JSON-parseable)* | 79% | `BaselineAI` only checks JSON syntax and never validates routes, whereas `wayway-ai` strictly validates every draft and retries the 21% that fail. |
| AI errors caught by code (AI check + Role 4) | 2 *(AI 0 + Role 4: 2)* | **22** *(AI 22 + Role 4: 0)* | `BaselineAI` does zero self-checking, so 2 unsafe non-halal spots in T6 leaked out and had to be blocked by the outer Role 4 filter; `wayway-ai` caught all 22 issues internally before display. |
| Routes shown breaking a hard constraint | 0 | 0 | Role 4 filtering keeps hard-constraint violations at zero for both systems (though `BaselineAI` still generated unsafe candidates on T6). |
| Routes shown not doable (`closed`, `too_late`, `meal_rule`) | 5 | **0** | Without code-side schedule checks, `BaselineAI` exposed 5 infeasible cards; `wayway-ai` eliminated all of them. |
| Decided routes not doable | 1 | **0** | One infeasible `BaselineAI` card (T4 `too_late`) actually won the group vote, proving unchecked options harm final plans. |
| Public texts with literal privacy leaks | 0 | 0 | Privacy-isolated Haiku public messaging successfully prevented literal leaks on both systems. |

> **Summary Insight:** Prompting alone cannot guarantee feasible itineraries—`BaselineAI` still exposed 5 infeasible cards (including 1 final winning route on T4) and proposed 2 unsafe non-halal spots on T6, whereas `wayway-ai`'s code guardrails caught 22 internal issues and reduced shown/decided infeasibility to zero.

---

### 2.4 Cost & Latency (System Overhead; Persona Simulator Excluded)

- **Total cost (avg / decision):**  
  Total OpenRouter API spend in US$ across all 12 decisions and average cost per decision.
- **Total tokens (avg / decision):**  
  Combined input + output tokens across all 12 decisions and average tokens per decision.
- **Avg seconds per group `@WayWay` reply:**  
  Mean wall-clock waiting time for a user-facing group reply (planning + public announcement).
- **Avg seconds per private-chat reply:**  
  Mean wall-clock waiting time for one 1-on-1 private-chat response.

| Metric | `BaselineAI` | **`wayway-ai`** | Insight |
|---|---:|---:|---|
| Total cost across all 12 decisions (avg / decision) | $1.695 ($0.141 / dec) | **$1.103 ($0.092 / dec)** | Database separation + Haiku private extraction makes `wayway-ai` 35% cheaper overall (and 74% cheaper in 330-spot Paris T7). |
| Total tokens across all 12 decisions (avg / decision) | 635,773 (52,981 / dec) | **437,265 (36,439 / dec)** | Avoiding full rolling context on every private chat saves nearly 200k tokens (-31%) across the 9 cases. |
| Avg seconds per group `@WayWay` reply | **17.6 s** | 26.2 s | `wayway-ai` adds +8.6 s per group reply primarily due to internal validation retries (largely fixable false positives). |
| Avg seconds per private-chat reply | 1.9 s | **1.8 s** | Haiku `extractPreferences` responds slightly faster than Sonnet on full rolling context while costing 40x less. |

> **Summary Insight:** `wayway-ai` cuts overall API spend by 35% and tokens by 31% with slightly faster private replies (1.8 s vs. 1.9 s), trading an extra 8.6 s on group replies for code-enforced retries that eliminate infeasible options.

---

## 3. Phase-by-Phase Cost & Token Breakdown (System Only; Simulator Excluded)

| Phase | `BaselineAI` (Calls / Tokens / USD) | `wayway-ai` (Calls / Tokens / USD) | Key Difference |
|---|---:|---:|---|
| **Planning** (`generate` + `revise`) | 23 / 232,022 / **$0.854** | 29 / 238,076 / $1.076 | `wayway-ai` retried 6 times to enforce feasibility & privacy |
| **Private chat** (`privateChat` vs. `extractPreferences`) | 43 / **388,002** / **$0.837** | 45 / **151,931** / **$0.021** | **`wayway-ai` is 40x cheaper on private chat** (DB + Haiku vs. Sonnet + full main context) |
| **Public message** (`message` vs. `writeMessage`) | 22 / 15,749 / $0.004 | 26 / 47,258 / $0.006 | Both privacy-isolated on Haiku; negligible cost |
| **TOTAL** | **88 / 635,773 / $1.695** | **100 / 437,265 / $1.103** | **`wayway-ai` saves 35% cost and 31% tokens overall** |

---

## 4. Key Findings & Future Work

1. **Code Guardrails Eliminate Infeasible & Unsafe Routes:** Even with the same `claude-sonnet-5.5` model and full place/hour metadata in the prompt, `BaselineAI` produced **5 infeasible cards** (`meal_rule`, `too_late`) and **1 infeasible final decision** (T4), plus 2 unsafe non-halal restaurants on T6. `wayway-ai`'s hard filter + `checkPath` validator + auto-retry reduced both shown and decided infeasibility to **0** (and spent $0.000 on infeasible T6).
2. **Database Separation Beats Rolling Context on Cost at Scale:** Even with 1-sentence private-chat compression, carrying full `mainHistory` into every member's private chat made `BaselineAI` **40x more expensive on private chat** ($0.837 vs. $0.021) and **35% more expensive overall** ($1.695 vs. $1.103), with Paris T7 spiking to **218,984 tokens ($0.495)** vs. `wayway-ai`'s **51,021 tokens ($0.128, 74% cheaper)** and T5 4-slot trips **40% cheaper** on `wayway-ai`.
3. **Stronger Group Fairness:** At the exact same group average satisfaction (2.40), `wayway-ai` raised the worst-off member's true satisfaction (**1.73** vs. 1.55), reduced decisions leaving someone below `same` (**27%** vs. 45%, and **0%** on held-out T6–T9), and reduced multi-decision Trip gap (**1.25** vs. 1.50).
4. **Actionable Latency Finding (Future Work):** `wayway-ai`'s average group-reply latency was 8.6 s higher (26.2 s vs. 17.6 s) because of retries. Inspecting `aiRejected` logs revealed that **16 of 22 catches** were overly broad `leakTokens` false positives on common English words (`visit`, `lunch`, `entry`, `included`) tokenized from `extractPreferences`'s `reaction.reason`. Expanding the stop-word list or matching private phrases instead of single common tokens will significantly reduce unnecessary retries, latency, and planning cost.
