import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import { percentile } from "./score.ts";
import type { Row, SystemId } from "./types.ts";

/**
 * Every LoCoMo figure the site shows, recomputed from results/: the rows
 * (items.jsonl.gz), each run's metadata (run.json) and the few outside
 * inputs (external-inputs.json). Each definition below is the site's own.
 */

/** LoCoMo's conversations in file order: the order the runner's pool takes them. */
export const LOCOMO_ORDER = ["conv-26", "conv-30", "conv-41", "conv-42", "conv-43", "conv-44", "conv-47", "conv-48", "conv-49", "conv-50"];

export interface RunMeta {
  id: string;
  short: string;
  system: SystemId;
  /** Null where only the day was kept (ranOn). */
  startedAt: string | null;
  finishedAt: string | null;
  ranOn?: string;
  concurrency: number | null;
  /** Time our own runner was stopped, which is no part of a system's build time. */
  pauses?: { from: string; to: string; note: string }[];
  /** The run's context tokens in all, where they were not kept for each question. */
  contextTokens?: { total: number; questions: number };
  build: Record<string, any>;
}

export interface LoadedRun {
  meta: RunMeta;
  rows: Row[];
  platformTimings?: { addRequestMs: number[]; searchableMs: number[]; eventLatencyMs: number[] };
  /** Each accepted add request's round trip, and the time until its memories could be searched. */
  timings?: { addRequestMs: number[]; searchableMs: number[] };
}

export function readRows(path: string): Row[] {
  const raw = path.endsWith(".gz") ? gunzipSync(readFileSync(path)).toString("utf8") : readFileSync(path, "utf8");
  return raw
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Row);
}

export function loadRun(dir: string): LoadedRun {
  const meta = JSON.parse(readFileSync(join(dir, "run.json"), "utf8")) as RunMeta;
  const items = existsSync(join(dir, "items.jsonl.gz")) ? join(dir, "items.jsonl.gz") : join(dir, "items.jsonl");
  const t = join(dir, "platform-timings.json.gz");
  const own = join(dir, "timings.json.gz");
  const gz = (p: string) => JSON.parse(gunzipSync(readFileSync(p)).toString("utf8"));
  return { meta, rows: readRows(items), ...(existsSync(t) ? { platformTimings: gz(t) } : {}), ...(existsSync(own) ? { timings: gz(own) } : {}) };
}

export function loadResults(root = "results"): Map<string, LoadedRun> {
  const out = new Map<string, LoadedRun>();
  for (const d of readdirSync(root, { withFileTypes: true })) if (d.isDirectory() && existsSync(join(root, d.name, "run.json"))) out.set(d.name, loadRun(join(root, d.name)));
  return out;
}

const round = (x: number, digits: number) => Math.round(x * 10 ** digits) / 10 ** digits;

