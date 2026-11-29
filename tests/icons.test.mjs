import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { CATEGORIES } from "../public/js/content.js";
import { ICON_FILES } from "../public/js/icons.js";
import { buildLevel } from "../public/js/level.js";

const iconDir = fileURLToPath(new URL("../public/icons/twemoji/", import.meta.url));

test("every mapped picture-card word exists and has a vendored icon", () => {
  const words = new Set(CATEGORIES.flatMap((category) => category.words));
  for (const [word, file] of Object.entries(ICON_FILES)) {
    assert.ok(words.has(word), `icon mapped to unknown word ${word}`);
    assert.ok(existsSync(iconDir + file), `missing icon ${file} for ${word}`);
  }
});

test("word cards carry their icon mapping and category cards do not", () => {
  const level = buildLevel("endless", 1, {
    s: 123,
    m: 50,
    c: ["pets-dogs", "food-italian", "weather-storms"],
  });
  const cards = Object.values(level.cards);
  const bark = cards.find((card) => card.kind === "word" && card.label === "Bark");
  const pizza = cards.find((card) => card.kind === "word" && card.label === "Pizza");
  assert.equal(bark?.icon, ICON_FILES.Bark);
  assert.equal(pizza?.icon, ICON_FILES.Pizza);
  for (const card of cards.filter((card) => card.kind === "cat")) assert.equal(card.icon, undefined);
});
