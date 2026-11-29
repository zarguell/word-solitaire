import {
  applyMove,
  cloneState,
  createState,
  getRun,
  hintFor,
  meta,
} from "./engine.js";
import { buildLevel, loadManifest } from "./level.js";
import { iconFilesForLevel, iconSrc, preloadIcons } from "./icon-cache.js";
import { countdownToNextDaily, dailyDate, dailyNumber } from "./time.js";
import { initDiscord, isDiscordActivity, whenDiscordReady } from "./discord.js";

const MAX_HISTORY = 120;
const SAVE_HISTORY = 60;
// How many upcoming boards to warm on an idle tick. Levels build from the
// manifest with no server work, so the only per-level network cost is the
// picture-card SVGs; three ahead is enough to play a short run with no signal.
const PRELOAD_AHEAD = 3;

const $ = (selector) => document.querySelector(selector);
const els = {
  home: $("#home-screen"),
  game: $("#game-screen"),
  dailyBtn: $("#daily-btn"),
  endlessBtn: $("#endless-btn"),
  dailyTitle: $("#daily-title"),
  dailySub: $("#daily-sub"),
  dailyStatus: $("#daily-status"),
  endlessTitle: $("#endless-title"),
  endlessSub: $("#endless-sub"),
  endlessStatus: $("#endless-status"),
  howBtn: $("#how-btn"),
  settingsBtn: $("#settings-btn"),
  movesFlag: $("#moves-flag"),
  movesCount: $("#moves-count"),
  levelTitle: $("#level-title"),
  levelSub: $("#level-sub"),
  menuBtn: $("#menu-btn"),
  resultBtn: $("#result-btn"),
  board: $("#board"),
  waste: $("#waste-panel"),
  stock: $("#stock"),
  foundations: $("#foundations"),
  tableau: $("#tableau"),
  hintBtn: $("#hint-btn"),
  hintBadge: $("#hint-badge"),
  undoBtn: $("#undo-btn"),
  undoBadge: $("#undo-badge"),
  modalRoot: $("#modal-root"),
  toastRoot: $("#toast-root"),
};

const store = {
  read(key, fallback) {
    try {
      const raw = localStorage.getItem(`ws.${key}`);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  },
  write(key, value) {
    try {
      localStorage.setItem(`ws.${key}`, JSON.stringify(value));
      return true;
    } catch {
      // Quota or private mode. The game still runs for this session, but
      // nothing survives a reload — callers that care (progress) say so.
      return false;
    }
  },
  remove(key) {
    try {
      localStorage.removeItem(`ws.${key}`);
    } catch {
      /* ignore */
    }
  },
};

const S = {
  manifest: null,
  view: "home",
  settings: store.read("settings", { name: "", sound: true }),
  playerId: store.read("player", null),
  endless: store.read("endless", { level: 1, max: 0, wins: 0 }),
  daily: store.read("daily", { date: null, result: null, submitted: false }),
  pending: store.read("pending", []),
  level: null,
  game: null,
  history: [],
  selection: null,
  restoredSession: false,
  flushing: false,
  storageWarned: false,
  dismissed: false,
  drag: null,
  ticking: 0,
  inDiscord: isDiscordActivity(),
  discord: null,
  discordReady: null,
};

if (!S.playerId) {
  S.playerId = crypto.randomUUID();
  store.write("player", S.playerId);
}

/* ------------------------------------------------------------------ utils */

function esc(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function dailyDateLabel(date) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function toast(message, ms = 2600) {
  const node = document.createElement("div");
  node.className = "toast";
  node.textContent = message;
  els.toastRoot.append(node);
  setTimeout(() => {
    node.style.transition = "opacity .3s ease";
    node.style.opacity = "0";
    setTimeout(() => node.remove(), 320);
  }, ms);
}

/* ------------------------------------------------------------------ audio */

let audio = null;
let lastHaptic = 0;

function ensureAudio() {
  if (!S.settings.sound) return null;
  if (!audio) {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return null;
    try {
      audio = new Context();
    } catch {
      return null;
    }
  }
  if (audio.state === "suspended") audio.resume().catch(() => {});
  return audio;
}

function beep(freq, duration = 0.06, type = "sine", gain = 0.035, slideTo = 0) {
  const ctx = ensureAudio();
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, ctx.currentTime);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, ctx.currentTime + duration);
  amp.gain.setValueAtTime(0.0001, ctx.currentTime);
  amp.gain.exponentialRampToValueAtTime(gain, ctx.currentTime + 0.012);
  amp.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);
  osc.connect(amp).connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + duration + 0.02);
}

function sfx(kind) {
  if (!S.settings.sound) return;
  if (kind === "place") beep(440, 0.05, "triangle", 0.03, 520);
  else if (kind === "draw") beep(300, 0.045, "triangle", 0.025, 260);
  else if (kind === "flip") beep(620, 0.05, "sine", 0.025, 760);
  else if (kind === "clear") {
    beep(660, 0.09, "triangle", 0.04, 880);
    setTimeout(() => beep(880, 0.12, "triangle", 0.035, 1170), 80);
  } else if (kind === "invalid") beep(150, 0.09, "square", 0.02, 110);
  else if (kind === "win") {
    [523, 659, 784, 1046].forEach((freq, i) => setTimeout(() => beep(freq, 0.16, "triangle", 0.05), i * 95));
  } else if (kind === "lose") {
    [330, 294, 247].forEach((freq, i) => setTimeout(() => beep(freq, 0.18, "sine", 0.035), i * 120));
  }
}

function bump(pattern = 12) {
  const now = Date.now();
  if (now - lastHaptic < 80) return;
  lastHaptic = now;
  if (navigator.vibrate) navigator.vibrate(pattern);
}

/* ------------------------------------------------------------------ home */

function refreshHome() {
  const date = dailyDate();
  const number = dailyNumber(date);
  els.dailyTitle.textContent = `Daily #${number}`;
  const played = S.daily.date === date && S.daily.result;
  if (played) {
    const result = S.daily.result;
    els.dailyStatus.textContent = result.won
      ? `Solved · ${result.movesLeft} moves left`
      : "Out of moves — try tomorrow";
    els.dailyStatus.style.color = result.won ? "#1a7040" : "#b23a3d";
    els.dailySub.textContent = `${dailyDateLabel(date)} · same board for everyone`;
  } else {
    els.dailyStatus.textContent = "Not played yet";
    els.dailyStatus.style.color = "";
    els.dailySub.textContent = `${dailyDateLabel(date)} · new board in ${countdownToNextDaily()}`;
  }

  els.endlessTitle.textContent = `Level ${S.endless.level}`;
  if (S.endless.max > 0) {
    els.endlessSub.textContent = `Best clear · level ${S.endless.max}`;
    els.endlessStatus.textContent = `Level ${S.endless.level} is next`;
  } else {
    els.endlessSub.textContent = "One harder board at a time";
    els.endlessStatus.textContent = "New climb";
  }
  // A climb that exists only on this device is not safe yet. Say so instead of
  // showing a level that the account does not have.
  if (hasPendingWrite("/api/progress")) {
    els.endlessStatus.textContent = `Level ${S.endless.level} is next · not synced yet`;
  }
}

function goHome() {
  saveSession();
  S.view = "home";
  els.game.hidden = true;
  els.home.hidden = false;
  refreshHome();
  history.replaceState(null, "", location.pathname);
}

function tickHome() {
  if (S.view === "home") refreshHome();
  // Cheap retry of the outbox: no-op when it is empty or a flush is running.
  if (S.pending.length && navigator.onLine !== false) flushPending();
}

/* ------------------------------------------------------------- progress */

/** Clamp whatever an older build left in storage into the current shape. */
function normalizeEndless() {
  S.endless = {
    level: Math.max(1, Math.floor(Number(S.endless?.level) || 1)),
    max: Math.max(0, Math.floor(Number(S.endless?.max) || 0)),
    wins: Math.max(0, Math.floor(Number(S.endless?.wins) || 0)),
    synced: Math.max(0, Math.floor(Number(S.endless?.synced) || 0)),
  };
  saveEndless();
}