/** One run's figures from its rows: accuracy (J) overall and per category, latency p50 and p95 (nearest rank), mean context tokens and memories. */
export function runSummary(r: LoadedRun) {
  const rows = r.rows;
  const correct = rows.filter((x) => x.verdict).length;
  const categories: Record<string, { n: number; correct: number; accuracy: number }> = {};
  for (const c of [...new Set(rows.map((x) => x.category))].sort()) {
    const mine = rows.filter((x) => x.category === c);
    const k = mine.filter((x) => x.verdict).length;
    categories[c] = { n: mine.length, correct: k, accuracy: round((100 * k) / mine.length, 3) };
  }
  const lat = rows.map((x) => x.latency_ms).filter((x): x is number => x !== null);
  const mean = (f: (x: Row) => number | null) => {
    const v = rows.map(f).filter((x): x is number => x !== null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const tokens = r.meta.contextTokens ? r.meta.contextTokens.total / r.meta.contextTokens.questions : mean((x) => x.context_tokens);
  const micros = rows.every((x) => x.answer_micros !== null && x.judge_micros !== null) ? rows.reduce((s, x) => s + x.answer_micros! + x.judge_micros!, 0) : null;
  const build = buildTimeSeconds(r);
  const { startedAt, finishedAt } = r.meta;
  return {
    id: r.meta.id,
    system: r.meta.system,
    questions: rows.length,
    correct,
    accuracy: (100 * correct) / rows.length,
    categories,
    p50Ms: percentile(lat, 50),
    p95Ms: percentile(lat, 95),
    contextTokens: tokens === null ? null : Math.round(tokens),
    memoriesPerQuestion: mean((x) => x.memories),
    f1: mean((x) => x.f1),
    bleu1: mean((x) => x.bleu1),
    answerJudgeMicros: micros,
    startedAt,
    finishedAt,
    fullRunSeconds: startedAt && finishedAt ? Math.round((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000) : null,
    concurrency: r.meta.concurrency,
    buildTimeSeconds: build === null ? null : Math.round(build),
    searchSeconds: lat.length ? round(lat.reduce((a, b) => a + b, 0) / 1000, 1) : null,
  };
}

/**
 * Build time (total), the site's definition: for each of the 10
 * conversations, from when the run's pool started it (the run's start for
 * the first `concurrency` ones, else the moment a slot freed, i.e. a
 * previous conversation's last answer) to its first answered question,
 * summed over the conversations. It covers adding both speakers' sessions
 * (and, on Mem0 v3 Platform, waiting until they are searchable) plus one
 * question's answer and judge. A sum per conversation is not shortened by
 * running more conversations side by side. Time our own runner was stopped
 * (run.json, pauses) is taken out of each conversation it fell in. Null
 * where the rows hold no save times.
 */
export function buildTimeSeconds(r: LoadedRun): number | null {
  if (!r.meta.startedAt || !r.meta.concurrency || r.rows.some((x) => x.saved_at_ms === null)) return null;
  const start = Date.parse(r.meta.startedAt);
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  for (const x of r.rows) {
    const u = x.question_id.split(":")[0]!;
    first.set(u, Math.min(first.get(u) ?? Infinity, x.saved_at_ms!));
    last.set(u, Math.max(last.get(u) ?? -Infinity, x.saved_at_ms!));
  }
  const order = LOCOMO_ORDER.filter((u) => first.has(u));
  const w = r.meta.concurrency;
  const starts = new Map<string, number>();
  const free: number[] = [];
  order.slice(0, w).forEach((u) => {
    starts.set(u, start);
    free.push(last.get(u)!);
  });
  for (const u of order.slice(w)) {
    free.sort((a, b) => a - b);
    const t = free.shift()!;
    starts.set(u, t);
    free.push(last.get(u)!);
  }
  const paused = (from: number, to: number) => (r.meta.pauses ?? []).reduce((s, p) => s + Math.max(0, Math.min(to, Date.parse(p.to)) - Math.max(from, Date.parse(p.from))), 0);
  return order.reduce((s, u) => s + (first.get(u)! - starts.get(u)!) - paused(starts.get(u)!, first.get(u)!), 0) / 1000;
}

/** What a run of your own used of the memory system itself, from its run.json: the maker's units, or the library's own model calls. */
export function systemUse(meta: Record<string, any>): Record<string, unknown> {
  const u = meta.engineUsage ?? {};
  const failed = { adds: u.adds, addsFailed: u.addsFailed, searches: u.searches, searchesFailed: u.searchesFailed };
  if (u.hosted) {
    const { unit, used, need, readyMs, notDeleted } = u.hosted;
    return { ...failed, used: unit === "usd" ? `$${(used / 1e6).toFixed(2)} at list price, by our count` : `${Math.round(used)} ${unit}, by our count`, need, searchableMsP50: percentile(u.searchableMs ?? [], 50), readyMsP50: percentile(readyMs ?? [], 50), notDeleted, stopped: u.quotaStop };
  }
  if (u.build) return { ...failed, buildUsd: u.build.micros / 1e6, models: u.build.models, addMsP50: percentile(u.addMs ?? [], 50) };
  return u;
}

export interface External {
  mem0OssCleanBuildEstimateUsd: { value: number };
  mem0PlatformBuildTokens: { value: { cacheWrite: number; cached: number; uncached: number; output: number } };
  gpt6LunaUsdPerMillion: { value: { input: number; cached: number; output: number } };
  embedUsdPerMillion: { value: number };
  mem0OssSearch: { value: { searches: number; openaiCalls: number; embedTokens: number } };
  mem0DocsAddCost: { value: { lowUsdPerThousand: number; highUsdPerThousand: number } };
  forgeListsUsdPerThousandAdds: { value: number };
}

/** Coere Forge 1.0 against Mem0: the headline figures of 9 to 11 December 2026, each computed the way the site computed it. */
export function headline(runs: Map<string, LoadedRun>, ext: External) {
  const s = (id: string) => {
    const r = runs.get(id);
    if (!r) throw new Error(`results/${id} is missing`);
    return runSummary(r);
  };
  const forge = [s("af0143c9"), s("7b92e8aa")];
  const oss = s("3730dd52");
  const ossHaiku = s("0363416c");
  const platform = s("8d1b8777");
  const best = forge.reduce((a, r) => (r.correct / r.questions > a.correct / a.questions ? r : a));
  const forgeP50MsMean = forge.reduce((a, r) => a + r.p50Ms!, 0) / forge.length;
  const speedups = [oss, ossHaiku].map((m) => Math.floor(m.p50Ms! / forgeP50MsMean));

  const sessionsAdded = runs.get("af0143c9")!.meta.build.sessionsAdded as number;
  const forgeBuildUsd = forge.reduce((a, r) => a + (runs.get(r.id.slice(0, 8))!.meta.build.buildMicros as number), 0) / forge.length / 1e6;
  const ossBuild = runs.get("3730dd52")!.meta.build.engineOpenai;
  const haikuBuild = runs.get("0363416c")!.meta.build.engineAnthropic;
  const cleanAdds = runs.get("8d1b8777")!.meta.build.platform.adds as number;
  const ossClean = ext.mem0OssCleanBuildEstimateUsd.value;
  const haikuClean = ((haikuBuild.micros / 1e6) * cleanAdds) / haikuBuild.calls;
  const t = ext.mem0PlatformBuildTokens.value;
  const p = ext.gpt6LunaUsdPerMillion.value;
  const platformBuildUsd = ((t.cacheWrite + t.uncached) * p.input + t.cached * p.cached + t.output * p.output) / 1e6;
  const buildSavingGpt = Math.floor(ossClean / forgeBuildUsd);
  const buildSavingHaiku = Math.floor(haikuClean / forgeBuildUsd);
  const buildSavingPlatform = Math.floor(platformBuildUsd / forgeBuildUsd);
  const k = 1000 / sessionsAdded;
  const forgePerKAdds = (forgeBuildUsd * 1000) / (runs.get("af0143c9")!.meta.build.adds as number);
  const buildTimeForge = Math.round(forge.reduce((a, r) => a + r.buildTimeSeconds!, 0) / forge.length);
  const forgeScore = (100 * best.correct) / best.questions;
  const ossScore = (100 * oss.correct) / oss.questions;
  const platformScore = (100 * platform.correct) / platform.questions;
  const pt = runs.get("8d1b8777")!;

  return {
    forgeBestScore: forgeScore,
    forgeBestRun: best.id.slice(0, 8),
    forgeRunScores: forge.map((r) => ({ run: r.id.slice(0, 8), score: (100 * r.correct) / r.questions })),
    mem0OssScore: ossScore,
    mem0OssHaikuScore: (100 * ossHaiku.correct) / ossHaiku.questions,
    mem0PlatformScore: platformScore,
    forgeContextTokens: Math.round(forge.reduce((a, r) => a + r.contextTokens!, 0) / forge.length),
    memoriesPerQuestion: { forge: forge.reduce((a, r) => a + r.memoriesPerQuestion!, 0) / forge.length, mem0: oss.memoriesPerQuestion },
    forgeP50MsMean,
    mem0OssP50Seconds: Math.round(oss.p50Ms! / 100) / 10,
    mem0OssHaikuP50Seconds: Math.round(ossHaiku.p50Ms! / 100) / 10,
    contextSpeedup: Math.max(...speedups),
    contextSpeedupLow: Math.min(...speedups),
    sessionsAdded,
    mem0OssCleanAdds: cleanAdds,
    forgeBuildUsd,
    mem0HaikuCleanUsd: haikuClean,
    mem0HaikuRepeats: haikuBuild.calls - cleanAdds,
    buildSavingGpt,
    buildSavingHaiku,
    buildSaving: Math.max(buildSavingGpt, buildSavingHaiku),
    mem0PlatformBuildUsd: platformBuildUsd,
    buildSavingPlatform,
    buildSavingMax: Math.max(buildSavingGpt, buildSavingHaiku, buildSavingPlatform),
    perSaveSaving: Math.floor(ext.mem0DocsAddCost.value.lowUsdPerThousand / forgePerKAdds),
    accuracyGainPct: Math.floor((100 * forgeScore) / ossScore - 100),
    accuracyGainPlatformPct: Math.round((100 * (forgeScore - platformScore)) / platformScore),
    buildTimeForgeSeconds: buildTimeForge,
    buildTimePlatformSeconds: platform.buildTimeSeconds,
    buildTimeSpeedup: Math.round(platform.buildTimeSeconds! / buildTimeForge),
    perThousandSessions: {
      forge: forgeBuildUsd * k,
      mem0Oss: ossClean * k,
      mem0OssMetered: (ossBuild.micros / 1e6) * k,
      mem0OssHaiku: haikuClean * k,
      mem0OssHaikuMetered: (haikuBuild.micros / 1e6) * k,
    },
    perThousandAdds: { forge: forgePerKAdds, mem0Oss: (ossClean * 1000) / cleanAdds },
    mem0SearchUsdPerThousand: (ext.mem0OssSearch.value.embedTokens / ext.mem0OssSearch.value.searches) * 1000 * (ext.embedUsdPerMillion.value / 1e6),
    platformAdds: {
      adds: pt.meta.build.platform.adds,
      requests: pt.meta.build.platform.addRequests,
      eventsFailed: pt.meta.build.platform.eventsFailed,
      addsFailed: pt.meta.build.platform.addsFailed,
      searchableP50Ms: pt.platformTimings ? percentile(pt.platformTimings.searchableMs, 50) : null,
    },
    runConcurrency: { forge: forge[0]!.concurrency, mem0: oss.concurrency },
  };
}

/** The runs behind comparison(): Coere Forge 4.0's scores from two, its times from three on the live service, and each other system's one. */
export const FORGE4_RUNS = ["f4-run-1", "f4-run-2"] as const;
export const FORGE4_LIVE_RUNS = ["ad47a1fe", "ae14a005", "284f9bc6"] as const;
export const OTHER_RUNS = { cognee: "82ab7df5", supermemory: "d4a7de3f", zep: "dd1596ff", letta: "53ac4552", mem0Oss: "3730dd52", mem0OssHaiku: "0363416c", mem0Platform: "8d1b8777" } as const;

/** Two runs matched question by question: how many only the first got right, how many only the second did, and McNemar's z (above 1.96 is p < 0.05). */
export function paired(a: LoadedRun, b: LoadedRun): { onlyForge: number; onlyOther: number; z: number } {
  const other = new Map(b.rows.map((x) => [x.question_id, x.verdict]));
  let onlyForge = 0;
  let onlyOther = 0;
  for (const x of a.rows) {
    const y = other.get(x.question_id);
    if (y === undefined) throw new Error(`${b.meta.short} has no ${x.question_id}`);
    if (x.verdict && !y) onlyForge++;
    if (!x.verdict && y) onlyOther++;
  }
  return { onlyForge, onlyOther, z: round((onlyForge - onlyOther) / Math.sqrt(onlyForge + onlyOther), 2) };
}

/**
 * Coere Forge 4.0 against every other system here. Multiples are rounded
 * down. A lead is clear only when it holds at p < 0.05 in both of Coere
 * Forge's runs; anything else is level.
 */
export function comparison(runs: Map<string, LoadedRun>, ext: External) {
  const run = (id: string) => {
    const r = runs.get(id);
    if (!r) throw new Error(`results/${id} is missing`);
    return r;
  };
  const avg = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  const scored = FORGE4_RUNS.map(run);
  const sums = scored.map(runSummary);
  const live = FORGE4_LIVE_RUNS.map((id) => runSummary(run(id)));
  const tunedOn = (scored[0]!.meta as unknown as { tunedOn: string[] }).tunedOn;
  const split = (tuned: boolean) =>
    scored.map((r) => {
      const mine = r.rows.filter((x) => tunedOn.includes(x.question_id.split(":")[0]!) === tuned);
      return { questions: mine.length, correct: mine.filter((x) => x.verdict).length };
    });
  const p50Ms = avg(live.map((x) => x.p50Ms!));
  const buildSeconds = avg(live.map((x) => x.buildTimeSeconds!));
  const searchSeconds = avg(live.map((x) => x.searchSeconds!));
  const wholeSeconds = buildSeconds + searchSeconds;

  const b = run("f4-run-2").meta.build;
  const listsUsd = (ext.forgeListsUsdPerThousandAdds.value * b.adds) / 1000;
  const buildUsd = b.buildMicros / 1e6 + listsUsd;
  const before = headline(runs, ext);
  const best = sums.reduce((x, y) => (y.correct > x.correct ? y : x));

  const others = Object.fromEntries(
    Object.entries(OTHER_RUNS).map(([key, id]) => {
      const r = run(id);
      const s = runSummary(r);
      const pairs = scored.map((f) => ({ run: f.meta.short, ...paired(f, r) }));
      // Mem0 open source's restarts added conversations again, so it has no clean build time.
      const build = r.meta.system === "mem0-oss" ? null : s.buildTimeSeconds;
      const whole = build === null ? null : build + s.searchSeconds!;
      return [
        key,
        {
          run: id,
          correct: s.correct,
          score: s.accuracy,
          contextTokens: s.contextTokens,
          p50Ms: s.p50Ms,
          p95Ms: s.p95Ms,
          buildSeconds: build,
          searchSeconds: s.searchSeconds,
          wholeSeconds: whole === null ? null : round(whole, 1),
          forgeTimesFaster: whole === null ? null : Math.floor(whole / wholeSeconds),
          forgeSearchTimesFaster: Math.floor((10 * s.p50Ms!) / p50Ms) / 10,
          listPriceUsd: (r.meta.build.listPrice?.usd as number | undefined) ?? null,
          paired: pairs,
          forgeClearlyAhead: pairs.every((x) => x.z > 1.96),
        },
      ];
    }),
  ) as Record<keyof typeof OTHER_RUNS, OtherFigures>;

  return {
    forge: {
      bestScore: best.accuracy,
      bestRun: best.id,
      runs: sums.map((x) => ({ run: x.id, correct: x.correct, score: x.accuracy, contextTokens: x.contextTokens })),
      contextTokens: Math.round(avg(sums.map((x) => x.contextTokens!))),
      tuned: split(true),
      unseen: split(false),
      p50Ms,
      p95Ms: avg(live.map((x) => x.p95Ms!)),
      buildSeconds: Math.round(buildSeconds),
      searchSeconds: round(searchSeconds, 1),
      wholeSeconds: round(wholeSeconds, 1),
      buildUsd,
      buildUsdMetered: b.buildMicros / 1e6,
      buildUsdEstimated: listsUsd,
      usdPerThousandAdds: (buildUsd * 1000) / b.adds,
    },
    others,
    aiCost: {
      mem0OssUsd: ext.mem0OssCleanBuildEstimateUsd.value,
      mem0OssHaikuUsd: before.mem0HaikuCleanUsd,
      mem0PlatformUsd: before.mem0PlatformBuildUsd,
      timesLessThanMem0Oss: Math.floor(ext.mem0OssCleanBuildEstimateUsd.value / buildUsd),
      timesLessThanMem0OssHaiku: Math.floor(before.mem0HaikuCleanUsd / buildUsd),
      timesLessThanMem0Platform: Math.floor(before.mem0PlatformBuildUsd / buildUsd),
      timesLessPerSaveThanMem0Docs: Math.floor(ext.mem0DocsAddCost.value.lowUsdPerThousand / ((buildUsd * 1000) / b.adds)),
    },
  };
}

export interface OtherFigures {
  run: string;
  correct: number;
  score: number;
  contextTokens: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  buildSeconds: number | null;
  searchSeconds: number | null;
  wholeSeconds: number | null;
  forgeTimesFaster: number | null;
  forgeSearchTimesFaster: number;
  listPriceUsd: number | null;
  paired: { run: string; onlyForge: number; onlyOther: number; z: number }[];
  forgeClearlyAhead: boolean;
}
