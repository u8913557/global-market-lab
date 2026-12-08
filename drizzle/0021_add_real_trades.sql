CREATE TABLE `real_trades` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`date` text NOT NULL,
	`account` text DEFAULT '主要帳戶' NOT NULL,
	`symbol` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`side` text NOT NULL,
	`shares` integer NOT NULL,
	`price` real NOT NULL,
	`amount` real NOT NULL,
	`note` text,
	`created_at` integer NOT NULL
);
