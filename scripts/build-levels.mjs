// Precomputes the level manifest. Every natural deal is run through the
// headless solver; deals that do not solve are discarded and the next attempt
// is tried. The last resort is the solvable-by-construction safe deal.
//
//   node scripts/build-levels.mjs [--days 1096] [--endless 500]
//
// Output: public/data/levels.json (committed; the client only needs this file).

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { CATEGORIES } from "../public/js/content.js";
import {
  buildLevel,
  difficultyFor,
  hashString,
  makeRng,
  dailyNumber,
  seedFor,
  selectCategories,
} from "../public/js/level.js";
import { applyMove, createState, solve } from "../public/js/engine.js";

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
const MAX_ATTEMPTS = 16;

function addDays(date, days) {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day) + days * 86400000).toISOString().slice(0, 10);
}

const known = new Set(CATEGORIES.map((category) => category.id));

function entryFor(seed, categories) {
  return { s: seed, c: categories.map((category) => category.id) };
}

function generate(mode, key) {
  const params = difficultyFor(mode, key);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const seed = seedFor(mode, key, attempt);
    const categories = selectCategories(makeRng(seed), params.categories);
    const entry = entryFor(seed, categories);
    const level = buildLevel(mode, key, { ...entry, m: 1 });
    const started = Date.now();
    const solution = solve(level, { nodeLimit: 9000 });
    const elapsed = Date.now() - started;
    if (solution) {
      let replay = createState({ ...level, maxMoves: 100000 });
      for (const move of solution.path) {
        const applied = applyMove(level, replay, move);
        if (!applied) throw new Error(`solver path rejected at ${mode}:${key}`);
        replay = applied.state;
      }
      if (replay.cleared.length !== level.categories.length) {
        throw new Error(`solver path did not clear ${mode}:${key}`);
      }
      if (solution.path.length !== solution.moves) {
        throw new Error(`solver path length mismatch at ${mode}:${key}`);
      }
      return {
        entry: { ...entry, m: solution.moves + params.buffer },
        info: {
          source: "natural",
          attempt,
          baseline: solution.moves,
          nodes: solution.nodes,
          ms: elapsed,
          cards: Object.keys(level.cards).length,
          categories: categories.length,
        },
      };
    }
  }

  const seed = hashString(`word-solitaire:fallback:${mode}:${key}`);
  const categories = selectCategories(makeRng(seed), params.categories);
  const level = buildLevel(mode, key, { ...entryFor(seed, categories), safe: 1, m: undefined });
  return {
    entry: { s: seed, m: level.maxMoves, c: categories.map((category) => category.id), safe: 1 },
    info: {
      source: "safe",
      attempt: MAX_ATTEMPTS,
      baseline: level.baseline,
      nodes: 0,
      ms: 0,
      cards: Object.keys(level.cards).length,
      categories: categories.length,
    },
  };
}

function run(label, mode, keys) {
  const entries = {};
  const stats = { natural: 0, safe: 0, attempts: 0, ms: 0, maxMs: 0, baseline: 0 };
  for (const key of keys) {
    const { entry, info } = generate(mode, key);
    entries[String(key)] = entry;
    stats[info.source] += 1;
    stats.attempts += info.attempt;
    stats.ms += info.ms;
    stats.maxMs = Math.max(stats.maxMs, info.ms);
    stats.baseline += info.baseline;
    if (stats[info.source] === 1 || (stats.natural + stats.safe) % 50 === 0) {
      process.stdout.write(
        `${label} ${key}: ${info.source}${info.source === "natural" ? ` attempt ${info.attempt}` : ""} ` +
          `baseline ${info.baseline} maxMoves ${entry.m} (${info.ms}ms, ${info.nodes} nodes)\n`,
      );
    }
  }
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
      `retries ${stats.attempts} | solve ${(stats.ms / 1000).toFixed(1)}s | ` +
      `max ${stats.maxMs}ms | avg baseline ${(stats.baseline / total).toFixed(1)}`,
  );
};
summarize("daily", daily.stats);
summarize("endless", endless.stats);
console.log(`Wrote ${outPath} (${(JSON.stringify(manifest).length / 1024).toFixed(0)} KiB)`);
