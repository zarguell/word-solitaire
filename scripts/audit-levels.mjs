#!/usr/bin/env node
// Read-only quality audit for the committed level manifest.
//
//   node scripts/audit-levels.mjs
//
// Reports board shape, move budgets, opening choices, how a simple greedy
// player fares inside the budget, whether the first move has other winnable
// continuations, and content ambiguity. Not part of the build or deploy.

import { readFileSync } from "node:fs";

import { CATEGORIES, CATEGORY_BY_ID } from "../public/js/content.js";
import { ICON_FILES } from "../public/js/icons.js";
import { PICTURE_RATE_PERCENT, buildLevel, difficultyFor, makeFallback, makeRng } from "../public/js/level.js";
import { applyMove, createState, listMoves, solve, solveFrom } from "../public/js/engine.js";

const manifest = JSON.parse(
  readFileSync(new URL("../public/data/levels.json", import.meta.url), "utf8"),
);
const dailyEntries = Object.entries(manifest.daily).sort(([a], [b]) => a.localeCompare(b));
const endlessEntries = Object.entries(manifest.endless).sort(([a], [b]) => Number(a) - Number(b));

const DAILY_GREEDY_SAMPLE = 32;
const ENDLESS_GREEDY_PER_BUCKET = 8;
const GREEDY_SEEDS = 12;
const DEVIATION_DAILY = 8;
const DEVIATION_ENDLESS = 8;
const SOLUTION_NODES = 12000;
const CONTINUATION_NODES = 9000;

const median = (values) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const pct = (value, digits = 0) => `${(value * 100).toFixed(digits)}%`;
const num = (value, digits = 1) => Number(value).toFixed(digits);

function sampleEvenly(items, count) {
  if (count >= items.length) return items;
  if (count <= 1) return [items[0]];
  const picked = [];
  for (let i = 0; i < count; i += 1) {
    picked.push(items[Math.round((i * (items.length - 1)) / (count - 1))]);
  }
  return [...new Set(picked)];
}

function build(mode, key, entry) {
  return buildLevel(mode, key, entry);
}

function budgetOf(level, mode, key) {
  const buffer = difficultyFor(mode, key).buffer;
  const baseline = level.maxMoves - buffer;
  return {
    baseline,
    budget: level.maxMoves,
    slack: buffer,
    slackRatio: baseline > 0 ? buffer / baseline : 0,
  };
}

function boardOf(level) {
  const columns = level.deal.tableau;
  const cards = columns.flat();
  const faceDown = cards.filter((card) => !card.up).length;
  const state = createState(level);
  const legal = listMoves(level, state);
  const exposedCats = columns.filter((column) => {
    const last = column[column.length - 1];
    return last && last.up && level.cards[last.id].kind === "cat";
  }).length;
  return {
    categories: level.categories.length,
    columns: columns.length,
    foundations: level.foundationSlots,
    tableau: cards.length,
    stock: level.deal.stock.length,
    faceDown,
    faceDownRatio: cards.length ? faceDown / cards.length : 0,
    exposedCats,
    openingChoices: exposedCats + (level.deal.stock.length ? 1 : 0),
    legalMoves: legal.length,
  };
}

function aggregate(levels) {
  const boards = levels.map(({ level }) => boardOf(level));
  const budgets = levels.map(({ level, mode, key }) => budgetOf(level, mode, key));
  const pick = (key) => boards.map((board) => board[key]);
  const budgetPick = (key) => budgets.map((budget) => budget[key]);
  return {
    count: levels.length,
    categories: median(pick("categories")),
    columns: median(pick("columns")),
    foundations: median(pick("foundations")),
    tableau: median(pick("tableau")),
    stock: median(pick("stock")),
    faceDownRatio: median(pick("faceDownRatio")),
    exposedCatsMin: Math.min(...pick("exposedCats")),
    openingChoices: median(pick("openingChoices")),
    baseline: median(budgetPick("baseline")),
    budget: median(budgetPick("budget")),
    slack: median(budgetPick("slack")),
    slackRatio: median(budgetPick("slackRatio")),
    baselineRange: [Math.min(...budgetPick("baseline")), Math.max(...budgetPick("baseline"))],
    budgetRange: [Math.min(...budgetPick("budget")), Math.max(...budgetPick("budget"))],
  };
}

