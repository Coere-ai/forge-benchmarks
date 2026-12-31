# Coere Forge benchmarks: LoCoMo

The raw results behind the LoCoMo numbers on [coere.ai](https://www.coere.ai/developer/docs/benchmarks): every question's answer and grade from every run, the scripts that recompute each published number from them, and the runner, so you can run the same test with your own keys.

There are results for **Coere Forge, Cognee, Supermemory, Zep, Letta archival search, Mem0 open source** and **Mem0 v3 Platform**. The runner also takes eight systems we have not run: Hindsight, HydraDB, MemOS, EverOS, mem9, Honcho, LangMem and Graphiti.

Coere makes Coere Forge, so this is a maker testing its own product against others. That is why every answer is here to check. The repository does not describe how Coere Forge works inside.

## Results

LoCoMo, categories 1 to 4: 1,540 questions over 10 long conversations. For every system GPT-4o mini answers and GPT-4o mini grades, with the prompts from Mem0's own evaluation code. The score is the share of answers graded correct.

| System | Run | Correct | Score | Against Coere Forge 4.0 |
|---|---|---|---|---|
| **Coere Forge 4.0** | `f4-run-2` | 1,221 | **79.3** | |
| **Coere Forge 4.0** | `f4-run-1` | 1,211 | 78.6 | |
| Cognee | `82ab7df5` | 1,199 | 77.9 | level |
| Supermemory | `d4a7de3f` | 1,196 | 77.7 | level |
| Zep | `dd1596ff` | 1,187 | 77.1 | level |
| Letta archival search | `53ac4552` | 1,147 | 74.5 | Coere Forge clearly ahead |
| Mem0 open source, GPT-4o mini build | `3730dd52` | 973 | 63.2 | Coere Forge clearly ahead |
| Mem0 open source, Claude Haiku 5.5 build | `0363416c` | 954 | 61.9 | Coere Forge clearly ahead |
| Mem0 v3 Platform | `8d1b8777` | 918 | 59.6 | Coere Forge clearly ahead |

Coere Forge 4.0's score is with original messages on, a setting that is off by default. It comes from our own test setup, not the live service: see [Coere Forge 4.0's two sets of runs](#coere-forge-40s-two-sets-of-runs).

Time to do the whole benchmark: building memory from all ten conversations, then all 1,540 searches.

| System | Build | Searches | Total | Coere Forge is |
|---|---|---|---|---|
| **Coere Forge 4.0** (mean of 3 live runs) | 1,246 s | 320 s | **1,566 s** (26 min) | |
| Letta archival search | 2,997 s | 573 s | 3,570 s | 2× faster |
| Cognee | 8,195 s | 4,853 s | 13,048 s | 8× faster |
| Supermemory | 13,531 s | 863 s | 14,394 s | 9× faster |
| Mem0 v3 Platform | 14,067 s | 467 s | 14,534 s | 9× faster |
| Zep | 47,337 s | 582 s | 47,919 s | 30× faster |

Multiples are rounded down. Free plan limits slowed Zep, Supermemory and Letta, so a paid plan may be faster: see [Limits](#limits-of-the-comparison). Mem0 open source has no clean build time, because its runs restarted part way.

Search time and the text sent to the answering model, per question:

| System | Search p50 / p95 | Tokens per question |
|---|---|---|
| **Coere Forge 4.0** | **156 / 485 ms** | 1,441 |
| Mem0 v3 Platform | 277 / 462 ms | 955 |
| Zep | 311 / 692 ms | **733** |
| Letta archival search | 340 / 553 ms | 1,203 |
| Supermemory | 521 / 800 ms | 3,578 |
| Mem0 open source, Claude Haiku 5.5 build | 1,214 / 2,625 ms | 1,278 |
| Cognee | 2,449 / 6,476 ms | 7,906 |
| Mem0 open source, GPT-4o mini build | 3,486 / 7,754 ms | 1,403 |

Coere Forge's searches did not cross the internet and every hosted system's did, so part of each gap is the trip.

Cost to build memory for the whole benchmark. The two kinds of cost are not the same thing, so do not divide one by the other:

| System | AI cost of the build | List price of the maker's service |
|---|---|---|
| **Coere Forge 4.0** | **about $0.26** ($0.21 metered, about $0.05 estimated) | |
| Mem0 open source, GPT-4o mini build | about $6 (clean run estimate; $12.68 metered with restarts) | |
| Mem0 open source, Claude Haiku 5.5 build | about $8.88 (clean run estimate; $11.34 metered with a restart) | |
| Mem0 v3 Platform, GPT-6 Luna on our own key | about $11.84 | free plan |
| Letta archival search | not shown to us | $0 |
| Supermemory | not shown to us | $1.12 |
| Cognee | not shown to us | $1.28 |
| Zep | not shown to us | $15.27 (6,108 credits at $25 for 10,000; the run fitted the free plan) |

### Where Coere Forge won

- **Accuracy against Mem0 and Letta archival search.** The lead holds in both runs, question by question (z of 11.2 to 13.6 against Mem0, 3.75 and 4.35 against Letta; above 1.96 is significant at 5%).
- **Time.** It finished the whole benchmark 2× to 30× sooner than the five systems with a clean time.
- **Typical search time.** The lowest p50 of all, 156 ms.
- **AI cost of building memory against Mem0**, the only other system whose AI cost we could see: 23×, 34× and 45× less than Mem0 open source on GPT-4o mini, on Claude Haiku 5.5, and Mem0 v3 Platform.

### Where it did not

- **Accuracy against Cognee, Supermemory and Zep is level.** Coere Forge scored 1.4 to 2.2 points higher at its best, which is within noise (z of 0.7 to 1.9). A rerun could change the order.
- **Zep, Mem0 and Letta send fewer tokens.** Zep sends about half as many.
- **Zep and Supermemory did better on multi-hop and open-domain questions**, and Cognee slightly better on single-hop: see the table below.
- **Mem0 v3 Platform's slowest searches were slightly faster** (p95 of 462 ms against 485 ms).
- **Letta lists no charge** for storing or searching passages.

Correct answers by category, %:

| Run | single-hop (841) | multi-hop (282) | temporal (321) | open-domain (96) |
|---|---|---|---|---|
| Coere Forge 4.0 `f4-run-1` | 86.7 | 62.1 | 81.6 | 46.9 |
| Coere Forge 4.0 `f4-run-2` | 86.4 | 67.0 | 80.1 | 50.0 |
| Cognee `82ab7df5` | 87.0 | 67.0 | 74.1 | 41.7 |
| Supermemory `d4a7de3f` | 86.1 | 70.6 | 69.2 | 53.1 |
| Zep `dd1596ff` | 83.5 | 72.3 | 72.3 | 51.0 |
| Letta archival search `53ac4552` | 86.1 | 58.5 | 68.5 | 39.6 |
| Mem0 open source `3730dd52` | 80.0 | 58.5 | 26.2 | 53.1 |
| Mem0 open source, Haiku build `0363416c` | 81.2 | 60.6 | 14.3 | 56.2 |
| Mem0 v3 Platform `8d1b8777` | 77.5 | 62.4 | 14.3 | 45.8 |

Every number here is recomputed from `results/` by `npm run recompute`, and `npm test` checks each one.

## What was run

Fourteen runs, 9 to 31 December 2026. `src/` is the runner. It made the four runs of 30 December on Cognee, Supermemory, Zep and Letta. The Mem0 runs and the live Coere Forge runs were made on Coere's own harness, which `src/` is a port of: the same steps, prompts, settings and scoring. `f4-run-1` and `f4-run-2` were made in our own test setup, with the same questions, prompts, models and scoring.

| Run | System | Started (UTC) | Finished (UTC) | Conversations at once |
|---|---|---|---|---|
| `f4-run-1`, `f4-run-2` | Coere Forge 4.0, finished engine, our test setup | 2026-12-31 | 2026-12-31 | not recorded |
| `ad47a1fe` | Coere Forge 4.0, live service | 2026-12-29 19:28:36 | 19:37:35 | 4 |
| `ae14a005` | Coere Forge 4.0, live service | 2026-12-29 19:38:21 | 19:47:29 | 4 |
| `284f9bc6` | Coere Forge 4.0, live service | 2026-12-30 03:29:57 | 03:38:14 | 4 |
| `53ac4552` | Letta archival search | 2026-12-30 18:04:09 | 18:43:12 | 2 |
| `82ab7df5` | Cognee | 2026-12-30 18:11:39 | 18:58:56 | 4 |
| `d4a7de3f` | Supermemory | 2026-12-30 18:15:28 | 19:33:14 | 4 |
| `dd1596ff` | Zep | 2026-12-30 18:21:29 | 21:54:54 | 4 |
| `af0143c9` | Coere Forge 1.0 | 2026-12-09 22:44:26 | 22:54:48 | 4 |
| `7b92e8aa` | Coere Forge 1.0 | 2026-12-09 23:54:49 | 2026-12-10 00:04:38 | 4 |
| `3730dd52` | Mem0 open source (GPT-4o mini build) | 2026-12-10 01:56:15 | 06:06:38 | 3 |
| `0363416c` | Mem0 open source (Claude Haiku 5.5 build) | 2026-12-11 02:38:29 | 03:42:45 | 3 |
| `8d1b8777` | Mem0 v3 Platform | 2026-12-11 04:21:36 | 05:54:51 | 3 |

### Why the comparison is fair

- **The same test for all.** The same 1,540 questions, the same answering model, the same grader, the same prompts (Mem0's, not ours) and the same scoring code.
- **Each system set up its maker's way**, from the maker's own LoCoMo code where there is some and its documentation where not. Each of the hosted ones ran on the maker's own service. We did not tune any of them.
- **Each system retrieves its own way**, as in the Mem0 paper: how much it returns for a question is its choice, and the tables show it.
- **Rate limits do not count as slow searches.** A search's time leaves out any wait for a limit. Build time includes such waits.

| System | How it was set up |
|---|---|
| Cognee | Cognee Cloud. Its own LoCoMo settings: one dataset a conversation, hybrid retrieval with 20 passages, 20 entities and 20 facts. |
| Supermemory | Hosted API v5, Free plan. The LoCoMo settings of its own memorybench: one namespace a conversation, one document a session, hybrid search with 30 results. |
| Zep | Zep Cloud, Free plan. Its own LoCoMo code: one graph a conversation, 15 edges and 5 nodes a question with the cross encoder reranker. Sessions go through the Batch API, as its docs ask for past chats. |
| Letta archival search | Letta's hosted API, Free plan. Its archival store and the agent's own search tool, with no agent deciding what to keep or look up, so this is not a score for Letta's agents. A passage is six turns, our choice, as Letta's docs give no size. |
| Mem0 open source | `mem0ai` 3.3.1, set up as Mem0's own LoCoMo evaluation: top 10 memories for each speaker. |
| Mem0 v3 Platform | api.mem0.ai v3, free plan, GPT-6 Luna on our own key (Mem0's suggested model for OpenAI keys), top 10 for each speaker. |
| Coere Forge | Its context call at the default length, once for each speaker. For 4.0's scores, original messages were on. |

Every place a run differs from its maker's code is under [Known differences](#known-differences) and in the header of its file in `src/engines/`.

### Coere Forge 4.0's two sets of runs

- **Scores, tokens and build cost** come from `f4-run-1` and `f4-run-2`: the finished 4.0 engine in our own test setup on 31 December, with original messages on. Each is a fresh build and all 1,540 questions. The setup kept each answer and grade but not each question's time, tokens or cost, so those are null in the rows and `run.json` has the run's token count.
- **Times** come from three runs on the live service, `ad47a1fe`, `ae14a005` and `284f9bc6`, made before original messages existed. They scored 67.5, 69.1 and 69.8. We have not timed the finished engine on the live service, so its real times may differ.
- **Settings were chosen on five of the ten conversations** (conv-26, 30, 41, 42 and 43), trying several versions of the engine. The other five were not used for that. They scored 78.7 and 79.6, against 78.6 and 79.0 on the five that were.

### Coere Forge 1.0

The site quoted two runs of version 1.0 until 4.0: 70.0 (`af0143c9`: p50 212 ms, p95 823 ms, build 1,523 s, $0.385) and 69.3 (`7b92e8aa`: 183 ms, 714 ms, 1,410 s, $0.387), with about 1,985 tokens a question. Their rows are here too.

### Method

The original LoCoMo method from the Mem0 paper ([arXiv:2504.19413](https://arxiv.org/abs/2504.19413)), as Mem0's evaluation code at [mem0ai/mem0@aae5989](https://github.com/mem0ai/mem0/tree/aae5989/evaluation) runs it. Every setting is in [`config/locomo.json`](config/locomo.json).

1. **Data.** LoCoMo's `locomo10.json` at [snap-research/locomo@cbfbc1d](https://github.com/snap-research/locomo/tree/cbfbc1dba6bc53d00625212a0f22d55ffee7c1fc), SHA-256 `79fa87e9…98ff4`. Categories 1 to 4 (1,540 questions); category 5 (adversarial) is left out, as in the Mem0 paper.
2. **Memory per speaker.** Each conversation becomes two end users, one per speaker, with that speaker's turns as role `user` and the other's as `assistant`, each line `"<speaker>: <text>"`. Sessions are added in order. Cognee, Supermemory, Zep and Letta keep one memory for the conversation instead, as [explained below](#known-differences), so each session is added once and each question searches once.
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
- **Build time (total)**: there is no build-time log, so it is read from the row timestamps. For each of the 10 conversations: from when the run's pool started it (the run's start for the first ones, otherwise the moment a slot freed, which is the previous conversation's last answer) to its first answered question, summed over the conversations. It covers adding both speakers' sessions (and, on Mem0 v3 Platform, waiting until they are searchable) plus one question's answer and judge. Summing per conversation means running more conversations side by side does not shorten it. It is not quoted for the Mem0 open source runs: their restarts (below) added conversations again. Time our own runner was stopped (`pauses` in `run.json`) is taken out: 20 s for each of the four conversations open when Zep's run was stopped.
- **Search time (total)**: every question's context latency, added up.
- **Against Coere Forge**: each system is matched with Coere Forge question by question (McNemar's test). z is (only Coere Forge right − only the other right) / √(their sum). A lead is called clear only when z is above 1.96 against both Coere Forge runs.
- **Build cost** is AI API spend only, with no servers, database or hosting:
  - Coere Forge 4.0: $0.21 metered in `f4-run-2` for reading the 544 sessions, plus about $0.05 estimated ($0.09 per 1,000 adds) for the short lists it keeps for questions that need several facts. Coere metered this; the public API does not expose it. The three live runs, without original messages, cost $0.386 to $0.389.
  - Mem0 open source: the metered OpenAI or Anthropic bill for Mem0's own calls (`run.json` → `build`), plus a clean-run estimate (below).
  - Mem0 v3 Platform: the token counts from the OpenAI usage page of the key Mem0 used for extraction, at GPT-6 Luna's list prices.
- **List price**: what the maker's own price list charges for what the run used, by our count. The makers' AI cost is not visible to us.

  The inputs that are not in the rows are in [`results/external-inputs.json`](results/external-inputs.json), each with its source.

## Limits of the comparison

Please read these before quoting any number.

- **Free plans.** Zep, Supermemory and Letta ran on free plans, whose limits slowed them. Zep's service made our requests wait 798 s in all. Letta's made them wait 4,910 s, added up over requests that waited side by side. Our runner kept Supermemory to its free plan's 60 requests a minute, and it was never refused.
- **Different places.** Cognee, Supermemory, Zep and Letta were timed over the internet from another cloud machine. Coere Forge was timed on its own server. Build time is mostly the makers' processing, so this matters most for searches.
- **Zep's run was stopped once.** The machine's two hour limit on a job stopped our runner, and we started it again 20 seconds later. Those seconds are taken out of its build time. Sessions still being processed were waited for again, at most about 7 minutes of its 13 hours.
- **Coere Forge 4.0's scores and times come from different runs**, as said above.
- **Retrieval is each system's own, not identical.** This is the Mem0 paper's method: each system retrieves its own way. Mem0 returns its top 10 memories per speaker (up to 20, about 1,400 tokens on open source and 955 on Mem0 v3 Platform). Coere Forge returns its context block at the API's default length (about 1,441 tokens in 4.0). The answer prompt, answer model and judge are the same for all.
- **Dates.** As in Mem0's own benchmark method, every system was given each conversation's date when its messages were saved (Mem0 v3 Platform through `metadata.timestamp`; Coere Forge through the harness's clock, which its public `timestamp` now sets the same way). Mem0 open source (mem0ai 3.3.1) has no way to take a date. It was sent the same `metadata.timestamp`, but `add(timestamp)` is Platform-only, so its extraction resolves "yesterday" against the day of the run. That is the SDK as shipped, and it explains most of its low temporal score.
  - Coere Forge's public add call takes `timestamp`, and this runner sends each session's date with it (`"2023-05-08T13:56:00.000Z"` for "1:56 pm on 8 May, 2023", read as UTC). The API dates the add by it exactly as the harness's clock did in our runs, so a rerun through the public API dates saves the same way.
- **How Coere Forge was called.** Its live runs went through the developer API's own request handlers on Coere's server, against the production memory store. The request bodies were the ones the public API takes, but the calls did not cross the internet, so its search times have no round trip in them. Mem0 v3 Platform's include the trip from the same server to api.mem0.ai. Mem0 open source ran inside the harness, and its search time includes its OpenAI embedding requests. When you run Coere Forge with this runner, its latency includes your network path.
- **Best of 2.** Coere Forge 4.0 ran twice on the full set (79.3 and 78.6). The site shows the better one, labelled "best of 2 runs". Every other system ran once.
- **Mem0 v3 Platform ran once, on the free plan**, with your-own-key (BYOK) extraction on GPT-6 Luna (Mem0's suggested model for OpenAI keys), chosen in Mem0's dashboard. The project kept Mem0's defaults: no graph memory, and no project-level custom instructions (the eval's were sent with each add instead). During the run, Mem0 marked 168 add events `FAILED`. The runner retried them, and 2 of 6,022 adds still failed. Mem0's stats API reported a retrieval limit of 1,000 while the dashboard showed the free plan's 10,000; the run used 3,080 searches. A paid plan, other models or other settings could score differently.
- **Mem0 open source restarts.** The harness host was redeployed by unrelated work during `3730dd52`. Mem0 open source keeps memories in process, so each restart dropped the conversations being added, and they were added again from the start. That inflated its metered bill ($12.68) and run time. The site quotes about $6 as a clean-run estimate and always shows the metered bill beside it. `0363416c` had one redeploy, which repeated about 1,665 of its 7,687 add calls. Its clean estimate is the bill scaled to 6,022 calls ($11.34 × 6,022 / 7,687 = $8.88). In the site's runs, Mem0's `better-sqlite3` dependency ran on Node's built-in `node:sqlite` behind a small shim, with Mem0's code unchanged; this runner installs the real `better-sqlite3`.
- **Conversations at once.** Coere Forge's timed runs, Cognee, Supermemory and Zep did 4 conversations side by side, Mem0 3 and Letta 2. Start-to-finish run times are therefore not compared anywhere; build time is summed per conversation for that reason.
- **When and where.** Coere Forge's live runs and Mem0's ran from Coere's server, the other four from another cloud machine on 30 December. Hosted services' speed varies with time of day, load and region.
- **Model drift.** OpenAI lists the `gpt-4o-mini-2024-07-18` snapshot, which the `gpt-4o-mini` alias pointed to, as shutting down on 14 January 2027. After that this exact setup cannot be rerun. LLM outputs also vary a little between runs even at temperature 0; the two Coere Forge 4.0 runs differ by 10 correct answers.
- **Mem0's own published numbers** (92.5% on LoCoMo and 94.4% on LongMemEval for Mem0 v3 Platform, in [mem0ai/memory-benchmarks](https://github.com/mem0ai/memory-benchmarks)) come from a different, modified setup. In that setup a stronger model answers and grades, grading is more lenient (dates within 14 days and durations within 50% count as correct), and the answer model sees up to 200 memories. Those numbers and these measure different things and should not be compared directly. Neither invalidates the other.
- **This runner is a port.** The Coere Forge and Mem0 runs were not made by this exact code (see [What was run](#what-was-run)). The steps, prompts, settings, retries and scoring are the same, and the tests pin the parts that must match.

## Reproduce

Requirements: Node.js 22 or later, and keys for the systems you run.

```sh
npm ci
npm test                 # recomputes every published figure from results/ and checks it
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

Approximate, from our runs at December 2026 list prices. Check current prices and plans.

| | AI cost | Service usage | Time |
|---|---|---|---|
| Answers and judge, any system | about $0.45 to $0.70 of GPT-4o mini (3,080 calls, 3 to 4.5M input tokens) | | |
| Coere Forge | included in the service | 544 adds and 3,080 context calls; fitted the free plan's monthly limits at the time | about 10 to 15 min at 4 conversations at once |
| Mem0 open source, gpt-4o-mini build | about $6 of OpenAI (clean run) | runs locally | 1 to 4 h |
| Mem0 open source, Claude Haiku 5.5 build | about $9 of Anthropic, $0.02 of OpenAI embeddings | runs locally | about 1 h |
| Mem0 v3 Platform, GPT-6 Luna build (BYOK) | about $11.84 of OpenAI on your key | 6,022 adds and 3,080 searches; fitted the free plan at the time | about 1.5 h |

## Other memory systems

The same 1,540 questions, answer and judge prompts, GPT-4o mini as answer model and judge, scoring, latency and build time figures, on twelve more systems. Each is set up as its own maker sets it up: the maker's published LoCoMo code where there is some, its documentation where not. The header of each file in `src/engines/hosted/` and `python/` lists the pages followed and every place the run differs from them.

**Four have results here:** Supermemory, Zep, Letta and Cognee, run in full on 30 December 2026. **Eight do not:** we have not run Hindsight, HydraDB, MemOS, EverOS, mem9, Honcho, LangMem or Graphiti in full. Their adapters are tested on a stand in for each API built from the maker's published reference, and LangMem and Graphiti as the real libraries on a stand in for OpenAI. Start those with `--conversations 1` and look at the answers before a whole run.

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

For a whole run, by each maker's list prices, read on 22 and 30 December 2026. Check them again. Answers and judging come on top: $0.40 to $2.13 of GPT-4o mini in our four runs, more where a system sends more text. The first four rows are measured, start to finish, on 30 December 2026. **The other times are guesses** (about 45 seconds a session).

| `--system` | Cost of a whole run | Time |
|---|---|---|
| `supermemory` | $1.12, inside the free credit | 1 h 18 min |
| `zep` | 6,108 credits, inside the free 10,000 | 3 h 33 min |
| `letta` | $0 | 39 min |
| `cognee` | $1.28, inside the starting credit | 47 min |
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
test/                       the recomputation against the published figures, the method, and every system on a stand in for its API
fixtures/site-figures.json  the published figures, which the tests check
results/<run>/run.json      settings, models, versions, start and end, usage
results/<run>/items.jsonl.gz  one row per question
results/<run>/summary.json  recomputed by npm run recompute
results/8d1b8777/platform-timings.json.gz  each Mem0 v3 Platform add's request time and time until searchable
results/<run>/timings.json.gz  each add's request time and time until searchable (Supermemory, Zep, Letta, Cognee)
results/external-inputs.json  figures not in the rows, with their sources
results/figures.json        every headline figure, recomputed
```

Each row of `items.jsonl.gz`: `question_id` (`conv-26:q003` is the 3rd entry of conversation conv-26's `qa` list in LoCoMo), `category`, `answer` (the answer model's reply), `verdict` (judged correct), `judge_reply`, `f1` and `bleu1` (LoCoMo's token F1 and Mem0's BLEU-1, recorded but used by no headline figure), `latency_ms`, `context_tokens`, `memories` (both speakers together), `answer_micros` and `judge_micros` (cost in millionths of a dollar), `saved_at_ms` (when the row was saved; build time reads it). Where a run did not keep a field it is null, and `run.json` lists it under `notRecorded`.

### What is not included, and why

- **LoCoMo's questions and gold answers.** LoCoMo is licensed CC BY-NC 4.0, so this repository does not redistribute it. Rows carry question ids; `npm run join` downloads the file from its pinned commit, checks its hash and adds the text locally.
- **The retrieved context text.** Rows keep its size (`context_tokens`, `memories`), not its text, for every system alike.
- **Coere Forge's internals.** How Coere Forge builds and ranks memory is not part of this benchmark and is not described here.
- **Accounts.** The makers' ids for what we made on their services, and our account balances, are left out of `run.json`.
- **Other runs the site mentions:** its LongMemEval_S run (`a54bd478`), its whole-conversation run (`b2345fda`) and scores published by others.

## Recomputation status

`npm test` recomputes every figure in this README's results from the rows of all fourteen runs. The figures of the five runs of 9 to 11 December match what the site showed for Coere Forge 1.0, except two, both pinned in `test/recompute.test.ts`:

- Memories per Coere Forge question: the site said "about 76"; the rows give 75.4 (the mean over both runs).
- `0363416c`'s start-to-finish time: 3,855 s on the site, 3,856 s from its recorded start and finish (3,855.7 s).

## Reporting a problem

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License and attribution

- The code and results in this repository: MIT, see [LICENSE](LICENSE).
- Mem0's answer prompt, judge prompt and custom instructions (`src/prompts.ts`, `src/engines/mem0-oss.ts`) are from [mem0ai/mem0](https://github.com/mem0ai/mem0) at aae5989, Apache License 2.0; see [NOTICE](NOTICE).
- The Porter stemmer used by LoCoMo's F1 (`src/porter.ts`) is a port of NLTK's (Apache License 2.0).
- LoCoMo is © its authors, CC BY-NC 4.0; it is downloaded at run time, not included.
- Mem0, Supermemory, Zep, Letta and Cognee are names of their owners. Coere ran their products, and none of them made or endorses this evaluation.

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
