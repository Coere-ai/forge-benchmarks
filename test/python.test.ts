import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";

import { readLocomo } from "../src/dataset.ts";
import { openMeter } from "../src/engines/openai-meter.ts";
import { pythonEngine, PYTHON_SYSTEMS, type PythonSystem } from "../src/engines/python.ts";
import type { AskClient } from "../src/openai.ts";
import { runLocomo, SHARED_LINE } from "../src/runner.ts";
import type { Row } from "../src/types.ts";
import { least, mockOpenAi } from "./support/mock-openai.ts";

/**
 * LangMem and Graphiti themselves, in their helper processes, on a stand in
 * for OpenAI (support/mock-openai.ts): the real libraries and database, no
 * key and no cost. They need uv, which downloads the libraries the first time.
 */

const KEY = "sk-proj-VERYSECRETKEY-0123456789";
const uv = spawnSync("uv", ["--version"]).status === 0;

/** What a model would take from a turn: who spoke, and the turn itself as a fact. */
function extract(r: { name: string; schema: Record<string, unknown>; text: string; tool: boolean }): unknown {
  const said = [...r.text.matchAll(/(Caroline|Melanie): ([^"\\<\n]{5,200})/g)].at(-1);
  if (r.name === "Memory") return { content: said ? `${said[1]} said: ${said[2]}` : "nothing" };
  if (r.name === "ExtractedEntities") return { extracted_entities: ["Caroline", "Melanie"].map((name) => ({ name, entity_type_id: 0, episode_indices: [0] })) };
  if (r.name === "ExtractedEdges") return { edges: [{ ...(least({ $ref: "#/$defs/Edge" }, r.schema) as object), source_entity_name: "Caroline", target_entity_name: "Melanie", relation_type: "TOLD", fact: said ? `${said[1]} said: ${said[2]}` : "x", valid_at: "2023-05-08T13:56:00Z" }] };
  return r.tool ? null : least(r.schema);
}

const CHAT = [
  {
    sample_id: "conv-26",
    conversation: {
      speaker_a: "Caroline",
      speaker_b: "Melanie",
      session_1_date_time: "1:56 pm on 8 May, 2023",
      session_1: [
        { speaker: "Caroline", dia_id: "D1:1", text: "I went to a support group yesterday." },
        { speaker: "Melanie", dia_id: "D1:2", text: "That's great, I painted a lake sunrise." },
      ],
      session_2_date_time: "1:14 pm on 25 May, 2023",
      session_2: [{ speaker: "Caroline", dia_id: "D2:1", text: "I ran a charity race on Saturday." }],
    },
    qa: [
      { question: "When did Caroline go to a support group?", answer: "7 May 2023", category: 2, evidence: ["D1:1"] },
      { question: "What did Melanie paint?", answer: "a lake sunrise", category: 4, evidence: ["D1:2"] },
    ],
  },
];

const settings = { answerModel: "gpt-4o-mini", judgeModel: "gpt-4o-mini", temperature: 0, answerMaxTokens: 1000, judgeMaxTokens: 200, judgeJson: true, concurrency: 1, questionWidth: 2, passes: 1, retryPauseMs: 0, userPrefix: "", runTag: "abcd1234" };

describe("one conversation through the real library, on a stand in for OpenAI", { skip: uv ? false : "uv is not installed", concurrency: true }, () => {
  for (const system of Object.keys(PYTHON_SYSTEMS) as PythonSystem[])
    it(`${PYTHON_SYSTEMS[system].name}: adds, finds, answers, judges and counts what it spent`, async () => {
      const openai = await mockOpenAi(extract);
      const engine = pythonEngine(system, { env: { ...process.env, OPENAI_API_KEY: KEY, SOME_OTHER_KEY: "x" }, upstream: openai.url, retryMs: 10 });
      const answers: string[] = [];
      const model: AskClient = {
        async ask(r) {
          if (r.system) answers.push(r.system);
          return { text: r.system ? "a lake sunrise" : '{"label": "CORRECT"}', refused: false, micros: 1, tokens: { input: 1, cached: 0, output: 1 } };
        },
      };
      try {
        const data = readLocomo(CHAT, "sha");
        const rows: Row[] = [];
        await runLocomo({ data, questions: data.questions, engine, model, settings, existing: new Set(), save: (r) => rows.push(r), log: () => {}, ingested: {}, onIngested: () => {} });
        const shared = system === "graphiti";
        assert.equal(rows.length, 2);
        assert.ok(rows.every((r) => r.verdict && r.memories! > 0 && r.latency_ms !== null));
        assert.ok(answers.some((a) => /lake sunrise|charity race/.test(a)), "what the library kept is in the answer prompt");
        assert.ok(answers.every((a) => a.includes(SHARED_LINE) === shared));
        if (shared) assert.match(answers[0]!, /2023-05-08: /, "a fact's own date is listed with it");
        else assert.ok(openai.sent.some((s) => JSON.stringify(s.body).includes("1:56 pm on 8 May, 2023 | Caroline: I went to a support group yesterday.")), "each message carries its date");
        const u = engine.usage() as unknown as { adds: number; addsFailed: number; lastError?: string; searches: number; versions: Record<string, string>; build: { models: Record<string, { calls: number }>; micros: number; unpriced: string[] } };
        assert.equal(u.addsFailed, 0, u.lastError);
        assert.equal(u.adds, shared ? 2 : 4);
        assert.equal(u.searches, shared ? 2 : 4);
        assert.deepEqual(Object.keys(u.build.models).sort(), [shared ? "gpt-6-luna" : "gpt-4o-mini", "text-embedding-3-small"].sort());
        assert.deepEqual(u.build.unpriced, []);
        assert.ok(u.build.micros > 0);
        assert.equal(Object.values(u.build.models).reduce((n, m) => n + m.calls, 0), openai.sent.length, "every call is counted");
        assert.ok(openai.sent.every((s) => s.auth === `Bearer ${KEY}`));
        assert.ok(!JSON.stringify([u, rows, engine.state!()]).includes(KEY));
      } finally {
        await engine.cleanup!();
        await openai.close();
      }
    });
});

describe("the helper's OpenAI calls", () => {
  it("go through a local server that wants the run's token, takes three calls, and hides the key", async () => {
    const seen: string[] = [];
    const openai = await mockOpenAi(() => ({}));
    const meter = await openMeter({ apiKey: KEY, upstream: openai.url });
    const post = (path: string, token = meter.token, body: unknown = { model: "text-embedding-3-small", input: ["a"] }) => fetch(`${meter.baseUrl}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    try {
      assert.equal((await post("/embeddings", "nope")).status, 401);
      assert.equal((await post("/files")).status, 404);
      assert.equal(openai.sent.length, 0);
      const ok = await post("/embeddings");
      seen.push(await ok.text());
      assert.equal(ok.status, 200);
      assert.equal(openai.sent.length, 1);
      assert.equal(meter.usage().models["text-embedding-3-small"]!.calls, 1);
      assert.ok(meter.token !== KEY && !seen.join().includes(KEY) && !JSON.stringify(meter.usage()).includes(KEY));
    } finally {
      await meter.close();
      await openai.close();
    }
  });

  it("asks for OPENAI_API_KEY before anything starts", async () => {
    await assert.rejects(async () => pythonEngine("langmem", { env: {} }).start!({ searches: 1 }), /OPENAI_API_KEY/);
  });
});
