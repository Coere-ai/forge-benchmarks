import type { BenchEngine } from "./types.ts";
import { arr, hostedClient, memoryName, obj, ok, runPrefix, speakersOf, str, type HostedDeps } from "./client.ts";
import { follow, hostedEngine } from "./engine.ts";
import { HONCHO_RATES, tokensOf } from "./rates.ts";

/**
 * Honcho (Plastic Labs) as a benchmark engine, checked 2026-12-30:
 *
 * - REST API v3, https://api.honcho.dev (honcho.dev/docs), `Authorization:
 *   Bearer <HONCHO_API_KEY>`.
 * - The run builds memory as the maker's own benchmark does
 *   (github.com/plastic-labs/honcho, tests/bench/locomo.py): a workspace a
 *   conversation, both speakers as peers it reasons about, the whole chat
 *   in one session, each message with its session's date as `created_at`;
 *   then the queue is waited out, a dream (its consolidation) is started
 *   for each speaker, and the queue is waited out again (`ready`).
 * - Honcho reasons in the background and says so: messages are stored at
 *   once and what it makes of them comes later, so an add has no time to
 *   searchable of its own here; the wait before the questions is the
 *   figure (`readyMs`).
 * - Different from theirs: by default their benchmark has Honcho's own chat
 *   agent answer each question. Here every engine only finds memories and
 *   the same model answers, so a question reads both peers' context at its
 *   defaults: GET /peers/{id}/context with `search_query`, the
 *   representation and the peer card Honcho gives a prompt. This is not
 *   Honcho's own LoCoMo score.
 *
 * A workspace is deleted after its session, which Honcho deletes in the
 * background: until that is done it answers 409, and the delete is tried
 * again.
 */

export const HONCHO_BASE = "https://api.honcho.dev";
const SESSION = "chat";
const TRIES = 3;
/** The API's own most messages a request. */
const BATCH = 100;
/** The longest the queue is waited for before the questions go ahead anyway. */
const READY_MS = 60 * 60_000;

/** A speaker's name as a peer id (letters, digits, _ and -). */
export const peerId = (name: string): string => name.trim().replace(/[^A-Za-z0-9_-]+/g, "_") || "speaker";

/** What a peer's context says, a line each: the representation without its headings, then the peer card. */
export function honchoLines(name: string, context: Record<string, unknown> | null): string[] {
  const said = (str(context?.representation) ?? "")
    .split("\n")
    .map((x) => x.trim())
    .filter((x) => x && !x.startsWith("#"));
  const card = arr(context?.peer_card).filter((x): x is string => typeof x === "string" && !!x.trim());
  return [...said, ...card.map((x) => `About ${name}: ${x.trim()}`)];
}

