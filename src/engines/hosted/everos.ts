import type { BenchEngine } from "./types.ts";
import { arr, hostedClient, memoryName, obj, ok, str, type HostedDeps } from "./client.ts";
import { follow, hostedEngine } from "./engine.ts";
import { EVEROS_BATCH } from "./rates.ts";

/**
 * EverOS Cloud (EverMind) as a benchmark engine, checked 2026-12-30:
 *
 * - REST API v2, https://api.evermind.ai (docs.evermind.ai), `Authorization:
 *   Bearer <EVEROS_API_KEY>`, every answer `{ request_id, data }`.
 * - The run follows the maker's own benchmark (github.com/EverMind-AI/EverOS,
 *   benchmarks/run.py with configs/locomo.toml): one owner a conversation,
 *   every message filed under it with its speaker as `sender_name`; one
 *   EverOS session for each session of the chat, 25 messages an add, 30
 *   seconds between turns from the session's own time, then a flush, so its
 *   last messages are taken in too; 10 episodes a question.
 * - Different from theirs: the search is `hybrid`, the API's default and
 *   the one its docs recommend. Their published LoCoMo score is on
 *   `agentic`, where a model plans several searches for each question.
 * - `async_mode` false: an add answers when it is taken in. The session
 *   counts as searchable once the API gives back an episode of it.
 *
 * The clean up deletes the owner and each of its sessions' messages. No
 * route lists owners, so it goes by the run's own record.
 */

export const EVEROS_BASE = "https://api.evermind.ai";
/** The maker's own LoCoMo setting. */
export const EVEROS_EPISODES = 10;
const TRIES = 3;
const ADD_TIMEOUT_MS = 300_000;
/** The longest a flushed session may take to show an episode. */
const SHOW_MS = 5 * 60_000;
const TURN_MS = 30_000;

export function everosEngine(d: HostedDeps): BenchEngine {
  // Its gateway answers a rate limit as 403 "Forbidden" (as OmniMemEval's client for it notes): once the key has worked, a 403 is waited out.
  let proven = false;
  const c = hostedClient({ ...d, provider: "everos", base: `${EVEROS_BASE}/api/v2/memory`, auth: { authorization: `Bearer ${d.apiKey}` }, unit: "calls", addUnit: "session", codeOf: (_, status) => (status === 403 && proven ? "rate" : null) });
  const data = (j: Record<string, unknown> | null) => obj(j?.data);
  const sessionOf = (user: string, idempotency: string) => `${user}.${idempotency}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128);

  return hostedEngine("everos", c, (u) => memoryName(d.runTag, u), {
    async check() {
      const r = await c.call("POST", "/get", "other", { body: { memory_type: "episode", user_id: `bench-${d.runTag}-check`, page: 1, page_size: 1 } });
      // An owner nobody made may read as not found; that proves the key too.
      if (!ok(r) && r.status !== 404) throw new Error(`EverOS did not answer (HTTP ${r.status}).`);
      proven = true;
    },

    async add(user, session, idempotency) {
      const said = session.messages.filter((m) => m.content.trim());
      const session_id = sessionOf(user, idempotency);
      c.usage.addMessages += said.length;
      c.hosted.refs[`${session_id}|session`] = "1";
      const messages = said.map((m, i) => {
        const [, name, text] = /^([^:\n]{1,60}): ([\s\S]*)$/.exec(m.content.trim()) ?? [];
        return { sender_id: user, ...(name ? { sender_name: name } : {}), role: "user", timestamp: session.at + i * TURN_MS, content: text ?? m.content.trim() };
      });
      const from = c.now();
      /** Sends one step until it is taken, at most TRIES times. */
      const step = async (path: string, body: unknown): Promise<boolean> => {
        c.spend(1);
        for (let attempt = 0; attempt < TRIES; attempt++) {
          if (attempt > 0) await c.sleep(2000 * attempt);
          const r = await c.call("POST", path, path === "/add" ? "add" : "other", { timeoutMs: ADD_TIMEOUT_MS, body });
          if (path === "/add") c.usage.addRequests += 1;
          if (!ok(r)) continue;
          if (path === "/add") c.usage.addRequestMs.push(Math.round(r.ms));
          return true;
        }
        return false;
      };
      // How far a session got before a restart, so its first batches are not sent twice.
      const mark = `${user}|part`;
      const [doing, count] = (c.hosted.refs[mark] ?? "").split("#");
      let taken = true;
      let batch = 0;
      for (let i = 0; i < messages.length && taken; i += EVEROS_BATCH) {
        batch += 1;
        if (doing === idempotency && batch <= Number(count)) continue;
        taken = await step("/add", { session_id, messages: messages.slice(i, i + EVEROS_BATCH), async_mode: false });
        if (taken) c.hosted.refs[mark] = `${idempotency}#${batch}`;
      }
      if (taken) taken = await step("/flush", { session_id });
      const end = !taken
        ? "failed"
        : await follow(c, from, SHOW_MS, async () => {
            const r = await c.call("POST", "/get", "poll", { body: { memory_type: "episode", user_id: user, page: 1, page_size: 1, filters: { session_id } } });
            const found = data(r.json);
            return arr(found.episodes).length > 0 || Number(found.total_count) > 0 ? "done" : null;
          });
      if (end === "done") {
        c.sent(messages.map((m) => m.content).join("\n"));
        c.added({ ok: true, searchableMs: c.now() - from });
        return { adds: 1, failed: 0 };
      }
      c.added({ ok: false, why: end === "timeout" ? "EverOS made no episode of a session in 5 minutes" : (c.usage.lastError ?? "EverOS refused an add") });
      return { adds: 1, failed: 1 };
    },

    async search(user, query) {
      c.spend(1);
      const r = await c.call("POST", "/search", "search", { body: { query, user_id: user, method: "hybrid", top_k: EVEROS_EPISODES } });
      if (!ok(r)) return null;
      const lines = arr(data(r.json).episodes).flatMap((x) => {
        const e = obj(x);
        const text = str(e.episode) ?? str(e.summary);
        if (!text) return [];
        return [[str(e.timestamp), str(e.subject), text].filter(Boolean).join(": ")];
      });
      return { lines, ms: r.ms };
    },

    async remove(user) {
      // The owner's memories first, then each session, which also takes its source messages.
      const r = await c.call("POST", "/delete", "other", { soft: true, tries: 3, body: { user_id: user } });
      if (!ok(r) && r.status !== 404) return false;
      const unit = user.replace(/[^A-Za-z0-9_-]/g, "_");
      const parts = Object.keys(c.hosted.refs).filter((k) => k.startsWith(`${unit}_`) && k.endsWith("|session"));
      for (const k of parts) {
        const s = await c.call("POST", "/delete", "other", { soft: true, tries: 3, body: { session_id: k.slice(0, -"|session".length) } });
        if (!ok(s) && s.status !== 404) return false;
        delete c.hosted.refs[k];
      }
      delete c.hosted.refs[`${user}|part`];
      return true;
    },

    async mine() {
      return Object.keys(c.hosted.refs).filter((k) => k.endsWith("|made")).map((k) => k.slice(0, -"|made".length));
    },
  });
}
