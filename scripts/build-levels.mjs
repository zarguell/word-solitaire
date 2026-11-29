// Precomputes the level manifest. Every natural deal is run through the
// headless solver; deals that do not solve are discarded and the next attempt
// is tried. The last resort is the solvable-by-construction safe deal.
//
// Levels are generated in parallel worker threads (one batch per CPU), then
// merged in key order so the output stays deterministic.
//
//   node scripts/build-levels.mjs [--days 1096] [--endless 500]
//
// Output: public/data/levels.json (committed; the client only needs this file).

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";

const here = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(here, "../public/data/levels.json");

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? Number(args[index + 1]) : fallback;
};
const DAILY_START = "2026-11-28";
const DAYS = flag("--days", 1096);
const ENDLESS = flag("--endless", 500);
const WORKERS = Math.max(1, Math.min(availableParallelism(), 8));

function addDays(date, days) {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day) + days * 86400000).toISOString().slice(0, 10);
}

function chunks(keys, parts) {
  const size = Math.ceil(keys.length / parts);
  const out = [];
  for (let i = 0; i < keys.length; i += size) out.push(keys.slice(i, i + size));
  return out;
}

function generateInWorker(mode, keys) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./build-worker.mjs", import.meta.url), {
      workerData: { mode, keys },
    });
    let settled = false;
    worker.once("message", (message) => {
      settled = true;
      resolve(message);
    });
    worker.once("error", (error) => {
      settled = true;
      reject(error);
    });
    worker.once("exit", (code) => {
      if (!settled && code !== 0) reject(new Error(`build worker exited with ${code}`));
    });
  });
}

async function run(label, mode, keys) {
  const entries = {};
  const stats = { natural: 0, safe: 0, attempts: 0, ms: 0, maxMs: 0, baseline: 0 };
  const parts = Math.min(WORKERS, keys.length);
  console.log(`${label}: ${keys.length} levels across ${parts} workers`);
  const batches = await Promise.all(
    chunks(keys, parts).map((part) => generateInWorker(mode, part)),
  );
  for (const batch of batches) {
    for (const { key, entry, info } of batch) {
      entries[String(key)] = entry;
      stats[info.source] += 1;
      stats.attempts += info.attempt;
      stats.ms += info.ms;
      stats.maxMs = Math.max(stats.maxMs, info.ms);
      stats.baseline += info.baseline;
      if (stats[info.source] === 1 || (stats.natural + stats.safe) % 100 === 0) {
        console.log(
          `${label} ${key}: ${info.source}${info.source === "natural" ? ` attempt ${info.attempt}` : ""} ` +
            `baseline ${info.baseline} maxMoves ${entry.m} (${info.ms}ms, ${info.nodes} nodes)`,
        );
      }
    }
  }
  // Keep the manifest's keys in deterministic order regardless of worker order.
  const ordered = {};
  for (const key of keys) ordered[String(key)] = entries[String(key)];
  return { entries: ordered, stats };
}

const dailyDates = [];
for (let i = 0; i < DAYS; i += 1) dailyDates.push(addDays(DAILY_START, i));
const endlessKeys = Array.from({ length: ENDLESS }, (_, i) => i + 1);

console.log(`Generating ${dailyDates.length} dailies and ${endlessKeys.length} endless levels...`);
const daily = await run("daily", "daily", dailyDates);
const endless = await run("endless", "endless", endlessKeys);

const manifest = {
  version: 1,
  generatedAt: new Date().toISOString(),
  dailyFrom: DAILY_START,
  dailyTo: dailyDates[dailyDates.length - 1],
  everyday: dailyDates.length,
  endlessMax: endlessKeys.length,
  daily: daily.entries,
  endless: endless.entries,
};

writeFileSync(outPath, JSON.stringify(manifest) + "\n");

const summarize = (label, stats) => {
  const total = stats.natural + stats.safe;
  console.log(
    `${label}: ${total} levels | natural ${stats.natural} safe ${stats.safe} | ` +
      `retries ${stats.attempts} | solve ${(stats.ms / 1000).toFixed(1)}s | ` +
      `max ${stats.maxMs}ms | avg baseline ${(stats.baseline / total).toFixed(1)}`,
  );
};
summarize("daily", daily.stats);
summarize("endless", endless.stats);
console.log(`Wrote ${outPath} (${(JSON.stringify(manifest).length / 1024).toFixed(0)} KiB)`);
