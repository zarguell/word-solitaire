// Shared level generation for the manifest builder.
import { CATEGORIES } from "../../public/js/content.js";
import {
  buildLevel,
  difficultyFor,
  hashString,
  makeRng,
  seedFor,
  selectCategories,
} from "../../public/js/level.js";
import { applyMove, createState, solve } from "../../public/js/engine.js";

export const MAX_ATTEMPTS = 16;

const known = new Set(CATEGORIES.map((category) => category.id));

function entryFor(seed, categories) {
  return { s: seed, c: categories.map((category) => category.id) };
}

export function generate(mode, key, recent = []) {
  const params = difficultyFor(mode, key);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const seed = seedFor(mode, key, attempt);
    const categories = selectCategories(makeRng(seed), params.categories, recent);
    const entry = entryFor(seed, categories);
    if (!categories.every((category) => known.has(category.id))) {
      throw new Error(`unknown category for ${mode}:${key}`);
    }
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
  const categories = selectCategories(makeRng(seed), params.categories, recent);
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
