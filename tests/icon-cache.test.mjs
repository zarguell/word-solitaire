import test from "node:test";
import assert from "node:assert/strict";

import { buildLevel } from "../public/js/level.js";
import {
  iconFilesForLevel,
  iconSrc,
  preloadIcons,
  resetIconCacheMemory,
} from "../public/js/icon-cache.js";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><path d="M0 0h36v36H0z"/></svg>';

function useStorage() {
  const data = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => (data.has(key) ? data.get(key) : null),
      setItem: (key, value) => data.set(key, String(value)),
      removeItem: (key) => data.delete(key),
    },
  });
  resetIconCacheMemory();
  return {
    data,
    restore() {
      if (previous) Object.defineProperty(globalThis, "localStorage", previous);
      else delete globalThis.localStorage;
      resetIconCacheMemory();
    },
  };
}

function useFetch(handler) {
  const previous = globalThis.fetch;
  globalThis.fetch = handler;
  return () => {
    globalThis.fetch = previous;
  };
}

test("a level lists exactly the picture files its cards can show", () => {
  const level = buildLevel("endless", 1, {
    s: 123,
    m: 50,
    c: ["pets-dogs", "food-italian", "weather-storms"],
  });
  const expected = new Set(
    Object.values(level.cards)
      .filter((card) => card.icon)
      .map((card) => card.icon),
  );
  assert.ok(expected.size > 0, "expected picture cards in this board");
  const files = iconFilesForLevel(level);
  assert.deepEqual(new Set(files), expected);
  assert.equal(files.length, new Set(files).size, "no duplicate files");
});

test("an icon is fetched once and rendered from local cache afterwards", async () => {
  const storage = useStorage();
  const requested = [];
  const restoreFetch = useFetch(async (url) => {
    requested.push(String(url));
    return { ok: true, text: async () => SVG };
  });
  try {
    assert.equal(iconSrc("1f601.svg"), null);
    assert.equal(await preloadIcons(["1f601.svg", "1f601.svg"]), 1);
    assert.deepEqual(requested, ["/icons/twemoji/1f601.svg"]);

    const src = iconSrc("1f601.svg");
    assert.match(src, /^data:image\/svg\+xml;base64,/);
    assert.match(Buffer.from(src.split(",")[1], "base64").toString("utf8"), /<svg/);

    // The bytes live in storage, so a later page load starts with the picture.
    resetIconCacheMemory();
    assert.equal(iconSrc("1f601.svg"), src);
    assert.equal(await preloadIcons(["1f601.svg"]), 0);
    assert.equal(requested.length, 1, "a cached icon is not re-fetched");
  } finally {
    restoreFetch();
    storage.restore();
  }
});

test("a failed icon fetch leaves the card as a word and does not cache junk", async () => {
  const storage = useStorage();
  let attempts = 0;
  const restoreFetch = useFetch(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("offline");
    return { ok: true, text: async () => SVG };
  });
  try {
    assert.equal(await preloadIcons(["1f47b.svg"]), 0);
    assert.equal(iconSrc("1f47b.svg"), null);
    assert.equal(storage.data.size, 0);

    assert.equal(await preloadIcons(["1f47b.svg"]), 1);
    assert.ok(iconSrc("1f47b.svg"));
  } finally {
    restoreFetch();
    storage.restore();
  }
});

test("a cached icon survives a storage quota error without breaking the board", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {},
    },
  });
  resetIconCacheMemory();
  const restoreFetch = useFetch(async () => ({ ok: true, text: async () => SVG }));
  try {
    assert.equal(await preloadIcons(["1f47b.svg"]), 1);
    assert.ok(iconSrc("1f47b.svg"), "the in-memory copy still renders this session");
  } finally {
    restoreFetch();
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
    resetIconCacheMemory();
  }
});