/** Highest endless level this device has cleared. */
function localCleared() {
  return Math.max(0, Math.floor(Number(S.endless?.max) || 0));
}

function saveEndless() {
  if (store.write("endless", S.endless)) return true;
  warnStorageOnce();
  return false;
}

/**
 * localStorage can be unavailable (private mode, a full quota). The climb then
 * exists only in memory, so the player has to know before closing the game.
 */
function warnStorageOnce() {
  if (S.storageWarned) return;
  S.storageWarned = true;
  toast("This browser is not saving progress — keep the game open until it syncs", 5200);
}

/**
 * The account's cleared level, from whichever identity this session has.
 * A signed-in Activity reads by Discord account; a web player reads by its
 * anonymous id. Both are the same row the progress write creates, so the
 * climb survives a reload on either surface.
 */
async function readServerProgress() {
  const headers = {};
  let url = "/api/progress";
  const token = await authToken();
  if (token) {
    headers.authorization = `Bearer ${token}`;
  } else if (identityUnavailable()) {
    const error = new Error("discord_identity_unavailable");
    error.status = 0;
    error.retryable = true;
    throw error;
  } else {
    url = `/api/progress?playerId=${encodeURIComponent(S.playerId)}`;
  }
  const response = await fetch(url, { headers, cache: "no-store" });
  if (!response.ok) {
    const error = new Error(`http_${response.status}`);
    error.status = response.status;
    error.retryable = response.status >= 500 || response.status === 429;
    throw error;
  }
  const data = await response.json();
  return {
    cleared: Math.max(0, Math.floor(Number(data?.cleared) || 0)),
    date: typeof data?.date === "string" ? data.date : dailyDate(),
    daily: data?.daily && typeof data.daily === "object" ? data.daily : null,
  };
}

/** Take the account's climb when it is ahead of this device. */
function adoptServerProgress(server) {
  S.endless = {
    ...S.endless,
    max: server,
    level: Math.max(Number(S.endless.level) || 1, server + 1),
    synced: server,
  };
  saveEndless();
  refreshHome();
}

/**
 * Reconcile this device's climb with the account's copy in both directions.
 *
 * Progress is per Discord account on the server and per origin in
 * localStorage, so the two drift: a fresh Activity session starts at level 1
 * on a fresh device, and a climb played through a dead spot exists only
 * locally. The server is the durable copy, this device is where the play
 * happened, and neither may silently win:
 *
 *   server ahead  -> adopt it (a reload or a new device keeps the climb)
 *   local ahead   -> replay the missing levels from the outbox
 *
 * The outbox is acknowledged per level: `S.endless.synced` is the last level
 * the server confirmed, so a lost response just means the same small chain is
 * sent again. `POST /api/progress` accepts that chain as long as it starts at
 * the server's next level, and posts milestones for every tenth level inside
 * it — which is how a milestone reached in a dead spot is delivered later
 * instead of vanishing.
 */
async function syncProgress() {
  let progress = null;
  try {
    progress = await readServerProgress();
  } catch {
    return; // offline or no identity yet: local state is still complete
  }
  // The daily is once per account per day, so its result is restored before
  // anything can deal a fresh board for a day the account already played.
  adoptServerDaily(progress);
  const server = progress.cleared;
  if (server > localCleared()) {
    adoptServerProgress(server);
    return;
  }
  S.endless = { ...S.endless, synced: Math.max(Number(S.endless.synced) || 0, server) };
  saveEndless();
  if (localCleared() > server) {
    queueProgress(localCleared());
    await flushPending();
  }
}

function dailyResultRank(result) {
  if (!result) return -1;
  return (result.won ? 1000 : 0) + Math.max(0, Number(result.movesLeft) || 0);
}

/**
 * Take the account's daily result for today.
 *
 * The daily is once per account per day, but the proof of that lived only in
 * localStorage. A relaunched Activity, a new device or a lost origin copy would
 * show the board as unplayed and deal a second one. Restoring the result also
 * means a queued write from this device cannot be lost to a stale "not played"
 * assumption: the result is the better of the two copies.
 */
function adoptServerDaily(progress) {
  const daily = progress?.daily;
  if (!daily || daily.date !== progress.date) return;
  const serverResult = {
    won: Boolean(daily.won),
    movesUsed: Math.max(0, Number(daily.movesUsed) || 0),
    movesLeft: Math.max(0, Number(daily.movesLeft) || 0),
  };
  const sameDate = S.daily.date === daily.date;
  const alreadySubmitted = sameDate && S.daily.submitted;
  if (alreadySubmitted && dailyResultRank(S.daily.result) >= dailyResultRank(serverResult)) return;

  const keepLocal = sameDate && dailyResultRank(S.daily.result) > dailyResultRank(serverResult);
  S.daily = { date: daily.date, result: keepLocal ? S.daily.result : serverResult, submitted: true };
  store.write("daily", S.daily);
  refreshHome();

  // ?mode=daily opens a board before the identity/readiness handshake finishes.
  // If that fresh deal has no saved session behind it, the account's result has
  // just arrived: put the board away instead of letting the day be played twice.
  const freshBoard =
    !S.restoredSession &&
    S.view === "game" &&
    S.level?.mode === "daily" &&
    S.level.key === daily.date &&
    !S.game?.movesUsed;
  if (!alreadySubmitted && freshBoard) {
    const level = S.level;
    goHome();
    store.remove(sessionKey("daily"));
    showDailyAlreadyPlayed(level);
  }
}

/* ------------------------------------------------------------------ start */

function startDaily() {
  const date = dailyDate();
  const entry = S.manifest?.daily?.[date];
  const level = buildLevel("daily", date, entry);
  // The account already has today's result and this device has no board behind
  // it (new device, cleared storage, a different surface). Deal nothing: the
  // daily is once per account per day.
  if (S.daily.date === date && S.daily.submitted && !hasSavedSession(level)) {
    showDailyAlreadyPlayed(level);
    return;
  }
  openLevel(level, "daily");
}

function startEndless() {
  const n = Math.max(1, Number(S.endless.level) || 1);
  const entry = S.manifest?.endless?.[n];
  const level = buildLevel("endless", n, entry);
  openLevel(level, "endless");
}

function sessionKey(mode) {
  return `session.${mode}`;
}

function levelKey(mode) {
  return `level.${mode}`;
}

/**
 * The full level this device is playing, kept next to the session. The manifest
 * can be missing (offline reload), rebuilt, or a deploy ahead of the cached
 * copy; rebuilding from it would then produce a different fingerprint and the
 * saved board would be discarded mid-level. The fingerprint is still checked,
 * so only the exact same board is ever restored.
 */
function storedLevel(mode) {
  const saved = store.read(levelKey(mode), null);
  if (!saved || typeof saved !== "object" || !saved.cards || !saved.deal) return null;
  return saved;
}

/** True when this device has the exact board saved, so opening it resumes it. */
function hasSavedSession(level) {
  const saved = store.read(sessionKey(level.mode), null);
  return Boolean(
    saved &&
      saved.levelId === level.id &&
      saved.fingerprint === level.fingerprint &&
      saved.state &&
      Array.isArray(saved.state.tableau),
  );
}

