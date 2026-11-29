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

test("no two words render the same picture", () => {
  const byFile = new Map();
  for (const [word, file] of Object.entries(ICON_FILES)) {
    const holders = byFile.get(file) ?? [];
    holders.push(word);
    byFile.set(file, holders);
  }
  const shared = [...byFile].filter(([, holders]) => holders.length > 1);
  assert.deepEqual(
    shared.map(([file, holders]) => `${file}: ${holders.join(", ")}`),
    [],
    "shared icons make two words look identical on the board",
  );
});

test("word cards use the curated mapping at the configured picture rate", () => {
  const level = buildLevel("endless", 1, {
    s: 123,
    m: 50,
    c: ["pets-dogs", "food-italian", "weather-storms"],
  });
  const cards = Object.values(level.cards);
  let pictures = 0;
  for (const card of cards.filter((card) => card.kind === "word")) {
    if (card.icon) {
      assert.equal(card.icon, ICON_FILES[card.label]);
      pictures += 1;
    } else {
      assert.equal(card.icon, null);
    }
  }
  assert.ok(pictures > 0, "expected at least one picture card");
  assert.ok(pictures < cards.filter((card) => card.kind === "word").length, "expected words to outnumber pictures");
  for (const card of cards.filter((card) => card.kind === "cat")) assert.equal(card.icon, undefined);
});
