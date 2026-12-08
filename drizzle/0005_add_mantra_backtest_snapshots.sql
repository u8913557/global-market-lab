CREATE TABLE `mantra_backtest_snapshots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`from_date` text NOT NULL,
	`to_date` text NOT NULL,
	`sessions` integer NOT NULL,
	`payload` text NOT NULL,
	`fetched_at` integer NOT NULL
);
