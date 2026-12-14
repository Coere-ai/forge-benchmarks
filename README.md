# Coere Forge benchmarks: LoCoMo

The raw results behind the LoCoMo numbers on [coere.ai](https://www.coere.ai/developer/docs/benchmarks), the scripts that recompute every one of those numbers from the raw rows, and a runner you can use to run the same test yourself on **Coere Forge**, **Mem0 open source** (npm `mem0ai` 3.3.1) and **Mem0 v3 Platform** (api.mem0.ai, v3), with your own keys.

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
- **Dates.** LoCoMo's conversations happened in 2022 and 2023, and the temporal questions depend on when things were said. Each system got the date differently:
  - Mem0 v3 Platform got each session's date line as `metadata.timestamp` on every add, as Mem0's eval sends it.
  - Mem0 open source (mem0ai 3.3.1) got the same metadata, but the open-source SDK has no way to date a memory: `add(timestamp)` is Platform-only. Its extraction resolves "yesterday" against the day of the run (so a 2023 chat could become "on December 9, 2026"). That is the SDK as shipped, and it explains most of its low temporal score.
  - Coere Forge, **in the site's runs**: Coere's harness set each add's clock to the LoCoMo session's date, as if the chat were added when it happened. Coere Forge's public API has no field for an add's date today, so **when you run Coere Forge through the public API with this runner, memories are dated by the day you run it, and temporal questions will score differently from the site's runs.** The runner prints a warning. The other three categories do not depend on this.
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

## Repository layout

```
config/locomo.json          every setting of the runs
src/                        the runner: dataset, Mem0's prompts, scoring, the three systems, the CLI
  engines/coere-forge.ts    Coere Forge through its public API
  engines/mem0-oss.ts       mem0ai 3.3.1, set up as Mem0's LoCoMo eval
  engines/mem0-platform.ts  api.mem0.ai v3, the same call pattern
  figures.ts                every published figure, from results/
scripts/                    recompute, join (adds LoCoMo's text locally), check:prompts
test/                       the recomputation against the site's constants, and the method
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
- **Other runs the site mentions:** the LongMemEval_S run (`a54bd478`), the full-context baseline (`b2345fda`, 73.0) and published third-party scores. They are outside this LoCoMo comparison of the three systems. Two site constants come from `b2345fda` (the 23,386-token full conversation and the 73.0 ceiling); `npm test` does not cover them.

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
