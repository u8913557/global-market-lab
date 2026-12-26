// 我的台股 Live schema — dashboard + 口訣模擬交易 data layer.
//
// days: one row per trading day — the day's TAIEX context (OHLC +
// change), the matched mantra scenario (that day's prediction: which
// mantras matched + the hypothetical operation), and the closing
// verdict (the backtest result). The prediction/backtest UI reads
// ONLY these rows. The trades shown for a day are the cash portfolio's
// actual executions for that date (portfolio_trades).
// mantra_stats: structured per-mantra outcome per day
// (right / wrong / unclear), the basis of the win-rate section. The
// matched/verdict free text cannot be parsed reliably (it also names
// mantras that had NO signal), so outcomes are stored structured.
// quote_snapshots: cached quotes from the TWSE MIS API (the 32-stock
// watchlist — 21 tradable + 11 watch-only added 2026-12-03 — plus
// the t00 index), written by refreshQuote.
// market_snapshots: cached whole-market snapshot from TWSE OpenAPI
// (STOCK_DAY_ALL + MI_INDEX) and TPEx OpenAPI daily quotes, written
// by refreshMarketData: sector indices + listed/OTC top movers.
// intl_snapshots: durable copy of the international-index fetch
// (Yahoo Finance daily bars), written by computeUsMarket, read by
// getDataStatus for the intl freshness timestamp.
//
// Cash paper portfolio: 21 tradable symbols — the user's 16
// holdings plus 5 free picks (2330 / 2454 / 2317 / 2382 / 3231)
// starting at 0 shares. The current account is era 1, opened
// 2026-12-09 with NT$1,000,000 cash and ZERO shares — the same
// starting line as the seven strategy-comparison accounts, whose
// ranking it joins. (The original era 1, opened 2026-11-26 with
// 1 lot of each of the 16 holdings granted as starting holdings,
// was cleared entirely on 2026-12-10 by user decision, and the
// surviving account — briefly numbered era 2 — was renumbered to
// era 1 by migration 0028; rows from the cleared era that remain
// in shared tables are marked era 0.) Trading rules: whole lots
// only, zero fees, long-only, no day trading (shares bought on a
// day cannot be sold that day, enforced server-side); a pick sell
// liquidates the pick's whole holding; at most 10 pick stocks at
// once. The 1-lot minimum for the 16 core holdings applies once a
// position exists: a core position is established by buying, and
// from then on sells only sell the shares above 1 lot.