function openLevel(level, mode) {
  const saved = store.read(sessionKey(mode), null);
  const cachedLevel = storedLevel(mode);
  if (cachedLevel && cachedLevel.id === level.id && cachedLevel.fingerprint === level.fingerprint) {
    level = cachedLevel;
  }
  let game = null;
  let undoStack = [];
  let restored = false;

  if (
    saved &&
    saved.levelId === level.id &&
    saved.fingerprint === level.fingerprint &&
    saved.state &&
    Array.isArray(saved.state.tableau)
  ) {
    game = saved.state;
    undoStack = Array.isArray(saved.history) ? saved.history : [];
    S.dismissed = Boolean(saved.dismissed);
    restored = true;
  }
  if (!game) {
    game = createState(level);
    undoStack = [];
    S.dismissed = false;
  }

  S.level = level;
  S.game = game;
  S.history = undoStack;
  S.selection = null;
  S.restoredSession = restored;
  S.view = "game";
  els.home.hidden = true;
  els.game.hidden = false;
  history.replaceState(null, "", location.pathname);
  renderGame();
  saveSession();
  store.write(levelKey(mode), level);
  warmIcons(level);
  schedulePreload();

  if (game.status === "won") S.dismissed = true;
  if (game.status === "lost") S.dismissed = true;
  els.resultBtn.hidden = game.status === "playing";

  if (mode === "daily" && !S.dismissed && game.status !== "playing") {
    els.resultBtn.hidden = false;
  }
}

function saveSession() {
  if (!S.level || !S.game) return;
  store.write(sessionKey(S.level.mode), {
    levelId: S.level.id,
    fingerprint: S.level.fingerprint,
    state: S.game,
    history: S.history.slice(-SAVE_HISTORY),
    dismissed: S.dismissed,
    savedAt: Date.now(),
  });
}

/* ------------------------------------------------------------------ icons */

/**
 * Cache the picture cards this board can show, then re-render once. Cards use
 * their word until the bytes are local, so this call only decides when the
 * pictures appear, never whether the board is playable.
 */
async function warmIcons(level) {
  const files = iconFilesForLevel(level);
  if (!files.length) return;
  const loaded = await preloadIcons(files);
  if (loaded) refreshIcons();
}

function refreshIcons() {
  // Never rebuild the board under a finger; the next render picks the icons up.
  if (S.view !== "game" || !S.game || S.drag) return;
  renderGame();
}

/**
 * Warm the next few boards while the device is idle. Levels are pure functions
 * of the manifest, so only the picture SVGs cost a request (~15 small files per
 * board). Bounded to PRELOAD_AHEAD endless levels plus today's daily, which is
 * enough to keep playing through a short dead spot without preloading the whole
 * manifest.
 */
function schedulePreload() {
  if (!S.manifest) return;
  const run = () => {
    preloadUpcoming().catch(() => {});
  };
  if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout: 5000 });
  else setTimeout(run, 1500);
}

async function preloadUpcoming() {
  const manifest = S.manifest;
  const levels = [];
  const next = Math.max(1, Number(S.endless.level) || 1);
  for (let index = next; index < next + PRELOAD_AHEAD; index += 1) {
    levels.push(buildLevel("endless", index, manifest?.endless?.[index]));
  }
  const date = dailyDate();
  levels.push(buildLevel("daily", date, manifest?.daily?.[date]));
  const files = levels.flatMap((level) => iconFilesForLevel(level));
  const loaded = await preloadIcons(files);
  if (loaded) refreshIcons();
}

/* ------------------------------------------------------------------ render */

/** The uniform "you may drop here" affordance, driven only by a held card. */
function setPlacing(on) {
  els.foundations.classList.toggle("placing", Boolean(on));
  els.tableau.classList.toggle("placing", Boolean(on));
}

function renderGame(event = null) {
  if (!S.level || !S.game) return;
  const level = S.level;
  const game = S.game;
  const daily = level.mode === "daily";

  els.movesCount.textContent = String(game.movesLeft);
  els.movesFlag.classList.toggle("low", game.movesLeft <= 5 && game.movesLeft > 0);
  els.movesFlag.classList.toggle("empty", game.movesLeft <= 0);
  els.levelTitle.textContent = daily ? `Daily #${dailyNumber(level.key)}` : `Level ${level.key}`;
  els.levelSub.textContent = daily
    ? "One board for everyone"
    : S.endless.max
      ? `Endless · best ${S.endless.max}`
      : "Endless climb";

  renderWaste();
  renderFoundations(event);
  renderTableau(event);
  // A held card turns every slot and column into a destination. They all look
  // the same on purpose: the board says "you may drop here", never "this is
  // the right one".
  setPlacing(S.selection);

  els.hintBadge.textContent = String(game.hintsLeft);
  els.hintBadge.classList.toggle("zero", game.hintsLeft <= 0);
  els.undoBadge.textContent = String(game.undosLeft);
  els.undoBadge.classList.toggle("zero", game.undosLeft <= 0);
  els.hintBtn.disabled = game.hintsLeft <= 0 || game.status !== "playing";
  els.undoBtn.disabled = game.undosLeft <= 0 || !S.history.length;
  els.resultBtn.hidden = game.status === "playing";
}

function cardInner(card) {
  let inner = "";
  if (card.icon) {
    // Only draw the picture when its bytes are already local. Pointing an <img>
    // at the network left a blank card face until the SVG arrived; the word is
    // always available, so an uncached picture falls back to it and warmIcons
    // re-renders as soon as the icon is cached.
    const src = iconSrc(card.icon);
    inner = src
      ? `<img class="tcard-icon" src="${esc(src)}" alt="" draggable="false" decoding="async"><span class="sr-only">${esc(card.label)}</span>`
      : esc(card.label);
  } else {
    inner = esc(card.label);
  }
  if (card.kind === "cat") {
    inner += `<svg class="mini-crown" viewBox="0 0 48 48" aria-hidden="true"><use href="#i-crown"/></svg>`;
  }
  return inner;
}

function renderWaste() {
  const game = S.game;
  const cards = game.waste.slice(-3);
  if (!cards.length) {
    els.waste.className = "waste-panel empty";
    els.waste.innerHTML = "";
    els.waste.dataset.empty = "Tap the deck to draw";
  } else {
    els.waste.className = "waste-panel";
    els.waste.innerHTML = cards
      .map((id, index) => {
        const top = index === cards.length - 1;
        const card = meta(S.level, id);
        const selected = top && S.selection?.cards.some((held) => held.id === id);
        const cls = ["waste-card"];
        if (top) cls.push("top");
        if (selected) cls.push("selected");
        const categoryTitle = S.level.categoryMap[card.categoryId]?.title ?? "";
        const name = categoryTitle && categoryTitle !== card.label ? `${card.label} — ${categoryTitle}` : card.label;
        return `<div class="${cls.join(" ")}" ${top ? 'data-src="waste" role="button" tabindex="0"' : ""} data-card-id="${esc(id)}" title="${esc(card.label)}" aria-label="${esc(name)}">${cardInner(card)}</div>`;
      })
      .join("");
  }

  const recycle = game.stock.length === 0 && game.waste.length > 0;
  els.stock.className = `stock${game.stock.length === 0 ? " empty" : ""}`;
  els.stock.innerHTML = game.stock.length
    ? `<span class="count">${game.stock.length}</span>`
    : recycle
      ? `<span class="recycle"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-recycle"/></svg></span><span class="count">0</span>`
      : `<span class="count">0</span>`;
  els.stock.setAttribute(
    "aria-label",
    game.stock.length ? `Draw a card (${game.stock.length} left)` : recycle ? "Recycle the waste pile" : "Stock empty",
  );
}

function catCardHTML(category, count) {
  const pct = Math.round((count / category.target) * 100);
  return `
    <div class="cat-card">
      <span class="cat-tab">${esc(category.theme)}</span>
      <div class="cat-top">
        <span>${count}/${category.target}</span>
        <svg viewBox="0 0 48 48" aria-hidden="true"><use href="#i-crown"/></svg>
      </div>
      <div class="cat-name">${esc(category.title)}</div>
      <div class="cat-progress"><i style="width:${pct}%"></i></div>
    </div>`;
}

