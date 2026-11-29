// Pure game rules. No DOM, no storage, no fetch: the browser UI, the level
// builder and the headless solver all drive the same reducer. Every function
// that changes the board returns a new state and never mutates the input.

export const MAX_HISTORY = 120;

export function meta(level, id) {
  const card = level.cards[id];
  if (!card) throw new Error(`unknown card ${id}`);
  return card;
}

export function cloneState(state) {
  return {
    foundations: state.foundations.map((f) => (f ? { categoryId: f.categoryId, count: f.count } : null)),
    tableau: state.tableau.map((col) => col.map((c) => ({ id: c.id, up: c.up }))),
    stock: state.stock.slice(),
    waste: state.waste.slice(),
    movesMax: state.movesMax,
    movesLeft: state.movesLeft,
    movesUsed: state.movesUsed,
    status: state.status,
    cleared: state.cleared.slice(),
    hintsLeft: state.hintsLeft,
    undosLeft: state.undosLeft,
  };
}

export function createState(level) {
  return {
    foundations: new Array(level.foundationSlots).fill(null),
    tableau: level.deal.tableau.map((col) => col.map((c) => ({ id: c.id, up: Boolean(c.up) }))),
    stock: level.deal.stock.slice(),
    waste: [],
    movesMax: level.maxMoves,
    movesLeft: level.maxMoves,
    movesUsed: 0,
    status: "playing",
    cleared: [],
    hintsLeft: level.hints ?? 3,
    undosLeft: level.undos ?? 5,
  };
}

export function categoryTarget(level, categoryId) {
  return level.categoryMap[categoryId].target;
}

function cardKind(level, id) {
  return meta(level, id).kind;
}

function cardCategory(level, id) {
  return meta(level, id).categoryId;
}

/**
 * A run is the grabbed face-up card plus every face-up word card under it.
 * Category does not split a run: the pile moves as one block. A category card
 * is a base, not cargo — the run stops above it and the card stays put, which
 * is also how the safe builder stacks a column. Only a lone card can be played
 * to a foundation, so the bottom card of a block is the one that can be played.
 */
export function getRun(level, state, col, index) {
  const cards = state.tableau[col];
  if (!cards) return null;
  if (index < 0 || index >= cards.length) return null;
  const first = cards[index];
  if (!first.up) return null;
  const firstMeta = meta(level, first.id);
  if (firstMeta.kind === "cat") {
    // A category card can lead a pile: it drags the face-up words under it and
    // stays movable even when it is not the column's last card.
    let end = index + 1;
    while (end < cards.length && cards[end].up) end += 1;
    const blocked = cards.slice(index + 1, end).some(
      (card) => meta(level, card.id).kind !== "word",
    );
    if (blocked) return null;
    return {
      cards: cards.slice(index, end).map((card) => ({ id: card.id, up: true })),
      startIndex: index,
      categoryId: firstMeta.categoryId,
    };
  }
  let end = index;
  while (
    end < cards.length &&
    cards[end].up &&
    meta(level, cards[end].id).kind === "word"
  ) {
    end += 1;
  }
  return {
    cards: cards.slice(index, end).map((card) => ({ id: card.id, up: true })),
    startIndex: index,
    categoryId: firstMeta.categoryId,
  };
}

/**
 * A foundation accepts a lone category card to open, or a contiguous run of
 * same-category word cards played as one move. The target always equals the
 * category's word count, so a run can never overflow the pile.
 */
export function canDropToFoundation(level, state, cards, slot) {
  if (!cards.length) return false;
  const first = meta(level, cards[0].id);
  const foundation = state.foundations[slot];
  if (!foundation) {
    return cards.length === 1 && first.kind === "cat";
  }
  if (first.kind !== "word") return false;
  if (first.categoryId !== foundation.categoryId) return false;
  if (cards.some((card) => cardCategory(level, card.id) !== foundation.categoryId)) return false;
  return foundation.count + cards.length <= categoryTarget(level, foundation.categoryId);
}

