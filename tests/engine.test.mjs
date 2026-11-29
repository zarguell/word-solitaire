import test from "node:test";
import assert from "node:assert/strict";

import {
  applyMove,
  cardsForSource,
  cloneState,
  createState,
  getRun,
  canDropToFoundation,
  canDropToTableau,
  hintFor,
  listMoves,
  remainingCards,
  targetsFor,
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

  // The beta card has the alpha card under it, so it is not a lone card and
  // cannot be played to a foundation.
  const covered = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 0 },
    to: { zone: "foundation", slot: 0 },
  });
  assert.equal(covered, null);

  // The alpha bottom card is a lone card and matches the open alpha pile.
  const right = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 1 },
    to: { zone: "foundation", slot: 0 },
  });
  assert.ok(right);
  assert.deepEqual(right.state.foundations[0], { categoryId: "a", count: 1 });

  // The beta is now alone on its column but belongs to the wrong category.
  const stillWrong = applyMove(level, right.state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 0 },
    to: { zone: "foundation", slot: 0 },
  });
  assert.equal(stillWrong, null);
});

test("the whole face-up block moves as one pile, whatever the categories", () => {
  const level = miniLevel();
  const state = createState(level);
  state.tableau[1] = [
    { id: "w:b:0", up: true },
    { id: "w:a:0", up: true },
    { id: "w:a:1", up: true },
  ];
  state.tableau[2] = [];
  // Grabbing the top card takes the entire face-up block below it.
  const run = getRun(level, state, 1, 0);
  assert.deepEqual(run.cards.map((card) => card.id), ["w:b:0", "w:a:0", "w:a:1"]);
  assert.deepEqual(targetsFor(level, state, { zone: "tableau", col: 1, index: 0 }), [
    { zone: "tableau", col: 2 },
  ]);
  const move = {
    type: "play",
    from: { zone: "tableau", col: 1, index: 0 },
    to: { zone: "tableau", col: 2 },
  };
  const result = applyMove(level, state, move);
  assert.ok(result);
  assert.deepEqual(
    result.state.tableau[2].map((card) => card.id),
    ["w:b:0", "w:a:0", "w:a:1"],
  );
  assert.deepEqual(result.state.tableau[1], []);
});

test("a same-category run plays to its foundation as one move", () => {
  const level = miniLevel();
  const state = createState(level);
  state.foundations[0] = { categoryId: "a", count: 0 };
  state.tableau[1] = [
    { id: "w:a:0", up: true },
    { id: "w:a:1", up: true },
  ];
  const run = getRun(level, state, 1, 0);
  assert.equal(run.cards.length, 2);
  assert.equal(canDropToFoundation(level, state, run.cards, 0), true);
  const result = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 0 },
    to: { zone: "foundation", slot: 0 },
  });
  assert.ok(result);
  // Target is 2, so both cards clear the category in a single move.
  assert.equal(result.event.cleared, "a");
  assert.equal(result.state.foundations[0], null);
  assert.deepEqual(result.state.cleared, ["a"]);
  assert.equal(result.state.movesUsed, 1);
  assert.deepEqual(result.state.tableau[1], []);
});

test("a run that would overflow its foundation is rejected", () => {
  const level = miniLevel();
  const state = createState(level);
  state.foundations[0] = { categoryId: "a", count: 1 };
  state.tableau[1] = [
    { id: "w:a:0", up: true },
    { id: "w:a:1", up: true },
  ];
  const run = getRun(level, state, 1, 0);
  assert.equal(canDropToFoundation(level, state, run.cards, 0), false);
  // The bottom card alone still fits.
  const solo = getRun(level, state, 1, 1);
  assert.equal(canDropToFoundation(level, state, solo.cards, 0), true);
});

test("a category card can be parked on an empty column", () => {
  const level = miniLevel();
  const state = createState(level);
  state.tableau[2] = [];
  const cat = [{ id: "c:a", up: true }];
  assert.equal(canDropToTableau(level, state, cat, 2), true);
  const result = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 0, index: 0 },
    to: { zone: "tableau", col: 2 },
  });
  assert.ok(result);
  assert.deepEqual(result.state.tableau[2].map((card) => card.id), ["c:a"]);
  // But it never stacks onto a card.
  state.tableau[1] = [{ id: "w:a:0", up: true }];
  assert.equal(canDropToTableau(level, state, cat, 1), false);
});

test("a category clears at its target and frees the slot", () => {
  const level = miniLevel();
  let state = createState(level);
  state = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 0, index: 0 },
    to: { zone: "foundation", slot: 0 },
  }).state;
  // The alpha bottom card is a lone card; play it straight to the alpha pile.
  state = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 1 },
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

test("the bottom card of a stack can be played on its own", () => {
  const level = miniLevel();
  level.deal.tableau[1] = [
    { id: "w:a:0", up: true },
    { id: "w:a:1", up: true },
  ];
  level.maxMoves = 10;
  const state = createState(level);
  const run = getRun(level, state, 1, 1);
  assert.equal(run.cards.length, 1);
  const result = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 1 },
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

test("a tap lists every legal destination for the grabbed cards", () => {
  const level = miniLevel();
  let state = createState(level);
  assert.deepEqual(targetsFor(level, state, { zone: "tableau", col: 0, index: 0 }), [
    { zone: "foundation", slot: 0 },
    { zone: "foundation", slot: 1 },
    { zone: "tableau", col: 2 },
  ]);
  state = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 0, index: 0 },
    to: { zone: "foundation", slot: 0 },
  }).state;

  const hint = hintFor(level, state);
  assert.ok(hint);
  assert.ok(listMoves(level, state).length > 0);
});

