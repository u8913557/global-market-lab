CREATE TABLE `prediction_snapshots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`method` text NOT NULL,
	`target_date` text NOT NULL,
	`kind` text DEFAULT '' NOT NULL,
	`window_days` integer,
	`as_of` text DEFAULT '' NOT NULL,
	`probability` real,
	`direction` text DEFAULT '' NOT NULL,
	`payload` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
