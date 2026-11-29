// Word Solitaire — Discord app Worker.
//
// Two surfaces share this Worker:
//   * /api/*           game results, OAuth session exchange, interactions
//   * everything else  static assets from the assets binding
//
// The Discord app is an Activity: `/word-solitaire` (or the Play button on a
// daily post) launches the game inside Discord, the embedded SDK authorizes the
// user, and the Worker exchanges the one-time code for an OAuth token. The
// Worker keeps its own short-lived session token (hashed in D1) so game API
// calls never re-hit Discord. The bot posts daily boards, per-player results,
// guild summaries and endless milestones.

import { DAY_MS, dailyDate, dailyNumber, dailyParts, previousDate } from "../public/js/time.js";
import { verifyDiscordRequest } from "./lib/verify.js";
import {
  DiscordError,
  createMessage,
  editMessage,
  exchangeCode,
  getChannel,
  getGuildMember,
  getOauthUser,
} from "./lib/discord.js";

const SITE_URL = "https://word-solitaire.sechostlab.com";
const MAX_JSON_BODY_BYTES = 4096;
const MAX_INTERACTION_BYTES = 32768;
const MAX_TIMESTAMP_SKEW_SECONDS = 300;
const RATE_WINDOW_MS = 60000;
const USER_RATE_LIMIT = 30;
const TOKEN_RATE_LIMIT = 20;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const LAUNCH_WINDOW_MS = 30 * 60 * 1000;
const RESULTS_RETENTION_DAYS = 400;
const SESSION_CLEANUP_MS = 2 * DAY_MS;
const CHANNEL_LIMIT = 100;

const PLAYER_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SNOWFLAKE_PATTERN = /^\d{17,20}$/;
const TOKEN_PATTERN = /^[0-9a-f]{64}$/i;

const INTERACTION_PING = 1;
const INTERACTION_APPLICATION_COMMAND = 2;
const INTERACTION_MESSAGE_COMPONENT = 3;
const RESPONSE_PONG = 1;
const RESPONSE_CHANNEL_MESSAGE = 4;
const RESPONSE_LAUNCH_ACTIVITY = 12;
const EPHEMERAL = 64;
const MANAGE_GUILD = 0x20n;

const COMMAND_LAUNCH = "word-solitaire";
const COMMAND_SETUP = "word-solitaire-setup";
const COMMAND_STATS = "word-solitaire-stats";
const COMMAND_FORGET = "word-solitaire-forget";
const PLAY_CUSTOM_ID = "ws:play";
const ACTIVITY_DISABLED = "1";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

const badRequest = (error = "invalid_request") => json({ error }, 400);
const notFound = () => json({ error: "not_found" }, 404);
const unavailable = () => json({ error: "unavailable" }, 503);
const rateLimited = () => json({ error: "rate_limited" }, 429, { "retry-after": "60" });

/* --------------------------------------------------------------- helpers */

function dateLabel(date) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function dateParts(date) {
  const [year, month, day] = date.split("-").map(Number);
  return [year, month - 1, day];
}

function dayNumber(date) {
  return Math.floor(Date.UTC(...dateParts(date)) / DAY_MS);
}

function cleanName(value) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[*_~`[\]()#>|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 24);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function playerHashForKey(key) {
  return sha256Hex(`word-solitaire:${key}`);
}

function randomSessionToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function readBodyText(request, cap) {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) return { tooLarge: true, text: null };
  const reader = request.body?.getReader();
  if (!reader) return { tooLarge: false, text: "" };
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel();
        return { tooLarge: true, text: null };
      }
      text += decoder.decode(value, { stream: true });
    }
    return { tooLarge: false, text: text + decoder.decode() };
  } catch {
    return { tooLarge: false, text: null };
  }
}

async function readJson(request, cap = MAX_JSON_BODY_BYTES) {
  const { tooLarge, text } = await readBodyText(request, cap);
  if (tooLarge) return { tooLarge: true, body: null };
  if (typeof text !== "string") return { tooLarge: false, body: null };
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) return { tooLarge: false, body: null };
    return { tooLarge: false, body };
  } catch {
    return { tooLarge: false, body: null };
  }
}

async function limited(db, subject, limit, now) {
  if (!db) return false;
  try {
    const windowStart = Math.floor(now / RATE_WINDOW_MS) * RATE_WINDOW_MS;
    const row = await db
      .prepare(
        "INSERT INTO rate_limits (subject, window_start, count) VALUES (?, ?, 1) " +
          "ON CONFLICT(subject, window_start) DO UPDATE SET count = count + 1 RETURNING count",
      )
      .bind(subject, windowStart)
      .first();
    return Number(row?.count ?? 0) > limit;
  } catch {
    // Fail open: the limiter is a quota guard, not an authorization check.
    // Returning true here turned a transient D1 error into a 429 for every
    // player for the rest of the minute, dropping daily results outright.
    return false;
  }
}

async function ipSubject(request) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  return `ip:${await sha256Hex(`ws-ip:${ip}`)}`;
}

function ephemeral(payload) {
  return json({
    type: RESPONSE_CHANNEL_MESSAGE,
    data: { ...payload, flags: EPHEMERAL, allowed_mentions: { parse: [] } },
  });
}

function hasManageGuild(member) {
  const raw = member?.permissions;
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return false;
  try {
    return (BigInt(raw) & MANAGE_GUILD) === MANAGE_GUILD;
  } catch {
    return false;
  }
}

function interactionUser(interaction) {
  const candidate = interaction?.member?.user ?? interaction?.user;
  if (!candidate || typeof candidate.id !== "string" || !SNOWFLAKE_PATTERN.test(candidate.id)) return null;
  return {
    id: candidate.id,
    username: cleanName(candidate.username) || "Player",
    avatar: typeof candidate.avatar === "string" ? candidate.avatar : null,
  };
}

function avatarUrl(discordId, avatar) {
  if (!avatar || !discordId) return undefined;
  return `https://cdn.discordapp.com/avatars/${discordId}/${avatar}.png?size=64`;
}

