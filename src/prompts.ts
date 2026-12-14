/**
 * Mem0's LoCoMo evaluation prompts, byte for byte, from mem0ai/mem0's
 * `evaluation/` at commit aae5989 (Apache License 2.0, Copyright Mem0;
 * see NOTICE): the judge (metrics/llm_judge.py ACCURACY_PROMPT, the "J"
 * score of the Mem0 paper, arXiv:2504.19413) and the memory answer prompt
 * (prompts.py ANSWER_PROMPT, a Jinja template that src/memzero/search.py
 * renders and sends as the only message, role system). Every system is
 * asked and judged with these: only the memories in the prompt differ.
 */

/** llm_judge.py ACCURACY_PROMPT; Python's str.format fills its three named slots. */
export const MEM0_JUDGE =
  "\nYour task is to label an answer to a question as ’CORRECT’ or ’WRONG’. You will be given the following data:\n    (1) a question (posed by one user to another user), \n    (2) a ’gold’ (ground truth) answer, \n    (3) a generated answer\nwhich you will score as CORRECT/WRONG.\n\nThe point of the question is to ask about something one user should know about the other user based on their prior conversations.\nThe gold answer will usually be a concise and short answer that includes the referenced topic, for example:\nQuestion: Do you remember what I got the last time I went to Hawaii?\nGold answer: A shell necklace\nThe generated answer might be much longer, but you should be generous with your grading - as long as it touches on the same topic as the gold answer, it should be counted as CORRECT. \n\nFor time related questions, the gold answer will be a specific date, month, year, etc. The generated answer might be much longer or use relative time references (like \"last Tuesday\" or \"next month\"), but you should be generous with your grading - as long as it refers to the same date or time period as the gold answer, it should be counted as CORRECT. Even if the format differs (e.g., \"May 7th\" vs \"7 May\"), consider it CORRECT if it's the same date.\n\nNow it's time for the real question:\nQuestion: {question}\nGold answer: {gold_answer}\nGenerated answer: {generated_answer}\n\nFirst, provide a short (one sentence) explanation of your reasoning, then finish with CORRECT or WRONG. \nDo NOT include both CORRECT and WRONG in your response, or it will break the evaluation script.\n\nJust return the label CORRECT or WRONG in a json format with the key as \"label\".\n";

/** prompts.py ANSWER_PROMPT, its indentation and trailing spaces included. */
export const MEM0_ANSWER =
  "\n    You are an intelligent memory assistant tasked with retrieving accurate information from conversation memories.\n\n    # CONTEXT:\n    You have access to memories from two speakers in a conversation. These memories contain \n    timestamped information that may be relevant to answering the question.\n\n    # INSTRUCTIONS:\n    1. Carefully analyze all provided memories from both speakers\n    2. Pay special attention to the timestamps to determine the answer\n    3. If the question asks about a specific event or fact, look for direct evidence in the memories\n    4. If the memories contain contradictory information, prioritize the most recent memory\n    5. If there is a question about time references (like \"last year\", \"two months ago\", etc.), \n       calculate the actual date based on the memory timestamp. For example, if a memory from \n       4 May 2022 mentions \"went to India last year,\" then the trip occurred in 2021.\n    6. Always convert relative time references to specific dates, months, or years. For example, \n       convert \"last year\" to \"2022\" or \"two months ago\" to \"March 2023\" based on the memory \n       timestamp. Ignore the reference while answering the question.\n    7. Focus only on the content of the memories from both speakers. Do not confuse character \n       names mentioned in memories with the actual users who created those memories.\n    8. The answer should be less than 5-6 words.\n\n    # APPROACH (Think step by step):\n    1. First, examine all memories that contain information related to the question\n    2. Examine the timestamps and content of these memories carefully\n    3. Look for explicit mentions of dates, times, locations, or events that answer the question\n    4. If the answer requires calculation (e.g., converting relative time references), show your work\n    5. Formulate a precise, concise answer based solely on the evidence in the memories\n    6. Double-check that your answer directly addresses the question asked\n    7. Ensure your final answer is specific and avoids vague time references\n\n    Memories for user {{speaker_1_user_id}}:\n\n    {{speaker_1_memories}}\n\n    Memories for user {{speaker_2_user_id}}:\n\n    {{speaker_2_memories}}\n\n    Question: {{question}}\n\n    Answer:\n    ";

/** Python's json.dumps(list, indent=4), ensure_ascii included: anything past ASCII as a \uXXXX escape. */
export function pyJsonList(items: readonly string[]): string {
  if (items.length === 0) return "[]";
  return JSON.stringify(items, null, 4).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Jinja's {{name}} slots filled with no escaping (autoescape off); Jinja drops one trailing newline. */
function jinja(template: string, values: Readonly<Record<string, string>>): string {
  const out = template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => values[k] ?? "");
  return out.endsWith("\n") ? out.slice(0, -1) : out;
}

/**
 * A Coere Forge /context block as Mem0's search.py lists a user's memories:
 * `"<date>: <memory>"` for each `- [YYYY-MM-DD] text` line (`- text` with no
 * date keeps only the text). Headings and the block's header line are
 * dropped: Mem0's list has neither. This reads the public API's documented
 * output format only.
 */
export function forgeContextLines(block: string): string[] {
  const out: string[] = [];
  for (const raw of block.split("\n")) {
    const m = /^\s*-\s+(?:\[(\d{4}-\d{2}-\d{2})\]\s+)?(.+?)\s*$/.exec(raw);
    if (m) out.push(m[1] ? `${m[1]}: ${m[2]}` : m[2]!);
  }
  return out;
}

/** search.py's answer prompt: each speaker's name and list of memories, and the question as asked. */
export function mem0AnswerPrompt(speakers: readonly [string, string], lists: readonly (readonly string[])[], question: string): string {
  return jinja(MEM0_ANSWER, {
    speaker_1_user_id: speakers[0],
    speaker_2_user_id: speakers[1],
    speaker_1_memories: pyJsonList(lists[0] ?? []),
    speaker_2_memories: pyJsonList(lists[1] ?? []),
    question,
  });
}

/** ACCURACY_PROMPT with its three named slots filled. */
export function mem0JudgePrompt(question: string, gold: string, generated: string): string {
  return MEM0_JUDGE.replace("{question}", () => question)
    .replace("{gold_answer}", () => gold)
    .replace("{generated_answer}", () => generated);
}
