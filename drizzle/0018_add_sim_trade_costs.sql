ALTER TABLE `sim_trades` ADD COLUMN `commission` real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sim_trades` ADD COLUMN `tax` real DEFAULT 0 NOT NULL;