export function canDropToTableau(level, state, cards, toCol) {
  if (!cards.length) return false;
  const target = state.tableau[toCol];
  if (!target) return false;
  const last = cards[cards.length - 1];
  const lastMeta = meta(level, last.id);
  // A category card may be parked on an empty column so a slot can be reopened
  // later; it never stacks onto another card.
  if (cards.some((card) => cardKind(level, card.id) !== "word")) {
    return cards.length === 1 && lastMeta.kind === "cat" && !target.length;
  }
  if (!target.length) return true;
  const top = target[target.length - 1];
  if (!top.up) return false;
  const topMeta = meta(level, top.id);
  if (topMeta.kind !== "word") return false;
  // A stack is placed by its bottom card, the one the player grabbed.
  return topMeta.categoryId === lastMeta.categoryId;
}

/**
 * Apply a move. Move shapes:
 *   { type: "draw" }
 *   { type: "recycle" }
 *   { type: "play", from: { zone: "tableau", col, index } | { zone: "waste" },
 *                     to:   { zone: "foundation", slot } | { zone: "tableau", col } }
 * Returns { state, event } or null when the move is illegal.
 */
export function applyMove(level, state, move) {
  if (!state || state.status !== "playing") return null;
  const next = cloneState(state);
  const event = { type: move.type, cost: 1, cleared: null, flipped: null };

  if (move.type === "draw") {
    if (!next.stock.length) return null;
    next.waste.push(next.stock.pop());
  } else if (move.type === "recycle") {
    if (next.stock.length || !next.waste.length) return null;
    next.stock = next.waste.reverse();
    next.waste = [];
  } else if (move.type === "play") {
    const from = move.from || {};
    const to = move.to || {};
    let cards;
    let sourceCol = -1;

    if (from.zone === "waste") {
      const id = next.waste[next.waste.length - 1];
      if (!id) return null;
      next.waste.pop();
      cards = [{ id, up: true }];
    } else if (from.zone === "tableau") {
      const run = getRun(level, next, from.col, from.index);
      if (!run) return null;
      cards = run.cards;
      sourceCol = from.col;
      next.tableau[sourceCol].splice(run.startIndex, cards.length);
    } else {
      return null;
    }

    if (to.zone === "foundation") {
      if (!canDropToFoundation(level, next, cards, to.slot)) return null;
      const foundation = next.foundations[to.slot];
      if (!foundation) {
        next.foundations[to.slot] = { categoryId: cardCategory(level, cards[0].id), count: 0 };
      } else {
        foundation.count += cards.length;
        if (foundation.count >= categoryTarget(level, foundation.categoryId)) {
          event.cleared = foundation.categoryId;
          event.slot = to.slot;
          next.cleared.push(foundation.categoryId);
          next.foundations[to.slot] = null;
        }
      }
    } else if (to.zone === "tableau") {
      if (to.col === sourceCol) return null;
      if (!canDropToTableau(level, next, cards, to.col)) return null;
      for (const card of cards) next.tableau[to.col].push({ id: card.id, up: true });
    } else {
      return null;
    }

    if (sourceCol >= 0) {
      const column = next.tableau[sourceCol];
      if (column.length && !column[column.length - 1].up) {
        column[column.length - 1].up = true;
        event.flipped = column[column.length - 1].id;
      }
    }
  } else {
    return null;
  }

  next.movesLeft -= 1;
  next.movesUsed += 1;
  if (next.cleared.length === level.categories.length) {
    next.status = "won";
  } else if (next.movesLeft <= 0) {
    next.status = "lost";
  }
  return { state: next, event };
}

function firstEmptyTableau(state) {
  for (let i = 0; i < state.tableau.length; i += 1) {
    if (!state.tableau[i].length) return i;
  }
  return -1;
}

