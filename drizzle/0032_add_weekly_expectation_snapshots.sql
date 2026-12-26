CREATE TABLE `weekly_expectation_snapshots` (
	`scope` text PRIMARY KEY NOT NULL,
	`as_of` text DEFAULT '' NOT NULL,
	`params_key` text DEFAULT '' NOT NULL,
	`payload` text NOT NULL,
	`computed_at` integer NOT NULL
);
