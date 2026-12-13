CREATE TABLE sim_channel_state (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_key TEXT NOT NULL,
  era INTEGER NOT NULL DEFAULT 1,
  last_processed_date TEXT,
  applied_target REAL,
  signal_date TEXT,
  signal_target REAL,
  channel_lower REAL,
  channel_mid REAL,
  channel_upper REAL,
  index_close REAL,
  atr REAL,
  tracking TEXT,
  candidate REAL,
  candidate_date TEXT,
  mode TEXT,
  last_switch_date TEXT,
  switches_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX sim_channel_state_account_era_idx ON sim_channel_state (account_key, era);
