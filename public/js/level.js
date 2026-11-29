// Deterministic level construction. The same seed, difficulty and category
// list always produce the same board in the browser, in Node (build script)
// and in tests. Levels that ship in the manifest were solver-verified; the
// procedural fallback is solvable by construction.

import { CATEGORIES, CATEGORY_BY_ID } from "./content.js";
import { ICON_FILES } from "./icons.js";

// Picture cards are a minority: only this share of mapped words renders its
// icon, so most cards stay readable words. The choice is stable per word.
export const PICTURE_RATE_PERCENT = 30;

function pictureFor(word) {
  const icon = ICON_FILES[word];
  if (!icon) return null;
  return hashString(`picture:${word}`) % 100 < PICTURE_RATE_PERCENT ? icon : null;
}

export const DAILY_EPOCH = Date.UTC(2026, 0, 1);
export const DAY_MS = 86400000;

export function hashString(text) {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function makeRng(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(list, rng) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function utcDate(ms = Date.now()) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function dailyNumber(date) {
  const [year, month, day] = date.split("-").map(Number);
  return Math.floor((Date.UTC(year, month - 1, day) - DAILY_EPOCH) / DAY_MS) + 1;
}

export function difficultyFor(mode, key) {
  if (mode === "daily") {
    return {
      categories: 5,
      columns: 4,
      foundations: 4,
      faceDown: 0.46,
      buffer: 9,
      hints: 3,
      undos: 5,
    };
  }
  const n = Math.max(1, Math.floor(Number(key) || 1));
  return {
    categories: n <= 15 ? 5 : 6,
    columns: n >= 16 ? 5 : 4,
    foundations: 4,
    faceDown: Math.min(0.58, 0.38 + (n - 1) * 0.005),
    buffer: Math.max(6, 15 - Math.floor((n - 1) / 5)),
    hints: 3,
    undos: 5,
  };
}

export function seedFor(mode, key, attempt = 0) {
  return hashString(`word-solitaire:${mode}:${key}:${attempt}`);
}

/**
 * How many levels a category is kept off the board after it appears. With 6
 * categories per board that needs 6*20 = 120 distinct categories available;
 * the pool currently has more, so the window is normally satisfiable. When it
 * is not, the least recently seen categories come back first instead of
 * breaking.
 */
export const CATEGORY_REPEAT_WINDOW = 20;

/**
 * Pick `count` categories for one board.
 *
 * `recent` is the categories used by the previous CATEGORY_REPEAT_WINDOW
 * levels, oldest first; those are avoided. Shuffling the flat category pool
 * (not the themes) gives every category the same chance regardless of how many
 * siblings share its theme — the earlier round-robin over themes gave a
 * category in a four-category theme 44% more airtime than one in a
 * six-category theme.
 */
export function selectCategories(rng, count, recent = []) {
  const seenAt = new Map();
  recent.forEach((id, index) => {
    if (!seenAt.has(id)) seenAt.set(id, index);
  });

  const fresh = shuffle(
    CATEGORIES.filter((category) => !seenAt.has(category.id)),
    rng,
  );
  // Blocked categories return oldest-first, so a repeat is as late as possible.
  const stale = shuffle(
    CATEGORIES.filter((category) => seenAt.has(category.id)),
    rng,
  ).sort((a, b) => seenAt.get(a.id) - seenAt.get(b.id));
  const order = [...fresh, ...stale];

  const picked = [];
  const themes = new Set();

  // Prefer one category per theme, so a board never repeats a theme.
  for (const category of order) {
    if (picked.length >= count) break;
    if (themes.has(category.theme)) continue;
    themes.add(category.theme);
    picked.push(category);
  }
  // More categories than themes: fill from the rest in the same order.
  if (picked.length < count) {
    const chosen = new Set(picked.map((category) => category.id));
    for (const category of order) {
      if (picked.length >= count) break;
      if (!chosen.has(category.id)) picked.push(category);
    }
  }
  return picked;
}

function makeCards(categories) {
  const cards = {};
  for (const category of categories) {
    cards[`c:${category.id}`] = {
      id: `c:${category.id}`,
      kind: "cat",
      label: category.title,
      categoryId: category.id,
      theme: category.theme,
    };
    category.words.forEach((word, index) => {
      const id = `w:${category.id}:${index}`;
      cards[id] = { id, kind: "word", label: word, categoryId: category.id, theme: category.theme, icon: pictureFor(word) };
    });
  }
  return cards;
}

function columnSizes(tableauTotal, columns) {
  const sizes = new Array(columns).fill(Math.floor(tableauTotal / columns));
  let remainder = tableauTotal - sizes.reduce((sum, n) => sum + n, 0);
  for (let i = 0; i < columns && remainder > 0; i += 1) {
    sizes[i] += 1;
    remainder -= 1;
  }
  // Stagger neighbouring columns so the tableau does not look like a grid.
  for (let i = 1; i < columns; i += 2) {
    if (sizes[i] > 2 && sizes[i - 1] < 10) {
      sizes[i] -= 1;
      sizes[i - 1] += 1;
    }
  }
  return sizes;
}

/**
 * A board whose first view has no exposed category card forces a blind stock
 * draw. First make sure two category cards are on the tableau at all (they can
 * otherwise be dealt into the stock), then promote them to exposed column ends.
 * Deals are re-solved after this, so it can only reject more candidates, never
 * ship a winnable-looking dead board.
 */
function ensureTableauCategories(tableau, deck, cards, rng, wanted = 2) {
  const catColumns = new Map();
  const wordSlots = [];
  const tableauIds = new Set();
  tableau.forEach((column, colIndex) => {
    column.forEach((card, index) => {
      tableauIds.add(card.id);
      if (!card.up) return;
      if (cards[card.id].kind === "cat") {
        catColumns.set(colIndex, (catColumns.get(colIndex) || 0) + 1);
      } else {
        wordSlots.push({ col: colIndex, index });
      }
    });
  });
  if (catColumns.size >= wanted) return;

  const slotByColumn = new Map();
  for (const slot of shuffle(wordSlots, rng)) {
    if (!slotByColumn.has(slot.col)) slotByColumn.set(slot.col, slot);
  }

  // Move a surplus category card into a column with none.
  for (const [colIndex, count] of [...catColumns.entries()]) {
    if (catColumns.size >= wanted) break;
    if (count < 2) continue;
    const target = [...slotByColumn.keys()].find((col) => !catColumns.has(col));
    if (target === undefined) break;
    const catIndex = tableau[colIndex].findIndex(
      (card) => card.up && cards[card.id].kind === "cat",
    );
    if (catIndex < 0) continue;
    const slot = slotByColumn.get(target);
    const cat = tableau[colIndex][catIndex];
    const word = tableau[target][slot.index];
    tableau[colIndex][catIndex] = { id: word.id, up: true };
    tableau[target][slot.index] = { id: cat.id, up: true };
    catColumns.set(colIndex, count - 1);
    catColumns.set(target, 1);
    slotByColumn.delete(target);
  }

  // Deal category cards from the stock into columns that still have none.
  if (catColumns.size < wanted) {
    const availableCats = shuffle(
      deck.filter((id) => cards[id].kind === "cat" && !tableauIds.has(id)),
      rng,
    );
    for (const categoryId of availableCats) {
      if (catColumns.size >= wanted) break;
      const target = [...slotByColumn.keys()].find((col) => !catColumns.has(col));
      if (target === undefined) break;
      const slot = slotByColumn.get(target);
      const word = tableau[target][slot.index];
      tableau[target][slot.index] = { id: categoryId, up: true };
      tableauIds.add(categoryId);
      tableauIds.delete(word.id);
      catColumns.set(target, 1);
      slotByColumn.delete(target);
    }
  }
}

function exposeCategoryCards(tableau, cards, wanted) {
  let exposed = 0;
  for (const column of tableau) {
    const last = column[column.length - 1];
    if (last?.up && cards[last.id].kind === "cat") exposed += 1;
  }
  if (exposed >= wanted) return;
  for (const column of tableau) {
    if (exposed >= wanted) break;
    const lastIndex = column.length - 1;
    const last = column[lastIndex];
    if (!last.up || cards[last.id].kind === "cat") continue;
    const catIndex = column.findIndex((card) => card.up && cards[card.id].kind === "cat");
    if (catIndex < 0) continue;
    [column[catIndex], column[lastIndex]] = [column[lastIndex], column[catIndex]];
    exposed += 1;
  }
}

function buildNatural({ seed, params, categories, maxMoves }) {
  const rng = makeRng(seed);
  const cards = makeCards(categories);
  const deck = shuffle(Object.keys(cards), rng);
  const columns = Math.min(params.columns, categories.length);
  const total = deck.length;
  const stockTarget = Math.max(5, Math.round(total * 0.22));
  const tableauTotal = Math.max(columns * 2, total - stockTarget);
  const sizes = columnSizes(tableauTotal, columns);

  const fdCounts = sizes.map((size) => Math.max(0, Math.min(size - 1, Math.round(size * params.faceDown))));
  const fdTotal = Math.min(
    fdCounts.reduce((sum, n) => sum + n, 0),
    deck.filter((id) => cards[id].kind === "word").length,
  );

  const wordPool = shuffle(
    deck.filter((id) => cards[id].kind === "word"),
    rng,
  );
  const fdPool = wordPool.slice(0, fdTotal);
  const restPool = shuffle(
    deck.filter((id) => !fdPool.includes(id)),
    rng,
  );

  let fdCursor = 0;
  let restCursor = 0;
  const tableau = [];
  for (let i = 0; i < columns; i += 1) {
    const size = sizes[i];
    const fd = Math.max(0, Math.min(fdCounts[i], fdTotal - fdCursor, size - 1));
    const column = [];
    for (let c = 0; c < fd; c += 1) {
      column.push({ id: fdPool[fdCursor], up: false });
      fdCursor += 1;
    }
    for (let c = fd; c < size; c += 1) {
      column.push({ id: restPool[restCursor], up: true });
      restCursor += 1;
    }
    tableau.push(column);
  }

  ensureTableauCategories(tableau, deck, cards, rng, 2);
  exposeCategoryCards(tableau, cards, 2);

  const used = new Set();
  for (const column of tableau) for (const card of column) used.add(card.id);
  const stock = shuffle(
    deck.filter((id) => !used.has(id)),
    rng,
  );

  return {
    level: {
      seed,
      maxMoves,
      foundationSlots: params.foundations,
      hints: params.hints,
      undos: params.undos,
      categories: categories.map((category) => ({
        id: category.id,
        title: category.title,
        theme: category.theme,
        target: category.words.length,
      })),
      categoryMap: Object.fromEntries(
        categories.map((category) => [
          category.id,
          {
            id: category.id,
            title: category.title,
            theme: category.theme,
            target: category.words.length,
          },
        ]),
      ),
      cards,
      deal: { tableau, stock },
      tableauTotal,
      stockTotal: stock.length,
      source: "natural",
    },
  };
}

/**
 * Solvable-by-construction deal: one column per category, category card at the
 * exposed end, all of that category's words above it, leftovers in stock with
 * the category card on top. Every card that is ever exposed belongs to the
 * category being cleared.
 */
function buildSafe({ seed, params, categories, maxMoves }) {
  const rng = makeRng((seed ^ 0x5bf03635) >>> 0);
  const cards = makeCards(categories);
  const columns = Math.min(params.columns, categories.length);
  const columnCats = categories.slice(0, columns);
  const stockCats = categories.slice(columns);
  const tableau = [];

  for (const category of columnCats) {
    const wordIds = shuffle(
      category.words.map((_, index) => `w:${category.id}:${index}`),
      rng,
    );
    const fd = Math.min(
      Math.max(0, Math.round((wordIds.length + 1) * params.faceDown)),
      Math.max(0, wordIds.length - 1),
    );
    // Category card on top, words below it. The pile rule moves every word
    // under the grabbed card as one block, so with the category exposed first
    // the column can be opened and its words peeled off the bottom one by one.
    const column = [{ id: `c:${category.id}`, up: true }];
    for (let i = 0; i < wordIds.length; i += 1) {
      column.push({ id: wordIds[i], up: i >= fd });
    }
    tableau.push(column);
  }

  const stock = [];
  for (const category of stockCats) {
    const wordIds = shuffle(
      category.words.map((_, index) => `w:${category.id}:${index}`),
      rng,
    );
    stock.push(...wordIds);
    stock.push(`c:${category.id}`);
  }

  const tableauTotal = tableau.reduce((sum, column) => sum + column.length, 0);
  const baseline = tableauTotal + stock.length * 2;

  return {
    level: {
      seed,
      maxMoves: maxMoves ?? baseline + params.buffer,
      foundationSlots: params.foundations,
      hints: params.hints,
      undos: params.undos,
      categories: categories.map((category) => ({
        id: category.id,
        title: category.title,
        theme: category.theme,
        target: category.words.length,
      })),
      categoryMap: Object.fromEntries(
        categories.map((category) => [
          category.id,
          {
            id: category.id,
            title: category.title,
            theme: category.theme,
            target: category.words.length,
          },
        ]),
      ),
      cards,
      deal: { tableau, stock },
      tableauTotal,
      stockTotal: stock.length,
      baseline,
      source: "safe",
    },
  };
}

function resolveCategories(ids) {
  if (!Array.isArray(ids) || !ids.length) return null;
  const categories = ids.map((id) => CATEGORY_BY_ID[id]).filter(Boolean);
  return categories.length === ids.length ? categories : null;
}

/**
 * Materialize a level from a manifest entry ({ s: seed, m: maxMoves, c: ids,
 * safe?: 1 }). Without an entry, build a safe deterministic level.
 */
export function buildLevel(mode, key, entry) {
  const params = difficultyFor(mode, key);
  if (entry && entry.s && Array.isArray(entry.c)) {
    const categories = resolveCategories(entry.c);
    if (categories) {
      const built = entry.safe
        ? buildSafe({ seed: entry.s >>> 0, params, categories, maxMoves: entry.m })
        : buildNatural({ seed: entry.s >>> 0, params, categories, maxMoves: entry.m });
      return { ...finalize(built.level, mode, key), fromManifest: true };
    }
  }
  return makeFallback(mode, key);
}

/**
 * The procedural board used past the end of the manifest or when the manifest
 * cannot be read. It is deterministic and solvable, but it is not the board
 * everyone else is playing, so `fromManifest: false` keeps a daily result off
 * the leaderboard instead of recording a score for a board nobody else saw.
 */
export function makeFallback(mode, key) {
  const params = difficultyFor(mode, key);
  const seed = hashString(`word-solitaire:fallback:${mode}:${key}`);
  const categories = selectCategories(makeRng(seed), params.categories);
  const built = buildSafe({ seed, params, categories });
  return { ...finalize(built.level, mode, key), fromManifest: false };
}

function finalize(level, mode, key) {
  return {
    ...level,
    id: `${mode}:${key}`,
    mode,
    key,
    fingerprint: `${level.seed}:${level.categories.map((category) => category.id).join(",")}`,
  };
}

/**
 * The manifest is the only data the client needs to build any board, so it is
 * kept locally: a reload on a weak connection used to lose today's daily and
 * fall back to a procedural board, which is a different board from everyone
 * else's and a different fingerprint from the one the saved session pointed at.
 * A cached copy lets the level you are on (and the day's daily) survive an
 * offline reload. `/data/levels.json` is ~200 KB; the cap leaves room for it
 * while refusing to fill localStorage if the manifest ever grows out of hand.
 */
const MANIFEST_CACHE_KEY = "ws.manifest.v1";
const MANIFEST_CACHE_MAX_CHARS = 1500000;

function manifestStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** The last manifest this device saw, or null. */
export function cachedManifest() {
  try {
    const raw = manifestStorage()?.getItem(MANIFEST_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    if (!parsed.daily || !parsed.endless) return null;
    return parsed;
  } catch {
    return null;
  }
}

function cacheManifest(text) {
  const store = manifestStorage();
  if (!store || typeof text !== "string" || text.length > MANIFEST_CACHE_MAX_CHARS) return;
  try {
    // The same deploy serves the same manifest; skip the 200 KB rewrite when
    // the cached copy is already current.
    if (store.getItem(MANIFEST_CACHE_KEY) === text) return;
    store.setItem(MANIFEST_CACHE_KEY, text);
  } catch {
    /* quota: the live fetch still worked for this session */
  }
}

/**
 * Load the level manifest, falling back to the cached copy when the network
 * fails. Returns `{ manifest, offline }` so the UI can say it is playing from
 * cache instead of pretending the fetch worked.
 */
export async function loadManifest() {
  try {
    const response = await fetch("/data/levels.json", { cache: "no-cache" });
    if (!response.ok) throw new Error(`manifest_${response.status}`);
    const text = await response.text();
    const manifest = JSON.parse(text);
    if (!manifest?.daily || !manifest?.endless) throw new Error("manifest_invalid");
    cacheManifest(text);
    return { manifest, offline: false };
  } catch (error) {
    const cached = cachedManifest();
    if (cached) return { manifest: cached, offline: true };
    throw error;
  }
}
