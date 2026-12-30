import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import type { ContextBlock, Engine } from "../types.ts";
import { openMeter, type Meter, type ModelUse } from "./openai-meter.ts";

/**
 * LangMem and Graphiti: Python libraries with no hosted service, so each
 * runs on this machine in a helper process (python/langmem_memory.py,
 * python/graphiti_memory.py) that `uv` starts with the versions its lock
 * file pins. The helper's header says how the library is set up and why.
 *
 * One JSON line in, one out. The memories live in the helper alone, so a
 * resumed run adds an unfinished conversation again, and they are gone when
 * the process ends. A search's milliseconds are taken inside the helper
 * around the library's own call, so they hold its embedding request and no
 * more, like Mem0 open source's here.
 */

export const PYTHON_SYSTEMS = {
  langmem: { name: "LangMem 0.0.30 (open source)", script: "langmem_memory.py", scope: "speaker" },
  graphiti: { name: "Graphiti 1.0.1 (open source, by Zep)", script: "graphiti_memory.py", scope: "conversation" },
} as const;
export type PythonSystem = keyof typeof PYTHON_SYSTEMS;
export const isPython = (s: string): s is PythonSystem => Object.hasOwn(PYTHON_SYSTEMS, s);

const TRIES = 3;
const FAILS_IN_A_ROW = 10;
/** The helper's first start downloads the library. */
const START_MS = 10 * 60_000;

interface Reply {
  id: number;
  ok: boolean;
  error?: string;
  lines?: string[];
  ms?: number;
  versions?: Record<string, string>;
  settings?: Record<string, unknown>;
}

/** What a library says of a failure, without anything shaped like a key. */
const scrub = (s: string): string => s.replace(/\b(?:sk|run)-[A-Za-z0-9_*.-]{6,}/g, "[key]").slice(0, 300);