/** Every legal move, deduplicated. Used by hints and the solver. */
export function listMoves(level, state) {
  const moves = [];
  const seen = new Set();
  const push = (move) => {
    const key =
      move.type +
      (move.from ? `@${move.from.zone}:${move.from.col ?? ""}:${move.from.index ?? ""}` : "") +
      (move.to ? `>${move.to.zone}:${move.to.slot ?? move.to.col}` : "");
    if (seen.has(key)) return;
    seen.add(key);
    moves.push(move);
  };

  const firstEmpty = firstEmptyTableau(state);

  for (let col = 0; col < state.tableau.length; col += 1) {
    const cards = state.tableau[col];
    if (!cards.length) continue;

    for (let index = 0; index < cards.length; index += 1) {
      if (!cards[index].up) continue;
      const run = getRun(level, state, col, index);
      if (!run) continue;
      for (let slot = 0; slot < state.foundations.length; slot += 1) {
        if (canDropToFoundation(level, state, run.cards, slot)) {
          push({ type: "play", from: { zone: "tableau", col, index }, to: { zone: "foundation", slot } });
        }
      }
      for (let to = 0; to < state.tableau.length; to += 1) {
        if (to === col) continue;
        if (!state.tableau[to].length && to !== firstEmpty) continue;
        if (canDropToTableau(level, state, run.cards, to)) {
          push({ type: "play", from: { zone: "tableau", col, index }, to: { zone: "tableau", col: to } });
        }
      }
    }
  }

  const wasteTop = state.waste[state.waste.length - 1];
  if (wasteTop) {
    const card = [{ id: wasteTop, up: true }];
    for (let slot = 0; slot < state.foundations.length; slot += 1) {
      if (canDropToFoundation(level, state, card, slot)) {
        push({ type: "play", from: { zone: "waste" }, to: { zone: "foundation", slot } });
      }
    }
    for (let to = 0; to < state.tableau.length; to += 1) {
      if (!state.tableau[to].length && to !== firstEmpty) continue;
      if (canDropToTableau(level, state, card, to)) {
        push({ type: "play", from: { zone: "waste" }, to: { zone: "tableau", col: to } });
      }
    }
  }

  if (state.stock.length) push({ type: "draw" });
  else if (state.waste.length) push({ type: "recycle" });

  return moves;
}

/** Tap-to-move: the single most useful legal target for an exposed card. */
export function autoMoveFor(level, state, source) {
  let cards;
  if (source.zone === "waste") {
    const id = state.waste[state.waste.length - 1];
    if (!id) return null;
    cards = [{ id, up: true }];
  } else {
    const run = getRun(level, state, source.col, source.index);
    if (!run) return null;
    cards = run.cards;
  }

  const single = cards.length === 1;
  const lead = meta(level, cards[cards.length - 1].id);
  if (lead.kind === "word") {
    const slots = state.foundations.map((f, i) => ({ f, i })).filter((s) => s.f);
    const matching = slots.find((s) => s.f.categoryId === lead.categoryId);
    if (matching && canDropToFoundation(level, state, cards, matching.i)) {
      return { type: "play", from: source, to: { zone: "foundation", slot: matching.i } };
    }
  }
  if (single && lead.kind === "cat") {
    const empty = state.foundations.findIndex((f) => !f);
    if (empty >= 0) return { type: "play", from: source, to: { zone: "foundation", slot: empty } };
  }

  if (!single && cards.some((c) => cardKind(level, c.id) === "cat")) return null;

  for (let to = 0; to < state.tableau.length; to += 1) {
    if (source.zone === "tableau" && to === source.col) continue;
    if (!state.tableau[to].length) continue;
    if (canDropToTableau(level, state, cards, to)) {
      return { type: "play", from: source, to: { zone: "tableau", col: to } };
    }
  }

  // A freed column is a legal target for any word run. Prefer an existing
  // same-category stack, but fall back to the empty column when there is none.
  for (let to = 0; to < state.tableau.length; to += 1) {
    if (source.zone === "tableau" && to === source.col) continue;
    if (state.tableau[to].length) continue;
    if (canDropToTableau(level, state, cards, to)) {
      return { type: "play", from: source, to: { zone: "tableau", col: to } };
    }
  }
  return null;
}

function moveScore(level, state, move) {
  if (move.type === "draw") return 100;
  if (move.type === "recycle") return 40;
  if (move.to.zone === "foundation") {
    const card = move.from.zone === "waste"
      ? meta(level, state.waste[state.waste.length - 1])
      : meta(level, state.tableau[move.from.col][move.from.index].id);
    const foundation = state.foundations[move.to.slot];
    if (!foundation) return 900;
    const target = categoryTarget(level, foundation.categoryId);
    const remaining = target - foundation.count;
    return 1000 + (remaining === 1 ? 200 : 0) + (state.waste.length ? 0 : 5);
  }
  let score = 10;
  if (move.from.zone === "tableau") {
    const col = state.tableau[move.from.col];
    if (move.from.index > 0 && !col[move.from.index - 1].up) score += 30;
  }
  return score;
}

