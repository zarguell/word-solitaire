-- Full Discord app support: OAuth sessions, Activity launches, per-guild
-- announcement channels, and message ids for per-player daily records.

ALTER TABLE daily_results ADD COLUMN discord_id TEXT;
ALTER TABLE daily_results ADD COLUMN guild_id TEXT;
ALTER TABLE daily_results ADD COLUMN channel_id TEXT;
ALTER TABLE daily_results ADD COLUMN message_id TEXT;

ALTER TABLE progress ADD COLUMN discord_id TEXT;

CREATE INDEX IF NOT EXISTS daily_results_by_discord ON daily_results (discord_id, date);
CREATE INDEX IF NOT EXISTS daily_results_by_guild ON daily_results (guild_id, date);

CREATE TABLE IF NOT EXISTS players (
  discord_id TEXT PRIMARY KEY,
  username TEXT NOT NULL DEFAULT '',
  avatar TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  discord_id TEXT NOT NULL,
  guild_id TEXT,
  channel_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_by_user ON sessions (discord_id, expires_at);

CREATE TABLE IF NOT EXISTS launches (
  discord_id TEXT NOT NULL,
  guild_id TEXT NOT NULL DEFAULT '',
  channel_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (discord_id, guild_id, channel_id)
);

CREATE TABLE IF NOT EXISTS channels (
  channel_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS channels_by_guild ON channels (guild_id, enabled);

CREATE TABLE IF NOT EXISTS channel_posts (
  channel_id TEXT NOT NULL,
  date TEXT NOT NULL,
  challenge_at TEXT,
  summary_at TEXT,
  PRIMARY KEY (channel_id, date)
);