function renderFoundations(event) {
  const game = S.game;
  els.foundations.innerHTML = game.foundations
    .map((foundation, slot) => {
      if (!foundation) {
        return `<div class="slot empty" data-drop="foundation:${slot}" aria-label="Empty category slot">
          <svg viewBox="0 0 48 48" aria-hidden="true"><use href="#i-crown"/></svg>
        </div>`;
      }
      const category = S.level.categoryMap[foundation.categoryId];
      return `<div class="slot filled" data-drop="foundation:${slot}">${catCardHTML(category, foundation.count)}</div>`;
    })
    .join("");

  if (event && event.cleared) {
    const node = els.foundations.children[event.slot];
    if (node) {
      const burst = document.createElement("div");
      burst.className = "burst";
      burst.textContent = "Clear!";
      node.append(burst);
      setTimeout(() => burst.remove(), 620);
    }
    spawnCoins();
  }
}

function renderTableau(event) {
  const level = S.level;
  const game = S.game;
  const columns = game.tableau;
  const available = Math.max(180, els.tableau.clientHeight || 300);
  let downGap = 16;
  let upGap = 62;
  const heightFor = (column) => {
    let top = 0;
    column.forEach((card, index) => {
      if (index < column.length - 1) top += card.up ? upGap : downGap;
    });
    return top + 84;
  };
  for (let guard = 0; guard < 12; guard += 1) {
    const tallest = Math.max(...columns.map(heightFor));
    if (tallest <= available - 2) break;
    upGap = Math.max(32, upGap - 4);
    downGap = Math.max(8, downGap - 1);
  }

  els.tableau.dataset.cols = String(columns.length);
  els.tableau.innerHTML = columns
    .map((column, colIndex) => {
      let top = 0;
      const cards = column
        .map((card, index) => {
          const cardMeta = meta(level, card.id);
          const run = card.up && cardMeta.kind !== "cat" ? getRun(level, game, colIndex, index) : null;
          const runStart = cardMeta.kind === "cat" ? index === column.length - 1 : Boolean(run);
          const isTop = index === column.length - 1;
          const classes = ["tcard"];
          if (!card.up) classes.push("down");
          if (cardMeta.kind === "cat") classes.push("is-cat");
          if (event && event.flipped === card.id) classes.push("flip");
          if (S.selection?.cards.some((held) => held.id === card.id)) classes.push("selected");
          const style = `top:${top}px;z-index:${index + 1};`;
          const cursor = card.up && (runStart || isTop) ? ` data-src="tableau:${colIndex}:${index}"` : "";
          const inner = card.up ? cardInner(cardMeta) : "";
          const categoryTitle = level.categoryMap[cardMeta.categoryId]?.title ?? "";
          const name = categoryTitle && categoryTitle !== cardMeta.label ? `${cardMeta.label} — ${categoryTitle}` : cardMeta.label;
          const attrs = card.up ? ` data-card-id="${esc(card.id)}" title="${esc(cardMeta.label)}" aria-label="${esc(name)}"` : "";
          top += index < column.length - 1 ? (card.up ? upGap : downGap) : 0;
          return `<div class="${classes.join(" ")}" draggable="false" style="${style}"${cursor}${attrs}>${inner}</div>`;
        })
        .join("");
      return `<div class="col" data-drop="tableau:${colIndex}" data-col="${colIndex}" style="min-height:${heightFor(column)}px">${cards}</div>`;
    })
    .join("");
}

function spawnCoins() {
  const rect = els.foundations.getBoundingClientRect();
  for (let i = 0; i < 10; i += 1) {
    const coin = document.createElement("i");
    coin.className = "coin";
    const x = rect.left + rect.width * (0.15 + Math.random() * 0.7);
    const y = rect.top + rect.height * 0.35;
    coin.style.left = `${x}px`;
    coin.style.top = `${y}px`;
    document.body.append(coin);
    const dx = (Math.random() - 0.5) * 160;
    const dy = -40 - Math.random() * 90;
    coin.animate(
      [
        { transform: "translate(0,0) rotate(0deg)", opacity: 1 },
        { transform: `translate(${dx}px, ${dy}px) rotate(${Math.random() * 320}deg)`, opacity: 0 },
      ],
      { duration: 700 + Math.random() * 300, easing: "cubic-bezier(.2,.7,.3,1)" },
    ).onfinish = () => coin.remove();
  }
}

/* ------------------------------------------------------------------ moves */

function saveAndRender(event) {
  saveSession();
  renderGame(event);
}

function doMove(move) {
  if (!S.game || S.game.status !== "playing") return false;
  const before = cloneState(S.game);
  const result = applyMove(S.level, S.game, move);
  if (!result) return false;

  S.history.push(before);
  if (S.history.length > MAX_HISTORY) S.history.shift();
  S.game = result.state;
  S.selection = null;
  S.dismissed = false;
  const event = result.event;

  saveAndRender(event);

  if (event.cleared) {
    sfx("clear");
    bump([10, 40, 10]);
  } else if (event.flipped) {
    sfx("flip");
    bump(8);
  } else if (move.type === "draw" || move.type === "recycle") {
    sfx("draw");
  } else {
    sfx("place");
    bump(6);
  }

  if (S.game.status === "won") {
    finishLevel(true);
  } else if (S.game.status === "lost") {
    finishLevel(false);
  }
  return true;
}

function finishLevel(won) {
  const level = S.level;

  if (level.mode === "endless" && won) {
    const cleared = Number(level.key);
    if (S.endless.level === cleared) {
      S.endless.level = cleared + 1;
      S.endless.wins = (S.endless.wins || 0) + 1;
    }
    S.endless.max = Math.max(localCleared(), cleared);
    saveEndless();
    // Drop the level in the outbox first, then try to send it. A dead spot at
    // the moment of the clear leaves a durable record instead of a lost write,
    // and the flush retries on reconnect instead of waiting for a reload.
    queueProgress(S.endless.max);
    flushPending().then(() => announcePendingSync());
    schedulePreload();
  }

  if (level.mode === "daily") {
    const date = level.key;
    if (S.daily.date !== date) S.daily = { date, result: null, submitted: false };
    const previous = S.daily.result;
    const result = { won, movesUsed: S.game.movesUsed, movesLeft: S.game.movesLeft };
    const best = !previous || (result.won && !previous.won) || (result.won === previous.won && result.movesLeft > previous.movesLeft);
    if (best) S.daily.result = result;
    // A fallback board is not the daily everyone else is playing (it only
    // happens when the manifest is missing and no copy is cached), so it must
    // not be recorded as a result for the day.
    if (!S.daily.submitted && level.fromManifest !== false) {
      const payload = {
        playerId: S.playerId,
        name: S.settings.name || "",
        date,
        won: result.won,
        movesUsed: result.movesUsed,
        movesLeft: result.movesLeft,
      };
      // The outbox is checked by the same rule as progress: the daily endpoint
      // upserts, so replaying a result is safe. `submitted` is only set after a
      // flush lands, so one failed request cannot burn the day.
      queueRequest("/api/daily/result", payload);
      flushPending().then(() => announcePendingSync());
    }
    store.write("daily", S.daily);
    refreshHome();
  }

  saveSession();
  sfx(won ? "win" : "lose");
  setTimeout(() => {
    if (S.view !== "game") return;
    showResult(won);
  }, won ? 620 : 420);
}

function undo() {
  if (!S.game || !S.history.length) return;
  if (S.game.undosLeft <= 0) {
    toast("No undos left");
    return;
  }
  const snapshot = S.history.pop();
  const current = S.game;
  const restored = cloneState(snapshot);
  restored.undosLeft = Math.max(0, current.undosLeft - 1);
  restored.hintsLeft = current.hintsLeft;
  restored.status = restored.cleared.length === S.level.categories.length ? "won" : "playing";
  S.game = restored;
  S.selection = null;
  S.dismissed = false;
  closeModal();
  saveAndRender({ cleared: null, flipped: null });
  sfx("draw");
}

function useHint() {
  if (!S.game || S.game.status !== "playing") return;
  if (S.game.hintsLeft <= 0) {
    toast("No hints left");
    return;
  }
  const hint = hintFor(S.level, S.game);
  if (!hint) {
    toast("No legal moves — try undo");
    return;
  }
  S.game.hintsLeft -= 1;
  S.selection = null;
  saveAndRender();
  highlightMove(hint);
  sfx("draw");
}

