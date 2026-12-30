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
  startedAt: string;
  finishedAt: string;
  concurrency: number;
  build: Record<string, any>;
}

export interface LoadedRun {
  meta: RunMeta;
  rows: Row[];
  platformTimings?: { addRequestMs: number[]; searchableMs: number[]; eventLatencyMs: number[] };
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
  return { meta, rows: readRows(items), ...(existsSync(t) ? { platformTimings: JSON.parse(gunzipSync(readFileSync(t)).toString("utf8")) } : {}) };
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
  return {
    id: r.meta.id,
    system: r.meta.system,
    questions: rows.length,
    correct,
    accuracy: (100 * correct) / rows.length,
    categories,
    p50Ms: percentile(lat, 50),
    p95Ms: percentile(lat, 95),
    contextTokens: Math.round(rows.reduce((s, x) => s + x.context_tokens, 0) / rows.length),
    memoriesPerQuestion: mean((x) => x.memories),
    f1: mean((x) => x.f1),
    bleu1: mean((x) => x.bleu1),
    answerJudgeMicros: rows.reduce((s, x) => s + x.answer_micros + x.judge_micros, 0),
    startedAt: r.meta.startedAt,
    finishedAt: r.meta.finishedAt,
    fullRunSeconds: Math.round((Date.parse(r.meta.finishedAt) - Date.parse(r.meta.startedAt)) / 1000),
    concurrency: r.meta.concurrency,
    buildTimeSeconds: Math.round(buildTimeSeconds(r)),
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
 * running more conversations side by side.
 */
export function buildTimeSeconds(r: LoadedRun): number {
  const start = Date.parse(r.meta.startedAt);
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  for (const x of r.rows) {
    const u = x.question_id.split(":")[0]!;
    first.set(u, Math.min(first.get(u) ?? Infinity, x.saved_at_ms));
    last.set(u, Math.max(last.get(u) ?? -Infinity, x.saved_at_ms));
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
  return order.reduce((s, u) => s + (first.get(u)! - starts.get(u)!), 0) / 1000;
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
}

/** The site's headline figures, each computed the way its source file computes it. */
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
  const buildTimeForge = Math.round(forge.reduce((a, r) => a + r.buildTimeSeconds, 0) / forge.length);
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
    forgeContextTokens: Math.round(forge.reduce((a, r) => a + r.contextTokens, 0) / forge.length),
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
    buildTimeSpeedup: Math.round(platform.buildTimeSeconds / buildTimeForge),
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
