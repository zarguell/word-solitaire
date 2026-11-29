-- Word Solitaire: daily results, endless progress, Discord post bookkeeping.
-- Only hashed anonymous player ids and display names are stored.

CREATE TABLE IF NOT EXISTS daily_results (
  date TEXT NOT NULL,
  player_hash TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  won INTEGER NOT NULL DEFAULT 0,
  moves_used INTEGER NOT NULL DEFAULT 0,
  moves_left INTEGER NOT NULL DEFAULT 0,
  shared INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (date, player_hash)
);

CREATE INDEX IF NOT EXISTS daily_results_by_date ON daily_results (date, won, moves_left);

CREATE TABLE IF NOT EXISTS progress (
  player_hash TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  level INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS milestones (
  player_hash TEXT NOT NULL,
  level INTEGER NOT NULL,
  posted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (player_hash, level)
);

CREATE TABLE IF NOT EXISTS daily_posts (
  date TEXT PRIMARY KEY,
  challenge_posted_at TEXT,
  summary_posted_at TEXT
);

CREATE TABLE IF NOT EXISTS rate_limits (
  subject TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (subject, window_start)
);
