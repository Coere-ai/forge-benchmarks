import { createHash } from "node:crypto";
import { quotaRefusal } from "./types.ts";
import { requestCap, tokensOf } from "./rates.ts";
import { ENGINES } from "./makers.ts";
import type { RunLoad } from "./shape.ts";
import { RunStopped } from "./types.ts";
import type { BenchSession, HostedEngineId, HostedUsage, PlatformUsage } from "./types.ts";

/**
 * What every hosted memory API's adapter shares (supermemory.ts, zep.ts,
 * letta.ts, cognee.ts, hindsight.ts, hydradb.ts, memos.ts, everos.ts, mem9.ts,
 * honcho.ts), after mem0-platform.ts:
 *
 * - `call` sends one request with the key in its header, waits out a 429 or
 *   a 503 with Retry-After (counted in `throttled` and `throttleWaitMs`,
 *   never in the answered request's milliseconds), backs off from a 5xx or a
 *   lost connection, and answers the last reply. A refusal for the plan's
 *   limit or its credit stops the run as capped (RunStopped engine_quota)
 *   with the maker's reason kept; a refused key fails it.
 * - `spend` holds the run to its own ceiling in the maker's unit before the
 *   call that would use it (rates.ts), and `call` to a ceiling on
 *   requests of any kind, so a loop cannot run up a bill.
 * - `soft` calls (the clean up, an account read) never throw.
 *
 * The key goes only in the header its adapter names. It is never logged,
 * and `scrubKey` takes it, and anything else shaped like a key, out of
 * every message a maker sends back before it is kept.
 */

export interface HostedReply {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}
export type HostedFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string | FormData; signal?: AbortSignal; redirect?: "error" }) => Promise<HostedReply>;

export interface HostedDeps {
  apiKey: string;
  /** The run's tag (its id's first 8), in the name of everything the run makes, so the clean up finds it and nothing else. */
  runTag: string;
  /** The most the run may use, in the maker's unit; the adapter's default from the run's size when unset. */
  cap?: number;
  fetch?: HostedFetch;
  now?(): number;
  sleep?(ms: number): Promise<void>;
  log?(event: string, fields?: Record<string, string | number>): void;
}

/** What an answer means where its HTTP status alone would mislead: a refusal said in the body of a 200 (MemOS), or a 403 that is a rate limit (EverOS). */
export type CodeMeaning = "auth" | "quota" | "rate";

export type Kind = keyof PlatformUsage["throttled"];
export interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  /** The answer when it is a list at its top. */
  list: unknown[] | null;
  /** The answered attempt's round trip. */
  ms: number;
  /** When the answered attempt was sent. */
  sentAt: number;
}

const REQUEST_TRIES = 8;
const TIMEOUT_MS = 120_000;
/** The longest one add may take to become searchable; past it the add counts as failed. */
export const SETTLE_MS = 15 * 60_000;
/** Failed adds in a row after which the run stops. */
export const FAILS_IN_A_ROW = 10;

