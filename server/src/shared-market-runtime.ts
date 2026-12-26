import {
  type Ctx,
  z,
} from "./runtime";
import {
  REAL_HOLDINGS,
  REAL_HOLDINGS_2,
} from "./real-holdings";
import { ACCOUNT_1_LABEL, ACCOUNT_2_LABEL } from "./account-labels";
import {
  storeCtx,
} from "./action-context";
import * as schema from "./schema";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  lt,
  or,
  sql,
} from "drizzle-orm";

// Self-hosted notification degradation: the Space version dispatches
// proactive notifications to the user's agent via spawnTask.
// The self-hosted runtime has no agent channel, so dispatch is a
// no-op that reports not-sent: price-alert events stay recorded with
// notified = 0 and visible on the AI研判 page, daily judgments stay
// stored and readable, and nothing throws or re-fires.
export async function dispatchAgentNotification(
  _message: string,
  _options?: { dedupeKey?: string },
): Promise<{ ok: boolean }> {
  return { ok: false };
}

// Legacy account labels stored before the 帳號一/帳號二 naming.
export function brokerAccountLabel(account: string): string {
  switch (account) {
    case "主要帳戶":
      return ACCOUNT_1_LABEL;
    case "第二帳戶":
      return ACCOUNT_2_LABEL;
    default:
      return account;
  }
}

// Self-hosted personal-holdings bases: the synced checkpoints
// (personal-sync, supplied at runtime — never committed) are the
// base positions per account, and manual real_trades apply on top
// only past each symbol's checkpoint (ctx.personal.checkpointThrough
// at the call sites). An account with no synced checkpoint rows
// falls back to the static REAL_HOLDINGS table for that account
// (empty in the self-hosted build), so a fresh install with no sync
// yet simply reports no holdings instead of inventing any.
export function personalAccountBases(ctx: Ctx): Array<{
  account: string;
  base: Record<string, { shares: number; avgCost: number }>;
}> {
  const checkpointRows = ctx.personal.checkpointRows();
  const fallbacks: Array<{
    account: string;
    base: Record<string, { shares: number; avgCost: number }>;
  }> = [
    { account: ACCOUNT_1_LABEL, base: REAL_HOLDINGS },
    { account: ACCOUNT_2_LABEL, base: REAL_HOLDINGS_2 },
  ];
  return fallbacks.map(({ account, base }) => {
    const rows = checkpointRows.filter((r) => r.account === account);
    return {
      account,
      base:
        rows.length > 0
          ? Object.fromEntries(
              rows.map((r) => [
                r.code,
                { shares: r.shares, avgCost: r.averageCost },
              ]),
            )
          : base,
    };
  });
}

const HOLDING_STOCKS = [
  { symbol: "0050", name: "元大台灣50" },
  { symbol: "0056", name: "元大高股息" },
  { symbol: "00878", name: "國泰永續高股息" },
  { symbol: "00919", name: "群益台灣精選高息" },
  { symbol: "2884", name: "玉山金" },
  { symbol: "006208", name: "富邦台50" },
  { symbol: "00687B", name: "國泰20年美債" },
  { symbol: "00646", name: "元大S&P500" },
  { symbol: "00662", name: "富邦NASDAQ" },
  { symbol: "00679B", name: "元大美債20年" },
  { symbol: "00937B", name: "群益ESG投等債20+" },
  { symbol: "00918", name: "大華優利高填息30" },
  { symbol: "00891", name: "中信關鍵半導體" },
  { symbol: "00927", name: "群益半導體收益" },
  { symbol: "009800", name: "中信NASDAQ" },
  { symbol: "1101", name: "台泥" },
] as const;

const PICK_STOCKS = [
  { symbol: "2330", name: "台積電" },
  { symbol: "2454", name: "聯發科" },
  { symbol: "2317", name: "鴻海" },
  { symbol: "2382", name: "廣達" },
  { symbol: "3231", name: "緯創" },
] as const;

export const HOLDING_SYMBOLS = new Set<string>(HOLDING_STOCKS.map((s) => s.symbol));

export const ALL_STOCKS = [...HOLDING_STOCKS, ...PICK_STOCKS] as const;

// Watch-only stocks added 2026-12-03 at the user's direction: the
// 11 below joined the OBSERVATION scope first (7805 威聯通科技
// joined them 2026-12-11). The watchlist (WATCHLIST_STOCKS, its
// size always derived from its length): quotes, the watchlist page, focus mode,
// the factor screener, seasonality and the strategy backtests span
// all of it. The sim accounts' TRADABLE universe stays exactly the 21
// in ALL_STOCKS — runSimCheckpoint's DMAC pool and recordSimTrade
// (TRADABLE_SYMBOLS) never see the watch-only 11, and
// recordOpeningHoldings still validates against STOCK_SYMBOLS.
// Exception (user decision 2026-12-10): the MANTRA ledger
// (recordPortfolioTrade) now trades the whole watchlist — the
// non-core names form its free-pick pool (ETFs included), at most
// MAX_PICK_SLOTS of them held at once.
const WATCH_ONLY_STOCKS = [
  { symbol: "2303", name: "聯電" },
  { symbol: "2603", name: "長榮" },
  { symbol: "2881", name: "富邦金" },
  { symbol: "2412", name: "中華電" },
  { symbol: "6669", name: "緯穎" },
  { symbol: "3017", name: "奇鋐" },
  { symbol: "2308", name: "台達電" },
  { symbol: "3711", name: "日月光投控" },
  { symbol: "2408", name: "南亞科" },
  { symbol: "00713", name: "元大台灣高息低波" },
  { symbol: "00929", name: "復華台灣科技優息" },
  // Added 2026-12-11: 7805 威聯通科技 (QNAP), TPEx-listed
  // （上櫃， 數位雲端） on 2025-12-22 — under a year of history,
  // so every history-hungry surface shows what exists and
  // reports 資料不足 for the rest; nothing is backfilled.
  { symbol: "7805", name: "威聯通科技" },
] as const;

export const WATCHLIST_STOCKS = [...ALL_STOCKS, ...WATCH_ONLY_STOCKS] as const;

type WatchSymbol = (typeof WATCHLIST_STOCKS)[number]["symbol"];
export const WATCHLIST_SYMBOLS = WATCHLIST_STOCKS.map((s) => s.symbol) as [
  WatchSymbol,
  ...WatchSymbol[],
];

export const NAME_BY_SYMBOL = new Map<string, string>(
  WATCHLIST_STOCKS.map((s) => [s.symbol, s.name]),
);

// Sim-only tradable symbol (added 2026-12-13 for the 轉折通道
// paper account): 00631L 元大台灣50正2 is tradable inside the
// 模擬交易 ledgers (simBuy / simSell / recordSimTrade) but is NOT
// on the watchlist — it must not enter ALL_STOCKS /
// WATCHLIST_STOCKS, or it would leak into the DMAC pool, the
// mantra pick pool, the signal lights and every watchlist surface.
// Its quotes come from the TWSE STOCK_DAY monthly reports (see
// fetchStockDayCloses), never from the MIS watchlist feed.
export const SIM_ONLY_STOCKS = [{ symbol: "00631L", name: "元大台灣50正2" }] as const;
export const SIM_NAME_BY_SYMBOL = new Map<string, string>([
  ...NAME_BY_SYMBOL,
  ...SIM_ONLY_STOCKS.map((s) => [s.symbol, s.name] as const),
]);

export const STARTING_CASH = 1_000_000;

// 口訣策略 account generation: the current account is era 1,
// opened 2026-12-09 with NT$1,000,000 cash and zero shares — the
// same starting line as the seven comparison accounts, whose
// ranking it joins. (The original era 1, opened 2026-11-26 with
// 16 core x 1 lot granted, was cleared entirely on 2026-12-10 by
// user decision, and the surviving account — briefly numbered
// era 2 — was renumbered to era 1 in the same cleanup; see
// migration 0028. There is no scheduled restart anymore: the only
// way to open a new era is the manual restart button, which
// archives the closed era into mantra_archives.)
export const MANTRA_ERA_START = "2026-12-09";

// TPEx-listed watchlist names: the three bond ETFs plus 7805
// 威聯通科技 (added 2026-12-11). MIS serves them on otc_, Yahoo
// under .TWO, and the whole-market daily tables carry them in
// the TPEx (otc) map — every market-routed lookup keys off this
// set, so it must list every TPEx name on the watchlist.
export const OTC_SYMBOLS = new Set(["00687B", "00679B", "00937B", "7805"]);

// The MIS API also serves the TPEx index as otc_o00 — used for the
// live 櫃買指數 tile (no more fixed snapshot constant).

export const TWT48U_ALL_URL = "https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL";
export const TPEX_EXRIGHT_URL = "https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost";
export const MOPS_NEWS_URL = "https://openapi.twse.com.tw/v1/opendata/t187ap04_L";
export const BLS_DEC2026_URL = "https://www.bls.gov/schedule/2026/12_sched_list.htm";

export const STOCK_DAY_ALL_URL = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL";
const MI_INDEX_URL = "https://openapi.twse.com.tw/v1/indicesReport/MI_INDEX";
export const TPEX_QUOTES_URL = "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes";

// --- Live sources added 2026-11-28 （補齊遺漏） ---
// TAIFEX futures daily market report (includes the 盤後 night session
// rows used for the 台指期夜盤 prediction signal).
const TAIFEX_FUT_URL = "https://openapi.taifex.com.tw/v1/DailyMarketReportFut";
// TWSE per-stock institutional investors daily report (T86), by date —
// the basis of the 連買／連賣 consecutive-day boards.
export const T86_URL = (yyyymmdd: string) =>
  `https://www.twse.com.tw/rwd/zh/fund/T86?date=${yyyymmdd}&selectType=ALLBUT0999&response=json`;
// TPEx per-stock institutional report by date (ROC slash date).
export const TPEX_3INSTI_URL = (rocSlash: string) =>
  `https://www.tpex.org.tw/web/stock/3insti/daily_trade/3itrade_hedge_result.php?l=zh-tw&d=${rocSlash}&se=EW&t=D`;
export const TPEX_3INSTI_REFERER =
  "https://www.tpex.org.tw/web/stock/3insti/daily_trade/3itrade_hedge.php?l=zh-tw";
// TPEx margin balance by date (ROC slash date).
export const TPEX_MARGIN_URL = (rocSlash: string) =>
  `https://www.tpex.org.tw/web/stock/margin_trading/margin_balance/margin_bal_result.php?l=zh-tw&d=${rocSlash}`;
export const TPEX_MARGIN_REFERER =
  "https://www.tpex.org.tw/web/stock/margin_trading/margin_balance/margin_bal.php?l=zh-tw";
// TWSE all-listed-stocks daily quotes by date (MI_INDEX type=ALLBUT0999)
// and TPEx all-stock daily quotes by date (se=EW = stocks only) — the
// full-market history behind the per-stock model boards.
export const MI_INDEX_DAY_URL = (yyyymmdd: string) =>
  `https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${yyyymmdd}&type=ALLBUT0999&response=json`;
export const TPEX_DAY_URL = (rocSlash: string) =>
  `https://www.tpex.org.tw/web/stock/aftertrading/otc_quotes_no1430/stk_wn1430_result.php?l=zh-tw&d=${rocSlash}&se=EW`;
export const TPEX_DAY_REFERER =
  "https://www.tpex.org.tw/web/stock/aftertrading/otc_quotes_no1430/stk_wn1430.php?l=zh-tw";
// TWSE per-stock monthly daily quotes — for the 52-week high/low boards.
export const STOCK_DAY_URL = (yyyymm: string, code: string) =>
  `https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=${yyyymm}01&stockNo=${code}&response=json`;
// A stored STOCK_DAY month counts as complete at this many sessions
// (refactor item 21, 2026-12-15: the threshold used to be a bare 10
// in three places — fetchListedFocusBarsInner's 42-month diagnostic
// path, backfillRebalanceHistory's 0050 segment, and
// backfillTwseHistoryStep Phase A). A genuinely shorter month
// (mid-month listing/delisting, long suspension) is instead marked
// confirmed-short in twse_stock_day_short_months once the official
// reply itself proves it short — see fetchStockDayMonth /
// monthIsComplete below — so it is not refetched forever.
export const STOCK_DAY_MONTH_MIN_SESSIONS = 10;
// (BWIBBU_ALL was evaluated and dropped: it covers individual stocks
// only, no ETFs — see the ETF basics section below.)

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Human-readable fetch failure, keeping the transport cause code
 *  (ECONNRESET / ETIMEDOUT / ...) that Bun/undici bury in
 *  `error.cause` — the 2026-12-22 quote-refresh failures surfaced
 *  only as a bare "fetch failed" / "The operation was aborted",
 *  which made the reset-vs-timeout distinction invisible in the
 *  stored failure reason. */