test("a tapped word only offers the destinations the rules allow", () => {
  const level = miniLevel();
  const state = createState(level);
  // The alpha category is not open, so the alpha word on column 1 cannot go to
  // a foundation; only the freed column is a legal home.
  assert.deepEqual(targetsFor(level, state, { zone: "tableau", col: 1, index: 1 }), [
    { zone: "tableau", col: 2 },
  ]);
  assert.deepEqual(targetsFor(level, state, { zone: "waste" }), []);
  assert.equal(cardsForSource(level, state, { zone: "tableau", col: 1, index: 0 })?.length, 2);
});

test("a word can be sent to a column that was just freed", () => {
  const level = miniLevel();
  const state = createState(level);
  const [target] = targetsFor(level, state, { zone: "tableau", col: 1, index: 1 });
  assert.deepEqual(target, { zone: "tableau", col: 2 });
  const result = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 1 },
    to: target,
  });
  assert.ok(result);
  assert.equal(result.state.tableau[2].length, 1);
  assert.equal(result.state.tableau[1].length, 1);
});

test("grabbing the top of a stack takes the whole block", () => {
  const level = miniLevel();
  const state = createState(level);
  state.tableau[1] = [
    { id: "w:a:1", up: true },
    { id: "w:a:0", up: true },
  ];
  state.tableau[2] = [];
  assert.deepEqual(targetsFor(level, state, { zone: "tableau", col: 1, index: 0 }), [
    { zone: "tableau", col: 2 },
  ]);
  const result = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 0 },
    to: { zone: "tableau", col: 2 },
  });
  assert.ok(result);
  assert.deepEqual(result.state.tableau[2].map((card) => card.id), ["w:a:1", "w:a:0"]);
  assert.deepEqual(result.state.tableau[1], []);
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

test("a word can be sent into a column that was just freed", () => {
  const level = miniLevel();
  const state = createState(level);
  const [target] = targetsFor(level, state, { zone: "tableau", col: 1, index: 1 });
  assert.deepEqual(target, { zone: "tableau", col: 2 });
  const result = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 1 },
    to: target,
  });
  assert.ok(result);
  assert.equal(result.state.tableau[2].length, 1);
  assert.equal(result.state.tableau[1].length, 1);
});

test("grabbing the top of a stack takes the whole block", () => {
  const level = miniLevel();
  const state = createState(level);
  state.tableau[1] = [
    { id: "w:a:1", up: true },
    { id: "w:a:0", up: true },
  ];
  state.tableau[2] = [];
  assert.deepEqual(targetsFor(level, state, { zone: "tableau", col: 1, index: 0 }), [
    { zone: "tableau", col: 2 },
  ]);
  const result = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 0 },
    to: { zone: "tableau", col: 2 },
  });
  assert.ok(result);
  assert.deepEqual(result.state.tableau[2].map((card) => card.id), ["w:a:1", "w:a:0"]);
  assert.deepEqual(result.state.tableau[1], []);
});

test("grabbing a covered card takes the cards under it too", () => {
  const level = miniLevel();
  const state = createState(level);
  state.tableau[1] = [
    { id: "w:b:0", up: true },
    { id: "w:a:0", up: true },
  ];
  state.tableau[2] = [];
  // Grabbing the bottom card takes only itself: nothing sits under it.
  const bottom = getRun(level, state, 1, 1);
  assert.deepEqual(bottom?.cards.map((card) => card.id), ["w:a:0"]);
  // Grabbing the card above takes both.
  const top = getRun(level, state, 1, 0);
  assert.deepEqual(top?.cards.map((card) => card.id), ["w:b:0", "w:a:0"]);
  // A face-down card below the block keeps the block movable; the block is
  // everything face-up from the grabbed card down.
  const withDown = [
    { id: "w:a:0", up: false },
    { id: "w:b:0", up: true },
    { id: "w:a:0", up: true },
  ];
  state.tableau[1] = withDown;
  const partial = getRun(level, state, 1, 1);
  assert.deepEqual(partial?.cards.map((card) => card.id), ["w:b:0", "w:a:0"]);
  assert.equal(getRun(level, state, 1, 0), null);
});

test("a category card under a pile is its base, not cargo", () => {
  const level = miniLevel();
  const state = createState(level);
  // Sled over Spam, with the category card as the column's base.
  state.tableau[1] = [
    { id: "w:b:0", up: true },
    { id: "w:a:0", up: true },
    { id: "c:a", up: true },
  ];
  state.tableau[2] = [];
  const run = getRun(level, state, 1, 0);
  assert.deepEqual(run?.cards.map((card) => card.id), ["w:b:0", "w:a:0"]);
  assert.deepEqual(targetsFor(level, state, { zone: "tableau", col: 1, index: 0 }), [
    { zone: "tableau", col: 2 },
  ]);
  const result = applyMove(level, state, {
    type: "play",
    from: { zone: "tableau", col: 1, index: 0 },
    to: { zone: "tableau", col: 2 },
  });
  assert.ok(result);
  assert.deepEqual(
    result.state.tableau[2].map((card) => card.id),
    ["w:b:0", "w:a:0"],
  );
  assert.deepEqual(result.state.tableau[1].map((card) => card.id), ["c:a"]);
  // The word directly on the base still moves on its own.
  const solo = getRun(level, result.state, 2, 1);
  assert.deepEqual(solo?.cards.map((card) => card.id), ["w:a:0"]);
});
