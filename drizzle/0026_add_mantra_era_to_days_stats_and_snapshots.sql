-- Migration 0026: era columns for days / mantra_stats / sim_snapshots /
-- sim_positions / prediction_snapshots, plus stale markers on
-- sim_snapshots.
--
-- Backfill boundary: era 2's actual startDate is 2026-12-09 (verified
-- against the live data: the account was restarted after the
-- 2026-12-09 close, and 2026-12-10 is era 2's first full trading
-- day), so every date-based backfill below uses >= '2026-12-09'.
-- The code constant MANTRA_RESTART_DATE = "2026-12-10" is the
-- originally planned date and is now stale; it is intentionally NOT
-- changed by this migration. Era 1's archive endDate default
-- "2026-12-09" and era 2's startDate 2026-12-09 name the same
-- boundary day (restart after the close), so 2026-12-09 rows in
-- days / mantra_stats belong to era 2 under this rule.
--
-- mantra_stats deliberately gets NO unique index here: pre-existing
-- duplicates are unverified, and recordDay's delete-then-insert
-- already guarantees at most one mantra row per (date, era).
ALTER TABLE `days` ADD COLUMN `era` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `mantra_stats` ADD COLUMN `era` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
UPDATE `days` SET `era` = 2 WHERE `date` >= '2026-12-09';
--> statement-breakpoint
UPDATE `mantra_stats` SET `era` = 2 WHERE `date` >= '2026-12-09';
--> statement-breakpoint
ALTER TABLE `sim_snapshots` ADD COLUMN `era` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
UPDATE `sim_snapshots` SET `era` = 2 WHERE `account_key` = 'mantra' AND `date` >= '2026-12-09';
--> statement-breakpoint
UPDATE `sim_snapshots` SET `era` = (
	SELECT `era` FROM `sim_account_archives`
	WHERE `sim_account_archives`.`account_key` = `sim_snapshots`.`account_key`
		AND `sim_snapshots`.`date` >= `sim_account_archives`.`start_date`
		AND `sim_snapshots`.`date` <= `sim_account_archives`.`end_date`
	ORDER BY `sim_account_archives`.`era` DESC
	LIMIT 1
) WHERE EXISTS (
	SELECT 1 FROM `sim_account_archives`
	WHERE `sim_account_archives`.`account_key` = `sim_snapshots`.`account_key`
		AND `sim_snapshots`.`date` >= `sim_account_archives`.`start_date`
		AND `sim_snapshots`.`date` <= `sim_account_archives`.`end_date`
);
--> statement-breakpoint
UPDATE `sim_snapshots` SET `era` = (
	SELECT `era` FROM `sim_accounts` WHERE `sim_accounts`.`key` = `sim_snapshots`.`account_key`
) WHERE `account_key` != 'mantra' AND NOT EXISTS (
	SELECT 1 FROM `sim_account_archives`
	WHERE `sim_account_archives`.`account_key` = `sim_snapshots`.`account_key`
		AND `sim_snapshots`.`date` >= `sim_account_archives`.`start_date`
		AND `sim_snapshots`.`date` <= `sim_account_archives`.`end_date`
) AND EXISTS (
	SELECT 1 FROM `sim_accounts` WHERE `sim_accounts`.`key` = `sim_snapshots`.`account_key`
);
--> statement-breakpoint
ALTER TABLE `sim_positions` ADD COLUMN `era` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
UPDATE `sim_positions` SET `era` = (SELECT `era` FROM `sim_accounts` WHERE `sim_accounts`.`key` = `sim_positions`.`account_key`);
--> statement-breakpoint
ALTER TABLE `prediction_snapshots` ADD COLUMN `era` integer;
--> statement-breakpoint
UPDATE `prediction_snapshots` SET `era` = 2 WHERE `method` = 'mantra' AND `target_date` >= '2026-12-09';
--> statement-breakpoint
ALTER TABLE `sim_snapshots` ADD COLUMN `stale` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sim_snapshots` ADD COLUMN `stale_symbols` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `sim_snapshots_account_era_date_unique` ON `sim_snapshots` (`account_key`, `era`, `date`);