export function describeFetchError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as { cause?: unknown }).cause;
  const code =
    cause != null && typeof cause === "object" && "code" in cause
      ? String((cause as { code?: unknown }).code ?? "")
      : "";
  const causeMessage =
    cause instanceof Error && cause.message !== err.message
      ? cause.message
      : "";
  const detail = [code, causeMessage].filter(Boolean).join(" ");
  return detail ? `${err.message}（${detail}）` : err.message;
}

export function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchJson(
  url: string,
  timeoutMs = 20000,
  extraHeaders?: Record<string, string>,
): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0", ...extraHeaders },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    return await res.json();
  } catch (err) {
    // Re-throw with the cause code attached (see describeFetchError);
    // HTTP errors keep their "HTTP <status> from <host>" prefix so
    // callers matching on it are unaffected.
    throw new Error(describeFetchError(err));
  } finally {
    clearTimeout(timer);
  }
}

// ROC date "1151127" -> "2026-11-27"; "" when the format is not
// exactly 7 digits (callers treat "" as missing data — never store
// the raw string as a tradeDate).
export function rocToIso(raw: string): string {
  const s = raw.trim();
  if (!/^\d{7}$/.test(s)) return "";
  const year = Number(s.slice(0, 3)) + 1911;
  return `${year}-${s.slice(3, 5)}-${s.slice(5, 7)}`;
}

// "HH:MM" / "HH:MM:SS" -> minutes since midnight; -1 when
// unparsable. Time-of-day comparisons go through this instead of
// string comparison, which silently breaks if a source ever drops
// zero-padding (e.g. "9:05" vs "13:30").
export function tradeTimeMinutes(raw: string): number {
  const m = /^(\d{1,2}):(\d{2})/.exec(raw.trim());
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function parseNum(value: string | undefined | null): number | null {
  if (value == null) return null;
  const n = Number.parseFloat(String(value).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
}

type DownloadCacheRow = {
  key: string;
  dataset: string;
  payload: string;
  source: string;
  dataDate: string | null;
  fetchedAt: Date;
  expiresAt: Date | null;
};

export async function dlGet(key: string): Promise<DownloadCacheRow | null> {
  const ctx = storeCtx();
  if (!ctx) return null;
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.downloadCache)
      .where(eq(schema.downloadCache.key, key))
      .limit(1);
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

/** Store one download_cache row. ttlMs null = final, never refetch. */
export async function dlPut(
  key: string,
  dataset: string,
  payload: unknown,
  source: string,
  dataDate: string | null,
  ttlMs: number | null,
): Promise<void> {
  const ctx = storeCtx();
  if (!ctx) return;
  try {
    const db = ctx.db<typeof schema>();
    const now = new Date();
    const values = {
      key,
      dataset,
      payload: JSON.stringify(payload ?? null),
      source,
      dataDate,
      fetchedAt: now,
      expiresAt: ttlMs == null ? null : new Date(now.getTime() + ttlMs),
    };
    await db
      .insert(schema.downloadCache)
      .values(values)
      .onConflictDoUpdate({ target: schema.downloadCache.key, set: values });
  } catch {
    // Cache write failure must not fail the read that fetched the
    // data; the next read simply downloads again (old behaviour).
  }
}

export function dlIsFresh(row: DownloadCacheRow | null): boolean {
  if (!row) return false;
  return row.expiresAt == null || row.expiresAt.getTime() > Date.now();
}

export function dlParse<T>(row: DownloadCacheRow | null): T | null {
  if (!row) return null;
  try {
    return JSON.parse(row.payload) as T;
  } catch {
    return null;
  }
}

/** DB-backed download: serve the stored payload while fresh
 *  (expires_at in the future, or final); only when missing/stale
 *  run the fetcher once, store its result, and serve that. On a
 *  fetch failure with a stale stored copy, the stored copy is
 *  served (labelled by its fetchedAt via the return) instead of
 *  failing — callers that must surface errors check fromCache /
 *  fetchedAt. Without a stored copy the error propagates, exactly
 *  like the old direct fetch. */
export async function cachedDownload<T>(
  key: string,
  dataset: string,
  source: string,
  ttlMs: number | null,
  fetcher: () => Promise<T>,
  dataDateOf?: (value: T) => string | null,
): Promise<{ value: T; fromCache: boolean; fetchedAt: number }> {
  const row = await dlGet(key);
  if (dlIsFresh(row)) {
    const value = dlParse<T>(row);
    if (value != null && row) {
      return { value, fromCache: true, fetchedAt: row.fetchedAt.getTime() };
    }
  }
  try {
    const value = await fetcher();
    await dlPut(key, dataset, value, source, dataDateOf?.(value) ?? null, ttlMs);
    return { value, fromCache: false, fetchedAt: Date.now() };
  } catch (err) {
    const stale = dlParse<T>(row);
    if (stale != null && row) {
      return { value: stale, fromCache: true, fetchedAt: row.fetchedAt.getTime() };
    }
    throw err;
  }
}

/** Chunked upsert for the durable market stores. Rows are plain
 *  column objects; target is the table's unique key columns. */
export async function upsertChunked(
  table:
    | typeof schema.intradayPoints
    | typeof schema.openingBars
    | typeof schema.yahooDailyBars
    | typeof schema.yahooDividendEvents
    | typeof schema.taifexFuturesDaily
    | typeof schema.txNightSnapshots
    | typeof schema.liveOrderBooks
    | typeof schema.mopsAnnouncements,
  rows: Array<Record<string, unknown>>,
  target: unknown[],
  updateColumns: string[],
): Promise<void> {
  const ctx = storeCtx();
  if (!ctx || rows.length === 0) return;
  const db = ctx.db<typeof schema>();
  try {
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    const set: Record<string, unknown> = {};
    for (const col of updateColumns) {
      set[col] = sql.raw(`excluded.${camelToSnake(col)}`);
    }
    await db
      .insert(table as never)
      .values(chunk as never[])
      .onConflictDoUpdate({ target: target as never, set: set as never });
  }
  } catch {
    // Best-effort store (see dlPut): a failed cache write never
    // fails the read that fetched the data.
  }
}

function camelToSnake(name: string): string {
  return name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

// --- MOPS 重大訊息入庫 (2026-12-23) -------------------------------------
// The t187ap04_L feed carries only the latest day's announcements
// and used to be downloaded independently by five consumers
// (calendar 法說會， focus news, factor sentiment, holdings news,
// watchlist news) with nothing stored. Now one shared sync checks
// the feed at most every 10 minutes, inserts only announcements
// whose dedup key is missing into mops_announcements, and every
// consumer reads the accumulated local store — so the 45-day
// sentiment window and upcoming 法說會 announced days ago are real,
// and a feed outage serves the stored announcements instead of
// emptying the cards.

export type MopsAnnouncement = {
  code: string;
  name: string;
  date: string;
  time: string;
  subject: string;
  body: string;
  clause: string;
  factDate: string;
};

export const MOPS_FEED_CHECK_TTL_MS = 10 * 60 * 1000;
export const mopsSyncInflight: { current: Promise<{
  ok: boolean;
  inserted: number;
  downloaded: boolean;
}> | null } = { current: null };

// --- Intraday 分時入庫 (2026-12-23) -------------------------------------
// 1-minute series (focus stock Yahoo minutes, MIS TAIEX 分時， Yahoo
// ^TWII channel / war-room bars) accumulate in intraday_sessions +
// intraday_points. A final session is never refetched; a live
// session is served from the DB inside its 60-second freshness
// window and only the new tail minutes download (1-minute overlap
// for revision). On a source outage the stored session serves,
// labelled by its stored fetch time.

export type IntradayPointRow = {
  minute: number;
  price: number | null;
  volume: number | null;
  value: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
};

export type StoredIntradaySession = {
  date: string;
  prevClose: number | null;
  final: boolean;
  fetchedAt: number;
  points: IntradayPointRow[];
};

export async function storeIntradaySession(
  symbol: string,
  source: string,
  date: string,
  prevClose: number | null,
  final: boolean,
  points: IntradayPointRow[],
): Promise<void> {
  const ctx = storeCtx();
  if (!ctx || points.length === 0) return;
  try {
    const db = ctx.db<typeof schema>();
    const now = new Date();
    await db
      .insert(schema.intradaySessions)
      .values({
        symbol,
        source,
        date,
        prevClose,
        tz: "Asia/Taipei",
        final: final ? 1 : 0,
        fetchedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          schema.intradaySessions.symbol,
          schema.intradaySessions.source,
          schema.intradaySessions.date,
        ],
        set: {
          prevClose: prevClose ?? sql.raw("intraday_sessions.prev_close"),
          final: final ? 1 : sql.raw("intraday_sessions.final"),
          fetchedAt: now,
        },
      });
    await upsertChunked(
      schema.intradayPoints,
      points.map((pt) => ({
        symbol,
        source,
        date,
        minute: pt.minute,
        price: pt.price,
        volume: pt.volume,
        value: pt.value,
        open: pt.open,
        high: pt.high,
        low: pt.low,
        close: pt.close,
        fetchedAt: now,
      })),
      [
        schema.intradayPoints.symbol,
        schema.intradayPoints.source,
        schema.intradayPoints.date,
        schema.intradayPoints.minute,
      ],
      ["price", "volume", "value", "open", "high", "low", "close", "fetchedAt"],
    );
  } catch {
    // Best-effort store; the fetched points still serve this read.
  }
}

export async function loadIntradaySession(
  symbol: string,
  source: string,
  date: string,
): Promise<StoredIntradaySession | null> {
  const ctx = storeCtx();
  if (!ctx) return null;
  try {
    const db = ctx.db<typeof schema>();
    const sessions = await db
      .select()
      .from(schema.intradaySessions)
      .where(
        and(
          eq(schema.intradaySessions.symbol, symbol),
          eq(schema.intradaySessions.source, source),
          eq(schema.intradaySessions.date, date),
        ),
      )
      .limit(1);
    const session = sessions[0];
    if (!session) return null;
    const rows = await db
      .select()
      .from(schema.intradayPoints)
      .where(
        and(
          eq(schema.intradayPoints.symbol, symbol),
          eq(schema.intradayPoints.source, source),
          eq(schema.intradayPoints.date, date),
        ),
      )
      .orderBy(asc(schema.intradayPoints.minute));
    if (rows.length === 0) return null;
    return {
      date,
      prevClose: session.prevClose,
      final: session.final === 1,
      fetchedAt: session.fetchedAt.getTime(),
      points: rows.map((r) => ({
        minute: r.minute,
        price: r.price,
        volume: r.volume,
        value: r.value,
        open: r.open,
        high: r.high,
        low: r.low,
        close: r.close,
      })),
    };
  } catch {
    return null;
  }
}

/** Newest stored session date for symbol+source, or null. */
export async function latestIntradaySessionDate(
  symbol: string,
  source: string,
): Promise<string | null> {
  const ctx = storeCtx();
  if (!ctx) return null;
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select({ date: schema.intradaySessions.date })
      .from(schema.intradaySessions)
      .where(
        and(
          eq(schema.intradaySessions.symbol, symbol),
          eq(schema.intradaySessions.source, source),
        ),
      )
      .orderBy(desc(schema.intradaySessions.date))
      .limit(1);
    return rows[0]?.date ?? null;
  } catch {
    return null;
  }
}

/** Epoch seconds for a Taipei date + minute-of-day (no DST). */
export function taipeiEpochSec(date: string, minute: number): number {
  return Math.floor(Date.parse(`${date}T00:00:00+08:00`) / 1000) + minute * 60;
}

