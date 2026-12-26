ALTER TABLE `sim_accounts` ADD COLUMN `era` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sim_trades` ADD COLUMN `era` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `portfolio_state` ADD COLUMN `era_start_date` text;
--> statement-breakpoint
CREATE TABLE `sim_account_archives` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_key` text NOT NULL,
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
