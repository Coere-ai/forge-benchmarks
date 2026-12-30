import type { BenchEngine } from "./types.ts";
import { arr, hostedClient, memoryName, obj, ok, runPrefix, str, windowsOf, type HostedDeps } from "./client.ts";
import { hostedEngine } from "./engine.ts";
import { WINDOW_TURNS } from "./shape.ts";

/**
 * Letta's archival memory as a benchmark engine, checked 2026-12-22:
 *
 * - REST API v1, https://api.letta.com (docs.letta.com/api, `Authorization:
 *   Bearer <LETTA_API_KEY>`).
 * - What it measures, said on every page that shows it: Letta is an agent
 *   platform, and its memory is an agent that decides what to write down
 *   and look up. This run has no agent think. It uses the store Letta
 *   documents for "conversation logs beyond the context window"
 *   (docs.letta.com/v1-sdk/memory/archival-memory, now marked legacy in
 *   favour of its file memory), and searches it with the agent's own
 *   `archival_memory_search` tool, so every engine still answers from what
 *   its search returned, through the same answer model and prompt. Letta's
 *   own LoCoMo figures come from agents and are not this.
 * - POST /v1/agents/{id}/archival-memory stores a passage with its
 *   `created_at`; the call returns once it is stored, so its round trip is
 *   its time to searchable. Letta publishes no chunk size for chats: a
 *   passage is six turns under the session's date, as Cognee's own LoCoMo
 *   code cuts them (our choice, said in the README).
 * - POST /v1/agents/{id}/tools/archival_memory_search/run runs the search
 *   (docs.letta.com/api, Run Tool For Agent). The direct search routes are
 *   gone: POST /v1/passages/search answers 410 "retired on Letta Cloud",
 *   and the reference lists no other but a plain text filter. The tool's
 *   answer has no published shape. On 2026-12-30 it was a list as Python prints
 *   it, each item with its passage in `content`.
 *
 * One agent a conversation, deleted after its questions: the Free plan
 * holds 3 (docs.letta.com/pricing), so at most 2 run at once here. Built in
 * tools are free and no price is listed for storing passages. No key can
 * read a credit balance.
 */

export const LETTA_BASE = "https://api.letta.com";
const TOOL = "archival_memory_search";
/** Letta makes no agent without a model. This run never has the agent think, so none is called. */
const MODEL = "openai/gpt-4o-mini";
const TRIES = 3;

/** Letta's tool answers with Python's own print of a list ('text', None, True), which JSON.parse refuses: the same value as JSON text. */
function pythonToJson(t: string): string {
  const ESC: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"' };
  let out = "";
  for (let i = 0; i < t.length; ) {
    const q = t[i]!;
    if (q !== "'" && q !== '"') {
      const word = /^(?:None|True|False)\b/.exec(t.slice(i, i + 6))?.[0];
      out += word ? { None: "null", True: "true", False: "false" }[word] : q;
      i += word?.length ?? 1;
      continue;
    }
    let s = "";
    for (i++; i < t.length && t[i] !== q; i++) {
      if (t[i] !== "\\") {
        s += t[i];
        continue;
      }
      const code = /^(?:x([0-9a-f]{2})|u([0-9a-f]{4})|U([0-9a-f]{8}))/i.exec(t.slice(i + 1, i + 10));
      if (code) s += String.fromCodePoint(parseInt(code[1] ?? code[2] ?? code[3]!, 16));
      else s += ESC[t[i + 1]!] ?? `\\${t[i + 1]}`;
      i += code?.[0].length ?? 1;
    }
    i++;
    out += JSON.stringify(s);
  }
  return out;
}

/** The tool's answer as lines: a list, or an object holding one, in JSON or as Python prints it; else its text. */
export function lettaLines(ret: unknown): string[] {
  let v = ret;
  if (typeof v === "string") {
    const t = v.trim();
    const read = [(x: string) => x, pythonToJson].flatMap((as) => {
      try {
        return [JSON.parse(as(t)) as unknown];
      } catch {
        return [];
      }
    });
    if (!read.length) return t.split(/\n{2,}/).map((x) => x.trim()).filter(Boolean);
    v = read[0];
  }
  // Some tools answer a pair, the results and their count.
  if (Array.isArray(v) && v.length === 2 && Array.isArray(v[0]) && typeof v[1] === "number") v = v[0];
  const list = Array.isArray(v) ? v : (Object.values(obj(v)).find(Array.isArray) as unknown[] | undefined);
  if (!list) return str(v) ? [str(v)!] : [];
  return list
    .map((x) => {
      if (typeof x === "string") return x.trim();
      const o = obj(x);
      return (str(o.content) ?? str(o.text) ?? str(o.memory) ?? "").trim();
    })
    .filter(Boolean);
}

