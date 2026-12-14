import assert from "node:assert/strict";
import { test } from "node:test";

import { addBody, coereForgeEngine } from "../src/engines/coere-forge.ts";
import { locomoDate } from "../src/dataset.ts";

test("Coere Forge: each add is dated by its session through the public `timestamp`", async () => {
  const at = locomoDate("1:56 pm on 8 May, 2023")!;
  assert.deepEqual(addBody("u", [{ role: "user", content: "A: hi" }], at), { user_id: "u", messages: [{ role: "user", content: "A: hi" }], timestamp: "2023-05-08T13:56:00.000Z" });

  const sent: { url: string; body: unknown; key: string | null }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)), key: new Headers(init.headers).get("idempotency-key") });
    return new Response(JSON.stringify({ status: "done", job_id: "j" }), { status: 200 });
  }) as typeof fetch;
  const before = process.env.COERE_API_KEY;
  process.env.COERE_API_KEY = "ck_live_test";
  try {
    const engine = coereForgeEngine({ base: "https://forge.test/v1", fetch: fake });
    const messages = [{ role: "user" as const, content: "A: I ran a charity race yesterday." }];
    const r = await engine.add("conv-26:a", { date: "1:56 pm on 8 May, 2023", at, messages, mem0Messages: messages }, "run.s1");
    assert.deepEqual(r, { adds: 1, failed: 0 });
    assert.deepEqual(sent, [{ url: "https://forge.test/v1/memories?wait=true", body: { user_id: "conv-26:a", messages, timestamp: "2023-05-08T13:56:00.000Z" }, key: "run.s1.0" }]);
  } finally {
    if (before === undefined) delete process.env.COERE_API_KEY;
    else process.env.COERE_API_KEY = before;
  }
});
