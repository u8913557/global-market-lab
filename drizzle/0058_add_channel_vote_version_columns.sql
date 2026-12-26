ALTER TABLE sim_channel_state ADD COLUMN signal_rule TEXT;
--> statement-breakpoint
ALTER TABLE sim_channel_state ADD COLUMN bullish_votes INTEGER;
--> statement-breakpoint
ALTER TABLE sim_channel_state ADD COLUMN votes_json TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE sim_channel_signal_locks ADD COLUMN signal_rule TEXT;
--> statement-breakpoint
ALTER TABLE sim_channel_signal_locks ADD COLUMN bullish_votes INTEGER;
--> statement-breakpoint
ALTER TABLE sim_channel_signal_locks ADD COLUMN votes_json TEXT NOT NULL DEFAULT '[]';
