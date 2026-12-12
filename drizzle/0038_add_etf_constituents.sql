CREATE TABLE etf_constituents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  etf_code TEXT NOT NULL,
  issuer TEXT NOT NULL DEFAULT '',
  constituent_code TEXT NOT NULL,
  constituent_name TEXT NOT NULL DEFAULT '',
  weight REAL NOT NULL,
  data_date TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX etf_constituents_unique
  ON etf_constituents (etf_code, data_date, constituent_code);
