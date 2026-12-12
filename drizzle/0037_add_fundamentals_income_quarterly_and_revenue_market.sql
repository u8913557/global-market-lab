ALTER TABLE twse_revenue_monthly ADD COLUMN market TEXT NOT NULL DEFAULT 'listed';
--> statement-breakpoint
CREATE TABLE fund_income_quarterly (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year INTEGER NOT NULL,
  quarter INTEGER NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  market TEXT NOT NULL DEFAULT 'listed',
  industry_type TEXT NOT NULL DEFAULT 'ci',
  revenue_thousand REAL,
  gross_profit_thousand REAL,
  eps_cum REAL,
  report_date TEXT NOT NULL DEFAULT '',
  fetched_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX fund_income_quarterly_yq_code_idx ON fund_income_quarterly (year, quarter, code);
--> statement-breakpoint
CREATE INDEX fund_income_quarterly_code_yq_idx ON fund_income_quarterly (code, year, quarter);