/** Best legal move to highlight, or null when the board has none. */
export function hintFor(level, state) {
  let best = null;
  let bestScore = -1;
  for (const move of listMoves(level, state)) {
    const score = moveScore(level, state, move);
    if (score > bestScore) {
      bestScore = score;
      best = move;
    }
  }
  return best;
}

export function remainingCards(state) {
  let count = state.stock.length + state.waste.length;
  for (const column of state.tableau) count += column.length;
  return count;
}

export function isWon(level, state) {
  return state.cleared.length === level.categories.length;
}

export function stateKey(state) {
  const foundations = state.foundations
    .map((f) => (f ? `${f.categoryId}:${f.count}` : "-"))
    .sort()
    .join(",");
  let key = `${foundations}|`;
  for (const column of state.tableau) {
    for (const card of column) key += `${card.id}${card.up ? "^" : "v"},`;
    key += "/";
  }
  return `${key}|${state.stock.join(",")}|${state.waste.join(",")}`;
}

class MinHeap {
  constructor() {
    this.items = [];
  }

  get size() {
    return this.items.length;
  }

  push(item) {
    const items = this.items;
    items.push(item);
    let i = items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (items[parent].f <= items[i].f) break;
      [items[parent], items[i]] = [items[i], items[parent]];
      i = parent;
    }
  }

  pop() {
    const items = this.items;
    if (!items.length) return null;
    const top = items[0];
    const last = items.pop();
    if (items.length) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const left = i * 2 + 1;
        const right = left + 1;
        let smallest = i;
        if (left < items.length && items[left].f < items[smallest].f) smallest = left;
        if (right < items.length && items[right].f < items[smallest].f) smallest = right;
        if (smallest === i) break;
        [items[smallest], items[i]] = [items[i], items[smallest]];
        i = smallest;
      }
    }
    return top;
  }
}

function heuristic(state) {
  let cards = state.waste.length;
  for (const column of state.tableau) cards += column.length;
  return cards + state.stock.length * 2;
}

/**
 * A* solvability check. Moves budget is unlimited here: the caller uses the
 * resulting move count as the baseline for maxMoves.
 * Returns { moves, nodes } or null when no win was found within nodeLimit.
 */
export function solve(level, options = {}) {
  return solveFromState(level, createState({ ...level, maxMoves: 100000, status: "playing" }), options);
}

/**
 * Solvability search from an arbitrary in-progress state. Used by the level
 * audit to measure whether a move that differs from the optimal line still has
 * a winning continuation inside the remaining budget.
 */
export function solveFrom(level, state, options = {}) {
  if (!state) return null;
  const start = cloneState(state);
  start.maxMoves = 100000;
  start.movesLeft = 100000;
  start.status = start.cleared.length === level.categories.length ? "won" : "playing";
  return solveFromState(level, start, options);
}

function solveFromState(level, start, { nodeLimit = 12000 } = {}) {
  const open = new MinHeap();
  const seen = new Map();
  open.push({ state: start, g: 0, f: heuristic(start), parent: null, move: null });
  seen.set(stateKey(start), 0);
  let nodes = 0;

  const rebuild = (node) => {
    const path = [];
    let cursor = node;
    while (cursor.parent) {
      path.push(cursor.move);
      cursor = cursor.parent;
    }
    return path.reverse();
  };

  while (open.size && nodes < nodeLimit) {
    const node = open.pop();
    nodes += 1;
    if (node.state.cleared.length === level.categories.length) {
      return { moves: node.g, nodes, path: rebuild(node) };
    }
    const key = stateKey(node.state);
    if (seen.get(key) < node.g) continue;

    for (const move of listMoves(level, node.state)) {
      const result = applyMove(level, node.state, move);
      if (!result) continue;
      const next = result.state;
      const g = node.g + 1;
      if (next.status !== "playing" && next.status !== "won") continue;
      if (next.cleared.length === level.categories.length) {
        return { moves: g, nodes, path: [...rebuild(node), move] };
      }
      const nextKey = stateKey(next);
      const known = seen.get(nextKey);
      if (known !== undefined && known <= g) continue;
      seen.set(nextKey, g);
      open.push({ state: next, g, f: g + heuristic(next), parent: node, move });
    }
  }
  return null;
}
