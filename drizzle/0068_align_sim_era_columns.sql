-- Align self-hosted sim columns with the Space schema (era naming):
-- portfolio_state.restart_date -> era_start_date,
-- sim_accounts.generation -> era,
-- sim_account_archives.generation -> era and
-- final_total -> final_total_assets, plus the archive detail
-- columns the Space schema declares. Existing rows keep their
-- values; new archive columns backfill from opening/final totals.
ALTER TABLE `portfolio_state` RENAME COLUMN `restart_date` TO `era_start_date`;
--> statement-breakpoint
ALTER TABLE `sim_accounts` RENAME COLUMN `generation` TO `era`;
--> statement-breakpoint
ALTER TABLE `sim_account_archives` RENAME COLUMN `generation` TO `era`;
--> statement-breakpoint
ALTER TABLE `sim_account_archives` RENAME COLUMN `final_total` TO `final_total_assets`;
--> statement-breakpoint
ALTER TABLE `sim_account_archives` ADD COLUMN `starting_cash` real NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE `sim_account_archives` ADD COLUMN `final_cash` real NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE `sim_account_archives` ADD COLUMN `final_positions_value` real NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE `sim_account_archives` ADD COLUMN `positions_json` text NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE `sim_account_archives` ADD COLUMN `note` text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE `sim_account_archives` ADD COLUMN `created_at` integer NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE `sim_account_archives` SET `starting_cash` = `opening_total` WHERE `starting_cash` = 0;
