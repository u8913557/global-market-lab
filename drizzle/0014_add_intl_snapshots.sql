CREATE TABLE `intl_snapshots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`payload` text NOT NULL,
	`fetched_at` integer NOT NULL
);
