CREATE TABLE signal_replay_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  market TEXT NOT NULL,
  as_of TEXT,
  gate TEXT NOT NULL,
  gate_title TEXT NOT NULL DEFAULT '',
  stocks_ok INTEGER NOT NULL DEFAULT 0,
  stocks_total INTEGER NOT NULL DEFAULT 0,
  result_json TEXT NOT NULL DEFAULT '{}',
  executed_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX signal_replay_runs_market_executed_idx ON signal_replay_runs (market, executed_at);
