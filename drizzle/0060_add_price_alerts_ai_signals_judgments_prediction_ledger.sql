CREATE TABLE `price_alerts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`symbol` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`kind` text DEFAULT 'custom' NOT NULL,
	`direction` text DEFAULT 'below' NOT NULL,
	`pct` real,
	`target_price` real,
	`reference_price` real,
	`label` text DEFAULT '' NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`state` text DEFAULT 'armed' NOT NULL,
	`last_price` real,
	`last_checked_at` integer,
	`last_triggered_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `price_alerts_symbol_idx` ON `price_alerts` (`symbol`,`enabled`);
--> statement-breakpoint
CREATE TABLE `price_alert_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`alert_id` integer NOT NULL,
	`symbol` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`direction` text DEFAULT 'below' NOT NULL,
	`price` real NOT NULL,
	`target_price` real NOT NULL,
	`trade_date` text DEFAULT '' NOT NULL,
	`trade_time` text DEFAULT '' NOT NULL,
	`notified` integer DEFAULT 0 NOT NULL,
	`message` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `price_alert_events_created_idx` ON `price_alert_events` (`created_at`);
--> statement-breakpoint
CREATE TABLE `ai_model_state` (
	`id` integer PRIMARY KEY NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`weights_json` text DEFAULT '{}' NOT NULL,
	`up_threshold` real DEFAULT 58 NOT NULL,
	`down_threshold` real DEFAULT 42 NOT NULL,
	`range_k` real DEFAULT 1 NOT NULL,
	`confidence_cap` real DEFAULT 85 NOT NULL,
	`alerts_seeded` integer DEFAULT 0 NOT NULL,
	`judgment_notify` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ai_daily_judgments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`date` text NOT NULL,
	`phase` text NOT NULL,
	`headline` text DEFAULT '' NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`ai_ok` integer DEFAULT 0 NOT NULL,
	`payload` text NOT NULL,
	`generated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_daily_judgments_date_phase_unique` ON `ai_daily_judgments` (`date`,`phase`);
--> statement-breakpoint
CREATE TABLE `ai_prediction_ledger` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`target_date` text NOT NULL,
	`symbol` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`direction` text NOT NULL,
	`composite` real,
	`confidence` real NOT NULL,
	`base_close` real NOT NULL,
	`base_date` text NOT NULL,
	`expected_low` real,
	`expected_high` real,
	`support` real,
	`resistance` real,
	`stop_ref` real,
	`invalidation` text DEFAULT '' NOT NULL,
	`factors_json` text DEFAULT '{}' NOT NULL,
	`weights_json` text DEFAULT '{}' NOT NULL,
	`model_version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_prediction_ledger_target_symbol_unique` ON `ai_prediction_ledger` (`target_date`,`symbol`);
--> statement-breakpoint
CREATE INDEX `ai_prediction_ledger_target_idx` ON `ai_prediction_ledger` (`target_date`);
--> statement-breakpoint
CREATE TABLE `ai_prediction_grades` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ledger_id` integer NOT NULL,
	`actual_close` real,
	`actual_change_pct` real,
	`outcome` text,
	`range_hit` integer,
	`t1_close` real,
	`t1_change_pct` real,
	`t1_outcome` text,
	`t5_close` real,
	`t5_change_pct` real,
	`t5_outcome` text,
	`graded_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_prediction_grades_ledger_unique` ON `ai_prediction_grades` (`ledger_id`);
--> statement-breakpoint
CREATE TABLE `ai_adjustment_proposals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`param_key` text NOT NULL,
	`title` text NOT NULL,
	`evidence` text NOT NULL,
	`from_value` text DEFAULT '' NOT NULL,
	`to_value` text DEFAULT '' NOT NULL,
	`payload_json` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` integer NOT NULL,
	`decided_at` integer
);
--> statement-breakpoint
CREATE INDEX `ai_adjustment_proposals_status_idx` ON `ai_adjustment_proposals` (`status`,`created_at`);
