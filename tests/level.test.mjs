import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { CATEGORIES, CATEGORY_BY_ID } from "../public/js/content.js";
import {
  buildLevel,
  dailyNumber,
  difficultyFor,
  makeFallback,
  selectCategories,
  CATEGORY_REPEAT_WINDOW,
  makeRng,
  seedFor,
} from "../public/js/level.js";
import { applyMove, createState, solve } from "../public/js/engine.js";

const manifest = JSON.parse(readFileSync(new URL("../public/data/levels.json", import.meta.url), "utf8"));

test("content ids are unique and every category has 4-6 words", () => {
  const ids = new Set();
  for (const category of CATEGORIES) {
    assert.ok(!ids.has(category.id), `duplicate category id ${category.id}`);
    ids.add(category.id);
    assert.ok(category.title && category.theme, `category ${category.id} is missing a title or theme`);
    assert.ok(category.words.length >= 4 && category.words.length <= 6, `${category.id} has ${category.words.length} words`);
    for (const word of category.words) {
      assert.ok(typeof word === "string" && word.trim().length > 0, `${category.id} has an empty word`);
      assert.ok(!word.includes(";") && !word.includes(","), `${category.id}: awkward word ${word}`);
    }
  }
  assert.equal(CATEGORY_BY_ID[CATEGORIES[0].id], CATEGORIES[0]);
});

test("daily numbers are stable", () => {
  assert.equal(dailyNumber("2026-01-01"), 1);
  assert.equal(dailyNumber("2026-11-28"), 332);
  assert.equal(dailyNumber("2027-01-01"), 366);
});

test("a board is byte-identical for the same entry", () => {
  const entry = manifest.endless["1"];
  const a = buildLevel("endless", 1, entry);
  const b = buildLevel("endless", 1, entry);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(a.fingerprint, b.fingerprint);
});

test("manifest entries carry the categories the builder settled on", () => {
  // Selection now depends on the previous levels (CATEGORY_REPEAT_WINDOW), so
  // the client cannot re-derive it from the seed alone — it reads the entry.
  for (const key of ["1", "2", "3"]) {
    const entry = manifest.endless[key];
    const level = buildLevel("endless", key, entry);
    assert.deepEqual(level.categories.map((category) => category.id), entry.c);
    assert.equal(level.maxMoves, entry.m);
    assert.equal(level.categories.length, difficultyFor("endless", key).categories);
  }
});

test("no category repeats inside the repeat window", () => {
  const lastSeen = new Map();
  for (let key = 1; key <= 500; key += 1) {
    for (const id of manifest.endless[String(key)].c) {
      const previous = lastSeen.get(id);
      if (previous !== undefined) {
        assert.ok(
          key - previous >= CATEGORY_REPEAT_WINDOW,
          `${id} repeated after ${key - previous} levels at level ${key}`,
        );
      }
      lastSeen.set(id, key);
    }
  }
});

test("manifest levels are solvable and the recorded baseline fits the budget", () => {
  for (const key of ["1", "2", "3"]) {
    const entry = manifest.endless[key];
    assert.ok(entry, `endless ${key} missing from the manifest`);
    const level = buildLevel("endless", key, entry);
    const solution = solve(level, { nodeLimit: 15000 });
    assert.ok(solution, `endless ${key} is not solvable`);
    assert.ok(solution.moves <= level.maxMoves, `endless ${key} budget ${level.maxMoves} < baseline ${solution.moves}`);
    const state = createState({ ...level, maxMoves: 100000 });
    let replay = state;
    for (const move of solution.path) {
      const result = applyMove(level, replay, move);
      assert.ok(result, `replay rejected a move in endless ${key}`);
      replay = result.state;
    }
    assert.equal(replay.status, "won", `replay did not win endless ${key}`);
  }
});

test("the procedural fallback is solvable beyond the manifest window", () => {
  const level = makeFallback("endless", 9999);
  assert.equal(level.source, "safe");
  const solution = solve(level, { nodeLimit: 15000 });
  assert.ok(solution);
  assert.ok(level.maxMoves >= solution.moves);
  const state = createState({ ...level, maxMoves: 100000 });
  let replay = state;
  for (const move of solution.path) {
    const result = applyMove(level, replay, move);
    assert.ok(result);
    replay = result.state;
  }
  assert.equal(replay.status, "won");
});

test("every daily in the manifest is available for its date", () => {
  for (const date of Object.keys(manifest.daily)) {
    assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
    const entry = manifest.daily[date];
    assert.ok(entry.s && Array.isArray(entry.c) && entry.m > 0, `daily ${date} entry is incomplete`);
  }
  const first = buildLevel("daily", "2026-11-28", manifest.daily["2026-11-28"]);
  assert.equal(first.foundationSlots, 4);
  assert.ok(first.categories.length >= 4);
});

test("endless difficulty climbs", () => {
  const early = difficultyFor("endless", 1);
  const late = difficultyFor("endless", 80);
  assert.ok(late.faceDown > early.faceDown);
  assert.ok(late.buffer <= early.buffer);
  assert.ok(late.categories >= early.categories);
});

test("bad entries fall back instead of throwing", () => {
  const level = buildLevel("daily", "2030-01-01", { s: 1, m: 10, c: ["does-not-exist"] });
  assert.equal(level.source, "safe");
  assert.equal(level.mode, "daily");
  assert.equal(level.key, "2030-01-01");
});

test("seedFor is deterministic per attempt", () => {
  assert.equal(seedFor("endless", 4, 0), seedFor("endless", 4, 0));
  assert.notEqual(seedFor("endless", 4, 0), seedFor("endless", 4, 1));
});
