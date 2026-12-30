import assert from "node:assert/strict";

import type { HostedDeps, HostedFetch } from "../../src/engines/hosted/client.ts";
import { cogneeEngine } from "../../src/engines/hosted/cognee.ts";
import { everosEngine } from "../../src/engines/hosted/everos.ts";
import { hindsightEngine } from "../../src/engines/hosted/hindsight.ts";
import { honchoEngine } from "../../src/engines/hosted/honcho.ts";
import { hydradbEngine } from "../../src/engines/hosted/hydradb.ts";
import { lettaEngine } from "../../src/engines/hosted/letta.ts";
import { mem9Engine } from "../../src/engines/hosted/mem9.ts";
import { memosEngine } from "../../src/engines/hosted/memos.ts";
import { supermemoryEngine } from "../../src/engines/hosted/supermemory.ts";
import { zepEngine } from "../../src/engines/hosted/zep.ts";
import type { BenchEngine, HostedEngineId } from "../../src/engines/hosted/types.ts";

/** A fake of each hosted maker's API, by its published reference, with a fake clock. It refuses a request that carries the key anywhere but a header. */

export const KEY = "sk-live-VERYSECRETKEY-0123456789";
export const TAG = "abcd1234";
export const USER = "conv-26:a";
export const NAME = "bench-abcd1234-conv-26_a";
/** Someone else's memory on the same account, which no run may touch. */
export const OTHERS = ["production-user-1", "bench-zzzzzzzz-conv-1_a"];

export interface Sent {
  method: string;
  url: URL;
  path: string;
  body: Record<string, unknown>;
  form: FormData | null;
  headers: Record<string, string>;
}
export type Answer = { status: number; body: unknown; headers?: Record<string, string> };
export interface Fake {
  sent: Sent[];
  names: Set<string>;
  deps: HostedDeps;
  /** Answers the next `n` requests of a kind with this instead. */
  next(kind: "add" | "search" | "any", n: number, a: Answer): void;
  /** Background work ends failed, this many times. */
  failWork(n: number): void;
  time(): number;
}

/** One maker's API: `route` answers a request, `kind` says whether it is its add or its search. */
export function fake(route: (s: Sent, w: { names: Set<string>; memories: Map<string, string[]>; failed(): boolean }) => Answer, kindOf: (s: Sent) => "add" | "search" | "other"): Fake {
  let t = 1000;
  let failures = 0;
  const sent: Sent[] = [];
  const names = new Set(OTHERS);
  const memories = new Map<string, string[]>();
  const forced: { kind: string; n: number; a: Answer }[] = [];
  const doFetch: HostedFetch = async (raw, init) => {
    const url = new URL(raw);
    const form = init.body instanceof FormData ? init.body : null;
    const s: Sent = { method: init.method, url, path: url.pathname, body: typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {}, form, headers: init.headers };
    assert.equal(init.redirect, "error", "a redirect is never followed with the key");
    assert.ok(!raw.includes(KEY) && !(typeof init.body === "string" && init.body.includes(KEY)), "the key is only ever in a header");
    sent.push(s);
    const kind = kindOf(s);
    t += kind === "search" ? 100 : 40;
    const f = forced.find((x) => x.n > 0 && (x.kind === "any" || x.kind === kind));
    if (f) f.n -= 1;
    const a = f ? f.a : route(s, { names, memories, failed: () => failures > 0 && !!failures-- });
    return { status: a.status, headers: { get: (n: string) => a.headers?.[n.toLowerCase()] ?? null }, text: async () => (typeof a.body === "string" ? a.body : JSON.stringify(a.body)) };
  };
  return {
    sent,
    names,
    next: (kind, n, a) => void forced.push({ kind, n, a }),
    failWork: (n) => void (failures = n),
    time: () => t,
    deps: { apiKey: KEY, runTag: TAG, fetch: doFetch, now: () => t, sleep: async (ms) => void (t += ms) },
  };
}
export const yes = (body: unknown = {}): Answer => ({ status: 200, body });

export interface Maker {
  make(): Fake;
  engine(d: HostedDeps): BenchEngine;
  auth: [string, string];
  quota: Answer;
}

