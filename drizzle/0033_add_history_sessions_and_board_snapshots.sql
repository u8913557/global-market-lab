CREATE TABLE `history_sessions` (
	`date` text PRIMARY KEY NOT NULL,
	`payload` text NOT NULL,
	`fetched_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `board_snapshots` (
	`key` text PRIMARY KEY NOT NULL,
	`trade_date` text DEFAULT '' NOT NULL,
	`payload` text NOT NULL,
	`computed_at` integer NOT NULL
);
