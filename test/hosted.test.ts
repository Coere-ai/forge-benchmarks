import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { readLocomo } from "../src/dataset.ts";
import { scrubKey, windowsOf, type HostedDeps, type HostedFetch } from "../src/engines/hosted/client.ts";
import { cogneeEngine, cogneeFound } from "../src/engines/hosted/cognee.ts";
import { cogneeBase } from "../src/engines/hosted/cognee-base.ts";
import { honchoLines, peerId } from "../src/engines/hosted/honcho.ts";
import { hydraDatabase } from "../src/engines/hosted/hydradb.ts";
import { hostedMaker, missingEnv } from "../src/engines/hosted/index.ts";
import { lettaLines } from "../src/engines/hosted/letta.ts";
import { ENGINES } from "../src/engines/hosted/makers.ts";
import { memosCode, memosEngine } from "../src/engines/hosted/memos.ts";
import { hostedUse } from "../src/engines/hosted/rates.ts";
import { addLoads, EMPTY_LOAD, sessionLoad } from "../src/engines/hosted/shape.ts";
import { supermemoryEngine } from "../src/engines/hosted/supermemory.ts";
import { emptyPlatformUsage, HOSTED_IDS as HOSTED_ENGINE_IDS, RunStopped, type BenchEngine, type BenchSession, type HostedEngineId, type PlatformUsage } from "../src/engines/hosted/types.ts";
import type { AskClient } from "../src/openai.ts";
import { runLocomo, SHARED_LINE } from "../src/runner.ts";
import type { Row } from "../src/types.ts";
import { fake, KEY, MAKERS, NAME, OTHERS, TAG, USER, yes, type Answer, type Fake } from "./support/makers.ts";

/**
 * The ten hosted makers' engines, each on a fake of its API with a fake
 * clock: the same things must hold for all of them (a run that works, 429s
 * out of the latency, a 5xx retried, an add that fails, the run's ceiling,
 * the plan's limit, a refused key, a restart, the clean up, and the key
 * never leaving its header), then what each one sends.
 */

const session: BenchSession = {
  at: Date.UTC(2023, 4, 8, 13, 56),
  messages: [
    { role: "user", content: "Caroline: I went to a support group." },
    { role: "assistant", content: "Melanie: That's great!\n[shares a photo of a lake]" },
    { role: "user", content: "Caroline: It helped a lot." },
  ],
  mem0: { timestamp: "1:56 pm on 8 May, 2023" },
};
const load = { ...addLoads(EMPTY_LOAD, sessionLoad(session)), conversations: 1, questions: 2 };

/** An engine on a fake, started. */
async function started(id: HostedEngineId, f = MAKERS[id].make(), o: { cap?: number; usage?: PlatformUsage } = {}) {
  const usage = o.usage ?? emptyPlatformUsage();
  const engine = MAKERS[id].engine({ ...f.deps, ...(o.cap === undefined ? {} : { cap: o.cap }) });
  engine.track!(usage);
  await engine.start!({ searches: 2, load });
  return { f, engine, usage };
}
/** Zep asks for facts and entities at once, and Honcho for both speakers, and the fake's clock runs through both. */
const searchMs = (id: HostedEngineId) => (id === "zep" || id === "honcho" ? 200 : 100);
const mine = (f: Fake) => [...f.names].filter((n) => n.startsWith(`bench-${TAG}-`));