function printAggregate(label, aggregateValue) {
  const a = aggregateValue;
  console.log(
    `${label}: ${a.count} levels · ${a.categories} cat / ${a.columns} col / ${a.foundations} slots · ` +
      `tableau ${a.tableau}, stock ${a.stock}, face-down ${pct(a.faceDownRatio)} · ` +
      `budget ${a.budget} (${a.budgetRange[0]}-${a.budgetRange[1]}), baseline ${a.baseline} (${a.baselineRange[0]}-${a.baselineRange[1]}), ` +
      `slack +${a.slack} (${pct(a.slackRatio)}) · opening choices ${a.openingChoices} (min cats ${a.exposedCatsMin})`,
  );
}

function greedyScore(level, state, move) {
  if (move.type === "draw") return 30;
  if (move.type === "recycle") return 10;
  if (move.to.zone === "foundation") {
    const foundation = state.foundations[move.to.slot];
    if (!foundation) return 80;
    const category = level.categoryMap[foundation.categoryId];
    const remaining = category.target - foundation.count;
    return 110 + (remaining === 1 ? 60 : 0);
  }
  let score = 45;
  if (move.from.zone === "tableau") {
    const column = state.tableau[move.from.col];
    if (move.from.index > 0 && !column[move.from.index - 1].up) score += 35;
  }
  if (!state.tableau[move.to.col].length) score = 5;
  return score;
}

function playGreedy(level, seed) {
  const rng = makeRng(seed);
  let state = createState(level);
  while (state.status === "playing") {
    const moves = listMoves(level, state);
    if (!moves.length) return { state, stuck: true };
    let best = null;
    let bestScore = -Infinity;
    for (const move of moves) {
      const score = greedyScore(level, state, move) + rng() * 7;
      if (score > bestScore) {
        bestScore = score;
        best = move;
      }
    }
    const result = applyMove(level, state, best);
    if (!result) return { state, stuck: true };
    state = result.state;
  }
  return { state, stuck: false };
}

function greedySummary(label, levels) {
  let wins = 0;
  let attempts = 0;
  let stuck = 0;
  let used = 0;
  let leftOnWins = 0;
  let winsWithinFour = 0;
  for (const { level } of levels) {
    for (let seed = 1; seed <= GREEDY_SEEDS; seed += 1) {
      const { state, stuck: stuckNow } = playGreedy(level, seed * 7919 + Number(level.seed));
      attempts += 1;
      if (stuckNow) stuck += 1;
      if (state.status === "won") {
        wins += 1;
        leftOnWins += state.movesLeft;
        if (state.movesLeft <= 4) winsWithinFour += 1;
      }
      used += state.movesUsed;
    }
  }
  console.log(
    `${label}: greedy wins ${pct(wins / attempts)} (${wins}/${attempts}) · ` +
      `avg moves used ${num(used / attempts)} · avg left on win ${num(wins ? leftOnWins / wins : 0)} · ` +
      `wins with ≤4 left ${pct(wins ? winsWithinFour / wins : 0)} · stuck ${stuck}`,
  );
}

function actionKey(level, state, move) {
  if (move.type !== "play") return move.type;
  const from =
    move.from.zone === "waste"
      ? "waste"
      : `t${move.from.col}:${state.tableau[move.from.col][move.from.index]?.id}:${move.from.index}`;
  if (move.to.zone === "foundation") {
    const foundation = state.foundations[move.to.slot];
    return `play:${from}->foundation:${foundation ? foundation.categoryId : "open"}`;
  }
  const target = state.tableau[move.to.col];
  return `play:${from}->tableau:${move.to.col}:${target.length ? target[target.length - 1].id : "empty"}`;
}

function firstMoveDeviation(level, nodeLimit = CONTINUATION_NODES) {
  const solution = solve(level, { nodeLimit: SOLUTION_NODES });
  if (!solution) return null;
  const first = solution.path[0];
  const start = createState(level);
  const moves = listMoves(level, start);
  const firstKey = actionKey(level, start, first);
  const alternatives = moves.filter((move) => actionKey(level, start, move) !== firstKey);
  let evaluated = 0;
  let recoverable = 0;
  let unknown = 0;
  for (const move of alternatives) {
    const applied = applyMove(level, start, move);
    if (!applied) continue;
    evaluated += 1;
    if (applied.state.status === "won") {
      recoverable += 1;
      continue;
    }
    const rest = solveFrom(level, applied.state, { nodeLimit });
    if (!rest) {
      unknown += 1;
      continue;
    }
    if (rest.moves <= level.maxMoves - 1) recoverable += 1;
  }
  return {
    first: first.type === "draw" ? "draw" : first.to?.zone === "foundation" ? "foundation" : "tableau",
    evaluated,
    recoverable,
    unknown,
  };
}

