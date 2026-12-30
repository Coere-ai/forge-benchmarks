import type { BenchEngine } from "./types.ts";
import { arr, dateLine, hostedClient, linesOf, memoryName, obj, ok, runPrefix, SETTLE_MS, speakersOf, str, type HostedDeps } from "./client.ts";
import { follow, hostedEngine } from "./engine.ts";
import { HYDRADB_RATES, tokensOf } from "./rates.ts";

/**
 * HydraDB as a benchmark engine, checked 2026-12-22:
 *
 * - REST API v2, https://api.hydradb.com (docs.hydradb.com/llms.txt; the
 *   spec is docs.hydradb.com/api-reference/v2/openapi.json),
 *   `Authorization: Bearer <HYDRADB_API_KEY>` and `API-Version: 2`.
 * - HydraDB publishes no LoCoMo code we found, so the run follows its docs:
 *   a user's memories in a collection of their own (here one a
 *   conversation), a session as one `conversation` context with its date in
 *   `happened_at` (a day, as the API takes no time), enriched by default;
 *   and the query its guide recommends for memories, `type: "memory"`,
 *   hybrid, `mode: "thinking"`, at the default 10 results, with the graph
 *   context that mode returns (docs.hydradb.com/essentials/v2/query).
 * - A context is followed on GET /context/status to `completed`: it can be
 *   found from `graph_creation` on, but the guide says to wait for
 *   `completed` when a query comes straight after.
 *
 * The run writes into one database, HYDRADB_DATABASE or `locomo_bench`, made
 * when it is not there (the Ship plan has one database, so a second would
 * be refused); only the run's own collections are deleted, never the
 * database. A context sent again under its id replaces itself. A 402 is the
 * plan's credit or a daily limit of the starter credit, whose size is not
 * published.
 */

export const HYDRADB_BASE = "https://api.hydradb.com";
export const HYDRADB_DATABASE = "locomo_bench";
const RESULTS = 10;
const TRIES = 3;
/** The longest a new database is waited for. */
const DATABASE_MS = 10 * 60_000;

/** A database name from the environment, or the default when unset or not a plain name. */
export const hydraDatabase = (raw: string | undefined): string => (/^[A-Za-z0-9_-]{1,64}$/.test((raw ?? "").trim()) ? raw!.trim() : HYDRADB_DATABASE);

export function hydradbEngine(d: HostedDeps & { database?: string }): BenchEngine {
  const c = hostedClient({ ...d, provider: "hydradb", base: HYDRADB_BASE, auth: { authorization: `Bearer ${d.apiKey}`, "api-version": "2" }, unit: "usd", addUnit: "session" });
  const database = d.database ?? HYDRADB_DATABASE;
  const id = encodeURIComponent;
  const data = (j: Record<string, unknown> | null) => obj(j?.data);

  return hostedEngine("hydradb", c, (u) => memoryName(d.runTag, u), {
    async check() {
      const r = await c.call("GET", "/databases", "other");
      if (!ok(r)) throw new Error(`HydraDB did not answer (HTTP ${r.status}).`);
      if (!arr(data(r.json).databases).includes(database)) {
        const made = await c.call("POST", "/databases", "other", { body: { database } });
        if (!ok(made) && made.status !== 409) throw new Error(`HydraDB did not make the database ${database} (HTTP ${made.status})${c.usage.lastError ? `: ${c.usage.lastError}` : ""}. Set HYDRADB_DATABASE to one you have.`);
      }
      const end = await follow(c, c.now(), DATABASE_MS, async () => {
        const s = await c.call("GET", `/databases/status?database=${id(database)}`, "other");
        return obj(data(s.json).infra).ready_for_ingestion === true ? "done" : null;
      });
      if (end !== "done") throw new Error(`HydraDB's database ${database} was not ready after 10 minutes.`);
    },

    async add(user, session, idempotency) {
      const lines = linesOf(session);
      const text = lines.join("\n");
      const context_id = `${user}.${idempotency}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 100);
      const said = session.messages.filter((m) => m.content.trim());
      const userName = /^([^:\n]{1,60}): /.exec(said.find((m) => m.role === "user")?.content ?? "")?.[1] ?? speakersOf(session)[0];
      const context = {
        context_id,
        title: `Chat on ${dateLine(session)}`,
        conversation: said.map((m) => ({ role: m.role, content: m.content.trim() })),
        happened_at: new Date(session.at).toISOString().slice(0, 10),
        ...(userName ? { user_name: userName } : {}),
      };
      c.usage.addMessages += lines.length;
      let why: string | null = null;
      for (let attempt = 0; attempt < TRIES; attempt++) {
        if (attempt > 0) await c.sleep(2000 * attempt);
        c.spend(Math.ceil(tokensOf(Buffer.byteLength(text)) * HYDRADB_RATES.perToken));
        const r = await c.call("POST", "/context/ingest", "add", { body: { database, collection: user, context: [context] } });
        c.usage.addRequests += 1;
        const first = obj(arr(data(r.json).results)[0]);
        if (!ok(r) || first.status === "failed") {
          why = c.scrub(str(first.error) ?? `HTTP ${r.status}`);
          continue;
        }
        c.usage.addRequestMs.push(Math.round(r.ms));
        const end = await follow(c, r.sentAt, SETTLE_MS, async () => {
          const p = await c.call("GET", `/context/status?database=${id(database)}&collection=${id(user)}&ids=${id(context_id)}`, "poll");
          const s = obj(arr(data(p.json).statuses)[0]);
          if (s.indexing_status === "errored") {
            const reason = str(s.error_message) ?? str(s.error_code);
            if (reason) c.usage.lastError = c.scrub(reason);
            return "failed";
          }
          return s.indexing_status === "completed" ? "done" : null;
        });
        if (end === "done") {
          c.sent(text);
          c.added({ ok: true, searchableMs: c.now() - r.sentAt });
          return { adds: 1, failed: 0 };
        }
        if (end === "failed") {
          c.usage.eventsFailed += 1;
          why = "HydraDB could not process a session";
        } else {
          why = "a session took over 15 minutes to process";
          break;
        }
      }
      c.added({ ok: false, why: c.usage.lastError ?? why });
      return { adds: 1, failed: 1 };
    },

    async search(user, query) {
      const r = await c.call("POST", "/query", "search", { body: { database, collection: user, query, type: "memory", query_by: "hybrid", mode: "thinking", max_results: RESULTS } });
      if (!ok(r)) return null;
      const lines: string[] = [];
      const add = (x: string | null) => {
        if (x && !lines.includes(x)) lines.push(x);
      };
      const out = data(r.json);
      for (const x of arr(out.chunks)) {
        const chunk = obj(x);
        // A split database answers chunk_content and source_title, a unified one content and title.
        const text = str(chunk.chunk_content) ?? str(chunk.content);
        const title = str(chunk.source_title) ?? str(chunk.title);
        add(text ? (title ? `${title}: ${text}` : text) : null);
      }
      for (const x of arr(obj(out.graph_context).query_paths)) add(str(obj(x).combined_context));
      return { lines, ms: r.ms };
    },

    async remove(user) {
      const r = await c.call("DELETE", `/databases/collections?database=${id(database)}&collection=${id(user)}`, "other", { soft: true, tries: 3 });
      return ok(r) || r.status === 404;
    },

    async mine() {
      const r = await c.call("GET", `/databases/collections?database=${id(database)}`, "other", { soft: true, tries: 4 });
      return arr(data(r.json).collections).filter((x): x is string => typeof x === "string" && x.startsWith(runPrefix(d.runTag)));
    },
  });
}
