import type { BenchEngine } from "./types.ts";
import { hostedClient, memoryName, obj, ok, runPrefix, SETTLE_MS, str, windowsOf, type HostedDeps } from "./client.ts";
import { follow, hostedEngine } from "./engine.ts";
import { WINDOW_TURNS } from "./shape.ts";
import { COGNEE_RATES, tokensOf } from "./rates.ts";

/**
 * Cognee Cloud as a benchmark engine, checked 2026-12-22:
 *
 * - REST API v1 on the workspace's own address, `https://<tenant>.aws.cognee.ai`
 *   or `.gcp.cognee.ai`
 *   (COGNEE_BASE_URL, shown on its API Keys page; docs.cognee.ai/api-reference/introduction),
 *   `X-Api-Key: <COGNEE_API_KEY>`. The spec is docs.cognee.ai/cognee_openapi_spec.json.
 * - The run follows Cognee's own LoCoMo runner
 *   (github.com/topoteretes/cognee, cognee/eval_framework/locomo): one
 *   dataset a conversation, `remember` with one document per window of six
 *   turns under a dated header and its default prompts, and
 *   HYBRID_COMPLETION retrieval with 20 passages, 20 entities, 20 facts and
 *   at most 10 edges an entity (configs/locomo_hybrid_20_20_20.json).
 * - Different from theirs: theirs sends a whole conversation in one
 *   `remember`; here each session is one, in order, as an app's sessions
 *   come. `onlyContext` returns what Cognee's own model would have read
 *   rather than its answer, so every engine answers with the same model and
 *   prompt; their answer prompt and judge are not used. It comes wrapped in
 *   instructions to that model, which are taken off for the same reason.
 *
 * `run_in_background: false` makes `remember` answer once the graph is
 * built, so its round trip is the time to searchable. If the connection
 * ends first (a gateway's own time limit), the same run is followed on
 * GET /datasets/status instead of being sent again. A 402 is credit used
 * up, a 429 is credit held by work in flight or a workspace waking up (both
 * with a wait). Cognee gives no balance to a key and does not say whether a
 * recall for the context alone is charged. POST /forget deletes a dataset
 * with the recall history of its questions.
 */

const TRIES = 3;
/** Under the 300 s a Node request waits for its first byte. */
const REMEMBER_TIMEOUT_MS = 280_000;
/** A lost connection sooner than this never reached the graph build: the request is sent again. */
const STARTED_MS = 30_000;
const RETRIEVAL = { chunks_top_k: 20, entities_top_k: 20, facts_top_k: 20, max_edges_per_entity: 10 } as const;

/** What Cognee found, without the instructions to its own model it comes wrapped in: every engine here answers under the same ones. */
export function cogneeFound(text: string): string {
  const open = /^The question is: `[\s\S]*?`\s*\nAnswer using this sectioned context\.[^\n]*\n\s*Context:\s*\n`/.exec(text);
  return open ? text.slice(open[0].length).replace(/`\s*$/, "") : text;
}

