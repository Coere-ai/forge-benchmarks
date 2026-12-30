import type { BenchEngine } from "./types.ts";
import type { HostedClient } from "./client.ts";
import { hostedNeed } from "./need.ts";
import { EMPTY_LOAD, type RunLoad } from "./shape.ts";
import { defaultCap, hostedUse } from "./rates.ts";
import { ENGINES } from "./makers.ts";
import type { BenchSession, HostedEngineId } from "./types.ts";

/**
 * A hosted maker's API as the runner's engine: the parts that are the same
 * for all of them (the start check, what is kept in the usage record, one
 * memory a conversation, retries of a failed search, and a clean up that
 * deletes everything the run made whatever happened), around the maker's
 * own calls (HostedOps), which its adapter holds.
 *
 * One memory a conversation (`scope`), as nearly every one of these makers'
 * own LoCoMo code keeps it (MemOS's keeps one a speaker, and so does its
 * run: `ops.scope`), and the text each session sends is the one Coere
 * Forge gets: `"<speaker>: <text>"` lines with a shared photo's caption.
 * The memories live on the maker's servers, so a run picked up after a
 * restart carries on from its next session.
 */

export interface HostedOps {
  /** "speaker" for a maker whose own LoCoMo code keeps a memory for each speaker; one a conversation when unset. */
  scope?: "speaker";
  /** One cheap read that proves the key, and anything the run needs in place (HydraDB's database). */
  check(): Promise<void>;
  /** Adds one session and follows it until it is searchable. */
  add(user: string, session: BenchSession, idempotency: string): Promise<{ adds: number; failed: number }>;
  /** A question's memories as `"<date>: <memory>"` lines and the search's milliseconds; null when it failed. */
  search(user: string, query: string): Promise<{ lines: string[]; ms: number } | null>;
  /** Waits for the maker's background work before a conversation's questions. */
  ready?(user: string): Promise<void>;
  /** Deletes one memory by its name; false when it is still there. */
  remove(user: string): Promise<boolean>;
  /** The names of every memory of this run on the account, an earlier process's among them. */
  mine(): Promise<string[]>;
  /** Numbers from the maker's own usage endpoint, when it documents one a key can read. */
  account?(): Promise<Record<string, number | string>>;
  /** Credit left in the run's unit, from `account`, or null when unknown. */
  left?(account: Record<string, number | string>): number | null;
}

const SEARCH_TRIES = 3;
const DELETE_TRIES = 4;

export function hostedEngine(provider: HostedEngineId, client: HostedClient, name: (userId: string) => string, ops: HostedOps): BenchEngine {
  const maker = ENGINES[provider].name;
  const touched = new Set<string>();

  const remove = async (user: string): Promise<boolean> => {
    for (let attempt = 0; attempt < DELETE_TRIES; attempt++) {
      if (attempt > 0) await client.sleep(3000 * attempt);
      if (await ops.remove(user).catch(() => false)) {
        client.usage.deletes += 1;
        touched.delete(user);
        delete client.hosted.refs[`${user}|made`];
        return true;
      }
    }
    return false;
  };

  return {
    durable: true,
    scope: ops.scope ?? "conversation",

    track: (usage) => client.track(usage),

    async start(plan) {
      const load: RunLoad = plan.load ?? { ...EMPTY_LOAD, questions: plan.searches };
      client.hold(client.hosted.used + defaultCap(provider, load), load);
      client.hosted.need = hostedNeed(provider, load).sentence;
      await ops.check();
      if (ops.account) {
        const account = await ops.account().catch(() => ({}));
        client.hosted.accountBefore ??= account;
        const left = ops.left?.(account) ?? null;
        const needs = hostedUse(provider, load);
        if (left !== null && left < needs) throw new Error(`${maker} has ${unitText(client.hosted.unit, left)} left; this run needs about ${unitText(client.hosted.unit, needs)}. Add credit, or run fewer --conversations.`);
      }
      client.log("hosted_started", { sessions: load.sessions, questions: load.questions, cap: client.hosted.cap });
    },

    async add(userId, session, idempotency) {
      const user = name(userId);
      touched.add(user);
      // Kept with the run's progress, so a later process deletes it even if the maker's list does not read.
      client.hosted.refs[`${user}|made`] = "1";
      return ops.add(user, session, idempotency);
    },

    async ready(userId) {
      if (!ops.ready) return;
      const from = client.now();
      await ops.ready(name(userId));
      client.hosted.readyMs.push(Math.round(client.now() - from));
    },

    async context(userId, query) {
      const user = name(userId);
      for (let attempt = 0; attempt < SEARCH_TRIES; attempt++) {
        if (attempt > 0) await client.sleep(1000 * attempt);
        client.usage.searches += 1;
        const r = await ops.search(user, query);
        if (!r) continue;
        client.usage.searchResults += r.lines.length;
        return { text: r.lines.join("\n"), memories: r.lines.length, ms: r.ms, lines: r.lines };
      }
      client.usage.searchesFailed += 1;
      return { text: "", memories: 0, ms: 0, lines: [] };
    },

    async forget(userId) {
      await remove(name(userId));
    },

    async cleanup() {
      // Nothing here throws: a refusal (the plan's limit among them) never stops the clean up.
      const listed = await ops.mine().catch(() => [] as string[]);
      let left = 0;
      const made = Object.keys(client.hosted.refs).filter((k) => k.endsWith("|made")).map((k) => k.slice(0, -"|made".length));
      for (const user of new Set([...listed, ...made, ...touched])) if (!(await remove(user))) left += 1;
      client.hosted.notDeleted = left;
      if (ops.account) client.hosted.accountAfter = await ops.account().catch(() => ({}));
      client.log("hosted_cleaned", { memories: listed.length, left });
    },
  };
}

const unitText = (unit: string, n: number): string => (unit === "usd" ? `$${(n / 1e6).toFixed(2)} of credit` : `${Math.round(n).toLocaleString("en-US")} ${unit === "calls" ? "adds and searches" : unit}`);

/** Follows background work with `look` until it answers, pausing longer each time (3 s to 10 s), at most `limitMs`. */
export async function follow(client: HostedClient, from: number, limitMs: number, look: () => Promise<"done" | "failed" | null>): Promise<"done" | "failed" | "timeout"> {
  let pause = 2000;
  for (;;) {
    await client.sleep(pause);
    client.usage.polls += 1;
    const end = await look();
    if (end) return end;
    if (client.now() - from > limitMs) return "timeout";
    pause = Math.min(10_000, pause * 1.3);
  }
}

