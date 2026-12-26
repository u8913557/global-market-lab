// services/universe — 觀察名單衍生集合、帳戶常數與資料來源 URL
// （P2 自 core.ts 拆出）。名單本體在 shared/watchlist 單一定義，
// 本檔只推導 server 用的集合；client 由同一表推導 WATCHLIST。
import { OTC_SYMBOLS, SIM_ONLY_STOCKS, WATCHLIST_ENTRIES } from "../shared/watchlist";

const HOLDING_STOCKS = WATCHLIST_ENTRIES.filter((e) => e.group === "holding").map(
  (e) => ({ symbol: e.symbol, name: e.name }),
);
const PICK_STOCKS = WATCHLIST_ENTRIES.filter((e) => e.group === "pick").map(
  (e) => ({ symbol: e.symbol, name: e.name }),
);
const WATCH_ONLY_STOCKS = WATCHLIST_ENTRIES.filter(
  (e) => e.group === "watchOnly",
).map((e) => ({ symbol: e.symbol, name: e.name }));

export const HOLDING_SYMBOLS = new Set<string>(HOLDING_STOCKS.map((s) => s.symbol));

export const MIN_HOLDING_SHARES = 1_000;

// Mantra free-pick slots held at once: 10, with the pick pool
// widened (2026-12-10, user decision) to every non-core name on
// the watchlist (MANTRA_PICK_SYMBOLS below).
export const MAX_PICK_SLOTS = 10;


export const ALL_STOCKS = [...HOLDING_STOCKS, ...PICK_STOCKS];

type StockSymbol = string;

export const STOCK_SYMBOLS = ALL_STOCKS.map((s) => s.symbol) as [
  StockSymbol,
  ...StockSymbol[],
];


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


export const WATCHLIST_STOCKS = [...ALL_STOCKS, ...WATCH_ONLY_STOCKS];

const TRADABLE_SYMBOLS = new Set<string>(STOCK_SYMBOLS);


type WatchSymbol = string;

export const WATCHLIST_SYMBOLS = WATCHLIST_STOCKS.map((s) => s.symbol) as [
  WatchSymbol,
  ...WatchSymbol[],
];

// The mantra ledger's free-pick pool, DERIVED from the watchlist
// (user clarification 2026-12-10): the watchlist is variable, so
// the pool is computed as WATCHLIST_STOCKS minus the 16 core
// holdings — never a fixed candidate list or a fixed-size
// universe. Adding or removing a watchlist name changes this pool
// automatically. Core holdings never consume pick slots; they
// keep their own min-1-lot rule.
export const MANTRA_PICK_SYMBOLS = new Set<string>(
  WATCHLIST_STOCKS.filter((s) => !HOLDING_SYMBOLS.has(s.symbol)).map(
    (s) => s.symbol,
  ),
);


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

export const SIM_NAME_BY_SYMBOL = new Map<string, string>([
  ...NAME_BY_SYMBOL,
  ...SIM_ONLY_STOCKS.map((s) => [s.symbol, s.name] as const),
]);

export const SIM_TRADABLE_SYMBOLS = new Set<string>([
  ...TRADABLE_SYMBOLS,
  ...SIM_ONLY_STOCKS.map((s) => s.symbol),
]);


export const STARTING_CASH = 1_000_000;

export const DEFAULT_BUY_SHARES = 1_000;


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


// The MIS API also serves the TPEx index as otc_o00 — used for the
// live 櫃買指數 tile (no more fixed snapshot constant).

export const TWT48U_ALL_URL = "https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL";

export const TPEX_EXRIGHT_URL = "https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost";

export const MOPS_NEWS_URL = "https://openapi.twse.com.tw/v1/opendata/t187ap04_L";

export const BLS_DEC2026_URL = "https://www.bls.gov/schedule/2026/12_sched_list.htm";


export const STOCK_DAY_ALL_URL = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL";

export const MI_INDEX_URL = "https://openapi.twse.com.tw/v1/indicesReport/MI_INDEX";

export const TPEX_QUOTES_URL = "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes";


// --- Live sources added 2026-11-28 （補齊遺漏） ---
// TAIFEX futures daily market report (includes the 盤後 night session
// rows used for the 台指期夜盤 prediction signal).
export const TAIFEX_FUT_URL = "https://openapi.taifex.com.tw/v1/DailyMarketReportFut";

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


export { OTC_SYMBOLS };

type PositionsProvider = { personal: { positionSnapshot(): ReadonlyArray<{code:string;shares:number}> } };

/** Runtime positions only. The simulation core must never imply ownership. */
export function heldCodes(ctx: PositionsProvider) {
  return new Set(ctx.personal.positionSnapshot().filter(p=>p.shares>0).map(p=>p.code));
}

export function quoteCodes(ctx: PositionsProvider) {
  return [...new Set([...WATCHLIST_SYMBOLS,...heldCodes(ctx)])];
}