/** A UUIDv4 made from a text, so the same call sent again carries the same one. */
export function fixedUuid(text: string): string {
  const h = createHash("sha256").update(text).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export const ok = (r: Pick<Reply, "status">): boolean => r.status >= 200 && r.status < 300;
export const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
export const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A maker's message without the key, or any other long token or prefixed key in it, at most 200 characters. */
export function scrubKey(text: string, key: string): string {
  return (key ? text.split(key).join("[key]") : text)
    .replace(/\b(?:sk|sm|m0|hsk|hch|mpg|z|at|ck)[-_][A-Za-z0-9_*.-]{6,}/g, "[key]")
    .replace(/[A-Za-z0-9_-]{40,}/g, "[key]")
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[email]")
    .slice(0, 200);
}

/** A maker's reason in an error body, whichever of the usual shapes it has. */
export function reasonOf(json: Record<string, unknown> | null): string | null {
  if (!json) return null;
  const e = json.error;
  return str(json.detail) ?? str(json.message) ?? str(e) ?? str(obj(e).message) ?? str(obj(json.detail).message) ?? str(json.details);
}

/** A 429 that is over in seconds or minutes: a pace to keep, even when it names the plan and a dearer one. */
const PACE_TEXT = /per (?:second|minute)|try again in \d+ (?:second|minute)/i;
/** The wait such an answer asks for in words, in seconds. */
function askedWait(text: string): number {
  const m = /try again in (\d+) (second|minute)/i.exec(text);
  return m ? Number(m[1]) * (m[2]!.toLowerCase() === "minute" ? 60 : 1) : 0;
}

/** The words of a refusal for credit, which Mem0's own reader (quotaRefusal) does not list. */
const CREDIT_TEXT = /\bcredits?\b|insufficient (?:funds|balance)|payment required/i;

/** The user, namespace, bank or dataset name of a runner end user (`conv-26:a`): the run's tag first. */
export const memoryName = (runTag: string, userId: string): string => `bench-${runTag}-${userId.replace(/[^A-Za-z0-9_-]/g, "_")}`;
/** What every name of a run starts with. */
export const runPrefix = (runTag: string): string => `bench-${runTag}-`;

/** The two speakers of a session, from its lines' names. */
export function speakersOf(s: Pick<BenchSession, "messages">): string[] {
  return [...new Set(s.messages.map((m) => /^([^:\n]{1,60}): /.exec(m.content)?.[1]).filter((x): x is string => !!x))];
}
/** The session's date as the benchmark writes it, or in UTC for one that has no line of its own. */
export const dateLine = (s: BenchSession): string => s.mem0?.timestamp ?? new Date(s.at).toISOString();
export const linesOf = (s: Pick<BenchSession, "messages">): string[] => s.messages.map((m) => m.content.trim()).filter(Boolean);

/** A session's turns in windows of `size`, each its own text under the session's date. */
export function windowsOf(s: BenchSession, size: number): string[] {
  const lines = linesOf(s);
  const who = speakersOf(s);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += size) out.push(`Conversation${who.length ? ` between ${who.join(" and ")}` : ""}\nDate: ${dateLine(s)}\n\n${lines.slice(i, i + size).join("\n")}`);
  return out;
}

export const emptyHosted = (provider: HostedEngineId, unit: HostedUsage["unit"], addUnit: string): HostedUsage => ({ provider, addUnit, bytesSent: 0, tokensSent: 0, unit, used: 0, cap: 0, requests: 0, requestCap: 0, readyMs: [], refs: {} });

export interface HostedClient {
  readonly usage: PlatformUsage;
  readonly hosted: HostedUsage;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** The run's record (the usage record), handed over when it starts; a picked up run's carries on. */
  track(u: PlatformUsage): void;
  /** The run's ceilings, once its size is known. */
  hold(cap: number, load: RunLoad): void;
  /** Spaces every request to at most this many a minute, for a plan that allows no more. The wait comes before a request is timed. */
  pace(perMinute: number): void;
  call(method: string, path: string, kind: Kind, o?: { body?: unknown; form?: FormData; headers?: Record<string, string>; soft?: boolean; timeoutMs?: number; tries?: number }): Promise<Reply>;
  /** Takes `n` of the maker's unit before a call that uses it; throws the run's stop when it would pass the ceiling. */
  spend(n: number): void;
  sent(text: string): void;
  /** Notes an add's end: its time to searchable (left out by a maker whose memories are built later, in `ready`), or a failure (which ends the run after several in a row). */
  added(end: { ok: true; searchableMs?: number } | { ok: false; why?: string | null }): void;
  scrub(text: string): string;
  log(event: string, fields?: Record<string, string | number>): void;
}

