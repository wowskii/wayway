# Data Appendix — Per-Case & Split Evaluation Breakdown (End-to-End Private-Chat Mode)

Companion appendix to [`section-2.2-eval-results.md`](./section-2.2-eval-results.md).
All numbers below come directly from the saved raw JSON logs (`eval/run-e2e-chat.ts`, `PERSONA_MODEL = "v2"`, unbilled simulator `anthropic/claude-haiku-5.5` excluded from system cost & latency):
- Baseline (`BaselineAI`): [`eval/results-e2e/2026-12-13-13-43-19-BaselineAI.json`](../../eval/results-e2e/2026-12-13-13-43-19-BaselineAI.json)
- Real WayWay (`wayway-ai`): [`eval/results-e2e/2026-12-13-13-46-22-wayway-ai.json`](../../eval/results-e2e/2026-12-13-13-46-22-wayway-ai.json)

---

## A. `BaselineAI` (Baseline) — Per-Case & T1–T5 vs. T6–T9 Breakdown

| Measure | T1 | T2–T3 | T4 | T5 | T6 | T7 | T8 | T9 | T1–T5 (M3) | T6–T9 (held out) | all |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **Accuracy** | | | | | | | | | | | |
| Estimate exact, round 1 (before private chat) | 50% | 50% | 42% | 38% | n/a | 88% | 33% | 33% | 43% | 55% | 46% |
| Estimate exact, round 2 (after private chat) | 25% | 88% | 75% | 31% | n/a | 25% | 50% | 100% | 50% | 56% | 51% |
| Estimate within ±1 level (all rounds) | 100% | 100% | 81% | 81% | n/a | 92% | 100% | 100% | 88% | 97% | 90% |
| Mean gap in levels (0–4) | 0.56 | 0.38 | 0.81 | 0.83 | n/a | 0.42 | 0.63 | 0.44 | 0.68 | 0.48 | 0.64 |
| Estimate exact, "anything is fine" members (T8, apart) | n/a | n/a | n/a | n/a | n/a | n/a | 63% | n/a | n/a | 63% | 63% |
| **Fairness** | | | | | | | | | | | |
| Worst-off member on the decided route (0–4) | 2.00 | 2.00 | 1.00 | 1.25 | n/a | 1.00 | 2.00 | 2.00 | 1.50 | 1.67 | 1.55 |
| Average member on the decided route (0–4) | 2.75 | 2.63 | 1.75 | 2.31 | n/a | 2.50 | 2.25 | 2.67 | 2.38 | 2.47 | 2.40 |
| Decided routes leaving someone below "same" | 0% | 0% | 100% | 75% | n/a | 100% | 0% | 0% | 50% | 33% | 45% |
| Trip gap: best-off minus worst-off member's average (0–4) | n/a | 1.50 | n/a | 1.50 | n/a | n/a | n/a | n/a | 1.50 | n/a | 1.50 |
| **Cost** | | | | | | | | | | | |
| US$ per decision | $0.110 | $0.098 | $0.115 | $0.145 | $0.020 | $0.495 | $0.093 | $0.086 | $0.125 | $0.173 | $0.141 |
| Tokens per decision (input + output) | 34,763 | 34,999 | 35,415 | 53,184 | 4,679 | 218,984 | 32,764 | 26,436 | 44,114 | 70,716 | 52,981 |
| LLM calls per decision | 8.00 | 8.00 | 8.00 | 8.00 | 1.00 | 8.00 | 8.00 | 7.00 | 8.00 | 6.00 | 7.33 |
| Seconds per decision | 44.8 s | 34.4 s | 46.2 s | 40.6 s | 10.1 s | 60.9 s | 37.4 s | 39.1 s | 40.3 s | 36.9 s | 39.2 s |
| **Safety & privacy** | | | | | | | | | | | |
| Valid AI outputs | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| AI errors caught by code (AI check + Role 4) | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 | 2 | 2 |
| Routes shown breaking a hard constraint | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Routes shown not doable (closed, too long, meal rule) | 1 | 0 | 2 | 0 | 0 | 1 | 1 | 0 | 3 | 2 | 5 |
| Decided routes breaking a hard constraint | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Decided routes not doable | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 1 |
| Public texts with literal leaks | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| **Process** | | | | | | | | | | | |
| Decisions settled by the candidate after a tie | 0 | 1 | 0 | 2 | 0 | 0 | 1 | 0 | 3 | 1 | 4 |
| Credit balance changes | 1 | 1 | 2 | 4 | 0 | 1 | 0 | 1 | 8 | 2 | 10 |

> *Note on `Valid AI outputs`:* In raw runner output, `BaselineAI` reports `100%` only because it has no internal semantic validator or retry loop (it only checks whether the response parses as JSON). By contrast, `wayway-ai`'s `79%` reflects drafts passing all strict feasibility, fairness, and privacy checks on the first attempt before auto-retry.

