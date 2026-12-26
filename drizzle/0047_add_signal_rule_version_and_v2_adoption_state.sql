ALTER TABLE signal_lights ADD COLUMN rule_version TEXT NOT NULL DEFAULT 'v1';
--> statement-breakpoint
ALTER TABLE signal_lights ADD COLUMN candidate_key TEXT;
--> statement-breakpoint
ALTER TABLE signal_replay_runs ADD COLUMN selected_candidate_key TEXT;
--> statement-breakpoint
ALTER TABLE signal_replay_runs ADD COLUMN selected_beats_v1 INTEGER;
--> statement-breakpoint
CREATE TABLE `signal_rule_state` (
	`market` text PRIMARY KEY NOT NULL,
	`rule_version` text NOT NULL DEFAULT 'v1',
	`candidate_key` text,
	`effective_from` text,
	`evidence_json` text NOT NULL DEFAULT '{}',
	`decided_at` integer NOT NULL
);
