CREATE TABLE `focus_state` (
	`id` integer PRIMARY KEY NOT NULL,
	`symbol` text DEFAULT '0050' NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `focus_targets` (
	`symbol` text PRIMARY KEY NOT NULL,
	`target_price` real NOT NULL,
	`updated_at` integer NOT NULL
);