// ---------------------------------------------------------------------------
// TX night session （盤後） resolution — fixed 2026-12-16 after the
// morning panel / pre-open card showed a stale, mispaired night
// quote (36,630 "+1.80%" on 2026-12-16; the real latest night close
// was 35,788, -0.54%).
//
// Two facts drive this layer:
// 1. DailyMarketReportFut report date D carries the day session of
//    D plus the night session that ENDED on D 05:00 (started the
//    previous trading day 15:00). The newest night session (ended
//    this morning 05:00) only enters the report after today's day
//    close, so a morning read of the report alone is one night
//    session behind. The live 盤後 quote therefore comes from the
//    TAIFEX MIS quote list (MarketType "1" = 盤後； verified
//    2026-12-16 08:41 Taipei: TXFL6-M last 35,788, ref 35,984,
//    diff -196 / -0.54%, CDate 20261215 = session start date,
//    CTime 045959). The daily report stays the fallback, and a
//    fallback night that is no longer the latest session is
//    flagged stale instead of being passed off as current.
// 2. Yahoo Taiwan （台指期近一 WTX&) carries the same night
//    session in real time (user-approved 2026-12-22 after the
//    TAIFEX MIS host answered 429 to cloud IPs and
//    DailyMarketReportFut lagged two night sessions in the
//    evening; verified 2026-12-22 23:02 Taipei: WTX& 38,282 vs
//    previousClose 38,926). It is now the primary live night
//    source, TAIFEX MIS the backup, and the daily report's 盤後
//    row the settled comparison / last fallback. WTX& is a
//    continuous front-month quote (day + night), so a quote
//    stamped inside day-session hours is never presented as a
//    night quote — see fetchTxNightYahoo.
// 3. A night session's change is vs the PREVIOUS trading day's
//    day-session settlement (the settlement in force when the
//    night session opened) — never vs the same report's day
//    settlement. The report's 盤後 row already carries that
//    pairing in its own Change / % fields (2026-12-15 report:
//    night last 36,630, Change -474, -1.28% vs the 2026-12-14
//    settlement 37,104), and the MIS row carries it as
//    CLastPrice vs CRefPrice. Both are used as-is; when neither
//    pairing is available the change stays null with the reason
//    stated, never recomputed against a wrong base.
// ---------------------------------------------------------------------------

export const TAIFEX_MIS_QUOTE_URL =
  "https://mis.taifex.com.tw/futures/api/getQuoteList";

export type TxNightSession = {
  // Calendar date the session opened (15:00); it ends the next
  // calendar day 05:00 (Friday night ends Saturday 05:00).
  startDate: string;
  endDate: string;
  // "12/15 15:00–12/16 05:00 夜盤" — the actual trading interval,
  // never just the report attribution date.
  label: string;
  month: string;
  open: number | null;
  high: number | null;
  low: number | null;
  last: number;
  volume: number | null;
  // Previous trading day's day-session settlement (the base).
  base: number | null;
  // Where base came from and its cross-check state vs the
  // official TAIFEX day-session settlement (P1 昨收交叉校驗）:
  // baseCheckNote is set when the official settlement is not yet
  // published (un-cross-checked) or disagrees (change nulled,
  // 不判讀）; null when they agree or the base is official itself.
  baseSource: string | null;
  baseCheckNote: string | null;
  change: number | null;
  // Unrounded percent vs base; callers round at their own layer.
  changePct: number | null;
  source: string;
  // Taipei quote timestamp "12/22 23:03:00" for live sources
  // (Yahoo regularMarketTime / TAIFEX MIS CTime); null for the
  // settled daily-report row, whose label already dates it.
  quoteTime: string | null;
  // Why a fallback source is in use (the preferred source's
  // failure, stated plainly); null when the primary source
  // served the quote.
  fallbackNote: string | null;
  // True when a newer night session has started/completed since
  // this one and this quote is not it (report not yet updated and
  // the live quote unavailable).
  stale: boolean;
  ongoing: boolean;
  freshnessNote: string;
};

export function mdLabel(iso: string): string {
  const [, m = "", d = ""] = iso.split("-");
  return `${Number(m)}/${Number(d)}`;
}

// Live night-session quote, Yahoo Taiwan first (user-approved
// 2026-12-22), TAIFEX MIS backup. Each leg reports its failure
// reason so the page can state why a fallback is in use instead
// of silently swapping sources. Cached 30 s (10 s on failure)
// with in-flight dedupe: the war-room load reads the night leg
// through several paths at once.
export type TxNightLiveResult = {
  session: TxNightSession | null;
  // Failure reasons of the legs that did not serve the quote,
  // in priority order; empty when Yahoo served it.
  failures: string[];
};

export const txNightLiveCache: { current: { at: number; value: TxNightLiveResult } | null } = { current: null };
export const txNightLiveInFlight: { current: Promise<TxNightLiveResult> | null } = { current: null };

// Yahoo Taiwan 台指期近一 (WTX&) tick chart — unofficial endpoint
// behind tw.stock.yahoo.com/quote/WTX& (matrix parameters with
// semicolons; the ?symbols= form returns an empty body, verified
// 2026-12-22). The payload is a 1-minute series spanning the
// night session AND the next day session, with future minutes
// present as null closes, so the price is the last non-null
// close and the quote time is meta.regularMarketTime — never
// the timestamp array's tail. previousClose / chartPreviousClose
// is the previous trading day's day-session settlement the
// night change pairs against (verified 2026-12-22 23:03 Taipei:
// last 38,283, previousClose 38,926, -1.65%). WTX& is a
// continuous front-month quote: a regularMarketTime inside
// day-session hours (after 05:00, before 15:00) is a day quote,
// not a night quote, and is rejected here so the MIS/report
// night leg serves the last completed night instead; exactly
// 05:00:00 is the night session's closing tick and stays a
// night quote (see the window check below). Over a holiday
// stretch Yahoo stamps the live session a whole number of days
// in the future (next-trading-day attribution); that shift is
// normalized against quote.refreshedTs below, never guessed.
// The payload carries no contract month, so month stays "" and
// callers label it 近一 rather than guessing the month.
export const YAHOO_WTX_URL =
  'https://tw.stock.yahoo.com/_td-stock/api/resource/FinanceChartService.ApacLibraCharts;symbols=["WTX%26"];type=tick';

// The newest night session available: the live quote (Yahoo
// Taiwan primary, TAIFEX MIS backup) when it is the same session
// as (or newer than) the report's 盤後 row, otherwise the report
// row — the settled comparison, flagged stale by
// makeTxNightSession when a newer session exists but no live
// source has it, with the live legs' failure reasons attached
// so the page states why the settled row is showing.
export function resolveTxNight(
  report: TxNightSession | null,
  live: TxNightSession | null,
  failures: string[] = [],
): TxNightSession | null {
  if (live && (!report || live.startDate >= report.startDate)) return live;
  if (report && failures.length > 0) {
    return {
      ...report,
      fallbackNote: `即時夜盤未取得（${failures.join("；")}），改用期交所 DailyMarketReportFut 已結算盤後列`,
    };
  }
  return report;
}

// --- TAIFEX 日夜盤入庫 (2026-12-23) -------------------------------------
// DailyMarketReportFut rows for TX/CDF accumulate in
// taifex_futures_daily (a stored report date is final, never
// refetched); consumers share the newest stored report and the
// file downloads only when a newer report is due (30-minute check
// while waiting, final until the next session once today's report
// is stored). Live night quotes dedupe into tx_night_snapshots and
// the latest serves from download_cache inside the 30 s window.

export type TaifexReportRow = Record<string, string>;

async function loadStoredTaifexReport(): Promise<{
  reportDate: string;
  rows: TaifexReportRow[];
} | null> {
  const ctx = storeCtx();
  if (!ctx) return null;
  try {
    const db = ctx.db<typeof schema>();
    const latest = await db
      .select({ reportDate: schema.taifexFuturesDaily.reportDate })
      .from(schema.taifexFuturesDaily)
      .orderBy(desc(schema.taifexFuturesDaily.reportDate))
      .limit(1);
    const reportDate = latest[0]?.reportDate;
    if (!reportDate) return null;
    const rows = await db
      .select()
      .from(schema.taifexFuturesDaily)
      .where(eq(schema.taifexFuturesDaily.reportDate, reportDate));
    const num = (v: number | null) => (v == null ? "" : String(v));
    return {
      reportDate,
      rows: rows.map((r) => ({
        Date: r.reportDate.replace(/-/g, ""),
        Contract: r.contract,
        "ContractMonth(Week)": r.contractMonth,
        TradingSession: r.session,
        Open: num(r.open),
        High: num(r.high),
        Low: num(r.low),
        Last: num(r.last),
        Change: num(r.change),
        "%": num(r.changePct),
        Volume: num(r.volume),
        SettlementPrice: num(r.settle),
        OpenInterest: num(r.openInterest),
      })),
    };
  } catch {
    return null;
  }
}

/** Newest TAIFEX daily report rows (TX/CDF), downloading only when
 *  a newer report may exist. Throws only when nothing is stored
 *  and the download fails (the old direct-fetch contract). */
export async function loadTaifexReportRows(): Promise<TaifexReportRow[]> {
  const marker = await dlGet("taifex-report:checked");
  const stored = await loadStoredTaifexReport();
  if (stored && dlIsFresh(marker)) return stored.rows;
  try {
    const rows = (await fetchJson(TAIFEX_FUT_URL, 30000)) as Array<
      Record<string, string>
    >;
    const now = new Date();
    const inserts: Array<Record<string, unknown>> = [];
    let reportDate = "";
    for (const r of rows) {
      if (r.Contract !== "TX" && r.Contract !== "CDF") continue;
      const raw = r.Date ?? "";
      const iso =
        raw.length === 8
          ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
          : "";
      if (!iso) continue;
      if (iso > reportDate) reportDate = iso;
      inserts.push({
        reportDate: iso,
        contract: r.Contract,
        contractMonth: r["ContractMonth(Week)"] ?? "",
        session: r.TradingSession ?? "",
        open: parseNum(r.Open),
        high: parseNum(r.High),
        low: parseNum(r.Low),
        last: parseNum(r.Last),
        change: parseNum(r.Change),
        changePct: parseNum(r["%"]),
        volume: parseNum(r.Volume),
        settle: parseNum(r.SettlementPrice),
        openInterest: parseNum(r.OpenInterest),
        fetchedAt: now,
      });
    }
    await upsertChunked(
      schema.taifexFuturesDaily,
      inserts,
      [
        schema.taifexFuturesDaily.reportDate,
        schema.taifexFuturesDaily.contract,
        schema.taifexFuturesDaily.contractMonth,
        schema.taifexFuturesDaily.session,
      ],
      [
        "open",
        "high",
        "low",
        "last",
        "change",
        "changePct",
        "volume",
        "settle",
        "openInterest",
        "fetchedAt",
      ],
    );
    const today = taipeiNowParts().today;
    await dlPut(
      "taifex-report:checked",
      "taifex_futures_daily",
      { reportDate, rows: inserts.length },
      "期交所 DailyMarketReportFut",
      reportDate || null,
      // Today's report stored = final until tomorrow's session;
      // otherwise recheck for the new report — every 5 minutes
      // after the day close (the report publishes in the
      // evening; a 30-minute window left the war-room day leg
      // reading as old data, 2026-12-24), 30 minutes otherwise.
      reportDate >= today
        ? 12 * 60 * 60 * 1000
        : taipeiNowParts().minutes >= 13 * 60 + 45
          ? 5 * 60 * 1000
          : 30 * 60 * 1000,
    );
    const merged = await loadStoredTaifexReport();
    return merged?.rows ?? rows;
  } catch (err) {
    if (stored) return stored.rows;
    throw err;
  }
}

/** Persist one live night quote (deduped snapshot row + latest
 *  payload for the 30 s DB serve). */
export async function storeTxNightSnapshot(session: TxNightSession): Promise<void> {
  await upsertChunked(
    schema.txNightSnapshots,
    [
      {
        sessionStartDate: session.startDate,
        source: session.source,
        quoteTime: session.quoteTime ?? "",
        last: session.last,
        change: session.change,
        changePct: session.changePct,
        contractMonth: session.month,
        prevSettle: session.base,
        fetchedAt: new Date(),
      },
    ],
    [
      schema.txNightSnapshots.sessionStartDate,
      schema.txNightSnapshots.source,
      schema.txNightSnapshots.quoteTime,
    ],
    ["last", "change", "changePct", "contractMonth", "prevSettle", "fetchedAt"],
  );
  await dlPut(
    "tx-night:latest",
    "tx_night_snapshots",
    session,
    session.source,
    session.startDate,
    30 * 1000,
  );
}

