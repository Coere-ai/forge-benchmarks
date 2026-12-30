import type { Engine, Session } from "../../types.ts";
import type { HostedDeps } from "./client.ts";
import { cogneeEngine } from "./cognee.ts";
import { cogneeBase } from "./cognee-base.ts";
import { everosEngine } from "./everos.ts";
import { hindsightEngine } from "./hindsight.ts";
import { honchoEngine } from "./honcho.ts";
import { hydraDatabase, hydradbEngine } from "./hydradb.ts";
import { lettaEngine } from "./letta.ts";
import { ENGINES } from "./makers.ts";
import { mem9Engine } from "./mem9.ts";
import { memosEngine } from "./memos.ts";
import { addLoads, EMPTY_LOAD, sessionLoad } from "./shape.ts";
import { supermemoryEngine } from "./supermemory.ts";
import { emptyPlatformUsage, HOSTED_IDS, type BenchEngine, type BenchSession, type HostedEngineId, type PlatformUsage } from "./types.ts";
import { zepEngine } from "./zep.ts";

/**
 * A hosted maker as the runner's engine. Its key and settings are read from
 * the environment here and handed to its adapter alone, which sends the key
 * in the maker's own auth header to the maker's own host. The adapters are
 * the ones Coere's harness runs, with the same calls and settings.
 */

type Env = Readonly<Record<string, string | undefined>>;

export const isHosted = (s: string): s is HostedEngineId => (HOSTED_IDS as readonly string[]).includes(s);

/** What is missing before a run can start, in a sentence; null when nothing is. */
export function missingEnv(id: HostedEngineId, env: Env = process.env): string | null {
  const { name, keys, keyPage } = ENGINES[id];
  const missing = keys.filter((k) => !env[k]?.trim());
  if (missing.length) return `${name} needs ${missing.join(" and ")} in the environment. Get it at ${keyPage}`;
  if (id === "cognee" && !cogneeBase(env.COGNEE_BASE_URL)) return "COGNEE_BASE_URL must be your workspace's https address on cognee.ai, such as https://your-tenant.aws.cognee.ai";
  return null;
}

function adapter(id: HostedEngineId, d: HostedDeps, env: Env): BenchEngine {
  switch (id) {
    case "supermemory":
      return supermemoryEngine(d);
    case "zep":
      return zepEngine(d);
    case "letta":
      return lettaEngine(d);
    case "cognee":
      return cogneeEngine({ ...d, base: cogneeBase(env.COGNEE_BASE_URL)! });
    case "hindsight":
      return hindsightEngine(d);
    case "hydradb":
      return hydradbEngine({ ...d, database: hydraDatabase(env.HYDRADB_DATABASE) });
    case "memos":
      return memosEngine(d);
    case "everos":
      return everosEngine(d);
    case "mem9":
      return mem9Engine(d);
    case "honcho":
      return honchoEngine(d);
  }
}

const asBench = (s: Session): BenchSession => ({ at: s.at, messages: s.messages, mem0: { timestamp: s.date } });

/** `saved` is the usage record of the run being resumed: it holds the maker's ids for what the run made. */
export function hostedMaker(id: HostedEngineId, o: { runTag: string; saved?: unknown; env?: Env } & Pick<HostedDeps, "fetch" | "now" | "sleep" | "log">): Engine {
  const env = o.env ?? process.env;
  const missing = missingEnv(id, env);
  if (missing) throw new Error(missing);
  const e = adapter(id, { apiKey: env[ENGINES[id].keys[0]!]!.trim(), runTag: o.runTag, fetch: o.fetch, now: o.now, sleep: o.sleep, log: o.log }, env);
  const usage: PlatformUsage = { ...emptyPlatformUsage(), ...(o.saved as Partial<PlatformUsage> | undefined) };
  e.track(usage);
  return {
    name: `${ENGINES[id].name} (${ENGINES[id].api})`,
    durable: true,
    scope: e.scope,
    usage: () => ({ ...usage }),
    state: () => usage,
    async start(plan) {
      const load = (plan.sessions ?? []).map((s) => sessionLoad(asBench(s))).reduce(addLoads, EMPTY_LOAD);
      await e.start({ searches: plan.searches, load: { ...load, conversations: plan.conversations ?? 0, questions: plan.questions ?? plan.searches } });
      if (usage.hosted?.need) console.log(usage.hosted.need);
    },
    add: (user, session, idempotency) => e.add(user, asBench(session), idempotency),
    ready: (user) => e.ready(user),
    context: (user, query) => e.context(user, query),
    forget: (user) => e.forget(user),
    cleanup: () => e.cleanup(),
  };
}
