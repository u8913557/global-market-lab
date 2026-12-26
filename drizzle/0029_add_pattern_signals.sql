CREATE TABLE `pattern_signals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`basis_date` text NOT NULL,
	`symbol` text NOT NULL,
	`category` text NOT NULL,
	`kind` text NOT NULL,
	`signal_date` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`detail` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pattern_signals_basis_symbol_kind_date_unique` ON `pattern_signals` (`basis_date`, `symbol`, `kind`, `signal_date`);
