import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { loadLocomoFile, readLocomo } from "./dataset.ts";
import { coereForgeEngine } from "./engines/coere-forge.ts";
import { mem0OssEngine, MEM0_VERSION, type Mem0Llm } from "./engines/mem0-oss.ts";
import { mem0PlatformEngine } from "./engines/mem0-platform.ts";
import { openAiClient } from "./openai.ts";
import { runLocomo } from "./runner.ts";
import { SYSTEMS, type Engine, type Row, type SystemId } from "./types.ts";

/**
 * npm run locomo -- --system <coere-forge|mem0-oss|mem0-platform> [options]
 *
 *   --mem0-llm gpt-4o-mini|claude-haiku-5-5   Mem0 OSS's build model (default gpt-4o-mini)
 *   --conversations N                          only the first N conversations (a smoke test)
 *   --out DIR                                  where the run goes (default runs/<run id>)
 *   --resume DIR                               carry on a run that stopped
 *   --config FILE                              default config/locomo.json
 *
 * Writes DIR/run.json (settings, versions, start and end, usage) and
 * DIR/items.jsonl (one row per question, saved as it is judged). Then:
 * npm run recompute -- DIR
 */

const { values } = parseArgs({
  options: {
    system: { type: "string" },
    "mem0-llm": { type: "string", default: "gpt-4o-mini" },
    conversations: { type: "string" },
    out: { type: "string" },
    resume: { type: "string" },
    config: { type: "string", default: "config/locomo.json" },
  },
});

const system = values.system as SystemId;
if (!SYSTEMS.includes(system)) {
  console.error(`--system must be one of ${SYSTEMS.join(", ")}`);
  process.exit(2);
}
const cfg = JSON.parse(readFileSync(values.config!, "utf8"));
if (!process.env.OPENAI_API_KEY) {
  console.error("OPENAI_API_KEY is not set: the answer and judge model is OpenAI's gpt-4o-mini for every system.");
  process.exit(2);
}

const dir = values.resume ?? values.out ?? join("runs", randomUUID());
mkdirSync(dir, { recursive: true });
const runPath = join(dir, "run.json");
const itemsPath = join(dir, "items.jsonl");
const statePath = join(dir, "state.json");
const prior = existsSync(runPath) ? JSON.parse(readFileSync(runPath, "utf8")) : null;
const runId: string = prior?.id ?? (values.out ? randomUUID() : dir.split(/[\\/]/).pop()!);
const existing = new Set<string>(existsSync(itemsPath) ? readFileSync(itemsPath, "utf8").split("\n").filter(Boolean).map((l) => (JSON.parse(l) as Row).question_id) : []);
const state: { ingested: Record<string, number>; pickups: number } = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { ingested: {}, pickups: 0 };
if (prior) state.pickups += 1;
const saveState = () => writeFileSync(statePath, JSON.stringify(state));

const mem0Llm = values["mem0-llm"] as Mem0Llm;
const tag = runId.slice(0, 8);
const engine: Engine =
  system === "coere-forge" ? coereForgeEngine() : system === "mem0-oss" ? mem0OssEngine({ llm: mem0Llm }) : mem0PlatformEngine({ runTag: tag });

if (system === "coere-forge") {
  console.warn(
    "Note: Coere Forge's public API dates each memory by when it is added. The site's runs dated each add with its LoCoMo session's own date (README, Known differences), so temporal questions will score differently here.",
  );
}

const { json, sha256 } = await loadLocomoFile(cfg.dataset);
const data = readLocomo(json, sha256, cfg.dataset.categories);
let questions = data.questions;
const conversations = values.conversations ? Number(values.conversations) : cfg.dataset.conversations;
if (conversations) {
  const keep = new Set(data.units.slice(0, conversations).map((u) => u.id));
  questions = questions.filter((q) => keep.has(q.unit));
}

const settings = {
  answerModel: cfg.answer.model,
  judgeModel: cfg.judge.model,
  temperature: cfg.answer.temperature,
  answerMaxTokens: cfg.answer.maxCompletionTokens,
  judgeMaxTokens: cfg.judge.maxCompletionTokens,
  judgeJson: cfg.judge.responseFormat === "json_object",
  concurrency: cfg.runner.concurrency[system],
  questionWidth: cfg.runner.questionWidth,
  passes: cfg.runner.passes,
  retryPauseMs: cfg.runner.retryPauseMs,
  // End users are `conv-26:a` as in the site's runs (Mem0 Platform's carry the run tag, platformUser). Use a new, empty Coere Forge project.
  userPrefix: "",
  runTag: tag,
};

const meta = {
  id: runId,
  system,
  engine: engine.name,
  versions: { mem0ai: system === "mem0-oss" ? MEM0_VERSION : undefined, node: process.version },
  mem0Llm: system === "mem0-oss" ? mem0Llm : undefined,
  dataset: { url: cfg.dataset.url, sha256, questions: questions.length, conversations: conversations ?? 10 },
  settings,
  startedAt: prior?.startedAt ?? new Date().toISOString(),
  finishedAt: null as string | null,
  status: "running",
};
writeFileSync(runPath, JSON.stringify(meta, null, 2));

const log = (event: string, fields: Record<string, string | number> = {}) => console.log(new Date().toISOString(), event, JSON.stringify(fields));
let status = "done";
let totals;
try {
  totals = await runLocomo({
    data,
    questions,
    engine,
    model: openAiClient({ maxRetries: cfg.runner.openaiMaxRetries, timeoutMs: cfg.runner.openaiTimeoutMs }),
    settings,
    existing,
    save: (row) => appendFileSync(itemsPath, `${JSON.stringify(row)}\n`),
    log,
    ingested: state.ingested,
    onIngested: (user, n) => {
      state.ingested[user] = n;
      saveState();
    },
  });
} catch (e) {
  status = "failed";
  console.error(e instanceof Error ? e.message : "run failed");
} finally {
  if (engine.cleanup) await engine.cleanup().catch(() => {});
}
const answered = existsSync(itemsPath) ? readFileSync(itemsPath, "utf8").split("\n").filter(Boolean).length : 0;
if (status === "done" && answered < Math.ceil(0.97 * questions.length)) status = "incomplete";
writeFileSync(runPath, JSON.stringify({ ...meta, status, finishedAt: new Date().toISOString(), answered, pickups: state.pickups, totals, engineUsage: engine.usage() }, null, 2));
log("run_end", { status, answered, of: questions.length, dir });
