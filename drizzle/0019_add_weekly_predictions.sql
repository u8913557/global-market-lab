CREATE TABLE `weekly_predictions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`target_week_end` text NOT NULL,
	`window_days` integer NOT NULL,
	`expected_pct` real NOT NULL,
	`direction` text DEFAULT '' NOT NULL,
	`basis` text DEFAULT '' NOT NULL,
	`actual_change_pct` real,
	`outcome` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
