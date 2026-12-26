ALTER TABLE signal_replay_runs ADD COLUMN window_years INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
CREATE INDEX signal_replay_runs_market_window_executed_idx ON signal_replay_runs (market, window_years, executed_at);
