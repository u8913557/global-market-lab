UPDATE `portfolio_state` SET `era` = 1 WHERE `era` = 2;
--> statement-breakpoint
UPDATE `sim_snapshots` SET `era` = 1 WHERE `account_key` = 'mantra' AND `era` = 2;
--> statement-breakpoint
UPDATE `sim_snapshots` SET `era` = 0 WHERE `account_key` = 'mantra' AND `era` = 1 AND `date` < '2026-12-09';
--> statement-breakpoint
UPDATE `mantra_stats` SET `era` = 1 WHERE `era` = 2;
--> statement-breakpoint
UPDATE `portfolio_trades` SET `era` = 1 WHERE `era` = 2;
--> statement-breakpoint
UPDATE `prediction_snapshots` SET `era` = 1 WHERE `method` = 'mantra' AND `era` = 2;
--> statement-breakpoint
UPDATE `days` SET `era` = 1 WHERE `date` >= '2026-12-09' AND `era` = 2;
--> statement-breakpoint
UPDATE `days` SET `era` = 0 WHERE `date` < '2026-12-09' AND `era` = 1;
