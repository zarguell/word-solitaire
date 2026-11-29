// Precomputes the level manifest. Every natural deal is run through the
// headless solver; deals that do not solve are discarded and the next attempt
// is tried. The last resort is the solvable-by-construction safe deal.
//
// Results are cached in scripts/.level-cache.json keyed by a fingerprint of
// the rules (engine + level + content sources). Editing any of those
// invalidates the cache, so a rebuild only re-solves what actually changed.
//
//   node scripts/build-levels.mjs [--days 1096] [--endless 500] [--fresh]
//
// Output: public/data/levels.json (committed; the client only needs this file).

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { generate } from "./lib/generate-level.mjs";
import { CATEGORY_REPEAT_WINDOW } from "../public/js/level.js";

const here = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(here, "../public/data/levels.json");
const cachePath = resolve(here, ".level-cache.json");

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? Number(args[index + 1]) : fallback;
};
const DAILY_START = "2026-11-28";
const DAYS = flag("--days", 1096);
const ENDLESS = flag("--endless", 500);
const FRESH = args.includes("--fresh");

const RULE_FILES = [
  "../public/js/engine.js",
  "../public/js/level.js",
  "../public/js/content.js",
];

function rulesFingerprint() {
  const hash = createHash("sha256");
  for (const relative of RULE_FILES) {
    hash.update(readFileSync(resolve(here, relative)));
  }
  return hash.digest("hex").slice(0, 16);
}

function loadCache(rules) {
  if (FRESH) return { version: 2, rules, levels: {} };
  try {
    const parsed = JSON.parse(readFileSync(cachePath, "utf8"));
    if (parsed.rules === rules && parsed.version === 2) return parsed;
    console.log("Cache rules changed; re-solving every level.");
  } catch {
    console.log("No usable level cache; solving every level.");
  }
  return { version: 2, rules, levels: {} };
}

function saveCache(cache) {
  mkdirSync(dirname(cachePath), { recursive: true });
  const temp = `${cachePath}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(cache)}\n`);
  renameSync(temp, cachePath);
}

function addDays(date, days) {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day) + days * 86400000).toISOString().slice(0, 10);
}

const rules = rulesFingerprint();
const cache = loadCache(rules);

function run(label, mode, keys) {
  const entries = {};
  const stats = {
    natural: 0,
    safe: 0,
    cached: 0,
    attempts: 0,
    ms: 0,
    maxMs: 0,
    baseline: 0,
  };
  let solved = 0;
  // Rolling history so a category stays off the board for the repeat window.
  const history = [];

  for (const key of keys) {
    const id = `${mode}:${key}`;
    const hit = cache.levels[id];
    let record;
    if (hit && hit.entry && hit.info) {
      record = hit;
      stats.cached += 1;
      stats[hit.info.source] += 1;
      stats.baseline += hit.info.baseline;
    } else {
      record = generate(mode, key, history.slice());
      cache.levels[id] = record;
      solved += 1;
      stats[record.info.source] += 1;
      stats.attempts += record.info.attempt;
      stats.ms += record.info.ms;
      stats.baseline += record.info.baseline;
      stats.maxMs = Math.max(stats.maxMs, record.info.ms);
      if (solved % 100 === 0) {
        saveCache(cache);
        console.log(
          `${label}: solved ${solved} (${stats.cached} cached) · ${key} ` +
            `${record.info.source}${record.info.source === "natural" ? ` attempt ${record.info.attempt}` : ""} ` +
            `baseline ${record.info.baseline} (${record.info.ms}ms)`,
        );
      }
    }
    entries[String(key)] = record.entry;
    history.push(...record.entry.c);
    while (history.length > CATEGORY_REPEAT_WINDOW * 6) history.shift();
  }
  saveCache(cache);
  return { entries, stats };
}

const dailyDates = [];
for (let i = 0; i < DAYS; i += 1) dailyDates.push(addDays(DAILY_START, i));
const endlessKeys = Array.from({ length: ENDLESS }, (_, i) => i + 1);

console.log(`Generating ${dailyDates.length} dailies and ${endlessKeys.length} endless levels...`);
const daily = run("daily", "daily", dailyDates);
const endless = run("endless", "endless", endlessKeys);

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
      `cached ${stats.cached} solved ${total - stats.cached} | ` +
      `retries ${stats.attempts} | solve ${(stats.ms / 1000).toFixed(1)}s | ` +
      `max ${stats.maxMs}ms | avg baseline ${(stats.baseline / total).toFixed(1)}`,
  );
};
console.log(`Rules ${rules}`);
summarize("daily", daily.stats);
summarize("endless", endless.stats);
console.log(`Wrote ${outPath} (${(JSON.stringify(manifest).length / 1024).toFixed(0)} KiB)`);
