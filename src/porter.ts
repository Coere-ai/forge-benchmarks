/**
 * NLTK's Porter stemmer in its default mode (NLTK_EXTENSIONS, NLTK 3.10),
 * which LoCoMo's official F1 (task_eval/evaluation.py) runs every word
 * through. A plain Porter stemmer differs on words such as "dies", "flies"
 * and "geology", so this follows NLTK's steps line by line. A TypeScript
 * port of NLTK's nltk/stem/porter.py (NLTK is Apache-2.0; see NOTICE).
 * F1 and BLEU-1 are recorded on every row but no headline number uses them:
 * the headline is the LLM judge's accuracy (J).
 */

const VOWELS = new Set(["a", "e", "i", "o", "u"]);

/** NLTK's table of irregular forms, checked before any step. */
const POOL: Readonly<Record<string, string>> = {
  sky: "sky",
  skies: "sky",
  dying: "die",
  lying: "lie",
  tying: "tie",
  news: "news",
  innings: "inning",
  inning: "inning",
  outings: "outing",
  outing: "outing",
  cannings: "canning",
  canning: "canning",
  howe: "howe",
  proceed: "proceed",
  exceed: "exceed",
  succeed: "succeed",
};

/** Whether word[i] is a consonant: a y counts as one only after a vowel or at the start. */
function isConsonant(word: string, i: number): boolean {
  const ch = word[i] as string;
  if (VOWELS.has(ch)) return false;
  if (ch !== "y") return true;
  let negate = false;
  let j = i;
  while (j > 0 && word[j] === "y") {
    negate = !negate;
    j -= 1;
  }
  return !VOWELS.has(word[j] as string) !== negate;
}

function flags(word: string): boolean[] {
  const out: boolean[] = [];
  for (let i = 0; i < word.length; i++) {
    const ch = word[i] as string;
    out.push(VOWELS.has(ch) ? false : ch === "y" ? (i === 0 ? true : !out[i - 1]) : true);
  }
  return out;
}

/** Porter's m: the number of vowel runs followed by a consonant. */
function measure(stem: string): number {
  const f = flags(stem);
  let m = 0;
  for (let i = 1; i < f.length; i++) if (!f[i - 1] && f[i]) m += 1;
  return m;
}

const positive = (stem: string) => measure(stem) > 0;
const containsVowel = (stem: string) => flags(stem).some((c) => !c);
const endsDouble = (w: string) => w.length >= 2 && w.at(-1) === w.at(-2) && isConsonant(w, w.length - 1);

function endsCvc(w: string): boolean {
  const n = w.length;
  return (n >= 3 && isConsonant(w, n - 3) && !isConsonant(w, n - 2) && isConsonant(w, n - 1) && !"wxy".includes(w[n - 1] as string)) || (n === 2 && !isConsonant(w, 0) && isConsonant(w, 1));
}

const cut = (w: string, suffix: string) => (suffix === "" ? w : w.slice(0, -suffix.length));

type Rule = readonly [suffix: string, replacement: string, when: ((stem: string) => boolean) | null];

/** The first rule whose suffix matches decides: it applies when its condition holds, and no later rule is tried. */
function applyRules(word: string, rules: readonly Rule[]): string {
  for (const [suffix, replacement, when] of rules) {
    if (suffix === "*d" && endsDouble(word)) {
      const stem = word.slice(0, -2);
      return when === null || when(stem) ? stem + replacement : word;
    }
    if (word.endsWith(suffix)) {
      const stem = cut(word, suffix);
      return when === null || when(stem) ? stem + replacement : word;
    }
  }
  return word;
}

function step1a(w: string): string {
  if (w.endsWith("ies") && w.length === 4) return `${cut(w, "ies")}ie`;
  return applyRules(w, [
    ["sses", "ss", null],
    ["ies", "i", null],
    ["ss", "ss", null],
    ["s", "", null],
  ]);
}