export function cogneeEngine(d: HostedDeps & { base: string }): BenchEngine {
  const c = hostedClient({ ...d, provider: "cognee", base: `${d.base}/api/v1`, auth: { "x-api-key": d.apiKey }, unit: "usd", addUnit: "session" });

  const datasets = async (soft: boolean): Promise<{ id: string; name: string }[]> => {
    const r = await c.call("GET", "/datasets/", "other", { soft, ...(soft ? { tries: 4 } : {}) });
    // A list that did not read is not an empty one: the clean up counts what it could not see as not deleted.
    if (!ok(r)) throw new Error(`Cognee's datasets did not read (HTTP ${r.status}).`);
    return (r.list ?? []).map((x) => ({ id: str(obj(x).id) ?? "", name: str(obj(x).name) ?? "" })).filter((x) => x.id && x.name.startsWith(runPrefix(d.runTag)));
  };

  /** Follows a dataset's build that outlived its request. */
  const settle = async (user: string, from: number): Promise<"done" | "failed" | "timeout"> => {
    let id = "";
    let done = 0;
    return follow(c, from, SETTLE_MS, async () => {
      id ||= (await datasets(false)).find((x) => x.name === user)?.id ?? "";
      if (!id) return null;
      const r = await c.call("GET", `/datasets/status?dataset=${encodeURIComponent(id)}`, "poll");
      const status = str(r.json?.[id]);
      if (status === "DATASET_PROCESSING_ERRORED") return "failed";
      // The session before this one may still show as completed for a moment, so it must read so three times running.
      done = status === "DATASET_PROCESSING_COMPLETED" ? done + 1 : 0;
      return done >= 3 ? "done" : null;
    });
  };

  return hostedEngine("cognee", c, (u) => memoryName(d.runTag, u), {
    async check() {
      const r = await c.call("GET", "/datasets/", "other");
      if (!ok(r)) throw new Error(`Cognee did not answer (HTTP ${r.status}). Check COGNEE_BASE_URL.`);
    },

    async add(user, session) {
      const windows = windowsOf(session, WINDOW_TURNS);
      const bytes = windows.reduce((n, w) => n + Buffer.byteLength(w), 0);
      c.usage.addMessages += session.messages.length;
      let why: string | null = null;
      for (let attempt = 0; attempt < TRIES; attempt++) {
        if (attempt > 0) await c.sleep(2000 * attempt);
        c.spend(Math.ceil(tokensOf(bytes) * COGNEE_RATES.ingestMultiple * COGNEE_RATES.perToken));
        const form = new FormData();
        for (const w of windows) form.append("raw_data", w);
        form.append("datasetName", user);
        form.append("run_in_background", "false");
        // One try: a lost connection may mean the build goes on, which settle() then follows.
        const r = await c.call("POST", "/remember", "add", { form, timeoutMs: REMEMBER_TIMEOUT_MS, tries: 1 });
        c.usage.addRequests += 1;
        let end: "done" | "failed" | "timeout" | null = null;
        const status = str(r.json?.status)?.toLowerCase() ?? "";
        if (ok(r)) end = /error|fail/.test(status) ? "failed" : /running|initiated|started|pending/.test(status) ? await settle(user, r.sentAt) : "done";
        else if ((r.status === 0 || r.status === 502 || r.status === 504) && c.now() - r.sentAt >= STARTED_MS) end = await settle(user, r.sentAt);
        else why = `HTTP ${r.status}`;
        if (end === "done") {
          c.usage.addRequestMs.push(Math.round(r.ms));
          c.sent(windows.join("\n"));
          c.added({ ok: true, searchableMs: c.now() - r.sentAt });
          return { adds: 1, failed: 0 };
        }
        if (end === "timeout") {
          why = "a session took over 15 minutes to process";
          break;
        }
        if (end === "failed") {
          c.usage.eventsFailed += 1;
          why = "Cognee could not process a session";
        }
      }
      c.added({ ok: false, why: c.usage.lastError ?? why });
      return { adds: 1, failed: 1 };
    },

    async search(user, query) {
      const r = await c.call("POST", "/recall", "search", { body: { query, searchType: "HYBRID_COMPLETION", datasets: [user], scope: "graph", onlyContext: true, retrieverSpecificConfig: RETRIEVAL } });
      if (!ok(r)) return null;
      const entries = (r.list ?? []).map(obj);
      const texts = entries.filter((e) => e.source !== "system").map((e) => str(e.text)).filter((x): x is string => !!x).map(cogneeFound);
      const marker = entries.find((e) => e.source === "system");
      if (!texts.length && marker) c.usage.lastError = c.scrub(str(marker.text) ?? "Cognee's memory was still being built");
      // Counted at the published token price, though Cognee does not say whether a recall for the context alone is charged.
      c.spend(Math.ceil(tokensOf(texts.reduce((n, t) => n + Buffer.byteLength(t), 0)) * COGNEE_RATES.perToken));
      return { lines: texts.flatMap((t) => t.split("\n")).map((l) => l.trim()).filter(Boolean), ms: r.ms };
    },

    async remove(user) {
      const all = await datasets(true);
      const id = all.find((x) => x.name === user)?.id;
      if (!id) return true;
      const r = await c.call("POST", "/forget", "other", { body: { datasetId: id }, soft: true, tries: 3 });
      return ok(r) || r.status === 404;
    },

    mine: async () => (await datasets(true)).map((x) => x.name),
  });
}

