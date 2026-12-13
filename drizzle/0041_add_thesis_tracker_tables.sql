CREATE TABLE theses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'stock',
  statement TEXT NOT NULL,
  key_assumptions TEXT NOT NULL DEFAULT '',
  invalidation TEXT NOT NULL,
  catalysts TEXT NOT NULL DEFAULT '',
  confidence TEXT NOT NULL DEFAULT 'medium',
  last_reviewed_date TEXT,
  next_review_date TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX theses_symbol_unique ON theses (symbol);
--> statement-breakpoint
CREATE TABLE thesis_pillars (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thesis_id INTEGER NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  expectation TEXT NOT NULL DEFAULT '',
  current_status TEXT NOT NULL DEFAULT '',
  trend TEXT NOT NULL DEFAULT 'watching',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX thesis_pillars_thesis_idx ON thesis_pillars (thesis_id, sort_order);
--> statement-breakpoint
CREATE TABLE thesis_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thesis_id INTEGER NOT NULL,
  pillar_id INTEGER,
  date TEXT NOT NULL,
  note TEXT NOT NULL,
  impact TEXT NOT NULL DEFAULT 'neutral',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX thesis_updates_thesis_idx ON thesis_updates (thesis_id, date);
--> statement-breakpoint
CREATE TABLE thesis_metric_ranges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thesis_id INTEGER NOT NULL,
  metric_key TEXT NOT NULL,
  range_text TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX thesis_metric_ranges_unique ON thesis_metric_ranges (thesis_id, metric_key);