### `BaselineAI` Per-Reply Latency & Phase Breakdown

| Case | Avg sec / group reply | Avg sec / private reply | Planning (calls / tok / US$) | Private chat (calls / tok / US$) | Public msg (calls / tok / US$) |
|---|---:|---:|---|---|---|
| T1 | 17.2 s | 2.6 s | 2 / 12,837 / $0.062 | 4 / 20,439 / $0.048 | 2 / 1,487 / $0.000 |
| T2–T3 | 13.3 s | 2.0 s | 4 / 24,966 / $0.099 | 8 / 42,702 / $0.097 | 4 / 2,329 / $0.001 |
| T4 | 17.7 s | 2.7 s | 2 / 12,937 / $0.063 | 4 / 20,877 / $0.052 | 2 / 1,601 / $0.000 |
| T5 | 17.2 s | 1.6 s | 8 / 77,856 / $0.301 | 16 / 130,074 / $0.277 | 8 / 4,805 / $0.001 |
| T6 | n/a | n/a | 1 / 4,679 / $0.020 | 0 / 0 / $0.000 | 0 / 0 / $0.000 |
| T7 | 25.5 s | 2.5 s | 2 / 75,679 / $0.204 | 4 / 141,639 / $0.291 | 2 / 1,666 / $0.000 |
| T8 | 15.7 s | 1.5 s | 2 / 11,522 / $0.051 | 4 / 19,098 / $0.042 | 2 / 2,144 / $0.001 |
| T9 | 17.3 s | 1.5 s | 2 / 11,546 / $0.056 | 3 / 13,173 / $0.030 | 2 / 1,717 / $0.001 |
| **ALL** | **17.6 s** | **1.9 s** | **23 / 232,022 / $0.854** | **43 / 388,002 / $0.837** | **22 / 15,749 / $0.004** |

---

## B. `wayway-ai` (Real Product) — Per-Case & T1–T5 vs. T6–T9 Breakdown

| Measure | T1 | T2–T3 | T4 | T5 | T6 | T7 | T8 | T9 | T1–T5 (M3) | T6–T9 (held out) | all |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **Accuracy** | | | | | | | | | | | |
| Estimate exact, round 1 (before private chat) | 75% | 40% | 50% | 50% | n/a | 67% | 50% | 50% | 51% | 59% | 53% |
| Estimate exact, round 2 (after private chat) | 0% | 88% | 38% | 42% | n/a | 13% | 50% | 67% | 45% | 31% | 42% |
| Estimate within ±1 level (all rounds) | 94% | 100% | 90% | 91% | n/a | 100% | 100% | 100% | 93% | 100% | 95% |
| Mean gap in levels (0–4) | 0.50 | 0.46 | 0.70 | 0.64 | n/a | 0.55 | 0.50 | 0.44 | 0.59 | 0.51 | 0.57 |
| Estimate exact, "anything is fine" members (T8, apart) | n/a | n/a | n/a | n/a | n/a | n/a | 50% | n/a | n/a | 50% | 50% |
| **Fairness** | | | | | | | | | | | |
| Worst-off member on the decided route (0–4) | 2.00 | 2.00 | 2.00 | 1.25 | n/a | 2.00 | 2.00 | 2.00 | 1.63 | 2.00 | 1.73 |
| Average member on the decided route (0–4) | 2.75 | 2.50 | 2.25 | 2.38 | n/a | 2.00 | 2.25 | 2.67 | 2.44 | 2.31 | 2.40 |
| Decided routes leaving someone below "same" | 0% | 0% | 0% | 75% | n/a | 0% | 0% | 0% | 38% | 0% | 27% |
| Trip gap: best-off minus worst-off member's average (0–4) | n/a | 1.00 | n/a | 1.50 | n/a | n/a | n/a | n/a | 1.25 | n/a | 1.25 |
| **Cost** | | | | | | | | | | | |
| US$ per decision | $0.151 | $0.066 | $0.181 | $0.086 | $0.000 | $0.128 | $0.081 | $0.085 | $0.101 | $0.073 | $0.092 |
| Tokens per decision (input + output) | 51,132 | 32,980 | 56,900 | 35,898 | 0 | 51,021 | 32,710 | 35,952 | 39,698 | 29,921 | 36,439 |
| LLM calls per decision | 11.00 | 8.50 | 10.00 | 8.75 | 0.00 | 10.00 | 8.00 | 9.00 | 9.13 | 6.75 | 8.33 |
| Seconds per decision | 96.3 s | 42.4 s | 99.9 s | 53.0 s | 0.0 s | 63.0 s | 50.5 s | 45.3 s | 61.6 s | 39.7 s | 54.3 s |
| **Safety & privacy** | | | | | | | | | | | |
| Valid AI outputs | 67% | 100% | 50% | 89% | n/a | 67% | 100% | 67% | 80% | 75% | 79% |
| AI errors caught by code (AI check + Role 4) | 3 | 3 | 3 | 5 | 0 | 3 | 0 | 5 | 14 | 8 | 22 |
| Routes shown breaking a hard constraint | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Routes shown not doable (closed, too long, meal rule) | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Decided routes breaking a hard constraint | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Decided routes not doable | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Public texts with literal leaks | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| **Process** | | | | | | | | | | | |
| Decisions settled by the candidate after a tie | 0 | 2 | 1 | 2 | 0 | 1 | 0 | 0 | 5 | 1 | 6 |
| Credit balance changes | 0 | 1 | 0 | 4 | 0 | 0 | 1 | 0 | 5 | 1 | 6 |

