CREATE TABLE `strategy_orders` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`strategy` text NOT NULL,
	`strategy_label` text DEFAULT '' NOT NULL,
	`symbol` text NOT NULL,
	`symbol_name` text DEFAULT '' NOT NULL,
	`side` text NOT NULL,
	`status` text NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`ordered_shares` real DEFAULT 0 NOT NULL,
	`filled_shares` real DEFAULT 0 NOT NULL,
	`order_date` text NOT NULL,
	`fill_date` text,
	`price` real,
	`amount` real DEFAULT 0 NOT NULL,
	`commission` real DEFAULT 0 NOT NULL,
	`tax` real DEFAULT 0 NOT NULL,
	`slippage_cost` real DEFAULT 0 NOT NULL,
	`source` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `strategy_positions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`strategy` text NOT NULL,
	`strategy_label` text DEFAULT '' NOT NULL,
	`symbol` text NOT NULL,
	`symbol_name` text DEFAULT '' NOT NULL,
	`shares` real DEFAULT 0 NOT NULL,
	`avg_cost` real DEFAULT 0 NOT NULL,
	`source` text NOT NULL,
	`run_symbol` text DEFAULT '' NOT NULL,
	`run_from` text,
	`run_to` text,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `strategy_latest_runs` (
	`strategy` text PRIMARY KEY NOT NULL,
	`strategy_label` text DEFAULT '' NOT NULL,
	`source` text NOT NULL,
	`run_symbol` text DEFAULT '' NOT NULL,
	`run_from` text,
	`run_to` text,
	`params_note` text DEFAULT '' NOT NULL,
	`order_count` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL
);
