import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { loadLocomoFile, readLocomo } from "../src/dataset.ts";
import { loadResults } from "../src/figures.ts";

/**
 * npm run join
 *
 * The rows in results/ hold each question's id, not LoCoMo's text (LoCoMo
 * is CC BY-NC 4.0 and is not redistributed here). This downloads LoCoMo
 * from its pinned commit, checks its SHA-256, and writes
 * local/<run>.csv with the question and gold answer beside each row.
 * local/ is git-ignored.
 */

const cfg = JSON.parse(readFileSync("config/locomo.json", "utf8"));
const { json, sha256 } = await loadLocomoFile(cfg.dataset);
const data = readLocomo(json, sha256, cfg.dataset.categories);
const byId = new Map(data.questions.map((q) => [q.id, q]));
const csv = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
mkdirSync("local", { recursive: true });
for (const [short, r] of loadResults("results")) {
  const head = ["question_id", "category", "question", "gold_answer", "system_answer", "verdict", "judge_reply", "latency_ms", "context_tokens", "memories", "f1", "bleu1"];
  const lines = [head.join(",")];
  for (const x of r.rows) {
    const q = byId.get(x.question_id);
    if (!q) throw new Error(`${x.question_id} is not a LoCoMo question of categories 1 to 4`);
    if (q.category !== x.category) throw new Error(`${x.question_id}: category ${x.category} in the row, ${q.category} in LoCoMo`);
    lines.push([x.question_id, x.category, q.question, q.answer, x.answer, x.verdict, x.judge_reply, x.latency_ms, x.context_tokens, x.memories, x.f1, x.bleu1].map(csv).join(","));
  }
  writeFileSync(join("local", `${short}.csv`), `${lines.join("\n")}\n`);
  console.log(`local/${short}.csv: ${r.rows.length} rows`);
}
