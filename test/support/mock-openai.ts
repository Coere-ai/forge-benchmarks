import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A stand in for api.openai.com, for the tests: embeddings by the words of a
 * text, and for each call that asks for JSON, the smallest answer its own
 * schema allows, with `fill` for the fields a test wants something in. It
 * never leaves this machine.
 */

export interface Sent {
  path: string;
  auth: string;
  body: Record<string, unknown>;
}
type Schema = Record<string, unknown>;

const DIMS = 1536;
export function embed(text: string): number[] {
  const v = new Array<number>(DIMS).fill(0);
  for (const w of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    let h = 7;
    for (const c of w) h = (h * 31 + c.charCodeAt(0)) % DIMS;
    v[h]! += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

/** The least a JSON schema allows. */
export function least(schema: Schema, root: Schema = schema): unknown {
  if (typeof schema.$ref === "string") return least(schema.$ref.slice(2).split("/").reduce<Schema>((s, k) => s[k] as Schema, root), root);
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  const any = (schema.anyOf ?? schema.oneOf) as Schema[] | undefined;
  if (any) return any.some((s) => s.type === "null") ? null : least(any[0]!, root);
  const type = Array.isArray(schema.type) ? (schema.type as string[])[0] : schema.type;
  if (type === "object" || schema.properties) return Object.fromEntries(Object.entries((schema.properties ?? {}) as Record<string, Schema>).map(([k, s]) => [k, least(s, root)]));
  return type === "array" ? [] : type === "integer" || type === "number" ? 0 : type === "boolean" ? false : type === "null" ? null : "";
}

export async function mockOpenAi(answer: (r: { name: string; schema: Schema; text: string; tool: boolean }) => unknown) {
  const sent: Sent[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (b) => (raw += b));
    req.on("end", () => {
      const body = JSON.parse(raw) as Record<string, unknown>;
      const path = req.url!.split("?")[0]!;
      sent.push({ path, auth: req.headers.authorization ?? "", body });
      const say = (j: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(j));
      const input = Math.ceil(raw.length / 4);
      if (path === "/v1/embeddings") {
        const texts = [body.input].flat() as (string | number[])[];
        const base64 = body.encoding_format === "base64";
        return say({ object: "list", model: body.model, usage: { prompt_tokens: input, total_tokens: input }, data: texts.map((t, index) => { const v = embed(String(t)).slice(0, (body.dimensions as number) ?? DIMS); return { object: "embedding", index, embedding: base64 ? Buffer.from(new Float32Array(v).buffer).toString("base64") : v }; }) });
      }
      const text = JSON.stringify(body.messages ?? body.input);
      if (path === "/v1/responses") {
        const f = ((body.text as Schema)?.format ?? {}) as { name?: string; schema?: Schema };
        const out = answer({ name: f.name ?? "", schema: f.schema ?? {}, text, tool: false });
        return say({ id: "resp_1", object: "response", created_at: 1, model: body.model, status: "completed", output: [{ id: "msg_1", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: typeof out === "string" ? out : JSON.stringify(out), annotations: [] }] }], parallel_tool_calls: true, tool_choice: "auto", tools: [], usage: { input_tokens: input, input_tokens_details: { cached_tokens: 0 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: input + 20 } });
      }
      const tools = (body.tools ?? []) as { function: { name: string; parameters: Schema } }[];
      const format = ((body.response_format as Schema)?.json_schema ?? {}) as { name?: string; schema?: Schema };
      const calls = tools.map((t) => ({ name: t.function.name, args: answer({ name: t.function.name, schema: t.function.parameters, text, tool: true }) })).filter((c) => c.args !== null);
      const message = calls.length
        ? { role: "assistant", content: null, tool_calls: calls.map((c, i) => ({ id: `call_${sent.length}_${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) }
        : { role: "assistant", content: ((o) => (typeof o === "string" ? o : JSON.stringify(o ?? "")))(answer({ name: format.name ?? "", schema: format.schema ?? {}, text, tool: false })) };
      say({ id: "c1", object: "chat.completion", created: 1, model: body.model, choices: [{ index: 0, message, finish_reason: calls.length ? "tool_calls" : "stop" }], usage: { prompt_tokens: input, completion_tokens: 20, total_tokens: input + 20 } });
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { sent, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((ok) => (server.close(() => ok()), server.closeAllConnections())) };
}
