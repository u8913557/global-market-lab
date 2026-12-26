CREATE TABLE twse_valuation_daily (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  close REAL,
  pe REAL,
  dividend_yield REAL,
  pb REAL,
  fetched_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX twse_valuation_daily_date_code_idx ON twse_valuation_daily (date, code);
--> statement-breakpoint
CREATE INDEX twse_valuation_daily_code_date_idx ON twse_valuation_daily (code, date);
--> statement-breakpoint
CREATE TABLE twse_margin_daily (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  margin_buy REAL,
  margin_sell REAL,
  margin_cash_repay REAL,
  margin_prev_balance REAL,
  margin_balance REAL,
  margin_limit REAL,
  short_buy REAL,
  short_sell REAL,
  short_stock_repay REAL,
  short_prev_balance REAL,
  short_balance REAL,
  short_limit REAL,
  offset_lots REAL,
  fetched_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX twse_margin_daily_date_code_idx ON twse_margin_daily (date, code);
--> statement-breakpoint
CREATE INDEX twse_margin_daily_code_date_idx ON twse_margin_daily (code, date);
--> statement-breakpoint
CREATE TABLE twse_revenue_monthly (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year_month TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  industry TEXT NOT NULL DEFAULT '',
  revenue_thousand REAL,
  mom_pct REAL,
  yoy_pct REAL,
  cum_revenue_thousand REAL,
  cum_yoy_pct REAL,
  report_date TEXT NOT NULL DEFAULT '',
  fetched_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX twse_revenue_monthly_ym_code_idx ON twse_revenue_monthly (year_month, code);
--> statement-breakpoint
CREATE INDEX twse_revenue_monthly_code_ym_idx ON twse_revenue_monthly (code, year_month);
--> statement-breakpoint
CREATE TABLE twse_daily_bars (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  open REAL,
  high REAL,
  low REAL,
  close REAL NOT NULL,
  change_points REAL,
  volume_shares REAL,
  value REAL,
  trades REAL,
  source TEXT NOT NULL DEFAULT '',
  fetched_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX twse_daily_bars_date_code_idx ON twse_daily_bars (date, code);
--> statement-breakpoint
CREATE INDEX twse_daily_bars_code_date_idx ON twse_daily_bars (code, date);
--> statement-breakpoint
CREATE TABLE twse_backfill_state (
  key TEXT PRIMARY KEY,
  cursor TEXT NOT NULL DEFAULT '',
  target_from TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
