CREATE TABLE earnings_commentaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  year INTEGER NOT NULL,
  quarter INTEGER NOT NULL,
  label TEXT NOT NULL,
  changed TEXT NOT NULL,
  vs_expectation TEXT NOT NULL,
  watch_next TEXT NOT NULL,
  facts_json TEXT NOT NULL DEFAULT '[]',
  sources_json TEXT NOT NULL DEFAULT '[]',
  snapshot_json TEXT NOT NULL DEFAULT '{}',
  data_date TEXT,
  report_date TEXT NOT NULL DEFAULT '',
  ai_ok INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX earnings_commentaries_symbol_idx ON earnings_commentaries (symbol, created_at);
