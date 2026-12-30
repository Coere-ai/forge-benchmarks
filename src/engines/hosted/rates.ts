import { addsOf, ZEP_CREDIT_BYTES, type RunLoad } from "./shape.ts";
import type { HostedEngineId } from "./types.ts";

/**
 * Each hosted maker's published unit rates, and what a LoCoMo run needs of
 * them: the one place both the adapters (which hold a run to its ceiling by
 * these rates, client.ts) and the need (need.ts) read. Every figure is
 * from the maker's own page, in `source`, read on
 * RATES_CHECKED; nothing here is measured or guessed, and what a maker does
 * not publish is said so in its comment.
 */

/** The day every page below was read. */
export const RATES_CHECKED = "2026-12-22";

/** English text, about 4 bytes a token. Each maker counts tokens its own way (Hindsight: o200k_base; Supermemory: its own "SM tokens"), so token costs here are estimates. */
export const BYTES_PER_TOKEN = 4;
export const tokensOf = (bytes: number): number => Math.ceil(bytes / BYTES_PER_TOKEN);

/** Supermemory (supermemory.ai/pricing.md and docs/overview/billing): plain text memory $5 per million tokens, search $5 per million queries, instant processing one operation a document at $100 per million. Micro dollars. */
export const SUPERMEMORY_RATES = { perToken: 5, perSearch: 5, perInstantDocument: 100, source: "https://supermemory.ai/docs/overview/billing" } as const;

/** Zep (getzep.com/pricing): one credit per Episode of up to 350 bytes, one more per further 350; retrieval, storage and users use none. */
export const ZEP_RATES = { bytesPerCredit: ZEP_CREDIT_BYTES, source: "https://www.getzep.com/pricing" } as const;

/**
 * Cognee Cloud (docs.cognee.ai/cognee-cloud/functionality/account-and-billing):
 * $0.10 per million tokens; "ingestion typically costs about 2.5x the tokens
 * of the input". What a recall uses is "the LLM call that answers the
 * query", its size not published.
 */
export const COGNEE_RATES = { perToken: 0.1, ingestMultiple: 2.5, source: "https://docs.cognee.ai/cognee-cloud/functionality/account-and-billing" } as const;

/** Hindsight Cloud (docs.hindsight.ai/cloud/billing): retain $10 per million input tokens (content and context), recall $0.75 per million tokens of the results returned; background consolidation included. */
export const HINDSIGHT_RATES = { perRetainToken: 10, perRecallToken: 0.75, source: "https://docs.hindsight.ai/cloud/billing" } as const;
/** The recall API's documented default `max_tokens`, which bounds what one recall can cost. */
export const HINDSIGHT_RECALL_TOKENS = 4096;

/** HydraDB (hydradb.com/pricing): assisted graph creation $0.70 per million tokens, storage $0.50 per GB a month; no charge for a query is listed. */
export const HYDRADB_RATES = { perToken: 0.7, source: "https://hydradb.com/pricing" } as const;

/**
 * MemOS Cloud (memos-dashboard.openmem.net, read 2026-12-30) counts calls,
 * not tokens: the Free plan is 50,000 adds and 20,000 searches a month, and
 * its paid plans were marked free too. Its own LoCoMo code sends 20 turns an
 * add, for each speaker.
 */
export const MEMOS_BATCH = 20;
/**
 * EverOS Cloud (docs.evermind.ai, read 2026-12-30) counts MemCells, "roughly
 * one per ten raw messages", and retrievals. Its Free plan's 50,000 and
 * 100,000 a month are from EverMind's own blog: its pricing page would not
 * read without a browser. Its own LoCoMo code sends 25 turns an add, then a
 * flush for each session.
 */
export const EVEROS_BATCH = 25;
export const EVEROS_TURNS_PER_CELL = 10;
/** mem9 (mem9.ai/pricing, read 2026-12-30) counts adds and retrievals: Free is 13,000 and 1,300 a month. A run sends 20 turns an add. */
export const MEM9_BATCH = 20;
/** Honcho (honcho.dev/pricing, read 2026-12-30): $2 per million tokens of messages stored; reading a peer's context is free. */
export const HONCHO_RATES = { perToken: 2, source: "https://honcho.dev/pricing" } as const;

/** The label each session's text carries beyond its turns (a date line and headers), about 60 bytes. */
const SESSION_HEADER_BYTES = 60;
const textTokens = (l: RunLoad) => tokensOf(l.bytes + l.sessions * SESSION_HEADER_BYTES);

/** What a run uses of a hosted maker, in the unit it is held to: micro dollars at list price ("usd"), Zep credits, Letta passages, or calls (adds, flushes and searches). */
export function hostedUse(engine: HostedEngineId, l: RunLoad): number {
  switch (engine) {
    case "supermemory":
      return Math.ceil(textTokens(l) * SUPERMEMORY_RATES.perToken + l.sessions * SUPERMEMORY_RATES.perInstantDocument + l.questions * SUPERMEMORY_RATES.perSearch);
    case "zep":
      return l.zepCredits;
    case "letta":
      return l.windows;
    case "cognee":
      // The context a recall returns is counted too, at the 9,000 tokens or so it was on 2026-12-30, though whether one that asks for the context alone is charged is not published.
      return Math.ceil(textTokens(l) * COGNEE_RATES.ingestMultiple * COGNEE_RATES.perToken + l.questions * 9_000 * COGNEE_RATES.perToken);
    case "hindsight":
      return Math.ceil(textTokens(l) * HINDSIGHT_RATES.perRetainToken + l.questions * HINDSIGHT_RECALL_TOKENS * HINDSIGHT_RATES.perRecallToken);
    case "hydradb":
      return Math.ceil(textTokens(l) * HYDRADB_RATES.perToken);
    case "memos":
      return 2 * (addsOf(l, MEMOS_BATCH) + l.questions);
    case "everos":
      return addsOf(l, EVEROS_BATCH) + l.sessions + l.questions;
    case "mem9":
      return addsOf(l, MEM9_BATCH) + l.questions;
    case "honcho":
      return Math.ceil(textTokens(l) * HONCHO_RATES.perToken);
  }
}

/** The adds a run makes: a session for most, six turns for Letta, 20 turns for mem9 and, for each speaker, MemOS. */
export const hostedAdds = (engine: HostedEngineId, l: RunLoad): number => (engine === "letta" ? l.windows : engine === "memos" ? 2 * addsOf(l, MEMOS_BATCH) : engine === "mem9" ? addsOf(l, MEM9_BATCH) : l.sessions);
/** The searches a run makes: one a question, or one for each speaker on MemOS. */
export const hostedSearches = (engine: HostedEngineId, l: RunLoad): number => (engine === "memos" ? 2 : 1) * l.questions;

/** Engines held to a count rather than dollars. */
const COUNTED: readonly HostedEngineId[] = ["zep", "letta", "memos", "everos", "mem9"];

/** The ceiling a run has: half again what it needs, and never under a small floor, so a retry does not end it. */
export function defaultCap(engine: HostedEngineId, l: RunLoad): number {
  const need = hostedUse(engine, l);
  const floor = COUNTED.includes(engine) ? 200 : 100_000;
  return Math.max(floor, Math.ceil(need * 1.5));
}

/** The most requests of any kind a run may send, polls and retries among them: far past a healthy run, so only one that loops meets it. */
export const requestCap = (engine: HostedEngineId, l: RunLoad): number => 2_000 + 150 * hostedAdds(engine, l) + 20 * hostedSearches(engine, l);
