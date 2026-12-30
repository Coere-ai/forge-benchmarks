import type { RunLoad } from "./shape.ts";

/** The shapes the hosted makers' adapters share, apart from the runner's own (../../types.ts), which index.ts maps onto these. */

export const HOSTED_IDS = ["supermemory", "zep", "letta", "cognee", "hindsight", "hydradb", "memos", "everos", "mem9", "honcho"] as const;
export type HostedEngineId = (typeof HOSTED_IDS)[number];

export interface BenchSession {
  /** Milliseconds, UTC. */
  at: number;
  /** Each turn `"<speaker>: <text>"`, a shared photo's caption with it. */
  messages: { role: "user" | "assistant"; content: string }[];
  /** The session's own date line ("1:56 pm on 8 May, 2023"). */
  mem0?: { timestamp: string };
}

/** What a run used of a hosted maker, by the maker's own published rates (client.ts). */
export interface HostedUsage {
  provider: HostedEngineId;
  /** What one add is for this maker: "session", "6 turns". Times to searchable are per add, so they compare only between like adds. */
  addUnit: string;
  /** UTF-8 bytes of conversation text sent, and the tokens they are counted as (4 bytes a token). */
  bytesSent: number;
  tokensSent: number;
  /** The unit the run is held to, what it has used by our own count, and its ceiling. Micro dollars for "usd"; adds and searches for "calls". */
  unit: "usd" | "credits" | "passages" | "calls";
  used: number;
  cap: number;
  /** Every request sent, polls and retries among them, and the most the run may send. */
  requests: number;
  requestCap: number;
  /** What the run needed and what it costs on which plan, as worked out before it started. */
  need?: string;
  /** Numbers the maker's own account or usage endpoint gave, at the start and the end. */
  accountBefore?: Record<string, number | string>;
  accountAfter?: Record<string, number | string>;
  /** The time a conversation's background work needed after its last add, before its questions, ms. */
  readyMs: number[];
  /** The maker's own ids for what the run made, so a resumed run finds them; and how far a part-added session got. */
  refs: Record<string, string>;
  /** Memories the clean up could not delete. */
  notDeleted?: number;
}

type Kinds = { add: number; poll: number; search: number; other: number };

export interface PlatformUsage {
  adds: number;
  addsFailed: number;
  /** Add requests sent, retries among them, and the messages they carried. */
  addRequests: number;
  addMessages: number;
  /** Each accepted add request's own round trip, ms. */
  addRequestMs: number[];
  /** Background work the maker ended as failed. */
  eventsFailed: number;
  /** Looks at background work. */
  polls: number;
  searches: number;
  searchesFailed: number;
  searchResults: number;
  deletes: number;
  /** 429s by the request they answered; their waits are never in a latency. */
  throttled: Kinds;
  throttleWaitMs: number;
  /** 5xx answers and network errors, retried. */
  serverErrors: number;
  /** Each finished add's time from its request until its memories are searchable, ms. */
  searchableMs: number[];
  /** The last error the maker gave, key-shaped text taken out. */
  lastError?: string;
  /** Why the maker refused a request for the plan's limit, or the run's own ceiling it reached. */
  quotaStop?: string;
  hosted?: HostedUsage;
}

export const emptyPlatformUsage = (): PlatformUsage => ({ adds: 0, addsFailed: 0, addRequests: 0, addMessages: 0, addRequestMs: [], eventsFailed: 0, polls: 0, searches: 0, searchesFailed: 0, searchResults: 0, deletes: 0, throttled: { add: 0, poll: 0, search: 0, other: 0 }, throttleWaitMs: 0, serverErrors: 0, searchableMs: [] });

/** A hosted maker's memory, as engine.ts builds it around an adapter. */
export interface BenchEngine {
  readonly durable: true;
  readonly scope: "conversation" | "speaker";
  track(usage: PlatformUsage): void;
  start(plan: { searches: number; load?: RunLoad }): Promise<void>;
  add(userId: string, session: BenchSession, idempotency: string): Promise<{ adds: number; failed: number }>;
  ready(userId: string): Promise<void>;
  context(userId: string, query: string): Promise<{ text: string; memories: number; ms: number; lines: string[] }>;
  forget(userId: string): Promise<void>;
  cleanup(): Promise<void>;
}

/** The run stopped itself: at the maker's plan limit, or at its own ceiling. */
export class RunStopped extends Error {
  readonly reason: "engine_quota";
  constructor(reason: "engine_quota") {
    super(reason);
    this.reason = reason;
  }
}

/** Words in a refusal that say the plan's limit was reached, not the per-minute rate limit. */
const QUOTA_TEXT = /quota|monthly|per month|this month|upgrade|billing|plan limit|usage limit|retrievals? limit|retrieval requests?|add requests? limit|limit (?:has been )?reached for/i;

/** A refusal for the plan's limit (402, or a 403 or 429 that says so); null for anything else. */
export function quotaRefusal(status: number, text: string): string | null {
  if (status !== 402 && status !== 403 && status !== 429) return null;
  if (status !== 402 && !QUOTA_TEXT.test(text)) return null;
  return `HTTP ${status}: ${text.slice(0, 200) || "no reason given"}`;
}