export function hostedClient(d: HostedDeps & { provider: HostedEngineId; base: string; auth: Record<string, string>; unit: HostedUsage["unit"]; addUnit: string; codeOf?(json: Record<string, unknown>, status: number): CodeMeaning | null }): HostedClient {
  const name = ENGINES[d.provider].name;
  const now = d.now ?? (() => performance.now());
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const doFetch: HostedFetch = d.fetch ?? ((url, init) => fetch(url, init));
  const scrub = (t: string) => scrubKey(t, d.apiKey);
  const log = (event: string, fields?: Record<string, string | number>) => d.log?.(event, { provider: d.provider, ...fields });
  let u!: PlatformUsage;
  let h!: HostedUsage;
  let failsInRow = 0;
  let gapMs = 0;
  let nextAt = 0;

  const stop = (why: string): never => {
    u.quotaStop ??= why;
    log("hosted_stopped", { used: h.used, requests: h.requests });
    throw new RunStopped("engine_quota");
  };

  return {
    get usage() {
      return u;
    },
    get hosted() {
      return h;
    },
    now,
    sleep,
    scrub,
    log,

    track(usage) {
      u = usage;
      h = u.hosted = { ...emptyHosted(d.provider, d.unit, d.addUnit), ...u.hosted };
    },

    hold(cap, load) {
      h.cap = d.cap ?? cap;
      h.requestCap = Math.max(h.requestCap, h.requests + requestCap(d.provider, load));
    },

    pace(perMinute) {
      gapMs = 60_000 / perMinute;
    },

    spend(n) {
      if (h.cap > 0 && h.used + n > h.cap) stop(`the run's own ceiling of ${d.unit === "usd" ? `$${(h.cap / 1e6).toFixed(2)}` : `${h.cap.toLocaleString("en-US")} ${d.unit === "calls" ? "adds and searches" : d.unit}`} on ${name}`);
      h.used += n;
    },

    sent(text) {
      const bytes = Buffer.byteLength(text);
      h.bytesSent += bytes;
      h.tokensSent += tokensOf(bytes);
    },

    added(end) {
      u.adds += 1;
      if (end.ok) {
        failsInRow = 0;
        if (end.searchableMs !== undefined) u.searchableMs.push(Math.round(end.searchableMs));
        return;
      }
      u.addsFailed += 1;
      failsInRow += 1;
      if (end.why) u.lastError = scrub(end.why);
      if (failsInRow >= FAILS_IN_A_ROW) throw new Error(`${name} failed ${failsInRow} adds in a row${u.lastError ? `: ${u.lastError}` : ""}.`);
    },

    async call(method, path, kind, o = {}) {
      let last: Reply = { status: 0, json: null, list: null, ms: 0, sentAt: now() };
      const headers = { accept: "application/json", ...(o.form ? {} : { "content-type": "application/json" }), ...d.auth, ...o.headers };
      for (let attempt = 0; attempt < (o.tries ?? REQUEST_TRIES); attempt++) {
        if (!o.soft && h.requestCap > 0 && h.requests >= h.requestCap) stop(`the run's own ceiling of ${h.requestCap.toLocaleString("en-US")} requests to ${name}`);
        h.requests += 1;
        if (gapMs > 0) {
          const at = Math.max(now(), nextAt);
          nextAt = at + gapMs;
          if (at > now()) await sleep(at - now());
        }
        const sentAt = now();
        let status = 0;
        let text = "";
        let retryAfter: string | null = null;
        try {
          // A redirect is never followed: the key goes to the maker's own host alone.
          const res = await doFetch(`${d.base}${path}`, { method, headers, redirect: "error", signal: AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS), ...(o.form ? { body: o.form } : o.body === undefined ? {} : { body: JSON.stringify(o.body) }) });
          status = res.status;
          retryAfter = res.headers.get("retry-after");
          text = await res.text();
        } catch (e) {
          log("hosted_network", { kind, error: e instanceof Error ? e.name : "error" });
        }
        const ms = now() - sentAt;
        let parsed: unknown = null;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          parsed = null;
        }
        const json = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
        const code = d.codeOf?.(json ?? {}, status) ?? null;
        if (code) status = code === "auth" ? 401 : code === "quota" ? 402 : 429;
        last = { status, json, list: Array.isArray(parsed) ? parsed : null, ms, sentAt };
        const paced = status === 429 && PACE_TEXT.test(text);
        const quota = (paced ? null : quotaRefusal(status, text)) ?? (status === 403 && CREDIT_TEXT.test(text) ? `HTTP 403: ${reasonOf(json) ?? "no credit left"}` : null);
        if (quota && !o.soft) {
          // mem0-platform.ts's reader shortens to the body when it has no reason it knows; the maker's own words are kept.
          const why = reasonOf(json);
          stop(`${name} refused a request for the plan's limit, ${scrub(why ? `HTTP ${status}: ${why}` : quota)}`);
        }
        if ((status === 401 || status === 403) && !o.soft) throw new Error(`${name} refused the key (HTTP ${status}). Check ${ENGINES[d.provider].keys[0]}.`);
        if (status === 429 || (status === 503 && retryAfter)) {
          const secs = Number(retryAfter) || askedWait(text);
          const wait = Number.isFinite(secs) && secs > 0 ? Math.min(secs * 1000, 120_000) : Math.min(60_000, 1000 * 2 ** attempt);
          u.throttled[kind] += 1;
          u.throttleWaitMs += wait;
          log("hosted_throttled", { kind, wait });
          await sleep(wait);
          continue;
        }
        if (status === 0 || status >= 500) {
          u.serverErrors += 1;
          if (attempt < (o.tries ?? REQUEST_TRIES) - 1) await sleep(Math.min(30_000, 1000 * 2 ** attempt));
          continue;
        }
        if (!ok(last)) {
          const why = reasonOf(json);
          if (why) u.lastError = scrub(why);
        }
        return last;
      }
      return last;
    },
  };
}
