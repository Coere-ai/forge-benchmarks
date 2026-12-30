import { createHash } from "node:crypto";

import type { BenchEngine } from "./types.ts";
import { arr, dateLine, hostedClient, linesOf, memoryName, obj, ok, runPrefix, SETTLE_MS, speakersOf, str, type HostedDeps } from "./client.ts";
import { follow, hostedEngine } from "./engine.ts";
import { HINDSIGHT_RATES, HINDSIGHT_RECALL_TOKENS, tokensOf } from "./rates.ts";

/**
 * Hindsight Cloud (Vectorize) as a benchmark engine, checked 2026-12-22:
 *
 * - REST API, https://api.hindsight.ai (docs.hindsight.ai/cloud/api-integration;
 *   the spec is hindsight.ai/oss/openapi.json), `Authorization: Bearer
 *   <HINDSIGHT_API_KEY>`.
 * - The run follows the maker's own benchmark
 *   (github.com/vectorize-io/agent-memory-benchmark, dataset/locomo.py and
 *   memory/hindsight.py): one bank a conversation, one item a session with
 *   its own time, a document id and the context "Conversation between A and
 *   B"; asynchronous retains followed to their end, then every operation of
 *   the bank (its consolidation) before a question is asked (`ready`);
 *   recall over every memory type at budget `high`, the last session's date
 *   as `query_timestamp`.
 * - Different from theirs: `max_tokens` is the API's documented default,
 *   4,096. Theirs asks for 32,768 tokens of memories and 16,384 more of raw
 *   chunks, over twice a whole LoCoMo conversation (about 21,000 tokens), so
 *   it would test the answer model's reading rather than recall, at up to
 *   eight times the price of a recall. A higher setting may score higher:
 *   the README says so.
 *
 * Billing (docs.hindsight.ai/cloud/billing): retain on the tokens of content
 * and context, recall on the tokens of the results, consolidation and
 * failed calls free. An item with a document id sent again replaces itself,
 * and an `operation_id` we choose makes a repeated retain the same one, so a
 * retry or a restart adds nothing twice. A 402 is credit used up. No route
 * giving the balance to a key is documented.
 */

export const HINDSIGHT_BASE = "https://api.hindsight.ai";
const TRIES = 3;
/** The longest a bank's consolidation is waited for before its questions go ahead anyway. */
const READY_MS = 30 * 60_000;

