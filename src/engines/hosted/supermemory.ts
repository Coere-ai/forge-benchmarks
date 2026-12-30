import type { BenchEngine } from "./types.ts";
import { arr, dateLine, hostedClient, linesOf, memoryName, obj, ok, runPrefix, SETTLE_MS, speakersOf, str, type HostedDeps } from "./client.ts";
import { follow, hostedEngine } from "./engine.ts";
import { SUPERMEMORY_RATES, tokensOf } from "./rates.ts";
import type { BenchSession } from "./types.ts";

/**
 * Supermemory's hosted API as a benchmark engine, checked 2026-12-22:
 *
 * - REST API v5, https://api.supermemory.ai/v5/openapi (the routes carry no
 *   version; v3 and v4 shut down on 2026-12-31, supermemory.ai/docs/llms.txt).
 *   `Authorization: Bearer <SUPERMEMORY_API_KEY>`.
 * - The run follows Supermemory's own LoCoMo settings
 *   (github.com/supermemoryai/memorybench, src/benchmarks/locomo/PROTOCOL.md
 *   and configs/locomo.toml): one namespace a conversation; one document a
 *   session, oldest first, each fully processed before the next goes, with
 *   the session's own `date`, a `DATE:` line and a `CONVERSATION:` line;
 *   `dreaming: "instant"`; a `supportingContext` naming the two speakers; a
 *   document that failed posted again, at most 3 times; search in
 *   `hybrid` mode, limit 30, with the memories linked to each result.
 * - Not carried over: their "reference date" on a search (no such field is in
 *   the v5 reference), and their own answer prompt and reader model (every
 *   run here answers and judges with the same models and prompts).
 *
 * A document is searchable when `system.status` and `system.dreamingStatus`
 * are both `done` (docs/ingestion/document-operations). DELETE /ns/{ns}
 * removes a namespace and all it holds. The key's rate limit is 500
 * requests a minute by default (429 with Retry-After); 402 is credit used
 * up. GET /v3/auth/billing gives the credit left when the key belongs to an
 * owner or admin (docs/overview/billing); it is a v3 route, so it may go
 * with the others, and without it the run only says what it needs.
 */

export const SUPERMEMORY_BASE = "https://api.supermemory.ai";
const LIMIT = 30;
const REPOSTS = 3;
/** The Free plan allows 60 requests a minute, looks and searches alike (its own 429, 2026-12-30; Pro 300). */
const FREE_PER_MINUTE = 56;

/** Adapted from memorybench's SUPPORTING_CONTEXT (MIT), at most 1,500 characters. */
const supporting = (a: string, b: string) =>
  `This namespace holds a long-running conversation between two people, ${a} and ${b}, who chat with each other over many months. Each document is one chat session. It begins with a 'DATE:' line giving the date and time the session took place, then 'CONVERSATION:' and the messages in order. A line starting with '${a}:' was written by ${a}; a line starting with '${b}:' was written by ${b}. A line such as '[shares a photo of ...]' is an automatically generated caption of a photo that person sent with the message above it. The memories belong to both people equally. Record what each of them says about themselves and their life, always attributed by name to the person it is about: facts, events and when they happened, plans, people and places, quantities, opinions and preferences, and any change to something stated earlier. Resolve relative dates such as 'yesterday' or 'last week' against the session date. Keep exact names, numbers and dates.`.slice(0, 1500);

export const sessionText = (s: BenchSession): string => `DATE: ${dateLine(s)}\nCONVERSATION:\n${linesOf(s).join("\n")}`;

/** A result or a linked memory as one dated line. */
function line(x: Record<string, unknown>): string | null {
  const text = str(x.memory) ?? str(x.chunk);
  if (!text) return null;
  const meta = obj(x.metadata);
  const date = str(meta.sessionDate);
  return date ? `${date}: ${text}` : text;
}

