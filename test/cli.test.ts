import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ENGINES } from "../src/engines/hosted/makers.ts";
import { HOSTED_IDS, type HostedEngineId } from "../src/engines/hosted/types.ts";
import { KEY } from "./support/makers.ts";

/** `npm run locomo` itself, as its own process: every hosted maker for one conversation on a fake of its API (support/preload.ts), and what a run says when something is missing. */

const root = fileURLToPath(new URL("..", import.meta.url));
const DATA = JSON.stringify([
  {
    sample_id: "conv-26",
    conversation: {
      speaker_a: "Caroline",
      speaker_b: "Melanie",
      session_1_date_time: "1:56 pm on 8 May, 2023",
      session_1: [
        { speaker: "Caroline", dia_id: "D1:1", text: "I went to a support group yesterday." },
        { speaker: "Melanie", dia_id: "D1:2", text: "That's great!" },
      ],
      session_2_date_time: "1:14 pm on 25 May, 2023",
      session_2: [{ speaker: "Caroline", dia_id: "D2:1", text: "I ran a charity race on Saturday." }],
    },
    qa: [
      { question: "When did Caroline go to a support group?", answer: "7 May 2023", category: 2, evidence: ["D1:1"] },
      { question: "What did Caroline run?", answer: "a charity race", category: 4, evidence: ["D2:1"] },
    ],
  },
]);

const envOf = (id: HostedEngineId) => ({ ...Object.fromEntries(ENGINES[id].keys.map((k) => [k, KEY])), ...(id === "cognee" ? { COGNEE_BASE_URL: "https://a.aws.cognee.ai" } : {}) });

function folder() {
  const dir = mkdtempSync(join(tmpdir(), "forge-bench-test-"));
  const cfg = JSON.parse(readFileSync(join(root, "config/locomo.json"), "utf8"));
  cfg.dataset = { ...cfg.dataset, url: "https://dataset.test/locomo.json", sha256: createHash("sha256").update(DATA).digest("hex") };
  writeFileSync(join(dir, "config.json"), JSON.stringify(cfg));
  return dir;
}

function cli(args: string[], env: Record<string, string>, cwd = root): Promise<{ code: number | null; text: string }> {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, ["--import", pathToFileURL(join(root, "node_modules/tsx/dist/loader.mjs")).href, ...(env.BENCH_FAKE ? ["--import", pathToFileURL(join(root, "test/support/preload.ts")).href] : []), join(root, "src/cli.ts"), ...args], { cwd, env: { PATH: process.env.PATH!, ...env } });
    let text = "";
    c.stdout.on("data", (b) => (text += b));
    c.stderr.on("data", (b) => (text += b));
    c.on("exit", (code) => resolve({ code, text }));
  });
}

const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

describe("npm run locomo on every hosted maker", { concurrency: 3 }, () => {
  for (const id of HOSTED_IDS)
    it(`${ENGINES[id].name}: one conversation, start to clean up, the key nowhere`, async () => {
      const dir = folder();
      const r = await cli(["--system", id, "--conversations", "1", "--config", "config.json", "--out", "run"], { ...envOf(id), OPENAI_API_KEY: KEY, BENCH_FAKE: id, BENCH_FAKE_DATA: DATA, BENCH_FAKE_LEFT: join(dir, "left.json") }, dir);
      assert.equal(r.code, 0, r.text);
      const run = json(join(dir, "run/run.json"));
      assert.equal(run.status, "done", r.text);
      assert.equal(run.answered, 2);
      assert.equal(run.concurrency, id === "letta" ? 2 : 4);
      assert.equal(run.engineUsage.addsFailed, 0);
      assert.equal(run.engineUsage.hosted.notDeleted, 0);
      assert.match(r.text, /This run needs /);
      assert.deepEqual(json(join(dir, "left.json")), { left: [], others: true, requests: json(join(dir, "left.json")).requests, maker: ENGINES[id].name });
      assert.deepEqual(json(join(dir, "run/state.json")).ingested, {}, "nothing is left to carry on from");
      const written = readdirSync(join(dir, "run")).map((f) => readFileSync(join(dir, "run", f), "utf8"));
      assert.ok(![r.text, ...written].some((t) => t.includes(KEY)), "the key is in no file and no line");
    });
});

describe("npm run locomo", { concurrency: 3 }, () => {
  it("keeps the memories on Ctrl+C, says how to carry on, and does", async () => {
    const dir = folder();
    const env = { ...envOf("zep"), OPENAI_API_KEY: KEY, BENCH_FAKE: "zep", BENCH_FAKE_DATA: DATA, BENCH_FAKE_LEFT: join(dir, "left.json") };
    const a = await cli(["--system", "zep", "--config", "config.json", "--out", "run"], { ...env, BENCH_FAKE_STOP: "1" }, dir);
    assert.equal(a.code, 130, a.text);
    assert.match(a.text, /--resume run/);
    assert.match(a.text, /--clean run/);
    assert.equal(json(join(dir, "left.json")).left.length, 1);
    const state = json(join(dir, "run/state.json"));
    assert.equal(Object.values(state.ingested)[0], 2);
    assert.ok(Object.keys(state.engine.hosted.refs).length > 0);
    const c = await cli(["--clean", "run", "--config", "config.json"], env, dir);
    assert.equal(c.code, 0, c.text);
    assert.deepEqual(json(join(dir, "run/state.json")).ingested, {});
    const b = await cli(["--resume", "run", "--config", "config.json"], env, dir);
    assert.equal(b.code, 0, b.text);
    assert.equal(json(join(dir, "run/run.json")).answered, 2);
  });

  it("says what is missing, by name, and starts nothing", async () => {
    for (const id of HOSTED_IDS.slice(0, 3)) {
      const r = await cli(["--system", id], { OPENAI_API_KEY: KEY });
      assert.equal(r.code, 2);
      assert.ok(r.text.includes(ENGINES[id].keys[0]!) && r.text.includes(ENGINES[id].keyPage));
    }
    assert.match((await cli(["--system", "zep"], envOf("zep"))).text, /OPENAI_API_KEY is not set/);
    assert.match((await cli(["--system", "nope"], {})).text, /--system must be one of .*supermemory.*graphiti/);
    assert.match((await cli(["--resume", "no-such-run"], {})).text, /holds no run/);
  });
});
