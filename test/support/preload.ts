import { writeFileSync } from "node:fs";

import { ENGINES } from "../../src/engines/hosted/makers.ts";
import { MAKERS, OTHERS } from "./makers.ts";

/**
 * Loaded before the CLI by cli.test.ts (`node --import`): `fetch` answers
 * for one maker (BENCH_FAKE), for OpenAI's answers and judging, and for the
 * test's own dataset address, and nothing leaves this machine. Waits are
 * cut short. What is left on the fake account goes to BENCH_FAKE_LEFT.
 */

const id = process.env.BENCH_FAKE as keyof typeof MAKERS;
const fake = MAKERS[id].make();
const wait = globalThis.setTimeout;
globalThis.setTimeout = ((f: () => void, ms = 0, ...a: []) => wait(f, ms / 500, ...a)) as typeof setTimeout;

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url === "https://dataset.test/locomo.json") return new Response(process.env.BENCH_FAKE_DATA);
  if (url.startsWith("https://api.openai.com/")) {
    if (process.env.BENCH_FAKE_STOP) {
      // Ctrl+C while the first answer is on its way.
      process.kill(process.pid, "SIGINT");
      return new Promise<Response>(() => {});
    }
    const judge = /gold answer/i.test(String(init?.body));
    return Response.json({ id: "c", object: "chat.completion", created: 1, model: "gpt-4o-mini", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: judge ? '{"label":"CORRECT"}' : "a support group" } }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } });
  }
  const r = await fake.deps.fetch!(url, init as never);
  const body = await r.text();
  return new Response(r.status === 204 ? null : body, { status: r.status });
}) as typeof fetch;

process.on("exit", () => {
  const left = [...fake.names].filter((n) => !OTHERS.includes(n));
  writeFileSync(process.env.BENCH_FAKE_LEFT!, JSON.stringify({ left, others: OTHERS.every((n) => fake.names.has(n)), requests: fake.sent.length, maker: ENGINES[id].name }));
});
