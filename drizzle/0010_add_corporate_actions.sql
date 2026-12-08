CREATE TABLE `corporate_actions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`symbol` text NOT NULL,
	`action_date` text NOT NULL,
	`kind` text NOT NULL,
	`ratio` real,
	`cash_amount` real,
	`source` text DEFAULT '' NOT NULL,
	`note` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `corporate_actions_symbol_date_idx` ON `corporate_actions` (`symbol`, `action_date`);
