CREATE TABLE `method_predictions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`date` text NOT NULL,
	`method` text NOT NULL,
	`kind` text DEFAULT 'final' NOT NULL,
	`probability` real,
	`direction` text DEFAULT '' NOT NULL,
	`basis` text DEFAULT '' NOT NULL,
	`detail` text DEFAULT '' NOT NULL,
	`actual_close` real,
	`actual_change_pct` real,
	`outcome` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
