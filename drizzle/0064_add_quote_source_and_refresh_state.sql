ALTER TABLE quote_snapshots ADD COLUMN source TEXT NOT NULL DEFAULT 'twse_mis';
--> statement-breakpoint
CREATE TABLE quote_refresh_state (
  id INTEGER PRIMARY KEY,
  last_source TEXT,
  last_success_at INTEGER,
  last_attempt_at INTEGER,
  last_responded_at INTEGER,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_failure_reason TEXT,
  stale INTEGER NOT NULL DEFAULT 0,
  stale_reason TEXT,
  quote_trade_date TEXT,
  quote_trade_time TEXT,
  updated_at INTEGER NOT NULL
);
