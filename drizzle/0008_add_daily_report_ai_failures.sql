CREATE TABLE `daily_report_ai_failures` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`report_date` text NOT NULL,
	`attempted_at` integer NOT NULL,
	`error` text DEFAULT '' NOT NULL
);
