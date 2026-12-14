import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { LOCOMO_CATEGORIES, type Dataset, type LocomoCategory, type Question, type Session, type Unit } from "./types.ts";

/**
 * LoCoMo (snap-research/locomo, CC BY-NC 4.0) is not stored in this
 * repository: it is downloaded from its pinned commit on first use, its
 * SHA-256 checked, and kept in .cache/ (git-ignored).
 */

export interface DatasetConfig {
  url: string;
  sha256: string;
  categories: number[];
}

export async function loadLocomoFile(cfg: DatasetConfig, cacheDir = ".cache"): Promise<{ json: unknown; sha256: string }> {
  const path = join(cacheDir, `locomo10-${cfg.sha256.slice(0, 12)}.json`);
  let bytes: Buffer;
  if (existsSync(path)) bytes = readFileSync(path);
  else {
    const res = await fetch(cfg.url);
    if (!res.ok) throw new Error(`LoCoMo download failed: HTTP ${res.status}`);
    bytes = Buffer.from(await res.arrayBuffer());
  }
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (sha !== cfg.sha256) throw new Error(`LoCoMo's SHA-256 is ${sha}, expected ${cfg.sha256}`);
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  }
  return { json: JSON.parse(bytes.toString("utf8")), sha256: sha };
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** LoCoMo writes "1:56 pm on 8 May, 2023"; read as UTC. */
export function locomoDate(s: string): number | null {
  const m = /^\s*(\d{1,2}):(\d{2})\s*(am|pm)\s+on\s+(\d{1,2})\s+([A-Za-z]+),?\s+(\d{4})\s*$/i.exec(s);
  if (!m) return null;
  const month = MONTHS.indexOf(m[5]!.toLowerCase());
  if (month < 0) return null;
  let hour = Number(m[1]) % 12;
  if (m[3]!.toLowerCase() === "pm") hour += 12;
  return Date.UTC(Number(m[6]), month, Number(m[4]), hour, Number(m[2]));
}

/** What `str(answer)` gives in Python for the values the file holds. */
export function pyStr(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "None";
  return typeof v === "number" ? String(v) : v;
}

interface RawTurn {
  speaker: string;
  text: string;
  blip_caption?: string;
}
interface RawQa {
  question: string;
  answer?: string | number | null;
  category: number;
}
interface RawSample {
  sample_id: string;
  conversation: Record<string, unknown> & { speaker_a: string; speaker_b: string };
  qa: RawQa[];
}

/**
 * The ten conversations, each as two end users (one per speaker, their own
 * turns as role user), and the questions of the configured categories
 * (1 to 4: 1,540 questions). Question ids are `<sample_id>:q<index>`, the
 * 1-based index into the conversation's `qa` list, category 5 included in
 * the count, so an id always points at the same question of the file.
 */
export function readLocomo(json: unknown, sha256: string, categories: readonly number[] = [1, 2, 3, 4]): Dataset {
  if (!Array.isArray(json)) throw new Error("not a LoCoMo file");
  const units: Unit[] = [];
  const questions: Question[] = [];
  for (const s of json as RawSample[]) {
    const { speaker_a: a, speaker_b: b } = s.conversation;
    const raw: { n: number; date: string; at: number; turns: RawTurn[] }[] = [];
    for (const key of Object.keys(s.conversation)) {
      const m = /^session_(\d+)$/.exec(key);
      const turns = s.conversation[key];
      if (!m || !Array.isArray(turns) || turns.length === 0) continue;
      const date = String(s.conversation[`${key}_date_time`] ?? "");
      const at = locomoDate(date);
      if (at === null) throw new Error(`a LoCoMo session date does not read (${key})`);
      raw.push({ n: Number(m[1]), date, at, turns: turns as RawTurn[] });
    }
    raw.sort((x, y) => x.n - y.n);
    const as = (person: string): Session[] =>
      raw.map((r) => {
        const role = (t: RawTurn) => (t.speaker === person ? ("user" as const) : ("assistant" as const));
        return {
          date: r.date,
          at: r.at,
          messages: r.turns.map((t) => ({ role: role(t), content: `${t.speaker}: ${t.blip_caption !== undefined ? `${t.text}\n[shares ${t.blip_caption}]` : t.text}` })),
          mem0Messages: r.turns.map((t) => ({ role: role(t), content: `${t.speaker}: ${t.text}` })),
        };
      });
    units.push({ id: s.sample_id, speakers: [a, b], perspectives: [{ id: "a", sessions: as(a) }, { id: "b", sessions: as(b) }] });
    s.qa.forEach((q, i) => {
      if (!Object.hasOwn(LOCOMO_CATEGORIES, q.category)) throw new Error("a LoCoMo question has no known category");
      if (!categories.includes(q.category)) return;
      const cat = q.category as LocomoCategory;
      questions.push({ id: `${s.sample_id}:q${String(i + 1).padStart(3, "0")}`, unit: s.sample_id, category: LOCOMO_CATEGORIES[cat], locomoCategory: cat, question: q.question, answer: pyStr(q.answer) });
    });
  }
  return { sha256, units, questions };
}

/** Mem0's add calls in a clean run: two messages a call with any content, over both speakers (add.py batch_size 2). */
export function mem0AddCalls(d: Dataset): number {
  let n = 0;
  for (const u of d.units)
    for (const p of u.perspectives)
      for (const s of p.sessions)
        for (let i = 0; i < s.mem0Messages.length; i += 2) if (s.mem0Messages.slice(i, i + 2).some((m) => m.content.trim())) n += 1;
  return n;
}