// ---------------------------------------------------------------------------
// 台股資料來源分流層 (Taiwan data-source routing layer, added
// 2026-12-12 — user data-source policy: 台股資料證交所有就優先用
// 證交所（MIS 即時／盤後官方報表），沒有或抓不到才自動切 Yahoo
// Finance 備援；每筆資料註明來源與時間戳，抓取失敗自動切備援並
// 註明。美股不走分流層，仍走 Yahoo。)
//
// Every Taiwan fetch path that has a source choice goes through
// routeTwData instead of hand-rolling its own try/fallback:
//   - fetchTwYearBarsRouted (daily OHLCV: TWSE STOCK_DAY primary
//     for listed names, Yahoo fallback via fetchYahooTwBars;
//     TPEx names route straight to Yahoo with the reason
//     recorded — no public per-stock OHLC source, and TPEx
//     post-close reports may block cloud hosts)
//   - loadFocusIntraday （分時圖＋成交明細分鐘版： Yahoo 1-minute
//     via fetchYahooTwMinutes is the routed primary by policy
//     exception — TWSE's public intraday chart is 5-minute bars
//     only; minute shape stays separate from the daily helper)
//   - the five-level order book (TWSE MIS primary, no Yahoo
//     equivalent exists, so no fallback — failure surfaces)
// Legacy official-only paths with no Yahoo alternative to route
// to （即時報價 MIS、全市場收盤／板塊 MI_INDEX＋櫃買、法人 T86／
// 三大法人、融資、除權息 TWT48U、法說／公告 MOPS、深入區 K 線
// STOCK_DAY、因子與 52 週高低 STOCK_DAY、大盤 MI_5MINS／FMTQIK、
// 週期望值 scanStockDays) were already TWSE/TPEx-first by
// construction and keep their existing shared fetchers; the
// seasonality stock monthly adjclose and index-monthly Yahoo
// gap-fill stay Yahoo by the same policy （還原股價與長歷史日線
// 證交所無公開來源）, labeled where shown.
// ---------------------------------------------------------------------------

type TwSource = "twse" | "tpex" | "yahoo";

export const TW_SOURCE_LABEL: Record<TwSource, string> = {
  twse: "證交所",
  tpex: "櫃買中心",
  yahoo: "Yahoo Finance",
};

export type RoutedTwData<T> = {
  value: T;
  source: TwSource;
  sourceLabel: string;
  // When the winning fetch completed (ISO instant).
  fetchedAt: string;
  // True when the primary source failed/was unavailable and the
  // fallback served the data — the UI discloses the switch.
  fellBack: boolean;
  // Why the fallback was used (primary error or unavailability
  // reason); null when the primary served.
  fallbackReason: string | null;
};

type TwRouteLeg<T> = {
  source: TwSource;
  // Human-readable leg name for the fallback reason, e.g.
  // "證交所 STOCK_DAY".
  label: string;
  run: () => Promise<T>;
};

/** Route one Taiwan data fetch: try the primary leg; on throw or
 *  an `accept` rejection, run the fallback leg (when given) and
 *  report the switch. With no fallback the primary error
 *  propagates. `unavailableReason` short-circuits straight to the
 *  fallback when the primary source does not exist for this
 *  symbol at all （上櫃個股 OHLC), recording the reason instead of
 *  pretending a fetch was attempted. */
export async function routeTwData<T>(opts: {
  primary: TwRouteLeg<T>;
  fallback?: TwRouteLeg<T>;
  accept?: (value: T) => boolean;
  unavailableReason?: string;
}): Promise<RoutedTwData<T>> {
  const done = (
    value: T,
    leg: TwRouteLeg<T>,
    fellBack: boolean,
    fallbackReason: string | null,
  ): RoutedTwData<T> => ({
    value,
    source: leg.source,
    sourceLabel: TW_SOURCE_LABEL[leg.source],
    fetchedAt: new Date().toISOString(),
    fellBack,
    fallbackReason,
  });
  let reason: string | null = opts.unavailableReason ?? null;
  if (reason == null) {
    try {
      const value = await opts.primary.run();
      if (!opts.accept || opts.accept(value)) {
        return done(value, opts.primary, false, null);
      }
      reason = `${opts.primary.label}回傳資料不足`;
    } catch (err) {
      reason = `${opts.primary.label}抓取失敗（${err instanceof Error ? err.message : String(err)}）`;
    }
  }
  if (!opts.fallback) {
    throw new Error(reason ?? `${opts.primary.label}無法取得資料`);
  }
  const value = await opts.fallback.run();
  return done(value, opts.fallback, true, reason);
}

// ---------------------------------------------------------------------------
// Output schemas
// ---------------------------------------------------------------------------

export const portfolioTradeOut = z.object({
  id: z.number(),
  date: z.string(),
  symbol: z.string(),
  name: z.string(),
  side: z.enum(["buy", "sell"]),
  shares: z.number(),
  price: z.number(),
  amount: z.number(),
  mantra: z.string(),
  note: z.string().nullable(),
  cashAfter: z.number(),
  realizedPnl: z.number().nullable(),
});

export const quoteOut = z.object({
  symbol: z.string(),
  name: z.string(),
  tradeDate: z.string(),
  tradeTime: z.string(),
  open: z.number().nullable(),
  high: z.number().nullable(),
  low: z.number().nullable(),
  latest: z.number().nullable(),
  prevClose: z.number().nullable(),
  change: z.number().nullable(),
  changePct: z.number().nullable(),
  // Source that served this row (2026-12-23 freshness gate):
  // "twse_mis" primary, "yahoo" fallback. sourceLabel is the
  // display wording （證交所 MIS / Yahoo Finance）.
  source: z.enum(["twse_mis", "yahoo"]),
  sourceLabel: z.string(),
  fetchedAt: z.string(),
});

// The quote pipeline's health verdict, shared by the ledger, the
// refresh response and getDataStatus: which source the displayed
// quotes came from, their exchange trade date/time, whether they
// are stale for the current session state (and why), and the
// refresh memory (last success, consecutive failures). Stale is
// re-judged against the Taipei clock on every read — a quote that
// was fresh at 09:05 is stale at 12:10 if no refresh landed since.
export const quoteHealthOut = z.object({
  source: z.enum(["twse_mis", "yahoo"]).nullable(),
  sourceLabel: z.string(),
  tradeDate: z.string().nullable(),
  tradeTime: z.string().nullable(),
  fetchedAt: z.string().nullable(),
  stale: z.boolean(),
  staleReason: z.string().nullable(),
  sessionState: z.enum([
    "intraday",
    "pre_open",
    "post_close",
    "non_trading_day",
  ]),
  sessionLabel: z.string(),
  lagMinutes: z.number().nullable(),
  consecutiveFailures: z.number(),
  lastFailureReason: z.string().nullable(),
  lastAttemptAt: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  lastSuccessSource: z.enum(["twse_mis", "yahoo"]).nullable(),
  lastSuccessSourceLabel: z.string().nullable(),
});

export const positionOut = z.object({
  symbol: z.string(),
  name: z.string(),
  shares: z.number(),
  avgCost: z.number(),
  latestPrice: z.number().nullable(),
  // Unified missing-quote semantics (engine.valuePositions):
  // null = 不可得， never cost-as-value with zero P&L.
  marketValue: z.number().nullable(),
  unrealizedPnl: z.number().nullable(),
  unrealizedPct: z.number().nullable(),
});

// One closed generation of the 口訣策略 paper account, frozen at
// its restart: opening / final totals, final positions, the era's
// full trade list and its equity curve. Null while era 1 is live.
export const mantraArchiveOut = z.object({
  era: z.number(),
  startDate: z.string(),
  endDate: z.string(),
  startingCash: z.number(),
  openingTotal: z.number(),
  finalCash: z.number(),
  finalPositionsValue: z.number(),
  finalTotalAssets: z.number(),
  returnPct: z.number().nullable(),
  maxDrawdownPct: z.number().nullable(),
  positions: z.array(
    z.object({
      symbol: z.string(),
      name: z.string(),
      shares: z.number(),
      avgCost: z.number(),
    }),
  ),
  trades: z.array(portfolioTradeOut),
  curve: z.array(z.object({ date: z.string(), total: z.number() })),
});

export const portfolioOut = z.object({
  startingCash: z.number(),
  cash: z.number(),
  // Unified missing-quote semantics (P1, engine.valuePositions —
  // same as the sim accounts and real holdings): totals are null
  // （不可得） while any held position has no usable quote (no
  // quote, null latest, or tradeDate older than the freshest
  // quote's); quotedPositionsValue is the quoted subset's partial
  // sum for disclosure, never presented as the total.
  positionsValue: z.number().nullable(),
  quotedPositionsValue: z.number(),
  totalAssets: z.number().nullable(),
  unrealizedPnl: z.number().nullable(),
  realizedPnl: z.number(),
  positions: z.array(positionOut),
  // staleSymbols = held positions with no usable quote (same
  // semantics as valueSimPositions); quotedCount counts the rest.
  staleSymbols: z.array(z.string()),
  quotedCount: z.number(),
  // Only the CURRENT era's trades (older eras are the archive).
  trades: z.array(portfolioTradeOut),
  // Account generation: 1 = the current account (opened
  // 2026-12-09, NT$1,000,000 cash, zero shares); higher numbers
  // are later manual restarts. openDate / openingTotal describe
  // the current era's opening.
  era: z.number(),
  openDate: z.string(),
  openingTotal: z.number(),
  archive: mantraArchiveOut.nullable(),
});

export const mantraStatOut = z.object({
  mantra: z.string(),
  appear: z.number(),
  right: z.number(),
  wrong: z.number(),
  unclear: z.number(),
  days: z.array(
    z.object({
      date: z.string(),
      outcome: z.enum(["right", "wrong", "unclear"]),
    }),
  ),
});

const moverOut = z.object({
  code: z.string(),
  name: z.string(),
  close: z.number(),
  change: z.number(),
  changePct: z.number(),
});

export const marketOut = z.object({
  tradeDate: z.string(),
  fetchedAt: z.string(),
  // Whole-market breadth + turnover aggregates computed from the same
  // STOCK_DAY_ALL / TPEx payloads (drives the Today page's live tiles:
  // 成交值、漲跌家數 — no fixed snapshot constants). Nullable: a
  // snapshot written before these aggregates existed reports null
  // (UI shows 待更新) rather than a fabricated 0.
  breadth: z.object({
    listedUp: z.number().nullable(),
    listedDown: z.number().nullable(),
    listedFlat: z.number().nullable(),
    otcUp: z.number().nullable(),
    otcDown: z.number().nullable(),
    otcFlat: z.number().nullable(),
    listedValueYi: z.number().nullable(),
    otcValueYi: z.number().nullable(),
  }),
  sectors: z.array(
    z.object({
      name: z.string(),
      close: z.number().nullable(),
      changePct: z.number().nullable(),
    }),
  ),
  listed: z.object({
    count: z.number(),
    up: z.array(moverOut),
    down: z.array(moverOut),
    volumeTop: z.array(moverOut),
    valueTop: z.array(moverOut),
  }),
  otc: z.object({
    count: z.number(),
    up: z.array(moverOut),
    down: z.array(moverOut),
    volumeTop: z.array(moverOut),
    valueTop: z.array(moverOut),
  }),
});
type QuoteRow = typeof schema.quoteSnapshots.$inferSelect;
type PortfolioTradeRow = typeof schema.portfolioTrades.$inferSelect;
export type MarketPayload = z.infer<typeof marketOut>;

// ---------------------------------------------------------------------------
// Loaders
// ---------------------------------------------------------------------------

function toQuoteOut(row: QuoteRow): z.infer<typeof quoteOut> {
  const change =
    row.latest != null && row.prevClose != null
      ? Math.round((row.latest - row.prevClose) * 100) / 100
      : null;
  const changePct =
    change != null && row.prevClose
      ? Math.round((change / row.prevClose) * 10000) / 100
      : null;
  return {
    symbol: row.symbol,
    name: row.name,
    tradeDate: row.tradeDate,
    tradeTime: row.tradeTime,
    open: row.open,
    high: row.high,
    low: row.low,
    latest: row.latest,
    prevClose: row.prevClose,
    change,
    changePct,
    source: row.source,
    sourceLabel: row.source === "yahoo" ? "Yahoo Finance" : "證交所 MIS",
    fetchedAt: row.fetchedAt.toISOString(),
  };
}

export function toPortfolioTradeOut(
  row: PortfolioTradeRow,
): z.infer<typeof portfolioTradeOut> {
  return {
    id: row.id,
    date: row.date,
    symbol: row.symbol,
    name: row.name,
    side: row.side,
    shares: row.shares,
    price: row.price,
    amount: row.amount,
    mantra: row.mantra,
    note: row.note,
    cashAfter: row.cashAfter,
    realizedPnl: row.realizedPnl,
  };
}

export async function ensurePortfolioState(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.portfolioState)
    .where(eq(schema.portfolioState.id, 1))
    .limit(1);
  const existing = rows[0];
  if (existing) return existing;
  const inserted = await db
    .insert(schema.portfolioState)
    .values({ id: 1, cash: STARTING_CASH, startingCash: STARTING_CASH })
    .onConflictDoNothing()
    .returning();
  const row = inserted[0];
  if (row) return row;
  // A concurrent first call inserted id: 1 between our select and insert;
  // onConflictDoNothing turned that race into an empty result, so re-read.
  const reread = await db
    .select()
    .from(schema.portfolioState)
    .where(eq(schema.portfolioState.id, 1))
    .limit(1);
  const concurrent = reread[0];
  if (!concurrent) throw new Error("portfolio state insert returned no rows");
  return concurrent;
}