function playRow(label = "Play now") {
  return {
    type: 1,
    components: [{ type: 2, style: 1, label, custom_id: PLAY_CUSTOM_ID }],
  };
}

function starRow(movesLeft, movesUsed) {
  const total = Math.max(1, movesLeft + movesUsed);
  const ratio = movesLeft / total;
  const stars = ratio >= 0.22 ? 3 : ratio >= 0.1 ? 2 : 1;
  return `${"🟨".repeat(stars)}${"⬜".repeat(3 - stars)}`;
}

/* --------------------------------------------------------------- identity */

async function identityFromRequest(request, env, body) {
  const header = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (match) {
    if (!TOKEN_PATTERN.test(match[1])) return null;
    const tokenHash = await sha256Hex(match[1]);
    let row;
    try {
      row = await env.DB.prepare(
        "SELECT s.discord_id, s.guild_id, s.channel_id, s.expires_at, p.username, p.avatar " +
          "FROM sessions s LEFT JOIN players p ON p.discord_id = s.discord_id WHERE s.token_hash = ?",
      )
        .bind(tokenHash)
        .first();
    } catch {
      return null;
    }
    if (!row || Number(row.expires_at) <= Date.now()) return null;
    return {
      kind: "discord",
      discordId: row.discord_id,
      name: cleanName(row.username) || "Player",
      avatar: row.avatar,
      guildId: row.guild_id || null,
      channelId: row.channel_id || null,
      playerHash: await playerHashForKey(`discord:${row.discord_id}`),
    };
  }

  const playerId = String(body?.playerId || "");
  if (!PLAYER_PATTERN.test(playerId)) return null;
  return {
    kind: "web",
    discordId: null,
    name: cleanName(body?.name),
    avatar: null,
    guildId: null,
    channelId: null,
    playerHash: await playerHashForKey(playerId),
  };
}

async function resolveChannelForGuild(env, guildId) {
  if (!guildId) return null;
  try {
    const row = await env.DB.prepare(
      "SELECT channel_id FROM channels WHERE guild_id = ? AND enabled = 1 ORDER BY created_at ASC LIMIT 1",
    )
      .bind(guildId)
      .first();
    return row?.channel_id ? String(row.channel_id) : null;
  } catch {
    return null;
  }
}

/* --------------------------------------------------------------- discord */

async function recordLaunch(env, interaction) {
  const user = interactionUser(interaction);
  const guildId = typeof interaction.guild_id === "string" ? interaction.guild_id : "";
  const channelId = typeof interaction.channel_id === "string" ? interaction.channel_id : "";
  if (!user || !env?.DB) return false;
  if (guildId && !SNOWFLAKE_PATTERN.test(guildId)) return false;
  if (!SNOWFLAKE_PATTERN.test(channelId)) return false;
  try {
    await env.DB.prepare(
      "INSERT INTO launches (discord_id, guild_id, channel_id, created_at) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(discord_id, guild_id, channel_id) DO UPDATE SET created_at = excluded.created_at",
    )
      .bind(user.id, guildId, channelId, Date.now())
      .run();
    return true;
  } catch {
    return false;
  }
}

async function hasRecentLaunch(env, discordId, guildId, channelId, now) {
  try {
    const row = await env.DB.prepare(
      "SELECT created_at FROM launches WHERE discord_id = ? AND guild_id = ? AND channel_id = ?",
    )
      .bind(discordId, guildId || "", channelId)
      .first();
    return Number(row?.created_at) > now - LAUNCH_WINDOW_MS;
  } catch {
    return false;
  }
}

function playButtonComponent() {
  return playRow("Play daily");
}

/* -------------------------------------------------------------- messages */

async function postDailyChallenge(env, channelId, date) {
  if (!env.DISCORD_BOT_TOKEN) return false;
  const number = dailyNumber(date);
  try {
    const existing = await env.DB.prepare(
      "SELECT challenge_at FROM channel_posts WHERE channel_id = ? AND date = ?",
    )
      .bind(channelId, date)
      .first();
    if (existing?.challenge_at) return true;

    await createMessage(env, channelId, {
      content: `**Daily #${number}** is ready. Same board for everyone.`,
      embeds: [
        {
          title: `Word Solitaire — Daily #${number}`,
          description:
            "Open the category cards, collect their words, and clear the board before the moves run out.",
          url: `${SITE_URL}/?mode=daily`,
          color: 0x1e7a46,
          fields: [
            { name: "Board", value: dateLabel(date), inline: true },
            { name: "Resets", value: "midnight ET", inline: true },
          ],
          footer: { text: "Play in Discord or at word-solitaire.sechostlab.com" },
        },
      ],
      components: [playButtonComponent()],
      allowed_mentions: { parse: [] },
    });

    await env.DB.prepare(
      "INSERT INTO channel_posts (channel_id, date, challenge_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now')) " +
        "ON CONFLICT(channel_id, date) DO UPDATE SET challenge_at = excluded.challenge_at",
    )
      .bind(channelId, date)
      .run();
    return true;
  } catch {
    return false;
  }
}

