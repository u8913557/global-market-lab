-- Migration 0056: align prediction_snapshots.window_days with the
-- -1 sentinel mechanism by rebuilding the table with
-- `window_days` integer DEFAULT -1 NOT NULL.
--
-- Stored -1 is the "no window" sentinel for every non-weekly
-- method: window_days is part of the (method, target_date, kind,
-- window_days) unique index, and SQLite treats NULLs as distinct
-- in a unique index, so a stored NULL would let duplicate
-- no-window rows coexist. Migration 0027 already rewrote the
-- historical NULLs to -1 before creating that unique index, and
-- the only write path, savePredictionSnapshot, writes
-- snap.windowDays ?? -1, so no NULL can be stored anymore; the
-- read actions map -1 back to null, so the client only ever
-- sees null. This migration closes the remaining drift: the
-- column was still declared nullable with no default in both
-- the DB and schema.ts. The COALESCE in the copy below is
-- defensive only — verified before applying that no NULL
-- remains (values are -1 / 60 / 120 only, no unique-key
-- duplicates). This table has no foreign keys and no triggers;
-- its unique index is recreated at the end of this migration.
CREATE TABLE `prediction_snapshots_new` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`method` text NOT NULL,
	`target_date` text NOT NULL,
	`kind` text DEFAULT '' NOT NULL,
	`window_days` integer DEFAULT -1 NOT NULL,
	`era` integer,
	`as_of` text DEFAULT '' NOT NULL,
	`probability` real,
	`direction` text DEFAULT '' NOT NULL,
	`payload` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `prediction_snapshots_new` (`id`, `method`, `target_date`, `kind`, `window_days`, `era`, `as_of`, `probability`, `direction`, `payload`, `created_at`, `updated_at`)
SELECT `id`, `method`, `target_date`, `kind`, COALESCE(`window_days`, -1), `era`, `as_of`, `probability`, `direction`, `payload`, `created_at`, `updated_at` FROM `prediction_snapshots`;
--> statement-breakpoint
DROP TABLE `prediction_snapshots`;
--> statement-breakpoint
ALTER TABLE `prediction_snapshots_new` RENAME TO `prediction_snapshots`;
--> statement-breakpoint
CREATE UNIQUE INDEX `prediction_snapshots_method_target_date_kind_window_days_unique` ON `prediction_snapshots` (`method`, `target_date`, `kind`, `window_days`);
