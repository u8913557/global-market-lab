ALTER TABLE days ADD COLUMN era INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE mantra_stats ADD COLUMN era INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
UPDATE days SET era = 2 WHERE date >= '2026-12-09';
--> statement-breakpoint
UPDATE mantra_stats SET era = 2 WHERE date >= '2026-12-09';
