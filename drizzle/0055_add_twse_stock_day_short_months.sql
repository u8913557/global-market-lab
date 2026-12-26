CREATE TABLE `twse_stock_day_short_months` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`code` text NOT NULL,
	`year_month` text NOT NULL,
	`row_count` integer NOT NULL,
	`fetched_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `twse_stock_day_short_months_code_ym_idx` ON `twse_stock_day_short_months` (`code`,`year_month`);
