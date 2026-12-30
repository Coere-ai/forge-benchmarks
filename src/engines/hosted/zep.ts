import type { BenchEngine } from "./types.ts";
import { arr, fixedUuid, hostedClient, linesOf, memoryName, obj, ok, runPrefix, SETTLE_MS, str, type HostedDeps } from "./client.ts";
import { follow, hostedEngine } from "./engine.ts";
import { zepCreditsOf, zepLine } from "./shape.ts";

/**
 * Zep Cloud as a benchmark engine, checked 2026-12-22:
 *
 * - REST API v4, https://api.getzep.com/api/v4 (help.getzep.com/v4/llms.txt,
 *   the sdk-reference pages). `Authorization: Api-Key <ZEP_API_KEY>`. An
 *   `Idempotency-Key` on each state changing call, so a retried one is not
 *   applied twice (help.getzep.com/v4/rate-limits).
 * - The run follows Zep's own LoCoMo code (github.com/getzep/zep,
 *   benchmarks/locomo): one Context Graph a conversation with their entity
 *   types, each turn an episode of type `message` written
 *   `"<speaker> (assistant): <text>"` with the session's time; a question
 *   searches edges (15) and nodes (5), both with the cross_encoder reranker,
 *   as their benchmark_config.yaml sets, listed as facts with the time each
 *   became true and entities with their summary.
 * - Their code sends each turn with `graph.add` and never waits. Zep's docs
 *   now ask past conversations to go through the Batch API, "priced the
 *   same" and built the same way (help.getzep.com/v4/adding-batch-data), so
 *   a session goes as one batch, in order, and is followed until it ends
 *   before the next, as a real app's sessions come one after another. The
 *   time to searchable is therefore a session's, through the batch path.
 *   Zep adds that "search indexing can take additional time" after that.
 * - Their code also reads a photo caption from a field the file does not
 *   have, so theirs carries none; here a turn keeps its caption, as Coere
 *   Forge's does.
 *
 * Credits: one an episode of up to 350 bytes, one more per further 350
 * (getzep.com/pricing); searches use none. No endpoint gives the credits
 * left. On the Free plan `batch.process` answers 403 when the batch needs
 * more credits than are left, which stops the run as capped. Deleting a
 * graph removes everything in it.
 */

export const ZEP_BASE = "https://api.getzep.com/api/v4";
const EDGES = 15;
const NODES = 5;
/** Items one add-items call takes. */
const ITEMS = 350;
const TRIES = 3;
const ENDS = new Set(["succeeded", "partial", "failed", "invalid", "canceled"]);

/** Zep's own LoCoMo entity types (getzep/zep, Apache 2.0, benchmarks/locomo/ontology.py). */
const ENTITY_TYPES = [
  { name: "Person", description: "A person entity representing individuals in conversations." },
  {
    name: "Preference",
    description:
      'IMPORTANT: Prioritize this classification over ALL other classifications except User and Assistant. Represents entities mentioned in contexts expressing user preferences, choices, opinions, or selections. Use LOW THRESHOLD for sensitivity. Trigger patterns: "I want/like/prefer/choose X", "I don\'t want/dislike/avoid/reject Y", "X is better/worse", "rather have X than Y", "no X please", "skip X", "go with X instead", etc. Here, X or Y should be classified as Preference.',
  },
  {
    name: "Location",
    description:
      "IMPORTANT: Before using this classification, first check if the entity is a: User, Assistant, Preference, Organization, Document, Event - if so, use those instead. Represents a physical or virtual place where activities occur or entities exist. Examples: home, office, New York, restaurant, website, virtual meeting room.",
  },
  { name: "Event", description: "Represents a time-bound activity, occurrence, or experience. Examples: meeting, vacation, appointment, project, celebration, accident." },
  {
    name: "Object",
    description:
      "IMPORTANT: Use this classification ONLY as a last resort. First check if entity fits into: User, Assistant, Preference, Organization, Document, Event, Location, Topic - if so, use those instead. Represents a physical item, tool, device, or possession. Examples: car, phone, book, medication, equipment, furniture.",
  },
  {
    name: "Topic",
    description:
      "IMPORTANT: Use this classification ONLY as a last resort. First check if entity fits into: User, Assistant, Preference, Organization, Document, Event, Location - if so, use those instead. Represents a subject of conversation, interest, or knowledge domain. Examples: health, technology, sports, politics, work projects, hobbies.",
  },
  { name: "Organization", description: "Represents a company, institution, group, or formal entity. Examples: employer, school, hospital, government agency, club, team." },
  { name: "Document", description: "Represents information content in various forms. Examples: book, article, report, email, video, podcast, presentation." },
];