function step1b(w: string): string {
  if (w.endsWith("ied")) return w.length === 4 ? `${cut(w, "ied")}ie` : `${cut(w, "ied")}i`;
  if (w.endsWith("eed")) {
    const stem = cut(w, "eed");
    return measure(stem) > 0 ? `${stem}ee` : w;
  }
  let mid: string | null = null;
  for (const suffix of ["ed", "ing"]) {
    if (w.endsWith(suffix) && containsVowel(cut(w, suffix))) {
      mid = cut(w, suffix);
      break;
    }
  }
  if (mid === null) return w;
  const last = mid.at(-1) ?? "";
  return applyRules(mid, [
    ["at", "ate", null],
    ["bl", "ble", null],
    ["iz", "ize", null],
    ["*d", last, () => !"lsz".includes(last)],
    ["", "e", (stem) => measure(stem) === 1 && endsCvc(stem)],
  ]);
}

const step1c = (w: string) => applyRules(w, [["y", "i", (stem) => stem.length > 1 && isConsonant(stem, stem.length - 1)]]);

function step2(w: string): string {
  if (w.endsWith("alli") && positive(cut(w, "alli"))) return step2(`${cut(w, "alli")}al`);
  const rules: Rule[] = [
    ["ational", "ate", positive],
    ["tional", "tion", positive],
    ["enci", "ence", positive],
    ["anci", "ance", positive],
    ["izer", "ize", positive],
    ["bli", "ble", positive],
    ["alli", "al", positive],
    ["entli", "ent", positive],
    ["eli", "e", positive],
    ["ousli", "ous", positive],
    ["ization", "ize", positive],
    ["ation", "ate", positive],
    ["ator", "ate", positive],
    ["alism", "al", positive],
    ["iveness", "ive", positive],
    ["fulness", "ful", positive],
    ["ousness", "ous", positive],
    ["aliti", "al", positive],
    ["iviti", "ive", positive],
    ["biliti", "ble", positive],
    ["fulli", "ful", positive],
    // The l of logi stays with the stem, so short stems such as geo and theo work.
    ["logi", "log", () => positive(w.slice(0, -3))],
  ];
  return applyRules(w, rules);
}

const step3 = (w: string) =>
  applyRules(w, [
    ["icate", "ic", positive],
    ["ative", "", positive],
    ["alize", "al", positive],
    ["iciti", "ic", positive],
    ["ical", "ic", positive],
    ["ful", "", positive],
    ["ness", "", positive],
  ]);

function step4(w: string): string {
  const big = (stem: string) => measure(stem) > 1;
  return applyRules(w, [
    ["al", "", big],
    ["ance", "", big],
    ["ence", "", big],
    ["er", "", big],
    ["ic", "", big],
    ["able", "", big],
    ["ible", "", big],
    ["ant", "", big],
    ["ement", "", big],
    ["ment", "", big],
    ["ent", "", big],
    ["ion", "", (stem) => measure(stem) > 1 && "st".includes(stem.at(-1) ?? "_")],
    ["ou", "", big],
    ["ism", "", big],
    ["ate", "", big],
    ["iti", "", big],
    ["ous", "", big],
    ["ive", "", big],
    ["ize", "", big],
  ]);
}

function step5a(w: string): string {
  if (!w.endsWith("e")) return w;
  const stem = cut(w, "e");
  if (measure(stem) > 1) return stem;
  if (measure(stem) === 1 && !endsCvc(stem)) return stem;
  return w;
}

const step5b = (w: string) => applyRules(w, [["ll", "l", () => measure(w.slice(0, -1)) > 1]]);

/** A word's stem as NLTK's PorterStemmer().stem(word) answers it, lower cased. */
export function porterStem(word: string): string {
  const lower = word.toLowerCase();
  const irregular = POOL[lower];
  if (irregular !== undefined) return irregular;
  if (word.length <= 2) return lower;
  return step5b(step5a(step4(step3(step2(step1c(step1b(step1a(lower))))))));
}
