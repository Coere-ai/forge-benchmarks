import type { AskClient } from "./openai.ts";
import { mem0AnswerPrompt, mem0JudgePrompt } from "./prompts.ts";
import { approxTokens, bleu1, locomoScore, readMem0Reply } from "./score.ts";
import type { Dataset, Engine, Question, Row, Unit } from "./types.ts";

/**
 * One LoCoMo run, start to end, the same steps as the harness behind the
 * site's numbers:
 * 1. `concurrency` conversations at a time, in file order; for each, add
 *    every session of both speakers through the engine, each speaker's
 *    sessions one after another and the two speakers side by side;
 * 2. ask the conversation's questions, `questionWidth` at a time: fetch
 *    both speakers' memories at once (the latency is the slower of the
 *    two), answer with Mem0's answer prompt, judge with Mem0's judge prompt;
 *    save the row;
 * 3. a question whose answer or judge call failed after the SDK's retries
 *    is asked again in up to two more passes, 30 s apart, while the
 *    conversation's memories are still there;
 * 4. forget both end users.
 * A system that keeps a two person chat in one memory (Engine.scope
 * "conversation") gets each session once, in the first speaker's view, and
 * one search a question; the answer prompt is the same, its list for the
 * second speaker holding one line that says so (SHARED_LINE).
 * A run picked up again skips the rows it has.
 */

/** What the second speaker's list says when one memory holds both: the prompt itself never changes. */
export const SHARED_LINE = "(One memory holds both speakers: its memories are all in the first list.)";

export interface RunSettings {
  answerModel: string;
  judgeModel: string;
  temperature: number;
  answerMaxTokens: number;
  judgeMaxTokens: number;
  judgeJson: boolean;
  concurrency: number;
  questionWidth: number;
  passes: number;
  retryPauseMs: number;
  /** A prefix for every end user id (empty for the site's runs: `conv-26:a`). */
  userPrefix: string;
  /** The run's tag, put in every Idempotency-Key so a second run's adds are never taken for the first's. */
  runTag: string;
}

export interface RunDeps {
  data: Dataset;
  questions: readonly Question[];
  engine: Engine;
  model: AskClient;
  settings: RunSettings;
  /** Rows already saved (a resumed run). */
  existing: ReadonlySet<string>;
  save(row: Row): void;
  log(event: string, fields?: Record<string, string | number>): void;
  /** Sessions already added per end user, for a resumed run on a durable engine. */
  ingested: Record<string, number>;
  onIngested(user: string, n: number): void;
}

export interface RunTotals {
  addsFailed: number;
  sessionsAdded: number;
  answer: { calls: number; micros: number; input: number; cached: number; output: number };
}

async function pool<T>(items: readonly T[], width: number, work: (t: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (next < items.length) await work(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(width, items.length)) }, lane));
}

const statusOf = (e: unknown): number => (typeof (e as { status?: unknown })?.status === "number" ? (e as { status: number }).status : 0);

