CREATE TABLE download_cache (
  key TEXT PRIMARY KEY,
  dataset TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL DEFAULT '{}',
  source TEXT NOT NULL DEFAULT '',
  data_date TEXT,
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER
);
--> statement-breakpoint
CREATE TABLE mops_announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedup_key TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  announce_date TEXT NOT NULL,
  announce_time TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  clause TEXT NOT NULL DEFAULT '',
  fact_date TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'MOPS',
  fetched_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX mops_announcements_code_date_idx ON mops_announcements (code, announce_date);
--> statement-breakpoint
CREATE INDEX mops_announcements_date_idx ON mops_announcements (announce_date);
--> statement-breakpoint
CREATE TABLE intraday_sessions (
  symbol TEXT NOT NULL,
  source TEXT NOT NULL,
  date TEXT NOT NULL,
  prev_close REAL,
  tz TEXT NOT NULL DEFAULT 'Asia/Taipei',
  final INTEGER NOT NULL DEFAULT 0,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (symbol, source, date)
);
--> statement-breakpoint
CREATE TABLE intraday_points (
  symbol TEXT NOT NULL,
  source TEXT NOT NULL,
  date TEXT NOT NULL,
  minute INTEGER NOT NULL,
  price REAL,
  volume REAL,
  value REAL,
  open REAL,
  high REAL,
  low REAL,
  close REAL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (symbol, source, date, minute)
);
--> statement-breakpoint
CREATE TABLE opening_bars (
  symbol TEXT NOT NULL,
  source TEXT NOT NULL,
  date TEXT NOT NULL,
  start_min INTEGER NOT NULL,
  open REAL,
  high REAL,
  low REAL,
  close REAL NOT NULL,
  volume REAL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (symbol, source, date, start_min)
);
--> statement-breakpoint
CREATE TABLE yahoo_daily_bars (
  ticker TEXT NOT NULL,
  date TEXT NOT NULL,
  open REAL,
  high REAL,
  low REAL,
  close REAL NOT NULL,
  adj_close REAL,
  volume REAL,
  final INTEGER NOT NULL DEFAULT 0,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (ticker, date)
);
--> statement-breakpoint
CREATE TABLE yahoo_dividend_events (
  ticker TEXT NOT NULL,
  ex_date TEXT NOT NULL,
  amount REAL NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (ticker, ex_date)
);
--> statement-breakpoint
CREATE TABLE taifex_futures_daily (
  report_date TEXT NOT NULL,
  contract TEXT NOT NULL,
  contract_month TEXT NOT NULL,
  session TEXT NOT NULL,
  open REAL,
  high REAL,
  low REAL,
  last REAL,
  change REAL,
  change_pct REAL,
  volume REAL,
  settle REAL,
  open_interest REAL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (report_date, contract, contract_month, session)
);
--> statement-breakpoint
CREATE TABLE tx_night_snapshots (
  session_start_date TEXT NOT NULL,
  source TEXT NOT NULL,
  quote_time TEXT NOT NULL,
  last REAL NOT NULL,
  change REAL,
  change_pct REAL,
  contract_month TEXT NOT NULL DEFAULT '',
  prev_settle REAL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (session_start_date, source, quote_time)
);
--> statement-breakpoint
CREATE TABLE live_order_books (
  symbol TEXT NOT NULL,
  date TEXT NOT NULL,
  data_time TEXT NOT NULL,
  payload TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (symbol, date, data_time)
);
--> statement-breakpoint
DELETE FROM quote_snapshots
WHERE id NOT IN (
  SELECT MAX(id) FROM quote_snapshots
  GROUP BY symbol, trade_date, trade_time, source
);
--> statement-breakpoint
CREATE UNIQUE INDEX quote_snapshots_identity_unique
  ON quote_snapshots (symbol, trade_date, trade_time, source);