console.log(`Manifest ${manifest.generatedAt}: ${dailyEntries.length} dailies (${dailyEntries[0][0]} → ${dailyEntries.at(-1)[0]}), ${endlessEntries.length} endless`);
const safeEntries = [...dailyEntries, ...endlessEntries].filter(([, entry]) => entry.safe).length;
console.log(`Entries needing the safe fallback at build time: ${safeEntries}`);

const dailyLevels = dailyEntries.map(([date, entry]) => ({
  level: build("daily", date, entry),
  mode: "daily",
  key: date,
}));
const endlessLevels = endlessEntries.map(([number, entry]) => ({
  level: build("endless", number, entry),
  mode: "endless",
  key: number,
}));

console.log("\nBoard shape and budget");
printAggregate("dailies", aggregate(dailyLevels));
const buckets = [
  ["endless 1-10", endlessLevels.filter(({ key }) => Number(key) <= 10)],
  ["endless 11-50", endlessLevels.filter(({ key }) => Number(key) > 10 && Number(key) <= 50)],
  ["endless 51-150", endlessLevels.filter(({ key }) => Number(key) > 50 && Number(key) <= 150)],
  ["endless 151-500", endlessLevels.filter(({ key }) => Number(key) > 150)],
];
for (const [label, levels] of buckets) printAggregate(label, aggregate(levels));

console.log("\nSimple greedy player (foundation-first, then opens, stacks, draws; random tie-breaks)");
greedySummary("dailies", sampleEvenly(dailyLevels, DAILY_GREEDY_SAMPLE));
for (const [label, levels] of buckets) {
  greedySummary(label, sampleEvenly(levels, ENDLESS_GREEDY_PER_BUCKET));
}

console.log("\nFirst-move deviation (solve the position after a move other than the optimal first move)");
const deviationSample = [
  ...sampleEvenly(dailyLevels, DEVIATION_DAILY),
  ...sampleEvenly(endlessLevels.filter(({ key }) => Number(key) <= 50), Math.floor(DEVIATION_ENDLESS / 2)),
  ...sampleEvenly(endlessLevels.filter(({ key }) => Number(key) > 50), Math.ceil(DEVIATION_ENDLESS / 2)),
];
let deviationLevels = 0;
let deviationAlternatives = 0;
let deviationRecoverable = 0;
let deviationUnknown = 0;
let levelsWithAny = 0;
const firstMoveTypes = new Map();
for (const { level } of deviationSample) {
  const result = firstMoveDeviation(level);
  if (!result) continue;
  deviationLevels += 1;
  firstMoveTypes.set(result.first, (firstMoveTypes.get(result.first) || 0) + 1);
  deviationAlternatives += result.evaluated;
  deviationRecoverable += result.recoverable;
  deviationUnknown += result.unknown;
  if (result.recoverable > 0) levelsWithAny += 1;
}
console.log(
  `sampled ${deviationLevels} levels · optimal first move types ${JSON.stringify(Object.fromEntries(firstMoveTypes))} · ` +
    `alternative moves that still win in budget ${pct(deviationAlternatives ? deviationRecoverable / deviationAlternatives : 0)} ` +
    `(${deviationRecoverable}/${deviationAlternatives}, ${deviationUnknown} unknown) · ` +
    `levels with at least one winnable alternative ${pct(deviationLevels ? levelsWithAny / deviationLevels : 0)}`,
);