export function lettaEngine(d: HostedDeps): BenchEngine {
  const c = hostedClient({ ...d, provider: "letta", base: LETTA_BASE, auth: { authorization: `Bearer ${d.apiKey}` }, unit: "passages", addUnit: `${WINDOW_TURNS} turns` });
  const id = encodeURIComponent;

  const agents = async (query: string, soft: boolean): Promise<{ name: string; id: string }[]> => {
    const r = await c.call("GET", `/v1/agents?limit=100&${query}`, "other", { soft, ...(soft ? { tries: 4 } : {}) });
    if (!ok(r)) throw new Error(`Letta's agents did not read (HTTP ${r.status}).`);
    return (r.list ?? [])
      .map((x) => ({ name: str(obj(x).name) ?? "", id: str(obj(x).id) ?? "" }))
      .filter((a) => a.id && a.name.startsWith(runPrefix(d.runTag)));
  };

  const agentOf = async (user: string): Promise<string> => {
    const known = c.hosted.refs[user];
    if (known) return known;
    const found = (await agents(`name=${id(user)}`, false)).find((a) => a.name === user);
    if (found) return (c.hosted.refs[user] = found.id);
    const r = await c.call("POST", "/v1/agents", "other", { body: { name: user, model: MODEL, tags: [`bench-${d.runTag}`], tools: [TOOL], include_base_tools: false, memory_blocks: [] } });
    const made = str(r.json?.id);
    if (!ok(r) || !made) throw new Error(`Letta did not make an agent (HTTP ${r.status})${c.usage.lastError ? `: ${c.usage.lastError}` : ""}. The Free plan holds 3 agents.`);
    return (c.hosted.refs[user] = made);
  };

  return hostedEngine("letta", c, (u) => memoryName(d.runTag, u), {
    async check() {
      const r = await c.call("GET", "/v1/agents?limit=1", "other");
      if (!ok(r)) throw new Error(`Letta did not answer (HTTP ${r.status}).`);
    },

    async add(user, session, idempotency) {
      const agent = await agentOf(user);
      const windows = windowsOf(session, WINDOW_TURNS);
      // How far a session got before a restart, so its first windows are not stored twice.
      const mark = `${user}|part`;
      const [doing, count] = (c.hosted.refs[mark] ?? "").split("#");
      let failed = 0;
      c.usage.addMessages += session.messages.length;
      for (let i = doing === idempotency ? Number(count) || 0 : 0; i < windows.length; i++) {
        const text = windows[i]!;
        c.spend(1);
        let done = false;
        for (let attempt = 0; attempt < TRIES && !done; attempt++) {
          if (attempt > 0) await c.sleep(1000);
          const r = await c.call("POST", `/v1/agents/${id(agent)}/archival-memory`, "add", { body: { text, created_at: new Date(session.at).toISOString() } });
          c.usage.addRequests += 1;
          if (!ok(r)) continue;
          done = true;
          c.usage.addRequestMs.push(Math.round(r.ms));
          c.sent(text);
          c.added({ ok: true, searchableMs: r.ms });
        }
        if (!done) {
          failed += 1;
          c.added({ ok: false, why: c.usage.lastError ?? "Letta refused a passage" });
        }
        c.hosted.refs[mark] = `${idempotency}#${i + 1}`;
      }
      return { adds: windows.length, failed };
    },

    async search(user, query) {
      const agent = await agentOf(user);
      const r = await c.call("POST", `/v1/agents/${id(agent)}/tools/${TOOL}/run`, "search", { body: { args: { query } } });
      if (!ok(r)) return null;
      if (r.json?.status === "error") {
        const why = str(arr(r.json.stderr)[0]) ?? str(r.json.func_return);
        c.usage.lastError = c.scrub(why ?? "Letta's search tool failed");
        return null;
      }
      return { lines: lettaLines(r.json?.func_return), ms: r.ms };
    },

    async remove(user) {
      const agent = c.hosted.refs[user] ?? (await agents(`name=${id(user)}`, true)).find((a) => a.name === user)?.id;
      if (!agent) return true;
      const r = await c.call("DELETE", `/v1/agents/${id(agent)}`, "other", { soft: true, tries: 3 });
      const gone = ok(r) || r.status === 404;
      if (gone) {
        delete c.hosted.refs[user];
        delete c.hosted.refs[`${user}|part`];
      }
      return gone;
    },

    async mine() {
      const found = await agents(`tags=${id(`bench-${d.runTag}`)}`, true);
      for (const a of found) c.hosted.refs[a.name] ??= a.id;
      return [...new Set([...found.map((a) => a.name), ...Object.keys(c.hosted.refs).filter((k) => !k.includes("|"))])];
    },
  });
}