export async function latestQuoteBySymbol(
  ctx: Ctx,
): Promise<Map<string, z.infer<typeof quoteOut>>> {
  const db = ctx.db<typeof schema>();
  const symbols = [...WATCHLIST_SYMBOLS, "t00", "o00"];
  // One query for every symbol (refactor 2026-12-15: this used to
  // run two sequential queries per symbol — 70 round trips for the
  // 33 watchlist names + t00/o00). The two MAX(id) subqueries pick,
  // per symbol, the newest row overall and the newest row whose
  // latest is non-null; at most two candidate rows per symbol come
  // back and the merge below happens in app code. The quote itself
  // comes from the newest priced row (MIS occasionally returns an
  // empty z/pz for a symbol, and a null-latest row must never
  // shadow the last real price); prevClose may come from the
  // newest row overall ONLY within the same tradeDate — merging a
  // newer session's prevClose/tradeDate onto an older session's
  // price fabricates a hybrid quote whose change is measured
  // against the wrong baseline （昨收基準校驗， 2026-12-23). A
  // symbol with no priced row at all is omitted.
  const newestIds = db
    .select({ id: sql<number>`max(${schema.quoteSnapshots.id})` })
    .from(schema.quoteSnapshots)
    .where(inArray(schema.quoteSnapshots.symbol, symbols))
    .groupBy(schema.quoteSnapshots.symbol);
  const pricedIds = db
    .select({ id: sql<number>`max(${schema.quoteSnapshots.id})` })
    .from(schema.quoteSnapshots)
    .where(
      and(
        inArray(schema.quoteSnapshots.symbol, symbols),
        isNotNull(schema.quoteSnapshots.latest),
      ),
    )
    .groupBy(schema.quoteSnapshots.symbol);
  const rows = await db
    .select()
    .from(schema.quoteSnapshots)
    .where(
      and(
        inArray(schema.quoteSnapshots.symbol, symbols),
        or(
          inArray(schema.quoteSnapshots.id, newestIds),
          inArray(schema.quoteSnapshots.id, pricedIds),
        ),
      ),
    );
  const newestBySymbol = new Map<string, QuoteRow>();
  const pricedBySymbol = new Map<string, QuoteRow>();
  for (const row of rows) {
    const newest = newestBySymbol.get(row.symbol);
    if (!newest || row.id > newest.id) newestBySymbol.set(row.symbol, row);
    if (row.latest != null) {
      const priced = pricedBySymbol.get(row.symbol);
      if (!priced || row.id > priced.id) pricedBySymbol.set(row.symbol, row);
    }
  }
  const map = new Map<string, z.infer<typeof quoteOut>>();
  for (const symbol of symbols) {
    const priced = pricedBySymbol.get(symbol);
    if (!priced) continue;
    const newest = newestBySymbol.get(symbol);
    const merged: QuoteRow =
      newest &&
      newest.id !== priced.id &&
      newest.tradeDate === priced.tradeDate
        ? {
            ...priced,
            prevClose: newest.prevClose ?? priced.prevClose,
          }
        : priced;
    map.set(symbol, toQuoteOut(merged));
  }
  return map;
}

export async function loadMantraStats(
  ctx: Ctx,
): Promise<z.infer<typeof mantraStatOut>[]> {
  const db = ctx.db<typeof schema>();
  // Win rates describe the CURRENT account generation only: other
  // eras' stats stay in the table (and in the day history) but must
  // not leak into the live era's numbers.
  const state = await ensurePortfolioState(ctx);
  const rows = await db
    .select()
    .from(schema.mantraStats)
    .where(eq(schema.mantraStats.era, state.era))
    .orderBy(asc(schema.mantraStats.date));
  const byMantra = new Map<string, z.infer<typeof mantraStatOut>>();
  for (const r of rows) {
    let entry = byMantra.get(r.mantra);
    if (!entry) {
      entry = {
        mantra: r.mantra,
        appear: 0,
        right: 0,
        wrong: 0,
        unclear: 0,
        days: [],
      };
      byMantra.set(r.mantra, entry);
    }
    entry.appear += 1;
    entry[r.outcome] += 1;
    entry.days.push({ date: r.date, outcome: r.outcome });
  }
  return [...byMantra.values()].sort((a, b) =>
    a.mantra.localeCompare(b.mantra),
  );
}