async function postDailySummary(env, channelId, guildId, date) {
  if (!env.DISCORD_BOT_TOKEN || !guildId) return false;
  try {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS players, COALESCE(SUM(won), 0) AS wins FROM daily_results WHERE guild_id = ? AND date = ?",
    )
      .bind(guildId, date)
      .first();
    const players = Number(row?.players ?? 0);
    if (!players) return false;
    const already = await env.DB.prepare(
      "SELECT summary_at FROM channel_posts WHERE channel_id = ? AND date = ?",
    )
      .bind(channelId, date)
      .first();
    if (already?.summary_at) return true;

    const wins = Number(row?.wins ?? 0);
    const top = await env.DB.prepare(
      "SELECT name, moves_left FROM daily_results WHERE guild_id = ? AND date = ? AND won = 1 " +
        "ORDER BY moves_left DESC, created_at ASC LIMIT 5",
    )
      .bind(guildId, date)
      .all();
    const rows = Array.isArray(top?.results) ? top.results : [];
    const medals = ["🥇", "🥈", "🥉", "4.", "5."];
    const lines = [`**${players}** played · **${wins}** cleared · ${Math.round((wins / players) * 100)}%`];
    if (rows.length) {
      lines.push("");
      rows.forEach((entry, index) => {
        lines.push(`${medals[index]} **${entry.name || "Anonymous"}** — ${entry.moves_left} moves left`);
      });
    } else {
      lines.push("Nobody cleared it today.");
    }

    await createMessage(env, channelId, {
      embeds: [
        {
          title: `Daily #${dailyNumber(date)} results`,
          description: lines.join("\n"),
          url: `${SITE_URL}/?mode=daily`,
          color: 0xf6c445,
          footer: { text: dateLabel(date) },
        },
      ],
      // The recap is a reminder, so it needs the same launch button as the
      // challenge post: today's board is one click away from yesterday's score.
      components: [playButtonComponent()],
      allowed_mentions: { parse: [] },
    });

    await env.DB.prepare(
      "INSERT INTO channel_posts (channel_id, date, summary_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now')) " +
        "ON CONFLICT(channel_id, date) DO UPDATE SET summary_at = excluded.summary_at",
    )
      .bind(channelId, date)
      .run();
    return true;
  } catch {
    return false;
  }
}

