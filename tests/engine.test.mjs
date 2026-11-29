import test from "node:test";
import assert from "node:assert/strict";

import {
  applyMove,
  autoMoveFor,
  cloneState,
  createState,
  getRun,
  hintFor,
  listMoves,
  remainingCards,
} from "../public/js/engine.js";

function miniLevel({ maxMoves = 20 } = {}) {
  const cards = {
    "c:a": { id: "c:a", kind: "cat", label: "Alpha", categoryId: "a" },
    "w:a:0": { id: "w:a:0", kind: "word", label: "Ant", categoryId: "a" },
    "w:a:1": { id: "w:a:1", kind: "word", label: "Ape", categoryId: "a" },
    "c:b": { id: "c:b", kind: "cat", label: "Beta", categoryId: "b" },
    "w:b:0": { id: "w:b:0", kind: "word", label: "Bat", categoryId: "b" },
  };
  return {
    id: "test:1",
    mode: "endless",
    key: 1,
    seed: 1,
    maxMoves,
    foundationSlots: 2,
    hints: 3,
    undos: 5,
    categories: [
      { id: "a", title: "Alpha", theme: "T", target: 2 },
      { id: "b", title: "Beta", theme: "T", target: 1 },
    ],
    categoryMap: {
      a: { id: "a", title: "Alpha", theme: "T", target: 2 },
      b: { id: "b", title: "Beta", theme: "T", target: 1 },
    },
    cards,
    deal: {
      tableau: [
        [{ id: "c:a", up: true }],
        [{ id: "w:b:0", up: true }, { id: "w:a:0", up: true }],
        [],
      ],
      stock: ["w:a:1"],
    },
  };
}

test("opening a category card fills an empty foundation and costs one move", () => {
  const level = miniLevel();
  const state = createState(level);
  const result = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 0, index: 0 },
    to: { zone: "foundation", slot: 0 },
  });
  assert.ok(result);
  assert.deepEqual(result.state.foundations[0], { categoryId: "a", count: 0 });
  assert.equal(result.state.movesLeft, 19);
  assert.equal(result.state.tableau[0].length, 0);
});

test("words only go to a matching open category", () => {
  const level = miniLevel();
  let state = createState(level);
  state = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 0, index: 0 },
    to: { zone: "foundation", slot: 0 },
  }).state;

  // The beta top card is the wrong category for the open alpha pile.
  const wrong = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 0 },
    to: { zone: "foundation", slot: 0 },
  });
  assert.equal(wrong, null);

  // The exposed alpha bottom card matches the open alpha pile.
  const right = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 1 },
    to: { zone: "foundation", slot: 0 },
  });
  assert.ok(right);
  assert.deepEqual(right.state.foundations[0], { categoryId: "a", count: 1 });

  // The beta is now the bottom card but belongs to the wrong category.
  const stillWrong = applyMove(level, right.state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 0 },
    to: { zone: "foundation", slot: 0 },
  });
  assert.equal(stillWrong, null);
});

test("a category clears at its target and frees the slot", () => {
  const level = miniLevel();
  let state = createState(level);
  state = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 0, index: 0 },
    to: { zone: "foundation", slot: 0 },
  }).state;
  state = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 0 },
    to: { zone: "tableau", col: 2 },
  }).state;
  state = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 0 },
    to: { zone: "foundation", slot: 0 },
  }).state;

  // draw the second alpha word and play it
  state = applyMove(level, state, { type: "draw" }).state;
  const done = applyMove(level, state, {
    type: "play",
    from: { zone: "waste" },
    to: { zone: "foundation", slot: 0 },
  });
  assert.ok(done);
  assert.equal(done.event.cleared, "a");
  assert.equal(done.event.slot, 0);
  assert.equal(done.state.foundations[0], null);
  assert.deepEqual(done.state.cleared, ["a"]);
  assert.equal(done.state.status, "playing");
});

test("revealing a face-down card is free", () => {
  const level = miniLevel();
  level.deal.tableau[1] = [
    { id: "w:a:0", up: false },
    { id: "w:a:1", up: true },
  ];
  let state = createState(level);
  state = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 0, index: 0 },
    to: { zone: "foundation", slot: 0 },
  }).state;
  const result = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 1 },
    to: { zone: "foundation", slot: 0 },
  });
  assert.ok(result);
  assert.equal(result.event.flipped, "w:a:0");
  assert.equal(result.state.tableau[1][0].up, true);
  assert.equal(result.state.movesLeft, 18);
});

test("a same-category stack can be cherry-picked one card at a time", () => {
  const level = miniLevel();
  level.deal.tableau[1] = [
    { id: "w:a:0", up: true },
    { id: "w:a:1", up: true },
  ];
  level.maxMoves = 10;
  const state = createState(level);
  const run = getRun(level, state, 1, 0);
  assert.equal(run.cards.length, 1);
  const result = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 0 },
    to: { zone: "tableau", col: 2 },
  });
  assert.ok(result);
  assert.equal(result.state.tableau[2].length, 1);
  assert.equal(result.state.tableau[1].length, 1);
  assert.equal(result.state.movesUsed, 1);
});

