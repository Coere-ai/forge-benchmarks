import type { RunLoad } from "./shape.ts";
import { EVEROS_TURNS_PER_CELL, hostedAdds, hostedSearches, hostedUse } from "./rates.ts";
import { ENGINES } from "./makers.ts";
import type { HostedEngineId, HostedUsage } from "./types.ts";

/**
 * What a run needs of a hosted maker and what that costs on which plan, in
 * a sentence the run keeps
 * (run.json, engineUsage.hosted.need). The plans are each maker's own, read on
 * rates.ts RATES_CHECKED.
 */

export const HOSTED_UNIT: Readonly<Record<HostedEngineId, HostedUsage["unit"]>> = { supermemory: "usd", zep: "credits", letta: "passages", cognee: "usd", hindsight: "usd", hydradb: "usd", memos: "calls", everos: "calls", mem9: "calls", honcho: "usd" };

/** What a new or free account of each maker holds, in the run's unit, or as adds and searches for one that counts calls; null where the page gives no figure. */
export const FREE_ALLOWANCE: Readonly<Record<HostedEngineId, { amount: number | null; calls?: { adds: number; searches: number }; words: string; monthly: boolean }>> = {
  supermemory: { amount: 5_000_000, words: "the Free plan's $5 of credit a month", monthly: true },
  zep: { amount: 10_000, words: "the Free plan's 10,000 credits a month", monthly: true },
  letta: { amount: null, words: "the Free plan (up to 3 agents, one a conversation at a time)", monthly: true },
  cognee: { amount: 10_000_000, words: "the $10 of credit a new workspace starts with", monthly: false },
  hindsight: { amount: 5_000_000, words: "the $5 of credit a new account starts with", monthly: false },
  hydradb: { amount: null, words: "a new workspace's starter credit, whose size and daily limits are not published", monthly: false },
  memos: { amount: null, calls: { adds: 50_000, searches: 20_000 }, words: "the Free plan's 50,000 adds and 20,000 searches a month", monthly: true },
  everos: { amount: null, calls: { adds: 50_000, searches: 100_000 }, words: "the Free plan's 50,000 MemCells and 100,000 retrievals a month", monthly: true },
  mem9: { amount: null, calls: { adds: 13_000, searches: 1_300 }, words: "the Free plan's 13,000 adds and 1,300 retrievals a month", monthly: true },
  honcho: { amount: 5_000_000, words: "the $5 of credit a new account starts with", monthly: false },
};

/** What to pay when the free allowance does not cover the run. */
const PAID: Readonly<Record<HostedEngineId, string>> = {
  supermemory: "Pro at $19 a month includes $20",
  zep: "Flex at $125 a month includes 50,000 credits",
  letta: "Pro is $20 a month for 20 agents",
  cognee: "credit is bought from $5 up",
  hindsight: "add credit in its Billing page",
  hydradb: "Ship is $25 a month at least",
  memos: "ask MemOS for more quota from its dashboard",
  everos: "see the plans in the EverOS console",
  mem9: "Starter is $9 a month",
  honcho: "add credit in its Billing page",
};

export interface HostedNeed {
  adds: number;
  searches: number;
  /** In the run's unit. */
  use: number;
  unit: HostedUsage["unit"];
  /** Whether the free allowance covers it; null when the maker does not say how much that is. */
  free: boolean | null;
  sentence: string;
}

const n = (x: number) => Math.round(x).toLocaleString("en-US");
export const usd = (micros: number): string => (micros > 0 && micros < 10_000 ? "under $0.01" : `$${(micros / 1e6).toFixed(2)}`);
export const amountText = (unit: HostedUsage["unit"], x: number): string => (unit === "usd" ? usd(x) : `${n(x)} ${unit === "calls" ? "adds and searches" : unit}`);

export function hostedNeed(engine: HostedEngineId, load: RunLoad): HostedNeed {
  const unit = HOSTED_UNIT[engine];
  const use = hostedUse(engine, load);
  const adds = hostedAdds(engine, load);
  const allowance = FREE_ALLOWANCE[engine];
  const searches = hostedSearches(engine, load);
  const free = allowance.calls ? adds <= allowance.calls.adds && searches <= allowance.calls.searches : allowance.amount === null ? null : use <= allowance.amount;
  const what = `${n(adds)} adds and ${n(searches)} searches`;
  const maker = ENGINES[engine].name;
  const cost =
    engine === "letta"
      ? "Letta lists no charge for storing or searching passages, so $0"
      : unit === "usd"
        ? `${use < 10_000 ? "" : "about "}${usd(use)} at ${maker}'s list prices`
        : unit === "calls"
          ? engine === "everos"
            ? `about ${n(load.messages / EVEROS_TURNS_PER_CELL)} MemCells`
            : `${maker} charges by the plan, not by the call`
          : `about ${n(use)} credits`;
  const covered =
    free === null
      ? `That runs on ${allowance.words}${engine === "hydradb" ? "; if that runs out, Ship is $25 a month at least" : ""}.`
      : free
        ? `That fits ${allowance.words}, so $0 if none of it is used yet.`
        : `That is more than ${allowance.words}: ${PAID[engine]}.`;
  return { adds, searches, use, unit, free, sentence: `This run needs ${what}: ${cost}. ${covered}` };
}