async function postPlayerDaily(env, identity, date, won, movesLeft, movesUsed, previous) {
  if (identity.kind !== "discord" || !identity.guildId || !env.DISCORD_BOT_TOKEN) return false;
  const improved =
    !previous ||
    (won && !Number(previous.won)) ||
    (Boolean(won) === Boolean(previous.won) && movesLeft > Number(previous.moves_left));
  if (!improved && previous?.message_id) return false;

  const channelId = (previous?.channel_id && SNOWFLAKE_PATTERN.test(String(previous.channel_id)))
    ? String(previous.channel_id)
    : identity.channelId;
  if (!channelId || !SNOWFLAKE_PATTERN.test(channelId)) return false;

  const number = dailyNumber(date);
  const payload = {
    embeds: [
      {
        author: { name: identity.name, icon_url: avatarUrl(identity.discordId, identity.avatar) },
        title: `Daily #${number}`,
        description: won
          ? `Cleared with **${movesLeft}** moves left.\n${starRow(movesLeft, movesUsed)}`
          : `Out of moves after **${movesUsed}** moves.\n⬜⬜⬜`,
        color: won ? 0xf6c445 : 0x8a94a3,
        url: `${SITE_URL}/?mode=daily`,
        footer: { text: dateLabel(date) },
      },
    ],
    components: [playButtonComponent()],
    allowed_mentions: { parse: [] },
  };

  try {
    if (previous?.message_id) {
      await editMessage(env, channelId, String(previous.message_id), payload);
    } else {
      const message = await createMessage(env, channelId, payload);
      if (message?.id) {
        await env.DB.prepare(
          "UPDATE daily_results SET message_id = ?, guild_id = ?, channel_id = ? WHERE date = ? AND player_hash = ?",
        )
          .bind(String(message.id), identity.guildId, channelId, date, identity.playerHash)
          .run();
      }
    }
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------- api: daily */

async function handleDailyResult(env, identity, now, body) {
  const { date, won } = body;
  if (!DATE_PATTERN.test(String(date || ""))) return badRequest("invalid_date");
  if (new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) return badRequest("invalid_date");
  if (Math.abs(dayNumber(date) - dayNumber(dailyDate(now))) > 1) return badRequest("stale_date");
  if (typeof won !== "boolean") return badRequest("invalid_result");

  const used = Math.max(0, Math.min(500, Math.floor(Number(body.movesUsed) || 0)));
  const left = Math.max(0, Math.min(500, Math.floor(Number(body.movesLeft) || 0)));
  const db = env.DB;

  let previous = null;
  try {
    previous = await db
      .prepare("SELECT won, moves_left, message_id, channel_id FROM daily_results WHERE date = ? AND player_hash = ?")
      .bind(date, identity.playerHash)
      .first();
  } catch {
    return unavailable();
  }

  try {
    await db
      .prepare(
        "INSERT INTO daily_results (date, player_hash, name, won, moves_used, moves_left, discord_id, guild_id, channel_id) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(date, player_hash) DO UPDATE SET " +
          "won = MAX(excluded.won, daily_results.won), " +
          "moves_left = CASE WHEN excluded.won > daily_results.won " +
          "OR (excluded.won = daily_results.won AND excluded.moves_left > daily_results.moves_left) " +
          "THEN excluded.moves_left ELSE daily_results.moves_left END, " +
          "moves_used = CASE WHEN excluded.won > daily_results.won " +
          "OR (excluded.won = daily_results.won AND excluded.moves_left > daily_results.moves_left) " +
          "THEN excluded.moves_used ELSE daily_results.moves_used END, " +
          "name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE daily_results.name END, " +
          "discord_id = COALESCE(daily_results.discord_id, excluded.discord_id), " +
          "guild_id = COALESCE(daily_results.guild_id, excluded.guild_id), " +
          "channel_id = COALESCE(daily_results.channel_id, excluded.channel_id)",
      )
      .bind(
        date,
        identity.playerHash,
        identity.name,
        won ? 1 : 0,
        used,
        left,
        identity.discordId,
        identity.guildId,
        identity.channelId,
      )
      .run();
  } catch {
    return unavailable();
  }

  const posted = await postPlayerDaily(env, identity, date, won, left, used, previous);

  let stats = null;
  try {
    // Scope the count to the guild the player is in, matching the summary at
    // postDailySummary. The old query counted every player on the platform and
    // showed the total to each player as if it were their server's.
    stats = identity.guildId
      ? await db
          .prepare(
            "SELECT COUNT(*) AS players, COALESCE(SUM(won), 0) AS wins " +
              "FROM daily_results WHERE guild_id = ? AND date = ?",
          )
          .bind(identity.guildId, date)
          .first()
      : await db
          .prepare(
            "SELECT COUNT(*) AS players, COALESCE(SUM(won), 0) AS wins " +
              "FROM daily_results WHERE guild_id IS NULL AND date = ?",
          )
          .bind(date)
          .first();
  } catch {
    stats = null;
  }

  return json({
    ok: true,
    posted,
    discord: identity.kind === "discord",
    players: Number(stats?.players ?? 0),
    wins: Number(stats?.wins ?? 0),
  });
}

/* ---------------------------------------------------------- api: progress */

const MAX_PROGRESS_LEVEL = 100000;
const MILESTONE_EVERY = 10;
// At most this many posts per request, so catching up a long offline run cannot
// turn into a burst of Discord messages.
const MILESTONE_POST_LIMIT = 3;

function milestoneLevelsBetween(from, to) {
  const levels = [];
  const first = Math.floor(from / MILESTONE_EVERY) * MILESTONE_EVERY + MILESTONE_EVERY;
  for (let level = first; level <= to; level += MILESTONE_EVERY) levels.push(level);
  return levels;
}

async function postMilestone(env, identity, level, now) {
  const channelId = (await resolveChannelForGuild(env, identity.guildId)) || identity.channelId;
  if (!channelId || !env.DISCORD_BOT_TOKEN) return false;
  await createMessage(env, channelId, {
    embeds: [
      {
        author: { name: identity.name, icon_url: avatarUrl(identity.discordId, identity.avatar) },
        title: `Level ${level} cleared`,
        description: `**${identity.name}** reached **Level ${level}** of the endless climb.`,
        url: `${SITE_URL}/?mode=endless`,
        color: 0x2f7fe0,
        footer: { text: `Milestone every ${MILESTONE_EVERY} levels · ${dateLabel(dailyDate(now))}` },
      },
    ],
    components: [playRow("Keep climbing")],
    allowed_mentions: { parse: [] },
  });
  return true;
}

/**
 * Post the milestones this write is responsible for.
 *
 * `milestones` is an idempotency record of what Discord accepted, not a marker
 * of intent: a row is written only after the message lands, so a post that
 * failed (no signal, Discord incident) stays retryable. The candidates are the
 * tenth levels crossed by this write, or — when the write adds no level, which
 * is what a client replaying its outbox sends — the most recent tenth level at
 * or below the account's progress. Retrying only the newest one keeps replays
 * idempotent and avoids reviving stale announcements; the old order inserted
 * the row first, so a failed post was lost forever. That is how a milestone
 * reached on a train never appeared.
 */
async function syncMilestones(env, identity, before, top, now) {
  if (identity.kind !== "discord" || !env.DISCORD_BOT_TOKEN) return [];
  if (top < MILESTONE_EVERY) return [];
  const newest = Math.floor(top / MILESTONE_EVERY) * MILESTONE_EVERY;
  const crossed = milestoneLevelsBetween(before, top);
  const candidates = crossed.length ? crossed.slice(0, MILESTONE_POST_LIMIT) : [newest];

  let recorded = [];
  try {
    const rows = await env.DB.prepare(
      "SELECT level FROM milestones WHERE player_hash = ? AND level >= ? AND level <= ?",
    )
      .bind(identity.playerHash, candidates[0], top)
      .all();
    recorded = Array.isArray(rows?.results) ? rows.results.map((row) => Number(row.level)) : [];
  } catch {
    return [];
  }
  const done = new Set(recorded);
  const sent = [];
  for (const level of candidates) {
    if (done.has(level)) continue;
    try {
      if (!(await postMilestone(env, identity, level, now))) continue;
      await env.DB.prepare("INSERT OR IGNORE INTO milestones (player_hash, level) VALUES (?, ?)")
        .bind(identity.playerHash, level)
        .run();
      sent.push(level);
    } catch {
      // A record-write hiccup must not block the remaining milestones.
    }
  }
  return sent;
}

/**
 * Record endless progress.
 *
 * The client may have cleared several levels with no connection, so a write can
 * claim a run of levels: `from` is the first level it believes the account has
 * not recorded, `level` the highest cleared. The server never takes that on
 * trust for the gaps it owns — the run has to start at the account's next level,
 * otherwise the device has drifted ahead of the account and is told to resync
 * (`invalid_level`) instead of having levels invented for it.
 *
 * That catch-up is what makes offline play safe: the client keeps every clear in
 * an outbox, replays the chain when the connection returns, and milestones for
 * every tenth level inside the chain are posted then.
 */
async function handleProgress(env, identity, now, body) {
  const level = Math.floor(Number(body.level));
  if (!Number.isFinite(level) || level < 1 || level > MAX_PROGRESS_LEVEL) return badRequest("invalid_level");
  // Older clients send only `level`, which is a one-level claim.
  const from = body.from === undefined ? level : Math.floor(Number(body.from));
  if (!Number.isFinite(from) || from < 1 || from > level) return badRequest("invalid_level");

  const db = env.DB;
  let previous = null;
  try {
    previous = await db
      .prepare("SELECT level FROM progress WHERE player_hash = ?")
      .bind(identity.playerHash)
      .first();
  } catch {
    return unavailable();
  }
  const before = Number(previous?.level ?? 0);
  if (from > before + 1) return badRequest("invalid_level");

  const top = Math.max(before, level);
  if (top === before) {
    if (identity.name && before > 0) {
      await db
        .prepare(
          "UPDATE progress SET name = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE player_hash = ?",
        )
        .bind(identity.name, identity.playerHash)
        .run()
        .catch(() => {});
    }
    // Nothing new, but a milestone whose post failed last time is retried here:
    // clients replay the same write until the server acknowledges it.
    const milestones = await syncMilestones(env, identity, before, before, now);
    return json({
      ok: true,
      level: before || level,
      cleared: before,
      milestone: milestones.length > 0,
      milestones,
    });
  }

  try {
    await db
      .prepare(
        "INSERT INTO progress (player_hash, name, level, discord_id) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT(player_hash) DO UPDATE SET level = excluded.level, " +
          "name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE progress.name END, " +
          "discord_id = COALESCE(progress.discord_id, excluded.discord_id), " +
          "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')",
      )
      .bind(identity.playerHash, identity.name, top, identity.discordId)
      .run();
  } catch {
    return unavailable();
  }

  const milestones = await syncMilestones(env, identity, before, top, now);
  return json({ ok: true, level: top, cleared: top, milestone: milestones.length > 0, milestones });
}

/**
 * Read the caller's endless progress. The client keeps a copy in localStorage,
 * but that is per-origin and per-device: the Discord Activity and the web site
 * do not share it, and a cleared cache or a new device starts blank. Without
 * this endpoint a signed-in player could only ever see local state, which is
 * how a level-10 climb appeared as "Level 1".
 */
async function handleProgressRead(env, identity, now = Date.now()) {
  const date = dailyDate(now);
  let row = null;
  let daily = null;
  try {
    row = await env.DB.prepare("SELECT level FROM progress WHERE player_hash = ?")
      .bind(identity.playerHash)
      .first();
    // The daily is once per account per day. A client with no local copy (new
    // device, cleared storage, the other surface) cannot know it was played
    // unless the date comes back with the climb, so it is returned here rather
    // than in a second round trip.
    daily = await env.DB.prepare(
      "SELECT date, won, moves_used, moves_left FROM daily_results WHERE date = ? AND player_hash = ?",
    )
      .bind(date, identity.playerHash)
      .first();
  } catch {
    return unavailable();
  }
  const level = Number(row?.level ?? 0);
  return json({
    ok: true,
    level: level > 0 ? level + 1 : 1,
    cleared: level,
    date,
    daily: daily
      ? {
          date: String(daily.date),
          won: Number(daily.won) === 1,
          movesUsed: Math.max(0, Number(daily.moves_used) || 0),
          movesLeft: Math.max(0, Number(daily.moves_left) || 0),
        }
      : null,
  });
}

/* -------------------------------------------------------- api: token/session */

async function handleToken(request, env, now) {
  if (!env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET || !env.DISCORD_BOT_TOKEN) {
    return json({ error: "not_configured" }, 501);
  }
  const { tooLarge, text } = await readBodyText(request, MAX_JSON_BODY_BYTES);
  if (tooLarge) return json({ error: "payload_too_large" }, 413);
  if (typeof text !== "string") return badRequest();

  let form;
  try {
    form = new URLSearchParams(text);
  } catch {
    return badRequest();
  }
  const code = form.get("code");
  if (typeof code !== "string" || code.length < 8 || code.length > 512) return badRequest("invalid_code");
  const redirectUri = form.get("redirect_uri") || "";
  const guildId = form.get("guild_id") || "";
  const channelId = form.get("channel_id") || "";
  if (guildId && !SNOWFLAKE_PATTERN.test(guildId)) return badRequest("invalid_guild");
  if (channelId && !SNOWFLAKE_PATTERN.test(channelId)) return badRequest("invalid_channel");

  if (await limited(env.DB, await ipSubject(request), TOKEN_RATE_LIMIT, now)) return rateLimited();

  let accessToken;
  try {
    accessToken = await exchangeCode(env, code, redirectUri);
  } catch {
    return json({ error: "token_exchange_failed" }, 502);
  }

  let user;
  try {
    user = await getOauthUser(env, accessToken);
  } catch {
    return json({ error: "token_exchange_failed" }, 502);
  }

  if (guildId) {
    if (!channelId) return badRequest("invalid_channel");
    try {
      const channel = await getChannel(env, channelId);
      if (!channel || String(channel.guild_id) !== guildId) return json({ error: "forbidden" }, 403);
      await getGuildMember(env, guildId, user.id);
    } catch (error) {
      if (error instanceof DiscordError && (error.status === 403 || error.status === 404)) {
        return json({ error: "forbidden" }, 403);
      }
      return json({ error: "discord_unavailable" }, 502);
    }
  }
  if (!(await hasRecentLaunch(env, user.id, guildId || "", channelId || "", now))) {
    return json({ error: "forbidden" }, 403);
  }

  const db = env.DB;
  try {
    await db
      .prepare(
        "INSERT INTO players (discord_id, username, avatar) VALUES (?, ?, ?) " +
          "ON CONFLICT(discord_id) DO UPDATE SET username = excluded.username, avatar = excluded.avatar, " +
          "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')",
      )
      .bind(user.id, user.username, user.avatar)
      .run();
  } catch {
    return unavailable();
  }

  const token = randomSessionToken();
  const tokenHash = await sha256Hex(token);
  try {
    await db
      .prepare(
        "INSERT INTO sessions (token_hash, discord_id, guild_id, channel_id, expires_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(tokenHash, user.id, guildId || null, channelId || null, now + SESSION_TTL_MS)
      .run();
    await db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now - SESSION_CLEANUP_MS).run();
  } catch {
    return unavailable();
  }

  return json({
    access_token: accessToken,
    session: {
      token,
      user: { id: user.id, username: user.username, avatar: user.avatar },
      guildId: guildId || null,
      channelId: channelId || null,
    },
  });
}

/* ------------------------------------------------------------- api: config */

async function handleConfig(env) {
  return json({
    ok: true,
    clientId: env.DISCORD_CLIENT_ID || null,
    activity: Boolean(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET && env.DISCORD_PUBLIC_KEY && env.DISCORD_BOT_TOKEN),
    discord: Boolean(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET && env.DISCORD_BOT_TOKEN),
  });
}

/* ---------------------------------------------------------- interactions */

async function handleInteractions(request, env, ctx) {
  if (!env.DISCORD_PUBLIC_KEY) return json({ error: "not_configured" }, 501);
  const { tooLarge, text } = await readBodyText(request, MAX_INTERACTION_BYTES);
  if (tooLarge) return json({ error: "payload_too_large" }, 413);
  if (typeof text !== "string") return badRequest();

  const signature = request.headers.get("x-signature-ed25519");
  const timestamp = request.headers.get("x-signature-timestamp");
  const now = Date.now();
  const uploadedAt = Number(timestamp);
  if (!Number.isFinite(uploadedAt) || Math.abs(Math.floor(now / 1000) - uploadedAt) > MAX_TIMESTAMP_SKEW_SECONDS) {
    return json({ error: "invalid_signature" }, 401);
  }
  const valid = await verifyDiscordRequest({
    publicKeyHex: env.DISCORD_PUBLIC_KEY,
    signatureHex: signature,
    timestamp,
    body: text,
  });
  if (!valid) return json({ error: "invalid_signature" }, 401);

  let interaction;
  try {
    interaction = JSON.parse(text);
  } catch {
    return badRequest();
  }
  if (!interaction || typeof interaction !== "object") return badRequest();

  if (interaction.type === INTERACTION_PING) return json({ type: RESPONSE_PONG });

  // PING above still answers so the endpoint keeps verifying while the game is
  // switched off; launches get a clear message instead of a broken Activity.
  const disabled = env.ACTIVITY_DISABLED === ACTIVITY_DISABLED;

  if (interaction.type === INTERACTION_MESSAGE_COMPONENT) {
    if (interaction.data?.custom_id !== PLAY_CUSTOM_ID) return badRequest("unknown_component");
    if (disabled) return ephemeral({ content: "Word Solitaire is temporarily unavailable." });
    await recordLaunch(env, interaction);
    return json({ type: RESPONSE_LAUNCH_ACTIVITY });
  }

  if (interaction.type !== INTERACTION_APPLICATION_COMMAND) return badRequest("unsupported_interaction");
  const name = interaction.data?.name;

  if (name === COMMAND_LAUNCH) {
    if (disabled) return ephemeral({ content: "Word Solitaire is temporarily unavailable." });
    await recordLaunch(env, interaction);
    return json({ type: RESPONSE_LAUNCH_ACTIVITY });
  }

  if (name === COMMAND_SETUP) return handleSetup(interaction, env, ctx);
  if (name === COMMAND_STATS) return handleStats(interaction, env);
  if (name === COMMAND_FORGET) return handleForget(interaction, env);
  return badRequest("unknown_command");
}

async function handleSetup(interaction, env, ctx) {
  if (!hasManageGuild(interaction.member)) {
    return ephemeral({ content: "You need **Manage Server** to use this." });
  }
  const guildId = interaction.guild_id;
  const channelId = interaction.channel_id;
  if (!SNOWFLAKE_PATTERN.test(String(guildId || "")) || !SNOWFLAKE_PATTERN.test(String(channelId || ""))) {
    return ephemeral({ content: "Run this inside a server text channel." });
  }
  if (!env.DB) return ephemeral({ content: "Storage is not configured." });

  const options = Array.isArray(interaction.data?.options) ? interaction.data.options : [];
  const enabledOption = options.find((option) => option?.name === "enabled");
  const enabled = enabledOption ? Boolean(enabledOption.value) : true;

  try {
    if (enabled) {
      await env.DB.prepare(
        "INSERT INTO channels (channel_id, guild_id, enabled) VALUES (?, ?, 1) " +
          "ON CONFLICT(channel_id) DO UPDATE SET guild_id = excluded.guild_id, enabled = 1",
      )
        .bind(channelId, guildId)
        .run();
    } else {
      await env.DB.prepare("UPDATE channels SET enabled = 0 WHERE channel_id = ?").bind(channelId).run();
    }
  } catch {
    return ephemeral({ content: "Could not save that right now. Try again later." });
  }

  if (enabled && ctx?.waitUntil) {
    ctx.waitUntil(postDailyChallenge(env, channelId, dailyDate()));
  }

  return ephemeral({
    content: enabled
      ? "Daily challenges and results will post in this channel."
      : "Daily posts are off in this channel.",
  });
}

async function handleStats(interaction, env) {
  const user = interactionUser(interaction);
  if (!user) return badRequest();
  if (!env.DB) return ephemeral({ content: "Storage is not configured." });

  let daily;
  let dates;
  let progress;
  try {
    daily = await env.DB.prepare(
      "SELECT COUNT(*) AS played, COALESCE(SUM(won), 0) AS wins, MAX(CASE WHEN won = 1 THEN moves_left END) AS best " +
        "FROM daily_results WHERE discord_id = ?",
    )
      .bind(user.id)
      .first();
    dates = await env.DB.prepare("SELECT date FROM daily_results WHERE discord_id = ? ORDER BY date DESC LIMIT 400")
      .bind(user.id)
      .all();
    progress = await env.DB.prepare("SELECT level FROM progress WHERE discord_id = ?").bind(user.id).first();
  } catch {
    return ephemeral({ content: "Could not read your stats right now." });
  }

  const played = Number(daily?.played ?? 0);
  const wins = Number(daily?.wins ?? 0);
  const best = daily?.best === null || daily?.best === undefined ? null : Number(daily.best);
  const level = Number(progress?.level ?? 0);
  const today = dailyDate();
  const rows = Array.isArray(dates?.results) ? dates.results.map((row) => String(row.date)) : [];
  const set = new Set(rows);
  let cursor = set.has(today) ? today : previousDate(today);
  let streak = 0;
  while (set.has(cursor)) {
    streak += 1;
    cursor = previousDate(cursor);
  }

  const lines = played
    ? [
        `Daily played: **${played}**`,
        `Daily solved: **${wins}**`,
        `Best daily: **${best === null ? "—" : `${best} moves left`}**`,
        `Daily streak: **${streak} day${streak === 1 ? "" : "s"}**`,
        `Endless best: **${level ? `Level ${level}` : "—"}**`,
      ]
    : ["No dailies yet. Launch the Activity and clear today's board.", `Endless best: **${level ? `Level ${level}` : "—"}**`];

  return ephemeral({
    embeds: [
      {
        author: { name: user.username, icon_url: avatarUrl(user.id, user.avatar) },
        title: "Word Solitaire — your record",
        description: lines.join("\n"),
        color: 0x1e7a46,
      },
    ],
  });
}

async function handleForget(interaction, env) {
  const user = interactionUser(interaction);
  if (!user) return badRequest();
  if (!env.DB) return ephemeral({ content: "Storage is not configured." });
  const hash = await playerHashForKey(`discord:${user.id}`);
  try {
    await env.DB.prepare("DELETE FROM sessions WHERE discord_id = ?").bind(user.id).run();
    await env.DB.prepare("DELETE FROM launches WHERE discord_id = ?").bind(user.id).run();
    await env.DB.prepare("DELETE FROM daily_results WHERE discord_id = ? OR player_hash = ?").bind(user.id, hash).run();
    await env.DB.prepare("DELETE FROM progress WHERE discord_id = ? OR player_hash = ?").bind(user.id, hash).run();
    await env.DB.prepare("DELETE FROM milestones WHERE player_hash = ?").bind(hash).run();
    await env.DB.prepare("DELETE FROM players WHERE discord_id = ?").bind(user.id).run();
  } catch {
    return ephemeral({ content: "Could not delete your data right now." });
  }
  return ephemeral({
    content: "Your Word Solitaire data was deleted. Messages already posted in this server stay in the channel.",
  });
}

/* ---------------------------------------------------------------- cron */

async function handleScheduled(controller, env) {
  if (!env.DB || !env.DISCORD_BOT_TOKEN) return;
  const scheduled = controller.scheduledTime || Date.now();
  const local = dailyParts(scheduled);
  const cron = String(controller.cron || "");

  // Two cron expressions cover both DST offsets: the daily at :05
  // (04:05/05:05 UTC) and the summary at :55 (03:55/04:55 UTC). The Eastern
  // clock decides which run acts, so the off-offset run is a no-op and the
  // other is a retry. Four invocations a day and two triggers: the Free plan
  // allows five triggers per account, and four separate UTC crons exceeded it.
  const isSummary = cron ? local.minute === 55 : local.hour >= 12;

  if (cron) {
    if (isSummary) {
      // 23:55 Eastern (04:55 UTC in winter), or the 00:55 summer retry for a
      // summary that failed at 23:55 the evening before.
      if (local.hour !== 23 && local.hour !== 0) return;
    } else if (local.minute !== 5 || (local.hour !== 0 && local.hour !== 1)) {
      // 00:05 Eastern (05:05 UTC in winter), or the 01:05 summer retry.
      return;
    }
  }

  // A summary that runs after midnight (the retry slot) reports the day that
  // just ended; at 23:55 it reports the current Eastern date.
  const date = isSummary && local.hour === 0 ? previousDate(local.date) : local.date;

  let channels = [];
  try {
    const rows = await env.DB.prepare(
      "SELECT channel_id, guild_id FROM channels WHERE enabled = 1 ORDER BY created_at ASC LIMIT ?",
    )
      .bind(CHANNEL_LIMIT)
      .all();
    channels = Array.isArray(rows?.results) ? rows.results : [];
  } catch {
    return;
  }

  if (!isSummary) {
    await Promise.allSettled(
      channels.map((channel) => postDailyChallenge(env, String(channel.channel_id), date)),
    );
    return;
  }

  await Promise.allSettled(
    channels.map((channel) =>
      postDailySummary(env, String(channel.channel_id), String(channel.guild_id), date),
    ),
  );

  try {
    const cutoff = new Date(Date.now() - RESULTS_RETENTION_DAYS * DAY_MS).toISOString().slice(0, 10);
    const updatedCutoff = new Date(Date.now() - RESULTS_RETENTION_DAYS * DAY_MS).toISOString();
    await env.DB.prepare("DELETE FROM daily_results WHERE date < ?").bind(cutoff).run();
    await env.DB.prepare("DELETE FROM progress WHERE discord_id IS NULL AND updated_at < ?").bind(updatedCutoff).run();
    await env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(Date.now() - SESSION_CLEANUP_MS).run();
    await env.DB.prepare("DELETE FROM launches WHERE created_at < ?").bind(Date.now() - DAY_MS).run();
    await env.DB.prepare("DELETE FROM rate_limits WHERE window_start < ?").bind(Date.now() - DAY_MS).run();
  } catch {
    /* cleanup is best effort */
  }
}

/* ---------------------------------------------------------------- router */

async function handleApi(request, env, ctx) {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/config" && request.method === "GET") return handleConfig(env);
  if (pathname === "/api/health" && request.method === "GET") {
    return json({
      ok: true,
      discord: Boolean(
        env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET && env.DISCORD_BOT_TOKEN && env.DISCORD_PUBLIC_KEY,
      ),
    });
  }
  // Kill switch: Discord's game surface can be taken out without a redeploy.
  // PING and static assets keep working so the interactions endpoint verifies
  // and the site still loads; every gameplay call answers 503.
  const disabled = env.ACTIVITY_DISABLED === ACTIVITY_DISABLED;
  if (pathname === "/api/interactions") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    return handleInteractions(request, env, ctx);
  }
  if (pathname === "/api/token") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (disabled) return json({ error: "unavailable" }, 503);
    return handleToken(request, env, Date.now());
  }

  if (pathname === "/api/progress" && request.method === "GET") {
    // A web player has no bearer token; its anonymous id is the only key. That
    // id stays in localStorage on the origin, so a reloaded tab can still read
    // the climb it recorded instead of trusting a device copy.
    const playerId = new URL(request.url).searchParams.get("playerId") || "";
    const identity = await identityFromRequest(request, env, playerId ? { playerId } : null);
    if (!identity) {
      return request.headers.get("authorization") ? json({ error: "unauthorized" }, 401) : badRequest("invalid_player");
    }
    return handleProgressRead(env, identity, Date.now());
  }

  if (pathname === "/api/daily/result" || pathname === "/api/progress") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (disabled) return json({ error: "unavailable" }, 503);
    const { tooLarge, body } = await readJson(request);
    if (tooLarge) return json({ error: "payload_too_large" }, 413);
    if (!body) return badRequest();
    const identity = await identityFromRequest(request, env, body);
    if (!identity) {
      return request.headers.get("authorization") ? json({ error: "unauthorized" }, 401) : badRequest("invalid_player");
    }
    const now = Date.now();
    const subject = identity.kind === "discord" ? `user:${identity.discordId}` : await ipSubject(request);
    if (await limited(env.DB, subject, USER_RATE_LIMIT, now)) return rateLimited();
    return pathname === "/api/progress"
      ? handleProgress(env, identity, now, body)
      : handleDailyResult(env, identity, now, body);
  }

  return notFound();
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, ctx);
      } catch {
        return unavailable();
      }
    }
    return env.ASSETS.fetch(request);
  },
  async scheduled(controller, env, ctx) {
    await handleScheduled(controller, env);
  },
};