console.log("\nContent");
const categoryFrequency = new Map();
const duplicateLevels = [];
const dailyCategories = dailyLevels.map(({ level }) => new Set(level.categories.map((category) => category.id)));
for (const { level, key } of dailyLevels) {
  for (const category of level.categories) {
    categoryFrequency.set(category.id, (categoryFrequency.get(category.id) || 0) + 1);
  }
  const byLabel = new Map();
  for (const category of level.categories) {
    for (const word of CATEGORY_BY_ID[category.id].words) {
      if (!byLabel.has(word)) byLabel.set(word, new Set());
      byLabel.get(word).add(category.id);
    }
  }
  const duplicates = [...byLabel.entries()].filter(([, ids]) => ids.size > 1);
  if (duplicates.length) duplicateLevels.push({ key, duplicates });
}
const frequencies = [...categoryFrequency.values()].sort((a, b) => b - a);
const sortedCategories = [...categoryFrequency.entries()].sort((a, b) => b[1] - a[1]);
console.log(
  `categories used in dailies: ${categoryFrequency.size}/${CATEGORIES.length} · ` +
    `most ${sortedCategories.slice(0, 4).map(([id, n]) => `${CATEGORY_BY_ID[id].title} ${n}`).join(", ")} · ` +
    `least ${sortedCategories.slice(-4).map(([id, n]) => `${CATEGORY_BY_ID[id].title} ${n}`).join(", ")} (median ${median(frequencies)})`,
);
const overlaps = [];
let zeroOverlap = 0;
for (let i = 1; i < dailyCategories.length; i += 1) {
  let overlap = 0;
  for (const id of dailyCategories[i]) if (dailyCategories[i - 1].has(id)) overlap += 1;
  overlaps.push(overlap);
  if (!overlap) zeroOverlap += 1;
}
console.log(
  `consecutive daily category overlap: avg ${num(overlaps.reduce((sum, n) => sum + n, 0) / overlaps.length, 2)}, ` +
    `max ${Math.max(...overlaps)}, days with none ${zeroOverlap}/${overlaps.length}`,
);
console.log(
  `levels with a duplicated word label across two selected categories: ${duplicateLevels.length}/${dailyLevels.length} ` +
    `(${pct(duplicateLevels.length / dailyLevels.length)})`,
);
for (const sample of duplicateLevels.slice(0, 5)) {
  console.log(
    `  ${sample.key}: ` +
      sample.duplicates
        .map(([word, ids]) => `${word} (${[...ids].map((id) => CATEGORY_BY_ID[id].title).join(" / ")})`)
        .join("; "),
  );
}
const allWords = CATEGORIES.flatMap((category) => category.words);
const longest = [...new Set(allWords)].sort((a, b) => b.length - a.length).slice(0, 8);
const wordLengths = CATEGORIES.flatMap((category) => category.words.map((word) => word.length));
console.log(
  `word labels: ${allWords.length} cards from ${new Set(allWords).size} unique words · ` +
    `avg length ${num(wordLengths.reduce((sum, n) => sum + n, 0) / wordLengths.length, 1)} · longest ${longest.join(", ")}`,
);
const wordCounts = { 4: 0, 5: 0, 6: 0 };
for (const category of CATEGORIES) wordCounts[category.words.length] += 1;
console.log(`category sizes: 4 words ${wordCounts[4]}, 5 words ${wordCounts[5]}, 6 words ${wordCounts[6]}`);
const iconWords = new Set(Object.keys(ICON_FILES));
const iconCategories = CATEGORIES.filter((category) => category.words.some((word) => iconWords.has(word)));
console.log(
  `picture cards: ${iconWords.size}/${new Set(allWords).size} words mapped · ` +
    `${PICTURE_RATE_PERCENT}% picture rate · ` +
    `${iconCategories.length}/${CATEGORIES.length} categories have at least one mapped word`,
);

console.log("\nBeyond the manifest (procedural safe fallback)");
const fallback = makeFallback("endless", 501);
const fallbackBoard = boardOf(fallback);
const fallbackBudget = fallback.maxMoves;
const fallbackSolution = solve(fallback, { nodeLimit: 15000 });
console.log(
  `endless 501: ${fallback.source} · ${fallbackBoard.categories} cat / ${fallbackBoard.columns} col / ` +
    `${fallbackBoard.foundations} slots · tableau ${fallbackBoard.tableau}, stock ${fallbackBoard.stock}, ` +
    `face-down ${pct(fallbackBoard.faceDownRatio)} · exposed cats ${fallbackBoard.exposedCats} · ` +
    `budget ${fallbackBudget}, baseline ${fallback.baseline ?? "?"} · solver ${fallbackSolution ? `wins in ${fallbackSolution.moves}` : "not solved"}`,
);
const dailyFallback = makeFallback("daily", "2030-01-01");
console.log(
  `daily 2030-01-01: ${dailyFallback.source} · budget ${dailyFallback.maxMoves} · baseline ${dailyFallback.baseline ?? "?"}`,
);
