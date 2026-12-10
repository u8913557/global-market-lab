-- Migration 0030: unique indexes for every upsert key (architecture
-- fix, ported from Space 0027). Each index is preceded by a dedup
-- that keeps the best surviving row (graded over ungraded, flagged
-- over unflagged, newest id otherwise). sim_snapshots is NOT
-- rebuilt here — its (account_key, era, date) index landed in
-- migration 0029.
--
-- Naming note: sim_account_archives keys on `generation` on this
-- codebase (Space keys the same table on `era`); the other keys
-- are identical to Space.
UPDATE `prediction_snapshots` SET `window_days` = -1 WHERE `window_days` IS NULL;
--> statement-breakpoint
DELETE FROM `prediction_snapshots` WHERE `id` NOT IN (
	SELECT MAX(`id`) FROM `prediction_snapshots`
	GROUP BY `method`, `target_date`, `kind`, `window_days`
);
--> statement-breakpoint
CREATE UNIQUE INDEX `prediction_snapshots_method_target_date_kind_window_days_unique` ON `prediction_snapshots` (`method`, `target_date`, `kind`, `window_days`);
--> statement-breakpoint
DELETE FROM `method_predictions` WHERE `id` IN (
	SELECT `a`.`id` FROM `method_predictions` AS `a` WHERE EXISTS (
		SELECT 1 FROM `method_predictions` AS `b`
		WHERE `b`.`date` = `a`.`date`
			AND `b`.`method` = `a`.`method`
			AND `b`.`kind` = `a`.`kind`
			AND `b`.`id` != `a`.`id`
			AND (
				(`b`.`outcome` IS NOT NULL) > (`a`.`outcome` IS NOT NULL)
				OR (
					(`b`.`outcome` IS NOT NULL) = (`a`.`outcome` IS NOT NULL)
					AND (
						(`b`.`data_quality` IS NOT NULL) > (`a`.`data_quality` IS NOT NULL)
						OR (
							(`b`.`data_quality` IS NOT NULL) = (`a`.`data_quality` IS NOT NULL)
							AND `b`.`id` > `a`.`id`
						)
					)
				)
			)
	)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `method_predictions_date_method_kind_unique` ON `method_predictions` (`date`, `method`, `kind`);
--> statement-breakpoint
DELETE FROM `market_predictions` WHERE `id` IN (
	SELECT `a`.`id` FROM `market_predictions` AS `a` WHERE EXISTS (
		SELECT 1 FROM `market_predictions` AS `b`
		WHERE `b`.`date` = `a`.`date`
			AND `b`.`kind` = `a`.`kind`
			AND `b`.`id` != `a`.`id`
			AND (
				(`b`.`outcome` IS NOT NULL) > (`a`.`outcome` IS NOT NULL)
				OR (
					(`b`.`outcome` IS NOT NULL) = (`a`.`outcome` IS NOT NULL)
					AND `b`.`id` > `a`.`id`
				)
			)
	)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `market_predictions_date_kind_unique` ON `market_predictions` (`date`, `kind`);
--> statement-breakpoint
DELETE FROM `weekly_predictions` WHERE `id` IN (
	SELECT `a`.`id` FROM `weekly_predictions` AS `a` WHERE EXISTS (
		SELECT 1 FROM `weekly_predictions` AS `b`
		WHERE `b`.`target_week_end` = `a`.`target_week_end`
			AND `b`.`window_days` = `a`.`window_days`
			AND `b`.`id` != `a`.`id`
			AND (
				(`b`.`outcome` IS NOT NULL) > (`a`.`outcome` IS NOT NULL)
				OR (
					(`b`.`outcome` IS NOT NULL) = (`a`.`outcome` IS NOT NULL)
					AND `b`.`id` > `a`.`id`
				)
			)
	)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `weekly_predictions_target_week_end_window_days_unique` ON `weekly_predictions` (`target_week_end`, `window_days`);
--> statement-breakpoint
DELETE FROM `sim_trades` WHERE `id` NOT IN (
	SELECT MIN(`id`) FROM `sim_trades`
	GROUP BY `account_key`, `era`, `date`, `checkpoint`, `symbol`, `side`
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sim_trades_account_key_era_date_checkpoint_symbol_side_unique` ON `sim_trades` (`account_key`, `era`, `date`, `checkpoint`, `symbol`, `side`);
--> statement-breakpoint
UPDATE `sim_positions` SET
	`shares` = (
		SELECT SUM(`s`.`shares`) FROM `sim_positions` AS `s`
		WHERE `s`.`account_key` = `sim_positions`.`account_key`
			AND `s`.`era` = `sim_positions`.`era`
			AND `s`.`symbol` = `sim_positions`.`symbol`
	),
	`avg_cost` = (
		SELECT CASE WHEN SUM(`s`.`shares`) > 0
		THEN ROUND(SUM(`s`.`shares` * `s`.`avg_cost`) / SUM(`s`.`shares`), 4)
		ELSE 0 END
		FROM `sim_positions` AS `s`
		WHERE `s`.`account_key` = `sim_positions`.`account_key`
			AND `s`.`era` = `sim_positions`.`era`
			AND `s`.`symbol` = `sim_positions`.`symbol`
	)
WHERE `id` IN (
	SELECT MIN(`id`) FROM `sim_positions`
	GROUP BY `account_key`, `era`, `symbol`
);
--> statement-breakpoint
DELETE FROM `sim_positions` WHERE `id` NOT IN (
	SELECT MIN(`id`) FROM `sim_positions`
	GROUP BY `account_key`, `era`, `symbol`
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sim_positions_account_key_era_symbol_unique` ON `sim_positions` (`account_key`, `era`, `symbol`);
--> statement-breakpoint
DELETE FROM `mantra_stats` WHERE `id` NOT IN (
	SELECT MAX(`id`) FROM `mantra_stats`
	GROUP BY `era`, `date`, `mantra`
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mantra_stats_era_date_mantra_unique` ON `mantra_stats` (`era`, `date`, `mantra`);
--> statement-breakpoint
DELETE FROM `mantra_archives` WHERE `id` NOT IN (
	SELECT MIN(`id`) FROM `mantra_archives`
	GROUP BY `era`
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mantra_archives_era_unique` ON `mantra_archives` (`era`);
--> statement-breakpoint
DELETE FROM `sim_account_archives` WHERE `id` NOT IN (
	SELECT MIN(`id`) FROM `sim_account_archives`
	GROUP BY `account_key`, `generation`
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sim_account_archives_account_key_generation_unique` ON `sim_account_archives` (`account_key`, `generation`);
--> statement-breakpoint
DELETE FROM `strategy_positions` WHERE `id` NOT IN (
	SELECT MAX(`id`) FROM `strategy_positions`
	GROUP BY `strategy`, `symbol`
);
--> statement-breakpoint
CREATE UNIQUE INDEX `strategy_positions_strategy_symbol_unique` ON `strategy_positions` (`strategy`, `symbol`);
--> statement-breakpoint
DELETE FROM `corporate_actions` WHERE `id` NOT IN (
	SELECT MIN(`id`) FROM `corporate_actions`
	GROUP BY `symbol`, `action_date`, `kind`
);
--> statement-breakpoint
CREATE UNIQUE INDEX `corporate_actions_symbol_action_date_kind_unique` ON `corporate_actions` (`symbol`, `action_date`, `kind`);
--> statement-breakpoint
DELETE FROM `dividend_records` WHERE `id` NOT IN (
	SELECT MIN(`id`) FROM `dividend_records`
	GROUP BY `symbol`, `ex_date`, `pay_date`, `account`
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dividend_records_symbol_ex_date_pay_date_account_unique` ON `dividend_records` (`symbol`, `ex_date`, `pay_date`, `account`);
--> statement-breakpoint
DELETE FROM `portfolio_trades` WHERE `id` NOT IN (
	SELECT MIN(`id`) FROM `portfolio_trades`
	GROUP BY `date`, `symbol`, `side`, `mantra`, `era`
);
--> statement-breakpoint
CREATE UNIQUE INDEX `portfolio_trades_date_symbol_side_mantra_era_unique` ON `portfolio_trades` (`date`, `symbol`, `side`, `mantra`, `era`);