export async function loadMarket(ctx: Ctx): Promise<MarketPayload | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.marketSnapshots)
    .orderBy(desc(schema.marketSnapshots.id))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.payload) as MarketPayload;
    // Snapshots written before the breadth aggregates existed: report
    // null (待更新) rather than 0 — 0 up / 0 down would be a false
    // statistic. The next refreshMarketData rewrites the payload with
    // real aggregates.
    const breadth = parsed.breadth ?? {
      listedUp: null,
      listedDown: null,
      listedFlat: null,
      otcUp: null,
      otcDown: null,
      otcFlat: null,
      listedValueYi: null,
      otcValueYi: null,
    };
    return { ...parsed, breadth, fetchedAt: row.fetchedAt.toISOString() };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Quote refresh (TWSE MIS)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Local-reuse policy (user request 2026-12-04: 「數據如果已經有了，例如
// 13:30 已收盤，是否大部分資料不需要真的再抓一次？沿用現有本地的就
// 好」). Closing data for a completed session never changes, so once
// the stored rows already hold the latest completed session, the
// refresh actions return them instead of refetching the identical
// payload from the exchanges. Every caller that genuinely needs a
// fresh fetch (the manual 更新行情 button, the daily warm) passes
// force. Intraday refreshes are untouched: while a session is live,
// nothing here ever skips.
// ---------------------------------------------------------------------------

export function taipeiNowParts(): {
  today: string;
  minutes: number;
  dow: number;
  nowMs: number;
} {
  const nowMs = Date.now();
  const d = new Date(nowMs + 8 * 60 * 60 * 1000);
  return {
    today: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`,
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
    dow: d.getUTCDay(),
    nowMs,
  };
}

type StoredIndexQuote = {
  tradeDate: string;
  tradeTime: string;
  fetchedAt: Date;
};

// The newest priced t00 (TAIEX) quote row — the yardstick for which
// session the stored data currently describes.
export async function latestIndexQuoteRow(
  ctx: Ctx,
): Promise<StoredIndexQuote | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.quoteSnapshots)
    .where(
      and(
        eq(schema.quoteSnapshots.symbol, "t00"),
        isNotNull(schema.quoteSnapshots.latest),
      ),
    )
    .orderBy(desc(schema.quoteSnapshots.id))
    .limit(1);
  const r = rows[0];
  return r
    ? { tradeDate: r.tradeDate, tradeTime: r.tradeTime, fetchedAt: r.fetchedAt }
    : null;
}

// The newest session whose closing data can no longer change, as far
// as the stored quotes can tell: the quote's own session when it is
// already past, or today once its 13:30 close is stored. Null while
// today's session is still live (or before any quote exists).
export function latestCompletedSession(
  q: StoredIndexQuote | null,
  now: { today: string },
): string | null {
  if (!q || !q.tradeDate) return null;
  if (q.tradeDate < now.today) return q.tradeDate;
  if (q.tradeDate === now.today && tradeTimeMinutes(q.tradeTime) >= 13 * 60 + 30)
    return q.tradeDate;
  return null;
}

// True when the stored quotes already hold a FINAL close (tradeTime
// at/after 13:30) AND no newer session's close can exist yet:
//  - session date is today → today's close is stored, done.
//  - session date is past, and today is a weekend / pre-open → MIS
//    would serve the same closes.
//  - session date is past on a weekday during 09:00–13:35 → a newer
//    session is live; NOT final-current, must fetch.
//  - session date is past on a weekday after 13:35 → today's close
//    may not have been fetched yet; skip only when a fetch already
//    ran at/after today's 13:35 and still found this session (an
//    exchange holiday, where MIS keeps serving the previous close).
export function quotesAreFinalAndCurrent(
  q: StoredIndexQuote | null,
  now: { today: string; minutes: number; dow: number },
): boolean {
  if (!q || !q.tradeDate || tradeTimeMinutes(q.tradeTime) < 13 * 60 + 30)
    return false;
  if (q.tradeDate === now.today) return true;
  if (q.tradeDate > now.today) return false;
  const weekday = now.dow >= 1 && now.dow <= 5;
  if (!weekday) return true;
  if (now.minutes < 9 * 60) return true;
  if (now.minutes < 13 * 60 + 35) return false;
  const closeAttemptAt = new Date(`${now.today}T13:35:00+08:00`).getTime();
  return q.fetchedAt.getTime() >= closeAttemptAt;
}

export function parseTwsePrice(value: string | undefined): number | null {
  if (!value) return null;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// quote_snapshots cleanup (refactor 2026-12-15). Every successful
// refresh appends one row per symbol and nothing ever deleted, so
// the table grew without bound. Chosen over converting
// doRefreshQuote to an upsert on (symbol, tradeDate): that needs a
// unique key plus a dedupe migration that must arbitrate
// null-latest vs priced rows for the same day, and it changes the
// write path's fetchedAt/history semantics. Pruning is smaller and
// touches no reader's numbers — the keep-set is exactly what the
// readers use:
//   - the newest priced row per (symbol, tradeDate) is that day's
//     final recorded close (loadHoldingsValueHistory's per-day
//     value), kept for every day, however old;
//   - the newest row per symbol overall (latestQuoteBySymbol's
//     prevClose/tradeDate source; the newest priced row is also
//     its day's max-priced row, so it is kept by the rule above).
// Everything else with a tradeDate more than 14 days before Taipei
// today — superseded intraday snapshots and stale null-latest
// rows — is deleted, bounding the table to ~14 days of intraday
// rows plus one row per symbol per day. Runs at most once per
// Taipei day per process, piggybacked on a refresh that actually
// wrote rows; a prune failure is logged and never fails the
// refresh itself.
let lastQuotePruneDate = "";

export async function pruneQuoteSnapshots(ctx: Ctx): Promise<void> {
  const { today } = taipeiNowParts();
  if (lastQuotePruneDate === today) return;
  lastQuotePruneDate = today;
  const cutoffDate = new Date(`${today}T00:00:00Z`);
  cutoffDate.setUTCDate(cutoffDate.getUTCDate() - 14);
  const cutoff = cutoffDate.toISOString().slice(0, 10);
  const db = ctx.db<typeof schema>();
  try {
    await db
      .delete(schema.quoteSnapshots)
      .where(
        sql`${schema.quoteSnapshots.tradeDate} < ${cutoff}
          AND ${schema.quoteSnapshots.id} NOT IN (
            SELECT MAX(id) FROM quote_snapshots
            WHERE latest IS NOT NULL
            GROUP BY symbol, trade_date
          )
          AND ${schema.quoteSnapshots.id} NOT IN (
            SELECT MAX(id) FROM quote_snapshots
            GROUP BY symbol
          )`,
      );
  } catch (err) {
    console.warn(
      `quote_snapshots prune failed (cutoff ${cutoff}): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

// ---------------------------------------------------------------------------
// Quote freshness gate + source fallback (2026-12-23, user Idea
// 「我的台股不再用舊報價判讀」).
//
// What was wrong before: doRefreshQuote sent ONE getStockInfo
// request carrying all 35 channels (t00/o00 + 33 watchlist names)
// with a 15 s timeout and no retry, wrote whatever came back
// without checking its trade date/time, and reported ok:true even
// when the payload was the previous session's close. When that
// single request was reset (ECONNRESET on 2026-12-22 09:05 and
// 12:10, quote stuck at 2026-12-21 13:30) there was no fallback
// source, no stored failure memory, and recordPortfolioTrade
// never looked at the quote at all — only the agent's discipline
// kept stale quotes from being traded on. Verified live
// 2026-12-23 morning: the full 35-channel request hung past the
// 15 s abort in the action runtime twice in a row, while
// 1–6-channel requests answered in ~1–3 s, with intermittent
// HTTP 502 / empty-reply / multi-second hangs mixed in (the MIS
// host sits behind Cloudflare; see fetchTxNightMis). Whether the
// resets originate in Cloudflare, the MIS origin, or cloud-IP
// throttling cannot be proven from here — the fix therefore
// assumes any single request can die and makes the pipeline
// survive it:
//
//   1. TWSE MIS first, in small batches (6 channels, sequential so
//      the exchange is never burst), each batch retried up to 3
//      times with backoff on fast failures (502 / reset / empty
//      reply); a batch that times out is left partial instead of
//      dragging the whole refresh down. t00 and 0050 sit in
//      different batches so one dead batch cannot kill both
//      freshness anchors.
//   2. If MIS fails outright or its anchor quote (fresher of
//      t00/0050) is stale for the current session state, fall
//      back to Yahoo Finance chart quotes (.TW/.TWO, ^TWII for
//      t00; Yahoo has no 櫃買指數 ticker, so o00 keeps its last
//      MIS row). Yahoo Taiwan quotes are delayed (observed still
//      showing the previous close at 09:16 on 2026-12-23, and
//      ~20 min behind later in the session on 2026-12-22), so a
//      Yahoo batch is judged by the same freshness rule and is
//      usually stale intraday — it is then labelled as such and
//      never traded on, instead of dressing a delayed price up
//      as live.
//   3. Rows are written only when they are not older than the
//      stored row for that symbol, so a stale payload can never
//      shadow a fresher stored quote.
//   4. Every attempt updates quote_refresh_state: last success
//      source/time, consecutive failures + reason, stale verdict.
//      A fresh quote clears the failure count and stale flag.
//   5. Server-side gates (quoteTradeGateError) block simulated
//      trades dated today while the quote is stale/missing, and
//      the sim checkpoint / price alerts refuse to judge on a
//      stale quote. Historical records (date < today) are never
//      blocked or rewritten.
// ---------------------------------------------------------------------------

type QuoteSource = "twse_mis" | "yahoo";

export const QUOTE_SOURCE_LABEL: Record<QuoteSource, string> = {
  twse_mis: "證交所 MIS",
  yahoo: "Yahoo Finance",
};

/** Intraday lag (minutes) beyond which a quote counts as stale. */
const QUOTE_STALE_LAG_MINUTES = 5;

type QuoteSessionState =
  | "intraday"
  | "pre_open"
  | "post_close"
  | "non_trading_day";

type QuoteClock = {
  today: string;
  minutes: number;
  dow: number;
  nowMs: number;
};

type QuoteFreshness = {
  stale: boolean;
  reason: string | null;
  sessionState: QuoteSessionState;
  sessionLabel: string;
  lagMinutes: number | null;
};

export function quoteTimestampMs(tradeDate: string, tradeTime: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tradeDate)) return null;
  const time = /^\d{1,2}:\d{2}(:\d{2})?$/.test(tradeTime.trim())
    ? tradeTime.trim()
    : "13:30:00";
  const ms = Date.parse(
    `${tradeDate}T${time.length === 5 ? `${time}:00` : time}+08:00`,
  );
  return Number.isFinite(ms) ? ms : null;
}

export function taipeiClockOf(ms: number): QuoteClock {
  const d = new Date(ms + 8 * 60 * 60 * 1000);
  return {
    today: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`,
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
    dow: d.getUTCDay(),
    nowMs: ms,
  };
}

/** Judge one anchor quote against the Taipei clock. Session-aware
 *  so the previous close is never misjudged as stale before the
 *  open, after the close, or on a weekend:
 *  - intraday (weekday 09:00–13:35): stale when the trade date is
 *    not today, or the quote time lags the clock by more than
 *    QUOTE_STALE_LAG_MINUTES, or it is stamped in the future.
 *  - pre-open / weekend: the previous session's close is the
 *    correct quote; not stale.
 *  - post-close (weekday after 13:35): today's close (quote time
 *    at/after 13:20, allowing an illiquid anchor's last trade) is
 *    fresh; a quote still dated before today is stale UNLESS a
 *    source responded after today's close with that previous
 *    close (opts.respondedAfterCloseToday) — that is an exchange
 *    holiday, labelled 疑似休市， not an outage. Trades dated
 *    today are still blocked then by the trade-date check in
 *    quoteTradeGateError.
 *  A weekday holiday during session hours cannot be told apart
 *  from a stuck feed, so it reads stale with the reason naming
 *  both possibilities — blocking judgment is the safe side. */
export function judgeQuoteFreshness(
  quote: { tradeDate: string; tradeTime: string } | null,
  now: QuoteClock,
  opts: { respondedAfterCloseToday?: boolean } = {},
): QuoteFreshness {
  const weekday = now.dow >= 1 && now.dow <= 5;
  const sessionState: QuoteSessionState = !weekday
    ? "non_trading_day"
    : now.minutes < 9 * 60
      ? "pre_open"
      : now.minutes < 13 * 60 + 35
        ? "intraday"
        : "post_close";
  const sessionLabel =
    sessionState === "intraday"
      ? "盤中"
      : sessionState === "pre_open"
        ? "盤前"
        : sessionState === "post_close"
          ? "盤後"
          : "非交易日";
  if (!quote || !quote.tradeDate) {
    return {
      stale: true,
      reason: "尚無可用報價（來源未取得），不以舊值或估算代替",
      sessionState,
      sessionLabel,
      lagMinutes: null,
    };
  }
  const ts = quoteTimestampMs(quote.tradeDate, quote.tradeTime);
  const lagMinutes =
    ts == null ? null : Math.round(((now.nowMs - ts) / 60000) * 10) / 10;
  const stamp = `${quote.tradeDate} ${quote.tradeTime || ""}`.trim();
  if (lagMinutes != null && lagMinutes < -2) {
    return {
      stale: true,
      reason: `報價時間 ${stamp} 在未來（領先約 ${Math.abs(lagMinutes)} 分鐘），來源時間異常，未採用判讀`,
      sessionState,
      sessionLabel,
      lagMinutes,
    };
  }
  if (sessionState === "non_trading_day" || sessionState === "pre_open") {
    return {
      stale: quote.tradeDate > now.today,
      reason:
        quote.tradeDate > now.today
          ? `報價日期 ${quote.tradeDate} 晚於今日 ${now.today}，來源時間異常，未採用判讀`
          : null,
      sessionState,
      sessionLabel:
        sessionState === "pre_open"
          ? "盤前・上一交易日收盤"
          : "非交易日・上一交易日收盤",
      lagMinutes,
    };
  }
  if (sessionState === "intraday") {
    if (quote.tradeDate !== now.today) {
      return {
        stale: true,
        reason: `盤中報價日期為 ${quote.tradeDate}，非今日 ${now.today}（來源未更新或今日休市），不以舊報價判讀或交易`,
        sessionState,
        sessionLabel,
        lagMinutes,
      };
    }
    if (lagMinutes != null && lagMinutes > QUOTE_STALE_LAG_MINUTES) {
      return {
        stale: true,
        reason: `報價時間 ${stamp} 落後目前約 ${lagMinutes} 分鐘（門檻 ${QUOTE_STALE_LAG_MINUTES} 分鐘），視為過期，不判讀不交易`,
        sessionState,
        sessionLabel,
        lagMinutes,
      };
    }
    return { stale: false, reason: null, sessionState, sessionLabel, lagMinutes };
  }
  // post_close
  if (quote.tradeDate === now.today) {
    const quoteMinutes = tradeTimeMinutes(quote.tradeTime);
    if (quoteMinutes >= 13 * 60 + 20) {
      return {
        stale: false,
        reason: null,
        sessionState,
        sessionLabel: "盤後・今日收盤",
        lagMinutes,
      };
    }
    return {
      stale: true,
      reason: `盤後報價只到 ${stamp}，今日收盤報價未取得，不以盤中舊價冒充收盤`,
      sessionState,
      sessionLabel,
      lagMinutes,
    };
  }
  if (opts.respondedAfterCloseToday) {
    return {
      stale: false,
      reason: null,
      sessionState,
      sessionLabel: "盤後・上一交易日收盤（今日疑似休市）",
      lagMinutes,
    };
  }
  return {
    stale: true,
    reason: `盤後報價日期為 ${quote.tradeDate}，今日 ${now.today} 收盤未取得（來源未更新或今日休市）`,
    sessionState,
    sessionLabel,
    lagMinutes,
  };
}

export type QuoteHealth = z.infer<typeof quoteHealthOut>;

export function makeQuoteHealth(args: {
  anchor: {
    source: QuoteSource;
    tradeDate: string;
    tradeTime: string;
    fetchedAt: string;
  } | null;
  freshness: QuoteFreshness;
  consecutiveFailures: number;
  lastFailureReason: string | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastSuccessSource: QuoteSource | null;
}): QuoteHealth {
  return {
    source: args.anchor?.source ?? args.lastSuccessSource,
    sourceLabel: args.anchor
      ? QUOTE_SOURCE_LABEL[args.anchor.source]
      : args.lastSuccessSource
        ? QUOTE_SOURCE_LABEL[args.lastSuccessSource]
        : "尚無報價來源",
    tradeDate: args.anchor?.tradeDate ?? null,
    tradeTime: args.anchor?.tradeTime ?? null,
    fetchedAt: args.anchor?.fetchedAt ?? null,
    stale: args.freshness.stale,
    staleReason: args.freshness.reason,
    sessionState: args.freshness.sessionState,
    sessionLabel: args.freshness.sessionLabel,
    lagMinutes: args.freshness.lagMinutes,
    consecutiveFailures: args.consecutiveFailures,
    lastFailureReason: args.lastFailureReason,
    lastAttemptAt: args.lastAttemptAt,
    lastSuccessAt: args.lastSuccessAt,
    lastSuccessSource: args.lastSuccessSource,
    lastSuccessSourceLabel: args.lastSuccessSource
      ? QUOTE_SOURCE_LABEL[args.lastSuccessSource]
      : null,
  };
}

type QuoteRefreshStateRow = typeof schema.quoteRefreshState.$inferSelect;

export async function loadQuoteRefreshState(
  ctx: Ctx,
): Promise<QuoteRefreshStateRow | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.quoteRefreshState)
    .where(eq(schema.quoteRefreshState.id, 1))
    .limit(1)
    .catch(() => [] as QuoteRefreshStateRow[]);
  return rows[0] ?? null;
}

/** The fresher of the t00 / 0050 anchor quotes (either may be the
 *  one whose batch landed), else the freshest quote overall. */
export function quoteAnchor(
  quotesBySymbol: Map<string, z.infer<typeof quoteOut>>,
): z.infer<typeof quoteOut> | null {
  const anchors = [quotesBySymbol.get("t00"), quotesBySymbol.get("0050")]
    .filter((q): q is z.infer<typeof quoteOut> => q != null)
    .sort(
      (a, b) =>
        (quoteTimestampMs(b.tradeDate, b.tradeTime) ?? 0) -
        (quoteTimestampMs(a.tradeDate, a.tradeTime) ?? 0),
    );
  if (anchors[0]) return anchors[0];
  const all = [...quotesBySymbol.values()].sort(
    (a, b) =>
      (quoteTimestampMs(b.tradeDate, b.tradeTime) ?? 0) -
      (quoteTimestampMs(a.tradeDate, a.tradeTime) ?? 0),
  );
  return all[0] ?? null;
}

export async function loadQuoteHealth(
  ctx: Ctx,
  quotesBySymbol?: Map<string, z.infer<typeof quoteOut>>,
): Promise<QuoteHealth> {
  const quotes = quotesBySymbol ?? (await latestQuoteBySymbol(ctx));
  const anchor = quoteAnchor(quotes);
  const state = await loadQuoteRefreshState(ctx);
  const now = taipeiNowParts();
  const respondedAfterCloseToday =
    state?.lastRespondedAt != null &&
    taipeiClockOf(state.lastRespondedAt.getTime()).today === now.today &&
    taipeiClockOf(state.lastRespondedAt.getTime()).minutes >= 13 * 60 + 35;
  const freshness = judgeQuoteFreshness(anchor, now, {
    respondedAfterCloseToday,
  });
  const lastSuccessSource =
    state?.lastSuccessSource === "yahoo" ||
    state?.lastSuccessSource === "twse_mis"
      ? state.lastSuccessSource
      : null;
  return makeQuoteHealth({
    anchor: anchor
      ? {
          source: anchor.source,
          tradeDate: anchor.tradeDate,
          tradeTime: anchor.tradeTime,
          fetchedAt: anchor.fetchedAt,
        }
      : null,
    freshness,
    consecutiveFailures: state?.consecutiveFailures ?? 0,
    lastFailureReason: state?.lastFailureReason ?? null,
    lastAttemptAt: state?.lastAttemptAt?.toISOString() ?? null,
    lastSuccessAt: state?.lastSuccessAt?.toISOString() ?? null,
    lastSuccessSource,
  });
}

export type FetchedQuote = {
  symbol: string;
  name: string;
  tradeDate: string;
  tradeTime: string;
  open: number | null;
  high: number | null;
  low: number | null;
  latest: number;
  prevClose: number | null;
  source: QuoteSource;
};

export function fetchedAnchor(rows: FetchedQuote[]): FetchedQuote | null {
  const anchors = rows
    .filter((r) => r.symbol === "t00" || r.symbol === "0050")
    .sort(
      (a, b) =>
        (quoteTimestampMs(b.tradeDate, b.tradeTime) ?? 0) -
        (quoteTimestampMs(a.tradeDate, a.tradeTime) ?? 0),
    );
  return anchors[0] ?? null;
}

// ---------------------------------------------------------------------------
// 昨收基準校驗 (2026-12-23 incident, user: 「修昨收基準校驗」).
//
// What happened: 12/23 close 37,271.13 was correct in the Space, but
// the change read -1,166.27 (-3.03%) instead of the official
// -1,396.36 (-3.61%) because the stored t00 prevClose was
// 38,437.40 — the 12/18 close, not 12/22's 38,667.49. Verified live
// the same afternoon: Yahoo ^TWII meta.previousClose (range=1d and
// 5d) was stuck at 38,437.4 and its daily bars had a hole at 12/22
// (close null), while MIS t00 y and TWSE FMTQIK both carried the
// correct 38,667.49. The wrong row also won adoption: Yahoo's
// regularMarketTime 13:33:25 beat MIS t00's 13:33:00 stamp under
// newer-timestamp-wins, and the same guard then blocked later MIS
// rows from overwriting it. Individual-stock Yahoo previousClose
// values were correct that day; the index meta was the broken leg.
//
// Rules now:
// 1. Same-session adoption prefers the MIS official row over Yahoo
//    unless Yahoo is materially newer (>15 min — a frozen MIS
//    batch); a newer tradeDate still always wins. The write guard
//    mirrors this so a same-session MIS row can replace a Yahoo
//    row stamped seconds later.
// 2. Index prevClose (t00/o00) has no ex-dividend adjustment, so
//    it must equal the prior session's close. Every adopted index
//    row is cross-checked against the locally stored prior-session
//    final close; on mismatch (or no stored final close) the TAIEX
//    baseline is adjudicated by the official TWSE FMTQIK prior
//    close. A mismatched baseline is corrected before writing and
//    named in the refresh message — never silently displayed.
//    Stocks/ETFs are NOT corrected this way: their prevClose is a
//    reference price that legitimately moves on ex-div/split days.
// 3. The local-reuse shortcut refuses to reuse a stored t00 row
//    whose prevClose fails the same check, so a page-open refresh
//    self-heals a wrong baseline already in the DB.
// ---------------------------------------------------------------------------

/** True when a reported index prevClose disagrees with the prior
 *  session's close by more than rounding (0.02% ≈ 7.7 points at
 *  38k; official vs Yahoo closes otherwise agree to ~0.1). */
export function prevCloseMismatch(prevClose: number, baseline: number): boolean {
  return Math.abs(prevClose - baseline) > Math.max(0.05, baseline * 0.0002);
}

export function fmtQuoteNum(n: number): string {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** The newest stored session before `beforeDate` for one symbol and
 *  its final close (a row stamped at/after the 13:30 close), or
 *  close=null when that session only has intraday snapshots — an
 *  intraday print is not a close and must not act as a baseline. */
export async function storedPriorSession(
  ctx: Ctx,
  symbol: string,
  beforeDate: string,
): Promise<{ date: string; close: number | null } | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.quoteSnapshots)
    .where(
      and(
        eq(schema.quoteSnapshots.symbol, symbol),
        lt(schema.quoteSnapshots.tradeDate, beforeDate),
        isNotNull(schema.quoteSnapshots.latest),
      ),
    )
    .orderBy(
      desc(schema.quoteSnapshots.tradeDate),
      desc(schema.quoteSnapshots.id),
    )
    .limit(60);
  const first = rows[0];
  if (!first) return null;
  const finalRow = rows.find(
    (r) =>
      r.tradeDate === first.tradeDate &&
      tradeTimeMinutes(r.tradeTime) >= 13 * 60 + 30,
  );
  return { date: first.tradeDate, close: finalRow?.latest ?? null };
}

/** Which of two fetched rows for the same symbol to adopt. A newer
 *  tradeDate always wins; within one session the MIS official row
 *  wins unless Yahoo is >15 minutes newer (a frozen MIS batch —
 *  Yahoo's delayed stamp beating a live MIS stamp by seconds must
 *  not import its prevClose, see the incident note above). */
export function preferredQuoteRow(a: FetchedQuote, b: FetchedQuote): FetchedQuote {
  if (a.tradeDate !== b.tradeDate) return a.tradeDate > b.tradeDate ? a : b;
  const aMs = quoteTimestampMs(a.tradeDate, a.tradeTime) ?? 0;
  const bMs = quoteTimestampMs(b.tradeDate, b.tradeTime) ?? 0;
  if (a.source !== b.source) {
    const mis = a.source === "twse_mis" ? a : b;
    const yahoo = mis === a ? b : a;
    const misMs = mis === a ? aMs : bMs;
    const yahooMs = mis === a ? bMs : aMs;
    return yahooMs - misMs > 15 * 60 * 1000 ? yahoo : mis;
  }
  return aMs >= bMs ? a : b;
}

const MIS_REFERER = "https://mis.twse.com.tw/stock/fibest.jsp?stock=t00";

type MisItem = Record<string, string> & {
  trade?: { t?: string; z?: string };
};

/** Raw TWSE MIS getStockInfo items in small sequential batches
 *  (6 channels) with retry/backoff on fast failures. A batch that
 *  times out (or exhausts retries) is reported in failures and
 *  the remaining batches still run — one dead batch never drags
 *  the whole request down. Shared by the quote refresh, the
 *  closing order-book snapshot and the opening list, which all
 *  used to send one 35-channel request. */
export async function fetchMisItemsBatched(ordered: string[]): Promise<{
  items: MisItem[];
  failures: string[];
  responded: boolean;
}> {
  const channelOf = (symbol: string): string =>
    symbol === "o00" || OTC_SYMBOLS.has(symbol)
      ? `otc_${symbol}.tw`
      : `tse_${symbol}.tw`;
  const batches: string[][] = [];
  for (let i = 0; i < ordered.length; i += 6) {
    batches.push(ordered.slice(i, i + 6));
  }
  const allItems: MisItem[] = [];
  const failures: string[] = [];
  let responded = false;
  for (const batch of batches) {
    const url = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${batch.map(channelOf).join("|")}&json=1&delay=0`;
    let items: MisItem[] | null = null;
    let lastError = "";
    for (let attempt = 0; attempt < 3 && items == null; attempt++) {
      if (attempt > 0) {
        await sleepMs(500 * attempt + Math.floor(Math.random() * 300));
      }
      const startedAt = Date.now();
      try {
        const data = (await fetchJson(url, 8000, {
          Referer: MIS_REFERER,
        })) as {
          msgArray?: MisItem[];
          rtcode?: string;
          rtmessage?: string;
        };
        if (data.rtcode != null && data.rtcode !== "0000") {
          throw new Error(
            `MIS rtcode ${data.rtcode}${data.rtmessage ? `（${data.rtmessage}）` : ""}`,
          );
        }
        if (!data.msgArray || data.msgArray.length === 0) {
          throw new Error("TWSE MIS returned no quote rows");
        }
        items = data.msgArray;
        responded = true;
      } catch (err) {
        const elapsed = Date.now() - startedAt;
        lastError =
          elapsed >= 7500
            ? `逾時（8 秒未回應）：${describeFetchError(err)}`
            : describeFetchError(err);
        // Retry fast failures (502 / ECONNRESET / empty reply)
        // with backoff; a timeout already burned the budget, so
        // move on and let the other batches / Yahoo fallback run.
        if (elapsed >= 4000) break;
      }
    }
    if (items == null) {
      failures.push(`${batch.join("、")}：${lastError || "未取得"}`);
      continue;
    }
    allItems.push(...items);
  }
  return { items: allItems, failures, responded };
}

/** TWSE MIS watchlist quotes (t00/o00 + 33 names), parsed from
 *  the batched raw items. t00 sits in the first batch and 0050
 *  heads the second, so the two freshness anchors never share a
 *  batch; o00 rides last. */
export async function fetchTwseQuotes(): Promise<{
  rows: FetchedQuote[];
  failures: string[];
  responded: boolean;
  skippedNoPrice: number;
}> {
  const ordered = [
    "t00",
    ...WATCHLIST_STOCKS.map((s) => s.symbol).filter((s) => s !== "0050"),
    "o00",
  ];
  ordered.splice(6, 0, "0050");
  const { items, failures, responded } = await fetchMisItemsBatched(ordered);
  const rows: FetchedQuote[] = [];
  let skippedNoPrice = 0;
  {
    for (const item of items) {
      const symbol = item.c ?? "";
      const isIndex = symbol === "t00" || symbol === "o00";
      if (!isIndex && !NAME_BY_SYMBOL.has(symbol)) continue;
      const rawDate = item.d ?? "";
      const tradeDate =
        rawDate.length === 8
          ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
          : rawDate;
      // MIS price fallback chain z -> pz -> nested trade.z (see
      // the 2026-12-03 note in DATA-PLAN.md): the headline fields
      // intermittently come back "-" mid-session while the nested
      // trade object carries the actual last trade.
      const headline = parseTwsePrice(item.z) ?? parseTwsePrice(item.pz);
      const tradePrice =
        headline == null ? parseTwsePrice(item.trade?.z) : null;
      const latest = headline ?? tradePrice;
      if (latest == null || !tradeDate) {
        skippedNoPrice += 1;
        continue;
      }
      rows.push({
        symbol,
        name: item.n ?? NAME_BY_SYMBOL.get(symbol) ?? "",
        tradeDate,
        tradeTime:
          tradePrice != null ? item.trade?.t || item.t || "" : item.t ?? "",
        open: parseTwsePrice(item.o),
        high: parseTwsePrice(item.h),
        low: parseTwsePrice(item.l),
        latest,
        prevClose: parseTwsePrice(item.y),
        source: "twse_mis",
      });
    }
  }
  return { rows, failures, responded, skippedNoPrice };
}

/** Yahoo Finance fallback quotes: one chart request per symbol
 *  (the v7 quote endpoint answers 401 without a crumb), bounded
 *  concurrency, one retry on a fast failure. Yahoo Taiwan is
 *  delayed, so callers judge the result by the same freshness
 *  rule as MIS — a delayed batch is labelled stale, not live. */
export async function fetchYahooQuotes(
  onlySymbols?: string[],
): Promise<{
  rows: FetchedQuote[];
  failures: string[];
  responded: boolean;
}> {
  const symbols = (
    onlySymbols ?? ["t00", ...WATCHLIST_STOCKS.map((s) => s.symbol)]
  ).filter((symbol) => symbol !== "o00");
  const rows: FetchedQuote[] = [];
  const failureNotes: string[] = [];
  let responded = false;
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < symbols.length) {
      const symbol = symbols[cursor];
      cursor += 1;
      if (!symbol) continue;
      const ticker =
        symbol === "t00"
          ? "%5ETWII"
          : `${symbol}${OTC_SYMBOLS.has(symbol) ? ".TWO" : ".TW"}`;
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}?range=1d&interval=1m`;
      let lastError = "";
      let done = false;
      for (let attempt = 0; attempt < 2 && !done; attempt++) {
        if (attempt > 0) await sleepMs(600);
        const startedAt = Date.now();
        try {
          const payload = (await fetchJson(url, 8000)) as {
            chart?: {
              result?: Array<{
                meta?: {
                  regularMarketPrice?: number;
                  regularMarketTime?: number;
                  previousClose?: number;
                  chartPreviousClose?: number;
                  regularMarketDayHigh?: number;
                  regularMarketDayLow?: number;
                };
                indicators?: {
                  quote?: Array<{ open?: Array<number | null> }>;
                };
              }> | null;
              error?: { description?: string } | null;
            };
          };
          const result = payload.chart?.result?.[0];
          const meta = result?.meta;
          const price = meta?.regularMarketPrice;
          const epochSec = meta?.regularMarketTime;
          if (
            price == null ||
            !Number.isFinite(price) ||
            price <= 0 ||
            epochSec == null ||
            !Number.isFinite(epochSec)
          ) {
            throw new Error(
              payload.chart?.error?.description ??
                "Yahoo Finance 未回傳報價",
            );
          }
          const clock = taipeiClockOf(epochSec * 1000);
          const d = new Date(epochSec * 1000 + 8 * 60 * 60 * 1000);
          const tradeTime = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}:${String(d.getUTCSeconds()).padStart(2, "0")}`;
          const opens = result?.indicators?.quote?.[0]?.open ?? [];
          const open =
            opens.find((v) => v != null && Number.isFinite(v) && v > 0) ??
            null;
          rows.push({
            symbol,
            name:
              symbol === "t00"
                ? "發行量加權股價指數"
                : (NAME_BY_SYMBOL.get(symbol) ?? symbol),
            tradeDate: clock.today,
            tradeTime,
            open: open != null ? round2(open) : null,
            high:
              meta?.regularMarketDayHigh != null &&
              meta.regularMarketDayHigh > 0
                ? round2(meta.regularMarketDayHigh)
                : null,
            low:
              meta?.regularMarketDayLow != null &&
              meta.regularMarketDayLow > 0
                ? round2(meta.regularMarketDayLow)
                : null,
            latest: round2(price),
            prevClose:
              meta?.previousClose != null
                ? round2(meta.previousClose)
                : meta?.chartPreviousClose != null
                  ? round2(meta.chartPreviousClose)
                  : null,
            source: "yahoo",
          });
          responded = true;
          done = true;
        } catch (err) {
          lastError = describeFetchError(err);
          if (Date.now() - startedAt >= 4000) break;
        }
      }
      if (!done) failureNotes.push(`${symbol}：${lastError || "未取得"}`);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(6, symbols.length) }, () => worker()),
  );
  const failures =
    failureNotes.length > 0
      ? [
          failureNotes.length <= 4
            ? failureNotes.join("；")
            : `${failureNotes.slice(0, 4).join("；")}；等 ${failureNotes.length} 檔未取得`,
        ]
      : [];
  return { rows, failures, responded };
}

