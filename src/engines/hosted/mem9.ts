import type { BenchEngine } from "./types.ts";
import { arr, dateLine, hostedClient, linesOf, memoryName, obj, ok, str, type HostedDeps } from "./client.ts";
import { hostedEngine } from "./engine.ts";
import { MEM9_BATCH } from "./rates.ts";

/**
 * mem9 (PingCAP) as a benchmark engine, checked 2026-12-30:
 *
 * - REST API v1alpha2, https://api.mem9.ai (mem9.ai/docs, the server's own
 *   source at github.com/mem9-ai/mem9), `X-API-Key: <MEM9_API_KEY>`.
 * - mem9 publishes no LoCoMo code. The run sends what the public
 *   comparison that includes it sends (github.com/MemTensor/OmniMemEval,
 *   scripts/client_factory/mem9_client.py): `messages` in `smart` mode,
 *   which takes the facts out itself, 20 an add, each with the session's
 *   date in front of it, as the API has no field for when a chat happened.
 * - Different from theirs: `sync` true, so an add answers once its memories
 *   are made; one memory a conversation (`appId`), since mem9 takes facts
 *   from `user` messages only, so both speakers are sent as `user` with
 *   their names in the text and nothing either says is lost; and the text
 *   is sent as it is, where theirs takes out links and markup.
 * - A search is GET /memories with `q` and the API's own default of 10.
 *
 * A memory's `created_at` is when it was added, not when it was said, so it
 * is left off the lines. Every memory of the run is found by its `appId`
 * and deleted by id. No route lists `appId`s, so the clean up goes by the
 * run's own record.
 */

export const MEM9_BASE = "https://api.mem9.ai";
const TRIES = 3;
/** The server itself stops an add it is asked to finish at nine minutes. */
const ADD_TIMEOUT_MS = 10 * 60_000;
const PAGE = 200;

export function mem9Engine(d: HostedDeps): BenchEngine {
  const c = hostedClient({ ...d, provider: "mem9", base: `${MEM9_BASE}/v1alpha2/mem9s`, auth: { "x-api-key": d.apiKey }, unit: "calls", addUnit: `${MEM9_BATCH} turns` });
  const id = encodeURIComponent;
  const memories = (j: Record<string, unknown> | null) => arr(j?.memories);

  return hostedEngine("mem9", c, (u) => memoryName(d.runTag, u), {
    async check() {
      const r = await c.call("GET", `/memories?limit=1&appId=${id(`bench-${d.runTag}-check`)}`, "other");
      if (!ok(r)) throw new Error(`mem9 did not answer (HTTP ${r.status}).`);
    },

    async add(user, session, idempotency) {
      const lines = linesOf(session);
      const session_id = `${user}.${idempotency}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 100);
      // How far a session got before a restart, so its first batches are not sent twice.
      const mark = `${user}|part`;
      const [doing, count] = (c.hosted.refs[mark] ?? "").split("#");
      let adds = 0;
      let failed = 0;
      c.usage.addMessages += lines.length;
      for (let i = 0; i < lines.length; i += MEM9_BATCH) {
        adds += 1;
        if (doing === idempotency && adds <= Number(count)) continue;
        const messages = lines.slice(i, i + MEM9_BATCH).map((x) => ({ role: "user", content: `[${dateLine(session)}] ${x}` }));
        c.spend(1);
        let done = false;
        for (let attempt = 0; attempt < TRIES && !done; attempt++) {
          if (attempt > 0) await c.sleep(2000 * attempt);
          const r = await c.call("POST", "/memories", "add", { timeoutMs: ADD_TIMEOUT_MS, body: { messages, mode: "smart", sync: true, appId: user, session_id } });
          c.usage.addRequests += 1;
          if (!ok(r)) continue;
          done = true;
          c.usage.addRequestMs.push(Math.round(r.ms));
          c.sent(messages.map((m) => m.content).join("\n"));
          c.added({ ok: true, searchableMs: r.ms });
        }
        if (!done) {
          failed += 1;
          c.added({ ok: false, why: c.usage.lastError ?? "mem9 refused an add" });
        }
        c.hosted.refs[mark] = `${idempotency}#${adds}`;
      }
      return { adds, failed };
    },

    async search(user, query) {
      c.spend(1);
      const r = await c.call("GET", `/memories?q=${id(query)}&appId=${id(user)}&limit=10`, "search");
      if (!ok(r)) return null;
      return { lines: memories(r.json).map((x) => str(obj(x).content)).filter((x): x is string => !!x), ms: r.ms };
    },

    async remove(user) {
      // Always the first page again: what is deleted is gone from it.
      for (let round = 0; round < 100; round++) {
        const r = await c.call("GET", `/memories?appId=${id(user)}&limit=${PAGE}&offset=0`, "other", { soft: true, tries: 3 });
        if (!ok(r)) return false;
        // Checked here too, so a server that ignored the filter could never have someone else's memory deleted.
        const ids = memories(r.json).filter((x) => (str(obj(x).appId) ?? str(obj(x).app_id)) === user).map((x) => str(obj(x).id)).filter((x): x is string => !!x);
        if (ids.length === 0) {
          if (memories(r.json).length > 0) return false;
          delete c.hosted.refs[`${user}|part`];
          return true;
        }
        const gone = await c.call("POST", "/memories/batch-delete", "other", { soft: true, tries: 3, body: { ids } });
        if (!ok(gone)) return false;
      }
      return false;
    },

    async mine() {
      return Object.keys(c.hosted.refs).filter((k) => k.endsWith("|made")).map((k) => k.slice(0, -"|made".length));
    },
  });
}