function highlightMove(move) {
  const marks = [];
  if (move.type === "draw" || move.type === "recycle") {
    marks.push(els.stock);
  } else {
    const sourceId = move.from.zone === "waste"
      ? S.game.waste[S.game.waste.length - 1]
      : S.game.tableau[move.from.col][move.from.index].id;
    if (sourceId) {
      const node = document.querySelector(`[data-card-id="${sourceId}"]`);
      if (node) marks.push(node);
    }
    if (move.to.zone === "foundation") {
      const slot = els.foundations.children[move.to.slot];
      if (slot) marks.push(slot);
    } else {
      const col = els.tableau.children[move.to.col];
      if (col) marks.push(col);
    }
  }
  for (const node of marks) {
    node.classList.add("hint-source");
    if (node.classList.contains("slot") || node.classList.contains("stock")) node.classList.add("hint-target");
  }
  setTimeout(() => {
    for (const node of marks) node.classList.remove("hint-source", "hint-target");
  }, 2600);
  bump(10);
}

function sameSource(a, b) {
  if (!a || !b || a.zone !== b.zone) return false;
  if (a.zone === "waste") return true;
  return a.col === b.col && a.index === b.index;
}

function stripSelectionMarks() {
  for (const node of document.querySelectorAll(".selected")) node.classList.remove("selected");
  // The destination affordance is part of the selection too. It is normally
  // refreshed by renderGame(), but the two clears that skip a render (a refused
  // drop and the start of a drag) must drop it here or the whole board keeps
  // glowing with no card held -- and a board that looks ready for a drop while
  // nothing is selected swallows the next tap.
  setPlacing(false);
}

function clearSelection({ render = true } = {}) {
  if (!S.selection) return;
  S.selection = null;
  if (render && S.view === "game" && S.game) renderGame();
  else stripSelectionMarks();
}

function tipSelectOnce() {
  if (store.read("tip.place.v2", false)) return;
  store.write("tip.place.v2", true);
  toast("Tap the pile or column you think it belongs on", 3400);
}

/**
 * A tap picks a card up. The board deliberately does not mark which
 * destinations are legal: knowing a word's category and where it plays is the
 * game. A wrong destination shakes and stays put; a second tap on the card puts
 * it back down.
 */
function handleTap(source) {
  if (!S.game || S.game.status !== "playing") return;
  if (sameSource(S.selection?.source, source)) {
    clearSelection();
    return;
  }
  const run = sourceRun(source);
  if (!run) return;
  S.selection = { source, cards: run.cards };
  renderGame();
  beep(520, 0.04, "triangle", 0.022);
  bump(6);
  tipSelectOnce();
}

/** Play the selected cards onto a tapped destination, or reject it. */
function playSelectionOn(dropText) {
  const selection = S.selection;
  if (!selection) return false;
  const [zone, indexText] = String(dropText).split(":");
  const index = Number(indexText);
  const target = zone === "foundation" ? { zone: "foundation", slot: index } : { zone: "tableau", col: index };
  S.selection = null;
  // The rules decide, not the UI: a wrong destination is simply refused.
  if (doMove({ type: "play", from: selection.source, to: target })) return true;
  stripSelectionMarks();
  sfx("invalid");
  bump(18);
  return false;
}

function onBoardClick(event) {
  if (S.view !== "game" || !S.game || !S.selection || S.game.status !== "playing") return;
  // Cards are handled on pointerup so a tap can still turn into a drag.
  if (event.target.closest("[data-src]")) return;
  const hit = event.target.closest("[data-drop]");
  if (!hit) {
    clearSelection();
    return;
  }
  if (playSelectionOn(hit.dataset.drop)) return;
  hit.classList.add("wiggle");
  setTimeout(() => hit.classList.remove("wiggle"), 320);
  toast("That card cannot go there");
}

/* ------------------------------------------------------------------ drag */

function parseSource(text) {
  if (text === "waste") return { zone: "waste" };
  const [, col, index] = text.split(":").map(Number);
  return { zone: "tableau", col, index };
}

function sourceRun(source) {
  if (source.zone === "waste") {
    const id = S.game.waste[S.game.waste.length - 1];
    if (!id) return null;
    return { cards: [{ id, up: true }], categoryId: meta(S.level, id).categoryId };
  }
  return getRun(S.level, S.game, source.col, source.index);
}

function onPointerDown(event) {
  if (S.view !== "game" || !S.game || S.game.status !== "playing") return;
  if (event.pointerType === "mouse" && event.button !== 0) return;
  const node = event.target.closest("[data-src]");
  if (!node) return;
  ensureAudio();
  const source = parseSource(node.dataset.src);
  const run = sourceRun(source);
  if (!run) {
    node.classList.add("wiggle");
    setTimeout(() => node.classList.remove("wiggle"), 320);
    return;
  }
  event.preventDefault();
  S.drag = {
    source,
    cards: run.cards,
    startX: event.clientX,
    startY: event.clientY,
    pointerId: event.pointerId,
    node,
    active: false,
    ghost: null,
  };
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerUp);
}

function beginDrag() {
  const drag = S.drag;
  // A drag replaces any tap selection. Destinations are not marked: aiming at
  // the right pile is part of the play.
  S.selection = null;
  stripSelectionMarks();
  const rect = drag.node.getBoundingClientRect();
  const width = rect.width || 84;
  const ghost = document.createElement("div");
  ghost.className = "drag-ghost";
  ghost.style.setProperty("--ghost-w", `${width}px`);
  ghost.style.width = `${width}px`;
  ghost.innerHTML = drag.cards
    .map((card, index) => {
      const info = meta(S.level, card.id);
      return `<div class="gcard" style="top:${index * 22}px">${cardInner(info)}</div>`;
    })
    .join("");
  document.body.append(ghost);
  drag.ghost = ghost;
  drag.active = true;
  drag.offsetX = width / 2;
  drag.offsetY = 44;

  for (const card of drag.cards) {
    const node = document.querySelector(`[data-card-id="${card.id}"]`);
    if (node) node.classList.add("dragging");
  }
  updateGhost(drag.startX, drag.startY);
  bump(4);
}

function updateGhost(x, y) {
  const drag = S.drag;
  if (!drag?.ghost) return;
  drag.ghost.style.left = `${x - drag.offsetX}px`;
  drag.ghost.style.top = `${y - drag.offsetY}px`;
}

function onPointerMove(event) {
  const drag = S.drag;
  if (!drag) return;
  const dx = event.clientX - drag.startX;
  const dy = event.clientY - drag.startY;
  if (!drag.active) {
    if (Math.hypot(dx, dy) < 7) return;
    beginDrag();
  }
  event.preventDefault();
  updateGhost(event.clientX, event.clientY);
}

function onPointerUp(event) {
  const drag = S.drag;
  window.removeEventListener("pointermove", onPointerMove);
  window.removeEventListener("pointerup", onPointerUp);
  window.removeEventListener("pointercancel", onPointerUp);
  if (!drag) return;
  S.drag = null;

  if (drag.ghost) drag.ghost.remove();
  for (const card of drag.cards) {
    const node = document.querySelector(`[data-card-id="${card.id}"]`);
    if (node) node.classList.remove("dragging");
  }

  if (!drag.active) {
    handleTap(drag.source);
    return;
  }

  const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-drop]");
  if (!hit) return;

  const [zone, indexText] = hit.dataset.drop.split(":");
  const index = Number(indexText);
  const to = zone === "foundation" ? { zone: "foundation", slot: index } : { zone: "tableau", col: index };
  const move = { type: "play", from: drag.source, to };
  if (!doMove(move)) {
    sfx("invalid");
    bump(18);
    hit.classList.add("wiggle");
    setTimeout(() => hit.classList.remove("wiggle"), 320);
  }
}

