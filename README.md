# WayWay: an AI mediator for group trip planning

**People stay silent, so the AI speaks up for them.**
WayWay is a web app for groups of friends (4 to 10 people) planning a trip together. Each member tells WayWay privately
what they like and what they cannot do; in the group chat, WayWay proposes options that make the trade-offs visible,
refines them from everyone's private feedback, and lets the group decide by vote. Diets, allergies, budgets and opening
hours are never left to the model: **the LLM proposes, the code decides.**

*Human-AI Interaction & Collaboration 2026 · Group 5*

---

## Contents
- [Why WayWay](#why-wayway) · [How it works](#how-it-works) · [Architecture](#architecture)
- [Getting started](#getting-started) · [Scripts](#scripts) · [Project structure](#project-structure)
- [AI module](#ai-module) · [Decision logic](#decision-logic) · [Cities and places](#cities-and-places)
- [Privacy and safety](#privacy-and-safety) · [Evaluation](#evaluation) · [Limitations](#limitations)
- [Documentation](#documentation) · [Team](#team) · [Credits and references](#credits-and-references)

## Why WayWay
Group trips often fall on one person, who plans, books and takes the blame, while the others clash over budgets,
diets and sleep rhythms. When it is time to choose, everyone stays polite: *"Where should we eat?"*, *"Anything is fine."*
In our interviews, 6 of 7 experienced travellers struggled with exactly this. Existing tools let a group plan together,
but none resolves disagreements between members; at best they settle them by majority vote.

## How it works
1. **Create a trip** and invite friends with a link. Pick the city (Tokyo or Paris).
2. **Onboarding interview, in private.** WayWay asks about interests, pace, sleep, diet, allergies and budget.
   Diets, allergies and budgets are only *proposed* on a confirmation card: nothing is saved until the member confirms.
3. **Ask in the group chat:** `@WayWay what should we do tomorrow afternoon?` WayWay first agrees on **when**
   ("I suggest 14:00-17:30, ok?"), then proposes **what**.
4. **Option cards** (Spot Suggestions): **A** the best for the group, **B** the fairest (the least happy member as happy
   as possible) and, when tastes really differ, **C** a split into two sub-groups that meet again at a rendezvous,
   only if everyone concerned agrees.
5. **Private feedback, up to 3 rounds.** Each member tells WayWay privately what they think ("too much walking, but I'd
   love a museum"). WayWay never recommends an option in private, answers questions with the card facts only, and
   revises the options. A round ends at its deadline (30 min) or as soon as everyone has reacted.
6. **Final vote** on 5 levels (*must go* → *definitely no*). Members who compromised earn **fairness credits** that
   weigh a little more in the next decisions.
7. **Itinerary and map:** the decision becomes the itinerary, shown on a Google map with walking routes and place cards.

## Architecture
![WayWay architecture](docs/images/architecture.png)

- **Frontend:** Next.js 16 (App Router), React 19, TypeScript, Tailwind.
- **Server:** Next.js route handlers (`src/app/api`) call two modules and nothing else talks to the model:
  - the **AI module** (`wayway-ai/lib/ai`): everything that needs language, through OpenRouter;
  - the **decision logic** (`src/lib/logic`): deterministic TypeScript for constraints, ranking, votes, credits, itinerary.
- **Database:** Supabase (Postgres, Auth, Realtime chat, row-level security). Shared types: `src/contracts/contract.ts`.
- **Places:** one dataset per city in `data/` (listed in `data/cities.json`). Google Maps only displays places.

## Getting started

### Prerequisites
- Node.js 20+ (22 recommended) and npm.
- A Supabase project (or a local one with Docker, see below).
- Optional: an OpenRouter key (real AI) and Google Maps keys (map page). Without them the app still runs:
  `WAYWAY_AI_MODE=mock` (the default) uses a fake AI, and the map shows "Map not configured".

### Install and run
```bash
npm install
cp .env.example .env.local      # fill in the values (see below)
npm run dev                     # http://localhost:3000 (port 3000: the Google browser key only works there)
```
Then sign up, create a trip, or join the demo trip at `http://localhost:3000/join/tokyo26` (created by `npm run seed`).

### Environment variables (`.env.local`, never committed)
| Variable | What it is |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase project (Project Settings → API) |
| `SUPABASE_SERVICE_ROLE_KEY` | **Server only.** Bypasses row-level security: never share it, never use it in the browser |
| `SUPABASE_DB_URL` | Database connection string, for `npm run db:push` (migrations) |
| `WAYWAY_AI_MODE` | `mock` (default, free, no key) or `real` (calls the AI module) |
| `OPENROUTER_API_KEY` | Needed when `WAYWAY_AI_MODE=real` |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`, `NEXT_PUBLIC_GOOGLE_MAP_ID` | Map page (browser key restricted to `localhost:3000`) |
| `GOOGLE_MAPS_SERVER_KEY` | Places details and walking routes (server only) |

Optional model overrides: `WAYWAY_MODEL_REASONING` (default `anthropic/claude-sonnet-5.5`) and `WAYWAY_MODEL_FAST`
(default `anthropic/claude-haiku-5.5`).

### Local database (optional, Docker)
`npm run local:start` starts a local Supabase; put its URL and keys in `.env.development.local` and `npm run dev` uses it.
`npm run local:reset` re-applies every migration. Details: [`supabase/note.md`](supabase/note.md).

## Scripts
| Area | Command | What it does |
|---|---|---|
| App | `npm run dev` / `build` / `start` / `lint` | Develop, build, serve, lint |
| Database | `npm run db:push` | Apply new migrations to the cloud database (affects the whole team) |
| | `npm run db:types` | Regenerate `src/lib/db/database.types.ts` |
| | `npm run seed` / `seed:itinerary` | Demo trip `tokyo26` / a demo itinerary for the map |
| | `npm run check:privacy` | Automatic test: a member cannot read another member's private data |
| AI (real model, needs a key) | `npm run smoke:ai` | Whole AI flow without a database (~16 calls): interview → time → options → feedback → revision → vote → itinerary |
| | `npm run smoke:ai -- --fake-llm` | Same flow with a fake model: free, no network |
| Logic & evaluation | `npm run test:logic` | Unit and integration tests of the decision logic |
| | `npm run eval:offline` | Decision scenarios with fixed votes |
| | `npm run eval:ai` (`-- --baseline` / `--mock`) | Persona scenarios through the full pipeline; results in `eval/results/` |
| Maps | `npm run match:places -- --city Paris --limit 95` | Find Google Place IDs for a city's best known spots |
| | `npm run check:google` | Tests the Google safety counter (counts, stops at the daily limit, server only); never calls Google |

The AI module has its own scripts (run them in `wayway-ai/`): `npm run try:mock`, `npm run try`, `npm run try:interview`,
`npm run try:city` (options for a city built from OpenStreetMap), `npm run city:fetch -- <city>` / `city:convert -- <city>`.

## Project structure
```
src/
  app/                 pages (trip creation, interview, trip hub, map, me) and API routes (/api/chatbox, /api/private, ...)
  components/          UI: group chat, Spot Suggestions panel, interview, map, trip creation
  contracts/           contract.ts: the shared types (Spot, Trip, Option, Vote, ...)
  lib/
    ai/                switches between the mock and the real AI module (WAYWAY_AI_MODE)
    logic/             decision logic: constraints, ranking, voting, credits, itinerary, evaluation
    chatbox-*/         services behind the routes: @WayWay, rounds, private feedback, vote
    cities.ts          cities and their spots (data/cities.json)
wayway-ai/             AI module: prompts, validation, OpenRouter client, test scripts
data/                  cities.json, spots_tokyo.json, spots_paris.json, spots_evidence.json (allergens)
eval/                  persona scenarios, AI evaluation runner, smoke test
supabase/migrations/   database schema
docs/                  feature docs (below)
```

## AI module
`wayway-ai/lib/ai`: every call is a **forced tool call** with a JSON schema, **checked by code**, with **one retry**
that shows the model its exact errors, then a safe fallback. Details: [`wayway-ai/README.md`](wayway-ai/README.md).

| Function | Model | What it does |
|---|---|---|
| `interview` | Haiku 5.5 | Onboarding interview in 6 topics; proposes diet, allergies and budget on a card |
| `extractPreferences` | Haiku 5.5 | Private chat during rounds: preference statements, a reaction per option, answers from the card facts |
| `negotiateSlot` | Haiku 5.5 | Agrees on *when* before *what* ("ok", "rather 15:00-18:00") |
| `generateOptions` / `reviseOptions` | Sonnet 5.5 | 4 to 5 candidate options with a satisfaction estimate per member; revision uses the real reactions |
| `writeMessage` | Haiku 5.5 | WayWay's group messages, written from facts computed by code |

- **Context engineering:** member aliases, data in XML tags, private data in separate tags, an injection guard, at most
  40 relevant spots per call, and facts the model is bad at (latest start time of each visit) computed by code.
- **Prompt versions v1 to v9**, each with what changed, why and its measured results: [`wayway-ai/PROMPTS_LOG.md`](wayway-ai/PROMPTS_LOG.md).
- **Cost:** a full decision is about 16 calls, under €0.25 (about €0.02 per options call).

## Decision logic
`src/lib/logic`: pure TypeScript, no AI: hard-constraint filter (diet, allergens, budget), option ranking
(**A** best weighted total, **B** highest minimum satisfaction, **C** split), vote rules (quorum, extension, tie revote,
daily "definitely no" limit, split consent), fairness credits and the itinerary.
How it plugs into the routes: [`docs/logic-integration.md`](docs/logic-integration.md).

## Cities and places
- **Tokyo:** dataset of 39 spots, with checked allergen evidence (`data/spots_evidence.json`).
- **Other cities (Paris):** built once from an **OpenStreetMap** snapshot by `wayway-ai/scripts/osm-city.ts`; the app
  never calls OpenStreetMap live. Paris: 330 spots, 87% with real opening hours, often per weekday (the Louvre is closed
  on Tuesday). Prices and visit lengths are estimated by category; allergens are unknown, so food spots are marked
  "allergy not verified" and WayWay reminds the member privately.
- **Google Maps** only displays places (map, walking routes, place cards); its terms allow storing Place IDs only.

Adding a city: [`docs/cities.md`](docs/cities.md).

## Privacy and safety
- Allergies, budgets, private notes and private messages are protected by **row-level security**: only the member and
  the server can read them (`npm run check:privacy` tests it).
- Sensitive preferences are tagged `[private]`; every group-visible text is **scanned for private words** before it is posted.
- WayWay **never recommends** an option in private and never says who voted or who refused a split. The only name it may
  show is the member favored by fairness credits ("Mia's choice is favored a little this time"), never with numbers.
- Constraints detected by the AI are **only proposed**: the member confirms them on a card.
- A per-member limit on AI messages protects the shared API key; daily counters keep Google calls inside the free tier.

## Evaluation
Persona scenarios (`npm run eval:ai`, 3 runs × 8 decisions) compared with a rule-based baseline, plus end-to-end tests in
the app with several accounts. Full method and results: [`docs/evaluation.md`](docs/evaluation.md).

| Measure (3 runs) | WayWay | Baseline |
|---|---|---|
| Unsafe options shown / decided | **0 / 0** | 0 / 0 |
| Group-visible texts with a private-information leak | **0** | 0 |
| AI estimate = member's rating (exact, round 1 → round 2) | **53% → 62%** | 40% |
| AI estimate within one level | **91%** | 77% |
| AI answers valid on the first try (the rest fixed by one retry) | 83% | n/a |

The model made mistakes in every run, yet no unsafe option reached the group: the code checks caught them.

## Limitations
- Splits are proposed in most runs but not always; similar options often tie (the tie rule then picks the candidate).
- Only Tokyo is hand-checked; OpenStreetMap cities rely on estimated prices and visit lengths, and allergens are never verified.
- Cities are prepared in advance; preparing a city automatically when a trip is created there is future work.
- Other members' browsers see an early round end when they come back to the tab (no live push yet).
- The evaluation uses scripted personas and small app tests, not a study with real groups.

## Documentation
| Doc | Topic |
|---|---|
| [`docs/navigation.md`](docs/navigation.md) | How the pages fit together (header, interview-first rule, AI switch) |
| [`docs/summary1111.md`](docs/summary1111.md) | Web skeleton, accounts, onboarding interview |
| [`docs/map.md`](docs/map.md) | Trip map: Google Maps, itinerary, place cards, location sharing, usage limits |
| [`docs/logic-integration.md`](docs/logic-integration.md) | Decision logic and how the routes call it |
| [`docs/evaluation.md`](docs/evaluation.md) | Evaluation plan, scenarios and results |
| [`docs/cities.md`](docs/cities.md) | Cities from OpenStreetMap |
| [`wayway-ai/README.md`](wayway-ai/README.md) · [`PROMPTS_LOG.md`](wayway-ai/PROMPTS_LOG.md) | AI module and prompt versions |
| [`supabase/note.md`](supabase/note.md) | Database, migrations, local Supabase |

## Team
Group 5, Human-AI Interaction & Collaboration 2026.

**Members:** Simon Gelbart · Quentin Tallot · 蘇英傑 · 劉奕宏

| Role | Area |
|---|---|
| 1 · Frontend: entry & chat | Web skeleton, accounts, trip creation, onboarding interview UI, group chat |
| 2 · Frontend: decision & itinerary | Option cards and votes, itinerary, map |
| 3 · AI | Prompts and AI module, privacy checks, cities from OpenStreetMap |
| 4 · Logic & evaluation | Spots dataset, constraints, ranking, votes, fairness credits, evaluation |

## Credits and references
- Place data for cities other than Tokyo © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
  available under the Open Database License (ODbL). Maps, routes and place details by Google Maps Platform.
- Papachristou, M., Yang, L., & Hsu, C.-C. (2025). *Leveraging large language models for collective decision-making.*
  arXiv:2311.04928.
- Tessler, M. H., Bakker, M. A., et al. (2024). *AI can help humans find common ground in democratic deliberation.*
  Science, 386(6719), eadq2852.
