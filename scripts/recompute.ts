import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { comparison, headline, loadResults, loadRun, runSummary, systemUse, type External } from "../src/figures.ts";

/**
 * npm run recompute              every run in results/: writes each run's summary.json and results/figures.json
 * npm run recompute -- runs/<id> one run of your own: prints its summary
 */

const dir = process.argv[2];
if (dir) {
  const run = loadRun(dir);
  console.log(JSON.stringify({ ...runSummary(run), memorySystem: systemUse(run.meta as unknown as Record<string, unknown>) }, null, 2));
} else {
  const runs = loadResults("results");
  for (const [short, r] of runs) writeFileSync(join("results", short, "summary.json"), `${JSON.stringify(runSummary(r), null, 2)}\n`);
  const ext = JSON.parse(readFileSync("results/external-inputs.json", "utf8")) as External;
  const figures = { ...headline(runs, ext), forge4: comparison(runs, ext) };
  writeFileSync("results/figures.json", `${JSON.stringify(figures, null, 2)}\n`);
  const s = (id: string) => runSummary(runs.get(id)!);
  console.log("run       system          correct  accuracy  p50 ms  p95 ms  tokens  build s  search s");
  for (const id of runs.keys()) {
    const x = s(id);
    console.log(`${id}  ${x.system.padEnd(14)}  ${String(x.correct).padStart(7)}  ${x.accuracy.toFixed(2).padStart(8)}  ${String(x.p50Ms ?? "-").padStart(6)}  ${String(x.p95Ms ?? "-").padStart(6)}  ${String(x.contextTokens).padStart(6)}  ${String(x.buildTimeSeconds ?? "-").padStart(7)}  ${String(x.searchSeconds ?? "-").padStart(8)}`);
  }
  const { forge, others } = figures.forge4;
  console.log(`\nCoere Forge 4.0: best of 2 runs ${forge.bestScore.toFixed(1)} (${forge.bestRun}), build ${forge.buildSeconds} s, build and search ${Math.round(forge.wholeSeconds)} s, about $${forge.buildUsd.toFixed(2)} of AI to build`);
  for (const [name, o] of Object.entries(others))
    console.log(`  ${name.padEnd(13)} ${o.score.toFixed(1)}  z ${o.paired.map((p) => p.z.toFixed(2)).join(" / ")}  ${o.forgeClearlyAhead ? "Coere Forge clearly ahead" : "level"}${o.forgeTimesFaster ? `; build and search ${Math.round(o.wholeSeconds!)} s, ${o.forgeTimesFaster}x Coere Forge's` : ""}`);
  console.log("Wrote results/*/summary.json and results/figures.json");
}