export function pythonEngine(system: PythonSystem, o: { env?: Record<string, string | undefined>; upstream?: string; saved?: unknown; retryMs?: number } = {}): Engine {
  const env = o.env ?? process.env;
  const { name, script, scope } = PYTHON_SYSTEMS[system];
  const saved = (o.saved ?? {}) as { models?: Record<string, ModelUse> };
  const u = { adds: 0, addRetries: 0, addsFailed: 0, addMs: [] as number[], searches: 0, searchesFailed: 0, memories: 0, versions: {} as Record<string, string>, settings: {} as Record<string, unknown>, lastError: undefined as string | undefined };
  let meter: Meter | null = null;
  let child: ChildProcess | null = null;
  let dead: string | null = null;
  let tail = "";
  let nextId = 1;
  let failsInRow = 0;
  const waiting = new Map<number, (r: Reply) => void>();

  const send = (op: string, body: Record<string, unknown> = {}): Promise<Reply> =>
    new Promise((resolve, reject) => {
      if (dead || !child?.stdin?.writable) return reject(new Error(`${name}'s helper stopped: ${dead ?? "it is not running"}`));
      const id = nextId++;
      waiting.set(id, (r) => (r.id < 0 ? reject(new Error(`${name}'s helper stopped: ${r.error}`)) : resolve(r)));
      child.stdin.write(`${JSON.stringify({ id, op, ...body })}\n`);
    });

  const stop = async () => {
    const c = child;
    child = null;
    if (c && c.exitCode === null) {
      const gone = new Promise<void>((r) => c.once("exit", () => r()));
      c.stdin?.end();
      const kill = setTimeout(() => c.kill("SIGKILL"), 10_000);
      await gone;
      clearTimeout(kill);
    }
    await meter?.close();
  };

  const usage = () => ({ ...u, build: meter?.usage() ?? null });

  return {
    name,
    durable: false,
    scope,
    usage,
    state: () => ({ models: meter?.usage().models ?? saved.models ?? {} }),

    async start() {
      if (!env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set");
      meter = await openMeter({ apiKey: env.OPENAI_API_KEY, upstream: o.upstream, saved: saved.models });
      const path = fileURLToPath(new URL(`../../python/${script}`, import.meta.url));
      // Only what uv and the library need: no key of yours is in the helper's environment.
      const pass = ["PATH", "HOME", "LANG", "TMPDIR", "SYSTEMROOT", "HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "SSL_CERT_FILE", "UV_CACHE_DIR", "UV_PYTHON", "UV_DEFAULT_INDEX", "UV_SYSTEM_CERTS", "UV_NATIVE_TLS"];
      child = spawn("uv", ["run", "--script", "--locked", path], {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...Object.fromEntries(pass.filter((k) => env[k]).map((k) => [k, env[k]])), NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost", OPENAI_BASE_URL: meter.baseUrl, OPENAI_API_KEY: meter.token, GRAPHITI_TELEMETRY_ENABLED: "false", LANGSMITH_TRACING: "false", PYTHONUNBUFFERED: "1" },
      });
      const over = (why: string) => {
        dead ??= why;
        for (const done of waiting.values()) done({ id: -1, ok: false, error: dead });
        waiting.clear();
      };
      child.on("error", (e: NodeJS.ErrnoException) => over(e.code === "ENOENT" ? "uv is not installed (https://docs.astral.sh/uv/)" : scrub(e.message)));
      child.on("exit", (code) => over(`exit ${code}${tail ? `: ${scrub(tail.trim().split("\n").at(-1) ?? "")}` : ""}`));
      child.stdin!.on("error", () => {});
      child.stderr!.on("data", (b: Buffer) => (tail = (tail + b.toString()).slice(-4000)));
      createInterface({ input: child.stdout! }).on("line", (line) => {
        try {
          const r = JSON.parse(line) as Reply;
          waiting.get(r.id)?.(r);
          waiting.delete(r.id);
        } catch {
          // Not one of ours.
        }
      });
      const late = setTimeout(() => child?.kill("SIGKILL"), START_MS);
      try {
        const r = await send("start");
        if (!r.ok) throw new Error(`${name} did not start: ${scrub(r.error ?? "no reason given")}`);
        u.versions = r.versions ?? {};
        u.settings = r.settings ?? {};
      } finally {
        clearTimeout(late);
      }
    },

    async add(user, session) {
      let ok = false;
      for (let attempt = 0; attempt < TRIES && !ok; attempt++) {
        if (attempt > 0) {
          u.addRetries += 1;
          await new Promise((r) => setTimeout(r, o.retryMs ?? 2000 * attempt));
        }
        // The helper keeps how far a session got, so a retry sends none of its turns twice.
        const r = await send("add", { user, date: session.date, at: session.at, messages: session.messages.filter((m) => m.content.trim()) });
        ok = r.ok;
        if (r.ok) u.addMs.push(Math.round(r.ms ?? 0));
        else u.lastError = scrub(r.error ?? "no reason given");
      }
      u.adds += 1;
      if (ok) failsInRow = 0;
      else {
        u.addsFailed += 1;
        failsInRow += 1;
        if (failsInRow >= FAILS_IN_A_ROW) throw new Error(`${name} failed ${failsInRow} adds in a row: ${u.lastError}`);
      }
      return { adds: 1, failed: ok ? 0 : 1 };
    },

    async context(user, query): Promise<ContextBlock> {
      for (let attempt = 0; attempt < TRIES; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, o.retryMs ?? 1000 * attempt));
        const r = await send("search", { user, query });
        u.searches += 1;
        if (!r.ok) {
          u.lastError = scrub(r.error ?? "no reason given");
          continue;
        }
        const lines = r.lines ?? [];
        u.memories += lines.length;
        return { text: lines.join("\n"), lines, memories: lines.length, ms: r.ms ?? 0 };
      }
      u.searchesFailed += 1;
      return { text: "", lines: [], memories: 0, ms: 0 };
    },

    async forget(user) {
      await send("forget", { user });
    },

    cleanup: stop,
  };
}