export async function runLocomo(d: RunDeps): Promise<RunTotals> {
  const s = d.settings;
  const totals: RunTotals = { addsFailed: 0, sessionsAdded: 0, answer: { calls: 0, micros: 0, input: 0, cached: 0, output: 0 } };
  const have = new Set(d.existing);
  const units = [...new Set(d.questions.map((q) => q.unit))];
  const byId = new Map(d.data.units.map((u) => [u.id, u]));
  const userOf = (unit: string, persp: string) => `${s.userPrefix}${unit}:${persp}`;

  const shared = d.engine.scope === "conversation";
  const viewsOf = (unit: Unit) => (shared ? unit.perspectives.slice(0, 1) : unit.perspectives);

  if (d.engine.start) {
    const left = d.questions.filter((q) => !have.has(q.id));
    const open = [...new Set(left.map((q) => q.unit))].map((id) => byId.get(id)!);
    await d.engine.start({
      searches: left.length * (shared ? 1 : 2),
      questions: left.length,
      conversations: open.length,
      sessions: open.flatMap((u) => u.perspectives[0]!.sessions.slice(d.engine.durable ? (d.ingested[userOf(u.id, "a")] ?? 0) : 0)),
    });
  }

  const ask = async (r: Parameters<AskClient["ask"]>[0]) => {
    try {
      const a = await d.model.ask(r);
      totals.answer.calls += 1;
      totals.answer.micros += a.micros;
      totals.answer.input += a.tokens.input;
      totals.answer.cached += a.tokens.cached;
      totals.answer.output += a.tokens.output;
      return a;
    } catch (e) {
      d.log("call_failed", { error: e instanceof Error ? e.name : "error", status: statusOf(e) });
      return null;
    }
  };

  const ingest = async (unit: Unit) => {
    await Promise.all(
      viewsOf(unit).map(async (p) => {
        const user = userOf(unit.id, p.id);
        // An engine whose memories live in this process lost what an earlier process added.
        const from = d.engine.durable ? (d.ingested[user] ?? 0) : 0;
        for (let i = from; i < p.sessions.length; i++) {
          const r = await d.engine.add(user, p.sessions[i]!, `${s.runTag}.${unit.id}.${p.id}.s${i}`.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 90));
          totals.addsFailed += r.failed;
          totals.sessionsAdded += 1;
          d.onIngested(user, i + 1);
        }
        if (d.engine.ready) await d.engine.ready(user);
      }),
    );
  };

  const answerOne = async (unit: Unit, q: Question): Promise<Row | null> => {
    const blocks = await Promise.all(viewsOf(unit).map((p) => d.engine.context(userOf(unit.id, p.id), q.question)));
    const context = blocks
      .map((b) => b.text)
      .filter(Boolean)
      .join("\n\n");
    const memories = blocks.reduce((n, b) => n + b.memories, 0);
    const ms = Math.max(...blocks.map((b) => b.ms));
    const lists = shared ? [blocks[0]!.lines, memories > 0 ? [SHARED_LINE] : []] : blocks.map((b) => b.lines);
    const answer = await ask({ model: s.answerModel, system: mem0AnswerPrompt(unit.speakers, lists, q.question), maxTokens: s.answerMaxTokens, temperature: s.temperature });
    if (!answer) return null;
    const said = answer.refused ? "" : answer.text.trim();
    const judged = await ask({ model: s.judgeModel, user: mem0JudgePrompt(q.question, q.answer, said), maxTokens: s.judgeMaxTokens, temperature: s.temperature, json: s.judgeJson });
    if (!judged) return null;
    const reply = judged.text.trim();
    return {
      question_id: q.id,
      category: q.category,
      answer: said.slice(0, 4000),
      verdict: readMem0Reply(reply).correct,
      judge_reply: reply.slice(0, 1000),
      f1: locomoScore(q.locomoCategory, said, q.answer),
      bleu1: bleu1(said, q.answer),
      latency_ms: d.engine.scope && ms <= 0 ? null : Math.round(ms),
      context_tokens: approxTokens(context),
      memories,
      answer_micros: answer.micros,
      judge_micros: judged.micros,
      saved_at_ms: Date.now(),
    };
  };

  await pool(units, s.concurrency, async (unitId) => {
    const todo = d.questions.filter((q) => q.unit === unitId && !have.has(q.id));
    if (todo.length === 0) return;
    const unit = byId.get(unitId)!;
    d.log("unit_start", { unit: unitId, questions: todo.length });
    await ingest(unit);
    d.log("unit_added", { unit: unitId });
    for (let pass = 0; pass < s.passes; pass++) {
      const left = todo.filter((q) => !have.has(q.id));
      if (left.length === 0) break;
      if (pass > 0) {
        d.log("retry_pass", { unit: unitId, left: left.length, pass });
        await new Promise((r) => setTimeout(r, s.retryPauseMs));
      }
      await pool(left, s.questionWidth, async (q) => {
        const row = await answerOne(unit, q);
        if (!row) return;
        d.save(row);
        have.add(q.id);
      });
    }
    for (const p of viewsOf(unit)) await d.engine.forget(userOf(unit.id, p.id)).catch(() => {});
    d.log("unit_done", { unit: unitId });
  });
  return totals;
}