/** A fixed UUID for one retain of this run, so sending it again is the same operation. */
function operationId(text: string): string {
  const h = createHash("sha256").update(text).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function hindsightEngine(d: HostedDeps): BenchEngine {
  const c = hostedClient({ ...d, provider: "hindsight", base: `${HINDSIGHT_BASE}/v1/default`, auth: { authorization: `Bearer ${d.apiKey}` }, unit: "usd", addUnit: "session" });
  const bank = (name: string) => `/banks/${encodeURIComponent(name)}`;

  return hostedEngine("hindsight", c, (u) => memoryName(d.runTag, u), {
    async check() {
      const r = await c.call("GET", "/banks?limit=1", "other");
      if (!ok(r)) throw new Error(`Hindsight did not answer (HTTP ${r.status}).`);
    },

    async add(user, session, idempotency) {
      if (!c.hosted.refs[`${user}|bank`]) {
        const made = await c.call("PUT", bank(user), "other", { body: {} });
        if (!ok(made)) throw new Error(`Hindsight did not make a bank (HTTP ${made.status})${c.usage.lastError ? `: ${c.usage.lastError}` : ""}.`);
        c.hosted.refs[`${user}|bank`] = "1";
      }
      const content = linesOf(session).join("\n");
      const who = speakersOf(session);
      const context = who.length > 1 ? `Conversation between ${who.join(" and ")} on ${dateLine(session)}` : `Conversation on ${dateLine(session)}`;
      const timestamp = new Date(session.at).toISOString();
      c.usage.addMessages += session.messages.length;
      let why: string | null = null;
      for (let attempt = 0; attempt < TRIES; attempt++) {
        if (attempt > 0) await c.sleep(2000 * attempt);
        const op = operationId(`${user}.${idempotency}.${attempt}`);
        c.spend(Math.ceil((tokensOf(Buffer.byteLength(content)) + tokensOf(Buffer.byteLength(context))) * HINDSIGHT_RATES.perRetainToken));
        const r = await c.call("POST", `${bank(user)}/memories`, "add", { body: { items: [{ content, context, timestamp, document_id: idempotency }], async: true, operation_id: op } });
        c.usage.addRequests += 1;
        if (!ok(r)) {
          why = `HTTP ${r.status}`;
          continue;
        }
        c.usage.addRequestMs.push(Math.round(r.ms));
        const id = str(r.json?.operation_id);
        const end = !id && r.json?.async === false ? "done" : await follow(c, r.sentAt, SETTLE_MS, async () => {
          const p = await c.call("GET", `${bank(user)}/operations/${encodeURIComponent(id ?? op)}`, "poll");
          const status = str(p.json?.status);
          if (status === "failed" || status === "cancelled") {
            const reason = str(p.json?.error_message);
            if (reason) c.usage.lastError = c.scrub(reason);
            return "failed";
          }
          return status === "completed" ? "done" : null;
        });
        if (end === "done") {
          c.sent(content);
          c.added({ ok: true, searchableMs: c.now() - r.sentAt });
          c.hosted.refs[`${user}|asof`] = timestamp;
          return { adds: 1, failed: 0 };
        }
        if (end === "failed") {
          c.usage.eventsFailed += 1;
          why = "Hindsight could not process a session";
        } else {
          why = "a session took over 15 minutes to process";
          break;
        }
      }
      c.added({ ok: false, why: c.usage.lastError ?? why });
      return { adds: 1, failed: 1 };
    },

    async ready(user) {
      const from = c.now();
      const end = await follow(c, from, READY_MS, async () => {
        let open = 0;
        for (const status of ["pending", "processing"]) {
          const r = await c.call("GET", `${bank(user)}/operations?status=${status}&limit=1`, "poll");
          if (!ok(r)) return null;
          open += Number(r.json?.total) || 0;
        }
        return open === 0 ? "done" : null;
      });
      if (end !== "done") c.log("bench_hindsight_not_consolidated");
    },

    async search(user, query) {
      const most = Math.ceil(HINDSIGHT_RECALL_TOKENS * HINDSIGHT_RATES.perRecallToken);
      // Held at the most a recall can cost, then set to what its results came to.
      c.spend(most);
      const asOf = c.hosted.refs[`${user}|asof`];
      const r = await c.call("POST", `${bank(user)}/memories/recall`, "search", { body: { query, budget: "high", max_tokens: HINDSIGHT_RECALL_TOKENS, include: { entities: null }, ...(asOf ? { query_timestamp: asOf } : {}) } });
      const results = arr(r.json?.results).map(obj);
      const billed = tokensOf(results.reduce((n, x) => n + Buffer.byteLength(`${str(x.text) ?? ""}${str(x.context) ?? ""}`), 0));
      c.hosted.used -= most - Math.min(most, Math.ceil(billed * HINDSIGHT_RATES.perRecallToken));
      if (!ok(r)) return null;
      const lines = results.flatMap((x) => {
        const text = str(x.text);
        const date = str(x.occurred_start) ?? str(x.mentioned_at);
        return text ? [date ? `${date}: ${text}` : text] : [];
      });
      return { lines, ms: r.ms };
    },

    async remove(user) {
      const r = await c.call("DELETE", bank(user), "other", { soft: true, tries: 3 });
      const gone = ok(r) || r.status === 404;
      if (gone) {
        delete c.hosted.refs[`${user}|bank`];
        delete c.hosted.refs[`${user}|asof`];
      }
      return gone;
    },

    async mine() {
      const r = await c.call("GET", `/banks?limit=1000&q=${encodeURIComponent(runPrefix(d.runTag))}`, "other", { soft: true, tries: 4 });
      return arr(r.json?.banks).map((x) => str(obj(x).bank_id)).filter((x): x is string => !!x && x.startsWith(runPrefix(d.runTag)));
    },
  });
}
