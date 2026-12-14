import assert from "node:assert/strict";
import { test } from "node:test";

import type { AskClient } from "../src/openai.ts";
import { runLocomo } from "../src/runner.ts";
import type { Dataset, Engine, Row } from "../src/types.ts";

const session = (date: string) => ({ date, at: 0, messages: [{ role: "user" as const, content: "A: I went to Paris" }], mem0Messages: [{ role: "user" as const, content: "A: I went to Paris" }] });
const data: Dataset = {
  sha256: "x",
  units: ["u1", "u2", "u3"].map((id) => ({ id, speakers: ["A", "B"] as const, perspectives: [{ id: "a" as const, sessions: [session("1:00 pm on 1 May, 2023"), session("2:00 pm on 2 May, 2023")] }, { id: "b" as const, sessions: [session("1:00 pm on 1 May, 2023")] }] })),
  questions: ["u1", "u2", "u3"].flatMap((u) => [1, 2].map((i) => ({ id: `${u}:q00${i}`, unit: u, category: "single-hop", locomoCategory: 4 as const, question: "Where did A go?", answer: "Paris" }))),
};

test("the runner adds every session, asks every question once, judges, and forgets", async () => {
  const added: string[] = [];
  const forgotten: string[] = [];
  const engine: Engine = {
    name: "fake",
    durable: true,
    usage: () => ({}),
    async add(user, s) {
      added.push(`${user}@${s.date}`);
      return { adds: 1, failed: 0 };
    },
    async context(user) {
      return { text: "8 May: A went to Paris", lines: ["8 May: A went to Paris"], memories: 1, ms: user.endsWith(":a") ? 10 : 30 };
    },
    async forget(user) {
      forgotten.push(user);
    },
  };
  let calls = 0;
  const model: AskClient = {
    async ask(r) {
      calls += 1;
      // The first answer fails once, to exercise the retry pass.
      if (calls === 1) throw new Error("rate limited");
      return { text: r.system ? "Paris" : '{"label":"CORRECT"}', refused: false, micros: 1, tokens: { input: 1, cached: 0, output: 1 } };
    },
  };
  const rows: Row[] = [];
  await runLocomo({
    data,
    questions: data.questions,
    engine,
    model,
    settings: { answerModel: "m", judgeModel: "m", temperature: 0, answerMaxTokens: 10, judgeMaxTokens: 10, judgeJson: true, concurrency: 2, questionWidth: 2, passes: 3, retryPauseMs: 0, userPrefix: "", runTag: "t" },
    existing: new Set(),
    save: (r) => rows.push(r),
    log: () => {},
    ingested: {},
    onIngested: () => {},
  });
  assert.equal(added.length, 9);
  assert.equal(rows.length, 6);
  assert.equal(new Set(rows.map((r) => r.question_id)).size, 6);
  assert.ok(rows.every((r) => r.verdict && r.latency_ms === 30 && r.memories === 2));
  assert.deepEqual(forgotten.sort(), ["u1:a", "u1:b", "u2:a", "u2:b", "u3:a", "u3:b"]);
});