export const MAKERS: Record<HostedEngineId, Maker> = {
  supermemory: {
    auth: ["authorization", `Bearer ${KEY}`],
    quota: { status: 402, body: { error: "Search query limit reached", details: "You've run out of credits. Top up to continue." } },
    engine: supermemoryEngine,
    make: () =>
      fake(
        (s, w) => {
          const ns = /^\/ns\/([^/]+)/.exec(s.path)?.[1];
          if (s.path === "/v3/auth/billing") return yes({ plan: "free", credits: { balance: 4.5, label: "USD" }, billingEmail: "owner@example.com" });
          if (s.path === "/namespaces") return yes({ namespaces: [...w.names].filter((n) => n.includes(s.url.searchParams.get("q") ?? "")).map((namespace) => ({ namespace })) });
          if (s.method === "DELETE") return w.names.delete(ns!) ? yes({ status: "deleted" }) : { status: 404, body: {} };
          if (s.path.endsWith("/document")) {
            w.names.add(ns!);
            w.memories.set(ns!, [...(w.memories.get(ns!) ?? []), String(s.body.content)]);
            return yes({ id: s.body.id, status: "queued" });
          }
          if (s.path.includes("/document/")) return yes({ system: w.failed() ? { status: "failed", dreamingStatus: "dreaming" } : { status: "done", dreamingStatus: "done" } });
          return yes({ results: [{ memory: "Caroline went to a support group.", metadata: { sessionDate: "8 May" }, included: { related: { parents: [{ memory: "Caroline looked for a group.", metadata: {} }], children: [], siblings: [] } } }, { chunk: "Caroline: It helped a lot.", metadata: { sessionDate: "8 May" } }] });
        },
        (s) => (s.method === "POST" && s.path.endsWith("/document") ? "add" : s.path.endsWith("/search") ? "search" : "other"),
      ),
  },
  zep: {
    auth: ["authorization", `Api-Key ${KEY}`],
    quota: { status: 403, body: { error: { code: "permission_denied", message: "The batch needs 420 episode credits and 12 remain." } } },
    engine: zepEngine,
    make: () =>
      fake(
        (s, w) => {
          const graph = /\/graphs\/g:([^/]+)/.exec(decodeURIComponent(s.path))?.[1];
          if (s.path.endsWith("/project")) return yes({ uuid: "p" });
          if (s.path.endsWith("/graphs/list")) return yes({ items: [...w.names].filter((n) => n.includes(String(s.body.search ?? ""))).map((name) => ({ name, uuid: `g:${name}` })) });
          // As the real one: a key that is not a UUIDv4 is refused.
          const once = s.headers["idempotency-key"];
          if (once && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(once)) return { status: 400, body: { message: "Idempotency-Key must be a UUIDv4" } };
          if (s.method === "POST" && s.path.endsWith("/graphs")) {
            w.names.add(String(s.body.name));
            return { status: 201, body: { uuid: `g:${String(s.body.name)}` } };
          }
          if (s.method === "DELETE") return w.names.delete(graph!) ? { status: 202, body: { task: {} } } : { status: 404, body: {} };
          if (s.path.endsWith("/batches")) return { status: 201, body: { uuid: `b${s.headers["idempotency-key"]}` } };
          if (s.path.endsWith("/items")) return yes({ items: [], rejected_items: [] });
          if (s.path.endsWith("/process")) return { status: 202, body: {} };
          if (s.path.includes("/batches/")) return yes(w.failed() ? { status: "failed", progress: { failed_items: 3 } } : { status: "succeeded", progress: { failed_items: 0 } });
          if (s.path.endsWith("/search/edges")) return yes({ items: [{ fact: "Caroline attended a support group", valid_at: "2023-05-07T00:00:00Z" }] });
          if (s.path.endsWith("/search/nodes")) return yes({ items: [{ name: "Caroline", summary: "A friend of Melanie." }] });
          return yes({});
        },
        (s) => (s.path.endsWith("/process") ? "add" : s.path.includes("/search/") ? "search" : "other"),
      ),
  },
  letta: {
    auth: ["authorization", `Bearer ${KEY}`],
    quota: { status: 402, body: { error: "Not enough credits" } },
    engine: lettaEngine,
    make: () =>
      fake(
        (s, w) => {
          const agent = /\/v1\/agents\/a:([^/]+)/.exec(decodeURIComponent(s.path))?.[1];
          if (s.method === "GET") return yes([...w.names].filter((n) => (s.url.searchParams.get("name") ? n === s.url.searchParams.get("name") : true)).map((name) => ({ name, id: `a:${name}` })));
          if (s.path === "/v1/agents") {
            if (!s.body.model) return { status: 400, body: { detail: "Must specify either model or llm_config in request" } };
            w.names.add(String(s.body.name));
            return yes({ id: `a:${String(s.body.name)}` });
          }
          if (s.method === "DELETE") return w.names.delete(agent!) ? yes({}) : { status: 404, body: {} };
          if (s.path.endsWith("/archival-memory")) return w.failed() ? { status: 422, body: { detail: "text too long" } } : yes([{ id: "passage-1" }]);
          return yes({ status: "success", func_return: JSON.stringify([{ timestamp: "2023-05-08", content: "Date: 8 May\nCaroline: I went to a support group." }]) });
        },
        (s) => (s.path.endsWith("/archival-memory") ? "add" : s.path.endsWith("/run") ? "search" : "other"),
      ),
  },
  cognee: {
    auth: ["x-api-key", KEY],
    quota: { status: 402, body: { detail: "LLM budget exhausted [LLMPaymentRequiredError]" } },
    engine: (d) => cogneeEngine({ ...d, base: "https://acme.aws.cognee.ai" }),
    make: () =>
      fake(
        (s, w) => {
          if (s.path === "/api/v1/datasets") return { status: 307, body: {} };
          if (s.path === "/api/v1/datasets/") return yes([...w.names].map((name) => ({ id: `d:${name}`, name })));
          if (s.path === "/api/v1/remember") {
            w.names.add(String(s.form!.get("datasetName")));
            return w.failed() ? { status: 409, body: { detail: "The remember run failed" } } : yes({ status: "completed", items_processed: 1 });
          }
          if (s.path === "/api/v1/forget") return w.names.delete(String(s.body.datasetId).slice(2)) ? yes({ status: "success" }) : { status: 404, body: {} };
          return yes([{ source: "graph", kind: "x", search_type: "HYBRID_COMPLETION", text: "The question is: `q`\nAnswer using this sectioned context. Keep the answer brief.\nContext:\n`Caroline went to a support group.`" }]);
        },
        (s) => (s.path.endsWith("/remember") ? "add" : s.path.endsWith("/recall") ? "search" : "other"),
      ),
  },
  hindsight: {
    auth: ["authorization", `Bearer ${KEY}`],
    quota: { status: 402, body: { detail: "Insufficient credits" } },
    engine: hindsightEngine,
    make: () =>
      fake(
        (s, w) => {
          const bank = /\/banks\/([^/]+)/.exec(s.path)?.[1];
          if (s.path === "/v1/default/banks") return yes({ banks: [...w.names].filter((n) => n.includes(s.url.searchParams.get("q") ?? "")).map((bank_id) => ({ bank_id })), total: 1 });
          if (s.method === "PUT") return void w.names.add(bank!), yes({ bank_id: bank });
          if (s.method === "DELETE") return w.names.delete(bank!) ? yes({ success: true }) : { status: 404, body: {} };
          if (s.path.endsWith("/memories")) return yes({ success: true, async: true, operation_id: s.body.operation_id });
          if (s.path.endsWith("/operations")) return yes({ total: 0, operations: [] });
          if (s.path.includes("/operations/")) return yes(w.failed() ? { status: "failed", error_message: `model error with ${KEY}` } : { status: "completed" });
          return yes({ results: [{ id: "1", text: "Caroline went to a support group", occurred_start: "2023-05-07", context: "" }] });
        },
        (s) => (s.method === "POST" && s.path.endsWith("/memories") ? "add" : s.path.endsWith("/recall") ? "search" : "other"),
      ),
  },
  hydradb: {
    auth: ["authorization", `Bearer ${KEY}`],
    quota: { status: 402, body: { success: false, error: { code: "DAILY_LIMIT", message: "This workspace has used today's starter-credit allowance for this call." } } },
    engine: hydradbEngine,
    make: () => {
      const databases = new Set<string>();
      return fake(
        (s, w) => {
          const data = (d: unknown): Answer => yes({ success: true, data: d, error: null });
          if (s.path === "/databases" && s.method === "GET") return data({ databases: [...databases] });
          if (s.path === "/databases") return databases.add(String(s.body.database)), data({ status: "accepted" });
          if (s.path === "/databases/status") return data({ infra: { ready_for_ingestion: true } });
          if (s.path === "/databases/collections" && s.method === "GET") return data({ collections: [...w.names] });
          if (s.path === "/databases/collections") return w.names.delete(s.url.searchParams.get("collection")!) ? data({ status: "deletion_scheduled" }) : { status: 404, body: {} };
          if (s.path === "/context/ingest") {
            w.names.add(String(s.body.collection));
            return { status: 202, body: { success: true, data: { results: [{ id: "x", status: "queued", error: null }] } } };
          }
          if (s.path === "/context/status") return data({ statuses: [w.failed() ? { id: "x", indexing_status: "errored", error_code: "PARSE", error_message: "could not parse" } : { id: "x", indexing_status: "completed" }] });
          return data({ chunks: [{ chunk_content: "Caroline: I went to a support group.", source_title: "Chat on 8 May" }], graph_context: { query_paths: [{ combined_context: "Caroline attended a support group." }] } });
        },
        (s) => (s.path === "/context/ingest" ? "add" : s.path === "/query" ? "search" : "other"),
      );
    },
  },
  memos: {
    auth: ["authorization", `Token ${KEY}`],
    // MemOS says it in the body of a 200.
    quota: yes({ code: 40304, message: "The total API call quota is used up" }),
    engine: memosEngine,
    make: () => {
      const held = new Map<string, string[]>();
      return fake(
        (s, w) => {
          const user = String(s.body.user_id);
          if (s.path.endsWith("/get/memory")) return w.names.has(user) ? yes({ code: 0, message: "ok", data: { memory_detail_list: (held.get(user) ?? []).slice(0, 50).map((id) => ({ id, memory_value: "x" })), preference_detail_list: [] } }) : yes({ code: 40308, message: "User for deletion does not exist" });
          if (s.path.endsWith("/add/message")) {
            if (w.failed()) return yes({ code: 50002, message: "Operation failed" });
            w.names.add(user);
            held.set(user, [...(held.get(user) ?? []), ...(s.body.messages as unknown[]).map((_, i) => `${user}/${held.get(user)?.length ?? 0}-${i}`)]);
            return yes({ code: 0, message: "ok", data: { success: true, status: "completed" } });
          }
          if (s.path.endsWith("/delete/memory")) {
            for (const id of s.body.memory_ids as string[]) {
              const owner = id.split("/")[0]!;
              const rest = (held.get(owner) ?? []).filter((x) => x !== id);
              held.set(owner, rest);
              if (rest.length === 0) w.names.delete(owner);
            }
            return yes({ code: 0, message: "ok", data: { success: true } });
          }
          return yes({ code: 0, message: "ok", data: { memory_detail_list: [{ id: "1", memory_value: "On 8 May Caroline went to a support group." }], preference_detail_list: [{ preference: "Caroline likes being heard.", preference_type: "implicit_preference" }] } });
        },
        (s) => (s.path.endsWith("/add/message") ? "add" : s.path.endsWith("/search/memory") ? "search" : "other"),
      );
    },
  },
  everos: {
    auth: ["authorization", `Bearer ${KEY}`],
    quota: { status: 429, body: { error: { code: "quota_exceeded", message: "Your monthly MemCell quota is used up. Upgrade your plan." } } },
    engine: everosEngine,
    make: () => {
      const flushed = new Set<string>();
      const owner = new Map<string, string>();
      return fake(
        (s, w) => {
          const data = (d: unknown): Answer => yes({ request_id: "r", data: d });
          if (s.path.endsWith("/add")) {
            if (w.failed()) return { status: 422, body: { error: { message: "extraction failed" } } };
            const m = s.body.messages as { sender_id: string }[];
            w.names.add(m[0]!.sender_id);
            owner.set(String(s.body.session_id), m[0]!.sender_id);
            return data({ message_count: m.length, status: "accumulated" });
          }
          if (s.path.endsWith("/flush")) return flushed.add(String(s.body.session_id)), data({ status: "extracted" });
          if (s.path.endsWith("/get")) {
            const id = String((s.body.filters as { session_id?: string } | undefined)?.session_id ?? "");
            return data(flushed.has(id) && owner.get(id) === s.body.user_id ? { episodes: [{ episode: "x" }], total_count: 1, count: 1 } : { episodes: [], total_count: 0, count: 0 });
          }
          if (s.path.endsWith("/delete")) {
            if (s.body.user_id) return w.names.delete(String(s.body.user_id)) ? data({ deleted: 1 }) : { status: 404, body: { error: { code: "not_found" } } };
            return flushed.delete(String(s.body.session_id)) ? data({ deleted: 1 }) : { status: 404, body: {} };
          }
          return data({ episodes: [{ timestamp: "2023-05-08T13:56:00Z", subject: "Support group", episode: "Caroline told Melanie about a support group.", summary: "s" }] });
        },
        (s) => (s.path.endsWith("/add") ? "add" : s.path.endsWith("/search") ? "search" : "other"),
      );
    },
  },
  mem9: {
    auth: ["x-api-key", KEY],
    quota: { status: 429, body: { error: "quota exhausted for memory write requests" } },
    engine: mem9Engine,
    make: () => {
      const rows: { id: string; appId: string; content: string }[] = OTHERS.map((appId, i) => ({ id: `o${i}`, appId, content: "someone else's" }));
      return fake(
        (s, w) => {
          const app = s.url.searchParams.get("appId");
          if (s.path.endsWith("/batch-delete")) {
            for (const id of s.body.ids as string[]) rows.splice(rows.findIndex((r) => r.id === id), 1);
            w.names.clear();
            for (const r of rows) w.names.add(r.appId);
            return yes({ deleted: (s.body.ids as string[]).length });
          }
          if (s.method === "POST") {
            if (w.failed()) return { status: 400, body: { error: "i/o timeout" } };
            w.names.add(String(s.body.appId));
            rows.push({ id: `m${rows.length}-${String(s.body.appId)}`, appId: String(s.body.appId), content: "Caroline went to a support group on 8 May 2023" });
            return yes({ status: "ok", memories_changed: 1 });
          }
          return yes({ memories: rows.filter((r) => r.appId === app).map((r) => ({ ...r, created_at: "2026-12-30T00:00:00Z" })), total: 1, limit: 10, offset: 0 });
        },
        (s) => (s.method === "POST" && s.path.endsWith("/memories") ? "add" : s.url.searchParams.has("q") ? "search" : "other"),
      );
    },
  },
  honcho: {
    auth: ["authorization", `Bearer ${KEY}`],
    quota: { status: 402, body: { detail: "Your credit balance is used up" } },
    engine: honchoEngine,
    make: () => {
      const sessions = new Set<string>();
      let busy = 0;
      return fake(
        (s, w) => {
          const ws = /^\/v3\/workspaces\/([^/]+)/.exec(s.path)?.[1] ?? "";
          if (s.path === "/v3/workspaces/list") return yes({ items: [...w.names].map((id) => ({ id })), total: w.names.size, page: 1, size: 100, pages: 1 });
          if (s.path === "/v3/workspaces") return w.names.add(String(s.body.id)), yes({ id: s.body.id });
          if (s.method === "DELETE" && s.path.includes("/sessions/")) return (busy = 1), sessions.delete(ws) ? { status: 202, body: { status: "accepted" } } : { status: 404, body: {} };
          if (s.method === "DELETE") return busy-- > 0 ? { status: 409, body: { detail: "The workspace still has active sessions" } } : w.names.delete(ws) ? { status: 202, body: {} } : { status: 404, body: {} };
          if (s.path.endsWith("/sessions")) return sessions.add(ws), yes({ id: s.body.id });
          if (s.path.endsWith("/messages")) return w.failed() ? { status: 422, body: { detail: "could not be read" } } : { status: 201, body: (s.body.messages as unknown[]).map((_, i) => ({ id: `m${i}`, receipt_id: "r" })) };
          if (s.path.endsWith("/schedule_dream")) return (busy = 2), { status: 204, body: "" };
          if (s.path.endsWith("/queue/status")) return yes({ total_work_units: 3, completed_work_units: 3, in_progress_work_units: 0, pending_work_units: Math.max(0, busy--) });
          if (s.path.endsWith("/context")) return yes({ peer_id: "p", target_id: "p", representation: "## Explicit Observations\n\n[2023-05-08 13:56:00] Caroline went to a support group.\n", peer_card: ["Name: Caroline"] });
          return yes({ id: s.body.id });
        },
        (s) => (s.path.endsWith("/messages") ? "add" : s.path.endsWith("/context") ? "search" : "other"),
      );
    },
  },
};
