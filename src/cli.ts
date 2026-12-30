import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { loadLocomoFile, readLocomo } from "./dataset.ts";
import { coereForgeEngine } from "./engines/coere-forge.ts";
import { mem0OssEngine, MEM0_VERSION, type Mem0Llm } from "./engines/mem0-oss.ts";
import { mem0PlatformEngine } from "./engines/mem0-platform.ts";
import { hostedMaker, isHosted, missingEnv } from "./engines/hosted/index.ts";
import { RunStopped, type PlatformUsage } from "./engines/hosted/types.ts";
import { isPython, pythonEngine } from "./engines/python.ts";
import { openAiClient } from "./openai.ts";
import { runLocomo } from "./runner.ts";
import { SYSTEMS, type Engine, type Row, type SystemId } from "./types.ts";

/**
 * npm run locomo -- --system <name> [options]
 *
 * Names: coere-forge, mem0-oss, mem0-platform; the hosted supermemory, zep,
 * letta, cognee, hindsight, hydradb, memos, everos, mem9, honcho; and the
 * open source langmem and graphiti, which run on this machine.
 *
 *   --mem0-llm gpt-4o-mini|claude-haiku-5-5   Mem0 OSS's build model (default gpt-4o-mini)
 *   --conversations N                          only the first N conversations (a smoke test)
 *   --out DIR                                  where the run goes (default runs/<run id>)
 *   --resume DIR                               carry on a run that stopped
 *   --clean DIR                                only delete what that run left at its maker
 *   --config FILE                              default config/locomo.json
 *
 * Writes DIR/run.json (settings, versions, start and end, usage) and
 * DIR/items.jsonl (one row per question, saved as it is judged), and
 * DIR/state.json (how far each memory got, and the maker's ids for what the
 * run made). Whatever stops a run, what it saved at a maker is deleted;
 * Ctrl+C alone keeps it, to carry on with --resume. Then:
 * npm run recompute -- DIR
 */

const { values } = parseArgs({
  options: {
    system: { type: "string" },
    "mem0-llm": { type: "string", default: "gpt-4o-mini" },
    conversations: { type: "string" },
    out: { type: "string" },
    resume: { type: "string" },
    clean: { type: "string" },
    config: { type: "string", default: "config/locomo.json" },
  },
});

const readJson = (path: string) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null);
const from = values.clean ?? values.resume;
const prior = from ? readJson(join(from, "run.json")) : values.out ? readJson(join(values.out, "run.json")) : null;
if (from && !prior) {
  console.error(`${from} holds no run (no run.json)`);
  process.exit(2);
}
const system = (values.system ?? prior?.system) as SystemId;
if (prior && prior.system !== system) {
  console.error(`That run is ${prior.system}'s, not ${system}'s`);
  process.exit(2);
}
if (!SYSTEMS.includes(system)) {
  console.error(`--system must be one of ${SYSTEMS.join(", ")}`);
  process.exit(2);
}
const cfg = JSON.parse(readFileSync(values.config!, "utf8"));
if (!values.clean && !process.env.OPENAI_API_KEY) {
  console.error("OPENAI_API_KEY is not set: the answer and judge model is OpenAI's gpt-4o-mini for every system.");
  process.exit(2);
}

const missing = isHosted(system) ? missingEnv(system) : null;
if (missing) {
  console.error(missing);
  process.exit(2);
}

const dir = from ?? values.out ?? join("runs", randomUUID());
mkdirSync(dir, { recursive: true });
const runPath = join(dir, "run.json");
const itemsPath = join(dir, "items.jsonl");
const statePath = join(dir, "state.json");
const runId: string = prior?.id ?? (values.out ? randomUUID() : dir.split(/[\\/]/).pop()!);
const existing = new Set<string>(existsSync(itemsPath) ? readFileSync(itemsPath, "utf8").split("\n").filter(Boolean).map((l) => (JSON.parse(l) as Row).question_id) : []);
const state: { ingested: Record<string, number>; pickups: number; engine?: unknown } = readJson(statePath) ?? { ingested: {}, pickups: 0 };
if (prior && !values.clean) state.pickups += 1;

const mem0Llm = values["mem0-llm"] as Mem0Llm;
const tag = runId.slice(0, 8);
const engine: Engine =
  system === "coere-forge"
    ? coereForgeEngine()
    : system === "mem0-oss"
      ? mem0OssEngine({ llm: mem0Llm })
      : system === "mem0-platform"
        ? mem0PlatformEngine({ runTag: tag })
        : isPython(system)
          ? pythonEngine(system, { saved: state.engine, upstream: process.env.OPENAI_BASE_URL?.replace(/\/v1\/?$/, "") })
          : hostedMaker(system, { runTag: tag, saved: state.engine });
const saveState = () => {
  if (engine.state) state.engine = engine.state();
  writeFileSync(statePath, JSON.stringify(state));
};

const cleanAgain = `npm run locomo -- --clean ${dir}`;
/** Deletes what the run saved, then forgets how far it got: a resume must add again what is gone. */
async function cleanUp(): Promise<void> {
  if (!engine.cleanup) return;
  try {
    await engine.cleanup();
    if (engine.durable) state.ingested = {};
  } catch {
    console.error(`The clean up did not finish. Run it again: ${cleanAgain}`);
  }
  saveState();
  const left = (engine.usage() as unknown as Partial<PlatformUsage>).hosted?.notDeleted ?? 0;
  if (left > 0) console.error(`${left} of the run's memories could not be deleted. Try again: ${cleanAgain}`);
}
if (values.clean) {
  await cleanUp();
  console.log(`Cleaned up after ${runId}.`);
  process.exit(0);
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
  /** recompute reads it here, as in results/: build time needs it. */
  concurrency: settings.concurrency as number,
  startedAt: prior?.startedAt ?? new Date().toISOString(),
  finishedAt: null as string | null,
  status: "running",
};
writeFileSync(runPath, JSON.stringify(meta, null, 2));
if (engine.state) setInterval(saveState, 2000).unref();
process.once("SIGINT", () => {
  saveState();
  console.error(`\nStopped. Carry on: npm run locomo -- --resume ${dir}${engine.cleanup && engine.durable ? `\nOr delete what it saved: ${cleanAgain}` : ""}`);
  process.exit(130);
});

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
  status = e instanceof RunStopped ? "capped" : "failed";
  console.error(e instanceof RunStopped ? `Stopped at a limit: ${(engine.usage() as unknown as PlatformUsage).quotaStop ?? "the run's own ceiling"}` : e instanceof Error ? e.message : "run failed");
} finally {
  await cleanUp();
}
const answered = existsSync(itemsPath) ? readFileSync(itemsPath, "utf8").split("\n").filter(Boolean).length : 0;
if (status === "done" && answered < Math.ceil(0.97 * questions.length)) status = "incomplete";
writeFileSync(runPath, JSON.stringify({ ...meta, status, finishedAt: new Date().toISOString(), answered, pickups: state.pickups, totals, engineUsage: engine.usage() }, null, 2));
log("run_end", { status, answered, of: questions.length, dir });
