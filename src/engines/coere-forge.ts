import { forgeContextLines } from "../prompts.ts";
import type { ContextBlock, Engine, Message, Session } from "../types.ts";

/**
 * Coere Forge through its public developer API, with your own key
 * (COERE_API_KEY), exactly as any app calls it:
 *
 * - each session is one add, POST /memories?wait=true with an
 *   Idempotency-Key (a retry is charged once), body
 *   `{ user_id, messages, timestamp }`, each turn `"<speaker>: <text>"` with
 *   that speaker's turns as role user (a shared photo's caption appended as
 *   `[shares <caption>]`); a session over the add body's size would be
 *   split, none in LoCoMo is;
 * - `timestamp` is the session's own date (LoCoMo's date line read as UTC),
 *   ISO 8601 to the millisecond, so the add is dated when the chat happened
 *   and "yesterday" in it means the day before: the same date the site's
 *   runs gave the add through the harness's clock;
 * - an add still running when `wait` gives up (202) is followed on
 *   GET /jobs/{id} until done or failed;
 * - each question's memories are POST /context `{ user_id, query }` for
 *   each speaker, the API's default length; the block is listed for Mem0's
 *   answer prompt as `"<date>: <memory>"` lines (prompts.ts
 *   forgeContextLines);
 * - each end user is deleted with DELETE /users/{id} when its conversation
 *   is done.
 *
 * Latency is the context request's round trip from this machine, so it
 * includes your network path to the API (see README, "Known differences").
 */

export const FORGE_BASE = "https://www.coere.ai/api/dev/v1";
const ADD_BODY_BYTES = 64 * 1024 - 1024;
const MAX_MESSAGES = 100;
const JOB_WAIT_MS = 10 * 60_000;

/** A session cut to what one add may carry, each piece with a user message; a piece of only replies joins the one before when it fits. */
export function addPieces(messages: readonly Message[], maxBytes = ADD_BODY_BYTES, maxMessages = MAX_MESSAGES): Message[][] {
  const size = (m: Message) => Buffer.byteLength(JSON.stringify(m)) + 1;
  const pieces: Message[][] = [];
  let cur: Message[] = [];
  let bytes = 0;
  for (const m of messages) {
    if (!m.content.trim()) continue;
    const s = size(m);
    if (cur.length > 0 && (bytes + s > maxBytes || cur.length >= maxMessages)) {
      pieces.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(s > maxBytes ? { role: m.role, content: m.content.slice(0, Math.floor(maxBytes / 4)) } : m);
    bytes += Math.min(s, maxBytes);
  }
  if (cur.length) pieces.push(cur);
  const out: Message[][] = [];
  for (const p of pieces) {
    if (p.some((m) => m.role === "user")) out.push(p);
    else if (out.length && out.at(-1)!.length + p.length <= maxMessages && [...out.at(-1)!, ...p].reduce((n, m) => n + size(m), 0) <= maxBytes) out.at(-1)!.push(...p);
  }
  return out;
}

/** One add's body: the session's piece, dated by the session (`at`, ms since 1970, UTC). */
export function addBody(userId: string, messages: readonly Message[], at: number): { user_id: string; messages: readonly Message[]; timestamp: string } {
  return { user_id: userId, messages, timestamp: new Date(at).toISOString() };
}

export function coereForgeEngine(opts: { base?: string; fetch?: typeof fetch } = {}): Engine {
  const key = process.env.COERE_API_KEY;
  if (!key) throw new Error("COERE_API_KEY is not set");
  const base = opts.base ?? process.env.COERE_API_BASE ?? FORGE_BASE;
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const u = { adds: 0, addsFailed: 0, addRequests: 0, jobPolls: 0, contextCalls: 0, contextFailed: 0, throttled: 0, deletes: 0, addRequestMs: [] as number[] };

  const req = async (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => {
    const started = performance.now();
    const res = await (opts.fetch ?? fetch)(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...extra },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, json, ms: performance.now() - started, retryAfter: Number(res.headers.get("retry-after")) };
  };
  const backoff = async (r: { status: number; retryAfter: number }, attempt: number) => {
    if (r.status === 429) u.throttled += 1;
    await sleep(Number.isFinite(r.retryAfter) && r.retryAfter > 0 ? r.retryAfter * 1000 : Math.min(30_000, 1000 * 2 ** attempt));
  };
  const followJob = async (jobId: string): Promise<boolean> => {
    const until = Date.now() + JOB_WAIT_MS;
    while (Date.now() < until) {
      await sleep(1000);
      const r = await req("GET", `/jobs/${encodeURIComponent(jobId)}`);
      u.jobPolls += 1;
      const status = r.json?.status;
      if (status === "done") return true;
      if (status === "failed") return false;
    }
    return false;
  };

  return {
    name: "Coere Forge (public API)",
    durable: true,
    usage: () => ({ ...u }),

    async add(userId: string, session: Session, idempotency: string) {
      const pieces = addPieces(session.messages);
      let failed = 0;
      for (const [i, messages] of pieces.entries()) {
        let ok = false;
        for (let attempt = 0; attempt < 6 && !ok; attempt++) {
          const r = await req("POST", "/memories?wait=true", addBody(userId, messages, session.at), { "idempotency-key": `${idempotency}.${i}` });
          u.addRequests += 1;
          if (r.status === 200 && r.json?.status === "done") {
            u.addRequestMs.push(Math.round(r.ms));
            ok = true;
          } else if (r.status === 200 && r.json?.status === "failed") break;
          else if (r.status === 202 && typeof r.json?.job_id === "string") {
            ok = await followJob(r.json.job_id);
            break;
          } else if (r.status === 429 || r.status === 503 || r.status >= 500) await backoff(r, attempt);
          else if (r.status === 401 || r.status === 403) throw new Error(`Coere Forge refused the key (HTTP ${r.status}). Check COERE_API_KEY.`);
          else if (r.status === 402) throw new Error("Coere Forge: out of credits or over the plan's limit (HTTP 402). Rows saved so far are kept.");
          else break;
        }
        u.adds += 1;
        if (!ok) {
          failed += 1;
          u.addsFailed += 1;
        }
      }
      return { adds: pieces.length, failed };
    },

    async context(userId: string, query: string): Promise<ContextBlock> {
      for (let attempt = 0; attempt < 3; attempt++) {
        const r = await req("POST", "/context", { user_id: userId, query: query.slice(0, 2000) });
        u.contextCalls += 1;
        if (r.status === 200) {
          const text = typeof r.json?.context === "string" ? r.json.context : "";
          return { text, lines: forgeContextLines(text), memories: Number(r.json?.memories) || 0, ms: r.ms };
        }
        if (r.status === 401 || r.status === 403) throw new Error(`Coere Forge refused the key (HTTP ${r.status}).`);
        await backoff(r, attempt);
      }
      u.contextFailed += 1;
      return { text: "", lines: [], memories: 0, ms: 0 };
    },

    async forget(userId: string) {
      const r = await req("DELETE", `/users/${encodeURIComponent(userId)}`);
      if (r.status >= 200 && r.status < 300) u.deletes += 1;
    },
  };
}
