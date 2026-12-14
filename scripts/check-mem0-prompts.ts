import { MEM0_CUSTOM_INSTRUCTIONS } from "../src/engines/mem0-oss.ts";
import { MEM0_ANSWER, MEM0_JUDGE } from "../src/prompts.ts";

/**
 * npm run check:prompts
 *
 * Downloads Mem0's evaluation code at the pinned commit and checks that the
 * answer prompt, the judge prompt and the custom instructions in this
 * repository are byte for byte Mem0's own.
 */

const COMMIT = "aae5989";
const raw = async (path: string) => {
  const res = await fetch(`https://raw.githubusercontent.com/mem0ai/mem0/${COMMIT}/${path}`);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.text();
};
/** A Python triple-quoted string assigned to `name` (no escapes in these three). */
const pyString = (src: string, name: string): string => {
  const start = src.indexOf(`${name} = """`);
  if (start < 0) throw new Error(`${name} not found`);
  const from = start + name.length + 6;
  return src.slice(from, src.indexOf('"""', from));
};

const checks: [string, string, string][] = [
  ["ACCURACY_PROMPT (evaluation/metrics/llm_judge.py)", pyString(await raw("evaluation/metrics/llm_judge.py"), "ACCURACY_PROMPT"), MEM0_JUDGE],
  ["ANSWER_PROMPT (evaluation/prompts.py)", pyString(await raw("evaluation/prompts.py"), "ANSWER_PROMPT"), MEM0_ANSWER],
  ["custom_instructions (evaluation/src/memzero/add.py)", pyString(await raw("evaluation/src/memzero/add.py"), "custom_instructions"), MEM0_CUSTOM_INSTRUCTIONS],
];
let bad = 0;
for (const [name, theirs, ours] of checks) {
  const same = theirs === ours;
  if (!same) bad += 1;
  console.log(`${same ? "same" : "DIFFERENT"}  ${name}`);
}
process.exit(bad ? 1 : 0);
