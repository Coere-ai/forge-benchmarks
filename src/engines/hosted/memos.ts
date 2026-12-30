import type { BenchEngine } from "./types.ts";
import { arr, hostedClient, memoryName, obj, ok, reasonOf, str, type CodeMeaning, type HostedDeps, type Reply } from "./client.ts";
import { hostedEngine } from "./engine.ts";
import { MEMOS_BATCH } from "./rates.ts";

/**
 * MemOS Cloud (MemTensor) as a benchmark engine, checked 2026-12-30:
 *
 * - REST API, https://memos.memtensor.cn/api/openmem/v1 (memos-docs.openmem.net,
 *   github.com/MemTensor/MemOS-Docs), `Authorization: Token <MEMOS_API_KEY>`.
 * - The run follows the maker's own evaluation code
 *   (github.com/MemTensor/OmniMemEval, scripts/client_factory/memos_client.py
 *   and scripts/locomo): a user for each of the two speakers, each holding
 *   the whole chat with that speaker's turns as `user`; 20 messages an add,
 *   each `"<speaker>: <text>"` with its own `chat_time`; `async_mode` false,
 *   so an add answers once its memories are made; a search in both users'
 *   memories for each question, 20 facts and the preferences the API adds
 *   by default (up to 6). 20 is their setting; the API's own default is 6.
 * - An answer says how it went in its body's `code`, 0 when well, whatever
 *   the HTTP status: a refused key, the plan's quota and the rate limit are
 *   read there (docs: api_docs/help/error_codes).
 *
 * A memory carries no date of the chat apart from what its text says, so
 * the lines have none added. No route lists a project's users, so the clean
 * up goes by the run's own record: it reads each user's memories and
 * deletes them by id, the documented way.
 */

export const MEMOS_BASE = "https://memos.memtensor.cn/api/openmem/v1";
/** The most facts a search gives, as the maker's own evaluation asks. */
export const MEMOS_FACTS = 20;
const TRIES = 3;
/** The maker's own client waits this long for an add. */
const ADD_TIMEOUT_MS = 300_000;
const PAGE = 50;

/** What a code in an answer means (docs: error_codes.md); null for one about the request itself, and for 0. */
export function memosCode(json: Record<string, unknown>): CodeMeaning | null {
  const code = Number(json.code);
  if (code === 40100 || code === 40130 || code === 40132) return "auth";
  if (code === 40301 || code === 40302 || code === 40304) return "quota";
  if (code === 40300 || code === 40309) return "rate";
  return null;
}
const well = (r: Reply): boolean => ok(r) && Number(r.json?.code) === 0;

export function memosEngine(d: HostedDeps): BenchEngine {
  const c = hostedClient({ ...d, provider: "memos", base: MEMOS_BASE, auth: { authorization: `Token ${d.apiKey}` }, unit: "calls", addUnit: `${MEMOS_BATCH} turns, a speaker`, codeOf: memosCode });

  /** One page of a user's memories, facts and preferences, by id. */
  const idsOf = async (user: string): Promise<string[] | null> => {
    const r = await c.call("POST", "/get/memory", "other", { soft: true, tries: 3, body: { user_id: user, page: 1, size: PAGE } });
    // 40308: the user is not there, so neither is any memory.
    if (Number(r.json?.code) === 40308) return [];
    if (!well(r)) return null;
    const data = obj(r.json?.data);
    return ["memory_detail_list", "preference_detail_list", "tool_memory_detail_list"].flatMap((k) => arr(data[k]).map((x) => str(obj(x).id))).filter((x): x is string => !!x);
  };

  return hostedEngine("memos", c, (u) => memoryName(d.runTag, u), {
    scope: "speaker",

    async check() {
      const r = await c.call("POST", "/get/memory", "other", { body: { user_id: `bench-${d.runTag}-check`, page: 1, size: 1 } });
      // A user nobody made reads as empty or as not there; both prove the key.
      if (!ok(r) || (Number(r.json?.code) !== 0 && Number(r.json?.code) !== 40308)) throw new Error(`MemOS did not answer (HTTP ${r.status}${r.json?.code ? `, code ${String(r.json.code).slice(0, 8)}` : ""}).`);
    },

    async add(user, session, idempotency) {
      const said = session.messages.filter((m) => m.content.trim());
      const chat_time = new Date(session.at).toISOString();
      const conversation_id = `${user}.${idempotency}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 100);
      // How far a session got before a restart, so its first batches are not sent twice.
      const mark = `${user}|part`;
      const [doing, count] = (c.hosted.refs[mark] ?? "").split("#");
      let adds = 0;
      let failed = 0;
      c.usage.addMessages += said.length;
      for (let i = 0; i < said.length; i += MEMOS_BATCH) {
        adds += 1;
        if (doing === idempotency && adds <= Number(count)) continue;
        const messages = said.slice(i, i + MEMOS_BATCH).map((m) => ({ role: m.role, content: m.content.trim(), chat_time }));
        c.spend(1);
        let done = false;
        let why: string | null = null;
        for (let attempt = 0; attempt < TRIES && !done; attempt++) {
          if (attempt > 0) await c.sleep(2000 * attempt);
          const r = await c.call("POST", "/add/message", "add", { timeoutMs: ADD_TIMEOUT_MS, body: { user_id: user, conversation_id, messages, async_mode: false } });
          c.usage.addRequests += 1;
          if (!well(r)) {
            why = reasonOf(r.json);
            continue;
          }
          done = true;
          c.usage.addRequestMs.push(Math.round(r.ms));
          c.sent(messages.map((m) => m.content).join("\n"));
          c.added({ ok: true, searchableMs: r.ms });
        }
        if (!done) {
          failed += 1;
          c.added({ ok: false, why: why ?? c.usage.lastError ?? "MemOS refused an add" });
        }
        c.hosted.refs[mark] = `${idempotency}#${adds}`;
      }
      return { adds, failed };
    },

    async search(user, query) {
      c.spend(1);
      const r = await c.call("POST", "/search/memory", "search", { body: { user_id: user, query, memory_limit_number: MEMOS_FACTS } });
      if (!well(r)) return null;
      const data = obj(r.json?.data);
      const facts = arr(data.memory_detail_list).map((x) => str(obj(x).memory_value));
      const prefs = arr(data.preference_detail_list).map((x) => {
        const p = obj(x);
        const text = str(p.preference) ?? str(p.memory_value);
        return text ? `${p.preference_type === "implicit_preference" ? "Implicit" : "Explicit"} preference: ${text}` : null;
      });
      return { lines: [...facts, ...prefs].filter((x): x is string => !!x), ms: r.ms };
    },

    async remove(user) {
      // Always the first page again: what is deleted is gone from it.
      for (let round = 0; round < 200; round++) {
        const ids = await idsOf(user);
        if (ids === null) return false;
        if (ids.length === 0) {
          delete c.hosted.refs[`${user}|part`];
          return true;
        }
        const r = await c.call("POST", "/delete/memory", "other", { soft: true, tries: 3, body: { memory_ids: ids } });
        if (!well(r)) return false;
      }
      return false;
    },

    async mine() {
      return Object.keys(c.hosted.refs).filter((k) => k.endsWith("|made")).map((k) => k.slice(0, -"|made".length));
    },
  });
}
