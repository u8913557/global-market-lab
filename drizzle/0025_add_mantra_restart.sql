ALTER TABLE `portfolio_state` ADD `era` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `portfolio_trades` ADD `era` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
CREATE TABLE `mantra_archives` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`era` integer NOT NULL,
	`start_date` text NOT NULL,
	`end_date` text NOT NULL,
	`starting_cash` real NOT NULL,
	`opening_total` real NOT NULL,
	`final_cash` real NOT NULL,
	`final_positions_value` real NOT NULL,
	`final_total_assets` real NOT NULL,
	`positions_json` text DEFAULT '[]' NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL
);