export function honchoEngine(d: HostedDeps): BenchEngine {
  const c = hostedClient({ ...d, provider: "honcho", base: `${HONCHO_BASE}/v3/workspaces`, auth: { authorization: `Bearer ${d.apiKey}` }, unit: "usd", addUnit: "session" });
  const at = (name: string) => `/${encodeURIComponent(name)}`;
  const peersOf = (user: string): string[] => (c.hosted.refs[`${user}|peers`] ?? "").split("\n").filter(Boolean);

  /** The workspace, its peers and its one session; each call finds what is already there. */
  const ensure = async (user: string, names: readonly string[]): Promise<void> => {
    const have = peersOf(user);
    const all = [...new Set([...have, ...names])];
    if (have.length === all.length && have.length > 0) return;
    const steps: [string, unknown][] = [
      ["", { id: user }],
      ...all.map((n): [string, unknown] => [`${at(user)}/peers`, { id: peerId(n) }]),
      [`${at(user)}/sessions`, { id: SESSION, peers: Object.fromEntries(all.map((n) => [peerId(n), { observe_me: true, observe_others: false }])) }],
    ];
    for (const [path, body] of steps) {
      const r = await c.call("POST", path, "other", { body });
      if (!ok(r)) throw new Error(`Honcho did not make a workspace (HTTP ${r.status})${c.usage.lastError ? `: ${c.usage.lastError}` : ""}.`);
    }
    c.hosted.refs[`${user}|peers`] = all.join("\n");
  };

  /** Waits until nothing is pending or under way, twice running, as a dream just asked for takes a moment to show. */
  const settled = async (user: string): Promise<boolean> => {
    let quiet = 0;
    const end = await follow(c, c.now(), READY_MS, async () => {
      const r = await c.call("GET", `${at(user)}/queue/status`, "poll");
      if (!ok(r)) return null;
      const open = (Number(r.json?.pending_work_units) || 0) + (Number(r.json?.in_progress_work_units) || 0);
      const failed = Number(r.json?.failed_work_units) || 0;
      if (failed > 0) c.hosted.refs[`${user}|failed`] = String(failed);
      quiet = open === 0 ? quiet + 1 : 0;
      return quiet >= 2 ? "done" : null;
    });
    return end === "done";
  };

  return hostedEngine("honcho", c, (u) => memoryName(d.runTag, u), {
    async check() {
      const r = await c.call("POST", "/list?page=1&size=1", "other", { body: {} });
      if (!ok(r)) throw new Error(`Honcho did not answer (HTTP ${r.status}).`);
    },

    async add(user, session, idempotency) {
      const said = session.messages.filter((m) => m.content.trim());
      const who = speakersOf(session);
      await ensure(user, who.length ? who : ["speaker"]);
      const created_at = new Date(session.at).toISOString();
      const messages = said.map((m) => {
        const [, name, text] = /^([^:\n]{1,60}): ([\s\S]*)$/.exec(m.content.trim()) ?? [];
        return { peer_id: peerId(name ?? who[0] ?? "speaker"), content: text ?? m.content.trim(), created_at };
      });
      c.usage.addMessages += said.length;
      let failed = false;
      // How far a session got before a restart, so its first batches are not sent twice.
      const mark = `${user}|part`;
      const [doing, count] = (c.hosted.refs[mark] ?? "").split("#");
      for (let i = 0, batch = 1; i < messages.length && !failed; i += BATCH, batch++) {
        if (doing === idempotency && batch <= Number(count)) continue;
        const part = messages.slice(i, i + BATCH);
        const text = part.map((m) => m.content).join("\n");
        c.spend(Math.ceil(tokensOf(Buffer.byteLength(text)) * HONCHO_RATES.perToken));
        failed = true;
        for (let attempt = 0; attempt < TRIES && failed; attempt++) {
          if (attempt > 0) await c.sleep(2000 * attempt);
          const r = await c.call("POST", `${at(user)}/sessions/${SESSION}/messages`, "add", { body: { messages: part } });
          c.usage.addRequests += 1;
          if (!ok(r)) continue;
          failed = false;
          c.usage.addRequestMs.push(Math.round(r.ms));
          c.sent(text);
          c.hosted.refs[mark] = `${idempotency}#${batch}`;
        }
      }
      delete c.hosted.refs[`${user}|dreamt`];
      c.added(failed ? { ok: false, why: c.usage.lastError ?? "Honcho refused an add" } : { ok: true });
      return { adds: 1, failed: failed ? 1 : 0 };
    },

    async ready(user) {
      let done = await settled(user);
      if (!c.hosted.refs[`${user}|dreamt`]) {
        for (const name of peersOf(user)) {
          const r = await c.call("POST", `${at(user)}/schedule_dream`, "other", { body: { observer: peerId(name), observed: peerId(name), dream_type: "omni", session_id: SESSION } });
          if (!ok(r)) c.log("bench_honcho_no_dream", { status: r.status });
        }
        c.hosted.refs[`${user}|dreamt`] = "1";
        done = (await settled(user)) && done;
      }
      if (!done) c.log("bench_honcho_not_settled");
      const failed = Number(c.hosted.refs[`${user}|failed`]) || 0;
      if (failed > 0) {
        c.usage.eventsFailed += failed;
        delete c.hosted.refs[`${user}|failed`];
      }
    },

    async search(user, query) {
      const from = c.now();
      const names = peersOf(user);
      const found = await Promise.all(names.map((n) => c.call("GET", `${at(user)}/peers/${encodeURIComponent(peerId(n))}/context?search_query=${encodeURIComponent(query)}`, "search")));
      if (found.length === 0 || found.some((r) => !ok(r))) return null;
      // Both at once: the question waits for the slower, without what a rate limit made either wait.
      const ms = Math.max(...found.map((r) => r.ms));
      c.log("bench_honcho_search", { ms: Math.round(c.now() - from) });
      return { lines: found.flatMap((r, i) => honchoLines(names[i]!, r.json)), ms };
    },

    async remove(user) {
      const s = await c.call("DELETE", `${at(user)}/sessions/${SESSION}`, "other", { soft: true, tries: 3 });
      if (!ok(s) && s.status !== 404) return false;
      let gone = false;
      for (let i = 0; i < 10 && !gone; i++) {
        if (i > 0) await c.sleep(3000);
        const r = await c.call("DELETE", at(user), "other", { soft: true, tries: 3 });
        gone = ok(r) || r.status === 404;
        if (!gone && r.status !== 409) break;
      }
      if (gone) for (const k of ["peers", "part", "dreamt", "failed"]) delete c.hosted.refs[`${user}|${k}`];
      return gone;
    },

    async mine() {
      const out: string[] = [];
      for (let page = 1; page <= 20; page++) {
        const r = await c.call("POST", `/list?page=${page}&size=100`, "other", { soft: true, tries: 4, body: {} });
        const items = arr(r.json?.items);
        out.push(...items.map((x) => str(obj(x).id)).filter((x): x is string => !!x && x.startsWith(runPrefix(d.runTag))));
        if (items.length < 100) break;
      }
      return out;
    },
  });
}
