ALTER TABLE sim_trades ADD COLUMN reference_price REAL;
--> statement-breakpoint
ALTER TABLE sim_trades ADD COLUMN slippage_bps REAL NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE sim_trades ADD COLUMN slippage_amount REAL NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE sim_channel_signal_locks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_key TEXT NOT NULL,
  era INTEGER NOT NULL DEFAULT 1,
  date TEXT NOT NULL,
  direction TEXT NOT NULL,
  target_multiple REAL NOT NULL,
  channel_lower REAL NOT NULL,
  channel_mid REAL NOT NULL,
  channel_upper REAL NOT NULL,
  index_close REAL NOT NULL,
  atr REAL NOT NULL,
  mode TEXT NOT NULL DEFAULT 'in',
  triggers_json TEXT NOT NULL DEFAULT '[]',
  locked_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX sim_channel_signal_locks_account_date_idx ON sim_channel_signal_locks (account_key, date);