/* ------------------------------------------------------------------ result */

function starsFor(game) {
  const ratio = game.movesMax ? game.movesLeft / game.movesMax : 0;
  if (ratio >= 0.28) return 3;
  if (ratio >= 0.12) return 2;
  return 1;
}

function shareText() {
  const level = S.level;
  const game = S.game;
  const daily = level.mode === "daily";
  const number = daily ? dailyNumber(level.key) : level.key;
  const won = game.status === "won";
  const stars = starsFor(game);
  const lines = [
    `Word Solitaire — ${daily ? `Daily #${number}` : `Level ${number}`}`,
    won ? `Cleared with ${game.movesLeft} moves left` : "Ran out of moves",
    `${"🟨".repeat(stars)}${"⬜".repeat(3 - stars)}`,
    "word-solitaire.sechostlab.com",
  ];
  return lines.join("\n");
}

async function copyShare() {
  try {
    await navigator.clipboard.writeText(shareText());
    toast("Result copied");
  } catch {
    toast("Copy failed");
  }
}

function setShareNote(text) {
  const note = document.querySelector("#share-note");
  if (note) note.textContent = text;
}

/** True while this device still owes the server a write for that day. */
function hasPendingWrite(path, date) {
  return S.pending.some((item) => item.path === path && (date === undefined || item.body?.date === date));
}

