import assert from "node:assert/strict";
import { test } from "node:test";

import { addPieces } from "../src/engines/coere-forge.ts";
import { anthropicBody } from "../src/engines/mem0-oss.ts";
import { platformUser } from "../src/engines/mem0-platform.ts";
import { forgeContextLines, mem0AnswerPrompt, mem0JudgePrompt, pyJsonList } from "../src/prompts.ts";
import { locomoScore, percentile, readMem0Reply } from "../src/score.ts";

test("the judge's reply is read as Mem0's script reads it", () => {
  assert.deepEqual(readMem0Reply('{"label":"CORRECT"}'), { correct: true, via: "json" });
  assert.deepEqual(readMem0Reply('{"label": "WRONG"}'), { correct: false, via: "json" });
  assert.deepEqual(readMem0Reply("It matches. CORRECT"), { correct: true, via: "word" });
  assert.deepEqual(readMem0Reply("CORRECT or WRONG"), { correct: false, via: "none" });
});

test("percentiles are nearest rank", () => {
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile([1, 2, 3, 4], 50), 2);
  assert.equal(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 95), 95);
  assert.equal(percentile([], 50), null);
});

test("Mem0's answer prompt is rendered as search.py renders it", () => {
  const p = mem0AnswerPrompt(["Caroline", "Melanie"], [["8 May, 2023: Caroline went hiking"], []], "Where did Caroline go?");
  assert.ok(p.includes('Memories for user Caroline:\n\n    [\n    "8 May, 2023: Caroline went hiking"\n]\n'));
  assert.ok(p.includes("Memories for user Melanie:\n\n    []"));
  assert.ok(p.endsWith("Question: Where did Caroline go?\n\n    Answer:\n    "));
  assert.equal(pyJsonList(["café"]), '[\n    "caf\\u00e9"\n]');
});

test("the judge prompt fills Mem0's three slots", () => {
  const p = mem0JudgePrompt("Q?", "gold $1", "said $&");
  assert.ok(p.includes("Question: Q?\nGold answer: gold $1\nGenerated answer: said $&\n"));
});

test("a Coere Forge /context block is listed as Mem0 lists memories", () => {
  const block = "What you know about this user (from memory):\nWork\n- [2023-05-08] Works as a counselor\n- Likes tea";
  assert.deepEqual(forgeContextLines(block), ["2023-05-08: Works as a counselor", "Likes tea"]);
});

test("LoCoMo F1: multi-hop splits at commas, open-domain keeps the part before a semicolon", () => {
  assert.equal(locomoScore(1, "Paris, Rome", "Rome, Paris"), 1);
  assert.equal(locomoScore(3, "a dog", "dog; a pet"), 1);
});

test("adds, user ids and Mem0's Claude request", () => {
  const msgs = [
    { role: "assistant" as const, content: "B: hi" },
    { role: "user" as const, content: "A: hello" },
  ];
  assert.deepEqual(addPieces(msgs), [msgs]);
  assert.equal(platformUser("8d1b8777", "conv-26:a"), "bench-8d1b8777-conv-26_a");
  assert.deepEqual(anthropicBody({ model: "m", temperature: 0.1, max_tokens: 2000 }), { model: "m", max_tokens: 2000, thinking: { type: "disabled" } });
});
