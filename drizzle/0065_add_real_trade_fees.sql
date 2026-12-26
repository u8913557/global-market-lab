ALTER TABLE real_trades ADD COLUMN fee_cents INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE real_trades ADD COLUMN realized_pnl REAL;
