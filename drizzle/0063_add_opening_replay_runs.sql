CREATE TABLE opening_replay_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  as_of TEXT,
  date_from TEXT,
  date_to TEXT,
  sessions INTEGER NOT NULL DEFAULT 0,
  stock_days INTEGER NOT NULL DEFAULT 0,
  stocks_ok INTEGER NOT NULL DEFAULT 0,
  stocks_total INTEGER NOT NULL DEFAULT 0,
  passed_states TEXT NOT NULL DEFAULT '',
  result_json TEXT NOT NULL DEFAULT '{}',
  executed_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX opening_replay_runs_executed_idx ON opening_replay_runs (executed_at);
