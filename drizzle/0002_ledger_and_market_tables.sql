DROP TABLE IF EXISTS entries;
--> statement-breakpoint
CREATE TABLE days (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL UNIQUE,
  prev_close REAL,
  open REAL,
  high REAL,
  low REAL,
  close REAL,
  change_points REAL,
  change_pct REAL,
  matched TEXT NOT NULL DEFAULT '',
  verdict TEXT NOT NULL DEFAULT '',
  note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE mantra_stats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  mantra TEXT NOT NULL,
  outcome TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE portfolio_state (
  id INTEGER PRIMARY KEY,
  cash REAL NOT NULL DEFAULT 1000000,
  starting_cash REAL NOT NULL DEFAULT 1000000,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  shares INTEGER NOT NULL DEFAULT 0,
  avg_cost REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE portfolio_trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  symbol TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  side TEXT NOT NULL,
  shares INTEGER NOT NULL,
  price REAL NOT NULL,
  amount REAL NOT NULL,
  mantra TEXT NOT NULL DEFAULT '',
  note TEXT,
  cash_after REAL NOT NULL,
  realized_pnl REAL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE improved_mantras (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE quote_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL DEFAULT '0050',
  name TEXT NOT NULL DEFAULT '',
  trade_date TEXT NOT NULL,
  trade_time TEXT NOT NULL DEFAULT '',
  open REAL,
  high REAL,
  low REAL,
  latest REAL,
  prev_close REAL,
  fetched_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE market_predictions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'final',
  probability REAL,
  direction TEXT NOT NULL DEFAULT '',
  basis TEXT NOT NULL DEFAULT '',
  actual_close REAL,
  actual_change_pct REAL,
  outcome TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE market_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trade_date TEXT NOT NULL,
  payload TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);
