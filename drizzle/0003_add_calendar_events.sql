CREATE TABLE `calendar_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`date` text NOT NULL,
	`end_date` text,
	`time_label` text DEFAULT '' NOT NULL,
	`title` text NOT NULL,
	`detail` text DEFAULT '' NOT NULL,
	`kind` text DEFAULT 'company' NOT NULL,
	`symbol` text,
	`name` text,
	`source` text DEFAULT '' NOT NULL,
	`source_url` text,
	`origin` text DEFAULT 'known' NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
