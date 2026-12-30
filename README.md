# Coere Forge benchmarks: LoCoMo

The raw results behind the LoCoMo numbers on [coere.ai](https://www.coere.ai/developer/docs/benchmarks), the scripts that recompute every one of those numbers from the raw rows, and a runner you can use to run the same test yourself on **Coere Forge**, **Mem0 open source** (npm `mem0ai` 3.3.1) and **Mem0 v3 Platform** (api.mem0.ai, v3), with your own keys.

The same runner also takes twelve other memory systems: **Supermemory, Zep, Letta, Cognee, Hindsight, HydraDB, MemOS, EverOS, mem9, Honcho, LangMem** and **Graphiti**. There are no results for them here: see [Other memory systems](#other-memory-systems).

Coere Forge is tested here as a black box: the runner only calls its public HTTP API, the same API any app uses. This repository contains no Coere Forge internals.

## Results

LoCoMo, categories 1 to 4 (1,540 questions over 10 conversations). For every system GPT-4o mini answers and GPT-4o mini judges, with the prompts from Mem0's own evaluation code. The score is the share of answers the judge marked correct (the "J" score of the Mem0 paper).

| System | Run | Correct | Score | Context p50 / p95 | Context tokens per question |
|---|---|---|---|---|---|
| Coere Forge | `af0143c9` | 1,078 / 1,540 | **70.0** | 212 / 823 ms | 1,985 |
| Coere Forge | `7b92e8aa` | 1,067 / 1,540 | 69.3 | 183 / 714 ms | 1,985 |
| Mem0 open source, mem0ai 3.3.1, gpt-4o-mini build | `3730dd52` | 973 / 1,540 | **63.2** | 3,486 / 7,754 ms | 1,403 |
| Mem0 open source, mem0ai 3.3.1, Claude Haiku 5.5 build | `0363416c` | 954 / 1,540 | 61.9 | 1,214 / 2,625 ms | 1,278 |
| Mem0 v3 Platform, GPT-6 Luna build, free plan | `8d1b8777` | 918 / 1,540 | **59.6** | 277 / 462 ms | 955 |

The site shows Coere Forge's better run, 70.0, labelled "best of 2 runs"; both runs are listed above and in `results/`. The site's chart plots the gpt-4o-mini Mem0 open source run; the Claude Haiku 5.5 build run is quoted in the text only.

Per category (judge accuracy, %):

| Run | single-hop (841) | multi-hop (282) | temporal (321) | open-domain (96) |
|---|---|---|---|---|
| Coere Forge `af0143c9` | 70.99 | 68.44 | 76.01 | 45.83 |
| Coere Forge `7b92e8aa` | 71.94 | 63.12 | 74.45 | 46.88 |
| Mem0 open source `3730dd52` | 80.02 | 58.51 | 26.17 | 53.13 |
| Mem0 open source, Haiku build `0363416c` | 81.21 | 60.64 | 14.33 | 56.25 |
| Mem0 v3 Platform `8d1b8777` | 77.53 | 62.41 | 14.33 | 45.83 |

Mem0 open source and Mem0 v3 Platform score higher than Coere Forge on single-hop questions. Most of the overall gap is the temporal category; read "Dates" under Known differences before drawing conclusions from it.

Every number in these tables, and every other LoCoMo figure the site shows (speed-ups, build time, build cost multiples), is recomputed from `results/` by `npm run recompute`, and `npm test` checks each one against the site's constants (`fixtures/site-figures.json`).

## What was run

All runs were made on 9 to 11 December 2026 (UTC) from one location, on Coere's benchmark harness. `src/` is a standalone port of that harness's LoCoMo path: the same steps, prompts, settings and scoring.

| Run | System | Started (UTC) | Finished (UTC) | Conversations at once |
|---|---|---|---|---|
| `af0143c9` | Coere Forge | 2026-12-09 22:44:26 | 22:54:48 | 4 |
| `7b92e8aa` | Coere Forge | 2026-12-09 23:54:49 | 2026-12-10 00:04:38 | 4 |
| `3730dd52` | Mem0 open source (gpt-4o-mini build) | 2026-12-10 01:56:15 | 06:06:38 | 3 |
| `0363416c` | Mem0 open source (Claude Haiku 5.5 build) | 2026-12-11 02:38:29 | 03:42:45 | 3 |
| `8d1b8777` | Mem0 v3 Platform | 2026-12-11 04:21:36 | 05:54:51 | 3 |

### Method

The original LoCoMo method from the Mem0 paper ([arXiv:2504.19413](https://arxiv.org/abs/2504.19413)), as Mem0's evaluation code at [mem0ai/mem0@aae5989](https://github.com/mem0ai/mem0/tree/aae5989/evaluation) runs it. Every setting is in [`config/locomo.json`](config/locomo.json).

1. **Data.** LoCoMo's `locomo10.json` at [snap-research/locomo@cbfbc1d](https://github.com/snap-research/locomo/tree/cbfbc1dba6bc53d00625212a0f22d55ffee7c1fc), SHA-256 `79fa87e9…98ff4`. Categories 1 to 4 (1,540 questions); category 5 (adversarial) is left out, as in the Mem0 paper.
2. **Memory per speaker.** Each conversation becomes two end users, one per speaker, with that speaker's turns as role `user` and the other's as `assistant`, each line `"<speaker>: <text>"`. Sessions are added in order.
   - Mem0 (both products): two messages per add call (add.py's `batch_size`), each with the session's date line as `metadata.timestamp`, and the eval's custom instructions. Mem0 v3 Platform: each add is followed until its event `SUCCEEDED` before the next add is sent, so questions are asked only once memories can be found.
   - Coere Forge: one add call per session (`POST /memories?wait=true`), the turn text plus a shared photo's caption where LoCoMo has one.
3. **Retrieval.** For each question both speakers' memories are fetched at once; the latency recorded is the slower of the two requests.
   - Mem0: search, top 10 per speaker (search.py's `top_k`), so up to 20 memories, listed `"<timestamp>: <memory>"`.
   - Coere Forge: `POST /context` per speaker at the API's default length; its `- [date] text` lines are listed in the same `"<date>: <memory>"` form.
4. **Answer.** GPT-4o mini, temperature 0, with Mem0's `ANSWER_PROMPT` rendered as search.py renders it and sent as the only (system) message.
5. **Judge.** GPT-4o mini, temperature 0, JSON mode, with Mem0's `ACCURACY_PROMPT`. Correct when the reply's JSON label is `CORRECT`.
6. **Retries.** A question whose answer or judge call fails after the SDK's 8 retries is asked again in up to two more passes, 30 s apart, before the conversation's memories are deleted.

`npm run check:prompts` downloads Mem0's evaluation code at aae5989 and checks that the answer prompt, the judge prompt and the custom instructions here are byte for byte Mem0's.

### Figures and how each is defined

- **Score**: correct answers / 1,540 × 100.
- **Context p50 / p95**: nearest-rank percentiles of each question's context latency (the slower speaker's request).
- **Context tokens**: the characters of the context the answer prompt received, divided by 4 and rounded up, averaged over the questions. This is an approximation, the same for every system.
- **Build time (total)**: there is no build-time log, so it is read from the row timestamps. For each of the 10 conversations: from when the run's pool started it (the run's start for the first ones, otherwise the moment a slot freed, which is the previous conversation's last answer) to its first answered question, summed over the conversations. It covers adding both speakers' sessions (and, on Mem0 v3 Platform, waiting until they are searchable) plus one question's answer and judge. Summing per conversation means running more conversations side by side does not shorten it. Coere Forge: 1,523 s and 1,410 s (mean 1,467 s, about 24 min). Mem0 v3 Platform: 14,067 s (about 3 h 54 min). It is not computed for the Mem0 open source runs: their restarts (below) re-added conversations.
- **Build cost** is AI API spend only, with no servers, database or hosting:
  - Coere Forge: its own metered AI spend for the 544 adds, $0.385 and $0.387. Coere metered this; the public API does not expose it.
  - Mem0 open source: the metered OpenAI or Anthropic bill for Mem0's own calls (`run.json` → `build`), plus a clean-run estimate (below).
  - Mem0 v3 Platform: the token counts from the OpenAI usage page of the key Mem0 used for extraction, at GPT-6 Luna's list prices.

  The inputs that are not in the rows are in [`results/external-inputs.json`](results/external-inputs.json), each with its source.

## Known differences and caveats

Please read these before quoting any number.

- **Retrieval is each system's own, not identical.** This is the Mem0 paper's method: each system retrieves its own way. Mem0 returns its top 10 memories per speaker (up to 20, about 1,400 tokens on open source and 955 on Mem0 v3 Platform). Coere Forge returns its context block at the API's default length (about 75 short memories, about 1,985 tokens). The answer prompt, answer model and judge are the same for all.
- **Dates.** As in Mem0's own benchmark method, every system was given each conversation's date when its messages were saved (Mem0 v3 Platform through `metadata.timestamp`; Coere Forge through the harness's clock, which its public `timestamp` now sets the same way). Mem0 open source (mem0ai 3.3.1) has no way to take a date. It was sent the same `metadata.timestamp`, but `add(timestamp)` is Platform-only, so its extraction resolves "yesterday" against the day of the run. That is the SDK as shipped, and it explains most of its low temporal score.
  - Coere Forge's public add call takes `timestamp`, and this runner sends each session's date with it (`"2023-05-08T13:56:00.000Z"` for "1:56 pm on 8 May, 2023", read as UTC). The API dates the add by it exactly as the harness's clock did in the site's runs, so a re-run through the public API dates saves exactly as the published runs did.
- **How Coere Forge was called in the site's runs.** The site's Coere Forge runs went through the developer API's own request handlers on Coere's server, against the production memory store. The request bodies were the ones the public API takes, but the calls did not cross the internet. So Coere Forge's context latency (212 / 183 ms p50) has no internet round trip in it. Mem0 v3 Platform's (277 ms p50) includes the round trip from the harness host to api.mem0.ai. Mem0 open source ran inside the harness process, and its search time includes its OpenAI embedding request(s). When you run Coere Forge with this runner, its latency includes your network path.
- **Best of 2.** Coere Forge ran twice on the full set (70.0 and 69.3); the site shows the better one, labelled "best of 2 runs". Each Mem0 configuration ran once.
- **Mem0 v3 Platform ran once, on the free plan**, with your-own-key (BYOK) extraction on GPT-6 Luna (Mem0's suggested model for OpenAI keys), chosen in Mem0's dashboard. The project kept Mem0's defaults: no graph memory, and no project-level custom instructions (the eval's were sent with each add instead). During the run, Mem0 marked 168 add events `FAILED`. The runner retried them, and 2 of 6,022 adds still failed. Mem0's stats API reported a retrieval limit of 1,000 while the dashboard showed the free plan's 10,000; the run used 3,080 searches. A paid plan, other models or other settings could score differently.
- **Mem0 open source restarts.** The harness host was redeployed by unrelated work during `3730dd52`. Mem0 open source keeps memories in process, so each restart dropped the conversations being added, and they were added again from the start. That inflated its metered bill ($12.68) and run time. The site quotes about $6 as a clean-run estimate and always shows the metered bill beside it. `0363416c` had one redeploy, which repeated about 1,665 of its 7,687 add calls. Its clean estimate is the bill scaled to 6,022 calls ($11.34 × 6,022 / 7,687 = $8.88). In the site's runs, Mem0's `better-sqlite3` dependency ran on Node's built-in `node:sqlite` behind a small shim, with Mem0's code unchanged; this runner installs the real `better-sqlite3`.
- **Concurrency 4 vs 3.** Coere Forge's runs processed 4 conversations side by side and every Mem0 run 3. Start-to-finish run times are therefore not compared anywhere; build time is summed per conversation for that reason.
- **When and where.** All runs: 9 to 11 December 2026, from one location. Hosted services' speed varies with time of day, load and region.
- **Model drift.** OpenAI lists the `gpt-4o-mini-2024-07-18` snapshot, which the `gpt-4o-mini` alias pointed to, as shutting down on 14 January 2027. After that this exact setup cannot be rerun. LLM outputs also vary a little between runs even at temperature 0; the two Coere Forge runs differ by 11 correct answers.
- **Mem0's own published numbers** (92.5% on LoCoMo and 94.4% on LongMemEval for Mem0 v3 Platform, in [mem0ai/memory-benchmarks](https://github.com/mem0ai/memory-benchmarks)) come from a different, modified setup. In that setup a stronger model answers and grades, grading is more lenient (dates within 14 days and durations within 50% count as correct), and the answer model sees up to 200 memories. Those numbers and these measure different things and should not be compared directly. Neither invalidates the other.
- **This runner is a port.** The published runs were made by Coere's harness, not by this exact code. The steps, prompts, settings, retries and scoring are the same, and the tests pin the parts that must match. The rows in `results/` are the harness's, unchanged.

## Reproduce

Requirements: Node.js 22 or later, and keys for the systems you run.

```sh
npm ci
npm test                 # recomputes every site figure from results/ and checks it
npm run recompute        # writes results/*/summary.json and results/figures.json
npm run join             # downloads LoCoMo and writes local/<run>.csv with questions and gold answers
npm run check:prompts    # checks the prompts against Mem0's code at aae5989
```

Run a system (each run writes `runs/<run id>/run.json` and `items.jsonl`):

```sh
export OPENAI_API_KEY=...      # every system: GPT-4o mini answers and judges; Mem0 open source's LLM and embeddings
export COERE_API_KEY=...       # Coere Forge (a key for a new, empty project)
export MEM0_API_KEY=...        # Mem0 v3 Platform (set the extraction model in Mem0's dashboard first)
export ANTHROPIC_API_KEY=...   # only for Mem0 open source with --mem0-llm claude-haiku-5-5

npm run locomo -- --system coere-forge --conversations 1    # a smoke test on one conversation
npm run locomo -- --system coere-forge
npm run locomo -- --system mem0-oss
npm run locomo -- --system mem0-oss --mem0-llm claude-haiku-5-5
npm run locomo -- --system mem0-platform

npm run locomo -- --system mem0-platform --resume runs/<run id>   # carry on after a stop
npm run recompute -- runs/<run id>                                  # your run's score, per category, latency, build time
```

Keys are read from the environment only, sent only in each service's own auth header, and never written to disk or logs. End users are named `conv-26:a`, `conv-26:b` and so on, as in the site's runs (Mem0 v3 Platform's carry the run's tag). Each conversation's users are deleted when it is done; Mem0 v3 Platform's are also cleaned up when the run ends.

### Costs and time to expect

Approximate, from the site's runs at December 2026 list prices. Check current prices and plans.

| | AI cost | Service usage | Time |
|---|---|---|---|
| Answers and judge, any system | about $0.45 to $0.70 of GPT-4o mini (3,080 calls, 3 to 4.5M input tokens) | | |
| Coere Forge | included in the service | 544 adds and 3,080 context calls; fitted the free plan's monthly limits at the time | about 10 to 15 min at 4 conversations at once |
| Mem0 open source, gpt-4o-mini build | about $6 of OpenAI (clean run) | runs locally | 1 to 4 h |
| Mem0 open source, Claude Haiku 5.5 build | about $9 of Anthropic, $0.02 of OpenAI embeddings | runs locally | about 1 h |
| Mem0 v3 Platform, GPT-6 Luna build (BYOK) | about $11.84 of OpenAI on your key | 6,022 adds and 3,080 searches; fitted the free plan at the time | about 1.5 h |

## Other memory systems

The same 1,540 questions, answer and judge prompts, GPT-4o mini as answer model and judge, scoring, latency and build time figures as the runs above, on twelve more systems. Each is set up as its own maker sets it up: the maker's published LoCoMo code where there is some, its documentation where not. The header of each file in `src/engines/hosted/` and `python/` lists the pages followed and every place the run differs from them.

**No results yet.** Coere has not run these systems with this runner. Every adapter is tested on a stand in for its API built from the maker's published reference, and LangMem and Graphiti are tested as the real libraries on a stand in for OpenAI. Supermemory, Zep, Letta and Cognee have also saved, searched and deleted a two session chat on the real service (30 December 2026). The others have not met theirs, so start with `--conversations 1` and look at the answers before a whole run.

### Run one

Put the key in the environment and name the system:

```sh
export OPENAI_API_KEY=...            # every system: answers and judging
export ZEP_API_KEY=...               # the system's own key, from the table below

npm run locomo -- --system zep --conversations 1   # a smoke test on one conversation, 152 questions
npm run locomo -- --system zep                     # all 1,540 questions
npm run recompute -- runs/<run id>                 # score, per category, latency, build time, and what it used

npm run locomo -- --resume runs/<run id>           # carry on after Ctrl+C
npm run locomo -- --clean runs/<run id>            # or delete what it saved at the maker
```

| `--system` | Variables | Where the key is | Account and plan |
|---|---|---|---|
| `supermemory` | `SUPERMEMORY_API_KEY` | [console.supermemory.ai/keys](https://console.supermemory.ai/keys) | Free ($5 of credit a month) |
| `zep` | `ZEP_API_KEY` | [app.getzep.com](https://app.getzep.com), in a project | Free (10,000 credits a month: one whole run) |
| `letta` | `LETTA_API_KEY` | [chat.letta.com](https://chat.letta.com/preferences/api-keys) | Free (holds 3 agents; the run uses 2 at a time) |
| `cognee` | `COGNEE_API_KEY`, `COGNEE_BASE_URL` | [platform.cognee.ai](https://platform.cognee.ai), API Keys, both on that page | Cognee Cloud ($10 of credit to start) |
| `hindsight` | `HINDSIGHT_API_KEY` | [ui.hindsight.ai](https://ui.hindsight.ai), Organization, API Keys | Pay as you go ($5 of credit to start: **add $5** for a whole run) |
| `hydradb` | `HYDRADB_API_KEY`, and `HYDRADB_DATABASE` only if your plan's one database exists already | [dashboard.hydradb.com](https://dashboard.hydradb.com) | Starter credit, or Ship at $25 a month if it runs out |
| `memos` | `MEMOS_API_KEY` | [memos-dashboard.openmem.net](https://memos-dashboard.openmem.net/apikeys/) | Free (servers in China) |
| `everos` | `EVEROS_API_KEY` | [everos.evermind.ai](https://everos.evermind.ai/api-keys) | Free, by EverMind's blog; check its pricing page |
| `mem9` | `MEM9_API_KEY` | [mem9.ai](https://mem9.ai) | **Starter, $9 a month**: Free stops at 1,300 searches (a smoke test fits Free) |
| `honcho` | `HONCHO_API_KEY` | [app.honcho.dev](https://app.honcho.dev/api-keys), a key that can create workspaces | New account ($5 of credit to start) |
| `langmem` | none of its own | | Runs on your machine, needs [uv](https://docs.astral.sh/uv/) |
| `graphiti` | none of its own | | Runs on your machine, needs uv |

A key goes only in its maker's own auth header to the maker's own address, over HTTPS, and redirects are refused. It is never logged or written to a file, and is taken out of any error a maker sends back. LangMem's and Graphiti's processes never get your OpenAI key: their calls go through a small server on 127.0.0.1 that adds it and counts the tokens.

Each conversation gets a new memory named with the run's tag, deleted once its questions are done, and the end of a run deletes anything left. Only Ctrl+C keeps them, so the run can carry on. A run stops itself at half again what it should need of the maker, and at the plan's own limit, with status `capped`.

### Costs and time to expect

For a whole run, by each maker's list prices, read on 22 and 30 December 2026. Check them again. Answers and judging come on top: about $0.45 to $1 of GPT-4o mini. **The times are guesses** (about 45 seconds a session): none has been measured.

| `--system` | Cost of a whole run | Time |
|---|---|---|
| `supermemory` | about $1.12, inside the free credit | about 1 h |
| `zep` | about 6,010 credits, inside the free 10,000 | about 1 h |
| `letta` | $0 | about 25 min |
| `cognee` | about $0.67, inside the starting credit | about 1 h |
| `hindsight` | up to about $6.89 | about 1 h |
| `hydradb` | about $0.15 | about 1 h |
| `memos` | $0 (about 1,130 adds and 3,080 searches) | about 50 min |
| `everos` | $0 if the free plan is as its blog says (1,540 searches) | about 1 h |
| `mem9` | $9 for the month's plan | about 50 min |
| `honcho` | about $0.42, inside the starting credit | about 1 h |
| `langmem` | about $1 to $2 of OpenAI | about 1 h |
| `graphiti` | roughly $7 to $15 of OpenAI (about 5 GPT-6 Luna calls for each of the 5,882 turns) | roughly 4 to 6 h |

### Known differences

Read these with the ones above before quoting a number.

- **One memory or two.** Mem0's method keeps one memory for each speaker. Most of these makers' own LoCoMo code keeps one for the conversation, so their runs do too (all but MemOS and LangMem): each session is added once and each question searches once. The answer prompt is unchanged. Its first list holds the memories, and its second says `(One memory holds both speakers: its memories are all in the first list.)`.
- **How much each returns is its own.** Each search asks for what its maker's LoCoMo code or its default asks for, so the memories and tokens a question reads differ. `recompute` prints both.
- **Dates.** Each system gets every session's date the way it takes one: a date field (Supermemory, Zep, Letta, Hindsight, HydraDB, MemOS, EverOS, Honcho, Graphiti), or in the text where there is none (Cognee's document header, each message on mem9 and LangMem).
- **Waiting.** A session is followed until its memories can be searched before the next is sent, and work a system does after that (Hindsight's consolidation, Honcho's queue and dream) is waited for before the questions. Those waits count in build time, never in latency.
- **Latency.** Hosted systems' includes the internet trip from your machine. LangMem and Graphiti run on your machine, so theirs has none, but it includes their OpenAI embedding request. Waits for a rate limit are left out for all. They run at 4 conversations at once (Letta 2, LangMem and Graphiti 3).
- **Supermemory** follows its memorybench LoCoMo settings, without their "reference date" on a search: the v5 API has no such field.
- **Zep** follows its own LoCoMo code. A session goes as one batch, as its docs now ask for past chats, and photo captions are kept.
- **Letta** is measured as its archival memory store and search, without its agent, which would decide itself what to keep and look up. This is not Letta's own LoCoMo score. Its docs give no size for a passage of chat: six turns is our choice.
- **Cognee** follows its own LoCoMo settings, one session at a time, and only its context is asked for, not its own answer.
- **Hindsight** recalls at the API's default of 4,096 tokens. Its own benchmark asks for 32,768, more than a whole LoCoMo conversation, so its published score is not like for like. A higher setting may score higher.
- **HydraDB** publishes no LoCoMo code we found, so the run follows its docs' recommended query for memories.
- **MemOS** follows its own evaluation code: a memory for each speaker, 20 facts a search. Its published scores use other answer models.
- **EverOS** searches with `hybrid`, the API's default. EverMind's published score uses its slower `agentic` search.
- **mem9** publishes no LoCoMo code. It takes facts from `user` messages only, so both speakers are sent as `user` with their names in the text.
- **Honcho** gives the context for both speakers and the shared model answers. Honcho's own score has its chat agent answer.
- **LangMem** names no default model, so GPT-4o mini builds its memories, as in Mem0's evaluation of LangMem and in the Mem0 open source run here. Everything else is its default, on LangGraph's in memory store.
- **Graphiti** keeps every default, its own build model included (GPT-6 Luna in 1.0.1), with FalkorDB embedded as the database. One episode a turn, as its own evaluation adds a chat. Zep Cloud is a different product from the same company.
- **Memories in process.** LangMem's and Graphiti's memories live in the run's own process: a resumed run adds its unfinished conversations again, and that cost is in its bill.

Not included: Memobase (its hosted sign up is gone), MemMachine (hosted from about $79 a month, or run its servers yourself), Memori (saves only through its own wrapper around a model call), MemU (no published HTTP reference), Backboard (no plain memory search), and systems with no public API.

## Repository layout

```
config/locomo.json          every setting of the runs
src/                        the runner: dataset, Mem0's prompts, scoring, the systems, the CLI
  engines/coere-forge.ts    Coere Forge through its public API
  engines/mem0-oss.ts       mem0ai 3.3.1, set up as Mem0's LoCoMo eval
  engines/mem0-platform.ts  api.mem0.ai v3, the same call pattern
  engines/hosted/           the ten other hosted systems, one file each
  engines/python.ts         starts LangMem and Graphiti (python/) and talks to them
  engines/openai-meter.ts   passes their OpenAI calls on and counts what they cost
  figures.ts                every published figure, from results/
python/                     LangMem and Graphiti, with pinned versions
scripts/                    recompute, join (adds LoCoMo's text locally), check:prompts
test/                       the recomputation against the site's constants, the method, and every system on a stand in for its API
fixtures/site-figures.json  the site's constants, copied from its source
results/<run>/run.json      settings, models, versions, start and end, usage
results/<run>/items.jsonl.gz  one row per question
results/<run>/summary.json  recomputed by npm run recompute
results/8d1b8777/platform-timings.json.gz  each Mem0 v3 Platform add's request time and time until searchable
results/external-inputs.json  figures not in the rows, with their sources
results/figures.json        every headline figure, recomputed
```

Each row of `items.jsonl.gz`: `question_id` (`conv-26:q003` is the 3rd entry of conversation conv-26's `qa` list in LoCoMo), `category`, `answer` (the answer model's reply), `verdict` (judged correct), `judge_reply`, `f1` and `bleu1` (LoCoMo's token F1 and Mem0's BLEU-1, recorded but used by no headline figure), `latency_ms`, `context_tokens`, `memories` (both speakers together), `answer_micros` and `judge_micros` (cost in millionths of a dollar), `saved_at_ms` (when the row was saved; build time reads it).

### What is not included, and why

- **LoCoMo's questions and gold answers.** LoCoMo is licensed CC BY-NC 4.0, so this repository does not redistribute it. Rows carry question ids; `npm run join` downloads the file from its pinned commit, checks its hash and adds the text locally.
- **The retrieved context text.** Rows keep its size (`context_tokens`, `memories`), not its text, for every system alike.
- **Coere Forge's internals.** How Coere Forge builds and ranks memory is not part of this benchmark and is not described here. It is measured only through its public API.
- **Other runs the site mentions:** the LongMemEval_S run (`a54bd478`), the full-context baseline (`b2345fda`, 73.0) and published third-party scores. They are outside this LoCoMo comparison of the three systems above. Two site constants come from `b2345fda` (the 23,386-token full conversation and the 73.0 ceiling); `npm test` does not cover them.

## Recomputation status

`npm test` recomputes every LoCoMo figure the site takes from these five runs. All match the site's constants exactly, except two, both pinned in `test/recompute.test.ts`:

- Memories per Coere Forge question: the site says "about 76"; the rows give 75.4 (the mean over both runs).
- `0363416c`'s start-to-finish time, kept but not shown on the site: 3,855 s there, 3,856 s from its recorded start and finish (3,855.7 s).

## Reporting a problem

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License and attribution

- The code and results in this repository: MIT, see [LICENSE](LICENSE).
- Mem0's answer prompt, judge prompt and custom instructions (`src/prompts.ts`, `src/engines/mem0-oss.ts`) are from [mem0ai/mem0](https://github.com/mem0ai/mem0) at aae5989, Apache License 2.0; see [NOTICE](NOTICE).
- The Porter stemmer used by LoCoMo's F1 (`src/porter.ts`) is a port of NLTK's (Apache License 2.0).
- LoCoMo is © its authors, CC BY-NC 4.0; it is downloaded at run time, not included.
- Other names belong to their owners, and none of them endorses this.
- "Mem0" is a trademark of its owner. Mem0 v3 Platform and Mem0 open source were run by Coere, and this is not an evaluation by or endorsed by Mem0.

## Citation

```bibtex
@inproceedings{maharana2024locomo,
  title     = {Evaluating Very Long-Term Conversational Memory of LLM Agents},
  author    = {Maharana, Adyasha and Lee, Dong-Ho and Tulyakov, Sergey and Bansal, Mohit and Barbieri, Francesco and Fang, Yuwei},
  booktitle = {Proceedings of the 62nd Annual Meeting of the Association for Computational Linguistics (ACL)},
  year      = {2024},
  note      = {arXiv:2402.17753}
}

@article{chhikara2025mem0,
  title   = {Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory},
  author  = {Chhikara, Prateek and Khant, Dev and Aryan, Saket and Singh, Taranjeet and Yadav, Deshraj},
  journal = {arXiv preprint arXiv:2504.19413},
  year    = {2025}
}
```
