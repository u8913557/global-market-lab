ALTER TABLE theses ADD COLUMN invalidation_triggered INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE theses ADD COLUMN invalidation_triggered_date TEXT;
--> statement-breakpoint
CREATE TABLE thesis_sim_recommendations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thesis_id INTEGER NOT NULL,
  symbol TEXT NOT NULL,
  date TEXT NOT NULL,
  recommendation TEXT NOT NULL,
  basis TEXT NOT NULL,
  pillar_total INTEGER NOT NULL DEFAULT 0,
  on_track_count INTEGER NOT NULL DEFAULT 0,
  lagging_count INTEGER NOT NULL DEFAULT 0,
  watching_count INTEGER NOT NULL DEFAULT 0,
  invalidation_triggered INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX thesis_sim_recommendations_thesis_idx ON thesis_sim_recommendations (thesis_id, date, id);
