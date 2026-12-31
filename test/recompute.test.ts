import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { buildTimeSeconds, comparison, headline, loadResults, runSummary, type External } from "../src/figures.ts";

/**
 * Every figure Coere publishes from these runs, recomputed from results/, against the
 * site's own constants (fixtures/site-figures.json). A figure is equal
 * when it matches to the decimals the site gives it. The two known
 * differences are pinned below exactly, so any other drift fails.
 */

const site = JSON.parse(readFileSync("fixtures/site-figures.json", "utf8"));
const runs = loadResults("results");
const ext = JSON.parse(readFileSync("results/external-inputs.json", "utf8")) as External;
const got = headline(runs, ext);

const decimals = (x: number) => (Number.isInteger(x) ? 0 : String(x).split(".")[1]!.length);
const same = (actual: number | null, expected: number, what: string) => {
  assert.notEqual(actual, null, what);
  const d = decimals(expected);
  assert.equal(Number((actual as number).toFixed(d)), expected, `${what}: recomputed ${actual}, site ${expected}`);
};
const toSecond = (iso: string) => `${iso.slice(0, 19)}Z`;

/** Known differences between the site's constants and a straight recomputation. */
const KNOWN = {
  // The site says "about 76" memories per Coere Forge question; the rows' mean over both runs is 75.4.
  forgeMemoriesPerQuestion: { site: 76, recomputed: 75.4 },
  // FULL_RUN_SECONDS for 0363416c is 3,855 on the site (kept, not shown); finished minus started is 3,855.7 s, which rounds to 3,856.
  haikuFullRunSeconds: { site: 3855, recomputed: 3856 },
};

test("every run has all 1,540 questions, once each, in the right categories", () => {
  for (const [id, r] of runs) {
    assert.equal(r.rows.length, site.questions, id);
    assert.equal(new Set(r.rows.map((x) => x.question_id)).size, site.questions, id);
    const s = runSummary(r);
    for (const [c, n] of Object.entries(site.categoryCounts)) assert.equal(s.categories[c]!.n, n, `${id} ${c}`);
  }
});

test("per run: correct answers, dates, latency, categories, tokens, build inputs, build time, run time", () => {
  for (const [id, want] of Object.entries<any>(site.runs)) {
    const r = runs.get(id)!;
    const s = runSummary(r);
    assert.equal(s.correct, want.correct, `${id} correct`);
    assert.equal(toSecond(s.startedAt!), want.started, `${id} started`);
    assert.equal(toSecond(s.finishedAt!), want.finished, `${id} finished`);
    assert.equal(s.p50Ms, want.p50Ms, `${id} p50`);
    assert.equal(s.p95Ms, want.p95Ms, `${id} p95`);
    if (want.contextTokens) assert.equal(s.contextTokens, want.contextTokens, `${id} context tokens`);
    if (want.categories) for (const [c, v] of Object.entries<number>(want.categories)) same(s.categories[c]!.accuracy, v, `${id} ${c}`);
    if (want.buildMicros) assert.equal(r.meta.build.buildMicros, want.buildMicros, `${id} build micros`);
    if (want.adds) assert.equal(r.meta.build.adds, want.adds, `${id} adds`);
    if (want.buildTimeSeconds) assert.equal(s.buildTimeSeconds, want.buildTimeSeconds, `${id} build time`);
    if (want.meteredMicros) {
      const m = r.meta.build.engineAnthropic ?? r.meta.build.engineOpenai;
      assert.equal(m.micros, want.meteredMicros, `${id} metered micros`);
      assert.equal(m.calls, want.meteredCalls, `${id} metered calls`);
    }
    if (want.embedMicros) assert.equal(r.meta.build.engineOpenai.micros, want.embedMicros, `${id} embeddings`);
    if (want.pickups) assert.equal(r.meta.build.pickups, want.pickups, `${id} pickups`);
    if (want.fullRunSeconds) {
      if (id === "0363416c") {
        assert.equal(want.fullRunSeconds, KNOWN.haikuFullRunSeconds.site);
        assert.equal(s.fullRunSeconds, KNOWN.haikuFullRunSeconds.recomputed);
      } else assert.equal(s.fullRunSeconds, want.fullRunSeconds, `${id} run seconds`);
    }
    if (want.platformAdds) for (const [k, v] of Object.entries<number>(want.platformAdds)) assert.equal((got.platformAdds as any)[k], v, `platform ${k}`);
  }
});