for (const id of HOSTED_ENGINE_IDS) {
  const maker = ENGINES[id].name;
  describe(`${maker} as an engine`, () => {
    it("adds a session, finds it, and records what it took", async () => {
      const { f, engine, usage } = await started(id);
      const r = await engine.add(USER, session, "conv-26.a.s0");
      assert.deepEqual(r, { adds: 1, failed: 0 });
      await engine.ready?.(USER);
      const c = await engine.context(USER, "What did Caroline go to?");
      assert.match(c.text, /support group/i);
      assert.ok(c.memories > 0 && c.lines!.length === c.memories);
      assert.equal(c.ms, searchMs(id));
      assert.equal(engine.scope, id === "memos" ? "speaker" : "conversation");
      assert.equal(engine.durable, true);
      assert.equal(usage.adds, 1);
      assert.equal(usage.addsFailed, 0);
      assert.equal(usage.addMessages, 3);
      assert.equal(usage.searches, 1);
      // Honcho stores at once and reasons later: its wait is `readyMs`, before the questions.
      if (id === "honcho") assert.ok(usage.searchableMs.length === 0 && usage.hosted!.readyMs[0]! > 0);
      else assert.ok(usage.searchableMs.length === 1 && usage.searchableMs[0]! > 0);
      const h = usage.hosted!;
      assert.equal(h.provider, id);
      assert.ok(h.bytesSent >= 80 && h.tokensSent >= h.bytesSent / 4);
      assert.ok(h.used > 0 && h.used <= h.cap, "its use is counted, under the ceiling");
      assert.match(h.need!, /^This run needs /);
      assert.ok(h.requests === f.sent.length && h.requests < h.requestCap);
      const [name, value] = MAKERS[id].auth;
      assert.ok(f.sent.every((s) => s.headers[name] === value));
      assert.deepEqual(mine(f), [NAME]);
    });

    it("waits out a 429 and keeps the wait out of the search time", async () => {
      const { f, engine, usage } = await started(id);
      await engine.add(USER, session, "conv-26.a.s0");
      f.next("search", 2, { status: 429, body: { error: "slow down" }, headers: { "retry-after": "7" } });
      const c = await engine.context(USER, "q?");
      assert.equal(c.ms, searchMs(id));
      assert.ok(c.memories > 0);
      assert.equal(usage.throttled.search, 2);
      assert.equal(usage.throttleWaitMs, 14_000);
      assert.equal(usage.searchesFailed, 0);
    });

    it("waits out a pace limit that names the plan instead of ending the run", async () => {
      const { f, engine, usage } = await started(id);
      await engine.add(USER, session, "conv-26.a.s0");
      f.next("search", 1, { status: 429, body: { error: "Rate limit exceeded: your Free plan allows 60 requests per minute across your organization. Try again in 20 seconds, or upgrade to Pro for 300 requests per minute" } });
      assert.ok((await engine.context(USER, "q?")).memories > 0);
      assert.equal(usage.quotaStop, undefined);
      assert.equal(usage.throttleWaitMs, 20_000);
    });

    it("retries a 5xx, and counts a search that never answers as failed", async () => {
      const { f, engine, usage } = await started(id);
      f.next("add", 1, { status: 500, body: { error: "oops" } });
      assert.deepEqual(await engine.add(USER, session, "conv-26.a.s0"), { adds: 1, failed: 0 });
      assert.equal(usage.serverErrors, 1);
      f.next("search", 1000, { status: 502, body: "bad gateway" });
      const c = await engine.context(USER, "q?");
      assert.deepEqual([c.text, c.memories, c.ms], ["", 0, 0]);
      assert.equal(usage.searchesFailed, 1);
    });

    it("sends a session again when the maker fails it, then counts it as failed", async () => {
      const once = await started(id);
      once.f.failWork(1);
      assert.deepEqual(await once.engine.add(USER, session, "conv-26.a.s0"), { adds: 1, failed: 0 });
      assert.equal(once.usage.addsFailed, 0);
      const always = await started(id);
      always.f.failWork(1000);
      assert.deepEqual(await always.engine.add(USER, session, "conv-26.a.s0"), { adds: 1, failed: 1 });
      assert.equal(always.usage.addsFailed, 1);
      assert.ok(always.usage.lastError);
      for (let i = 1; i < 9; i++) await always.engine.add(USER, session, `conv-26.a.s${i}`);
      await assert.rejects(always.engine.add(USER, session, "conv-26.a.s9"), /failed 10 adds in a row/);
    });

    it("stops at the run's own ceiling, and still cleans up", async () => {
      const each = hostedUse(id, { ...load, questions: 0 });
      const { f, engine, usage } = await started(id, undefined, { cap: Math.ceil(each * 1.6) });
      let stopped: unknown = null;
      for (let i = 0; i < 40 && !stopped; i++) await engine.add(USER, session, `conv-26.a.s${i}`).catch((e: unknown) => (stopped = e));
      assert.ok(stopped instanceof RunStopped && stopped.reason === "engine_quota");
      assert.match(usage.quotaStop!, /the run's own ceiling of/);
      assert.ok(usage.hosted!.used <= usage.hosted!.cap);
      await engine.cleanup!();
      assert.deepEqual(mine(f), []);
    });

    it("stops as capped on the plan's limit, with the maker's words", async () => {
      const { f, engine, usage } = await started(id);
      f.next("add", 1000, MAKERS[id].quota);
      await assert.rejects(engine.add(USER, session, "conv-26.a.s0"), (e: unknown) => e instanceof RunStopped && e.reason === "engine_quota");
      assert.match(usage.quotaStop!, new RegExp(`^${maker} refused a request for the plan's limit, HTTP 4(?:02|03|29): `));
      await engine.cleanup!();
      assert.deepEqual(mine(f), []);
    });

    it("fails at once on a refused key, naming the variable and never the key", async () => {
      const f = MAKERS[id].make();
      f.next("any", 1000, { status: 401, body: { error: `Invalid API key ${KEY}` } });
      const engine = MAKERS[id].engine(f.deps);
      engine.track!(emptyPlatformUsage());
      await assert.rejects(engine.start!({ searches: 2, load }), (e: unknown) => e instanceof Error && e.message.includes("HTTP 401") && e.message.includes(ENGINES[id].keys[0]!) && !e.message.includes(KEY));
      assert.equal(f.sent.length, 1, "one read is enough to know");
    });

    it("cleans up everything of the run after a restart, and nothing of anyone else's", async () => {
      const f = MAKERS[id].make();
      const first = await started(id, f);
      await first.engine.add("conv-26:a", session, "conv-26.a.s0");
      await first.engine.add("conv-30:a", session, "conv-30.a.s0");
      assert.equal(mine(f).length, 2);
      // The run stops and is resumed: a new engine, the usage record as state.json kept it.
      const saved = JSON.parse(JSON.stringify(first.usage)) as PlatformUsage;
      const again = await started(id, f, { usage: saved });
      await again.engine.add("conv-26:a", session, "conv-26.a.s1");
      assert.equal(mine(f).length, 2, "the restart carries on in the same memory");
      assert.ok((await again.engine.context("conv-30:a", "q?")).memories > 0);
      assert.equal(again.usage.adds, 3);
      await again.engine.cleanup!();
      assert.deepEqual([...f.names].sort(), [...OTHERS].sort());
      assert.equal(again.usage.hosted!.notDeleted, 0);
    });

    it("says how many memories it could not delete", async () => {
      const { f, engine, usage } = await started(id);
      await engine.add(USER, session, "conv-26.a.s0");
      f.next("any", 1000, { status: 500, body: "down" });
      await engine.cleanup!();
      assert.equal(usage.hosted!.notDeleted, 1);
    });

    it("never keeps, logs or throws the key", async () => {
      const f = MAKERS[id].make();
      const logged: string[] = [];
      const engine = MAKERS[id].engine({ ...f.deps, log: (e, x) => logged.push(JSON.stringify([e, x])) });
      const usage = emptyPlatformUsage();
      engine.track!(usage);
      await engine.start!({ searches: 2, load });
      f.next("add", 3, { status: 400, body: { detail: `bad key ${KEY} for owner@example.com` } });
      await engine.add(USER, session, "conv-26.a.s0");
      f.next("search", 1, { status: 500, body: `trace ${KEY}` });
      await engine.context(USER, "q?");
      await engine.cleanup!();
      const kept = JSON.stringify(usage) + logged.join("");
      assert.equal(kept.includes("VERYSECRETKEY"), false);
      assert.equal(kept.includes("owner@example.com"), false);
    });
  });
}

describe("what each maker is sent", () => {
  const sentBy = async (id: HostedEngineId) => {
    const { f, engine, usage } = await started(id);
    await engine.add(USER, session, "conv-26.a.s0");
    await engine.ready?.(USER);
    await engine.context(USER, "What did Caroline go to?");
    return { f, usage, find: (end: string, method = "POST") => f.sent.find((s) => s.path.endsWith(end) && s.method === method)! };
  };

  it("Supermemory: one dated document a session in its own LoCoMo settings, linked memories after the results", async () => {
    const { f, find, usage } = await sentBy("supermemory");
    const add = find("/document");
    assert.equal(add.path, `/ns/${NAME}/document`);
    assert.equal(add.body.content, "DATE: 1:56 pm on 8 May, 2023\nCONVERSATION:\nCaroline: I went to a support group.\nMelanie: That's great!\n[shares a photo of a lake]\nCaroline: It helped a lot.");
    assert.equal(add.body.date, "2023-05-08T13:56:00.000Z");
    assert.equal(add.body.dreaming, "instant");
    assert.match(String(add.body.supportingContext), /between two people, Caroline and Melanie/);
    assert.ok(String(add.body.supportingContext).length <= 1500);
    assert.deepEqual(find("/search").body, { query: "What did Caroline go to?", searchMode: "hybrid", limit: 30, include: { related: true } });
    assert.deepEqual(usage.hosted!.accountBefore, { plan: "free", creditUsd: 4.5 });
    assert.ok(f.sent.every((s) => !s.path.startsWith("/v4") && (!s.path.startsWith("/v3") || s.path === "/v3/auth/billing")), "only the billing read is a v3 route");
    const { engine } = await started("supermemory");
    await engine.add(USER, session, "conv-26.a.s0");
    assert.deepEqual((await engine.context(USER, "q")).lines, ["8 May: Caroline went to a support group.", "8 May: Caroline: It helped a lot.", "Caroline looked for a group."]);
  });

  it("Supermemory: refuses to start on less credit than the run needs", async () => {
    const f = MAKERS.supermemory.make();
    const engine = supermemoryEngine(f.deps);
    engine.track!(emptyPlatformUsage());
    await assert.rejects(engine.start!({ searches: 1, load: { ...load, bytes: 40_000_000 } }), /Supermemory has \$4\.50 of credit left; this run needs about \$50/);
  });

  it("Zep: one graph a conversation with its LoCoMo entity types, a batch a session, facts and entities", async () => {
    const { f, find, usage } = await sentBy("zep");
    assert.equal(find("/graphs").body.name, NAME);
    const types = f.sent.find((s) => s.method === "PUT")!;
    assert.deepEqual((types.body.entity_types as { name: string }[]).map((t) => t.name), ["Person", "Preference", "Location", "Event", "Object", "Topic", "Organization", "Document"]);
    const items = find("/items").body.items as Record<string, unknown>[];
    assert.deepEqual(items[0], { type: "graph_episode", graph_uuid: `g:${NAME}`, data: "Caroline (assistant): I went to a support group.", data_type: "message", reference_time: "2023-05-08T13:56:00.000Z" });
    assert.equal(items.length, 3);
    assert.equal(usage.hosted!.used, 3, "a credit a turn under 350 bytes");
    const edges = find("/search/edges");
    assert.equal(edges.url.searchParams.get("page_size"), "15");
    assert.equal(find("/search/nodes").url.searchParams.get("page_size"), "5");
    assert.deepEqual(edges.body, { query: "What did Caroline go to?", reranker: "cross_encoder" });
    const changing = f.sent.filter((s) => /\/(batches|items|process|graphs)$/.test(s.path));
    const once = changing.map((s) => s.headers["idempotency-key"]);
    assert.ok(once.every(Boolean));
    assert.equal(new Set(once).size, once.length, "each call its own key");
  });

  it("Letta: six turn passages at the session's time, its own search tool, and a restart that repeats none", async () => {
    const { find } = await sentBy("letta");
    assert.deepEqual(find("/v1/agents").body.tools, ["archival_memory_search"]);
    const p = find("/archival-memory");
    assert.equal(p.body.created_at, "2023-05-08T13:56:00.000Z");
    assert.match(String(p.body.text), /^Conversation between Caroline and Melanie\nDate: 1:56 pm on 8 May, 2023\n\nCaroline: I went/);
    assert.deepEqual(find("/tools/archival_memory_search/run").body, { args: { query: "What did Caroline go to?" } });

    const long: BenchSession = { ...session, messages: Array.from({ length: 20 }, (_, i) => ({ role: "user" as const, content: `Caroline: line ${i}` })) };
    const f = MAKERS.letta.make();
    const first = await started("letta", f);
    f.next("add", 0, yes());
    await first.engine.add(USER, long, "s0");
    const stored = () => f.sent.filter((s) => s.path.endsWith("/archival-memory")).length;
    assert.equal(stored(), 4);
    const saved = JSON.parse(JSON.stringify(first.usage)) as PlatformUsage;
    saved.hosted!.refs[`${NAME}|part`] = "s0#2";
    const again = await started("letta", f, { usage: saved });
    await again.engine.add(USER, long, "s0");
    assert.equal(stored(), 6, "only the two windows not yet stored");
  });

  it("Letta: reads its tool's answer whichever shape it has", () => {
    assert.deepEqual(lettaLines('[{"content":"a"},{"text":"b"}]'), ["a", "b"]);
    assert.deepEqual(lettaLines([[{ content: "a" }], 1]), ["a"]);
    assert.deepEqual(lettaLines({ results: ["a", "b"] }), ["a", "b"]);
    assert.deepEqual(lettaLines("one\nmore\n\ntwo"), ["one\nmore", "two"]);
    // As the real one answered on 2026-12-30: a list as Python prints it.
    assert.deepEqual(lettaLines(`[{'id': 'p1', 'content': 'Date: 8 May\\n\\nAna: "hi", it\\'s me \\xe9', 'tags': [], 'x': None}, {'content': "Ben's cello", 'ok': True}]`), ['Date: 8 May\n\nAna: "hi", it\'s me é', "Ben's cello"]);
    assert.deepEqual(lettaLines(null), []);
  });

  it("Cognee: windows of six turns in one blocking remember, its LoCoMo retrieval, the context alone", async () => {
    const { find } = await sentBy("cognee");
    const form = find("/remember").form!;
    assert.equal(form.get("run_in_background"), "false");
    assert.equal(form.getAll("raw_data").length, 1);
    assert.equal(find("/remember").headers["content-type"], undefined, "the form sets its own boundary");
    assert.deepEqual(find("/recall").body, { query: "What did Caroline go to?", searchType: "HYBRID_COMPLETION", datasets: [NAME], scope: "graph", onlyContext: true, retrieverSpecificConfig: { chunks_top_k: 20, entities_top_k: 20, facts_top_k: 20, max_edges_per_entity: 10 } });
  });

  it("Cognee: follows a build that outlives its request instead of sending it twice", async () => {
    let t = 0;
    let remembers = 0;
    let looks = 0;
    const engine = cogneeEngine({
      apiKey: KEY,
      runTag: TAG,
      base: "https://acme.aws.cognee.ai",
      now: () => t,
      sleep: async (ms) => void (t += ms),
      fetch: async (url) => {
        const answer = (status: number, body: unknown) => ({ status, headers: { get: () => null }, text: async () => JSON.stringify(body) });
        if (url.endsWith("/remember")) {
          remembers += 1;
          t += 200_000;
          return answer(504, {});
        }
        if (url.includes("/datasets/status")) return answer(200, { "d:1": ++looks < 3 ? "DATASET_PROCESSING_STARTED" : "DATASET_PROCESSING_COMPLETED" });
        return answer(200, [{ id: "d:1", name: NAME }]);
      },
    });
    engine.track!(emptyPlatformUsage());
    await engine.start!({ searches: 1, load });
    assert.deepEqual(await engine.add(USER, session, "s0"), { adds: 1, failed: 0 });
    assert.equal(remembers, 1);
    assert.equal(looks, 5, "completed three times running");
  });

  it("Cognee: what it found, without the instructions it comes wrapped in", () => {
    assert.equal(cogneeFound("The question is: `What is `x`?`\nAnswer using this sectioned context. Keep the answer brief.\nContext:\n`## Relevant passages\nAna: `hi` there`"), "## Relevant passages\nAna: `hi` there");
    assert.equal(cogneeFound("## Relevant passages\nplain"), "## Relevant passages\nplain");
  });

  it("Cognee: only sends the key to an https address on cognee.ai", () => {
    assert.equal(cogneeBase("https://acme.aws.cognee.ai/"), "https://acme.aws.cognee.ai");
    for (const bad of [undefined, "", "acme.aws.cognee.ai", "http://acme.aws.cognee.ai", "https://cognee.ai.evil.com", "https://evilcognee.ai", "https://u:p@acme.cognee.ai", "https://acme.cognee.ai:8443"]) assert.equal(cogneeBase(bad), null, String(bad));
  });

  it("Hindsight: one bank a conversation, a repeatable retain, recall at the API's default size as of the last session", async () => {
    const { f, find, usage } = await sentBy("hindsight");
    const add = find("/memories");
    const item = (add.body.items as Record<string, unknown>[])[0]!;
    assert.equal(item.timestamp, "2023-05-08T13:56:00.000Z");
    assert.equal(item.document_id, "conv-26.a.s0");
    assert.equal(item.context, "Conversation between Caroline and Melanie on 1:56 pm on 8 May, 2023");
    assert.match(String(add.body.operation_id), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.deepEqual(find("/recall").body, { query: "What did Caroline go to?", budget: "high", max_tokens: 4096, include: { entities: null }, query_timestamp: "2023-05-08T13:56:00.000Z" });
    assert.equal(usage.hosted!.readyMs.length, 1);
    const order = f.sent.map((s) => s.path);
    assert.ok(order.findIndex((p) => p.endsWith("/operations")) < order.findIndex((p) => p.endsWith("/recall")), "its consolidation is waited for before a question");
  });

  it("HydraDB: a dated conversation in a collection of its own, the query its docs recommend", async () => {
    const { f, find } = await sentBy("hydradb");
    assert.ok(f.sent.every((s) => s.headers["api-version"] === "2"));
    const c = (find("/context/ingest").body.context as Record<string, unknown>[])[0]!;
    assert.equal(c.happened_at, "2023-05-08");
    assert.equal(c.user_name, "Caroline");
    assert.equal((c.conversation as unknown[]).length, 3);
    assert.deepEqual(find("/query").body, { database: "locomo_bench", collection: NAME, query: "What did Caroline go to?", type: "memory", query_by: "hybrid", mode: "thinking", max_results: 10 });
    assert.ok(!f.sent.some((s) => s.method === "DELETE" && s.path === "/databases"), "the database itself is never deleted");
    assert.equal(hydraDatabase(" my_db "), "my_db");
    assert.equal(hydraDatabase("no spaces"), "locomo_bench");
  });
});

describe("what the four newer makers are sent", () => {
  const long: BenchSession = { ...session, messages: Array.from({ length: 45 }, (_, i) => ({ role: i % 2 ? ("assistant" as const) : ("user" as const), content: `${i % 2 ? "Melanie" : "Caroline"}: line ${i}` })) };
  const sentBy = async (id: HostedEngineId, s = session) => {
    const { f, engine, usage } = await started(id);
    const added = await engine.add(USER, s, "conv-26.a.s0");
    await engine.ready?.(USER);
    const found = await engine.context(USER, "What did Caroline go to?");
    return { f, usage, engine, added, lines: found.lines!, all: (end: string) => f.sent.filter((x) => x.path.endsWith(end)) };
  };

  it("MemOS: 20 turns an add, named and dated, waited for, 20 facts and its preferences a search", async () => {
    const { all, added, usage, lines } = await sentBy("memos", long);
    const adds = all("/add/message");
    assert.deepEqual(added, { adds: 3, failed: 0 });
    assert.deepEqual(adds.map((s) => (s.body.messages as unknown[]).length), [20, 20, 5]);
    assert.deepEqual((adds[0]!.body.messages as unknown[])[1], { role: "assistant", content: "Melanie: line 1", chat_time: "2023-05-08T13:56:00.000Z" });
    assert.ok(adds.every((s) => s.body.async_mode === false && s.body.user_id === NAME && String(s.body.conversation_id).length <= 100));
    assert.deepEqual(all("/search/memory")[0]!.body, { user_id: NAME, query: "What did Caroline go to?", memory_limit_number: 20 });
    assert.deepEqual(lines, ["On 8 May Caroline went to a support group.", "Implicit preference: Caroline likes being heard."]);
    assert.equal(usage.hosted!.used, 4);
  });

  it("MemOS: reads a refusal from the body's code, whatever the HTTP status", async () => {
    assert.deepEqual([0, 40132, 40304, 40300, 40309, 50002, undefined].map((code) => memosCode({ code })), [null, "auth", "quota", "rate", "rate", null, null]);
    const { f, engine, usage } = await started("memos");
    f.next("search", 2, yes({ code: 40309, message: "Rate limit exceeded" }));
    await engine.context(USER, "q?");
    assert.equal(usage.throttled.search, 2);
    const refused = MAKERS.memos.make();
    refused.next("any", 9, yes({ code: 40132, message: "Invalid or expired API Key" }));
    const e = memosEngine(refused.deps);
    e.track!(emptyPlatformUsage());
    await assert.rejects(e.start!({ searches: 1, load }), /MemOS Cloud refused the key/);
  });

  it("MemOS, mem9, EverOS and Honcho: a restart sends none of a session's parts twice", async () => {
    for (const [id, end, whole, left] of [["memos", "/add/message", 3, 1], ["mem9", "/memories", 3, 1], ["everos", "/add", 2, 0], ["honcho", "/messages", 1, 0]] as const) {
      const f = MAKERS[id].make();
      const first = await started(id, f);
      await first.engine.add(USER, long, "s0");
      const adds = () => f.sent.filter((s) => s.method === "POST" && s.path.endsWith(end)).length;
      assert.equal(adds(), whole, id);
      const saved = JSON.parse(JSON.stringify(first.usage)) as PlatformUsage;
      saved.hosted!.refs[`${NAME}|part`] = `s0#${whole - left}`;
      const again = await started(id, f, { usage: saved });
      await again.engine.add(USER, long, "s0");
      assert.equal(adds(), whole + left, id);
    }
  });

  it("EverOS: one owner a conversation, 25 messages an add 30 seconds apart, a flush, hybrid search for 10", async () => {
    const { all, lines, usage } = await sentBy("everos", long);
    const adds = all("/add");
    assert.deepEqual(adds.map((s) => (s.body.messages as unknown[]).length), [25, 20]);
    assert.deepEqual((adds[0]!.body.messages as unknown[])[1], { sender_id: NAME, sender_name: "Melanie", role: "user", timestamp: session.at + 30_000, content: "line 1" });
    assert.equal(all("/flush").length, 1);
    assert.equal(all("/flush")[0]!.body.session_id, adds[0]!.body.session_id);
    assert.deepEqual(all("/search")[0]!.body, { query: "What did Caroline go to?", user_id: NAME, method: "hybrid", top_k: 10 });
    assert.deepEqual(lines, ["2023-05-08T13:56:00Z: Support group: Caroline told Melanie about a support group."]);
    assert.equal(usage.hosted!.used, 4);
  });

  it("EverOS: waits out a 403 once its key has worked, as its gateway answers a rate limit with one", async () => {
    const { f, engine, usage } = await started("everos");
    f.next("search", 1, { status: 403, body: { message: "Forbidden" } });
    assert.ok((await engine.context(USER, "q?")).memories > 0);
    assert.equal(usage.throttled.search, 1);
  });

  it("mem9: both speakers as user, each message with its session's date, the default search, no ingestion dates", async () => {
    const { f, all, lines } = await sentBy("mem9", long);
    const adds = all("/memories").filter((s) => s.method === "POST");
    assert.deepEqual(adds.map((s) => (s.body.messages as unknown[]).length), [20, 20, 5]);
    assert.deepEqual((adds[0]!.body.messages as unknown[])[1], { role: "user", content: "[1:56 pm on 8 May, 2023] Melanie: line 1" });
    assert.deepEqual([adds[0]!.body.mode, adds[0]!.body.sync, adds[0]!.body.appId], ["smart", true, NAME]);
    const search = f.sent.find((s) => s.url.searchParams.has("q"))!.url.searchParams;
    assert.deepEqual([search.get("appId"), search.get("limit")], [NAME, "10"]);
    assert.ok(lines.every((l) => !l.includes("2026")));
  });

  it("mem9: deletes nothing it cannot tell is the run's own", async () => {
    const f = fake((s) => (s.path.endsWith("/batch-delete") ? yes({ deleted: 1 }) : s.method === "GET" ? yes({ memories: [{ id: "x", appId: "someone-else", content: "theirs" }] }) : yes({})), () => "other");
    const { engine, usage } = await started("mem9", f);
    await engine.add(USER, session, "s0");
    await engine.cleanup!();
    assert.ok(!f.sent.some((s) => s.path.endsWith("/batch-delete")));
    assert.equal(usage.hosted!.notDeleted, 1);
  });

  it("Honcho: a workspace with both speakers, dated messages, its queue and a dream waited out, both contexts a question", async () => {
    const { f, all, lines, usage } = await sentBy("honcho");
    assert.equal(f.sent.find((s) => s.path === "/v3/workspaces")!.body.id, NAME);
    assert.deepEqual(all("/sessions")[0]!.body, { id: "chat", peers: { Caroline: { observe_me: true, observe_others: false }, Melanie: { observe_me: true, observe_others: false } } });
    const messages = all("/messages")[0]!.body.messages as unknown[];
    assert.deepEqual(messages[1], { peer_id: "Melanie", content: "That's great!\n[shares a photo of a lake]", created_at: "2023-05-08T13:56:00.000Z" });
    assert.deepEqual(all("/schedule_dream").map((s) => s.body.observer), ["Caroline", "Melanie"]);
    const order = f.sent.map((s) => s.path.split("/").at(-1));
    assert.ok(order.lastIndexOf("schedule_dream") < order.lastIndexOf("status") && order.lastIndexOf("status") < order.indexOf("context"), "nothing is asked before the dream is done");
    assert.equal(all("/context").length, 2);
    assert.ok(all("/context").every((s) => [...s.url.searchParams.keys()].join() === "search_query"), "its own defaults");
    assert.deepEqual(lines.slice(0, 2), ["[2023-05-08 13:56:00] Caroline went to a support group.", "About Caroline: Name: Caroline"]);
    assert.equal(usage.hosted!.readyMs.length, 1);
    assert.equal(peerId("Ana María"), "Ana_Mar_a");
    assert.deepEqual(honchoLines("Ana", null), []);
  });
});

describe("one conversation through the runner, on each maker's fake", () => {
  const CHAT = [
    {
      sample_id: "conv-1",
      conversation: {
        speaker_a: "Caroline",
        speaker_b: "Melanie",
        session_1_date_time: "1:56 pm on 8 May, 2023",
        session_1: [{ speaker: "Caroline", text: "I went to a support group." }, { speaker: "Melanie", text: "That's great!", blip_caption: "a photo of a lake" }],
        session_2_date_time: "10:00 am on 20 June, 2023",
        session_2: [{ speaker: "Melanie", text: "I painted a sunrise." }, { speaker: "Caroline", text: "Send me a picture!" }],
      },
      qa: [{ question: "What did Caroline go to?", answer: "support group", category: 4 }, { question: "When did Caroline go?", answer: "8 May 2023", category: 2 }],
    },
  ];
  const settings = { answerModel: "gpt-4o-mini", judgeModel: "gpt-4o-mini", temperature: 0, answerMaxTokens: 1000, judgeMaxTokens: 200, judgeJson: true, concurrency: 2, questionWidth: 2, passes: 3, retryPauseMs: 0, userPrefix: "", runTag: TAG };
  for (const id of HOSTED_ENGINE_IDS)
    it(`${ENGINES[id].name}: adds, waits, answers, judges, counts and cleans up`, async () => {
      const f = MAKERS[id].make();
      const env = { ...Object.fromEntries(ENGINES[id].keys.map((k) => [k, KEY])), COGNEE_BASE_URL: "https://a.aws.cognee.ai" };
      const engine = hostedMaker(id, { runTag: TAG, env, fetch: f.deps.fetch, now: f.deps.now, sleep: f.deps.sleep });
      const answers: string[] = [];
      const model: AskClient = {
        async ask(r) {
          if (r.system) answers.push(r.system);
          return { text: r.system ? "a support group" : '{"label": "CORRECT"}', refused: false, micros: 1, tokens: { input: 1, cached: 0, output: 1 } };
        },
      };
      const data = readLocomo(CHAT, "sha");
      const rows: Row[] = [];
      const totals = await runLocomo({ data, questions: data.questions, engine, model, settings, existing: new Set(), save: (r) => rows.push(r), log: () => {}, ingested: {}, onIngested: () => {} });
      await engine.cleanup!();
      assert.equal(rows.length, 2);
      assert.ok(rows.every((r) => r.verdict && r.memories! > 0 && r.latency_ms! >= 100));
      assert.ok(answers.every((p) => /support group/.test(p)), "the maker's memories are in the answer prompt");
      const speaker = id === "memos";
      assert.ok(answers.every((p) => p.includes(SHARED_LINE) !== speaker));
      assert.equal(totals.sessionsAdded, speaker ? 4 : 2);
      const usage = engine.usage() as unknown as PlatformUsage;
      assert.equal(usage.addsFailed + usage.searchesFailed, 0);
      assert.equal(usage.searches, speaker ? 4 : 2);
      assert.match(usage.hosted!.need!, /^This run needs /);
      assert.deepEqual([...f.names].sort(), [...OTHERS].sort(), "nothing of the run is left, and nothing else is gone");
      assert.ok(!JSON.stringify([rows, usage, engine.state!()]).includes(KEY));
    });
});

describe("a hosted maker's settings", () => {
  it("says which variables are missing, and takes Cognee's address on cognee.ai alone", () => {
    for (const id of HOSTED_ENGINE_IDS) assert.ok(ENGINES[id].keys.every((k) => missingEnv(id, {})!.includes(k)));
    assert.equal(missingEnv("zep", { ZEP_API_KEY: "x" }), null);
    assert.match(missingEnv("cognee", { COGNEE_API_KEY: "x", COGNEE_BASE_URL: "https://evil.com" })!, /cognee\.ai/);
    assert.throws(() => hostedMaker("zep", { runTag: TAG, env: {} }), /ZEP_API_KEY/);
  });

  it("takes a key, and anything shaped like one, out of a message", () => {
    assert.equal(scrubKey(`bad ${KEY}`, KEY), "bad [key]");
    assert.equal(scrubKey("bad hsk_abcdef123456 and sm_ZZZZZZZZ", ""), "bad [key] and [key]");
    assert.equal(scrubKey("mail a@b.co", ""), "mail [email]");
  });

  it("cuts a session into dated windows", () => {
    const s: BenchSession = { ...session, messages: Array.from({ length: 13 }, (_, i) => ({ role: "user" as const, content: `Ana: ${i}` })) };
    assert.equal(windowsOf(s, 6).length, 3);
    assert.ok(windowsOf(s, 6).every((w) => w.includes("Date: 1:56 pm on 8 May, 2023")));
  });
});