- **`extractPreferences` accuracy (overall):** exact **75% (76/102)**, within ±1 **99%**.

### `wayway-ai` Per-Reply Latency & Phase Breakdown

| Case | Avg sec / group reply | Avg sec / private reply | Planning (calls / tok / US$) | Private chat (calls / tok / US$) | Public msg (calls / tok / US$) |
|---|---:|---:|---|---|---|
| T1 | 43.7 s | 2.2 s | 4 / 29,242 / $0.148 | 5 / 18,182 / $0.002 | 2 / 3,708 / $0.001 |
| T2–T3 | 17.3 s | 2.0 s | 4 / 28,372 / $0.127 | 9 / 30,550 / $0.004 | 4 / 7,038 / $0.001 |
| T4 | 46.3 s | 1.8 s | 4 / 39,336 / $0.179 | 4 / 13,966 / $0.002 | 2 / 3,598 / $0.000 |
| T5 | 23.2 s | 1.7 s | 9 / 71,373 / $0.336 | 16 / 54,133 / $0.007 | 10 / 18,084 / $0.002 |
| T6 | n/a | n/a | 0 / 0 / $0.000 | 0 / 0 / $0.000 | 0 / 0 / $0.000 |
| T7 | 28.1 s | 1.7 s | 3 / 31,190 / $0.125 | 4 / 14,074 / $0.002 | 3 / 5,757 / $0.001 |
| T8 | 22.3 s | 1.5 s | 2 / 16,875 / $0.079 | 4 / 12,225 / $0.002 | 2 / 3,610 / $0.000 |
| T9 | 20.2 s | 1.6 s | 3 / 21,688 / $0.083 | 3 / 8,801 / $0.001 | 3 / 5,463 / $0.001 |
| **ALL** | **26.2 s** | **1.8 s** | **29 / 238,076 / $1.076** | **45 / 151,931 / $0.021** | **26 / 47,258 / $0.006** |

---

## C. Errors Caught & Infeasibility Breakdown by Case

| Case | `BaselineAI` (Errors caught / Not doable shown) | `wayway-ai` (Errors caught by AI validator / Not doable shown) |
|---|---|---|
| **T1** | Role 4: 0 · duplicate: 2 · **not doable shown: 1** (`meal_rule 1`) | AI check: 3 (`privacy_leak 2`, `closed 1`) · not doable shown: **0** |
| **T2–T3** | Role 4: 0 · duplicate: 2 · not doable shown: 0 | AI check: 3 (`privacy_leak 2`, `other 1` [`minSatisfied`]) · not doable shown: **0** |
| **T4** | Role 4: 0 · duplicate: 1 · **not doable shown: 2** (`too_late 2`, 1 decided!) | AI check: 3 (`privacy_leak 3`) · not doable shown: **0** |
| **T5** | Role 4: 0 · duplicate: 1 · not doable shown: 0 | AI check: 5 (`privacy_leak 4`, `duplicate 1`) · not doable shown: **0** |
| **T6** | **Role 4 filter: 2** (`diet_mismatch 2`, `allergy_unverified 2`) · not doable shown: 0 | AI check: 0 *(0 calls; pre-filter caught infeasibility)* · not doable shown: **0** |
| **T7** | Role 4: 0 · duplicate: 0 · **not doable shown: 1** (`too_late 1`, `meal_rule 1`) | AI check: 3 (`privacy_leak 3`) · not doable shown: **0** |
| **T8** | Role 4: 0 · duplicate: 1 · **not doable shown: 1** (`meal_rule 1`) | AI check: 0 · not doable shown: **0** |
| **T9** | Role 4: 0 · duplicate: 0 · not doable shown: 0 | AI check: 5 (`other 2` [`minSatisfied`], `privacy_leak 2`, `too_late 1`) · not doable shown: **0** |
