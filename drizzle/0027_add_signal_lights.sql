CREATE TABLE `signal_lights` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`date` text NOT NULL,
	`market` text DEFAULT 'US' NOT NULL,
	`symbol` text NOT NULL,
	`light` text NOT NULL,
	`snapshot` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `signal_lights_date_market_symbol_unique` ON `signal_lights` (`date`, `market`, `symbol`);
