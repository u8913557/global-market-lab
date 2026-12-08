CREATE TABLE `sim_accounts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`key` text NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`start_date` text NOT NULL,
	`starting_cash` real DEFAULT 1000000 NOT NULL,
	`opening_value` real DEFAULT 0 NOT NULL,
	`opening_total` real DEFAULT 0 NOT NULL,
	`cash` real DEFAULT 1000000 NOT NULL,
	`rule_note` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sim_accounts_key_unique` ON `sim_accounts` (`key`);
--> statement-breakpoint
CREATE TABLE `sim_positions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_key` text NOT NULL,
	`symbol` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`shares` integer DEFAULT 0 NOT NULL,
	`avg_cost` real DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sim_trades` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_key` text NOT NULL,
	`date` text NOT NULL,
	`checkpoint` text DEFAULT '' NOT NULL,
	`symbol` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`side` text NOT NULL,
	`shares` integer NOT NULL,
	`price` real NOT NULL,
	`amount` real NOT NULL,
	`cash_after` real NOT NULL,
	`realized_pnl` real,
	`signal` text DEFAULT '' NOT NULL,
	`note` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sim_snapshots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_key` text NOT NULL,
	`date` text NOT NULL,
	`cash` real NOT NULL,
	`positions_value` real NOT NULL,
	`total_assets` real NOT NULL,
	`created_at` integer NOT NULL
);
