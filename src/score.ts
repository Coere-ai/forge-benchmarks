import { porterStem } from "./porter.ts";
import type { LocomoCategory } from "./types.ts";

/**
 * Scoring. The headline is the LLM judge's accuracy (J): readMem0Reply
 * reads the judge's reply. F1 is LoCoMo's official token F1
 * (snap-research/locomo task_eval/evaluation.py at cbfbc1d) and BLEU-1 as
 * Mem0's evaluation computes it (NLTK sentence_bleu, unigram weights,
 * smoothing method1); both are recorded on every row and used by no
 * headline number. percentile is the nearest-rank percentile every latency
 * figure uses.
 */

/** Python's string.punctuation: ASCII only, so a curly quote stays a letter of its word. */
const PUNCTUATION = new Set("!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~");

/** The characters Python's str.split() splits on, which differ from JavaScript's \s at the edges. */
const PY_SPACE = new RegExp("[\\t\\n\\v\\f\\r \\x1c-\\x1f\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+", "u");

/** `\b(a|an|the|and)\b` under the regex module, whose word characters are Unicode's. */
const ARTICLES = /(?<![\p{L}\p{N}\p{M}\p{Pc}])(?:a|an|the|and)(?![\p{L}\p{N}\p{M}\p{Pc}])/gu;

const pySplit = (s: string): string[] => s.split(PY_SPACE).filter((w) => w !== "");

/** normalize_answer: commas gone, lower case, no punctuation, no articles, single spaces. */
export function normalizeAnswer(s: string): string {
  const lower = s.replace(/,/g, "").toLowerCase();
  const noPunct = [...lower].filter((ch) => !PUNCTUATION.has(ch)).join("");
  return pySplit(noPunct.replace(ARTICLES, " ")).join(" ");
}

const stems = (s: string): string[] => pySplit(normalizeAnswer(s)).map(porterStem);

/** f1_score: token F1 over Porter stems, 0 when nothing is shared. */
export function f1Score(prediction: string, truth: string): number {
  const p = stems(prediction);
  const g = stems(truth);
  const counts = new Map<string, number>();
  for (const w of g) counts.set(w, (counts.get(w) ?? 0) + 1);
  let same = 0;
  for (const w of p) {
    const n = counts.get(w) ?? 0;
    if (n > 0) {
      same += 1;
      counts.set(w, n - 1);
    }
  }
  if (same === 0) return 0;
  const precision = same / p.length;
  const recall = same / g.length;
  return (2 * precision * recall) / (precision + recall);
}

/** f1: multi hop answers split at commas; each true part takes its best predicted part, then the mean. */
export function f1Multi(prediction: string, truth: string): number {
  const preds = prediction.split(",").map((p) => p.trim());
  const truths = truth.split(",").map((g) => g.trim());
  const best = truths.map((g) => Math.max(...preds.map((p) => f1Score(p, g))));
  return best.reduce((a, b) => a + b, 0) / best.length;
}


/**
 * One question's F1 as eval_question_answering gives it: open domain keeps
 * the answer before a semicolon, multi hop splits at commas, and an
 * adversarial question scores 1 when the answer says it is not there.
 */
export function locomoScore(category: LocomoCategory, prediction: string, answer: string | number | null | undefined): number {
  let truth = answer === null || answer === undefined ? "None" : String(answer);
  if (category === 3) truth = (truth.split(";")[0] as string).trim();
  if (category === 2 || category === 3 || category === 4) return f1Score(prediction, truth);
  if (category === 1) return f1Multi(prediction, truth);
  const said = prediction.toLowerCase();
  return said.includes("no information available") || said.includes("not mentioned") ? 1 : 0;
}

/**
 * Word tokens close to NLTK's word_tokenize for short English answers:
 * words (with an inner apostrophe or hyphen kept, as in "don't" split
 * Treebank style into "do" and "n't"), numbers with their decimal point,
 * and each other punctuation mark on its own.
 */
export function wordTokens(text: string): string[] {
  const out: string[] = [];
  for (const m of text.toLowerCase().matchAll(/\d+(?:[.,]\d+)*|[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*(?:'[\p{L}]+)?|[^\s\p{L}\p{N}]/gu)) {
    const w = m[0];
    const nt = /^(.+)(n't)$/.exec(w);
    const clitic = /^(.+)('(?:s|re|ve|ll|d|m))$/.exec(w);
    if (nt) out.push(nt[1]!, nt[2]!);
    else if (clitic) out.push(clitic[1]!, clitic[2]!);
    else out.push(w);
  }
  return out;
}

/**
 * BLEU-1 as Mem0's metrics/utils.py takes it: sentence_bleu with weights
 * (1, 0, 0, 0) and SmoothingFunction().method1 over lower cased tokens, so
 * the clipped unigram precision times the brevity penalty. NLTK answers 0
 * when no unigram matches, which method1 leaves alone for the first order.
 */
export function bleu1(prediction: string, reference: string): number {
  const hyp = wordTokens(prediction);
  const ref = wordTokens(reference);
  if (hyp.length === 0 || ref.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const w of ref) counts.set(w, (counts.get(w) ?? 0) + 1);
  let clipped = 0;
  for (const w of hyp) {
    const n = counts.get(w) ?? 0;
    if (n > 0) {
      clipped += 1;
      counts.set(w, n - 1);
    }
  }
  if (clipped === 0) return 0;
  const precision = clipped / hyp.length;
  const bp = hyp.length > ref.length ? 1 : Math.exp(1 - ref.length / hyp.length);
  return bp * precision;
}

/** How a Mem0 judge reply was read: its JSON label, the bare word, or neither (counted wrong, as the script would fail). */
export type Mem0Read = { correct: boolean; via: "json" | "word" | "none" };

/**
 * Mem0 reads `json.loads(extract_json(reply))["label"] == "CORRECT"`. Its
 * judge ran with JSON output forced; here the reply's JSON label is read
 * first, and a reply with none falls back to the one label word the prompt
 * allows. A reply with both words, or neither, is wrong.
 */
export function readMem0Reply(reply: string): Mem0Read {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(reply)?.[1];
  const braces = /\{[\s\S]*\}/.exec(fenced ?? reply)?.[0];
  if (braces) {
    try {
      const label = (JSON.parse(braces) as { label?: unknown }).label;
      if (typeof label === "string") return { correct: label === "CORRECT", via: "json" };
    } catch {
      // Not JSON: the word below decides.
    }
  }
  const correct = /\bCORRECT\b/.test(reply);
  const wrong = /\bWRONG\b/.test(reply);
  if (correct !== wrong) return { correct, via: "word" };
  return { correct: false, via: "none" };
}

/** The nearest rank percentile of sorted numbers, null for none. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1]!;
}

/** About 4 characters a token, for the context a question read. */
export const approxTokens = (text: string): number => Math.ceil(text.length / 4);