function showResult(won) {
  const level = S.level;
  const game = S.game;
  if (!level || !game) return;
  S.dismissed = false;
  saveSession();

  const daily = level.mode === "daily";
  const number = daily ? dailyNumber(level.key) : level.key;
  const stars = won ? starsFor(game) : 0;

  const actionButtons = [];
  if (daily) {
    actionButtons.push(`<button class="btn btn-ghost" data-action="copy"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-share"/></svg>Copy result</button>`);
    actionButtons.push(`<button class="btn btn-primary" data-action="home">Home</button>`);
  } else if (won) {
    actionButtons.push(`<button class="btn btn-primary" data-action="next">Next level · ${Number(level.key) + 1}</button>`);
    actionButtons.push(`<button class="btn btn-ghost" data-action="home">Home</button>`);
  } else {
    actionButtons.push(`<button class="btn btn-primary" data-action="retry">Retry level ${number}</button>`);
    if (S.game.undosLeft > 0 && S.history.length) {
      actionButtons.push(`<button class="btn btn-blue" data-action="undo"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-undo"/></svg>Undo last move</button>`);
    }
    actionButtons.push(`<button class="btn btn-ghost" data-action="home">Home</button>`);
  }

  const html = `
    <button class="sheet-close" data-close aria-label="Close"><svg viewBox="0 0 24 24"><use href="#i-close"/></svg></button>
    <p class="sheet-kicker">${daily ? `Daily #${number}` : `Endless · level ${number}`}</p>
    <h2>${won ? "Board cleared!" : "Out of moves"}</h2>
    <div class="result-banner ${won ? "" : "lost"}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><use href="${won ? "#i-crown" : "#i-cards"}"/></svg>
    </div>
    <div class="stars">${[0, 1, 2].map((i) => `<svg viewBox="0 0 24 24" class="${i < stars ? "" : "off"}" aria-hidden="true"><use href="#i-star"/></svg>`).join("")}</div>
    <div class="stat-grid">
      <div class="stat"><b>${game.movesLeft}</b><span>Moves left</span></div>
      <div class="stat"><b>${game.movesUsed}</b><span>Moves used</span></div>
      <div class="stat"><b>${game.cleared.length}/${level.categories.length}</b><span>Categories</span></div>
    </div>
    ${daily ? '<p class="center" style="color:#8a94a3;font-size:12px">This result is recorded for today\'s board.</p>' : ""}
    <p class="center" id="share-note" style="color:#1a7040;font-weight:800;font-size:12px;min-height:16px"></p>
    <div class="actions">${actionButtons.join("")}</div>
  `;
  const sheet = mountSheet(html);

  sheet.querySelector('[data-action="home"]')?.addEventListener("click", () => {
    closeModal();
    goHome();
  });
  sheet.querySelector('[data-action="copy"]')?.addEventListener("click", copyShare);
  sheet.querySelector('[data-action="next"]')?.addEventListener("click", () => {
    closeModal();
    startEndless();
  });
  sheet.querySelector('[data-action="retry"]')?.addEventListener("click", () => {
    closeModal();
    retryLevel();
  });
  sheet.querySelector('[data-action="undo"]')?.addEventListener("click", undo);

  if (daily && S.dailyStats && S.dailyStats.date === level.key) {
    const stats = S.dailyStats;
    const note = sheet.querySelector("#share-note");
    if (note && typeof stats.players === "number") {
      note.textContent = `${stats.players} played today · ${stats.wins} solved`;
    }
  } else if (daily && S.daily.submitted) {
    setShareNote("Saved to the daily leaderboard");
  } else if (daily && level.fromManifest === false) {
    setShareNote("Saved board · result not recorded");
  } else if (daily && hasPendingWrite("/api/daily/result", level.key)) {
    setShareNote("Saved on this device · sends when connected");
  } else if (!daily && hasPendingWrite("/api/progress")) {
    setShareNote("Saved on this device · sends when connected");
  }
  S.shareStats = (data) => {
    if (!data || data.date !== level.key) return;
    if (data.posted) setShareNote("Posted to Discord");
    else if (data.discord) setShareNote("Saved · channel post unavailable");
    else if (typeof data.players === "number") setShareNote(`${data.players} played today · ${data.wins} solved`);
  };
}

/** The account has today's daily result and this device has no board to show. */
function showDailyAlreadyPlayed(level) {
  const number = dailyNumber(level.key);
  const result = S.daily.result;
  const won = Boolean(result?.won);
  const detail = won
    ? `Cleared with ${Math.max(0, Number(result?.movesLeft) || 0)} moves left`
    : "Out of moves";
  const html = `
    <button class="sheet-close" data-close aria-label="Close"><svg viewBox="0 0 24 24"><use href="#i-close"/></svg></button>
    <p class="sheet-kicker">Daily #${number}</p>
    <h2>${won ? "Already solved" : "Already played"}</h2>
    <div class="result-banner ${won ? "" : "lost"}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><use href="${won ? "#i-crown" : "#i-cards"}"/></svg>
    </div>
    <p class="center">${detail}.</p>
    <p class="center" style="color:#8a94a3;font-size:12px">This result is saved to your account, so today's board cannot be played again. A new daily arrives at midnight ET.</p>
    <div class="actions"><button class="btn btn-primary" data-action="home">Home</button></div>
  `;
  const sheet = mountSheet(html);
  sheet.querySelector('[data-action="home"]')?.addEventListener("click", () => {
    closeModal();
    goHome();
  });
}

function retryLevel() {
  const level = S.level;
  if (!level) return;
  closeModal();
  S.game = createState(level);
  S.history = [];
  S.selection = null;
  S.dismissed = false;
  renderGame();
  saveSession();
  els.resultBtn.hidden = true;
}

/* ------------------------------------------------------------------ sheets */

function mountSheet(innerHTML) {
  els.modalRoot.innerHTML = `<div class="sheet">${innerHTML}</div>`;
  els.modalRoot.hidden = false;
  els.modalRoot.onclick = (event) => {
    if (event.target === els.modalRoot) closeModal();
  };
  for (const node of els.modalRoot.querySelectorAll("[data-close]")) {
    node.addEventListener("click", closeModal);
  }
  return els.modalRoot.querySelector(".sheet");
}

function closeModal() {
  els.modalRoot.hidden = true;
  els.modalRoot.innerHTML = "";
  if (S.game && S.game.status !== "playing") {
    S.dismissed = true;
    saveSession();
  }
}

function showHowTo() {
  const html = `
    <button class="sheet-close" data-close aria-label="Close"><svg viewBox="0 0 24 24"><use href="#i-close"/></svg></button>
    <p class="sheet-kicker">Word Solitaire</p>
    <h2>How to play</h2>
    <p class="center">Clear every category before the moves run out. Words belong to exactly one category.</p>
    <ul class="rules">
      <li><span class="rule-num">1</span><span><b>Open a category.</b> Drag a gold category card into an empty slot at the top. Its counter starts at 0.</span></li>
      <li><span class="rule-num">2</span><span><b>Collect its words.</b> Drop words of that category onto the pile. A run of same-category cards goes on as <b>one move</b>, so a whole category can clear at once. It clears at N of N.</span></li>
      <li><span class="rule-num">3</span><span><b>Build in the tableau.</b> Every face-up card below the one you grab comes with it — the pile moves as one block, for one move. Drop a pile on an empty column or onto a card of the same category. Tapping a card picks it up; then tap where you think it goes. The board does not show you the answer.</span></li>
      <li><span class="rule-num">4</span><span><b>Park and draw.</b> A category card can also wait on an empty column. Tap the blue deck to draw; when it runs out, tap it to recycle the waste pile.</span></li>
    </ul>
    <div class="card-note">
      <div class="mini-cat"><span>1/5</span><b>Horror</b></div>
      <span>The gold card is a category. The tiny tab above it is the theme it came from. A crown badge always marks a category card.</span>
    </div>
    <p style="font-size:12px;color:#97a0ad">A flip is free. A wrong drop costs nothing but a shake, so trying a destination is how you check your guess. Undo and the three hints are limited per board; a hint is the only thing that points at a move.</p>
    <div class="actions"><button class="btn btn-primary" data-close>Got it</button></div>
  `;
  mountSheet(html);
}

function showSettings() {
  const name = esc(S.settings.name || "");
  const discord = S.discord;
  const identity = discord
    ? `<div class="identity">
        <span class="identity-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-discord"/></svg></span>
        <span><b>@${esc(discord.user.username)}</b><em>Signed in with Discord</em></span>
      </div>`
    : `<div class="field">
        <label for="name-input">Display name</label>
        <input id="name-input" maxlength="24" autocomplete="nickname" placeholder="Player" value="${name}" />
        <span class="name-preview">Used when a result or milestone is posted to Discord.</span>
      </div>`;
  const html = `
    <button class="sheet-close" data-close aria-label="Close"><svg viewBox="0 0 24 24"><use href="#i-close"/></svg></button>
    <p class="sheet-kicker">Settings</p>
    <h2>Your game</h2>
    ${identity}
    <div class="toggle-row">
      <span>Sound effects</span>
      <button class="switch ${S.settings.sound ? "on" : ""}" id="sound-toggle" aria-label="Toggle sound" aria-pressed="${S.settings.sound}"></button>
    </div>
    <div class="toggle-row">
      <span>Endless progress</span>
      <button class="btn btn-ghost" style="height:36px;padding:0 12px;font-size:12px" id="reset-progress">Reset</button>
    </div>
    <p class="sheet-legal">
      <a href="/privacy/">Privacy policy</a><span>·</span><a href="/terms/">Terms of service</a>
    </p>
    <div class="actions" style="margin-top:10px">
      <button class="btn btn-blue" data-close>Done</button>
    </div>
  `;
  const sheet = mountSheet(html);
  const input = sheet.querySelector("#name-input");
  if (input) {
    input.addEventListener("input", () => {
      S.settings.name = input.value.trim().slice(0, 24);
      store.write("settings", S.settings);
    });
  }
  const toggle = sheet.querySelector("#sound-toggle");
  toggle.addEventListener("click", () => {
    S.settings.sound = !S.settings.sound;
    store.write("settings", S.settings);
    toggle.classList.toggle("on", S.settings.sound);
    toggle.setAttribute("aria-pressed", String(S.settings.sound));
    if (S.settings.sound) sfx("place");
  });
  const reset = sheet.querySelector("#reset-progress");
  let armed = false;
  reset.addEventListener("click", () => {
    if (!armed) {
      armed = true;
      reset.textContent = "Tap again";
      setTimeout(() => {
        armed = false;
        reset.textContent = "Reset";
      }, 2600);
      return;
    }
    S.endless = { level: 1, max: 0, wins: 0, synced: 0 };
    store.write("endless", S.endless);
    store.remove("session.endless");
    refreshHome();
    toast("Endless progress reset");
    closeModal();
  });
}

/* ------------------------------------------------------------------ api */

// Inside an Activity every write must be attributed to the Discord identity.
// Returning null here used to send the request with no Authorization header,
// which the Worker accepts as an anonymous web player: the row landed under a
// different player hash, no channel post happened, and the client got a 200 so
// it marked the daily as submitted and never retried.
async function authToken() {
  if (!S.inDiscord) return null;
  if (S.discord?.token) return S.discord.token;
  if (!S.discordReady) return null;
  const context = (await S.discordReady) ?? (await whenDiscordReady());
  if (context?.token) {
    // Adopt a handshake that finished after the UI timeout so this page stops
    // looking anonymous and later calls skip the wait.
    S.discord = context;
    updateDiscordChip();
  }
  return context?.token || null;
}

/** True when a write would be silently downgraded to an anonymous web player. */
function identityUnavailable() {
  return S.inDiscord && !S.discord?.token;
}

async function api(path, body, { keepalive = false } = {}) {
  const headers = { "content-type": "application/json" };
  const token = await authToken();
  if (token) headers.authorization = `Bearer ${token}`;
  else if (identityUnavailable()) {
    // Refuse rather than post as a stranger. Callers catch this and queue a
    // retry, so the result survives until the Activity identity is available.
    const error = new Error("discord_identity_unavailable");
    error.status = 0;
    error.retryable = true;
    throw error;
  }
  const response = await fetch(path, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    keepalive,
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const error = new Error(data?.error || `http_${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

/* -------------------------------------------------------------- outbox */

const OUTBOX_MAX = 24;

function outboxKey(path, body) {
  if (path === "/api/progress") return "progress";
  return `${path}:${body?.date ?? ""}`;
}

function saveOutbox() {
  store.write("pending", S.pending);
}

/** Rebuild the outbox from whatever an older build persisted. */
function normalizeOutbox() {
  const items = Array.isArray(S.pending) ? S.pending : [];
  const byKey = new Map();
  for (const item of items) {
    if (!item || typeof item.path !== "string" || !item.path.startsWith("/api/")) continue;
    const key = item.key || outboxKey(item.path, item.body);
    const at = Number(item.at) || Date.now();
    const previous = byKey.get(key);
    if (!previous) {
      byKey.set(key, { ...item, key, at });
      continue;
    }
    // Older builds queued one progress entry per cleared level; collapse them
    // into the single chain the Worker expects.
    const body = { ...previous.body, ...item.body };
    if (key === "progress") {
      const level = Math.max(Number(previous.body?.level) || 0, Number(item.body?.level) || 0);
      body.level = level;
      body.from = Math.min(
        Number(previous.body?.from) || level,
        Number(item.body?.from) || level,
      );
    }
    previous.body = body;
    previous.at = Math.max(previous.at, at);
  }
  S.pending = [...byKey.values()];
  saveOutbox();
}

/**
 * Record a write in the durable outbox. Progress is one merged entry: the
 * chain `from..level` is the run of levels this device believes the server has
 * not seen, so a burst of offline clears becomes a single request.
 */
function queueRequest(path, body) {
  const key = outboxKey(path, body);
  const existing = S.pending.find((item) => item.key === key);
  if (existing) {
    existing.body = { ...existing.body, ...body };
    existing.at = Date.now();
  } else {
    if (S.pending.length >= OUTBOX_MAX) S.pending.shift();
    S.pending.push({ key, path, body, at: Date.now() });
  }
  saveOutbox();
}

/**
 * Queue the climb for delivery, starting at the server's next level. `from` is
 * what lets the Worker tell a legitimate catch-up from a client whose state has
 * drifted ahead of the account; it never skips a level.
 */
function queueProgress(cleared) {
  const top = Math.max(0, Math.floor(Number(cleared) || 0));
  const synced = Math.max(0, Math.floor(Number(S.endless.synced) || 0));
  if (top <= synced) return;
  queueRequest("/api/progress", {
    playerId: S.playerId,
    name: S.settings.name || "",
    level: top,
    from: synced + 1,
  });
}

function onProgressSaved(item, data) {
  const cleared = Math.max(0, Math.floor(Number(data?.level) || 0));
  if (cleared) {
    S.endless = { ...S.endless, synced: Math.max(Number(S.endless.synced) || 0, cleared) };
    saveEndless();
  }
  const posted = Array.isArray(data?.milestones)
    ? data.milestones.map(Number).filter((level) => level > 0)
    : data?.milestone
      ? [Number(item.body.level)]
      : [];
  if (!posted.length) return;
  const top = Math.max(...posted);
  setShareNote(`Level ${top} milestone posted to Discord`);
  toast(`Level ${top} milestone posted to Discord`);
}

function onDailySaved(item, data) {
  const date = item.body?.date;
  if (date && S.daily.date === date && !S.daily.submitted) {
    S.daily.submitted = true;
    store.write("daily", S.daily);
  }
  if (date && S.level?.mode === "daily" && S.level.key === date) {
    S.dailyStats = { ...(data || {}), date };
    if (S.shareStats) S.shareStats(S.dailyStats);
  }
}

/** Say once, right after a win, when the result is still only local. */
function announcePendingSync() {
  if (!S.pending.length) return;
  toast(navigator.onLine === false ? "Saved on this device · sends when connected" : "Saved on this device · retrying sync", 3600);
}

/**
 * Last-gasp delivery when the page is going away. `keepalive` lets the request
 * outlive the document, and both endpoints are idempotent, so an extra copy is
 * harmless. This is the difference between "closed the Activity while the
 * signal was gone" and losing the clear.
 */
function deliverOnUnload() {
  if (!S.pending.length || navigator.onLine === false) return;
  for (const item of S.pending) {
    api(item.path, item.body, { keepalive: true }).catch(() => {});
  }
}

function isPermanentWriteError(error) {
  return error.status >= 400 && error.status < 500 && error.status !== 429;
}

/**
 * Flush the outbox oldest-first. Each entry stays until the Worker answers, so
 * a lost connection, a closed tab or a 5xx retries the same write later.
 * Progress has one extra repair path: a 400 means the account is ahead of this
 * device's chain (another device wrote, or the outbox is stale), so it resyncs
 * and rebuilds the chain from the server's level instead of dropping the climb.
 */
async function flushPending() {
  if (S.flushing || !S.pending.length) return;
  S.flushing = true;
  try {
    for (const item of [...S.pending]) {
      if (!S.pending.includes(item)) continue;
      // Snapshot the body: a clear that lands while this request is in flight
      // merges into the same entry and must not be dropped with the response.
      const sent = item.body;
      try {
        const data = await api(item.path, sent);
        if (item.body === sent) {
          S.pending = S.pending.filter((entry) => entry !== item);
          saveOutbox();
        }
        if (item.path === "/api/progress") onProgressSaved(item, data);
        else if (item.path === "/api/daily/result") onDailySaved(item, data);
      } catch (error) {
        if (item.path === "/api/progress" && error.status === 400) {
          let progress = null;
          try {
            progress = await readServerProgress();
          } catch {
            progress = null;
          }
          if (!progress) continue; // keep it and try again later
          adoptServerDaily(progress);
          const server = progress.cleared;
          if (server > localCleared()) {
            adoptServerProgress(server);
            S.pending = S.pending.filter((entry) => entry !== item);
            saveOutbox();
            continue;
          }
          S.endless = { ...S.endless, synced: server };
          saveEndless();
          if (localCleared() <= server) {
            S.pending = S.pending.filter((entry) => entry !== item);
            saveOutbox();
          } else {
            item.body.from = server + 1;
            item.body.level = Math.max(Number(item.body.level) || 0, server + 1);
            saveOutbox();
          }
          continue;
        }
        // Drop writes the Worker refused on purpose (bad input, stale date);
        // keep everything retryable, including a missing Discord identity,
        // which carries status 0 and must not be treated as a client error.
        if (isPermanentWriteError(error)) {
          S.pending = S.pending.filter((entry) => entry !== item);
          saveOutbox();
        }
      }
    }
  } finally {
    S.flushing = false;
  }
  if (S.view === "home") refreshHome();
}

/* ------------------------------------------------------------------ boot */

function bind() {
  els.dailyBtn.addEventListener("click", startDaily);
  els.endlessBtn.addEventListener("click", startEndless);
  els.menuBtn.addEventListener("click", showSettings);
  els.settingsBtn.addEventListener("click", showSettings);
  els.howBtn.addEventListener("click", showHowTo);
  els.hintBtn.addEventListener("click", useHint);
  els.undoBtn.addEventListener("click", undo);
  els.resultBtn.addEventListener("click", () => {
    if (S.game) showResult(S.game.status === "won");
  });
  els.stock.addEventListener("click", () => {
    if (!S.game || S.game.status !== "playing") return;
    if (S.game.stock.length) doMove({ type: "draw" });
    else if (S.game.waste.length) doMove({ type: "recycle" });
  });
  els.board.addEventListener("pointerdown", onPointerDown);
  els.board.addEventListener("click", onBoardClick);
  window.addEventListener("keydown", (event) => {
    if (S.view !== "game") return;
    if (event.key === "u" || event.key === "U") undo();
    if (event.key === "h" || event.key === "H") useHint();
    if (event.key === "Escape") {
      if (S.selection) clearSelection();
      else closeModal();
    }
  });
  // Reconnect is the moment a climb played through a dead spot can be
  // delivered; visibility is the moment a backgrounded Activity comes back.
  window.addEventListener("online", () => {
    flushPending().then(() => syncProgress());
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      flushPending().then(() => syncProgress());
    } else {
      flushPending();
    }
  });
  window.addEventListener("pagehide", deliverOnUnload);
  document.addEventListener("contextmenu", (event) => {
    if (event.target.closest(".tcard, .waste-card")) event.preventDefault();
  });
  setInterval(tickHome, 30000);
  let resizeTimer = 0;
  const onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (S.view === "game" && S.game) renderTableau();
    }, 90);
  };
  window.addEventListener("resize", onResize);
  if ("ResizeObserver" in window) {
    new ResizeObserver(onResize).observe(els.board);
  }
}

