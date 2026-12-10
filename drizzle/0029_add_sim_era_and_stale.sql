-- Migration 0029: era columns for sim_snapshots / sim_positions /
-- sim_trades / prediction_snapshots, plus stale markers on
-- sim_snapshots (architecture fix, ported from Space 0026).
--
-- Naming note: the sim side of this codebase calls the generation
-- `generation` (sim_accounts.generation, sim_account_archives.
-- generation); the new columns are named `era` to match Space and
-- the mantra side (portfolio_state.era), and they always carry the
-- account's generation number (sim accounts) or era (mantra).
--
-- Backfill boundary: era 2's actual startDate is 2026-12-09 (the
-- account was restarted after the 2026-12-09 close, and 2026-12-10
-- is era 2's first full trading day), so every date-based backfill
-- below uses >= '2026-12-09'.
--
-- Restarts on this codebase rename the closed generation's rows to
-- the `archive:<id>` key (see restartSimAccount), so backfills
-- resolve the era from the archive row for `archive:` keys and
-- from the live account otherwise.
ALTER TABLE `sim_snapshots` ADD COLUMN `era` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
UPDATE `sim_snapshots` SET `era` = 2 WHERE `account_key` = 'mantra' AND `date` >= '2026-12-09';
--> statement-breakpoint
UPDATE `sim_snapshots` SET `era` = (
	SELECT `generation` FROM `sim_account_archives`
	WHERE `sim_account_archives`.`id` = CAST(substr(`sim_snapshots`.`account_key`, 9) AS INTEGER)
) WHERE `account_key` LIKE 'archive:%' AND EXISTS (
	SELECT 1 FROM `sim_account_archives`
	WHERE `sim_account_archives`.`id` = CAST(substr(`sim_snapshots`.`account_key`, 9) AS INTEGER)
);
--> statement-breakpoint
UPDATE `sim_snapshots` SET `era` = (
	SELECT `generation` FROM `sim_accounts` WHERE `sim_accounts`.`key` = `sim_snapshots`.`account_key`
) WHERE `account_key` != 'mantra' AND `account_key` NOT LIKE 'archive:%' AND EXISTS (
	SELECT 1 FROM `sim_accounts` WHERE `sim_accounts`.`key` = `sim_snapshots`.`account_key`
);
--> statement-breakpoint
ALTER TABLE `sim_positions` ADD COLUMN `era` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
UPDATE `sim_positions` SET `era` = (
	SELECT `generation` FROM `sim_account_archives`
	WHERE `sim_account_archives`.`id` = CAST(substr(`sim_positions`.`account_key`, 9) AS INTEGER)
) WHERE `account_key` LIKE 'archive:%' AND EXISTS (
	SELECT 1 FROM `sim_account_archives`
	WHERE `sim_account_archives`.`id` = CAST(substr(`sim_positions`.`account_key`, 9) AS INTEGER)
);
--> statement-breakpoint
UPDATE `sim_positions` SET `era` = (
	SELECT `generation` FROM `sim_accounts` WHERE `sim_accounts`.`key` = `sim_positions`.`account_key`
) WHERE `account_key` NOT LIKE 'archive:%' AND EXISTS (
	SELECT 1 FROM `sim_accounts` WHERE `sim_accounts`.`key` = `sim_positions`.`account_key`
);
--> statement-breakpoint
ALTER TABLE `sim_trades` ADD COLUMN `era` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
UPDATE `sim_trades` SET `era` = (
	SELECT `generation` FROM `sim_account_archives`
	WHERE `sim_account_archives`.`id` = CAST(substr(`sim_trades`.`account_key`, 9) AS INTEGER)
) WHERE `account_key` LIKE 'archive:%' AND EXISTS (
	SELECT 1 FROM `sim_account_archives`
	WHERE `sim_account_archives`.`id` = CAST(substr(`sim_trades`.`account_key`, 9) AS INTEGER)
);
--> statement-breakpoint
UPDATE `sim_trades` SET `era` = (
	SELECT `generation` FROM `sim_accounts` WHERE `sim_accounts`.`key` = `sim_trades`.`account_key`
) WHERE `account_key` NOT LIKE 'archive:%' AND EXISTS (
	SELECT 1 FROM `sim_accounts` WHERE `sim_accounts`.`key` = `sim_trades`.`account_key`
);
--> statement-breakpoint
ALTER TABLE `prediction_snapshots` ADD COLUMN `era` integer;
--> statement-breakpoint
UPDATE `prediction_snapshots` SET `era` = 2 WHERE `method` = 'mantra' AND `target_date` >= '2026-12-09';
--> statement-breakpoint
ALTER TABLE `sim_snapshots` ADD COLUMN `stale` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sim_snapshots` ADD COLUMN `stale_symbols` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
DELETE FROM `sim_snapshots` WHERE `id` NOT IN (
	SELECT MAX(`id`) FROM `sim_snapshots`
	GROUP BY `account_key`, `era`, `date`
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sim_snapshots_account_era_date_unique` ON `sim_snapshots` (`account_key`, `era`, `date`);