test("headline figures", () => {
  const h = site.headline;
  same(got.forgeBestScore, h.forgeBestScore, "Coere Forge best of 2");
  assert.equal(got.forgeBestRun, h.forgeBestRun);
  same(got.mem0OssScore, h.mem0OssScore, "Mem0 open source");
  same(got.mem0OssHaikuScore, h.mem0OssHaikuScore, "Mem0 open source, Haiku build");
  same(got.mem0PlatformScore, h.mem0PlatformScore, "Mem0 v3 Platform");
  assert.equal(got.forgeContextTokens, h.forgeContextTokens);
  assert.equal(h.memoriesPerQuestion.forge, KNOWN.forgeMemoriesPerQuestion.site);
  same(got.memoriesPerQuestion.forge, KNOWN.forgeMemoriesPerQuestion.recomputed, "memories per Forge question (known difference)");
  assert.equal(got.memoriesPerQuestion.mem0, h.memoriesPerQuestion.mem0);
  for (const k of ["forgeP50MsMean", "mem0OssP50Seconds", "mem0OssHaikuP50Seconds", "forgeBuildUsd", "mem0HaikuCleanUsd", "mem0PlatformBuildUsd"] as const) same(got[k], h[k], k);
  for (const k of ["contextSpeedup", "contextSpeedupLow", "sessionsAdded", "mem0OssCleanAdds", "mem0HaikuRepeats", "buildSavingGpt", "buildSavingHaiku", "buildSaving", "buildSavingPlatform", "buildSavingMax", "perSaveSaving", "accuracyGainPct", "accuracyGainPlatformPct", "buildTimeForgeSeconds", "buildTimePlatformSeconds", "buildTimeSpeedup"] as const)
    assert.equal(got[k], h[k], k);
  for (const [k, v] of Object.entries<number>(h.perThousandSessions)) same((got.perThousandSessions as any)[k], v, `per 1,000 sessions ${k}`);
  for (const [k, v] of Object.entries<number>(h.perThousandAdds)) same((got.perThousandAdds as any)[k], v, `per 1,000 adds ${k}`);
  assert.deepEqual(got.runConcurrency, h.runConcurrency);
});

const f4 = site.forge4;
const now = comparison(runs, ext);

test("Coere Forge 4.0 and the other systems, per run", () => {
  for (const [id, want] of Object.entries<any>(f4.runs)) {
    const r = runs.get(id)!;
    const s = runSummary(r);
    for (const k of ["correct", "p50Ms", "p95Ms", "contextTokens", "buildTimeSeconds", "searchSeconds"] as const) assert.equal(s[k], want[k] ?? null, `${id} ${k}`);
    if (want.categories) ["single-hop", "multi-hop", "temporal", "open-domain"].forEach((c, i) => assert.equal(s.categories[c]!.correct, want.categories[i], `${id} ${c}`));
    if (want.started) assert.equal(toSecond(s.startedAt!), want.started, `${id} started`);
    if (want.finished) assert.equal(toSecond(s.finishedAt!), want.finished, `${id} finished`);
    if (want.buildMicros) assert.equal(r.meta.build.buildMicros, want.buildMicros, `${id} build micros`);
    assert.equal(r.meta.build.pickups ?? 0, want.pickups ?? 0, `${id} pickups`);
  }
});

test("Coere Forge 4.0's figures, and its multiples over each system", () => {
  assert.equal(now.forge.bestRun, f4.forge.bestRun);
  for (const [k, v] of Object.entries<any>(f4.forge)) if (k !== "bestRun") same((now.forge as any)[k], v, k);
  for (const part of ["tuned", "unseen"] as const) assert.deepEqual(now.forge[part], f4[part].correct.map((correct: number) => ({ questions: f4[part].questions, correct })), part);
  for (const [k, v] of Object.entries<number>(f4.timesFaster)) assert.equal((now.others as any)[k].forgeTimesFaster, v, `${k} whole benchmark`);
  for (const [k, v] of Object.entries<number>(f4.wholeSeconds)) same((now.others as any)[k].wholeSeconds, v, `${k} whole seconds`);
  for (const [k, v] of Object.entries<number>(f4.listPriceUsd)) same((now.others as any)[k].listPriceUsd, v, `${k} list price`);
  for (const [k, v] of Object.entries<number>(f4.aiCost)) assert.equal((now.aiCost as any)[k], v, k);
  for (const k of ["mem0Oss", "mem0OssHaiku"] as const) assert.equal(Math.floor(now.others[k].forgeSearchTimesFaster), f4.searchTimesFaster[k], `${k} search`);
  assert.equal(now.others.mem0Platform.forgeSearchTimesFaster, f4.searchTimesFaster.mem0Platform);
});

test("a lead is called clear only where both runs show it", () => {
  for (const [k, v] of Object.entries<[number, number][]>(f4.paired)) assert.deepEqual((now.others as any)[k].paired.map((p: any) => [p.onlyForge, p.onlyOther]), v, `${k} paired`);
  for (const [k, v] of Object.entries<number[]>(f4.z)) assert.deepEqual((now.others as any)[k].paired.map((p: any) => p.z), v, `${k} z`);
  assert.deepEqual(Object.entries(now.others).filter(([, o]) => o.forgeClearlyAhead).map(([k]) => k).sort(), [...f4.clearlyAhead].sort());
});

test("a stop of our own runner is taken out of the build time of each conversation it fell in", () => {
  const zep = runs.get("dd1596ff")!;
  const [pause] = zep.meta.pauses!;
  const seconds = (Date.parse(pause!.to) - Date.parse(pause!.from)) / 1000;
  const without = buildTimeSeconds({ ...zep, meta: { ...zep.meta, pauses: [] } })!;
  assert.ok(Math.abs(without - buildTimeSeconds(zep)! - 4 * seconds) < 0.001);
  // The runner was at work until the stop: with four conversations open, the 156 sessions before it fill the time.
  const waits = zep.timings!.searchableMs.slice(0, 156).reduce((a, b) => a + b, 0) / 1000;
  const open = (4 * (Date.parse(pause!.from) - Date.parse(zep.meta.startedAt!))) / 1000;
  assert.ok(waits < open && waits > 0.95 * open);
});
