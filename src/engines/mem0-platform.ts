import type { ContextBlock, Engine, Session } from "../types.ts";
import { MEM0_BATCH, MEM0_CUSTOM_INSTRUCTIONS, MEM0_TOP_K } from "./mem0-oss.ts";

/**
 * Mem0 v3 Platform, Mem0's hosted API (api.mem0.ai), with the call pattern
 * of Mem0's own LoCoMo eval (mem0ai/mem0 `evaluation/` at aae5989, add.py
 * and search.py, which ran on this platform through `MemoryClient`):
 *
 * - one Mem0 user per speaker, own turns as user, each line
 *   `"<speaker>: <text>"`, two messages an add with the session's date line
 *   as `metadata.timestamp`, and the eval's custom instructions, sent with
 *   each add as v3's own `custom_instructions` (the eval set them on its
 *   project), so your project's settings stay untouched;
 * - each question searched in both speakers' memories, top 10, listed
 *   `"<timestamp>: <memory>"`. Search keeps v3's other defaults.
 *
 * v3 adds run in the background: POST /v3/memories/add/ answers an
 * `event_id`, and each add is followed on GET /v1/event/{id}/ until it
 * SUCCEEDED (or FAILED) before the next add goes, as the eval's adds each
 * finished first; so a conversation's questions are asked only once its
 * memories can be found. The time from an add's request until SUCCEEDED is
 * kept apart (`searchableMs`), never in a search's latency.
 *
 * Latency is a request's own round trip: a 429 is waited out (Retry-After,
 * else backoff) and counted in `throttled`, never in the milliseconds.
 * Mem0's extraction model is the one chosen in Mem0's dashboard; no API call
 * names it. Every user id carries the run's tag, and `cleanup` deletes the
 * run's users when it ends. MEM0_API_KEY is sent in the Authorization
 * header only.
 */

export const MEM0_PLATFORM_BASE = "https://api.mem0.ai";
/** Mem0's adds in a whole LoCoMo run at two messages an add, both speakers. */
export const LOCOMO_PLATFORM_ADDS = 6022;
/** The free plan with your own LLM key at the time of the site's run (docs.mem0.ai/platform/pricing). */
export const MEM0_FREE_LIMITS = { adds: 50_000, retrievals: 10_000 } as const;
const TRIES = 3;
const REQUEST_TRIES = 8;
const SETTLE_MS = 10 * 60_000;
const POLL_MS = 1000;
const FAILS_IN_A_ROW = 20;

type Kind = "add" | "poll" | "search" | "other";

interface Stats {
  adds: number | null;
  retrievals: number | null;
  apiRetrievals: number | null;
  retrievalLimit: number | null;
  memories: number | null;
  at: string;
}

export const platformUser = (runTag: string, userId: string): string => `bench-${runTag}-${userId.replace(/[^A-Za-z0-9_.-]/g, "_")}`;

/** Key-shaped text out of any message Mem0 passes on. */
export const scrub = (s: string): string =>
  s
    .replace(/sk-[A-Za-z0-9_*.\-]+/g, "[key]")
    .replace(/m0-[A-Za-z0-9_*.\-]+/g, "[key]")
    .slice(0, 200);

const QUOTA_TEXT = /quota|monthly|per month|this month|upgrade|billing|plan limit|usage limit|retrievals? limit|retrieval requests?|add requests? limit|limit (?:has been )?reached for/i;

/** A refusal for the plan's limit (402, or a 403 or 429 that says so); null for anything else. */
export function quotaRefusal(status: number, text: string): string | null {
  if (status !== 402 && status !== 403 && status !== 429) return null;
  if (status !== 402 && !QUOTA_TEXT.test(text)) return null;
  return `HTTP ${status}: ${scrub(text || "no reason given")}`;
}