test("draw, recycle and losing on the last move", () => {
  const level = miniLevel({ maxMoves: 2 });
  let state = createState(level);
  const drawn = applyMove(level, state, { type: "draw" });
  assert.deepEqual(drawn.state.waste, ["w:a:1"]);
  assert.equal(drawn.state.stock.length, 0);
  state = drawn.state;

  const recycled = applyMove(level, state, { type: "recycle" });
  assert.deepEqual(recycled.state.stock, ["w:a:1"]);
  assert.equal(recycled.state.waste.length, 0);
  assert.equal(recycled.state.status, "lost");
});

test("winning requires every category cleared", () => {
  const level = miniLevel();
  level.deal.tableau = [[{ id: "c:a", up: true }], [{ id: "w:a:0", up: true }], [{ id: "w:a:1", up: true }]];
  level.deal.stock = ["w:b:0", "c:b"];
  let state = createState(level);

  state = applyMove(level, state, { type: "play", from: { zone: "tableau", col: 0, index: 0 }, to: { zone: "foundation", slot: 0 } }).state;
  state = applyMove(level, state, { type: "play", from: { zone: "tableau", col: 1, index: 0 }, to: { zone: "foundation", slot: 0 } }).state;
  state = applyMove(level, state, { type: "play", from: { zone: "tableau", col: 2, index: 0 }, to: { zone: "foundation", slot: 0 } }).state;
  assert.deepEqual(state.cleared, ["a"]);
  assert.equal(state.foundations[0], null);

  state = applyMove(level, state, { type: "draw" }).state;
  assert.equal(state.waste.at(-1), "c:b");
  state = applyMove(level, state, { type: "play", from: { zone: "waste" }, to: { zone: "foundation", slot: 1 } }).state;
  state = applyMove(level, state, { type: "draw" }).state;
  assert.equal(state.waste.at(-1), "w:b:0");
  const won = applyMove(level, state, { type: "play", from: { zone: "waste" }, to: { zone: "foundation", slot: 1 } });
  assert.ok(won);
  assert.equal(won.state.status, "won");
  assert.equal(remainingCards(won.state), 0);
});

test("cloneState is a deep copy", () => {
  const level = miniLevel();
  const state = createState(level);
  const copy = cloneState(state);
  copy.tableau[0][0].up = false;
  copy.stock.pop();
  assert.equal(state.tableau[0][0].up, true);
  assert.equal(state.stock.length, 1);
});

test("auto-move and hints find legal moves", () => {
  const level = miniLevel();
  let state = createState(level);
  const catMove = autoMoveFor(level, state, { zone: "tableau", col: 0, index: 0 });
  assert.deepEqual(catMove.to, { zone: "foundation", slot: 0 });
  state = applyMove(level, state, catMove).state;

  const hint = hintFor(level, state);
  assert.ok(hint);
  assert.ok(listMoves(level, state).length > 0);
});

test("illegal moves never mutate the input state", () => {
  const level = miniLevel();
  const state = createState(level);
  const before = JSON.stringify(state);
  assert.equal(
    applyMove(level, state, { type: "play", from: { zone: "waste" }, to: { zone: "foundation", slot: 0 } }),
    null,
  );
  assert.equal(JSON.stringify(state), before);
});

test("a word auto-moves into a column that was just freed", () => {
  const level = miniLevel();
  const state = createState(level);
  const move = autoMoveFor(level, state, { zone: "tableau", col: 1, index: 1 });
  assert.deepEqual(move, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 1 },
    to: { zone: "tableau", col: 2 },
  });
  const result = applyMove(level, state, move);
  assert.ok(result);
  assert.equal(result.state.tableau[2].length, 1);
  assert.equal(result.state.tableau[1].length, 1);
});

test("one face-up card can be cherry-picked from a stack", () => {
  const level = miniLevel();
  const state = createState(level);
  state.tableau[1] = [
    { id: "w:a:1", up: true },
    { id: "w:a:0", up: true },
  ];
  state.tableau[2] = [];
  const move = autoMoveFor(level, state, { zone: "tableau", col: 1, index: 0 });
  assert.deepEqual(move, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 0 },
    to: { zone: "tableau", col: 2 },
  });
  const result = applyMove(level, state, move);
  assert.ok(result);
  assert.deepEqual(result.state.tableau[2].map((card) => card.id), ["w:a:1"]);
  assert.deepEqual(result.state.tableau[1].map((card) => card.id), ["w:a:0"]);
});

test("a face-up card above a different category moves alone", () => {
  const level = miniLevel();
  const state = createState(level);
  state.tableau[1] = [
    { id: "w:b:0", up: true },
    { id: "w:a:0", up: true },
  ];
  state.tableau[2] = [];
  const run = getRun(level, state, 1, 0);
  assert.deepEqual(run?.cards.map((card) => card.id), ["w:b:0"]);
  const move = autoMoveFor(level, state, { zone: "tableau", col: 1, index: 0 });
  assert.deepEqual(move, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 0 },
    to: { zone: "tableau", col: 2 },
  });
  const result = applyMove(level, state, move);
  assert.ok(result);
  assert.deepEqual(result.state.tableau[2].map((card) => card.id), ["w:b:0"]);
  assert.deepEqual(result.state.tableau[1].map((card) => card.id), ["w:a:0"]);
});
