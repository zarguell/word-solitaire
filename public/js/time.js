// The daily board rolls over at midnight in US Eastern time, which follows
// daylight saving. Everything that keys a daily board — the level key, results,
// bot posts, streaks, the home-screen countdown — reads the same Eastern
// calendar date here, so the game, the bot and the leaderboard cannot disagree
// about which day it is.
//
// Dailies used to roll over at midnight UTC. For players in the US that meant
// the board changed at 19:00 or 20:00 local time; the Eastern date is now the
// key for all daily data.

export const DAILY_TIME_ZONE = "America/New_York";
export const DAILY_EPOCH = Date.UTC(2026, 0, 1);
export const DAY_MS = 86400000;

// One formatter, built once: formatToParts is the only way to get a calendar
// date in a named zone that does not depend on the runtime's local time.
const EASTERN_PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: DAILY_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function formatParts(ms) {
  const parts = {};
  for (const part of EASTERN_PARTS.formatToParts(new Date(ms))) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return parts;
}

/** Eastern wall-clock parts for an instant, with the date as `YYYY-MM-DD`. */
export function dailyParts(ms = Date.now()) {
  const parts = formatParts(ms);
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    date: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

/** The Eastern calendar date (`YYYY-MM-DD`) at an instant. */
export function dailyDate(ms = Date.now()) {
  return dailyParts(ms).date;
}

/** Split a `YYYY-MM-DD` string into numbers without any timezone involved. */
export function dateParts(date) {
  const [year, month, day] = String(date).split("-").map(Number);
  return { year, month, day };
}

export function previousDate(date) {
  const { year, month, day } = dateParts(date);
  return new Date(Date.UTC(year, month - 1, day) - DAY_MS).toISOString().slice(0, 10);
}

/** Daily number shown in the UI; a calendar difference, so DST is irrelevant. */
export function dailyNumber(date) {
  const { year, month, day } = dateParts(date);
  return Math.floor((Date.UTC(year, month - 1, day) - DAILY_EPOCH) / DAY_MS) + 1;
}

/**
 * The instant of the next Eastern midnight.
 *
 * Eastern midnight is 04:00 UTC under EDT and 05:00 UTC under EST. DST changes
 * at 02:00 local, never at midnight, so the correct instant is whichever of
 * those two lands on the next Eastern calendar date — including the
 * spring-forward and fall-back days.
 */
export function nextDailyReset(ms = Date.now()) {
  const { year, month, day } = dailyParts(ms);
  const nextDate = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
  for (const hour of [4, 5]) {
    const candidate = Date.UTC(year, month - 1, day + 1, hour, 0, 0, 0);
    if (dailyDate(candidate) === nextDate) return candidate;
  }
  // Unreachable for US Eastern; keep a sane value rather than NaN.
  return Date.UTC(year, month - 1, day + 1, 5, 0, 0, 0);
}

/** `HH:MM` until the next daily reset, for the home screen. */
export function countdownToNextDaily(ms = Date.now()) {
  const remaining = Math.max(0, nextDailyReset(ms) - ms);
  const hours = Math.floor(remaining / 3600000);
  const minutes = Math.floor((remaining % 3600000) / 60000);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}