/** Condense per-batch failure notes ("0050、00687B：逾時…") into a
 *  short reason: one batch keeps its symbols, several batches
 *  collapse to a count plus the distinct reasons. */
export function summarizeBatchFailures(failures: string[]): string {
  if (failures.length === 1) return failures[0] ?? "";
  const reasons = [
    ...new Set(
      failures.map((f) => {
        const idx = f.indexOf("：");
        return idx >= 0 ? f.slice(idx + 1) : f;
      }),
    ),
  ];
  return `${failures.length} 批次未取得：${reasons.join("；")}`;
}

export function quoteRefreshMessage(args: {
  success: boolean;
  anchor: FetchedQuote | null;
  freshness: QuoteFreshness;
  failureParts: string[];
  needYahoo: boolean;
  written: number;
  skippedNoPrice: number;
  dryRun: boolean;
}): string {
  const dry = args.dryRun ? "（診斷試跑，未寫入）" : "";
  if (args.success && args.anchor) {
    const fallbackNote =
      args.anchor.source === "yahoo"
        ? "；證交所 MIS 未取得或過期，已切換 Yahoo Finance 備援"
        : "";
    const partial =
      args.failureParts.length > 0
        ? `；部分來源異常：${args.failureParts.join("；")}`
        : "";
    const skipped =
      args.skippedNoPrice > 0
        ? `；${args.skippedNoPrice} 檔本次無成交價、未更新`
        : "";
    return `報價已更新（${QUOTE_SOURCE_LABEL[args.anchor.source]}，${args.anchor.tradeDate} ${args.anchor.tradeTime}，${args.freshness.sessionLabel}）${fallbackNote}${partial}${skipped}${dry}`;
  }
  const anchorNote = args.anchor
    ? `目前最新報價 ${args.anchor.tradeDate} ${args.anchor.tradeTime}（${QUOTE_SOURCE_LABEL[args.anchor.source]}）`
    : "目前無可用報價";
  const reasons =
    args.failureParts.length > 0
      ? args.failureParts.join("；")
      : (args.freshness.reason ?? "來源未更新");
  return `報價過期／更新失敗：${reasons}。${anchorNote}，畫面保留上次成功取得的價格並標示過期，不以舊值冒充即時、不產生判讀或模擬交易${dry}`;
}

