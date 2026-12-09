ALTER TABLE portfolio_state ADD COLUMN restart_date TEXT;
--> statement-breakpoint
ALTER TABLE mantra_archives ADD COLUMN curve_json TEXT;
--> statement-breakpoint
ALTER TABLE sim_accounts ADD COLUMN generation INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
CREATE TABLE sim_account_archives (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  account_key TEXT NOT NULL,
  generation INTEGER NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  opening_total REAL NOT NULL,
  final_total REAL NOT NULL,
  UNIQUE (account_key, generation)
);
