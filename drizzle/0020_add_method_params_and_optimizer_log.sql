CREATE TABLE `method_params` (
	`method` text PRIMARY KEY NOT NULL,
	`params` text DEFAULT '{}' NOT NULL,
	`pending_params` text,
	`pending_note` text DEFAULT '' NOT NULL,
	`pending_at` integer,
	`last_run_note` text DEFAULT '' NOT NULL,
	`last_run_at` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `method_param_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`method` text NOT NULL,
	`source` text NOT NULL,
	`before` text DEFAULT '{}' NOT NULL,
	`after` text DEFAULT '{}' NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL
);
