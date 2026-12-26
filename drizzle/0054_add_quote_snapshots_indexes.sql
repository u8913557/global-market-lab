CREATE INDEX `quote_snapshots_symbol_id_idx` ON `quote_snapshots` (`symbol`, `id`);
--> statement-breakpoint
CREATE INDEX `quote_snapshots_symbol_trade_date_id_idx` ON `quote_snapshots` (`symbol`, `trade_date`, `id`);