// ---------------------------------------------------------------------------
// Whole-market refresh (TWSE OpenAPI + TPEx OpenAPI)
// ---------------------------------------------------------------------------

type RawMover = z.infer<typeof moverOut>;

type MarketSide = {
  count: number;
  up: RawMover[];
  down: RawMover[];
  volumeTop: RawMover[];
  valueTop: RawMover[];
};

function topMovers(
  rows: Array<{
    code: string;
    name: string;
    close: number;
    change: number;
    volume: number;
    value: number;
  }>,
): MarketSide {
  const withPct = rows.map((r) => {
    const prev = r.close - r.change;
    const changePct = prev > 0 ? Math.round((r.change / prev) * 10000) / 100 : 0;
    return { ...r, changePct };
  });
  const byPct = [...withPct].sort((a, b) => b.changePct - a.changePct);
  const pick = (r: (typeof withPct)[number]): RawMover => ({
    code: r.code,
    name: r.name,
    close: r.close,
    change: r.change,
    changePct: r.changePct,
  });
  return {
    up: byPct.slice(0, 10).map(pick),
    // Start after the up list so a short board (<= 10 rows) yields an
    // empty down list instead of repeating the up rows.
    down: byPct
      .slice(Math.max(10, byPct.length - 10))
      .reverse()
      .map(pick),
    volumeTop: [...withPct]
      .sort((a, b) => b.volume - a.volume)
      .slice(0, 10)
      .map(pick),
    valueTop: [...withPct]
      .sort((a, b) => b.value - a.value)
      .slice(0, 10)
      .map(pick),
    count: withPct.length,
  };
}

const EMPTY_SIDE: MarketSide = {
  count: 0,
  up: [],
  down: [],
  volumeTop: [],
  valueTop: [],
};

export async function doRefreshMarket(
  ctx: Ctx,
  opts: { force?: boolean } = {},
): Promise<{ ok: boolean; message: string; market: MarketPayload | null }> {
  const db = ctx.db<typeof schema>();
  // Local reuse: the whole-market snapshot is a once-a-day closing
  // dataset. Skip the three OpenAPI fetches when the stored snapshot
  // already IS the latest completed session, or when it was fetched
  // within the last 30 minutes — in the post-close window where the
  // exchange has not published today's file yet, a refetch returns
  // the same older file the snapshot already holds.
  if (!opts.force) {
    const stored = await loadMarket(ctx).catch(() => null);
    if (stored) {
      const now = taipeiNowParts();
      const completed = latestCompletedSession(
        await latestIndexQuoteRow(ctx).catch(() => null),
        now,
      );
      const fetchedMs = Date.parse(stored.fetchedAt);
      const fetchedRecently =
        Number.isFinite(fetchedMs) && Date.now() - fetchedMs < 30 * 60 * 1000;
      if ((completed != null && stored.tradeDate >= completed) || fetchedRecently) {
        return {
          ok: true,
          message: `全市場資料已是 ${stored.tradeDate} 收盤，沿用本地快照，未重新抓取`,
          market: stored,
        };
      }
    }
  }
  const errors: string[] = [];
  let tradeDate = "";
  let sectors: MarketPayload["sectors"] = [];
  let listed: MarketSide = EMPTY_SIDE;
  let otc: MarketSide = EMPTY_SIDE;
  const breadth: {
    listedUp: number;
    listedDown: number;
    listedFlat: number;
    otcUp: number;
    otcDown: number;
    otcFlat: number;
    listedValueYi: number;
    otcValueYi: number;
  } = {
    listedUp: 0,
    listedDown: 0,
    listedFlat: 0,
    otcUp: 0,
    otcDown: 0,
    otcFlat: 0,
    listedValueYi: 0,
    otcValueYi: 0,
  };

  try {
    const rows = (await fetchJson(STOCK_DAY_ALL_URL, 25000)) as Array<
      Record<string, string>
    >;
    const parsed = rows
      .map((r) => ({
        code: r.Code ?? "",
        name: r.Name ?? "",
        close: parseNum(r.ClosingPrice) ?? 0,
        change: parseNum(r.Change) ?? 0,
        volume: parseNum(r.TradeVolume) ?? 0,
        value: parseNum(r.TradeValue) ?? 0,
      }))
      .filter((r) => r.code && r.close > 0 && r.volume > 0);
    for (const r of parsed) {
      if (r.change > 0) breadth.listedUp += 1;
      else if (r.change < 0) breadth.listedDown += 1;
      else breadth.listedFlat += 1;
      breadth.listedValueYi += r.value / 1e8;
    }
    breadth.listedValueYi = Math.round(breadth.listedValueYi * 100) / 100;
    listed = topMovers(parsed);
    const first = rows[0];
    if (first?.Date) tradeDate = rocToIso(first.Date);
  } catch (err) {
    errors.push(`上市行情：${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const rows = (await fetchJson(MI_INDEX_URL, 25000)) as Array<
      Record<string, string>
    >;
    sectors = rows
      .filter((r) => (r["指數"] ?? "").endsWith("類指數"))
      .map((r) => ({
        name: (r["指數"] ?? "").replace(/類指數$/, ""),
        close: parseNum(r["收盤指數"]),
        changePct: parseNum(r["漲跌百分比"]),
      }))
      .sort((a, b) => (b.changePct ?? -999) - (a.changePct ?? -999));
    if (!tradeDate) {
      const first = rows[0];
      if (first?.["日期"]) tradeDate = rocToIso(first["日期"]);
    }
  } catch (err) {
    errors.push(`類股指數：${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const rows = (await fetchJson(TPEX_QUOTES_URL, 30000)) as Array<
      Record<string, string>
    >;
    const parsed = rows
      .map((r) => ({
        code: r.SecuritiesCompanyCode ?? "",
        name: r.CompanyName ?? "",
        close: parseNum(r.Close) ?? 0,
        change: parseNum(r.Change) ?? 0,
        volume: parseNum(r.TradingShares) ?? 0,
        value: parseNum(r.TransactionAmount) ?? 0,
      }))
      // TPEx daily quotes also list warrants (names carry 購/售);
      // they are not stocks and would swamp the movers table.
      .filter(
        (r) =>
          r.code && r.close > 0 && r.volume > 0 && !/[購售]/.test(r.name),
      );
    for (const r of parsed) {
      if (r.change > 0) breadth.otcUp += 1;
      else if (r.change < 0) breadth.otcDown += 1;
      else breadth.otcFlat += 1;
      breadth.otcValueYi += r.value / 1e8;
    }
    breadth.otcValueYi = Math.round(breadth.otcValueYi * 100) / 100;
    otc = topMovers(parsed);
    if (!tradeDate) {
      const first = rows[0];
      if (first?.Date) tradeDate = rocToIso(first.Date);
    }
  } catch (err) {
    errors.push(`櫃買行情：${err instanceof Error ? err.message : String(err)}`);
  }

  if (!tradeDate || (listed.count === 0 && otc.count === 0 && sectors.length === 0)) {
    return {
      ok: false,
      message: `全市場資料更新失敗：${errors.join("；") || "來源無回應"}`,
      market: await loadMarket(ctx),
    };
  }

  // A failed MI_INDEX fetch leaves sectors empty while the stock
  // tables succeed; never let that overwrite a same-day snapshot
  // that already holds the 37 sector indices (2026-12-13: one such
  // empty-sectors snapshot blanked the 類股強弱 card, because the
  // sector rotation took its sector names from this list).
  if (sectors.length === 0) {
    const stored = await loadMarket(ctx).catch(() => null);
    if (stored && stored.tradeDate === tradeDate && stored.sectors.length > 0) {
      sectors = stored.sectors;
    }
  }

  const payload: MarketPayload = {
    tradeDate,
    fetchedAt: new Date().toISOString(),
    breadth,
    sectors,
    listed,
    otc,
  };
  // Dedup (2026-12-23 入庫）: an identical same-session payload is
  // not appended again; keep the newest 30 snapshots.
  const storedLatest = await loadMarket(ctx).catch(() => null);
  const sameAsStored =
    storedLatest != null &&
    storedLatest.tradeDate === tradeDate &&
    JSON.stringify({ ...storedLatest, fetchedAt: "" }) ===
      JSON.stringify({ ...payload, fetchedAt: "" });
  if (!sameAsStored) {
    await db.insert(schema.marketSnapshots).values({
      tradeDate,
      payload: JSON.stringify(payload),
    });
    try {
      await db.run(
        sql`delete from market_snapshots where id not in (select id from market_snapshots order by id desc limit 30)`,
      );
    } catch {
      // Pruning is housekeeping only.
    }
  }
  return {
    ok: errors.length === 0,
    message:
      errors.length === 0
        ? "全市場資料已更新"
        : `全市場資料部分更新（${errors.join("；")}）`,
    market: payload,
  };
}
