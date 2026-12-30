import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { PRICES } from "../openai.ts";

/**
 * What a Python library's own OpenAI calls cost. The library runs in a
 * process of its own (python.ts) that never has OPENAI_API_KEY: it is given
 * this server's address on 127.0.0.1 and a token made for the run. The
 * server takes only the three calls the libraries make, puts the real key
 * on, passes the request to OpenAI and its answer back unchanged, and adds
 * up the tokens each answer says it used. Nothing of a request or an answer
 * is kept or logged.
 */

export interface ModelUse {
  calls: number;
  input: number;
  cached: number;
  output: number;
  micros: number;
}

const PATHS = new Set(["/v1/chat/completions", "/v1/responses", "/v1/embeddings"]);
const MAX_BODY = 20_000_000;

export interface Meter {
  /** For the helper's OPENAI_BASE_URL and OPENAI_API_KEY. */
  baseUrl: string;
  token: string;
  usage(): { models: Record<string, ModelUse>; micros: number; unpriced: string[] };
  close(): Promise<void>;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** "gpt-4o-mini-2024-07-18" is priced as "gpt-4o-mini". */
const priceOf = (model: string) => PRICES[model] ?? PRICES[model.replace(/-\d{4}-\d{2}-\d{2}$/, "")];

/** The tokens of an answer from any of the three calls. */
export function tokensUsed(usage: unknown): { input: number; cached: number; output: number } {
  const u = (typeof usage === "object" && usage !== null ? usage : {}) as Record<string, Record<string, unknown> | number>;
  const all = num(u.prompt_tokens) || num(u.input_tokens);
  const details = (u.prompt_tokens_details ?? u.input_tokens_details ?? {}) as Record<string, unknown>;
  const cached = num(details.cached_tokens);
  return { input: Math.max(0, all - cached), cached, output: num(u.completion_tokens) || num(u.output_tokens) };
}

export async function openMeter(o: { apiKey: string; upstream?: string; saved?: Record<string, ModelUse> }): Promise<Meter> {
  const upstream = o.upstream ?? "https://api.openai.com";
  const token = `run-${randomBytes(24).toString("hex")}`;
  const want = Buffer.from(`Bearer ${token}`);
  const models: Record<string, ModelUse> = { ...o.saved };

  const server: Server = createServer((req, res) => {
    const end = (status: number, message: string) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: { message } }));
    const got = Buffer.from(req.headers.authorization ?? "");
    const path = (req.url ?? "").split("?")[0]!;
    if (got.length !== want.length || !timingSafeEqual(got, want)) return void end(401, "not this run's helper");
    if (req.method !== "POST" || !PATHS.has(path)) return void end(404, "not a call this benchmark makes");
    const parts: Buffer[] = [];
    let size = 0;
    req.on("data", (b: Buffer) => {
      size += b.length;
      if (size > MAX_BODY) req.destroy();
      else parts.push(b);
    });
    req.on("end", async () => {
      try {
        const answer = await fetch(`${upstream}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${o.apiKey}` }, body: Buffer.concat(parts), redirect: "error" });
        const text = await answer.text();
        if (answer.ok) {
          try {
            const j = JSON.parse(text) as { model?: unknown; usage?: unknown };
            const model = typeof j.model === "string" ? j.model : "unknown";
            const t = tokensUsed(j.usage);
            const p = priceOf(model);
            const m = (models[model] ??= { calls: 0, input: 0, cached: 0, output: 0, micros: 0 });
            m.calls += 1;
            m.input += t.input;
            m.cached += t.cached;
            m.output += t.output;
            if (p) m.micros += t.input * p.input + t.cached * p.cachedInput + t.output * p.output;
          } catch {
            // Not JSON: passed on, not counted.
          }
        }
        const headers: Record<string, string> = { "content-type": answer.headers.get("content-type") ?? "application/json" };
        // The library's own OpenAI client waits these out itself.
        for (const h of ["retry-after", "retry-after-ms", "x-should-retry"]) if (answer.headers.get(h)) headers[h] = answer.headers.get(h)!;
        // An OpenAI refusal of a key quotes part of it.
        res.writeHead(answer.status, headers).end(answer.status === 401 ? JSON.stringify({ error: { message: "OpenAI refused the key. Check OPENAI_API_KEY.", code: "invalid_api_key" } }) : text);
      } catch {
        end(502, "OpenAI did not answer");
      }
    });
  });
  await new Promise<void>((ok, bad) => server.once("error", bad).listen(0, "127.0.0.1", ok));

  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    token,
    usage: () => ({ models, micros: Math.round(Object.values(models).reduce((n, m) => n + m.micros, 0)), unpriced: Object.keys(models).filter((m) => !priceOf(m)) }),
    close: () =>
      new Promise((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      }),
  };
}
