CREATE TABLE order_book_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  date TEXT NOT NULL,
  payload TEXT NOT NULL,
  data_time TEXT NOT NULL DEFAULT '',
  captured_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX order_book_snapshots_symbol_date_idx ON order_book_snapshots (symbol, date);
