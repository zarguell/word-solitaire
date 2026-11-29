// Picture cards must never render as a blank card face.
//
// The renderer used to point an <img> at /icons/twemoji/<file>.svg. On a weak
// connection the browser reserves the card and shows nothing until the SVG
// arrives, which reads as "the cards did not load". Instead, each icon is
// fetched once (they are tiny, self-contained SVGs), cached as a data: URI in
// localStorage, and rendered at once from that local copy. A card whose icon is
// not cached yet renders its word; it swaps to the picture when the fetch
// lands, so the board is never missing information.
//
// The cache is capped so it cannot crowd out saves; the least recently fetched
// entries are dropped. Icons are vendored and immutable within a deploy, so the
// cache is keyed by the icon set version rather than revalidated per file. A
// changed SVG only needs this key bumped.

const STORAGE_KEY = "ws.icons.v1";
const MAX_ENTRIES = 260;
const MAX_FETCHES_PER_CALL = 64;
const ICON_DIR = "/icons/twemoji/";

let cache = null;
const inflight = new Map();

function storage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // private mode / disabled storage
  }
}

function readCache() {
  if (cache) return cache;
  cache = {};
  try {
    const parsed = JSON.parse(storage()?.getItem(STORAGE_KEY) || "null");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) cache = parsed;
  } catch {
    cache = {};
  }
  return cache;
}

function writeCache() {
  const store = storage();
  if (!store) return;
  try {
    const entries = Object.entries(readCache());
    if (entries.length > MAX_ENTRIES) {
      cache = Object.fromEntries(entries.slice(entries.length - MAX_ENTRIES));
    }
    store.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Quota: keep the in-memory copy and let the rest of the game run.
  }
}

function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The cached data: URI for an icon file, or null while it is not local yet. */
export function iconSrc(file) {
  const value = readCache()[file];
  return typeof value === "string" ? value : null;
}

/** Every distinct picture file a level can show. */
export function iconFilesForLevel(level) {
  const files = new Set();
  for (const card of Object.values(level?.cards ?? {})) {
    if (card.icon) files.add(card.icon);
  }
  return [...files];
}

async function loadIcon(file) {
  if (iconSrc(file)) return false;
  if (inflight.has(file)) return inflight.get(file);
  const job = (async () => {
    try {
      const response = await fetch(`${ICON_DIR}${file}`, { cache: "force-cache" });
      if (!response.ok) return false;
      const text = await response.text();
      if (!/<svg[\s>]/i.test(text)) return false;
      readCache()[file] = `data:image/svg+xml;base64,${toBase64(text)}`;
      return true;
    } catch {
      return false; // offline: the card keeps its word and we retry later
    }
  })().finally(() => inflight.delete(file));
  inflight.set(file, job);
  return job;
}

/**
 * Fetch and cache any of `files` that are not local yet. Resolves with the
 * number of newly cached icons so callers can re-render once.
 */
export async function preloadIcons(files) {
  const missing = [...new Set(files)]
    .filter((file) => typeof file === "string" && file && !iconSrc(file))
    .slice(0, MAX_FETCHES_PER_CALL);
  if (!missing.length) return 0;
  const loaded = await Promise.all(missing.map((file) => loadIcon(file)));
  const count = loaded.filter(Boolean).length;
  if (count) writeCache();
  return count;
}

/** Test seam: forget the in-memory copy (the stored copy is untouched). */
export function resetIconCacheMemory() {
  cache = null;
}