export function supermemoryEngine(d: HostedDeps): BenchEngine {
  const c = hostedClient({ ...d, provider: "supermemory", base: SUPERMEMORY_BASE, auth: { authorization: `Bearer ${d.apiKey}` }, unit: "usd", addUnit: "session" });
  const ns = (name: string) => `/ns/${encodeURIComponent(name)}`;

  return hostedEngine("supermemory", c, (u) => memoryName(d.runTag, u), {
    async check() {
      const r = await c.call("GET", "/namespaces?limit=1", "other");
      if (!ok(r)) throw new Error(`Supermemory did not answer (HTTP ${r.status}).`);
    },

    async account() {
      const r = await c.call("GET", "/v3/auth/billing", "other", { soft: true, tries: 2 });
      if (!ok(r)) return {};
      const credit = Number(obj(r.json?.credits).balance);
      if (r.json?.plan === "free") c.pace(FREE_PER_MINUTE);
      return { ...(str(r.json?.plan) ? { plan: str(r.json?.plan)! } : {}), ...(Number.isFinite(credit) ? { creditUsd: credit } : {}) };
    },
    left: (a) => (typeof a.creditUsd === "number" ? a.creditUsd * 1e6 : null),

    async add(user, session, idempotency) {
      const content = sessionText(session);
      const id = `${user}.${idempotency}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 255);
      const [a, b] = speakersOf(session);
      const body = { content, id, date: new Date(session.at).toISOString(), metadata: { sessionDate: dateLine(session) }, taskType: "memory", dreaming: "instant", ...(a && b ? { supportingContext: supporting(a, b) } : {}) };
      let from = 0;
      let why: string | null = null;
      for (let attempt = 0; attempt < REPOSTS; attempt++) {
        c.spend(tokensOf(Buffer.byteLength(content)) * SUPERMEMORY_RATES.perToken + SUPERMEMORY_RATES.perInstantDocument);
        const r = await c.call("POST", `${ns(user)}/document`, "add", { body });
        c.usage.addRequests += 1;
        if (attempt === 0) c.usage.addMessages += session.messages.length;
        if (!ok(r)) {
          why = `HTTP ${r.status}`;
          continue;
        }
        c.usage.addRequestMs.push(Math.round(r.ms));
        c.sent(content);
        if (attempt === 0) from = r.sentAt;
        const end = await follow(c, r.sentAt, SETTLE_MS, async () => {
          const p = await c.call("GET", `${ns(user)}/document/${encodeURIComponent(id)}`, "poll");
          const s = obj(p.json?.system);
          if (s.status === "failed") return "failed";
          return s.status === "done" && s.dreamingStatus === "done" ? "done" : null;
        });
        if (end === "done") {
          c.added({ ok: true, searchableMs: c.now() - (from || r.sentAt) });
          return { adds: 1, failed: 0 };
        }
        why = end === "failed" ? "Supermemory could not process a session" : "a session took over 15 minutes to process";
        if (end === "failed") c.usage.eventsFailed += 1;
        else break;
      }
      c.added({ ok: false, why: c.usage.lastError ?? why });
      return { adds: 1, failed: 1 };
    },

    async search(user, query) {
      c.spend(SUPERMEMORY_RATES.perSearch);
      const r = await c.call("POST", `${ns(user)}/search`, "search", { body: { query, searchMode: "hybrid", limit: LIMIT, include: { related: true } } });
      if (!ok(r)) return null;
      const lines: string[] = [];
      const add = (x: unknown) => {
        const l = line(obj(x));
        if (l && !lines.includes(l)) lines.push(l);
      };
      const results = arr(r.json?.results);
      results.forEach(add);
      // The linked memories after the results themselves, each once.
      for (const x of results) {
        const rel = obj(obj(obj(x).included).related);
        for (const k of ["parents", "children", "siblings"]) arr(rel[k]).forEach(add);
      }
      return { lines, ms: r.ms };
    },

    async remove(user) {
      const r = await c.call("DELETE", ns(user), "other", { soft: true, tries: 3 });
      return ok(r) || r.status === 404;
    },

    async mine() {
      const out: string[] = [];
      for (let page = 1; page <= 20; page++) {
        const r = await c.call("GET", `/namespaces?limit=100&page=${page}&q=${encodeURIComponent(runPrefix(d.runTag))}`, "other", { soft: true, tries: 4 });
        if (!ok(r)) break;
        const rows = arr(r.json?.namespaces).map((x) => str(obj(x).namespace)).filter((x): x is string => !!x);
        out.push(...rows.filter((x) => x.startsWith(runPrefix(d.runTag))));
        if (rows.length < 100) break;
      }
      return out;
    },
  });
}