function updateDiscordChip() {
  const chip = document.getElementById("discord-user");
  const name = document.getElementById("discord-user-name");
  if (!chip || !name) return;
  const username = S.discord?.user?.username;
  chip.hidden = !username;
  name.textContent = username ? `Playing as @${username}` : "";
}

async function boot() {
  normalizeEndless();
  normalizeOutbox();
  bind();
  refreshHome();
  S.discordReady = initDiscord()
    .then((context) => {
      S.discord = context;
      updateDiscordChip();
      if (context) {
        refreshHome();
        syncProgress();
      } else if (S.inDiscord) toast("Discord sign-in failed — playing as a guest", 4200);
      return context;
    })
    .catch(() => null);
  const params = new URLSearchParams(location.search);
  const wantMode = params.get("mode");

  try {
    const { manifest, offline } = await loadManifest();
    S.manifest = manifest;
    if (offline) toast("Weak connection · playing from saved boards", 3600);
  } catch {
    S.manifest = null;
    if (wantMode) toast("Offline boards: sharing and Discord are paused");
  }
  refreshHome();

  // Reconcile with the account before replaying writes, so the outbox chain
  // starts at the server's next level instead of a guessed one.
  syncProgress().finally(() => flushPending());
  schedulePreload();

  if (wantMode === "daily" || params.has("daily")) startDaily();
  else if (wantMode === "endless") startEndless();
}

boot();