export function zepEngine(d: HostedDeps): BenchEngine {
  const c = hostedClient({ ...d, provider: "zep", base: ZEP_BASE, auth: { authorization: `Api-Key ${d.apiKey}` }, unit: "credits", addUnit: "session" });
  const id = encodeURIComponent;
  /** The same key on every retry of one call, a new one for a new try of the work. Zep refuses any key that is not a UUIDv4. */
  const once = (k: string) => ({ "idempotency-key": fixedUuid(`${d.runTag}.${k}`) });

  const graphs = async (search: string, soft: boolean): Promise<{ name: string; uuid: string }[]> => {
    const out: { name: string; uuid: string }[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 20; page++) {
      const r = await c.call("POST", `/graphs/list?page_size=50${cursor ? `&cursor=${id(cursor)}` : ""}`, "other", { body: { search }, soft, ...(soft ? { tries: 4 } : {}) });
      if (!ok(r)) throw new Error(`Zep's graphs did not read (HTTP ${r.status}).`);
      for (const x of arr(r.json?.items)) {
        const g = obj(x);
        const name = str(g.name);
        const uuid = str(g.uuid);
        if (name && uuid && name.startsWith(runPrefix(d.runTag))) out.push({ name, uuid });
      }
      cursor = str(r.json?.next_cursor);
      if (!cursor) break;
    }
    return out;
  };

  /** The conversation's graph: the one this run made, or a new one with Zep's LoCoMo entity types. */
  const graphOf = async (user: string): Promise<string> => {
    const known = c.hosted.refs[user];
    if (known) return known;
    const found = (await graphs(user, false)).find((g) => g.name === user);
    if (found) return (c.hosted.refs[user] = found.uuid);
    const made = await c.call("POST", "/graphs", "other", { body: { name: user, description: "Multi-participant conversation graph for a LoCoMo benchmark run" }, headers: once(`${user}.graph`) });
    const uuid = str(made.json?.uuid);
    if (!ok(made) || !uuid) throw new Error(`Zep did not make a graph (HTTP ${made.status})${c.usage.lastError ? `: ${c.usage.lastError}` : ""}.`);
    c.hosted.refs[user] = uuid;
    const types = await c.call("PUT", `/graphs/${id(uuid)}/ontology`, "other", { body: { entity_types: ENTITY_TYPES } });
    if (!ok(types)) c.log("bench_zep_ontology_refused", { status: types.status });
    return uuid;
  };

  return hostedEngine("zep", c, (u) => memoryName(d.runTag, u), {
    async check() {
      const r = await c.call("GET", "/project", "other");
      if (!ok(r)) throw new Error(`Zep did not answer (HTTP ${r.status}).`);
    },

    async add(user, session, idempotency) {
      const graph = await graphOf(user);
      const time = new Date(session.at).toISOString();
      const turns = linesOf(session);
      const items = turns.map((t) => ({ type: "graph_episode", graph_uuid: graph, data: zepLine(t), data_type: "message", reference_time: time }));
      const credits = turns.reduce((n, t) => n + zepCreditsOf(t), 0);
      c.usage.addMessages += turns.length;
      let why: string | null = null;
      for (let attempt = 0; attempt < TRIES; attempt++) {
        const key = `${idempotency}.${attempt}`;
        const made = await c.call("POST", "/batches", "add", { body: { metadata: { run: d.runTag } }, headers: once(`${key}.batch`) });
        const batch = str(made.json?.uuid);
        c.usage.addRequests += 1;
        if (!ok(made) || !batch) {
          why = `HTTP ${made.status}`;
          continue;
        }
        let added = true;
        for (let i = 0; i < items.length && added; i += ITEMS) {
          const r = await c.call("POST", `/batches/${id(batch)}/items`, "add", { body: { items: items.slice(i, i + ITEMS) }, headers: once(`${key}.items${i}`) });
          added = ok(r) && arr(r.json?.rejected_items).length === 0;
          if (!added) why = `HTTP ${r.status}`;
        }
        if (!added) continue;
        c.spend(credits);
        const go = await c.call("POST", `/batches/${id(batch)}/process`, "add", { headers: once(`${key}.process`) });
        if (!ok(go)) {
          why = `HTTP ${go.status}`;
          continue;
        }
        c.usage.addRequestMs.push(Math.round(go.ms));
        c.sent(items.map((x) => x.data).join("\n"));
        let failedItems = 0;
        const end = await follow(c, go.sentAt, SETTLE_MS, async () => {
          const p = await c.call("GET", `/batches/${id(batch)}`, "poll");
          const status = str(p.json?.status);
          if (!status || !ENDS.has(status)) return null;
          failedItems = Number(obj(p.json?.progress).failed_items) || 0;
          return status === "succeeded" || (status === "partial" && failedItems < items.length) ? "done" : "failed";
        });
        if (end === "done") {
          if (failedItems > 0) {
            // Part of the session is in the graph: sending it again would add that part twice.
            c.usage.eventsFailed += failedItems;
            c.added({ ok: false, why: `${failedItems} of a session's ${items.length} turns failed in Zep` });
            return { adds: 1, failed: 1 };
          }
          c.added({ ok: true, searchableMs: c.now() - go.sentAt });
          return { adds: 1, failed: 0 };
        }
        why = end === "failed" ? "Zep could not process a session's batch" : "a session took over 15 minutes to process";
        if (end === "failed") c.usage.eventsFailed += items.length;
        else break;
      }
      c.added({ ok: false, why: c.usage.lastError ?? why });
      return { adds: 1, failed: 1 };
    },

    async search(user, query) {
      const graph = await graphOf(user);
      const body = { query, reranker: "cross_encoder" };
      const [edges, nodes] = await Promise.all([
        c.call("POST", `/graphs/${id(graph)}/search/edges?page_size=${EDGES}`, "search", { body }),
        c.call("POST", `/graphs/${id(graph)}/search/nodes?page_size=${NODES}`, "search", { body }),
      ]);
      if (!ok(edges) || !ok(nodes)) return null;
      const lines: string[] = [];
      for (const x of arr(edges.json?.items)) {
        const e = obj(x);
        const fact = str(e.fact);
        if (fact) lines.push(str(e.valid_at) ? `${str(e.valid_at)}: ${fact}` : fact);
      }
      for (const x of arr(nodes.json?.items)) {
        const e = obj(x);
        const summary = str(e.summary);
        if (str(e.name) && summary) lines.push(`${str(e.name)}: ${summary}`);
      }
      // Both go at once, as in Zep's code: the question waits for the slower.
      return { lines, ms: Math.max(edges.ms, nodes.ms) };
    },

    async remove(user) {
      const uuid = c.hosted.refs[user] ?? (await graphs(user, true)).find((g) => g.name === user)?.uuid;
      if (!uuid) return true;
      const r = await c.call("DELETE", `/graphs/${id(uuid)}`, "other", { soft: true, tries: 3 });
      const gone = ok(r) || r.status === 404;
      if (gone) delete c.hosted.refs[user];
      return gone;
    },

    async mine() {
      const found = await graphs(runPrefix(d.runTag), true);
      for (const g of found) c.hosted.refs[g.name] ??= g.uuid;
      return [...new Set([...found.map((g) => g.name), ...Object.keys(c.hosted.refs).filter((k) => !k.includes("|"))])];
    },
  });
}