export function mem0PlatformEngine(opts: { runTag: string; base?: string }): Engine {
  const key = process.env.MEM0_API_KEY;
  if (!key) throw new Error("MEM0_API_KEY is not set");
  const base = opts.base ?? MEM0_PLATFORM_BASE;
  const headers = { authorization: `Token ${key}`, accept: "application/json", "content-type": "application/json" };
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const u = {
    adds: 0,
    addRequests: 0,
    addMessages: 0,
    addsFailed: 0,
    eventsFailed: 0,
    polls: 0,
    searches: 0,
    searchesFailed: 0,
    searchResults: 0,
    deletes: 0,
    throttled: { add: 0, poll: 0, search: 0, other: 0 } as Record<Kind, number>,
    throttleWaitMs: 0,
    serverErrors: 0,
    addRequestMs: [] as number[],
    searchableMs: [] as number[],
    eventLatencyMs: [] as number[],
    lastError: undefined as string | undefined,
    project: undefined as Record<string, unknown> | undefined,
    before: undefined as Stats | undefined,
    after: undefined as Stats | undefined,
  };
  const touched = new Set<string>();
  let failsInRow = 0;

  const call = async (method: string, path: string, kind: Kind, body?: unknown): Promise<{ status: number; json: Record<string, unknown> | null; ms: number; sentAt: number }> => {
    let last = { status: 0, json: null as Record<string, unknown> | null, ms: 0, sentAt: performance.now() };
    for (let attempt = 0; attempt < REQUEST_TRIES; attempt++) {
      const sentAt = performance.now();
      let status = 0;
      let text = "";
      let retryAfter: string | null = null;
      try {
        const res = await fetch(`${base}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        status = res.status;
        retryAfter = res.headers.get("retry-after");
        text = await res.text();
      } catch {
        // A network error: retried below like a 5xx.
      }
      const ms = performance.now() - sentAt;
      let json: Record<string, unknown> | null = null;
      try {
        json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      } catch {
        json = null;
      }
      last = { status, json, ms, sentAt };
      const quota = quotaRefusal(status, text);
      if (quota) throw new Error(`Mem0 Platform refused for the plan's limit (${kind}): ${quota}. Rows saved so far are kept; resume next month or on a larger plan.`);
      if (status === 401 || status === 403) throw new Error(`Mem0 Platform refused the key (HTTP ${status}). Check MEM0_API_KEY.`);
      if (status === 429) {
        const secs = Number(retryAfter);
        const wait = Number.isFinite(secs) && secs > 0 ? Math.min(secs * 1000, 120_000) : Math.min(60_000, 1000 * 2 ** attempt);
        u.throttled[kind] += 1;
        u.throttleWaitMs += wait;
        await sleep(wait);
        continue;
      }
      if (status === 0 || status >= 500) {
        u.serverErrors += 1;
        await sleep(Math.min(30_000, 1000 * 2 ** attempt));
        continue;
      }
      return last;
    }
    return last;
  };
  const ok = (r: { status: number }) => r.status >= 200 && r.status < 300;

  const stats = async (): Promise<Stats | null> => {
    const j = (await call("GET", "/v1/stats/", "other")).json;
    if (!j) return null;
    const n = (k: string) => (typeof j[k] === "number" ? (j[k] as number) : null);
    return { adds: n("total_add_events"), retrievals: n("total_retrieval_events"), apiRetrievals: n("total_api_retrieval_events"), retrievalLimit: n("total_retrieval_events_limit"), memories: n("total_memories"), at: new Date().toISOString() };
  };

  const settle = async (eventId: string, sentAt: number): Promise<"done" | "failed" | "timeout"> => {
    for (;;) {
      await sleep(POLL_MS);
      const r = await call("GET", `/v1/event/${encodeURIComponent(eventId)}/`, "poll");
      u.polls += 1;
      const status = typeof r.json?.status === "string" ? r.json.status : null;
      if (status === "SUCCEEDED") {
        u.searchableMs.push(Math.round(performance.now() - sentAt));
        if (typeof r.json?.latency === "number") u.eventLatencyMs.push(Math.round(r.json.latency));
        return "done";
      }
      if (status === "FAILED") {
        u.eventsFailed += 1;
        if (typeof r.json?.error === "string") u.lastError = scrub(r.json.error);
        return "failed";
      }
      if (performance.now() - sentAt > SETTLE_MS) return "timeout";
    }
  };

  return {
    name: "Mem0 v3 Platform",
    durable: true,
    usage: () => ({ ...u }),

    async start(plan) {
      const ping = await call("GET", "/v1/ping/", "other");
      if (!ok(ping)) throw new Error(`Mem0 Platform did not answer its ping (HTTP ${ping.status}).`);
      // The project's settings (graph memory among them) are recorded; its name and members are not.
      const org = typeof ping.json?.org_id === "string" ? ping.json.org_id : null;
      const project = typeof ping.json?.project_id === "string" ? ping.json.project_id : null;
      if (org && project) {
        const r = await call("GET", `/api/v1/orgs/organizations/${encodeURIComponent(org)}/projects/${encodeURIComponent(project)}/`, "other");
        const j = r.json;
        if (ok(r) && j) u.project = { enableGraph: j.enable_graph ?? null, memoryDepth: j.memory_depth ?? null, version: j.version ?? null, multilingual: j.multilingual ?? null, customInstructions: typeof j.custom_instructions === "string" && j.custom_instructions.trim() !== "" };
      }
      const s = await stats();
      if (!s) throw new Error("Mem0 Platform's stats did not read.");
      u.before = s;
      const retrievalRoom = Math.max(s.retrievalLimit ?? 0, MEM0_FREE_LIMITS.retrievals) - (s.apiRetrievals ?? s.retrievals ?? 0);
      if (plan.searches > retrievalRoom) throw new Error(`Mem0 Platform has about ${retrievalRoom} retrievals left this month; the run needs ${plan.searches}.`);
      const addRoom = MEM0_FREE_LIMITS.adds - (s.adds ?? 0);
      if (LOCOMO_PLATFORM_ADDS > addRoom) console.warn(`Mem0 Platform may have only ${addRoom} adds left on the free plan; a full run makes ${LOCOMO_PLATFORM_ADDS}.`);
    },

    async add(userId: string, session: Session) {
      const user = platformUser(opts.runTag, userId);
      touched.add(user);
      let adds = 0;
      let failed = 0;
      for (let i = 0; i < session.mem0Messages.length; i += MEM0_BATCH) {
        const batch = session.mem0Messages.slice(i, i + MEM0_BATCH);
        if (batch.every((m) => !m.content.trim())) continue;
        adds += 1;
        let done = false;
        for (let attempt = 0; attempt < TRIES && !done; attempt++) {
          if (attempt > 0) await sleep(1000);
          const r = await call("POST", "/v3/memories/add/", "add", { messages: batch, user_id: user, metadata: { timestamp: session.date }, custom_instructions: MEM0_CUSTOM_INSTRUCTIONS });
          u.addRequests += 1;
          if (attempt === 0) u.addMessages += batch.length;
          if (!ok(r)) {
            if (typeof r.json?.detail === "string") u.lastError = scrub(r.json.detail);
            continue;
          }
          u.addRequestMs.push(Math.round(r.ms));
          const eventId = typeof r.json?.event_id === "string" ? r.json.event_id : null;
          if (!eventId) {
            u.searchableMs.push(Math.round(r.ms));
            done = true;
            break;
          }
          const end = await settle(eventId, r.sentAt);
          if (end === "done") done = true;
          else if (end === "timeout") break; // still running at Mem0: sending it again would add it twice
        }
        u.adds += 1;
        if (done) failsInRow = 0;
        else {
          failed += 1;
          u.addsFailed += 1;
          failsInRow += 1;
          if (failsInRow >= FAILS_IN_A_ROW) throw new Error(`Mem0 Platform failed ${failsInRow} adds in a row${u.lastError ? `: ${u.lastError}` : ""}.`);
        }
      }
      return { adds, failed };
    },

    async context(userId: string, query: string): Promise<ContextBlock> {
      const user = platformUser(opts.runTag, userId);
      for (let attempt = 0; attempt < TRIES; attempt++) {
        if (attempt > 0) await sleep(1000);
        const r = await call("POST", "/v3/memories/search/", "search", { query, filters: { user_id: user }, top_k: MEM0_TOP_K });
        u.searches += 1;
        if (!ok(r)) continue;
        const raw = Array.isArray(r.json) ? (r.json as unknown[]) : Array.isArray(r.json?.results) ? (r.json.results as unknown[]) : [];
        // search.py: f"{item['timestamp']}: {item['memory']}", the timestamp from the memory's metadata.
        const lines = raw.map((x) => {
          const m = x as { memory?: unknown; metadata?: { timestamp?: unknown } | null };
          return `${String(m.metadata?.timestamp ?? "")}: ${String(m.memory ?? "")}`;
        });
        u.searchResults += lines.length;
        return { text: lines.join("\n"), lines, memories: lines.length, ms: r.ms };
      }
      u.searchesFailed += 1;
      return { text: "", lines: [], memories: 0, ms: 0 };
    },

    async forget(userId: string) {
      const user = platformUser(opts.runTag, userId);
      const r = await call("DELETE", `/v2/entities/user/${encodeURIComponent(user)}/`, "other");
      if (ok(r)) {
        u.deletes += 1;
        touched.delete(user);
      }
    },

    async cleanup() {
      const prefix = platformUser(opts.runTag, "");
      const users = new Set(touched);
      let path: string | null = "/v1/entities/";
      for (let page = 0; path && page < 50; page++) {
        const r = await call("GET", path, "other").catch(() => ({ status: 0, json: null as Record<string, unknown> | null }));
        const rows = Array.isArray(r.json?.results) ? (r.json.results as { name?: unknown; type?: unknown }[]) : [];
        for (const e of rows) if (e.type === "user" && typeof e.name === "string" && e.name.startsWith(prefix)) users.add(e.name);
        const next: unknown = r.json?.next;
        path = typeof next === "string" && next.startsWith(base) ? next.slice(base.length) : null;
      }
      for (const user of users) {
        const r = await call("DELETE", `/v2/entities/user/${encodeURIComponent(user)}/`, "other").catch(() => ({ status: 0 }));
        if (ok(r)) u.deletes += 1;
      }
      u.after = (await stats().catch(() => null)) ?? undefined;
    },
  };
}