import {
index,
integer,
real,
sqliteTable,
text,
uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { ACCOUNT_1_LABEL } from "./account-labels";

export const days = sqliteTable("days", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Trading day, YYYY-MM-DD (Asia/Taipei).
  date: text("date").notNull().unique(),
  // Mantra account generation this day record belongs to (see
  // portfolio_state.era). Era 1 runs from 2026-12-09. Rows dated
  // before 2026-12-09 belonged to the original era 1, cleared on
  // 2026-12-10, and are marked era 0 (migration 0028) so a later
  // re-record of an old date cannot leak into era 1's stats. Added
  // by migration 0026; existing rows were backfilled by date.
  era: integer("era").notNull().default(1),
  prevClose: real("prev_close"),
  open: real("open"),
  high: real("high"),
  low: real("low"),
  close: real("close"),
  changePoints: real("change_points"),
  changePct: real("change_pct"),
  // The day's prediction: matched mantra scenario + hypothetical ops.
  matched: text("matched").notNull().default(""),
  // The backtest result: closing verdict text.
  verdict: text("verdict").notNull().default(""),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const mantraStats = sqliteTable("mantra_stats", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Trading day, YYYY-MM-DD (Asia/Taipei).
  date: text("date").notNull(),
  // Mantra account generation this stat belongs to (see
  // portfolio_state.era). Era 1 runs from 2026-12-09. Added by
  // migration 0026; existing rows were backfilled by date.
  era: integer("era").notNull().default(1),
  // Mantra number, e.g. "01", "07".
  mantra: text("mantra").notNull(),
  outcome: text("outcome", { enum: ["right", "wrong", "unclear"] }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("mantra_stats_era_date_mantra_unique").on(
    table.era,
    table.date,
    table.mantra,
  ),
]);

export const portfolioState = sqliteTable("portfolio_state", {
  id: integer("id").primaryKey(),
  cash: real("cash").notNull().default(1000000),
  startingCash: real("starting_cash").notNull().default(1000000),
  // Account generation: era 1 = the current account, opened
  // 2026-12-09 (NT$1,000,000 cash, zero shares, ranked with the
  // strategy-comparison accounts). The original era 1 (2026-11-26
  // opening, 16 core x 1 lot granted) was cleared on 2026-12-10 and
  // this account renumbered from era 2 to era 1 (migration 0028).
  // Later eras open only through the manual restart on the
  // 模擬交易 page, which archives the closed era into
  // mantra_archives first.
  era: integer("era").notNull().default(1),
  // First day of the current era (YYYY-MM-DD): era 1 = 2026-12-09.
  // Every manual restart writes the actual restart date here.
  eraStartDate: text("era_start_date"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const positions = sqliteTable("positions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  symbol: text("symbol").notNull().unique(),
  name: text("name").notNull().default(""),
  shares: integer("shares").notNull().default(0),
  // Weighted average buy cost per share.
  avgCost: real("avg_cost").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const portfolioTrades = sqliteTable("portfolio_trades", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Trading day, YYYY-MM-DD (Asia/Taipei).
  date: text("date").notNull(),
  symbol: text("symbol").notNull(),
  name: text("name").notNull().default(""),
  side: text("side", { enum: ["buy", "sell"] }).notNull(),
  shares: integer("shares").notNull(),
  price: real("price").notNull(),
  // shares x price (zero fees by rule).
  amount: real("amount").notNull(),
  // Mantra number that triggered the trade, e.g. "01"; "" for the opening buys.
  mantra: text("mantra").notNull().default(""),
  note: text("note"),
  // Cash balance right after this trade.
  cashAfter: real("cash_after").notNull(),
  // Account generation this trade belongs to (see portfolio_state).
  era: integer("era").notNull().default(1),
  // Sells only: (price - avg cost) x shares at the time of the sale.
  realizedPnl: real("realized_pnl"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("portfolio_trades_date_symbol_side_mantra_era_unique").on(
    table.date,
    table.symbol,
    table.side,
    table.mantra,
    table.era,
  ),
]);

// improved_mantras: after a few weeks of simulation data, the
// assistant induces improved mantras from each mantra's hit rate and
// per-signal paper P/L and records them here via recordImprovedMantra.
// Empty = still accumulating data.
export const improvedMantras = sqliteTable("improved_mantras", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  text: text("text").notNull(),
  // Basis for the induction, e.g. the hit rates / P/L window used.
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const quoteSnapshots = sqliteTable(
  "quote_snapshots",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    // "t00" for the TAIEX index, otherwise a stock symbol.
    symbol: text("symbol").notNull().default("0050"),
    name: text("name").notNull().default(""),
    // The exchange's own trade date (YYYY-MM-DD) and time (HH:MM:SS).
    tradeDate: text("trade_date").notNull(),
    tradeTime: text("trade_time").notNull().default(""),
    open: real("open"),
    high: real("high"),
    low: real("low"),
    latest: real("latest"),
    prevClose: real("prev_close"),
    // Which source served this row (migration 0061, 2026-12-23
    // freshness gate): "twse_mis" (primary) or "yahoo" (fallback
    // when MIS fails or serves a stale quote). Rows written before
    // the fallback existed were all MIS, hence the default.
    source: text("source", { enum: ["twse_mis", "yahoo"] })
      .notNull()
      .default("twse_mis"),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  // Indexes (migration 0054, refactor 2026-12-15): the table had
  // none, so every latest-quote read scanned it. (symbol, id)
  // serves latestQuoteBySymbol's per-symbol MAX(id) subqueries and
  // latestIndexQuoteRow; (symbol, trade_date, id) serves the
  // prune's per-(symbol, day) MAX(id) keep-set and
  // loadHoldingsValueHistory's per-symbol history read.
  (table) => [
    index("quote_snapshots_symbol_id_idx").on(table.symbol, table.id),
    index("quote_snapshots_symbol_trade_date_id_idx").on(
      table.symbol,
      table.tradeDate,
      table.id,
    ),
    // Migration 0064 (2026-12-23 入庫去重）: one row per quote
    // identity — the same symbol/session timestamp from the same
    // source is the same quote; re-refreshing upserts it instead
    // of appending a duplicate. MIS vs Yahoo at the same timestamp
    // stay separate rows (source is part of the identity).
    uniqueIndex("quote_snapshots_identity_unique").on(
      table.symbol,
      table.tradeDate,
      table.tradeTime,
      table.source,
    ),
  ],
);

// quote_refresh_state (migration 0061, 2026-12-23 freshness gate):
// the single-row (id = 1) memory of the quote refresh pipeline —
// which source last succeeded and when, how many refreshes have
// failed in a row and why, and whether the stored quotes were
// judged stale at the last attempt (with the reason). The stale
// verdict is re-judged against the clock on every read; this row
// is the durable record that survives restarts and keeps repeated
// failures from re-firing judgments. A fresh quote clears the
// failure count and the stale flag.
export const quoteRefreshState = sqliteTable("quote_refresh_state", {
  id: integer("id").primaryKey(),
  // "twse_mis" | "yahoo" — source of the last adopted quote batch.
  lastSource: text("last_source"),
  lastSuccessAt: integer("last_success_at", { mode: "timestamp_ms" }),
  lastSuccessSource: text("last_success_source"),
  lastAttemptAt: integer("last_attempt_at", { mode: "timestamp_ms" }),
  // Last attempt where a source actually responded (even with a
  // previous-session close) — post-close, that distinguishes an
  // exchange holiday from an outage.
  lastRespondedAt: integer("last_responded_at", { mode: "timestamp_ms" }),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  lastFailureReason: text("last_failure_reason"),
  stale: integer("stale").notNull().default(0),
  staleReason: text("stale_reason"),
  quoteTradeDate: text("quote_trade_date"),
  quoteTradeTime: text("quote_trade_time"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// market_predictions: the INDEPENDENT index-prediction track (separate
// from the mantra simulation). One row per day the prediction model
// runs: its direction call, the stated basis, and — once the close is
// known — the backtest outcome. The model's rules are still being
// defined; until they land this table stays empty and the UI shows
// the section as 規則待補 with no fabricated predictions.
export const marketPredictions = sqliteTable("market_predictions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Prediction date, YYYY-MM-DD (Asia/Taipei).
  date: text("date").notNull(),
  // "preliminary" (初估, locked 21:30 the prior trading day) or
  // "final" (定案, locked 07:30 before the open, includes the TX
  // futures night session). One row per (date, kind).
  kind: text("kind", { enum: ["preliminary", "final"] })
    .notNull()
    .default("final"),
  // The model's up-probability for the next session, 0-100.
  probability: real("probability"),
  // "up" | "down" | "flat" once the model produces a call
  // (>=55% up -> 偏漲, <=45% -> 偏跌, otherwise 持平).
  direction: text("direction").notNull().default(""),
  // The model's stated basis for the call.
  basis: text("basis").notNull().default(""),
  // Backtest fields, filled after the close.
  actualClose: real("actual_close"),
  actualChangePct: real("actual_change_pct"),
  outcome: text("outcome", { enum: ["right", "wrong", "unclear"] }),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("market_predictions_date_kind_unique").on(table.date, table.kind),
]);

// calendar_events: the 行事曆 page's rows. Two origins:
//   - "known": verified events recorded once (user-confirmed dividend
//     payment days and announcement windows, the 006208 split vote /
//     beneficiaries' meeting, and international events taken from the
//     official published schedules of the Fed, BLS, ECB and BoJ).
//     Inserted if missing by refreshCalendar; never overwritten.
//   - "auto": rows fetched live from public sources by
//     refreshCalendar — TWSE TWT48U_ALL + TPEx ex-right forecast
//     tables (ex-dividend / ex-rights) and MOPS daily major-news
//     feed t187ap04_L (investor conferences, parsed for date/time/
//     venue). Auto rows are replaced wholesale on each refresh.
export const calendarEvents = sqliteTable("calendar_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Event date, YYYY-MM-DD (Asia/Taipei).
  date: text("date").notNull(),
  // Last day for multi-day events (FOMC / ECB / BoJ meetings).
  endDate: text("end_date"),
  // Display time, e.g. "14:30" or "21:30（台北時間）"; "" when none.
  timeLabel: text("time_label").notNull().default(""),
  title: text("title").notNull(),
  detail: text("detail").notNull().default(""),
  // exdiv | conference | intl | domestic | announce | company
  kind: text("kind").notNull().default("company"),
  // Related stock code when the event belongs to one security.
  symbol: text("symbol"),
  name: text("name"),
  source: text("source").notNull().default(""),
  sourceUrl: text("source_url"),
  origin: text("origin", { enum: ["known", "auto"] })
    .notNull()
    .default("known"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// method_predictions: the three added comparison tracks — 技術指標
// 投票 (tech; 5 TAIEX technical votes + 3 international index votes
// since 2026-11-30), ARIMAX 統計基準 (arima; US + KOSPI/Nikkei mean
// changes as exogenous regressors since 2026-11-30, plain ARIMA
// before) and LSTM 深度學習 (lstm, an AI
// sequence forecast produced via ctx.inference at lock time). One row
// per (date, method, kind): date is the TARGET session being
// predicted; kind is preliminary (21:30 the prior trading day) or
// final (07:30 before the open), mirroring the gp model's lock times.
// Each track is scored separately against the actual close; rows are
// written by lockMethodPredictions and graded by the same action once
// the target session's close exists in the TWSE FMTQIK history. This
// table never mixes with market_predictions (the gp model) or the
// mantra daily records.
export const methodPredictions = sqliteTable("method_predictions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Target session being predicted, YYYY-MM-DD (Asia/Taipei).
  date: text("date").notNull(),
  method: text("method", {
    enum: ["tech", "arima", "lstm", "hht", "bbands"],
  }).notNull(),
  kind: text("kind", { enum: ["preliminary", "final"] })
    .notNull()
    .default("final"),
  // Up-probability for the target session, 0-100.
  probability: real("probability"),
  // "up" | "down" | "flat" under the shared call rule
  // (>=55% up, <=45% down, otherwise flat).
  direction: text("direction").notNull().default(""),
  // Human-readable basis for the call.
  basis: text("basis").notNull().default(""),
  // JSON detail: indicator votes (tech), model order / forecast /
  // sigma (arima), or the AI input summary (lstm).
  detail: text("detail").notNull().default(""),
  // Grading fields, filled after the target session closes.
  actualClose: real("actual_close"),
  actualChangePct: real("actual_change_pct"),
  outcome: text("outcome", { enum: ["right", "wrong", "unclear"] }),
  // Data-quality flag: non-null when the row was locked from inputs
  // later proven invalid (e.g. "stale_input" for the 2026-12-01
  // preliminary tech/arima rows, which were computed from a TAIEX
  // series truncated at 2026-10-30 and that date's international
  // closes). Flagged rows are kept verbatim as records but are never
  // graded and never counted in any hit-rate tally.
  dataQuality: text("data_quality"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("method_predictions_date_method_kind_unique").on(
    table.date,
    table.method,
    table.kind,
  ),
]);

// weekly_predictions: 方法6・週期望值預測 (added 2026-12-08) — the
// WEEKLY track, separate from every daily track above. One row per
// (target week, window): the mean weekly change of the TAIEX over
// the trailing ~60 sessions (3 months) or ~120 sessions (6 months)
// is the expected value for the next week; the call uses the shared
// ±0.3% flat band (up / down / flat). Locked after Friday's close
// for the following week and graded against that week's actual
// change (last session close vs the prior week's last session
// close) at the next weekly lock. The two windows are scored
// separately and never combined with the seven daily methods.
export const weeklyPredictions = sqliteTable("weekly_predictions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Friday of the target week, YYYY-MM-DD (Asia/Taipei) — the week
  // being predicted (Mon–Fri ending on this date).
  targetWeekEnd: text("target_week_end").notNull(),
  // Trailing window in sessions: 60 (≈3 months) or 120 (≈6 months).
  windowDays: integer("window_days").notNull(),
  // Mean weekly change over the window, in percent.
  expectedPct: real("expected_pct").notNull(),
  // "up" | "down" | "flat" under the ±0.3% band on expectedPct.
  direction: text("direction").notNull().default(""),
  // The stated basis (window, weeks used, mean weekly change).
  basis: text("basis").notNull().default(""),
  // Flat-band snapshot taken at lock time (percent): grading uses
  // this row's own band, so a later parameter change never flips a
  // locked week's outcome. Null on rows locked before this column
  // existed — those grade under the then-current band, marked in
  // basis at grading time.
  flatBand: real("flat_band"),
  // Grading fields, filled once the target week has ended.
  actualChangePct: real("actual_change_pct"),
  outcome: text("outcome", { enum: ["right", "wrong", "unclear"] }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("weekly_predictions_target_week_end_window_days_unique").on(
    table.targetWeekEnd,
    table.windowDays,
  ),
]);

export const marketSnapshots = sqliteTable("market_snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Exchange trade date of the payload, YYYY-MM-DD.
  tradeDate: text("trade_date").notNull(),
  // JSON: { sectors, listedUp, listedDown, otcUp, otcDown,
  //         listedCount, otcCount, sources }
  payload: text("payload").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// intl_snapshots: durable copy of the international-index fetch
// (Yahoo Finance daily bars for the 5 indices in INTL_INDICES),
// written by computeUsMarket whenever it runs with a filled cache,
// so the international-index freshness survives a server-process or
// VM restart. The in-memory intlCache (10-minute TTL) stays the fast
// path for reads; this table is the durable record getDataStatus
// reports. getUsMarket and the warm step 9 write the same row
// getDataStatus reads. Payload is JSON: IntlIndexData[].
export const intlSnapshots = sqliteTable("intl_snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // JSON: IntlIndexData[] — the 5 indices' full 1y daily series.
  payload: text("payload").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// mantra_backtest_snapshots: the 方法2 historical backtest of the 8
// mantras. refreshMantraBacktest fetches the TAIEX daily OHLC history
// (TWSE 發行量加權股價指數歷史資料, monthly tables back to 1999-01-05,
// the exchange's stated floor), replays each mantra's disclosed
// daily-OHLC approximation rule day by day, and stores the aggregate
// counts (appear / right / wrong / unclear per mantra) as one JSON
// payload row. getMantraBacktest only reads the latest row; the live
// mantra_stats records are never touched by the backtest.
export const mantraBacktestSnapshots = sqliteTable(
  "mantra_backtest_snapshots",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    // First / last session covered by the backtest, YYYY-MM-DD.
    fromDate: text("from_date").notNull(),
    toDate: text("to_date").notNull(),
    // Number of sessions in the fetched history.
    sessions: integer("sessions").notNull(),
    // JSON: { monthsLoaded, monthsRequested, rows: [...] }
    payload: text("payload").notNull(),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
);

// focus_state: the merged 觀察名單 page's last-selected 深入區 stock —
// a single row (id = 1). The stock must be one of the 32 watchlist
// symbols (16 real holdings + 5 picks + 11 watch-only added
// 2026-12-03); validated in the action.
export const focusState = sqliteTable("focus_state", {
  id: integer("id").primaryKey(),
  symbol: text("symbol").notNull().default("0050"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// focus_targets: per-symbol profit target price set in the 深入區.
// One row per symbol; deleting the row clears the target. Prices are
// user-entered goals only — never seeded or fabricated.
export const focusTargets = sqliteTable("focus_targets", {
  symbol: text("symbol").primaryKey(),
  targetPrice: real("target_price").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// daily_reports: the AI 日報 (daily market report). One row per
// report date — the target session the report is written for (the
// morning it is generated, after the 07:30 final prediction locks).
// payload is the full report as one JSON document: market overview
// (TAIEX last close, TX night session, TSMC futures CDF day/night),
// the five methods' latest calls for the target date, the previous
// session's graded verification, sector-rotation highlights,
// holdings-news sentiment (AI-scored per item at generation time),
// the latest mantra daily record, and the AI-written headline +
// summary. headline/summary are denormalized into columns for the
// history list. Rows are written only by generateDailyReport (the
// 07:45 weekday cron and the page's manual regenerate button);
// regenerating the same date replaces that date's row. No other
// table is read for writing or modified by the report.
export const dailyReports = sqliteTable("daily_reports", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Report date (target session), YYYY-MM-DD (Asia/Taipei).
  date: text("date").notNull(),
  headline: text("headline").notNull().default(""),
  summary: text("summary").notNull().default(""),
  payload: text("payload").notNull(),
  generatedAt: integer("generated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // migration 0007 的顯式唯一索引；原 schema 以欄位
  // .unique() 表示，與 migration 的 CREATE UNIQUE INDEX
  // 不符（drizzle 視為 unique constraint），改第三參數宣告。
  uniqueIndex("daily_reports_date_unique").on(table.date),
]);

// index_history: durable cache of the TAIEX daily OHLC series (TWSE
// MI_5MINS_HIST monthly tables, 1999-01-05 -> now) for the strategy
// backtest engine. Public exchange data only — no user records.
// Months are filled incrementally by runStrategyBacktest's loader:
// a past month with rows present is complete and never refetched;
// the current month is refreshed on use. This table is a cache, not
// a record: wiping it only costs refetch time.
export const indexHistory = sqliteTable("index_history", {
  // Trading day, YYYY-MM-DD (Asia/Taipei).
  date: text("date").primaryKey(),
  open: real("open").notNull(),
  high: real("high").notNull(),
  low: real("low").notNull(),
  close: real("close").notNull(),
});

// corporate_actions: the trading-rules layer's company-action table
// (splits and cash dividends used for historical price adjustment).
// This table IS the adjuster's only source (loadAdjustedBars /
// getCorporateActions read it directly — there is no engine
// constant). Rows come from two writers, both idempotent:
// migration 0012 seeds the user-confirmed 00662 1-for-5 split
// (effective 2026-11-17) so the table is never empty on a database
// that has not run a strategy action yet, and ensureCorporateActions
// in actions.ts syncs the same split row plus one cash-dividend row
// per calendar_events ex-dividend record that carries a per-share
// amount (the same records the dividend strategy uses). The
// proposed 006208 1-for-7 split is NOT here — it is not effective
// yet (beneficiaries' meeting 2026-12-18).
// Backtests adjust pre-action prices by these rows (split: divide
// by ratio; cash dividend: subtract the amount) unless the caller
// asks for raw prices.
export const corporateActions = sqliteTable("corporate_actions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  symbol: text("symbol").notNull(),
  // Ex-date / effective date, YYYY-MM-DD (Asia/Taipei). Prices on
  // sessions BEFORE this date are adjusted.
  actionDate: text("action_date").notNull(),
  // "split" | "cash_dividend"
  kind: text("kind").notNull(),
  // Split only: new shares per 1 old share (5 = 1 拆 5).
  ratio: real("ratio"),
  // Cash dividend only: NT$ per share.
  cashAmount: real("cash_amount"),
  // Provenance label shown on the strategy page.
  source: text("source").notNull().default(""),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  index("corporate_actions_symbol_date_idx").on(table.symbol, table.actionDate),
  uniqueIndex("corporate_actions_symbol_action_date_kind_unique").on(
    table.symbol,
    table.actionDate,
    table.kind,
  ),
]);

// strategy_orders / strategy_positions / strategy_latest_runs:
// layer 4 (order & position management, zipline-style). Every run of
// the four strategy research tools (single backtest, strategy
// comparison, grid search, walk-forward) records its executions as
// orders — single backtests and comparisons record all of them;
// grid search and walk-forward record only the best / most-stable
// parameter combination's, to keep the book bounded. The book keeps
// the newest 1,000 orders (older ones are deleted on write).
// strategy_positions holds each strategy's LATEST recorded run's
// end-of-window holdings (replaced wholesale per strategy on every
// recorded run); latest prices / market value / unrealized P/L are
// computed at read time from quote_snapshots, never stored.
// strategy_latest_runs is the per-strategy header for that latest
// run (source tool, target, range, parameter note, order count) so
// the positions view can also show strategies whose latest run ended
// flat. These are paper-simulation records only — entirely separate
// from the user's real holdings and from the mantra paper ledger
// (positions / portfolio_trades above).
export const strategyOrders = sqliteTable("strategy_orders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Strategy template id, e.g. "ma_cross", "dca".
  strategy: text("strategy").notNull(),
  strategyLabel: text("strategy_label").notNull().default(""),
  // Traded symbol ("t00" for the TAIEX index, otherwise a watchlist
  // code; basket strategies record one order per member symbol).
  symbol: text("symbol").notNull(),
  symbolName: text("symbol_name").notNull().default(""),
  side: text("side", { enum: ["buy", "sell"] }).notNull(),
  // filled | partial | unfilled | pending (layer-2 lifecycle).
  status: text("status", {
    enum: ["filled", "partial", "unfilled", "pending"],
  }).notNull(),
  // "" when filled; otherwise limit_up | limit_down | volume |
  // cash_settlement | cash (the engine's reason codes).
  reason: text("reason").notNull().default(""),
  orderedShares: real("ordered_shares").notNull().default(0),
  filledShares: real("filled_shares").notNull().default(0),
  // Order (signal / schedule) date, YYYY-MM-DD (Asia/Taipei).
  orderDate: text("order_date").notNull(),
  // Execution session; null while pending / when unfilled.
  fillDate: text("fill_date"),
  // Execution price per share (after slippage in real mode).
  price: real("price"),
  // filledShares x price.
  amount: real("amount").notNull().default(0),
  commission: real("commission").notNull().default(0),
  // Sells only in real mode; 0 otherwise.
  tax: real("tax").notNull().default(0),
  slippageCost: real("slippage_cost").notNull().default(0),
  // single | compare | grid | walk_forward
  source: text("source", {
    enum: ["single", "compare", "grid", "walk_forward"],
  }).notNull(),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const strategyPositions = sqliteTable("strategy_positions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  strategy: text("strategy").notNull(),
  strategyLabel: text("strategy_label").notNull().default(""),
  symbol: text("symbol").notNull(),
  symbolName: text("symbol_name").notNull().default(""),
  // Shares held at the end of the strategy's latest recorded run
  // (fractional units only for the t00 index).
  shares: real("shares").notNull().default(0),
  // Weighted average cost per share, buy fees included — the same
  // cost basis the backtest's own P/L uses.
  avgCost: real("avg_cost").notNull().default(0),
  source: text("source", {
    enum: ["single", "compare", "grid", "walk_forward"],
  }).notNull(),
  // The run's target: a symbol, or "basket" for portfolio runs.
  runSymbol: text("run_symbol").notNull().default(""),
  runFrom: text("run_from"),
  runTo: text("run_to"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("strategy_positions_strategy_symbol_unique").on(
    table.strategy,
    table.symbol,
  ),
]);

export const strategyLatestRuns = sqliteTable("strategy_latest_runs", {
  // One row per strategy template: its latest recorded run.
  strategy: text("strategy").primaryKey(),
  strategyLabel: text("strategy_label").notNull().default(""),
  source: text("source", {
    enum: ["single", "compare", "grid", "walk_forward"],
  }).notNull(),
  runSymbol: text("run_symbol").notNull().default(""),
  runFrom: text("run_from"),
  runTo: text("run_to"),
  paramsNote: text("params_note").notNull().default(""),
  orderCount: integer("order_count").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// strategy_backtest_archives: one row per finished template
// backtest the user explicitly ran （單一回測 one template at a time,
// or each 策略比較 row), archived automatically so runs can be
// compared side by side later （回測比較） — e.g. the same template
// over 近 10 年 vs 近 20 年, or different templates over the same
// period. Stores the requested range AND the actual run window
// (they differ when the symbol's history is shorter than the
// request — only the TAIEX index reaches back decades), the
// parameter / configuration notes that make two rows comparable,
// and the headline metrics (annualized return uses the engine's
// 252-trading-day convention). Append-only from the run actions;
// rows are removed only by the user's delete action. Paper
// research records only, separate from real holdings.
export const strategyBacktestArchives = sqliteTable(
  "strategy_backtest_archives",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    strategy: text("strategy").notNull(),
    strategyLabel: text("strategy_label").notNull().default(""),
    // "t00" index, a watchlist code, or "basket" for portfolios.
    symbol: text("symbol").notNull(),
    symbolName: text("symbol_name").notNull().default(""),
    // single | compare
    source: text("source", { enum: ["single", "compare"] }).notNull(),
    // 1y | 3y | 5y | 10y | 20y | all | custom
    rangeKey: text("range_key").notNull().default("custom"),
    rangeLabel: text("range_label").notNull().default(""),
    requestedFrom: text("requested_from").notNull(),
    requestedTo: text("requested_to").notNull(),
    runFrom: text("run_from").notNull(),
    runTo: text("run_to").notNull(),
    sessions: integer("sessions").notNull().default(0),
    periodDays: integer("period_days").notNull().default(0),
    paramsNote: text("params_note").notNull().default(""),
    configNote: text("config_note").notNull().default(""),
    initCash: real("init_cash").notNull().default(0),
    startValue: real("start_value").notNull().default(0),
    endValue: real("end_value").notNull().default(0),
    totalReturnPct: real("total_return_pct").notNull().default(0),
    annualReturnPct: real("annual_return_pct"),
    benchmarkTotalReturnPct: real("benchmark_total_return_pct"),
    benchmarkAnnualReturnPct: real("benchmark_annual_return_pct"),
    maxDrawdownPct: real("max_drawdown_pct").notNull().default(0),
    maxDrawdownDays: integer("max_drawdown_days").notNull().default(0),
    sharpe: real("sharpe"),
    sortino: real("sortino"),
    calmar: real("calmar"),
    winRatePct: real("win_rate_pct"),
    tradeCount: integer("trade_count").notNull().default(0),
    profitFactor: real("profit_factor"),
    bestTradePct: real("best_trade_pct"),
    worstTradePct: real("worst_trade_pct"),
    rewardScore: real("reward_score"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("strategy_backtest_archives_strategy_range_idx").on(
      table.strategy,
      table.rangeKey,
      table.id,
    ),
  ],
);

// dividend_records: the user's REAL dividend receipts — one row per
// distribution actually received, transcribed from the fund's 收益
// 分配通知書 (distribution notice). This is the user's own money
// record, fully separate from the calendar's ex-dividend forecasts
// (calendar_events) and from the mantra paper ledger. Rows are added
// only from user input or an authenticated sync.
// the page's entry form). Amounts are stored exactly as printed on
// the notice — never estimated from holdings or calendar forecasts.
export const dividendRecords = sqliteTable("dividend_records", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Fund / stock code, e.g. "00878".
  symbol: text("symbol").notNull(),
  // Broker account the holding sits in: "帳號一" (main) or
  // "帳號二" (second account). "" when the notice does not say —
  // the 00878 notice names only the receiving bank, so its record
  // stays unattributed rather than guessed. Records are listed per
  // account; the card's headline total always combines ALL accounts.
  account: text("account").notNull().default(""),
  // Display name as printed on the notice, e.g. "永續高股息".
  name: text("name").notNull().default(""),
  currency: text("currency").notNull().default("台幣"),
  // Ex-dividend date and payment date, YYYY-MM-DD (Asia/Taipei).
  exDate: text("ex_date").notNull(),
  payDate: text("pay_date").notNull(),
  // Units held on the ex-date (A) and amount per unit (B).
  units: real("units").notNull(),
  perUnit: real("per_unit").notNull(),
  // Gross distribution (C) = A x B, as printed.
  grossAmount: real("gross_amount").notNull(),
  // Deductions as printed: withholding/supplementary tax (D),
  // NHI supplementary premium (E), previously unclaimed (F, added
  // back), remittance/postage fee (G).
  taxWithheld: real("tax_withheld").notNull().default(0),
  nhiPremium: real("nhi_premium").notNull().default(0),
  unclaimed: real("unclaimed").notNull().default(0),
  fee: real("fee").notNull().default(0),
  // Net amount actually paid (H) = C - D - E + F - G, as printed.
  netAmount: real("net_amount").notNull(),
  // 給付方式, e.g. "匯款".
  paymentMethod: text("payment_method").notNull().default(""),
  // 入帳銀行－入帳帳號 as printed on the notice (account masked
  // there, e.g. "銀行名稱（選填）"); "" when not stated.
  bankAccount: text("bank_account").notNull().default(""),
  // JSON: [{ code, label, amount }] — the notice's 所得類別明細
  // (e.g. 54C 境內股利所得 / 71 海外股利所得 / 76W 財產交易所得).
  breakdown: text("breakdown").notNull().default("[]"),
  // Provenance, e.g. "00878 收益分配通知書（使用者 2026-12-01 提供）".
  source: text("source").notNull().default(""),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("dividend_records_symbol_ex_date_pay_date_account_unique").on(
    table.symbol,
    table.exDate,
    table.payDate,
    table.account,
  ),
]);

// sim_accounts / sim_positions / sim_trades / sim_snapshots: the
// 模擬交易 page's strategy-comparison paper ledgers (added
// 2026-12-01 in the three-layer restructure: 回測 / 預測成績 /
// 模擬交易； opening design revised the same day at the user's
// direction). The four comparison accounts (gp_model / ma_cross
// (DMAC) / dca / buyhold) all open on 2026-12-02 with NT$1,000,000
// cash and ZERO shares — deliberately NOT the mantra account's
// 16 x 1 lot opening, whose granted holdings (~42% of its opening
// value, unsellable below 1 lot each) would compress every
// strategy's differences. They share the same 21-symbol pool, the
// same three daily checkpoints (09:05 / 12:10 / 13:20) and the same
// cost rules as the backtest's real mode (commission 0.1425% x 0.6,
// min NT$20; sell tax 0.3% stocks / 0.1% ETFs) so backtest and sim
// numbers reconcile; capital allocation follows each template's own
// definition (DCA fixed monthly amount, DMAC signal in/out,
// gp_model all-in/all-out on 0050, buy-and-hold fully into 0050 at
// the open and never trades again). Integer shares, no day trading.
// Two method accounts joined on 2026-12-08 under the same rules
// (weekly = 方法6・週期望值， hht = 方法7・HHT): each opened with
// NT$1,000,000 cash on the day it was first seeded (never
// backdated), shares the same checkpoints and cost rules, and
// trades only 0050 — both methods predict the TAIEX itself. The
// weekly account follows the Friday-locked next-week call (the
// direction is the mean of the two windows' expected changes
// against the flat band), rebalancing from the next session's
// checkpoints; the hht account follows each day's locked HHT call
// (final lock preferred, preliminary fallback,
// data-quality-flagged locks ignored). A strategy-library template
// account (bbands = 布林帶均值回歸， 20-session 2σ on 0050 closes)
// joined the same day under the same opening / checkpoint / cost
// rules, also trading only 0050. No schema change was needed:
// sim_accounts.key is free text.
// The mantra ledger stays in positions / portfolio_trades /
// portfolio_state (zero-fee); its current era 1 opened 2026-12-09
// with NT$1,000,000 cash and zero shares — the same starting line
// as the comparison accounts — and it is ranked with them on the
// 模擬交易 page. sim_snapshots carries one row per day for every
// account including "mantra" (written by runSimCheckpoint from
// loadPortfolio). Backtest results (strategy_orders etc.) never
// write here, and these ledgers never write to the backtest tables.
export const simAccounts = sqliteTable("sim_accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Strategy template key: "gp_model" | "ma_cross" | "dca" |
  // "buyhold" | "weekly" | "hht".
  key: text("key").notNull(),
  // Display label, e.g. "DMAC 雙均線策略".
  label: text("label").notNull().default(""),
  // Trading day the account opened, YYYY-MM-DD (Asia/Taipei).
  startDate: text("start_date").notNull(),
  startingCash: real("starting_cash").notNull().default(1000000),
  // Granted opening positions' value at the prior session's closes.
  openingValue: real("opening_value").notNull().default(0),
  // startingCash + openingValue — the return baseline.
  openingTotal: real("opening_total").notNull().default(0),
  cash: real("cash").notNull().default(1000000),
  // Account generation (added 2026-12-09 for per-account restart):
  // era 1 = the original opening; every manual restart from the
  // 模擬交易 page archives the closed era into sim_account_archives,
  // bumps era, and reopens with startingCash and zero shares on the
  // restart date (startDate is rewritten to that date). Trades carry
  // their era; snapshots are split by startDate.
  era: integer("era").notNull().default(1),
  // The account's decision rule, stated on the 模擬交易 page.
  ruleNote: text("rule_note").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // migration 0017 的顯式唯一索引；原 schema 以欄位
  // .unique() 表示，與 migration 的 CREATE UNIQUE INDEX
  // 不符（drizzle 視為 unique constraint），改第三參數宣告。
  uniqueIndex("sim_accounts_key_unique").on(table.key),
]);

export const simPositions = sqliteTable("sim_positions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountKey: text("account_key").notNull(),
  // Account generation this position belongs to (see
  // sim_accounts.era). Added by migration 0026; existing rows were
  // backfilled from the account.
  era: integer("era").notNull().default(1),
  symbol: text("symbol").notNull(),
  name: text("name").notNull().default(""),
  shares: integer("shares").notNull().default(0),
  avgCost: real("avg_cost").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("sim_positions_account_key_era_symbol_unique").on(
    table.accountKey,
    table.era,
    table.symbol,
  ),
]);

export const simTrades = sqliteTable("sim_trades", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountKey: text("account_key").notNull(),
  // Trading day, YYYY-MM-DD (Asia/Taipei).
  date: text("date").notNull(),
  // "09:05" | "12:10" | "13:20" | "開局".
  checkpoint: text("checkpoint").notNull().default(""),
  symbol: text("symbol").notNull(),
  name: text("name").notNull().default(""),
  side: text("side", { enum: ["buy", "sell"] }).notNull(),
  shares: integer("shares").notNull(),
  price: real("price").notNull(),
  amount: real("amount").notNull(),
  // Real-mode costs, same model as the backtest engine: commission
  // 0.1425% x 0.6 (min NT$20) on buys and sells; sell tax 0.3%
  // (stocks) / 0.1% (ETFs). Buy cost basis includes the commission.
  commission: real("commission").notNull().default(0),
  tax: real("tax").notNull().default(0),
  // Slippage (added 2026-12-13, 轉折通道 account only): the
  // reference close the execution price was derived from, the
  // slippage assumption in bps (buy = close x (1 + bps/10000),
  // sell = close x (1 - bps/10000)) and the resulting slippage
  // cost in NT$ — recorded separately from commission/tax.
  // Zero / null on every trade without a slippage assumption.
  referencePrice: real("reference_price"),
  slippageBps: real("slippage_bps").notNull().default(0),
  slippageAmount: real("slippage_amount").notNull().default(0),
  cashAfter: real("cash_after").notNull(),
  realizedPnl: real("realized_pnl"),
  // Account generation this trade belongs to (see sim_accounts.era).
  era: integer("era").notNull().default(1),
  // The decision rule's stated basis for this trade.
  signal: text("signal").notNull().default(""),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("sim_trades_account_key_era_date_checkpoint_symbol_side_unique").on(
    table.accountKey,
    table.era,
    table.date,
    table.checkpoint,
    table.symbol,
    table.side,
  ),
]);

// sim_snapshots: one row per (account, trading day) with the
// account's end-of-checkpoint totals — the equity curve and max
// drawdown source for every 模擬交易 account, mantra included
// (account_key "mantra"). Written by runSimCheckpoint (upserted per
// day, so the 13:20 run leaves the day's final values) and by
// seedSimAccounts for the opening / baseline rows.
export const simSnapshots = sqliteTable("sim_snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountKey: text("account_key").notNull(),
  // Account generation this snapshot belongs to (see
  // sim_accounts.era / portfolio_state.era). For "mantra" rows,
  // era 1 runs from 2026-12-09. Added by migration 0026; existing
  // rows were backfilled from the account's archive ranges.
  era: integer("era").notNull().default(1),
  date: text("date").notNull(),
  // 1 when the checkpoint valued at least one held symbol with a
  // quote older than the snapshot date (or no quote at all);
  // staleSymbols lists those symbols as a JSON array.
  stale: integer("stale").notNull().default(0),
  staleSymbols: text("stale_symbols").notNull().default("[]"),
  cash: real("cash").notNull(),
  positionsValue: real("positions_value").notNull(),
  totalAssets: real("total_assets").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("sim_snapshots_account_era_date_unique").on(
    table.accountKey,
    table.era,
    table.date,
  ),
]);

// sim_account_params / sim_account_param_log: the 模擬交易 page's
// per-account tunable parameters (added 2026-12-09, user request).
// Each of the seven strategy-comparison accounts exposes its key
// parameters on its own panel (Bollinger period / multiplier, DMAC
// fast / slow periods, DCA monthly amount, gp_model entry / exit
// probability thresholds, weekly flat band, hht follow thresholds);
// buy-and-hold has none by definition. sim_account_params holds one
// row per account with the active set as JSON ({} = the built-in
// defaults declared in actions.ts, which are exactly the values the
// accounts have always run with). sim_account_param_log is the
// append-only change history (manual edits, with before/after JSON).
// Parameters are read by runSimCheckpoint at each checkpoint, so a
// saved change steers FUTURE checkpoints only — executed trades,
// snapshots and history are never recomputed.
export const simAccountParams = sqliteTable("sim_account_params", {
  // Sim account key: "gp_model" | "ma_cross" | "dca" | "buyhold" |
  // "weekly" | "hht" | "bbands".
  accountKey: text("account_key").primaryKey(),
  // Active parameters as JSON { key: number }; merged over defaults.
  params: text("params").notNull().default("{}"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const simAccountParamLog = sqliteTable("sim_account_param_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountKey: text("account_key").notNull(),
  // manual (the only source for sim accounts; no optimizer here).
  source: text("source").notNull(),
  // Parameter JSON before / after the change.
  before: text("before").notNull().default("{}"),
  after: text("after").notNull().default("{}"),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// sim_account_archives: one row per closed generation of a
// strategy-comparison paper account (added 2026-12-09, user
// request: every sim account gets its own restart button). A manual
// restart freezes the closed era's opening, its final cash /
// positions value / total (live-valued at the restart moment) and
// its final positions here — the same shape as mantra_archives. The
// era's trades stay in sim_trades (era column) and its equity curve
// stays in sim_snapshots (dates before the new startDate) — nothing
// is deleted or recomputed.
export const simAccountArchives = sqliteTable("sim_account_archives", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountKey: text("account_key").notNull(),
  // The closed generation (1 = the account's original opening).
  era: integer("era").notNull(),
  startDate: text("start_date").notNull(),
  // Last day of the closed era (its final snapshot date, or the
  // era's start date when no snapshot exists yet).
  endDate: text("end_date").notNull(),
  startingCash: real("starting_cash").notNull(),
  // startingCash + granted opening positions' value (0 for the
  // comparison accounts, which open with cash only).
  openingTotal: real("opening_total").notNull(),
  finalCash: real("final_cash").notNull(),
  finalPositionsValue: real("final_positions_value").notNull(),
  finalTotalAssets: real("final_total_assets").notNull(),
  // Final positions as JSON [{symbol, name, shares, avgCost}].
  positionsJson: text("positions_json").notNull().default("[]"),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("sim_account_archives_account_key_era_unique").on(
    table.accountKey,
    table.era,
  ),
]);

// sim_channel_state: the 轉折通道 paper account's (added
// 2026-12-13, the ninth sim account) daily-close signal state, one
// row per (account, era). The signal itself is a pure function of
// the TAIEX daily OHLC history (index_history) and is recomputed
// from it; this row is the execution ledger for the closing batch:
// last_processed_date is the newest session whose close the batch
// has already acted on (so a rerun or a missed day never trades
// twice or skips a session), applied_target is the multiple the
// holdings were last adjusted toward, and the remaining columns
// cache the latest computed channel (k=3 reference lower / S /
// upper, ATR, five-k vote state,
// tracking candidate, mode, switch history) for display. Paper
// simulation only.
export const simChannelState = sqliteTable("sim_channel_state", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountKey: text("account_key").notNull(),
  era: integer("era").notNull().default(1),
  // Newest session close already processed by the closing batch.
  lastProcessedDate: text("last_processed_date"),
  // Multiple (0.5 / 1.5) the holdings were last adjusted toward.
  appliedTarget: real("applied_target"),
  // Latest signal computation (as of signalDate's close).
  signalDate: text("signal_date"),
  signalTarget: real("signal_target"),
  channelLower: real("channel_lower"),
  channelMid: real("channel_mid"),
  channelUpper: real("channel_upper"),
  indexClose: real("index_close"),
  // 14-day mean log true range at signalDate.
  atr: real("atr"),
  // "up" = tracking a candidate high, "down" = candidate low.
  tracking: text("tracking"),
  candidate: real("candidate"),
  candidateDate: text("candidate_date"),
  // "in" | "upbreak" | "downbreak" (the k=3 reference channel).
  mode: text("mode"),
  // Signal rule in force at signalDate: "k3" before the five-k
  // vote switch (2026-12-21), "vote5" from then on. Null on rows
  // written before the vote columns existed (= k3 era).
  signalRule: text("signal_rule"),
  // Bullish votes among k = 1.5 / 2 / 2.5 / 3 / 4 at signalDate.
  bullishVotes: integer("bullish_votes"),
  // JSON [{k, target, lower, mid, upper, mode, tracking,
  // candidate, candidateDate}] per-voter state at signalDate.
  votesJson: text("votes_json").notNull().default("[]"),
  lastSwitchDate: text("last_switch_date"),
  // JSON [{date, to, close}] signal switches, oldest first.
  switchesJson: text("switches_json").notNull().default("[]"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("sim_channel_state_account_era_idx").on(
    table.accountKey,
    table.era,
  ),
]);

// sim_channel_signal_locks: the 轉折通道 account's daily signal
// locks (added 2026-12-13, per 陳柊豪's REPORT.md §8 signal-lock
// update). One row per session, written after that session's
// close (closing batch, or a post-close page read the same day):
// direction （偏多 / 偏空）, target multiple, channel lower / S /
// upper, index close, ATR, mode and the trigger prices, frozen
// as computed that day and never rewritten (unique on
// account+date, insert-if-missing). Locks accumulate from this
// feature's go-live only — no historical backfill is imported;
// a missed day stays missing rather than being reconstructed
// later. Reviewed after half a year of accumulation. Paper
// simulation only.
export const simChannelSignalLocks = sqliteTable(
  "sim_channel_signal_locks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    accountKey: text("account_key").notNull(),
    // Account generation live when the lock was written.
    era: integer("era").notNull().default(1),
    // Signal session, YYYY-MM-DD (Asia/Taipei).
    date: text("date").notNull(),
    // "偏多" (target 1.5x) | "偏空" (target 0.5x, still long half).
    direction: text("direction").notNull(),
    targetMultiple: real("target_multiple").notNull(),
    channelLower: real("channel_lower").notNull(),
    channelMid: real("channel_mid").notNull(),
    channelUpper: real("channel_upper").notNull(),
    indexClose: real("index_close").notNull(),
    atr: real("atr").notNull(),
    // "in" | "upbreak" | "downbreak" (the k=3 reference channel).
    mode: text("mode").notNull().default("in"),
    // Signal rule the lock was written under: "k3" / "vote5".
    // Null on locks written before the vote switch (= k3 era);
    // those rows are never rewritten.
    signalRule: text("signal_rule"),
    // Bullish votes (of five k) when the lock is a vote5 lock.
    bullishVotes: integer("bullish_votes"),
    // JSON per-voter state for vote5 locks; "[]" for k3 locks.
    votesJson: text("votes_json").notNull().default("[]"),
    // JSON [{condition, price, result}] trigger prices.
    triggersJson: text("triggers_json").notNull().default("[]"),
    lockedAt: integer("locked_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("sim_channel_signal_locks_account_date_idx").on(
      table.accountKey,
      table.date,
    ),
  ],
);

// mantra_archives: one row per closed generation of the 口訣策略
// paper account (added 2026-12-09). When the account is manually
// restarted, the closed era's opening, its final cash / positions
// value / total (valued live at the restart moment) and its final
// positions are frozen here. The era's trades stay in
// portfolio_trades (era column) and its equity curve stays in
// sim_snapshots — nothing is deleted or recomputed; readers split
// eras by the era column. Currently empty: the original era 1 was
// cleared outright on 2026-12-10 (never archived), and the current
// era 1 is still live.
export const mantraArchives = sqliteTable("mantra_archives", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // The closed generation's era number.
  era: integer("era").notNull(),
  startDate: text("start_date").notNull(),
  // Last day of the closed era (its final snapshot date).
  endDate: text("end_date").notNull(),
  startingCash: real("starting_cash").notNull(),
  // startingCash + granted opening positions' value.
  openingTotal: real("opening_total").notNull(),
  finalCash: real("final_cash").notNull(),
  finalPositionsValue: real("final_positions_value").notNull(),
  finalTotalAssets: real("final_total_assets").notNull(),
  // Final positions as JSON [{symbol, name, shares, avgCost}].
  positionsJson: text("positions_json").notNull().default("[]"),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("mantra_archives_era_unique").on(table.era),
]);

// real_trades: the user's own REAL buy/sell trades, entered by hand
// on the 持股 page (added 2026-12-08). The holdings overview starts
// from the broker-screenshot positions (client constants) and applies
// these trades on top — buys add shares and re-weight the average
// cost, sells remove shares at the running average — per broker
// account, never blended across accounts. Entirely separate from
// the mantra paper ledger (portfolio_trades) and the sim accounts.
export const realTrades = sqliteTable("real_trades", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Trade date, YYYY-MM-DD (Asia/Taipei).
  date: text("date").notNull(),
  // Broker account: "帳號一" (main) or "帳號二" (second account).
  account: text("account").notNull().default(ACCOUNT_1_LABEL),
  symbol: text("symbol").notNull(),
  name: text("name").notNull().default(""),
  side: text("side", { enum: ["buy", "sell"] }).notNull(),
  shares: integer("shares").notNull(),
  price: real("price").notNull(),
  // shares x price, as entered.
  amount: real("amount").notNull(),
  // Trade fee in cents (migration 0065). A buy fee folds into the
  // average cost once — the cost basis is fee-inclusive and no
  // separate fee amount is added on top. A sell fee is deducted
  // from proceeds in realizedPnl.
  feeCents: integer("fee_cents").notNull().default(0),
  realizedPnl: real("realized_pnl"),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// method_params / method_param_log: the 成績 page's per-method
// tunable parameters (added 2026-12-08). method_params holds one row
// per prediction method (gp / mantra / tech / arima / lstm /
// weekly): the active parameter set as JSON ({} = the built-in
// defaults declared in actions.ts), a pending optimizer proposal
// (large parameter moves wait for the user's approval on the 成績
// page instead of applying), and the latest optimizer run's note.
// method_param_log is the append-only change history: every manual
// edit, small auto-applied optimization, pending proposal, approval
// and rejection lands here with before/after JSON and the evidence
// note. The six methods' scoring tables are never touched by this
// layer — parameters only steer future trials, locks and backtest
// replays.
export const methodParams = sqliteTable("method_params", {
  // Method key: "gp" | "mantra" | "tech" | "arima" | "lstm" | "weekly".
  method: text("method").primaryKey(),
  // Active parameters as JSON { key: number }; merged over defaults.
  params: text("params").notNull().default("{}"),
  // Optimizer proposal awaiting approval (JSON), null when none.
  pendingParams: text("pending_params"),
  pendingNote: text("pending_note").notNull().default(""),
  pendingAt: integer("pending_at", { mode: "timestamp_ms" }),
  // Latest optimizer run's one-line outcome for this method.
  lastRunNote: text("last_run_note").notNull().default(""),
  lastRunAt: integer("last_run_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const methodParamLog = sqliteTable(
  "method_param_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    method: text("method").notNull(),
    // manual | auto | pending | approve | reject
    source: text("source").notNull(),
    // Parameter JSON before / after the change.
    before: text("before").notNull().default("{}"),
    after: text("after").notNull().default("{}"),
    // Evidence / reason note (walk-forward rates for optimizer rows).
    note: text("note").notNull().default(""),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  // 防重（migration 0053）：patchMethodParamsWithLog 的 log insert
  // 失敗會重試一次，若第一筆其實已落地，重試的第二筆會命中此
  // 唯一鍵衝突而被 onConflictDoNothing 跳過，不再多一列重複紀錄。
  // 鍵不含 created_at（重試時由 $defaultFn 重新產生、必然不同）。
  (table) => [
    uniqueIndex("method_param_log_unique").on(
      table.method,
      table.source,
      table.before,
      table.after,
      table.note,
    ),
  ],
);

// prediction_snapshots: the LOCK-TIME INPUT SNAPSHOTS (added
// 2026-12-08, user request: 鎖定輸入快照）. Every time a prediction
// is locked, the COMPLETE inputs that produced it are stored here
// alongside the result, so the lock can later be replayed honestly
// (optimizer replays, long-horizon AI prediction) instead of only
// the summary basis text surviving. One row per lock event, keyed
// by (method, targetDate, kind, windowDays) and upserted on
// re-lock, mirroring the lock rows' own idempotency:
//   - gp     （方法1）: every signal's raw value + adjustment and
//     the index close series the technical sub-model read.
//   - mantra （方法2）: the day record's index OHLC context, the
//     matched scenario text and the structured per-mantra outcomes,
//     captured when recordDay writes the day.
//   - tech   （方法3）: all eight votes' raw values, the raw
//     indicator set (K/D/RSI/MACD/MA/%B) and the close series.
//   - arima  （方法4）: the fitted order, exogenous inputs and
//     coefficients, and the close series the fit read.
//   - lstm   （方法5）: the full 30-session indicator series sent
//     to the AI (close/change/K/D/RSI/MACD hist/MA5/MA20 per day),
//     institutional net buy/sell, margin change, TX night-session
//     move and the US / Nikkei / KOSPI latest closes.
//   - weekly （方法6）: per window, the week-end closes and weekly
//     change series the expectation was averaged over.
//   - hht    （方法7）: the input close window, the EMD component
//     series (each IMF + the residue/trend) and their summaries.
// payload is one JSON document per method (shape documented in
// actions.ts at savePredictionSnapshot). Locks made BEFORE this
// table existed keep only their summary rows in the prediction
// tables — no snapshot is backfilled or fabricated for them; the
// long-term record accumulates from the first lock after this
// change. Snapshot rows are never graded and never feed scoring.
export const predictionSnapshots = sqliteTable("prediction_snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // "gp" | "mantra" | "tech" | "arima" | "lstm" | "hht" | "weekly".
  method: text("method").notNull(),
  // Target session being predicted, YYYY-MM-DD (Asia/Taipei);
  // weekly: the target week's Friday; mantra: the record's own date.
  targetDate: text("target_date").notNull(),
  // "preliminary" | "final" for the daily tracks; "" for weekly and
  // mantra (they have a single lock per target).
  kind: text("kind").notNull().default(""),
  // Weekly only: the trailing window in sessions (60 / 120).
  // Stored -1 is the "no window" sentinel for every other method:
  // window_days is part of the (method, target_date, kind,
  // window_days) unique index, and SQLite treats NULLs as distinct
  // in a unique index, so a stored NULL would let duplicate
  // no-window rows coexist. Migration 0027 therefore rewrote the
  // historical NULLs (UPDATE ... SET window_days = -1 WHERE
  // window_days IS NULL) before creating that unique index.
  // savePredictionSnapshot writes snap.windowDays ?? -1, and the
  // read actions (getPredictionSnapshots / getPredictionSnapshot)
  // map windowDays === -1 back to null, so the client only ever
  // sees null — the -1 never leaks past the API. The column is
  // declared .notNull().default(-1) to match the DB: migration
  // 0056 rebuilt the table with `window_days` integer DEFAULT -1
  // NOT NULL (hand-written, since drizzle-kit generate does not
  // run in this environment), closing the drift left by 0027.
  windowDays: integer("window_days").notNull().default(-1),
  // Mantra only: the account generation the snapshot belongs to
  // (see portfolio_state.era; era 1 runs from 2026-12-09). Null for
  // every other method. Added by migration 0026.
  era: integer("era"),
  // Latest completed session the inputs were computed from.
  asOf: text("as_of").notNull().default(""),
  // The locked result, denormalized for the list view: up-probability
  // (weekly: the expected weekly change %), null for mantra.
  probability: real("probability"),
  // "up" | "down" | "flat"; "" for mantra (no direction call).
  direction: text("direction").notNull().default(""),
  // JSON: the complete lock-time inputs + result (per-method shape).
  payload: text("payload").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("prediction_snapshots_method_target_date_kind_window_days_unique").on(
    table.method,
    table.targetDate,
    table.kind,
    table.windowDays,
  ),
]);

// daily_report_ai_failures: append-only log of every ctx.inference
// failure (or empty AI response) inside buildDailyReport — one row
// per failed attempt with the attempt time and the error message.
// A failed regeneration never overwrites a same-day report row that
// already holds a successful AI headline/summary; the failure is
// recorded here instead so the page can show when and why the AI
// did not respond. Rows are never deleted by report regeneration.
export const dailyReportAiFailures = sqliteTable(
  "daily_report_ai_failures",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    // Report date the failed generation targeted, YYYY-MM-DD.
    reportDate: text("report_date").notNull(),
    attemptedAt: integer("attempted_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    // The inference error's message (truncated server-side).
    error: text("error").notNull().default(""),
  },
);

// signal_lights: the 燈號引擎 (signal-light engine, Phase 1, added
// 2026-12-09) history — one row per (date, market, symbol): the
// light computed after that session's close by computeSignalLight
// in engine.ts (buy / watch / avoid / bottom_watch / insufficient),
// plus the day's indicator snapshot as JSON (close, MA20/MA60,
// MA20 slope, RSI, MACD DIF/DEA/HIST, Bollinger %b, KD K/D, 20-day
// return, 60-day drawdown and the per-condition pass/fail groups),
// so lights can later be graded honestly (report §3.4). Phase 1
// covers the US watchlist only (market "US", 14 tickers); date is
// the US session date (America/New_York). Rows are written by
// updateSignalLights (the daily ~05:45 Taipei cron after the US
// close) and by getSignalLights when it computes a session that has
// no stored row yet; the (date, market, symbol) unique index keeps
// one row per stock per day — a light, once computed for a closed
// session, does not change that day.
export const signalLights = sqliteTable("signal_lights", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Session date the light is based on, YYYY-MM-DD (exchange-local:
  // America/New_York for market "US").
  date: text("date").notNull(),
  // Market key: "US" in Phase 1.
  market: text("market").notNull().default("US"),
  symbol: text("symbol").notNull(),
  light: text("light", {
    enum: ["buy", "watch", "avoid", "bottom_watch", "insufficient"],
  }).notNull(),
  // Rule version the light was computed under (added 2026-12-13,
  // v2 candidate structures): rows stored before the column are
  // v1; v2 rows carry the adopted candidate key. v1/v2 rows are
  // never mixed in one statistic — history reads label each row.
  ruleVersion: text("rule_version", { enum: ["v1", "v2"] })
    .notNull()
    .default("v1"),
  candidateKey: text("candidate_key", { enum: ["v2a", "v2b", "v2c"] }),
  // JSON: the SignalIndicators snapshot + condition groups.
  snapshot: text("snapshot").notNull().default("{}"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("signal_lights_date_market_symbol_unique").on(
    table.date,
    table.market,
    table.symbol,
  ),
]);

// signal_replay_runs: persisted 燈號回放 results (added 2026-12-13,
// completing the signal-light feature) — one row per fresh replay
// execution (market "US" = Phase 1b pool, "TW" = Phase 3 pool):
// the full replay response as JSON (per-stock scores, walk-forward,
// the four gate criteria with their actual numbers, reasons and
// proposals) plus the gate verdict denormalised for the 成績 page's
// latest-conclusion card. A run is appended only when a replay is
// freshly computed and ok; the 10-minute in-memory cache never
// writes a duplicate row, and a failed/insufficient replay stores
// nothing — the latest stored run stays the last real conclusion.
// Thresholds are never modified by storing a run, and no sim
// account is opened by a pass (Phase 2 stays not entered).
// window_years (added 2026-12-13, diagnostic long-window rerun):
// 1 = the gate-judging replay (the only verdict that counts for
// Phase 2 / 選股帳戶）; 3 = the diagnostic comparison over the last
// 3 calendar years, archived separately and never overwriting or
// replacing the 1-year conclusion — even a 3-year pass opens no
// account and changes no threshold. Rows stored before the column
// existed are the 1-year runs (DEFAULT 1).
export const signalReplayRuns = sqliteTable("signal_replay_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Market key: "US" (Phase 1b) or "TW" (Phase 3).
  market: text("market").notNull(),
  // Replay window in calendar years: 1 (gate verdict) or 3
  // (diagnostic comparison only).
  windowYears: integer("window_years").notNull().default(1),
  // Basis session date of the replay (freshest completed session).
  asOf: text("as_of"),
  // Gate verdict: pass / fail / insufficient.
  gate: text("gate", { enum: ["pass", "fail", "insufficient"] }).notNull(),
  gateTitle: text("gate_title").notNull().default(""),
  stocksOk: integer("stocks_ok").notNull().default(0),
  stocksTotal: integer("stocks_total").notNull().default(0),
  // v2 structure candidate selected on this run's in-sample
  // segment (added 2026-12-13) and whether it beat the v1
  // baseline on the out-of-sample segment (1/0); null on runs
  // archived before the candidate evaluation existed. The run's
  // totals/gate remain the v1 baseline — candidates are compared
  // inside result_json, never mixed into the v1 conclusion.
  selectedCandidateKey: text("selected_candidate_key", {
    enum: ["v2a", "v2b", "v2c"],
  }),
  selectedBeatsV1: integer("selected_beats_v1"),
  // JSON: the full SignalReplayOut response (incl. executedAt).
  resultJson: text("result_json").notNull().default("{}"),
  executedAt: integer("executed_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  index("signal_replay_runs_market_executed_idx").on(
    table.market,
    table.executedAt,
  ),
  index("signal_replay_runs_market_window_executed_idx").on(
    table.market,
    table.windowYears,
    table.executedAt,
  ),
]);

// signal_rule_state: the per-market v2 adoption decision (added
// 2026-12-13) — one row per market ("US"/"TW") once
// evaluateSignalLightV2Adoption has run the 1-year + 3-year
// replays and judged the in-sample-selected candidate against v1
// out-of-sample in BOTH windows. rule_version "v2" (with the
// candidate key) only when the candidate beat v1 in both
// windows; otherwise the row records "v1" (維持 v1、不硬改） so
// the decision is not silently re-rolled by later manual
// replays. effective_from is the first session date (market
// timezone) the daily writer computes under v2 — the day after
// the decision, so no already-stored v1 session is rewritten and
// v1/v2 history never mixes. No row = no decision yet = v1.
export const signalRuleState = sqliteTable("signal_rule_state", {
  market: text("market").primaryKey(),
  ruleVersion: text("rule_version", { enum: ["v1", "v2"] })
    .notNull()
    .default("v1"),
  candidateKey: text("candidate_key", { enum: ["v2a", "v2b", "v2c"] }),
  effectiveFrom: text("effective_from"),
  // JSON: the decision evidence (selected candidate, both
  // windows' out-of-sample expectancy/direction vs v1).
  evidenceJson: text("evidence_json").notNull().default("{}"),
  decidedAt: integer("decided_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// pattern_signals: the 型態與背離掃描 history (added 2026-12-11) —
// one row per detected fact from scanPatterns in engine.ts over
// the 32 Taiwan watchlist stocks' completed daily bars: K線型態
// (category "pattern"), price-vs-RSI / price-vs-MACD divergences
// ("divergence") and volume-price anomalies ("volume"). basis_date
// is the scan's basis session (the latest completed Taiwan session
// the stock's bars ended at); signal_date is the session the event
// itself is dated to (a pattern can complete a few sessions before
// the basis date — the scan's recency windows bound how far back).
// note is the one-line factual description shown on the page;
// detail is the JSON of the numbers behind it. Rows are written by
// updatePatternScan (the daily 14:05 Asia/Taipei cron) and by
// getPatternScan when it computes a basis date that has no stored
// rows yet; the (basis_date, symbol, kind, signal_date) unique
// index keeps one row per event per scan — a scan result, once
// stored for a basis date, is never rewritten. Facts only: no
// direction call or advice is stored here.
export const patternSignals = sqliteTable("pattern_signals", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Scan basis session date, YYYY-MM-DD (Asia/Taipei).
  basisDate: text("basis_date").notNull(),
  symbol: text("symbol").notNull(),
  category: text("category", {
    enum: ["pattern", "divergence", "volume"],
  }).notNull(),
  // PatternKind from engine.ts (e.g. "bullish_engulfing",
  // "rsi_bullish_divergence", "volume_surge").
  kind: text("kind").notNull(),
  // Session the detected event is dated to, YYYY-MM-DD.
  signalDate: text("signal_date").notNull(),
  // One-line factual description with the qualifying numbers.
  note: text("note").notNull().default(""),
  // JSON: the numbers behind the note.
  detail: text("detail").notNull().default("{}"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("pattern_signals_basis_symbol_kind_date_unique").on(
    table.basisDate,
    table.symbol,
    table.kind,
    table.signalDate,
  ),
]);

// sr_vol_signals: the 支撐壓力與波動提醒 history (added 2026-12-11) —
// one row per detected fact from scanSrVol in engine.ts over the
// 32 Taiwan watchlist stocks' completed daily bars: support /
// resistance breaks (category "sr": break_support /
// break_resistance, judged against clustered swing levels computed
// from the bars before the signal session, no look-ahead) and
// volatility facts (category "volatility": bias_extreme /
// bb_squeeze / bb_expand / atr_surge / drawdown_60, each with its
// published threshold). basis_date is the scan's basis session;
// signal_date is the session the fact is dated to (always the
// latest completed session for this scan). note is the one-line
// factual description with value + threshold; detail is the JSON
// of the numbers behind it. Rows are written by updateSrVolScan
// (the daily 14:05 Asia/Taipei cron) and by getSrVolScan when it
// computes a basis date first; the (basis_date, symbol, kind,
// signal_date) unique index keeps one row per fact per scan — a
// stored result is never rewritten. Facts only: no direction call
// or advice is stored here. Close-only series (the OTC bond ETFs)
// skip only the ATR fact, which needs a true range.
// history_sessions: the durable per-session store for the
// 66-session full-market daily history (added 2026-12-11, user
// request: downloaded data must live in the database, pages show
// stored data first, and post-close data that cannot change must
// not be re-downloaded). One row per completed trading session:
// payload is the JSON of that session's parsed TWSE MI_INDEX +
// TPEx daily tables (per-stock close / changePct / value / volume
// for both markets, sector index closes, TAIEX close and index
// change %). A stored session older than the current latest
// session is final exchange data and is never refetched or
// rewritten; buildHistory only downloads sessions that are missing
// (plus a 30-minute revalidation of the newest session, mirroring
// the old in-memory cache TTL).
export const historySessions = sqliteTable("history_sessions", {
  // Session date, YYYY-MM-DD (Asia/Taipei). Primary key: one stored
  // payload per session.
  date: text("date").primaryKey(),
  // JSON: { indexChangePct, taiexClose, sectorCloses, listed, otc }
  // with the stock maps serialized as [code, HistStock] entries.
  payload: text("payload").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// board_snapshots: durable computed-payload cache (added 2026-12-11,
// same request). One row per cache key: the full JSON payload a
// read action returns (stock boards, institutional boards, year
// boards, beginner lists, sector rotation, the listed/OTC market
// tables, ETF basics), the trade date the payload was computed
// for, and when it was computed. Read paths serve the stored
// payload immediately when its trade date is still the latest
// completed session (no recompute, no download); the batched
// background refreshes (refreshDataBatch + the 14:10 warm) recompute
// and overwrite a snapshot only when a newer session exists.
export const boardSnapshots = sqliteTable("board_snapshots", {
  // Cache key, e.g. "stock_boards", "market_table:listed".
  key: text("key").primaryKey(),
  // Session date the payload belongs to, YYYY-MM-DD (Asia/Taipei);
  // "" when the payload carries no session date.
  tradeDate: text("trade_date").notNull().default(""),
  // JSON of the full action payload.
  payload: text("payload").notNull(),
  computedAt: integer("computed_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// weekly_expectation_snapshots: durable snapshots of the 方法6・
// 週期望值 results (added 2026-12-11, user request: 算過一次就存
// 起來，資料與參數沒變就不再重算）. One row per scope ("taiex" =
// the index track behind getWeeklyExpectation, "tw_stocks" = the
// 32 watchlist stocks, "us_stocks" = the 14 US watchlist tickers):
// the computed payload, the latest trading date it was computed
// against (as_of; for us_stocks the newest per-stock bar date —
// every stock's own as_of also lives inside the payload), and the
// fingerprint of the 方法6 parameters (windowA / windowB /
// flatBand) it was computed under. Read paths compare the stored
// as_of + params_key against the current latest session and
// parameter set: both unchanged → the stored payload is served
// with no recompute and no download; either changed → recompute
// once and overwrite. The closing / intl background batches
// pre-compute the snapshots after the close so page opens read
// them directly.
export const weeklyExpectationSnapshots = sqliteTable(
  "weekly_expectation_snapshots",
  {
    // "taiex" | "tw_stocks" | "us_stocks".
    scope: text("scope").primaryKey(),
    // Latest trading date the payload was computed against,
    // YYYY-MM-DD; "" when no dated result exists yet.
    asOf: text("as_of").notNull().default(""),
    // paramsFingerprint of the 方法6 parameter set used.
    paramsKey: text("params_key").notNull().default(""),
    // JSON of the computed payload for the scope.
    payload: text("payload").notNull(),
    computedAt: integer("computed_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
);

export const srVolSignals = sqliteTable("sr_vol_signals", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Scan basis session date, YYYY-MM-DD (Asia/Taipei).
  basisDate: text("basis_date").notNull(),
  symbol: text("symbol").notNull(),
  category: text("category", {
    enum: ["sr", "volatility"],
  }).notNull(),
  // SrVolKind from engine.ts (e.g. "break_support", "atr_surge").
  kind: text("kind").notNull(),
  // Session the detected fact is dated to, YYYY-MM-DD.
  signalDate: text("signal_date").notNull(),
  // One-line factual description with value + threshold.
  note: text("note").notNull().default(""),
  // JSON: the numbers behind the note.
  detail: text("detail").notNull().default("{}"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("sr_vol_signals_basis_symbol_kind_date_unique").on(
    table.basisDate,
    table.symbol,
    table.kind,
    table.signalDate,
  ),
]);

// order_book_snapshots: daily closing five-level order-book
// snapshots for the watchlist Taiwan stocks (added 2026-12-12,
// user request: 上下五檔委買委賣即時＋歷史）. TWSE MIS serves only
// the current book — there is no public historical five-level
// source — so history accumulates from these snapshots: one row
// per (symbol, session date), written by the weekday 13:40
// snapshotOrderBooks cron and opportunistically when the focus
// page reads a final (post-close) book. payload is the JSON book
// (bids/asks price+lots, totals, last price, prev close, MIS
// data time + tlong); a stored closing book is final exchange
// data and is never rewritten with a different session's book.
export const orderBookSnapshots = sqliteTable("order_book_snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  symbol: text("symbol").notNull(),
  // Session date the book belongs to, YYYY-MM-DD (Asia/Taipei).
  date: text("date").notNull(),
  // JSON: { bids, asks, bidTotalLots, askTotalLots, lastPrice,
  // prevClose, dataTime, timestampMs }
  payload: text("payload").notNull(),
  // MIS data time of the book, HH:MM:SS (Asia/Taipei).
  dataTime: text("data_time").notNull().default(""),
  capturedAt: integer("captured_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("order_book_snapshots_symbol_date_idx").on(
    table.symbol,
    table.date,
  ),
]);

// ---------------------------------------------------------------------------
// TWSE official history store (added 2026-12-12, user request:
// 「三批都做，再加月營收排行」估值 BWIBBU／融資融券 MI_MARGN／
// 月營收 t187ap05_L，＋追加「歷史資料背景慢慢下載、之後離線用」).
// One row per (session date, code) for the daily datasets and per
// (year-month, code) for monthly revenue. Rows are final exchange
// data once stored: inserts use onConflictDoNothing and a stored
// (date, code) is never rewritten or refetched. The background
// backfill (backfillTwseHistory, interval cron) walks backwards
// from the latest session with throttled requests — watchlist
// STOCK_DAY months first, then whole-market daily reports
// (BWIBBU_d / MI_MARGN / MI_INDEX by date) — and the boards /
// focus extras read these tables first, fetching only the newest
// snapshot from TWSE OpenAPI when the store is behind.
// twse_backfill_state holds one cursor row per dataset so the
// progress (how far back, how many codes) is visible in the UI.
// ---------------------------------------------------------------------------

export const twseValuationDaily = sqliteTable("twse_valuation_daily", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Session date, YYYY-MM-DD (Asia/Taipei).
  date: text("date").notNull(),
  code: text("code").notNull(),
  name: text("name").notNull().default(""),
  close: real("close"),
  // 本益比； null when TWSE publishes none (loss-making names).
  pe: real("pe"),
  // 殖利率 (%).
  dividendYield: real("dividend_yield"),
  // 股價淨值比.
  pb: real("pb"),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("twse_valuation_daily_date_code_idx").on(table.date, table.code),
  index("twse_valuation_daily_code_date_idx").on(table.code, table.date),
]);

export const twseMarginDaily = sqliteTable("twse_margin_daily", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  date: text("date").notNull(),
  code: text("code").notNull(),
  name: text("name").notNull().default(""),
  // All quantities in lots （張）, as TWSE publishes them.
  marginBuy: real("margin_buy"),
  marginSell: real("margin_sell"),
  marginCashRepay: real("margin_cash_repay"),
  marginPrevBalance: real("margin_prev_balance"),
  marginBalance: real("margin_balance"),
  marginLimit: real("margin_limit"),
  shortBuy: real("short_buy"),
  shortSell: real("short_sell"),
  shortStockRepay: real("short_stock_repay"),
  shortPrevBalance: real("short_prev_balance"),
  shortBalance: real("short_balance"),
  shortLimit: real("short_limit"),
  offsetLots: real("offset_lots"),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("twse_margin_daily_date_code_idx").on(table.date, table.code),
  index("twse_margin_daily_code_date_idx").on(table.code, table.date),
]);

export const twseRevenueMonthly = sqliteTable("twse_revenue_monthly", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Revenue month, YYYY-MM.
  yearMonth: text("year_month").notNull(),
  code: text("code").notNull(),
  // "listed" （證交所 t187ap05_L) or "otc" （櫃買中心
  // mopsfin_t187ap05_O, added 2026-12-12 for the 基本面三圖）.
  // The 排行頁月營收榜 reads listed rows only.
  market: text("market").notNull().default("listed"),
  name: text("name").notNull().default(""),
  industry: text("industry").notNull().default(""),
  // 當月營收， NT$ thousand as published （千元）.
  revenueThousand: real("revenue_thousand"),
  momPct: real("mom_pct"),
  yoyPct: real("yoy_pct"),
  cumRevenueThousand: real("cum_revenue_thousand"),
  cumYoyPct: real("cum_yoy_pct"),
  // 出表日期， YYYY-MM-DD.
  reportDate: text("report_date").notNull().default(""),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("twse_revenue_monthly_ym_code_idx").on(
    table.yearMonth,
    table.code,
  ),
  index("twse_revenue_monthly_code_ym_idx").on(table.code, table.yearMonth),
]);

export const twseDailyBars = sqliteTable("twse_daily_bars", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  date: text("date").notNull(),
  code: text("code").notNull(),
  name: text("name").notNull().default(""),
  open: real("open"),
  high: real("high"),
  low: real("low"),
  close: real("close").notNull(),
  changePoints: real("change_points"),
  volumeShares: real("volume_shares"),
  // 成交金額 (NT$).
  value: real("value"),
  trades: real("trades"),
  // "STOCK_DAY" (per-stock monthly report, watchlist first),
  // "MI_INDEX" (whole-market daily report), or "YAHOO" (00679B
  // daily bars backfilled from Yahoo Finance to its 2017-01-17
  // listing by backfillRebalanceHistory, 2026-12-14; 0050's
  // 2017-2022 STOCK_DAY months live here too).
  source: text("source").notNull().default(""),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("twse_daily_bars_date_code_idx").on(table.date, table.code),
  index("twse_daily_bars_code_date_idx").on(table.code, table.date),
]);

export const twseBackfillState = sqliteTable("twse_backfill_state", {
  // Dataset key: "valuation" | "margin" | "revenue" | "bars_watchlist" | "bars_market".
  key: text("key").primaryKey(),
  // Next date/month the backfill will try (walking backwards);
  // "" before the first run, "done" when the target is reached.
  cursor: text("cursor").notNull().default(""),
  // Oldest date/month the backfill aims to reach.
  targetFrom: text("target_from").notNull().default(""),
  note: text("note").notNull().default(""),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Confirmed-short STOCK_DAY months (refactor item 21, 2026-12-15):
// a past month whose official STOCK_DAY report itself came back
// stat === "OK" with fewer than STOCK_DAY_MONTH_MIN_SESSIONS (10)
// rows — e.g. a mid-month listing/delisting or a long suspension.
// Without this marker every completeness check (< 10 stored
// sessions = missing) refetched such a month forever. A marker is
// written only from a complete official reply for an already-ended
// month (never from a fetch failure, a non-OK stat, or the current
// partial month), and monthIsComplete treats a marked month as
// complete. rowCount/fetchedAt keep the evidence auditable;
// clearStockDayShortMonth removes markers manually if one is ever
// suspected wrong (the month then refetches and re-marks only if
// the official reply is still short).
export const twseStockDayShortMonths = sqliteTable(
  "twse_stock_day_short_months",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    code: text("code").notNull(),
    // YYYYMM, matching the STOCK_DAY request month.
    yearMonth: text("year_month").notNull(),
    // Rows in the official reply that confirmed the short month.
    rowCount: integer("row_count").notNull(),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("twse_stock_day_short_months_code_ym_idx").on(
      table.code,
      table.yearMonth,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 基本面財報 store (added 2026-12-12, user request: 「三張基本面圖
// 都做」近三年月營收／毛利率／EPS 走勢圖，上市與上櫃都要能看）.
// One row per (year, quarter, code) from the 綜合損益表 OpenAPI
// files — listed t187ap06_L_* （證交所） and OTC mopsfin_t187ap06_O_*
// （櫃買中心）, six industry variants each (ci 一般業 / basi 銀行業 /
// bd 證券期貨業 / fh 金控業 / ins 保險業 / mim 異業）. Only the ci
// variant carries 營業收入 + 營業毛利（毛損）淨額 (gross margin);
// every variant carries 基本每股盈餘（元）. ALL amounts are
// CUMULATIVE year-to-date as published （年初至該季底） — single-
// quarter figures are derived at read time by subtracting the
// previous quarter of the same year, never stored as if published.
// The OpenAPI files carry only the latest quarter (syncFundamentals);
// 近三年 history backfills from the MOPS 綜合損益表 summary table
// (ajax_t163sb04, backfillFundamentalsHistoryStep, 2026-12-24) into
// the same table; stored rows are never rewritten and stored
// periods are never refetched.
// Monthly revenue history lives in twse_revenue_monthly above
// (market column distinguishes listed / OTC).
// ---------------------------------------------------------------------------

export const fundIncomeQuarterly = sqliteTable("fund_income_quarterly", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Gregorian year (ROC 年度 + 1911).
  year: integer("year").notNull(),
  // 1–4.
  quarter: integer("quarter").notNull(),
  code: text("code").notNull(),
  name: text("name").notNull().default(""),
  // "listed" | "otc".
  market: text("market").notNull().default("listed"),
  // Industry variant suffix: ci | basi | bd | fh | ins | mim.
  industryType: text("industry_type").notNull().default("ci"),
  // 營業收入， NT$ thousand, cumulative YTD; null outside ci/ins.
  revenueThousand: real("revenue_thousand"),
  // 營業毛利（毛損）淨額， NT$ thousand, cumulative YTD; ci only.
  grossProfitThousand: real("gross_profit_thousand"),
  // 基本每股盈餘（元）, cumulative YTD as published.
  epsCum: real("eps_cum"),
  // 出表日期， YYYY-MM-DD.
  reportDate: text("report_date").notNull().default(""),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("fund_income_quarterly_yq_code_idx").on(
    table.year,
    table.quarter,
    table.code,
  ),
  index("fund_income_quarterly_code_yq_idx").on(
    table.code,
    table.year,
    table.quarter,
  ),
]);

// ---------------------------------------------------------------------------
// ETF 成分股 store (added 2026-12-12, 持股健檢 card on the 持股
// page). One row per (etf_code, data_date, constituent_code): the
// constituent list each issuer publishes on its official site
// (元大 / 富邦 / 國泰 / 群益 / 大華 / 中信投信）, refreshed monthly
// by refreshEtfConstituents (plus a manual button on the card).
// weight is the issuer-published percentage of fund net assets,
// stored verbatim — never derived from basket shares. Futures,
// cash and margin rows are excluded at fetch time; only stock and
// bond constituents are stored. Constituent codes are normalised
// across issuers at fetch time (US tickers lose their exchange
// suffix, e.g. "AAPL UQ" / "AAPL US" -> "AAPL"; a US ISIN becomes
// its CUSIP so 元大's CUSIP and 國泰's ISIN for the same treasury
// bond match). Old snapshots are kept; the card reads the newest
// data_date per ETF. A failed issuer fetch writes nothing — the
// previous snapshot stays and the card says which ETFs are stale
// or missing, never silently mixing dates.
// ---------------------------------------------------------------------------

export const etfConstituents = sqliteTable("etf_constituents", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // The held ETF's Taiwan stock code, e.g. "0050", "00679B".
  etfCode: text("etf_code").notNull(),
  // Issuer that published the list: 元大投信 / 富邦投信 / 國泰投信 /
  // 群益投信 / 大華銀投信 / 中國信託投信.
  issuer: text("issuer").notNull().default(""),
  // Actual source the snapshot was fetched from, shown on the
  // card per ETF: "<issuer>官網" normally, or "CMoney 持股明細"
  // for 00878 / 00687B / 00918 when the issuer site is
  // unreachable (added 2026-12-12, migration 0037). Rows stored
  // before 0037 have "" and read as the issuer's official site.
  source: text("source").notNull().default(""),
  // Constituent code, normalised (see above): TW codes as-is,
  // US tickers bare, bonds by CUSIP / ISIN.
  constituentCode: text("constituent_code").notNull(),
  constituentName: text("constituent_name").notNull().default(""),
  // Issuer-published weight, % of fund net assets.
  weight: real("weight").notNull(),
  // The issuer's own data date for this snapshot, YYYY-MM-DD.
  dataDate: text("data_date").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("etf_constituents_unique").on(
    table.etfCode,
    table.dataDate,
    table.constituentCode,
  ),
]);

// ---------------------------------------------------------------------------
// 論點追蹤 store (added 2026-12-13, 論點 card in the 觀察名單
// 深入區, after the 同業比較 card). One thesis per watchlist
// symbol, written by the user only — nothing here is ever seeded
// or AI-filled without the user's confirmation in the UI. ETFs
// (00-prefixed) hold a 策略論點 (配息穩定性 / 成分股變化 /
// 殖利率 pillars) in the same tables; the kind column records
// which version the row is. Pillars carry the scorecard fields
// （原始預期 / 目前狀態 / 趨勢）; updates are the dated evidence
// log （加強 / 削弱 / 中性， positive and negative alike);
// metric ranges are the user's own 觀察區間 text per linked
// metric key. No target price and no real-holding buy/sell
// advice anywhere; the only advice wording is the 模擬交易建議
// at the card's bottom （模擬交易時建議買 / 模擬交易時建議賣）,
// derived deterministically from the scorecard (see
// thesis_sim_recommendations below).
// ---------------------------------------------------------------------------

export const theses = sqliteTable("theses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Watchlist Taiwan code, e.g. "2330" / "0050". Unique: one
  // live thesis per symbol (history lives in thesis_updates).
  symbol: text("symbol").notNull(),
  // "stock" | "etf" — derived from the symbol at write time.
  kind: text("kind", { enum: ["stock", "etf"] }).notNull().default("stock"),
  // 一句話論點 (user's own words, required).
  statement: text("statement").notNull(),
  // 關鍵假設 (free text, may be empty until the user fills it).
  keyAssumptions: text("key_assumptions").notNull().default(""),
  // 失效條件 (required, concrete enough to verify).
  invalidation: text("invalidation").notNull(),
  // Whether the user has marked the 失效條件 as triggered
  // (1/0), and the date it triggered (YYYY-MM-DD, Asia/Taipei;
  // null while untriggered). User-marked in the editor only —
  // never inferred from metrics. A triggered invalidation makes
  // the 模擬交易建議 a sell regardless of the pillars.
  invalidationTriggered: integer("invalidation_triggered")
    .notNull()
    .default(0),
  invalidationTriggeredDate: text("invalidation_triggered_date"),
  // 催化劑 (user's own notes; calendar events are linked at read
  // time, never copied in).
  catalysts: text("catalysts").notNull().default(""),
  // 信心： high | medium | low.
  confidence: text("confidence", { enum: ["high", "medium", "low"] })
    .notNull()
    .default("medium"),
  // 最後檢視日 / 下次檢視日， YYYY-MM-DD (Asia/Taipei); null
  // until the user sets them.
  lastReviewedDate: text("last_reviewed_date"),
  nextReviewDate: text("next_review_date"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  // Deletion marker (方案 B): deleteThesis stamps this first, so
  // readers filtering deleted_at IS NULL stop showing the thesis
  // immediately, then deletes children and the parent row last.
  // Null = live. saveThesis clears it on upsert so re-saving the
  // same symbol revives the row instead of leaving it marked.
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
}, (table) => [
  uniqueIndex("theses_symbol_unique").on(table.symbol),
]);

export const thesisPillars = sqliteTable(
  "thesis_pillars",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    thesisId: integer("thesis_id").notNull(),
    // Client-generated identity for a pillar (crypto.randomUUID()
    // in the editor, round-tripped on save). The title is
    // user-editable text and content/order are not identity, so
    // this key is what makes a blind re-send of the same payload
    // (pillar id still null) upsert instead of duplicating.
    clientKey: text("client_key"),
    sortOrder: integer("sort_order").notNull().default(0),
    // 支柱標題 (e.g. 營收成長 / 毛利率守穩； ETF: 配息穩定性）.
    title: text("title").notNull(),
    // 原始預期 — what the user expected when the pillar was set.
    expectation: text("expectation").notNull().default(""),
    // 目前狀態 — where it stands at the last review.
    currentStatus: text("current_status").notNull().default(""),
    // 趨勢： on_track （符合預期） | lagging （落後） |
    // watching （待觀察）.
    trend: text("trend", { enum: ["on_track", "lagging", "watching"] })
      .notNull()
      .default("watching"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  // 防重（migration 0051）：支柱 id 為 null 時盲目重送同一
  // payload，saveThesis 以 onConflictDoUpdate 上
  // (thesis_id, client_key) 寫入，同一根支柱只存一列、不會
  // 重複新增；標題是使用者可改文字，不作身份。
  (table) => [
    uniqueIndex("thesis_pillars_client_key_unique").on(
      table.thesisId,
      table.clientKey,
    ),
    index("thesis_pillars_thesis_idx").on(table.thesisId, table.sortOrder),
  ],
);

export const thesisUpdates = sqliteTable("thesis_updates", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  thesisId: integer("thesis_id").notNull(),
  // Affected pillar; null = whole thesis / pillar since removed.
  pillarId: integer("pillar_id"),
  // 發生日， YYYY-MM-DD (Asia/Taipei).
  date: text("date").notNull(),
  // 發生了什麼 (user's own record).
  note: text("note").notNull(),
  // strengthen （加強） | weaken （削弱） | neutral （中性）.
  impact: text("impact", { enum: ["strengthen", "weaken", "neutral"] })
    .notNull()
    .default("neutral"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  index("thesis_updates_thesis_idx").on(table.thesisId, table.date),
]);

export const thesisMetricRanges = sqliteTable("thesis_metric_ranges", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  thesisId: integer("thesis_id").notNull(),
  // Linked metric key: revenue_yoy | gross_margin | eps |
  // dividend_yield | pe | peer_pe_median (stock) /
  // etf_dividend_stability | etf_constituents | etf_yield (ETF).
  metricKey: text("metric_key").notNull(),
  // The user's own 觀察區間 text for that metric.
  rangeText: text("range_text").notNull().default(""),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("thesis_metric_ranges_unique").on(
    table.thesisId,
    table.metricKey,
  ),
]);

// 模擬交易建議 history (added 2026-12-13, bottom of the 論點 /
// 策略論點 card). One row per distinct recommendation the
// scorecard produced, with its date and one-sentence basis
// (which pillar or the invalidation condition drove it, pillar
// counts with source + scorecard date). Rule: pillars majority
// 符合預期 and invalidation untriggered → buy; any pillar 落後
// or invalidation triggered → sell; otherwise no recommendation
// is written at all. The wording is only ever 模擬交易時建議買 /
// 模擬交易時建議賣 — never advice for real holdings, never a buy
// point or target price. Rows are appended when the computed
// recommendation or basis changes (on thesis save, and on first
// read for theses that predate this table); identical repeats
// are not re-stored.
export const thesisSimRecommendations = sqliteTable(
  "thesis_sim_recommendations",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    thesisId: integer("thesis_id").notNull(),
    // Watchlist Taiwan code, denormalised for readability.
    symbol: text("symbol").notNull(),
    // Recommendation date, YYYY-MM-DD (Asia/Taipei).
    date: text("date").notNull(),
    // "buy" （模擬交易時建議買） | "sell" （模擬交易時建議賣）.
    recommendation: text("recommendation", { enum: ["buy", "sell"] })
      .notNull(),
    // One-sentence basis naming the driving pillar / invalidation
    // condition, with pillar counts, source, and scorecard date.
    basis: text("basis").notNull(),
    pillarTotal: integer("pillar_total").notNull().default(0),
    onTrackCount: integer("on_track_count").notNull().default(0),
    laggingCount: integer("lagging_count").notNull().default(0),
    watchingCount: integer("watching_count").notNull().default(0),
    // 1 when the invalidation condition was marked triggered.
    invalidationTriggered: integer("invalidation_triggered")
      .notNull()
      .default(0),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  // 防重（migration 0049）：同一論點同一天同一建議同一依據只存一列，
  // recordSimRecommendation 以 onConflictDoNothing 寫入，併發呼叫
  // （讀取路徑與存檔路徑同時觸發）不會重複 insert。
  (table) => [
    uniqueIndex("thesis_sim_recommendations_unique").on(
      table.thesisId,
      table.date,
      table.recommendation,
      table.basis,
    ),
    index("thesis_sim_recommendations_thesis_idx").on(
      table.thesisId,
      table.date,
      table.id,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 財報短評 store (added 2026-12-13, 財報短評 card in the 觀察名單
// 深入區 beside the 基本面三圖）. One row per generated commentary
// (history kept; the card shows the newest plus past ones). The
// three sections （變了什麼 / 與預期差在哪 / 接下來看什麼） are
// written by ctx.inference over facts gathered from the same
// loaders as the 基本面三圖 (loadFocusFundamentals) and the
// 行事曆 store, then number-checked server-side against those
// facts — on mismatch or AI failure the deterministic fact draft
// is stored instead (ai_ok records which). facts_json /
// sources_json keep the exact fact lines and sources for
// reconciliation; snapshot_json keeps the key numbers the
// commentary was built from, so a later read can tell whether
// the latest quarter still needs a commentary and whether the
// 同業比較 numbers changed. ETFs never get rows (no 季報）; no
// buy/sell advice, buy points, target prices, or price
// predictions are ever stored.
// ---------------------------------------------------------------------------

export const earningsCommentaries = sqliteTable("earnings_commentaries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Watchlist Taiwan ordinary-share code, e.g. "2330".
  symbol: text("symbol").notNull(),
  // The quarter the commentary is about (Gregorian year, 1–4).
  year: integer("year").notNull(),
  quarter: integer("quarter").notNull(),
  // Display label, e.g. "26Q3".
  label: text("label").notNull(),
  // 變了什麼 / 與預期差在哪 / 接下來看什麼 (≤300 chars in total).
  changed: text("changed").notNull(),
  vsExpectation: text("vs_expectation").notNull(),
  watchNext: text("watch_next").notNull(),
  // JSON string[]: the exact fact lines the text was built from.
  factsJson: text("facts_json").notNull().default("[]"),
  // JSON {label, date}[]: sources with their data dates.
  sourcesJson: text("sources_json").notNull().default("[]"),
  // JSON object: key numbers snapshot for change detection.
  snapshotJson: text("snapshot_json").notNull().default("{}"),
  // Newest data date behind the facts, YYYY-MM-DD; null if none.
  dataDate: text("data_date"),
  // 綜合損益表出表日期， YYYY-MM-DD ("" when the source omits it).
  reportDate: text("report_date").notNull().default(""),
  // 1 when the stored text is the AI rewrite that passed the
  // number check; 0 when it is the deterministic fact draft.
  aiOk: integer("ai_ok").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  index("earnings_commentaries_symbol_idx").on(table.symbol, table.createdAt),
]);

// ---------------------------------------------------------------------------
// 篩選加入的觀察股 (added 2026-12-13, 排行頁事實榜選股篩選流程）.
// The core watchlist stays the code-defined WATCHLIST_STOCKS (quotes,
// mantra pool, factor screener, signal lights all derive from it and
// must not shift when a screen candidate is added). A candidate the
// user adds from one of the four screens （價值／成長／品質／主題掃描）
// lands here instead: it shows in the 觀察名單 page's 篩選加入 section
// and may hold a 論點 (saveThesis accepts these codes alongside the
// core watchlist), but it does not enter sim trading, the mantra
// pick pool, or any locked-record computation. Removing the row
// removes it from that section; a saved thesis row is kept.
// ---------------------------------------------------------------------------

export const watchlistAdditions = sqliteTable("watchlist_additions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Taiwan stock code, e.g. "2442". Unique: one addition per code.
  code: text("code").notNull().unique(),
  name: text("name").notNull().default(""),
  // "listed" | "otc" as resolved from the source store at add time.
  market: text("market").notNull().default("listed"),
  // Which screen it came from: value | growth | quality | theme.
  sourceScreen: text("source_screen").notNull().default(""),
  addedAt: integer("added_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// ---------------------------------------------------------------------------
// 到價提醒 + AI 五因子跡象 + 每日研判 + 預測帳本 (added 2026-12-15,
// user request 補齊提示詞功能 2–7; cost basis unchanged — the broker
// 持有成本 already includes fees, per the user's standing design).
//
// price_alerts: one row per alert level on a watchlist symbol.
// kind "cost_pct" = default four levels vs the CURRENT adjusted
// average cost (both broker accounts combined, weighted) — pct is
// -10 / -20 / 0 / +15 and the target price is derived at read/check
// time so a later trade moves the level with the cost. kind
// "reference_pct" = the same four levels vs a fixed reference price
// captured at creation (watchlist names with no holding / no cost).
// kind "custom" = a user-entered absolute target_price. state is the
// anti-spam latch: "armed" fires once on crossing and flips to
// "triggered"; it re-arms silently only after the price recovers
// past the level by a 0.5% buffer, so the same trigger never
// notifies twice. Alerts created while the condition already holds
// start "triggered" without an event (no retroactive notification).
// price_alert_events: append-only trigger log (price, level, quote
// date/time, whether the proactive notification was dispatched).
//
// ai_model_state: single row (id = 1) — the five-factor model's
// active weights / direction thresholds / expected-range width /
// confidence cap, its version (bumped only when the user approves
// an adjustment proposal), whether the default cost alerts were
// seeded, and whether daily judgments proactively notify.
//
// ai_daily_judgments: one row per (date, phase) — phase "pre"
// （盤前研判） / "post" （盤後復盤） / "weekly" （週五準確率週報）.
// payload is the full judgment JSON (market tiles with dates and
// sources, news, per-stock 跡象 + 今日觀察價位， ledger score
// summary); headline/summary denormalized; ai_ok = 0 when the
// inference rewrite failed and the deterministic fact draft is
// shown instead. Regenerating the same (date, phase) replaces it —
// judgments are reports, not locked records.
//
// ai_prediction_ledger: the immutable pre-market prediction book.
// One row per (target_date, symbol), written once before the open
// (onConflictDoNothing, never updated afterwards): direction,
// composite, confidence, base close/date, expected range, key
// levels, invalidation text, the five factor scores, the weights
// and model version in force. ai_prediction_grades is the mutable
// scoring side (actual close, direction outcome with the >0.3%
// amplitude rule, range hit, T+1 / T+5 follow-through) filled in as
// closes arrive — grading never touches the prediction row.
//
// ai_adjustment_proposals: systematic-bias findings from the graded
// ledger (hit-rate / calibration / range-width rules) waiting for
// the user's decision. Nothing applies until approved; approval
// writes ai_model_state and bumps its version, rejection just
// closes the proposal. Pending proposals dedupe by param_key.
// ---------------------------------------------------------------------------

export const priceAlerts = sqliteTable("price_alerts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  symbol: text("symbol").notNull(),
  name: text("name").notNull().default(""),
  // "cost_pct" | "reference_pct" | "custom"
  kind: text("kind", { enum: ["cost_pct", "reference_pct", "custom"] })
    .notNull()
    .default("custom"),
  // "below" （跌到） | "above" （漲到）
  direction: text("direction", { enum: ["below", "above"] })
    .notNull()
    .default("below"),
  // Percent vs cost / reference for the pct kinds (-10, -20, 0, 15).
  pct: real("pct"),
  // Absolute level for kind "custom".
  targetPrice: real("target_price"),
  // Fixed reference price for kind "reference_pct".
  referencePrice: real("reference_price"),
  label: text("label").notNull().default(""),
  enabled: integer("enabled").notNull().default(1),
  // "armed" | "triggered" — the notify-once latch.
  state: text("state", { enum: ["armed", "triggered"] })
    .notNull()
    .default("armed"),
  lastPrice: real("last_price"),
  lastCheckedAt: integer("last_checked_at", { mode: "timestamp_ms" }),
  lastTriggeredAt: integer("last_triggered_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  index("price_alerts_symbol_idx").on(table.symbol, table.enabled),
]);

export const priceAlertEvents = sqliteTable("price_alert_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  alertId: integer("alert_id").notNull(),
  symbol: text("symbol").notNull(),
  name: text("name").notNull().default(""),
  label: text("label").notNull().default(""),
  direction: text("direction", { enum: ["below", "above"] })
    .notNull()
    .default("below"),
  price: real("price").notNull(),
  targetPrice: real("target_price").notNull(),
  // The MIS quote's own trade date/time behind the trigger price.
  tradeDate: text("trade_date").notNull().default(""),
  tradeTime: text("trade_time").notNull().default(""),
  // 1 when the proactive notification was dispatched to the agent.
  notified: integer("notified").notNull().default(0),
  message: text("message").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  index("price_alert_events_created_idx").on(table.createdAt),
]);

export const aiModelState = sqliteTable("ai_model_state", {
  id: integer("id").primaryKey(),
  version: integer("version").notNull().default(1),
  // JSON {trend, valuation, market, volatility, news} weights.
  weightsJson: text("weights_json").notNull().default("{}"),
  upThreshold: real("up_threshold").notNull().default(58),
  downThreshold: real("down_threshold").notNull().default(42),
  // Expected-range half-width in ATR multiples.
  rangeK: real("range_k").notNull().default(1),
  confidenceCap: real("confidence_cap").notNull().default(85),
  alertsSeeded: integer("alerts_seeded").notNull().default(0),
  judgmentNotify: integer("judgment_notify").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const aiDailyJudgments = sqliteTable("ai_daily_judgments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Judgment date, YYYY-MM-DD (Asia/Taipei).
  date: text("date").notNull(),
  // "pre" （盤前） | "post" （盤後） | "weekly" （週五週報）
  phase: text("phase", { enum: ["pre", "post", "weekly"] }).notNull(),
  headline: text("headline").notNull().default(""),
  summary: text("summary").notNull().default(""),
  aiOk: integer("ai_ok").notNull().default(0),
  payload: text("payload").notNull(),
  generatedAt: integer("generated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("ai_daily_judgments_date_phase_unique").on(
    table.date,
    table.phase,
  ),
]);

export const aiPredictionLedger = sqliteTable("ai_prediction_ledger", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Session the prediction is for, YYYY-MM-DD (Asia/Taipei).
  targetDate: text("target_date").notNull(),
  symbol: text("symbol").notNull(),
  name: text("name").notNull().default(""),
  direction: text("direction", { enum: ["up", "down", "flat"] }).notNull(),
  composite: real("composite"),
  // Estimated direction-hit probability, percent (calibrated).
  confidence: real("confidence").notNull(),
  baseClose: real("base_close").notNull(),
  baseDate: text("base_date").notNull(),
  expectedLow: real("expected_low"),
  expectedHigh: real("expected_high"),
  support: real("support"),
  resistance: real("resistance"),
  stopRef: real("stop_ref"),
  invalidation: text("invalidation").notNull().default(""),
  // JSON {trend, valuation, market, volatility, news} scores (null =
  // 資料不足 at write time, kept as written).
  factorsJson: text("factors_json").notNull().default("{}"),
  weightsJson: text("weights_json").notNull().default("{}"),
  modelVersion: integer("model_version").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("ai_prediction_ledger_target_symbol_unique").on(
    table.targetDate,
    table.symbol,
  ),
  index("ai_prediction_ledger_target_idx").on(table.targetDate),
]);

export const aiPredictionGrades = sqliteTable("ai_prediction_grades", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ledgerId: integer("ledger_id").notNull(),
  actualClose: real("actual_close"),
  actualChangePct: real("actual_change_pct"),
  // "hit" | "miss" | "flat_actual" （方向對但幅度 ≤0.3%，未達命中門檻）
  outcome: text("outcome", { enum: ["hit", "miss", "flat_actual"] }),
  rangeHit: integer("range_hit"),
  t1Close: real("t1_close"),
  t1ChangePct: real("t1_change_pct"),
  t1Outcome: text("t1_outcome", { enum: ["hit", "miss", "flat_actual"] }),
  t5Close: real("t5_close"),
  t5ChangePct: real("t5_change_pct"),
  t5Outcome: text("t5_outcome", { enum: ["hit", "miss", "flat_actual"] }),
  gradedAt: integer("graded_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("ai_prediction_grades_ledger_unique").on(table.ledgerId),
]);

export const aiAdjustmentProposals = sqliteTable(
  "ai_adjustment_proposals",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    paramKey: text("param_key").notNull(),
    title: text("title").notNull(),
    evidence: text("evidence").notNull(),
    fromValue: text("from_value").notNull().default(""),
    toValue: text("to_value").notNull().default(""),
    // JSON patch applied to ai_model_state on approval.
    payloadJson: text("payload_json").notNull().default("{}"),
    status: text("status", { enum: ["pending", "approved", "rejected"] })
      .notNull()
      .default("pending"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("ai_adjustment_proposals_status_idx").on(
      table.status,
      table.createdAt,
    ),
  ],
);

// 美國 PCE／GDP 公布對照（今日頁事件組，2026-12-21 新增）：只存使用者
// 在公布後填入的實際值；前值（核心 PCE 年增 3.3%、GDP 年化 4.3%）是
// 使用者提供的固定數字，寫在前端卡片，不進資料庫。actual_value 為
// NULL＝尚未公布／已清空。
export const macroReleaseActuals = sqliteTable("macro_release_actuals", {
  key: text("key", { enum: ["core-pce-yoy", "gdp-annualized"] }).primaryKey(),
  actualValue: real("actual_value"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// opening_replay_runs: persisted 開盤法 5分K判定回放驗證 results
// (added 2026-12-22, user request 「做回放驗證後完整這功能」) — one
// row per fresh replay execution over the Yahoo Finance 5-minute
// history window (TWSE MIS chart is today-only, so no official
// historical intraday source exists; the window Yahoo serves is
// ~60 sessions). result_json holds the full OpeningReplayOut
// (per-判定 sample/win-rate/median vs the same-clock baseline and
// the pre-declared gate verdict); passed_states denormalises the
// comma-joined states that cleared the gate and may be presented
// as 訊號. A run is appended only when the replay is freshly
// computed with enough symbols; a failed/insufficient replay
// stores nothing — the latest stored run stays the last real
// conclusion.
export const openingReplayRuns = sqliteTable("opening_replay_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Basis session date of the replay (freshest completed session
  // in the window; today is never included).
  asOf: text("as_of"),
  dateFrom: text("date_from"),
  dateTo: text("date_to"),
  sessions: integer("sessions").notNull().default(0),
  stockDays: integer("stock_days").notNull().default(0),
  stocksOk: integer("stocks_ok").notNull().default(0),
  stocksTotal: integer("stocks_total").notNull().default(0),
  // Comma-joined OpeningState keys that passed the gate
  // ("" = none; those判定 stay 描述層）.
  passedStates: text("passed_states").notNull().default(""),
  // JSON: the full OpeningReplayOut response (incl. executedAt).
  resultJson: text("result_json").notNull().default("{}"),
  executedAt: integer("executed_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  index("opening_replay_runs_executed_idx").on(table.executedAt),
]);

// inst_radar_days: durable per-session store for the 三大法人資金雷達
// (added 2026-12-23, user request). One row per completed trading
// session: payload is JSON { stocks: { [code]: [foreignShares,
// trustShares, dealerShares, close|null, name, market] } } for the
// ~264 constituent stocks of the 30 self-built thematic sectors
// (RADAR_CATEGORIES in actions.ts), from TWSE T86 (listed) + TPEx
// 3insti (OTC) net shares and that session's close from the
// history_sessions store. A stored session is final exchange data
// and is never refetched; only missing sessions are downloaded
// (backfill covers the last 56 sessions, then the weekday 16:10
// cron + the boards batch + the read path's self-heal keep it
// current). Amounts (NT$ 億) are computed at read time as net
// shares x close, so sector-definition changes in code never
// invalidate stored rows for stocks already covered.
export const instRadarDays = sqliteTable("inst_radar_days", {
  // Session date, YYYY-MM-DD (Asia/Taipei). Primary key.
  date: text("date").primaryKey(),
  payload: text("payload").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// ---------------------------------------------------------------------------
// Durable download stores (migration 0064, 2026-12-23 user request
// 「下載資料存本地資料庫、不重複下載、只下載缺少或新的」). Finalized
// exchange data was already stored (history_sessions, twse_daily_bars,
// inst_radar_days, ...); these tables close the remaining bypasses:
// MOPS announcements, intraday points, 開盤法 5-minute bars, Yahoo
// daily bars (US + fallback), TAIFEX day/night sessions, live
// five-level books, and a generic download_cache for payloads whose
// source only offers a latest snapshot (freshness markers, coverage
// metadata, holiday/empty markers). Rule everywhere: stored final
// data is never refetched; live data is served from the DB inside
// its freshness window and only the missing/new tail is downloaded.
// ---------------------------------------------------------------------------

// download_cache: one row per dataset key. payload is JSON (parsed
// payload or coverage/freshness metadata). expires_at NULL = final,
// never refetch; otherwise the payload may be rechecked after that
// instant (the recheck downloads only the newest snapshot/tail and
// upserts — it never re-downloads history already stored elsewhere).
export const downloadCache = sqliteTable("download_cache", {
  key: text("key").primaryKey(),
  dataset: text("dataset").notNull().default(""),
  payload: text("payload").notNull().default("{}"),
  source: text("source").notNull().default(""),
  dataDate: text("data_date"),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
});

// mops_announcements: accumulated MOPS 重大訊息 (t187ap04_L feed only
// carries the latest day, so each sync inserts only announcements
// whose dedup key is missing and the local store grows the history
// the 45-day sentiment window and 法說會 calendar actually need).
export const mopsAnnouncements = sqliteTable(
  "mops_announcements",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    dedupKey: text("dedup_key").notNull().unique(),
    code: text("code").notNull(),
    name: text("name").notNull().default(""),
    announceDate: text("announce_date").notNull(),
    announceTime: text("announce_time").notNull().default(""),
    subject: text("subject").notNull().default(""),
    body: text("body").notNull().default(""),
    clause: text("clause").notNull().default(""),
    factDate: text("fact_date").notNull().default(""),
    source: text("source").notNull().default("MOPS"),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("mops_announcements_code_date_idx").on(
      table.code,
      table.announceDate,
    ),
    index("mops_announcements_date_idx").on(table.announceDate),
  ],
);

// intraday_sessions / intraday_points: 1-minute intraday series
// (focus stock Yahoo minutes, MIS TAIEX 分時， Yahoo ^TWII channel /
// war-room bars). Points are keyed by minute-of-day in the session
// timezone; a final session is never refetched, a live session is
// served from the DB inside its freshness window and only the new
// tail minutes are downloaded (with a 1-minute overlap for revision).
export const intradaySessions = sqliteTable(
  "intraday_sessions",
  {
    symbol: text("symbol").notNull(),
    source: text("source").notNull(),
    date: text("date").notNull(),
    prevClose: real("prev_close"),
    tz: text("tz").notNull().default("Asia/Taipei"),
    final: integer("final").notNull().default(0),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("intraday_sessions_pk").on(
      table.symbol,
      table.source,
      table.date,
    ),
  ],
);

export const intradayPoints = sqliteTable(
  "intraday_points",
  {
    symbol: text("symbol").notNull(),
    source: text("source").notNull(),
    date: text("date").notNull(),
    minute: integer("minute").notNull(),
    price: real("price"),
    volume: real("volume"),
    value: real("value"),
    open: real("open"),
    high: real("high"),
    low: real("low"),
    close: real("close"),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("intraday_points_pk").on(
      table.symbol,
      table.source,
      table.date,
      table.minute,
    ),
  ],
);

// opening_bars: 開盤法 5-minute K bars (Yahoo historical + MIS today),
// keyed by bar-start minute-of-day (Asia/Taipei). Coverage metadata
// lives in download_cache (opening-coverage:<symbol>); replay and
// the live list read stored bars and download only missing sessions
// or the new tail.
export const openingBars = sqliteTable(
  "opening_bars",
  {
    symbol: text("symbol").notNull(),
    source: text("source").notNull(),
    date: text("date").notNull(),
    startMin: integer("start_min").notNull(),
    open: real("open"),
    high: real("high"),
    low: real("low"),
    close: real("close").notNull(),
    volume: real("volume"),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("opening_bars_pk").on(
      table.symbol,
      table.source,
      table.date,
      table.startMin,
    ),
  ],
);

// yahoo_daily_bars / yahoo_dividend_events: Yahoo daily bars for US
// tickers, indices, TWD=X and Taiwan fallback tickers. Coverage
// metadata in download_cache (yahoo-daily-coverage:<ticker>): only
// the missing head segment or the new tail (overlapping the last
// stored bar so a provisional bar can finalize) is downloaded.
// adj_close is stored as served; a newly seen dividend/split event
// invalidates stored adj_close history for one refetch, because
// Yahoo restates it retroactively.
export const yahooDailyBars = sqliteTable(
  "yahoo_daily_bars",
  {
    ticker: text("ticker").notNull(),
    date: text("date").notNull(),
    open: real("open"),
    high: real("high"),
    low: real("low"),
    close: real("close").notNull(),
    adjClose: real("adj_close"),
    volume: real("volume"),
    final: integer("final").notNull().default(0),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("yahoo_daily_bars_pk").on(table.ticker, table.date),
  ],
);

export const yahooDividendEvents = sqliteTable(
  "yahoo_dividend_events",
  {
    ticker: text("ticker").notNull(),
    exDate: text("ex_date").notNull(),
    amount: real("amount").notNull(),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("yahoo_dividend_events_pk").on(table.ticker, table.exDate),
  ],
);

// taifex_futures_daily: TAIFEX DailyMarketReportFut rows for the
// contracts the app reads (TX, CDF), one row per report date /
// contract month / session （一般 day, 盤後 night). A stored report
// date is final and never refetched; consumers share the newest
// stored report instead of each downloading the whole file.
export const taifexFuturesDaily = sqliteTable(
  "taifex_futures_daily",
  {
    reportDate: text("report_date").notNull(),
    contract: text("contract").notNull(),
    contractMonth: text("contract_month").notNull(),
    session: text("session").notNull(),
    open: real("open"),
    high: real("high"),
    low: real("low"),
    last: real("last"),
    change: real("change"),
    changePct: real("change_pct"),
    volume: real("volume"),
    settle: real("settle"),
    openInterest: real("open_interest"),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("taifex_futures_daily_pk").on(
      table.reportDate,
      table.contract,
      table.contractMonth,
      table.session,
    ),
  ],
);

// tx_night_snapshots: live TX night-session quotes as fetched
// (Yahoo Taiwan WTX& primary, TAIFEX MIS backup), deduped by
// session start date + source + quote time. Served from the DB
// inside the 30-second freshness window; a finished night session
// is never refetched as live data.
export const txNightSnapshots = sqliteTable(
  "tx_night_snapshots",
  {
    sessionStartDate: text("session_start_date").notNull(),
    source: text("source").notNull(),
    quoteTime: text("quote_time").notNull(),
    last: real("last").notNull(),
    change: real("change"),
    changePct: real("change_pct"),
    contractMonth: text("contract_month").notNull().default(""),
    prevSettle: real("prev_settle"),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("tx_night_snapshots_pk").on(
      table.sessionStartDate,
      table.source,
      table.quoteTime,
    ),
  ],
);

// live_order_books: intraday five-level books as fetched from MIS,
// deduped by symbol + session date + data time. Served from the DB
// inside the 10-second freshness window; old intraday rows are
// pruned (closing books live permanently in order_book_snapshots).
export const liveOrderBooks = sqliteTable(
  "live_order_books",
  {
    symbol: text("symbol").notNull(),
    date: text("date").notNull(),
    dataTime: text("data_time").notNull(),
    payload: text("payload").notNull(),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("live_order_books_pk").on(
      table.symbol,
      table.date,
      table.dataTime,
    ),
  ],
);
