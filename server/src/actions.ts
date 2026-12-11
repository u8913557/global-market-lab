// Actions for 我的台股 Live — one page, two independent tracks:
//
//   A. Dashboard data: refreshQuote caches TWSE MIS quotes for the 32
//      watchlist stocks (21 tradable + 11 watch-only, added 2026-12-03)
//      + the TAIEX index (t00); refreshMarketData
//      caches a whole-market snapshot (TWSE OpenAPI STOCK_DAY_ALL +
//      MI_INDEX sector indices, TPEx OpenAPI daily quotes) used by
//      the sector-strength and whole-market Top 10 sections.
//   B. 口訣模擬交易 (mantra paper trading): the cash portfolio and
//      daily records ported unchanged from the retired 口訣模擬交易
//      page. Daily records (days.matched / days.verdict) drive the
//      mantra track's scenario judgment, hypothetical operations and
//      closing verdicts; mantra_stats holds the structured per-mantra
//      outcomes behind the win-rate section.
//   C. 大盤預測模型 (independent prediction track): market_predictions
//      holds one locked row per (date, kind) — preliminary 21:30 /
//      final 07:30 — written by lockPrediction from the model's own
//      disclosed signal computation (computePredictionPreview), graded
//      against the actual close. This track never reads the mantra
//      daily records.
//
// Paper-portfolio rules: the mantra ledger trades the whole
// watchlist. Era 1 (2026-11-26 opening): 1 lot of each of
// the 16 core holdings granted as starting holdings (NOT deducted
// from cash) plus NT$1,000,000 cash; each of the 16 keeps at least
// 1 lot once a position exists. Free picks come from the non-core
// watchlist names (originally just 2330 / 2454 / 2317 /
// 2382 / 3231); pick sells liquidate the whole holding and free
// the slot. Pick slots: at most 5 in era 1; from 2026-12-10 (user
// decision, applied to era 2, which had zero holdings and no
// trades yet) the pool is the watchlist minus the 16 core
// holdings — derived from the current watchlist, never a fixed
// list — and at most 10 picks may be held at once. Whole lots only, zero fees,
// long-only, no day trading (server-enforced). The seven sim
// accounts keep the original 21-symbol universe (ALL_STOCKS /
// TRADABLE_SYMBOLS).

import { defineAction, z, type ActionsModule, type Ctx } from "./runtime";
import { gt } from "drizzle-orm";
import {
and,
asc,
desc,
eq,
gte,
inArray,
isNotNull,
isNull,
lt,
lte,
notInArray,
type SQL,
} from "drizzle-orm";
import * as schema from "./schema";
import {
DEFAULT_STRATEGY_PARAMS,
IndicatorFactory,
TICK_TABLE_ETF,
TICK_TABLE_STOCK,
barsFromRows,
bbandsSeries,
buildStrategySignals,
computeDrawdowns,
computeSignalLight,
scanPatterns,
scanSrVol,
computeStats,
countTradingDays,
isTradingDay,
isValidTickPrice,
nextTradingDay,
prevTradingDay,
realCommission,
realTax,
SIGNAL_LIGHT_THRESHOLDS,
SR_VOL_THRESHOLDS,
simulateBasketBuyHold,
simulateBuyHold,
simulateDca,
simulateDividendReinvest,
simulateFromSignals,
simulateRebalance,
simulateRotation,
smaSeries,
tickSizeFor,
type Bars,
type BasketSeries,
type BlockedSignal,
type CostSummary,
type DividendRecord,
type DrawdownEvent,
type MultiSimResult,
type PerfStats,
type PortfolioLeg,
type PatternHit,
type PatternScanResult,
type SrVolHit,
type SrVolResult,
type RealModeOptions,
type SignalLightKind,
type SignalLightResult,
type SimOptions,
type SimOrder,
type SimResult,
type SimTrade,
type StrategyId,
type StrategyParams,
type TickKind,
} from "./engine";

const CORE_SAMPLE_STOCKS = [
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

const CORE_SAMPLE_SYMBOLS = new Set<string>(CORE_SAMPLE_STOCKS.map((s) => s.symbol));
const MIN_HOLDING_SHARES = 1_000;
// Mantra free-pick slots held at once: 5 in era 1; from 2026-12-10
// (user decision) 10, with the pick pool widened to every non-core
// name on the watchlist (MANTRA_PICK_SYMBOLS below). Era 2
// had zero holdings and no trades when the change landed, so the
// new limit applies to it directly.
const MAX_PICK_SLOTS = 10;

const ALL_STOCKS = [...CORE_SAMPLE_STOCKS, ...PICK_STOCKS] as const;
type StockSymbol = (typeof ALL_STOCKS)[number]["symbol"];
const STOCK_SYMBOLS = ALL_STOCKS.map((s) => s.symbol) as [
  StockSymbol,
  ...StockSymbol[],
];

// Watch-only stocks added 2026-12-03 at the user's direction: the
// 11 below joined the OBSERVATION scope first. The watchlist is 32
// stocks (WATCHLIST_STOCKS): quotes, the watchlist page, focus mode,
// the factor screener, seasonality and the strategy backtests span
// all 32. The sim accounts' TRADABLE universe stays exactly the 21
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
] as const;

const WATCHLIST_STOCKS = [...ALL_STOCKS, ...WATCH_ONLY_STOCKS] as const;
const TRADABLE_SYMBOLS = new Set<string>(STOCK_SYMBOLS);

type WatchSymbol = (typeof WATCHLIST_STOCKS)[number]["symbol"];
const WATCHLIST_SYMBOLS = WATCHLIST_STOCKS.map((s) => s.symbol) as [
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
const MANTRA_PICK_SYMBOLS = new Set<string>(
  WATCHLIST_STOCKS.filter((s) => !CORE_SAMPLE_SYMBOLS.has(s.symbol)).map(
    (s) => s.symbol,
  ),
);

const NAME_BY_SYMBOL = new Map<string, string>(
  WATCHLIST_STOCKS.map((s) => [s.symbol, s.name]),
);

const STARTING_CASH = 1_000_000;
const DEFAULT_BUY_SHARES = 1_000;

// The three bond ETFs are TPEx-listed: MIS serves them on otc_.
const OTC_SYMBOLS = new Set(["00687B", "00679B", "00937B"]);

// The MIS API also serves the TPEx index as otc_o00 — used for the
// live 櫃買指數 tile (no more fixed snapshot constant).
const TWSE_QUOTE_URL = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=tse_t00.tw|otc_o00.tw|${WATCHLIST_STOCKS.map(
  (s) => `${OTC_SYMBOLS.has(s.symbol) ? "otc" : "tse"}_${s.symbol}.tw`,
).join("|")}&json=1&delay=0`;

const TWT48U_ALL_URL = "https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL";
const TPEX_EXRIGHT_URL = "https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost";
const MOPS_NEWS_URL = "https://openapi.twse.com.tw/v1/opendata/t187ap04_L";
const BLS_DEC2026_URL = "https://www.bls.gov/schedule/2026/12_sched_list.htm";

const STOCK_DAY_ALL_URL = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL";
const MI_INDEX_URL = "https://openapi.twse.com.tw/v1/indicesReport/MI_INDEX";
const TPEX_QUOTES_URL = "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes";

// --- Live sources added 2026-11-28 （補齊遺漏） ---
// TAIFEX futures daily market report (includes the 盤後 night session
// rows used for the 台指期夜盤 prediction signal).
const TAIFEX_FUT_URL = "https://openapi.taifex.com.tw/v1/DailyMarketReportFut";
// TWSE per-stock institutional investors daily report (T86), by date —
// the basis of the 連買／連賣 consecutive-day boards.
const T86_URL = (yyyymmdd: string) =>
  `https://www.twse.com.tw/rwd/zh/fund/T86?date=${yyyymmdd}&selectType=ALLBUT0999&response=json`;
// TPEx per-stock institutional report by date (ROC slash date).
const TPEX_3INSTI_URL = (rocSlash: string) =>
  `https://www.tpex.org.tw/web/stock/3insti/daily_trade/3itrade_hedge_result.php?l=zh-tw&d=${rocSlash}&se=EW&t=D`;
const TPEX_3INSTI_REFERER =
  "https://www.tpex.org.tw/web/stock/3insti/daily_trade/3itrade_hedge.php?l=zh-tw";
// TPEx margin balance by date (ROC slash date).
const TPEX_MARGIN_URL = (rocSlash: string) =>
  `https://www.tpex.org.tw/web/stock/margin_trading/margin_balance/margin_bal_result.php?l=zh-tw&d=${rocSlash}`;
const TPEX_MARGIN_REFERER =
  "https://www.tpex.org.tw/web/stock/margin_trading/margin_balance/margin_bal.php?l=zh-tw";
// TWSE all-listed-stocks daily quotes by date (MI_INDEX type=ALLBUT0999)
// and TPEx all-stock daily quotes by date (se=EW = stocks only) — the
// full-market history behind the per-stock model boards.
const MI_INDEX_DAY_URL = (yyyymmdd: string) =>
  `https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${yyyymmdd}&type=ALLBUT0999&response=json`;
const TPEX_DAY_URL = (rocSlash: string) =>
  `https://www.tpex.org.tw/web/stock/aftertrading/otc_quotes_no1430/stk_wn1430_result.php?l=zh-tw&d=${rocSlash}&se=EW`;
const TPEX_DAY_REFERER =
  "https://www.tpex.org.tw/web/stock/aftertrading/otc_quotes_no1430/stk_wn1430.php?l=zh-tw";
// TWSE per-stock monthly daily quotes — for the 52-week high/low boards.
const STOCK_DAY_URL = (yyyymm: string, code: string) =>
  `https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=${yyyymm}01&stockNo=${code}&response=json`;
// (BWIBBU_ALL was evaluated and dropped: it covers individual stocks
// only, no ETFs — see the ETF basics section below.)

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

async function fetchJson(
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
  } finally {
    clearTimeout(timer);
  }
}

// ROC date "1151127" -> "2026-11-27".
function rocToIso(raw: string): string {
  const s = raw.trim();
  if (s.length !== 7) return s;
  const year = Number(s.slice(0, 3)) + 1911;
  return `${year}-${s.slice(3, 5)}-${s.slice(5, 7)}`;
}

function parseNum(value: string | undefined | null): number | null {
  if (value == null) return null;
  const n = Number.parseFloat(String(value).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
}

// ---------------------------------------------------------------------------
// Output schemas
// ---------------------------------------------------------------------------

const portfolioTradeOut = z.object({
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

const dayOut = z.object({
  id: z.number(),
  date: z.string(),
  // Mantra account generation the day belongs to (era 2 from
  // 2026-12-09); history rows keep their own era so the UI can
  // still show era-1 days.
  era: z.number(),
  prevClose: z.number().nullable(),
  open: z.number().nullable(),
  high: z.number().nullable(),
  low: z.number().nullable(),
  close: z.number().nullable(),
  changePoints: z.number().nullable(),
  changePct: z.number().nullable(),
  matched: z.string(),
  verdict: z.string(),
  note: z.string().nullable(),
  trades: z.array(portfolioTradeOut),
});

const quoteOut = z.object({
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
  fetchedAt: z.string(),
});

const positionOut = z.object({
  symbol: z.string(),
  name: z.string(),
  shares: z.number(),
  avgCost: z.number(),
  latestPrice: z.number().nullable(),
  marketValue: z.number(),
  unrealizedPnl: z.number(),
  unrealizedPct: z.number().nullable(),
});

const mantraArchiveOut = z.object({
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

const portfolioOut = z.object({
  startingCash: z.number(),
  cash: z.number(),
  positionsValue: z.number(),
  totalAssets: z.number(),
  unrealizedPnl: z.number(),
  realizedPnl: z.number(),
  positions: z.array(positionOut),
  trades: z.array(portfolioTradeOut),
  // Which generation of the mantra ledger this is (1 = the 2026-11-26
  // opening, 2 = the 2026-12-10 restart). openDate / openingTotal
  // describe this generation's starting point; archive (when present)
  // carries the sealed era-1 ledger.
  era: z.number(),
  openDate: z.string(),
  openingTotal: z.number(),
  archive: mantraArchiveOut.nullable(),
});

const improvedMantraOut = z.object({
  id: z.number(),
  text: z.string(),
  note: z.string().nullable(),
  createdAt: z.string(),
});

const mantraStatOut = z.object({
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

const marketOut = z.object({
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

const predictionOut = z.object({
  id: z.number(),
  date: z.string(),
  kind: z.enum(["preliminary", "final"]),
  probability: z.number().nullable(),
  direction: z.string(),
  basis: z.string(),
  actualClose: z.number().nullable(),
  actualChangePct: z.number().nullable(),
  outcome: z.enum(["right", "wrong", "unclear"]).nullable(),
  note: z.string().nullable(),
});

const ledgerResponse = z.object({
  days: z.array(dayOut),
  quote: quoteOut.nullable(),
  quotes: z.array(quoteOut),
  indexQuote: quoteOut.nullable(),
  otcIndexQuote: quoteOut.nullable(),
  portfolio: portfolioOut,
  improvedMantras: z.array(improvedMantraOut),
  mantraStats: z.array(mantraStatOut),
  market: marketOut.nullable(),
  predictions: z.array(predictionOut),
});

type Ledger = z.infer<typeof ledgerResponse>;
type QuoteRow = typeof schema.quoteSnapshots.$inferSelect;
type PortfolioTradeRow = typeof schema.portfolioTrades.$inferSelect;
type MarketPayload = z.infer<typeof marketOut>;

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
    fetchedAt: row.fetchedAt.toISOString(),
  };
}

function toPortfolioTradeOut(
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

async function ensurePortfolioState(ctx: Ctx) {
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
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("portfolio state insert returned no rows");
  return row;
}

async function latestQuoteBySymbol(
  ctx: Ctx,
  symbols: readonly { symbol: string }[] = [...WATCHLIST_STOCKS, { symbol: "t00" }, { symbol: "o00" }],
): Promise<Map<string, z.infer<typeof quoteOut>>> {
  const db = ctx.db<typeof schema>();
  const map = new Map<string, z.infer<typeof quoteOut>>();
  for (const s of symbols) {
    // Keep the price, comparison close, and timestamp from one valid quote.
    const pricedRows = await db
      .select()
      .from(schema.quoteSnapshots)
      .where(
        and(
          eq(schema.quoteSnapshots.symbol, s.symbol),
          isNotNull(schema.quoteSnapshots.latest),
        ),
      )
      .orderBy(desc(schema.quoteSnapshots.tradeDate), desc(schema.quoteSnapshots.tradeTime), desc(schema.quoteSnapshots.id))
      .limit(1);
    const priced = pricedRows[0];
    if (priced) map.set(s.symbol, toQuoteOut(priced));
  }
  return map;
}

async function loadMantraArchive(
  ctx: Ctx,
  currentEra: number,
): Promise<z.infer<typeof mantraArchiveOut> | null> {
  if (currentEra < 2) return null;
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.mantraArchives)
    .where(eq(schema.mantraArchives.era, currentEra - 1))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const tradeRows = await db
    .select()
    .from(schema.portfolioTrades)
    .where(eq(schema.portfolioTrades.era, row.era))
    .orderBy(desc(schema.portfolioTrades.id));
  const snaps = await db
    .select()
    .from(schema.simSnapshots)
    .where(eq(schema.simSnapshots.accountKey, "mantra"))
    .orderBy(asc(schema.simSnapshots.date));
  const storedCurve = row.curveJson
    ? z.array(z.object({ date: z.string(), total: z.number() })).safeParse(JSON.parse(row.curveJson))
    : null;
  const curve = storedCurve?.success ? storedCurve.data : snaps
    .filter((s) => s.date <= row.endDate)
    .map((s) => ({ date: s.date, total: s.totalAssets }));
  let positions: z.infer<typeof mantraArchiveOut>["positions"] = [];
  try {
    const parsed = JSON.parse(row.positionsJson) as unknown;
    if (Array.isArray(parsed)) {
      positions = parsed
        .filter(
          (p): p is { symbol: string; name: string; shares: number; avgCost: number } =>
            typeof p === "object" &&
            p !== null &&
            typeof (p as { symbol?: unknown }).symbol === "string" &&
            typeof (p as { shares?: unknown }).shares === "number",
        )
        .map((p) => ({
          symbol: p.symbol,
          name: typeof p.name === "string" ? p.name : p.symbol,
          shares: p.shares,
          avgCost: typeof p.avgCost === "number" ? p.avgCost : 0,
        }));
    }
  } catch {
    positions = [];
  }
  return {
    era: row.era,
    startDate: row.startDate,
    endDate: row.endDate,
    startingCash: row.startingCash,
    openingTotal: row.openingTotal,
    finalCash: row.finalCash,
    finalPositionsValue: row.finalPositionsValue,
    finalTotalAssets: row.finalTotalAssets,
    returnPct:
      row.openingTotal > 0
        ? Math.round(
            ((row.finalTotalAssets - row.openingTotal) / row.openingTotal) *
              10000,
          ) / 100
        : null,
    maxDrawdownPct: maxDrawdownPctOf(curve.map((c) => c.total)),
    positions,
    trades: tradeRows.map(toPortfolioTradeOut),
    curve,
  };
}

async function loadPortfolio(ctx: Ctx): Promise<z.infer<typeof portfolioOut>> {
  const db = ctx.db<typeof schema>();
  // Integrity repairs first (all no-ops on a healthy ledger): a
  // restart torn mid-flight is completed, then any cash / position
  // state that disagrees with the era's trade history is rebuilt
  // from the trades.
  await repairInterruptedMantraRestart(ctx);
  await repairMantraLedgerIfTorn(ctx);
  const state = await ensurePortfolioState(ctx);
  const era = state.era ?? 1;
  const positionRows = await db
    .select()
    .from(schema.positions)
    .orderBy(asc(schema.positions.symbol));
  const tradeRows = await db
    .select()
    .from(schema.portfolioTrades)
    .where(eq(schema.portfolioTrades.era, era))
    .orderBy(desc(schema.portfolioTrades.id));
  const quotes = await latestQuoteBySymbol(ctx);

  let positionsValue = 0;
  let unrealizedPnl = 0;
  const positions: z.infer<typeof positionOut>[] = positionRows
    .filter((p) => p.shares > 0)
    .map((p) => {
      const latest = quotes.get(p.symbol)?.latest ?? null;
      const markPrice = latest ?? p.avgCost;
      const marketValue = round2(markPrice * p.shares);
      const pnl = round2((markPrice - p.avgCost) * p.shares);
      positionsValue += marketValue;
      unrealizedPnl += pnl;
      return {
        symbol: p.symbol,
        name: p.name,
        shares: p.shares,
        avgCost: p.avgCost,
        latestPrice: latest,
        marketValue,
        unrealizedPnl: pnl,
        unrealizedPct:
          p.avgCost > 0
            ? Math.round(((markPrice - p.avgCost) / p.avgCost) * 10000) / 100
            : null,
      };
    });

  const realizedPnl = tradeRows.reduce(
    (sum, t) => sum + (t.realizedPnl ?? 0),
    0,
  );

  // This generation's opening value: era 1 reads the live ledger's
  // 2026-11-26 snapshot; era 2 is
  // cash-only at restart, so its opening value is its cash.
  const openingTotal =
    era === 1
      ? ((await mantraTotalsOn(ctx, MANTRA_ERA1_START))?.total ??
        MANTRA_OPEN_TOTAL)
      : state.startingCash;

  return {
    startingCash: state.startingCash,
    cash: state.cash,
    positionsValue: round2(positionsValue),
    totalAssets: round2(state.cash + positionsValue),
    unrealizedPnl: round2(unrealizedPnl),
    realizedPnl: round2(realizedPnl),
    positions,
    trades: tradeRows.map(toPortfolioTradeOut),
    era,
    openDate: era === 1 ? MANTRA_ERA1_START : state.restartDate ?? MANTRA_RESTART_DATE,
    openingTotal: round2(openingTotal),
    archive: await loadMantraArchive(ctx, era),
  };
}

async function loadMantraStats(
  ctx: Ctx,
): Promise<z.infer<typeof mantraStatOut>[]> {
  const db = ctx.db<typeof schema>();
  // Method 2 scores read only the current era: after a restart the
  // hit rate counts the new generation's judgments only, never
  // mixing in the archived era's rows. The aggregation below is
  // shared — only the data is era-scoped.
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

async function loadMarket(ctx: Ctx): Promise<MarketPayload | null> {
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

async function loadMarketPredictions(ctx: Ctx): Promise<Ledger["predictions"]> {
  const rows = await ctx.db<typeof schema>().select().from(schema.marketPredictions)
    .orderBy(desc(schema.marketPredictions.date));
  return rows.map((p) => ({
    id: p.id,
    date: p.date,
    kind: p.kind,
    probability: p.probability,
    direction: p.direction,
    basis: p.basis,
    actualClose: p.actualClose,
    actualChangePct: p.actualChangePct,
    outcome: p.outcome,
    note: p.note,
  }));
}

async function loadLedger(ctx: Ctx): Promise<Ledger> {
  const db = ctx.db<typeof schema>();
  const dayRows = await db
    .select()
    .from(schema.days)
    .orderBy(desc(schema.days.date));

  const quotesBySymbol = await latestQuoteBySymbol(ctx);
  const quotes = WATCHLIST_STOCKS.map((s) =>
    quotesBySymbol.get(s.symbol),
  ).filter((q): q is z.infer<typeof quoteOut> => q != null);
  const portfolio = await loadPortfolio(ctx);
  const tradesByDate = new Map<string, z.infer<typeof portfolioTradeOut>[]>();
  for (const t of portfolio.trades) {
    const list = tradesByDate.get(t.date) ?? [];
    list.push(t);
    tradesByDate.set(t.date, list);
  }
  for (const list of tradesByDate.values()) list.reverse();
  const mantraRows = await db
    .select()
    .from(schema.improvedMantras)
    .orderBy(desc(schema.improvedMantras.id));

  return {
    days: dayRows.map((d) => ({
      id: d.id,
      date: d.date,
      era: d.era,
      prevClose: d.prevClose,
      open: d.open,
      high: d.high,
      low: d.low,
      close: d.close,
      changePoints: d.changePoints,
      changePct: d.changePct,
      matched: d.matched,
      verdict: d.verdict,
      note: d.note,
      trades: tradesByDate.get(d.date) ?? [],
    })),
    quote: quotesBySymbol.get("0050") ?? null,
    quotes,
    indexQuote: quotesBySymbol.get("t00") ?? null,
    otcIndexQuote: quotesBySymbol.get("o00") ?? null,
    portfolio,
    improvedMantras: mantraRows.map((m) => ({
      id: m.id,
      text: m.text,
      note: m.note,
      createdAt: m.createdAt.toISOString(),
    })),
    mantraStats: await loadMantraStats(ctx),
    market: await loadMarket(ctx),
    predictions: await loadMarketPredictions(ctx),
  };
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

function taipeiNowParts(): { today: string; minutes: number; dow: number } {
  const d = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return {
    today: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`,
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
    dow: d.getUTCDay(),
  };
}

// Shared freshness gate for every prediction lock: when the stored
// index history ends more than 14 days before Taipei today, the
// data feed is presumed stalled and locking is refused (the caller
// retries after the next refresh). Returns the refusal message, or
// null when the history is fresh enough.
function historyFreshnessError(
  lastDate: string,
  todayTaipei: string,
): string | null {
  const ageDays =
    (Date.parse(`${todayTaipei}T00:00:00Z`) -
      Date.parse(`${lastDate}T00:00:00Z`)) /
    86400000;
  if (ageDays > 14) {
    return `大盤歷史最新只到 ${lastDate}，距今 ${Math.round(ageDays)} 天，疑似資料過舊，本次未鎖定（待更新）。`;
  }
  return null;
}

type StoredIndexQuote = {
  tradeDate: string;
  tradeTime: string;
  fetchedAt: Date;
};

// The newest priced t00 (TAIEX) quote row — the yardstick for which
// session the stored data currently describes.
async function latestIndexQuoteRow(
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
function latestCompletedSession(
  q: StoredIndexQuote | null,
  now: { today: string },
): string | null {
  if (!q || !q.tradeDate) return null;
  if (q.tradeDate < now.today) return q.tradeDate;
  if (q.tradeDate === now.today && q.tradeTime >= "13:30") return q.tradeDate;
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
function quotesAreFinalAndCurrent(
  q: StoredIndexQuote | null,
  now: { today: string; minutes: number; dow: number },
): boolean {
  if (!q || !q.tradeDate || q.tradeTime < "13:30") return false;
  if (q.tradeDate === now.today) return true;
  if (q.tradeDate > now.today) return false;
  const weekday = now.dow >= 1 && now.dow <= 5;
  if (!weekday) return true;
  if (now.minutes < 9 * 60) return true;
  if (now.minutes < 13 * 60 + 35) return false;
  const closeAttemptAt = new Date(`${now.today}T13:35:00+08:00`).getTime();
  return q.fetchedAt.getTime() >= closeAttemptAt;
}

function parseTwsePrice(value: string | undefined): number | null {
  if (!value) return null;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function doRefreshQuote(
  ctx: Ctx,
  opts: { force?: boolean } = {},
): Promise<{ ok: boolean; message: string; quote: z.infer<typeof quoteOut> | null }> {
  const db = ctx.db<typeof schema>();
  // Local reuse: the stored quotes already hold the final close of
  // the latest completed session — refetching MIS would return the
  // identical numbers, so serve the stored rows and say so.
  if (!opts.force) {
    const stored = await latestIndexQuoteRow(ctx).catch(() => null);
    if (stored && quotesAreFinalAndCurrent(stored, taipeiNowParts())) {
      const bySymbol = await latestQuoteBySymbol(ctx);
      return {
        ok: true,
        message: `報價已是 ${stored.tradeDate} 收盤資料，沿用本地快取，未重新抓取`,
        quote: bySymbol.get("0050") ?? null,
      };
    }
  }
  try {
    const data = (await fetchJson(TWSE_QUOTE_URL, 15000)) as {
      msgArray?: Array<
        Record<string, string> & { trade?: { t?: string; z?: string } }
      >;
    };
    const items = data.msgArray ?? [];
    if (items.length === 0) throw new Error("TWSE returned no quote rows");
    let written = 0;
    let skipped = 0;
    for (const item of items) {
      const symbol = item.c ?? "";
      const isIndex = symbol === "t00" || symbol === "o00";
      if (!isIndex && !NAME_BY_SYMBOL.has(symbol)) continue;
      const rawDate = item.d ?? "";
      const tradeDate =
        rawDate.length === 8
          ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
          : rawDate;
      // MIS price fallback chain. The headline z (and the pz
      // fallback) intermittently come back "-" for stocks even
      // mid-session — observed live 2026-12-03 10:48 for 0050 /
      // 2330 while the index channels kept real z values — and the
      // payload's nested trade object still carries the actual
      // last trade (trade.z at trade.t). Without this fallback the
      // refresh silently skipped most stocks and the pages kept
      // showing the previous session's close after a "successful"
      // manual refresh.
      const headline = parseTwsePrice(item.z) ?? parseTwsePrice(item.pz);
      const tradePrice =
        headline == null ? parseTwsePrice(item.trade?.z) : null;
      const latest = headline ?? tradePrice;
      // No price anywhere (common pre-open, and an occasional MIS
      // hiccup mid-session): write NO row for this symbol. A
      // null-latest snapshot would shadow the last real price in
      // readers that take the newest row, and pre-open emptiness
      // must never overwrite the previous session's close.
      if (latest == null) {
        skipped += 1;
        continue;
      }
      await db.insert(schema.quoteSnapshots).values({
        symbol,
        name: item.n ?? NAME_BY_SYMBOL.get(symbol) ?? "",
        tradeDate,
        // When the price came from the nested trade object, its
        // own trade time is the honest timestamp for that price;
        // otherwise the channel's snapshot time.
        tradeTime:
          tradePrice != null ? item.trade?.t || item.t || "" : item.t ?? "",
        open: parseTwsePrice(item.o),
        high: parseTwsePrice(item.h),
        low: parseTwsePrice(item.l),
        latest,
        prevClose: parseTwsePrice(item.y),
      });
      written += 1;
    }
    const bySymbol = await latestQuoteBySymbol(ctx);
    // A fetch that wrote nothing is a FAILED refresh, not a silent
    // success: report ok:false so the client can say so and keep
    // showing the previous prices as stale, never as updated.
    if (written === 0) {
      return {
        ok: false,
        message:
          "報價更新失敗：證交所 MIS 本次未回傳任何成交價，已保留上次成功取得的價格",
        quote: bySymbol.get("0050") ?? null,
      };
    }
    return {
      ok: true,
      message:
        skipped > 0
          ? `報價已更新（${written} 檔・${skipped} 檔本次無成交價、未更新）`
          : "報價已更新",
      quote: bySymbol.get("0050") ?? null,
    };
  } catch (err) {
    const bySymbol = await latestQuoteBySymbol(ctx);
    return {
      ok: false,
      message: `報價更新失敗：${err instanceof Error ? err.message : String(err)}`,
      quote: bySymbol.get("0050") ?? null,
    };
  }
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
    down: byPct.slice(-10).reverse().map(pick),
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

async function doRefreshMarket(
  ctx: Ctx,
  opts: { force?: boolean } = {},
): Promise<{ ok: boolean; message: string; market: MarketPayload | null }> {
  const db = ctx.db<typeof schema>();
  const stored = await loadMarket(ctx).catch(() => null);
  // Local reuse: the whole-market snapshot is a once-a-day closing
  // dataset. Skip the three OpenAPI fetches when the stored snapshot
  // already IS the latest completed session, or when it was fetched
  // within the last 30 minutes — in the post-close window where the
  // exchange has not published today's file yet, a refetch returns
  // the same older file the snapshot already holds.
  if (!opts.force) {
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
      market: stored,
    };
  }

  if (stored && tradeDate < stored.tradeDate) {
    return { ok: true, message: `來源資料較舊，沿用 ${stored.tradeDate} 收盤快照`, market: stored };
  }
  const sameSession = stored?.tradeDate === tradeDate ? stored : null;
  const payload: MarketPayload = {
    tradeDate,
    fetchedAt: new Date().toISOString(),
    breadth: {
      listedUp: listed.count ? breadth.listedUp : sameSession?.breadth.listedUp ?? null,
      listedDown: listed.count ? breadth.listedDown : sameSession?.breadth.listedDown ?? null,
      listedFlat: listed.count ? breadth.listedFlat : sameSession?.breadth.listedFlat ?? null,
      listedValueYi: listed.count ? breadth.listedValueYi : sameSession?.breadth.listedValueYi ?? null,
      otcUp: otc.count ? breadth.otcUp : sameSession?.breadth.otcUp ?? null,
      otcDown: otc.count ? breadth.otcDown : sameSession?.breadth.otcDown ?? null,
      otcFlat: otc.count ? breadth.otcFlat : sameSession?.breadth.otcFlat ?? null,
      otcValueYi: otc.count ? breadth.otcValueYi : sameSession?.breadth.otcValueYi ?? null,
    },
    sectors: sectors.some((sector) => sector.changePct != null) ? sectors : sameSession?.sectors ?? [],
    listed: listed.count ? listed : sameSession?.listed ?? listed,
    otc: otc.count ? otc : sameSession?.otc ?? otc,
  };
  await db.insert(schema.marketSnapshots).values({
    tradeDate,
    payload: JSON.stringify(payload),
  });
  return {
    ok: errors.length === 0,
    message:
      errors.length === 0
        ? "全市場資料已更新"
        : `全市場資料部分更新（${errors.join("；")}）`,
    market: payload,
  };
}

// ---------------------------------------------------------------------------
// Trade execution (ported rules)
// ---------------------------------------------------------------------------

type ExecResult = {
  ok: boolean;
  message: string;
  trade: z.infer<typeof portfolioTradeOut> | null;
};

async function executeBuy(
  ctx: Ctx,
  args: {
    date: string;
    symbol: string;
    price: number;
    shares?: number;
    mantra: string;
    note?: string | null;
  },
): Promise<ExecResult> {
  const db = ctx.db<typeof schema>();
  const state = await ensurePortfolioState(ctx);
  // Anti-replay: a trade is a fact keyed by (date, symbol, side,
  // mantra, era) — re-running the same recorded operation (e.g. a
  // re-recorded day's ops) returns the stored trade instead of
  // executing twice. The unique index on that key plus
  // onConflictDoNothing on the insert below back this pre-check
  // against races; if a race is ever lost anyway,
  // repairMantraLedgerIfTorn rebuilds cash / positions from the
  // trade rows on the next read.
  const priorBuys = await db
    .select()
    .from(schema.portfolioTrades)
    .where(
      and(
        eq(schema.portfolioTrades.date, args.date),
        eq(schema.portfolioTrades.symbol, args.symbol),
        eq(schema.portfolioTrades.side, "buy"),
        eq(schema.portfolioTrades.mantra, args.mantra),
        eq(schema.portfolioTrades.era, state.era),
      ),
    )
    .limit(1);
  const priorBuy = priorBuys[0];
  if (priorBuy) {
    return {
      ok: true,
      message: `${args.date} 買入 ${args.symbol}（口訣 ${args.mantra || "—"}）已記錄，重複執行已略過，未再次扣款。`,
      trade: toPortfolioTradeOut(priorBuy),
    };
  }
  if (MANTRA_PICK_SYMBOLS.has(args.symbol)) {
    const positionRows = await db
      .select()
      .from(schema.positions)
      .where(eq(schema.positions.symbol, args.symbol))
      .limit(1);
    const alreadyHeld = (positionRows[0]?.shares ?? 0) > 0;
    if (!alreadyHeld) {
      const allPositions = await db.select().from(schema.positions);
      const heldPicks = allPositions.filter(
        (p) => MANTRA_PICK_SYMBOLS.has(p.symbol) && p.shares > 0,
      ).length;
      if (heldPicks >= MAX_PICK_SLOTS) {
        return {
          ok: false,
          message: `任選名額已滿（最多同時持有 ${MAX_PICK_SLOTS} 檔任選標的），買入 ${args.symbol} 前須先賣掉一檔現有任選標的的全部持股，空出名額才能換股。`,
          trade: null,
        };
      }
    }
  }
  if (args.shares != null && args.shares % DEFAULT_BUY_SHARES !== 0) {
    return {
      ok: false,
      message: `買入股數 ${args.shares.toLocaleString("zh-TW")} 股不是整張（1 張 = 1,000 股），不買零股，本次不買入 ${args.symbol}。可等現金夠買整張再買，或先賣出現有持股換股。`,
      trade: null,
    };
  }
  let shares: number;
  {
    const requestedLots = Math.floor(
      (args.shares ?? DEFAULT_BUY_SHARES) / DEFAULT_BUY_SHARES,
    );
    const affordableLots = Math.floor(state.cash / (args.price * DEFAULT_BUY_SHARES));
    const lots = Math.min(requestedLots, affordableLots);
    shares = lots * DEFAULT_BUY_SHARES;
    if (shares <= 0) {
      return {
        ok: false,
        message: `現金不足買入 1 張 ${args.symbol}（1 張約 NT$${Math.round(args.price * DEFAULT_BUY_SHARES).toLocaleString("zh-TW")}，餘額 NT$${Math.floor(state.cash).toLocaleString("zh-TW")}），本次買入 0 股。可先賣出現有持股換股，或等現金夠再買（先不買）。`,
        trade: null,
      };
    }
  }
  const amount = round2(shares * args.price);
  const cashAfter = round2(state.cash - amount);
  const name = NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol;
  const now = new Date();

  const existing = await db
    .select()
    .from(schema.positions)
    .where(eq(schema.positions.symbol, args.symbol))
    .limit(1);
  const pos = existing[0];
  if (pos) {
    const totalShares = pos.shares + shares;
    const avgCost =
      Math.round(
        ((pos.avgCost * pos.shares + args.price * shares) / totalShares) *
          10000,
      ) / 10000;
    await db
      .update(schema.positions)
      .set({ shares: totalShares, avgCost, name, updatedAt: now })
      .where(eq(schema.positions.id, pos.id));
  } else {
    await db.insert(schema.positions).values({
      symbol: args.symbol,
      name,
      shares,
      avgCost: args.price,
      updatedAt: now,
    });
  }
  await db
    .update(schema.portfolioState)
    .set({ cash: cashAfter, updatedAt: now })
    .where(eq(schema.portfolioState.id, 1));
  const inserted = await db
    .insert(schema.portfolioTrades)
    .values({
      date: args.date,
      symbol: args.symbol,
      name,
      side: "buy",
      shares,
      price: args.price,
      amount,
      mantra: args.mantra,
      note: args.note ?? null,
      cashAfter,
      realizedPnl: null,
      era: state.era ?? 1,
    })
    .onConflictDoNothing()
    .returning();
  const row = inserted[0];
  return {
    ok: true,
    message: `買入 ${args.symbol} ${shares.toLocaleString("zh-TW")} 股 @ ${args.price}，金額 NT$${amount.toLocaleString("zh-TW")}，現金餘額 NT$${cashAfter.toLocaleString("zh-TW")}。`,
    trade: row ? toPortfolioTradeOut(row) : null,
  };
}

async function executeSell(
  ctx: Ctx,
  args: {
    date: string;
    symbol: string;
    price: number;
    shares?: number;
    mantra: string;
    note?: string | null;
  },
): Promise<ExecResult> {
  const db = ctx.db<typeof schema>();
  const state = await ensurePortfolioState(ctx);
  // Anti-replay, mirroring executeBuy: the same recorded sell
  // (date, symbol, side, mantra, era) returns its stored trade
  // instead of selling twice.
  const priorSells = await db
    .select()
    .from(schema.portfolioTrades)
    .where(
      and(
        eq(schema.portfolioTrades.date, args.date),
        eq(schema.portfolioTrades.symbol, args.symbol),
        eq(schema.portfolioTrades.side, "sell"),
        eq(schema.portfolioTrades.mantra, args.mantra),
        eq(schema.portfolioTrades.era, state.era),
      ),
    )
    .limit(1);
  const priorSell = priorSells[0];
  if (priorSell) {
    return {
      ok: true,
      message: `${args.date} 賣出 ${args.symbol}（口訣 ${args.mantra || "—"}）已記錄，重複執行已略過，未再次入帳。`,
      trade: toPortfolioTradeOut(priorSell),
    };
  }
  const existing = await db
    .select()
    .from(schema.positions)
    .where(eq(schema.positions.symbol, args.symbol))
    .limit(1);
  const pos = existing[0];
  if (!pos || pos.shares <= 0) {
    return {
      ok: false,
      message: `未持有 ${args.symbol}，無法賣出。`,
      trade: null,
    };
  }
  // No day trading: shares bought today are locked until the next
  // trading day.
  const todayBuys = await db
    .select()
    .from(schema.portfolioTrades)
    .where(eq(schema.portfolioTrades.symbol, args.symbol));
  const boughtToday = todayBuys
    .filter((t) => t.side === "buy" && t.date === args.date)
    .reduce((sum, t) => sum + t.shares, 0);
  const sellableToday = Math.max(0, pos.shares - boughtToday);
  const isCoreHolding = CORE_SAMPLE_SYMBOLS.has(args.symbol);
  const ruleShares = isCoreHolding
    ? pos.shares - MIN_HOLDING_SHARES
    : pos.shares;
  const shares = Math.min(ruleShares, sellableToday);
  if (shares <= 0) {
    if (boughtToday > 0 && sellableToday <= 0) {
      return {
        ok: false,
        message: `${args.symbol} 目前持有 ${pos.shares.toLocaleString("zh-TW")} 股全部是今天買進的，不當沖：當日買進不能當日賣出，最快次一交易日才能賣，本次不賣出。`,
        trade: null,
      };
    }
    return {
      ok: false,
      message: `${args.symbol} 目前只持有 ${pos.shares.toLocaleString("zh-TW")} 股，16 檔核心持股建立部位後每檔最少保留 1 張（1,000 股），本次不賣出。`,
      trade: null,
    };
  }
  const amount = round2(shares * args.price);
  const realizedPnl = round2((args.price - pos.avgCost) * shares);
  const cashAfter = round2(state.cash + amount);
  const now = new Date();

  const remaining = pos.shares - shares;
  if (remaining > 0) {
    await db
      .update(schema.positions)
      .set({ shares: remaining, updatedAt: now })
      .where(eq(schema.positions.id, pos.id));
  } else {
    await db.delete(schema.positions).where(eq(schema.positions.id, pos.id));
  }
  await db
    .update(schema.portfolioState)
    .set({ cash: cashAfter, updatedAt: now })
    .where(eq(schema.portfolioState.id, 1));
  const inserted = await db
    .insert(schema.portfolioTrades)
    .values({
      date: args.date,
      symbol: args.symbol,
      name: pos.name,
      side: "sell",
      shares,
      price: args.price,
      amount,
      mantra: args.mantra,
      note: args.note ?? null,
      cashAfter,
      realizedPnl,
      era: state.era ?? 1,
    })
    .onConflictDoNothing()
    .returning();
  const row = inserted[0];
  const lockNote =
    boughtToday > 0
      ? `（今日買進的 ${boughtToday.toLocaleString("zh-TW")} 股不當沖，今天不賣，最快次一交易日可賣）`
      : "";
  return {
    ok: true,
    message: `賣出 ${args.symbol} ${shares.toLocaleString("zh-TW")} 股 @ ${args.price}，金額 NT$${amount.toLocaleString("zh-TW")}，已實現損益 NT$${realizedPnl.toLocaleString("zh-TW")}，現金餘額 NT$${cashAfter.toLocaleString("zh-TW")}。${lockNote}`,
    trade: row ? toPortfolioTradeOut(row) : null,
  };
}

// ---------------------------------------------------------------------------
// Seed data (the exact 2026-11-27 ledger handed over for this rebuild)
// ---------------------------------------------------------------------------

// Published defaults omit user records.
const SEED_OPENING: Array<{ symbol: string; price: number }> = [];

const SEED_DAYS: ReadonlyArray<Omit<typeof schema.days.$inferInsert, "note">> = [];

const SEED_MANTRA_STATS: ReadonlyArray<typeof schema.mantraStats.$inferInsert> = [];

// ---------------------------------------------------------------------------
// Index prediction model — OUR OWN transparent implementation.
//
// Framework (output format / call rules / lock times mirror the
// reference framework; the algorithm and weights below are ours and
// are disclosed on the page — they are NOT the reference site's
// unpublished model):
//   - Predicts ONLY the next session's TAIEX direction + up-probability.
//   - Call rule: probability >= 55 -> 偏漲 (up); <= 45 -> 偏跌 (down);
//     otherwise 持平 (flat).
//   - Flat outcome band: |actual change| <= 0.3% counts as flat (our
//     own rule, aligned with the mantra sideways band; the reference
//     site does not publish its tolerance).
//   - Base rate: up-day share of the prior 100 sessions.
//   - Adjustments (percentage points, capped):
//       5-day momentum:        +1.5 pp per +1% (cap +/-6)
//       close vs 20-day MA:    +1.0 pp per +1% (cap +/-5)
//       foreign + trust net:   +0.15 pp per NT$1bn (10億) (cap +/-5) [chips]
//       margin balance change: -1.0 pp per +50k lots (cap +/-3) [chips]
//       TX options P/C OI:     +(50 - ratio%) x 0.1 pp (cap +/-4)
//       TX futures night session: +3 pp per +1% night move vs the
//         day session's settlement (cap +/-4) [TAIFEX DailyMarketReportFut]
//       US majors overnight (S&P 500 / Nasdaq / Dow mean change):
//         +2 pp per +1% (cap +/-5) [Yahoo Finance]
//       KOSPI + Nikkei 225 latest change (mean): +1.5 pp per +1%
//         (cap +/-4) [Yahoo Finance]
//   - Retrained (weights re-checked) every 5 trading days by design.
// Backtest: the technical sub-model only (base rate + momentum + MA)
// replayed over the last 60 sessions — historical chips/PCR series
// are not available, and the page says so. Control groups, all scored
// with the same three-way rules: (A) always call up （固定猜漲）;
// (B) carry the previous session's direction （沿用前一日方向）;
// (C) fixed call from the prior 100-day up-ratio.
// ---------------------------------------------------------------------------

const FLAT_BAND = 0.3;

type IndexDay = {
  date: string;
  close: number;
  changePct: number;
  // Listed-market total trade value that day, NT$ 億 (FMTQIK 成交金額）.
  valueYi: number | null;
};

// fetchIndexHistory result cache + in-flight dedupe (architecture
// fix #3): the cache key covers the month count and the exact month
// list, so a new month rolls the key over on its own. Only a
// complete series is cached (>= 30 days for the 7-month pull,
// >= 130 for the 14-month pull) — a truncated pull must not freeze
// a short series in place for 10 minutes.
let indexHistoryCache: {
  key: string;
  at: number;
  days: IndexDay[];
} | null = null;
const indexHistoryInflight = new Map<string, Promise<IndexDay[]>>();

async function fetchIndexHistory(monthCount = 7): Promise<IndexDay[]> {
  // FMTQIK returns one month per call; pull the last 7 months to
  // cover 100 base-rate days + 60 backtest days + buffers. 方法 6
  // (weekly expectation) passes 14 so its 120-session window still
  // leaves dozens of weekly backtest samples.
  // Month list derived from the Taipei calendar (taipeiNowParts is
  // the canonical "today" source), computed with pure string /
  // integer arithmetic so the server's own timezone never shifts
  // the month boundary.
  const [tpYear = 2026, tpMonth = 1] = taipeiNowParts()
    .today.slice(0, 7)
    .split("-")
    .map(Number);
  const months: string[] = [];
  for (let i = 0; i < monthCount; i++) {
    const total = tpYear * 12 + (tpMonth - 1) - i;
    const y = Math.floor(total / 12);
    const m = (total % 12) + 1;
    months.push(`${y}${String(m).padStart(2, "0")}01`);
  }
  const cacheKey = `${monthCount}|${months.join(",")}`;
  if (
    indexHistoryCache &&
    indexHistoryCache.key === cacheKey &&
    Date.now() - indexHistoryCache.at < INTL_CACHE_MS
  ) {
    return indexHistoryCache.days;
  }
  const inflight = indexHistoryInflight.get(cacheKey);
  if (inflight) return inflight;
  const promise = (async () => {
    try {
      const days = await fetchIndexHistoryUncached(months);
      const minDays = monthCount >= 14 ? 130 : 30;
      if (days.length >= minDays) {
        indexHistoryCache = { key: cacheKey, at: Date.now(), days };
      }
      return days;
    } finally {
      indexHistoryInflight.delete(cacheKey);
    }
  })();
  indexHistoryInflight.set(cacheKey, promise);
  return promise;
}

async function fetchIndexHistoryUncached(
  months: string[],
): Promise<IndexDay[]> {
  const byDate = new Map<string, IndexDay>();
  // Fetch the months in parallel: sequentially this took ~10s+ and
  // the Today page's prediction card sat on its loading state.
  const fetchMonth = async (dateParam: string) => {
    try {
      return (await fetchJson(
        `https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?date=${dateParam}&response=json`,
        15000,
      )) as { data?: string[][] };
    } catch {
      return null;
    }
  };
  const payloads = await Promise.all(months.map(fetchMonth));
  // One retry pass for failed months. A silently dropped month
  // truncates the series at that month's end (this is how the
  // 2026-11-30 preliminary method lock ended up computed from a
  // series ending 2026-10-30: the November table failed inside a
  // parallel burst and the truncation passed every downstream
  // freshness check, because they all compared against the same
  // truncated asOf). The lock-time gates in lockMethodPredictions /
  // lockPrediction are the hard guard; this retry makes the
  // truncation itself unlikely.
  for (let i = 0; i < months.length; i++) {
    if (payloads[i] == null) {
      const dateParam = months[i];
      if (dateParam) payloads[i] = await fetchMonth(dateParam);
    }
  }
  for (const data of payloads) {
    for (const row of data?.data ?? []) {
      const rawDate = row[0] ?? "";
      const close = parseNum(row[4]);
      const changePts = parseNum(row[5]);
      if (!rawDate || close == null || changePts == null) continue;
      const parts = rawDate.split("/");
      if (parts.length !== 3) continue;
      const iso = `${Number(parts[0]) + 1911}-${parts[1]}-${parts[2]}`;
      const prev = close - changePts;
      const changePct = prev > 0 ? Math.round((changePts / prev) * 10000) / 100 : 0;
      const valueRaw = parseNum(row[2]);
      byDate.set(iso, {
        date: iso,
        close,
        changePct,
        valueYi: valueRaw != null ? Math.round((valueRaw / 1e8) * 100) / 100 : null,
      });
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function upRatio(days: IndexDay[]): number {
  if (days.length === 0) return 50;
  const ups = days.filter((d) => d.changePct > 0).length;
  return (ups / days.length) * 100;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/** 方法 1 technical sub-model weights — the defaults ARE the
 *  long-standing disclosed values; callers that run under the user's
 *  tuned parameters （方法 1 panel) pass them in explicitly. Callers
 *  outside the prediction tracks (the sim-trading gp_model account,
 *  the daily report's sub-model line) pass nothing and keep the
 *  defaults, so their behavior never changes with the panel. */
type TechSubParams = {
  baseWindow: number;
  momWeight: number;
  momCap: number;
  devWeight: number;
  devCap: number;
};

const TECH_SUB_DEFAULTS: TechSubParams = {
  baseWindow: 100,
  momWeight: 1.5,
  momCap: 6,
  devWeight: 1.0,
  devCap: 5,
};

function techProbability(
  history: IndexDay[],
  endIdx: number,
  p: TechSubParams = TECH_SUB_DEFAULTS,
): number {
  // Probability for the session AFTER history[endIdx], using only
  // data up to and including endIdx.
  const upto = history.slice(0, endIdx + 1);
  const last = upto[upto.length - 1];
  if (!last) return 50;
  const base = upRatio(upto.slice(-p.baseWindow));
  let adj = 0;
  if (upto.length >= 6) {
    const ref = upto[upto.length - 6];
    if (ref) {
      const mom5 = ((last.close - ref.close) / ref.close) * 100;
      adj += clamp(mom5 * p.momWeight, -p.momCap, p.momCap);
    }
  }
  if (upto.length >= 20) {
    const ma20 =
      upto.slice(-20).reduce((s, d) => s + d.close, 0) / 20;
    const dev = ((last.close - ma20) / ma20) * 100;
    adj += clamp(dev * p.devWeight, -p.devCap, p.devCap);
  }
  return clamp(base + adj, 5, 95);
}

function callOf(probability: number): "up" | "down" | "flat" {
  return callOfP(probability, 55, 45);
}

/** Direction call under explicit up/down probability thresholds —
 *  the shared rule is >= upThreshold 偏漲， <= downThreshold 偏跌，
 *  otherwise 持平； the defaults (55 / 45) are the long-standing
 *  values every track used before per-method tuning existed. */
function callOfP(
  probability: number,
  upThreshold: number,
  downThreshold: number,
): "up" | "down" | "flat" {
  if (probability >= upThreshold) return "up";
  if (probability <= downThreshold) return "down";
  return "flat";
}

function outcomeClass(changePct: number): "up" | "down" | "flat" {
  if (changePct > FLAT_BAND) return "up";
  if (changePct < -FLAT_BAND) return "down";
  return "flat";
}

// ---------------------------------------------------------------------------
// Method parameters （八法參數・手動調整＋自動優化， added 2026-12-08)
//
// Every prediction method on the 成績 page exposes its key numeric
// parameters: the user can edit them by hand (updateMethodParams),
// and runParamOptimization periodically searches historical replays
// for the parameter set with the best hit rate, guarded three ways:
//   1. A method with fewer than 20 graded locked trading days never
//      has its parameters changed by the optimizer (manual edits
//      are the user's own call and are not gated).
//   2. Candidates are chosen on the FIRST part of the replay window
//      and must beat the current parameters on the LATER part
//      (walk-forward validation) before anything moves — a set that
//      only wins in-sample is reported as 未通過驗證 and dropped.
//   3. A large move (any single parameter travelling >= 25% of its
//      allowed range, or the summed normalized distance >= 0.5) is
//      stored as a pending proposal on the 成績 page and applies
//      only after the user approves it; small moves apply at once.
//      Both paths write a method_param_log row with the evidence.
// Defaults below are exactly the values the methods have always run
// with, so an untouched artifact behaves identically. Parameters
// steer future trials / locks / backtest replays only: stored lock
// rows, grades and the mantra ledger are never rewritten.

type MethodKey =
  | "gp"
  | "mantra"
  | "tech"
  | "arima"
  | "lstm"
  | "weekly"
  | "hht"
  | "bbands";
const METHOD_KEYS: MethodKey[] = [
  "gp",
  "mantra",
  "tech",
  "arima",
  "lstm",
  "weekly",
  "hht",
  "bbands",
];

type ParamDef = {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  def: number;
  decimals: number;
};

const METHOD_PARAM_DEFS: Record<
  MethodKey,
  { label: string; note: string; defs: ParamDef[] }
> = {
  gp: {
    label: "方法 1・大盤預測模型",
    note: "可調的是能逐日回測的技術子模型（基準上漲比例天數、5 日動能與月線乖離的權重／上限）與方向門檻；籌碼、融資、選擇權、台指期夜盤與國際指數訊號沒有歷史序列可回測，權重維持固定並逐項公開於試算的訊號明細。",
    defs: [
      { key: "baseWindow", label: "基準天數（近 N 日上漲比例）", min: 40, max: 200, step: 5, def: 100, decimals: 0 },
      { key: "momWeight", label: "5 日動能權重（每 +1% 加幾點）", min: 0, max: 3, step: 0.1, def: 1.5, decimals: 1 },
      { key: "momCap", label: "動能調整上限（±百分點）", min: 2, max: 12, step: 0.5, def: 6, decimals: 1 },
      { key: "devWeight", label: "月線乖離權重（每 +1% 加幾點）", min: 0, max: 3, step: 0.1, def: 1, decimals: 1 },
      { key: "devCap", label: "乖離調整上限（±百分點）", min: 1, max: 10, step: 0.5, def: 5, decimals: 1 },
      { key: "upThreshold", label: "偏漲門檻（機率 ≥）", min: 51, max: 70, step: 1, def: 55, decimals: 0 },
      { key: "downThreshold", label: "偏跌門檻（機率 ≤）", min: 30, max: 49, step: 1, def: 45, decimals: 0 },
    ],
  },
  mantra: {
    label: "方法 2・口訣預測",
    note: "影響歷史回測的日線近似判定（大漲／大跌門檻、橫盤帶）；每日即時判斷依口訣原文與盤中情境，不受參數影響。參數變更後，回測快照要重新計算才會反映新參數。",
    defs: [
      { key: "bigMove", label: "大漲／大跌門檻（%）", min: 0.5, max: 2, step: 0.1, def: 1, decimals: 1 },
      { key: "flatBand", label: "橫盤／持平帶（±%）", min: 0.1, max: 0.6, step: 0.05, def: 0.3, decimals: 2 },
    ],
  },
  tech: {
    label: "方法 3・技術指標投票",
    note: "每淨票百分點與偏漲／偏跌門檻共同決定要幾票才出方向；RSI 與布林 %B 門檻決定該票怎麼投；國際票門檻是美股／日經／KOSPI 漲跌超過多少才算一票（KD、MACD、均線三票的規則沒有可調門檻）。",
    defs: [
      { key: "ppPerVote", label: "每淨票百分點", min: 2, max: 10, step: 0.5, def: 5, decimals: 1 },
      { key: "upThreshold", label: "偏漲門檻（機率 ≥）", min: 51, max: 70, step: 1, def: 55, decimals: 0 },
      { key: "downThreshold", label: "偏跌門檻（機率 ≤）", min: 30, max: 49, step: 1, def: 45, decimals: 0 },
      { key: "rsiUp", label: "RSI 偏漲門檻（≥）", min: 50, max: 70, step: 1, def: 55, decimals: 0 },
      { key: "rsiDown", label: "RSI 偏跌門檻（≤）", min: 30, max: 50, step: 1, def: 45, decimals: 0 },
      { key: "bbThreshold", label: "布林 %B 門檻（>）", min: 0.3, max: 0.7, step: 0.05, def: 0.5, decimals: 2 },
      { key: "intlBand", label: "國際票門檻（±%）", min: 0.1, max: 1, step: 0.05, def: 0.3, decimals: 2 },
    ],
  },
  arima: {
    label: "方法 4・ARIMAX 統計基準",
    note: "階數上限決定 AIC 在多大的 (p, q) 範圍內選階；配適視窗是估計時最多用多少筆收盤差分。配適視窗在 160 日滾動回測裡幾乎不 binding（回測視窗本身只有 160 日），因此不在自動優化的搜尋範圍，只影響即時配適與鎖定。",
    defs: [
      { key: "maxP", label: "AR 階數上限 p", min: 0, max: 4, step: 1, def: 2, decimals: 0 },
      { key: "maxQ", label: "MA 階數上限 q", min: 0, max: 4, step: 1, def: 2, decimals: 0 },
      { key: "fitWindow", label: "配適視窗（差分筆數）", min: 120, max: 400, step: 10, def: 250, decimals: 0 },
    ],
  },
  lstm: {
    label: "方法 5・LSTM 深度學習",
    note: "序列視窗是每次鎖定時餵給 AI 的最近交易日數（收盤、漲跌、K、D、RSI、MACD 柱、MA5、MA20）。AI 預測無法回放歷史，自動優化不適用於本方法，僅支援手動調整。",
    defs: [
      { key: "windowDays", label: "序列視窗（交易日）", min: 15, max: 60, step: 1, def: 30, decimals: 0 },
    ],
  },
  weekly: {
    label: "方法 6・週期望值預測",
    note: "兩個窗口長度決定各用多少個交易日的週漲幅算期望值（短窗口自動保持小於長窗口）；持平帶寬決定期望值多接近 0 算持平，也用於本方法的驗收口徑。參數變更影響之後的鎖定與驗收，已驗收的紀錄不重算。",
    defs: [
      { key: "windowA", label: "短窗口（交易日）", min: 30, max: 120, step: 5, def: 60, decimals: 0 },
      { key: "windowB", label: "長窗口（交易日）", min: 60, max: 240, step: 5, def: 120, decimals: 0 },
      { key: "flatBand", label: "持平帶寬（±%）", min: 0.1, max: 1, step: 0.05, def: 0.3, decimals: 2 },
    ],
  },
  hht: {
    label: "方法 7・HHT 週期預測",
    note: "分解窗口與 IMF 個數上限決定 EMD 怎麼拆解指數序列；機率映射幅度決定能量加權方向分數（−1~+1）換算成上漲機率的倍率；偏漲／偏跌門檻沿用全站共同規則。已鎖定的紀錄不因參數變更重算。",
    defs: [
      { key: "windowDays", label: "分解窗口（交易日）", min: 100, max: 250, step: 10, def: 160, decimals: 0 },
      { key: "maxImfs", label: "IMF 個數上限", min: 4, max: 8, step: 1, def: 6, decimals: 0 },
      { key: "probScale", label: "機率映射幅度（分數 ×N）", min: 10, max: 50, step: 5, def: 30, decimals: 0 },
      { key: "upThreshold", label: "偏漲門檻（機率 ≥）", min: 51, max: 70, step: 1, def: 55, decimals: 0 },
      { key: "downThreshold", label: "偏跌門檻（機率 ≤）", min: 30, max: 49, step: 1, def: 45, decimals: 0 },
    ],
  },
  bbands: {
    label: "布林通道策略（方法8・布林帶均值回歸）",
    note: "與模擬交易的布林帶帳戶同一套規則（範本預設 20 日、2σ，母體標準差）：加權指數收盤下穿下軌視為超賣、預期反彈記偏漲；上穿上軌視為超買、預期拉回記偏跌；未穿越記持平（機率 50%）。穿越日的機率依收盤超出軌道的距離（以 σ 為單位）縮放。週期與倍數可在模擬帳戶與本方法各自調整，互不影響；已鎖定的紀錄不因參數變更重算。",
    defs: [
      { key: "bbPeriod", label: "布林帶週期（交易日）", min: 5, max: 60, step: 1, def: 20, decimals: 0 },
      { key: "bbMult", label: "標準差倍數（σ）", min: 0.5, max: 4, step: 0.1, def: 2, decimals: 1 },
    ],
  },
};

type MethodParams = Record<string, number>;

function defaultMethodParams(method: MethodKey): MethodParams {
  const out: MethodParams = {};
  for (const d of METHOD_PARAM_DEFS[method].defs) out[d.key] = d.def;
  return out;
}

/** Clamp / snap an arbitrary stored or submitted parameter object to
 *  the method's declared ranges; unknown keys are dropped and
 *  missing keys fall back to the defaults. */
function sanitizeMethodParams(method: MethodKey, raw: unknown): MethodParams {
  const out = defaultMethodParams(method);
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    for (const d of METHOD_PARAM_DEFS[method].defs) {
      const v = rec[d.key];
      if (typeof v === "number" && Number.isFinite(v)) {
        const clamped = clamp(v, d.min, d.max);
        const steps = Math.round((clamped - d.min) / d.step);
        out[d.key] = Math.round((d.min + steps * d.step) * 1000) / 1000;
      }
    }
  }
  if (method === "weekly") {
    const a = out.windowA ?? 60;
    const b = out.windowB ?? 120;
    if (a >= b) out.windowA = Math.max(30, b - 5);
  }
  return out;
}

function paramsFingerprint(params: MethodParams): string {
  return Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k] ?? ""}`)
    .join(",");
}

function parseParamsJson(text: string | null | undefined): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function loadMethodParams(
  ctx: Ctx,
): Promise<Record<MethodKey, MethodParams>> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.methodParams);
  const out = {} as Record<MethodKey, MethodParams>;
  for (const m of METHOD_KEYS) {
    const row = rows.find((r) => r.method === m);
    out[m] = sanitizeMethodParams(m, row ? parseParamsJson(row.params) : null);
  }
  return out;
}

/** Upsert the method_params row for one method (creating it from the
 *  defaults on first write) and apply the given field patch. */
async function patchMethodParamsRow(
  ctx: Ctx,
  method: MethodKey,
  patch: Partial<{
    params: string;
    pendingParams: string | null;
    pendingNote: string;
    pendingAt: Date | null;
    lastRunNote: string;
    lastRunAt: Date | null;
  }>,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const existing = await db
    .select()
    .from(schema.methodParams)
    .where(eq(schema.methodParams.method, method))
    .limit(1);
  if (existing[0]) {
    await db
      .update(schema.methodParams)
      .set({ ...patch, updatedAt: now })
      .where(eq(schema.methodParams.method, method));
  } else {
    await db.insert(schema.methodParams).values({
      method,
      params: JSON.stringify(defaultMethodParams(method)),
      ...patch,
      updatedAt: now,
    });
  }
}

async function logMethodParamChange(
  ctx: Ctx,
  method: MethodKey,
  source: "manual" | "auto" | "pending" | "approve" | "reject",
  before: MethodParams,
  after: MethodParams,
  note: string,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db.insert(schema.methodParamLog).values({
    method,
    source,
    before: JSON.stringify(before),
    after: JSON.stringify(after),
    note,
  });
}

/** Graded locked evidence per method, in trading days: distinct
 *  graded final-lock dates for the daily tracks, graded mantra
 *  record days for 方法 2， and graded weekly locks × 5 sessions for
 *  方法 6. The optimizer's 20-day guard reads this. */
async function countLockedDays(
  ctx: Ctx,
): Promise<Record<MethodKey, number>> {
  const db = ctx.db<typeof schema>();
  const gpRows = await db
    .select()
    .from(schema.marketPredictions)
    .where(
      and(
        eq(schema.marketPredictions.kind, "final"),
        isNotNull(schema.marketPredictions.outcome),
      ),
    );
  const mpRows = await db
    .select()
    .from(schema.methodPredictions)
    .where(
      and(
        eq(schema.methodPredictions.kind, "final"),
        isNotNull(schema.methodPredictions.outcome),
        isNull(schema.methodPredictions.dataQuality),
      ),
    );
  const mantraRows = await db
    .select()
    .from(schema.mantraStats)
    .where(eq(schema.mantraStats.era, (await ensurePortfolioState(ctx)).era));
  const weeklyRows = await db
    .select()
    .from(schema.weeklyPredictions)
    .where(isNotNull(schema.weeklyPredictions.outcome));
  const mpCount = (m: string) =>
    new Set(mpRows.filter((r) => r.method === m).map((r) => r.date)).size;
  return {
    gp: new Set(gpRows.map((r) => r.date)).size,
    mantra: new Set(mantraRows.map((r) => r.date)).size,
    tech: mpCount("tech"),
    arima: mpCount("arima"),
    lstm: mpCount("lstm"),
    weekly: weeklyRows.length * 5,
    hht: mpCount("hht"),
    bbands: mpCount("bbands"),
  };
}

const LOCKED_DAYS_GUARD = 20;

/** Normalized parameter distance: per-parameter travel as a share of
 *  its allowed range. A move is "large" (needs the user's approval)
 *  when any single parameter travels >= 25% of its range or the
 *  summed travel reaches 0.5. */
function paramMoveSize(
  method: MethodKey,
  a: MethodParams,
  b: MethodParams,
): { total: number; maxSingle: number; large: boolean } {
  let total = 0;
  let maxSingle = 0;
  for (const d of METHOD_PARAM_DEFS[method].defs) {
    const dist =
      Math.abs((a[d.key] ?? d.def) - (b[d.key] ?? d.def)) / (d.max - d.min);
    total += dist;
    if (dist > maxSingle) maxSingle = dist;
  }
  return { total, maxSingle, large: maxSingle >= 0.25 || total >= 0.5 };
}

// --- Optimizer scoring -----------------------------------------------------

type ProbSample = {
  date: string;
  probability: number;
  actualChangePct: number;
};

/** Binary (directional-call) + three-way hit rates of a probability
 *  sample set under explicit call thresholds. The actual side keeps
 *  the shared ±0.3% grading band (gradeOutcome), exactly like the
 *  locked-record grading. */
function scoreProbSamples(
  samples: ProbSample[],
  upThreshold: number,
  downThreshold: number,
): { binaryRate: number | null; binaryTotal: number; threeRate: number | null } {
  let binHits = 0;
  let binTotal = 0;
  let threeHits = 0;
  for (const s of samples) {
    const call = callOfP(s.probability, upThreshold, downThreshold);
    if (gradeOutcome(call, s.actualChangePct) === "right") threeHits += 1;
    if (call !== "flat") {
      binTotal += 1;
      if (
        (call === "up" && s.actualChangePct > 0) ||
        (call === "down" && s.actualChangePct < 0)
      ) {
        binHits += 1;
      }
    }
  }
  const rate = (h: number, t: number) =>
    t > 0 ? Math.round((h / t) * 1000) / 10 : null;
  return {
    binaryRate: rate(binHits, binTotal),
    binaryTotal: binTotal,
    threeRate: rate(threeHits, samples.length),
  };
}

type OptSearchResult = {
  candidate: MethodParams;
  // Selection-segment score of the candidate (binary hit rate, %).
  selectRate: number | null;
  // Validation-segment binary rates: candidate vs current params.
  validCandRate: number | null;
  validCurrRate: number | null;
  // Directional samples behind the validation rates.
  validCandTotal: number;
  validCurrTotal: number;
  // Extra evidence line for the log note (e.g. three-way rates).
  detail: string;
};

const WF_SPLIT = 0.6;

function splitSamples<T>(samples: T[]): { a: T[]; b: T[] } {
  const cut = Math.max(1, Math.floor(samples.length * WF_SPLIT));
  return { a: samples.slice(0, cut), b: samples.slice(cut) };
}

/** 方法 1 search: grid over (baseWindow × momWeight × devWeight) on
 *  ~14 months of FMTQIK history; the call thresholds are tuned in a
 *  second stage over the same selection segment. Adjustment caps
 *  stay at the current values (they bind rarely and searching them
 *  too would multiply the grid). */
async function searchGpParams(
  current: MethodParams,
): Promise<OptSearchResult | null> {
  const history = await fetchIndexHistory(14);
  if (history.length < 180) return null;
  const sub = (p: MethodParams): TechSubParams => ({
    baseWindow: p.baseWindow ?? 100,
    momWeight: p.momWeight ?? 1.5,
    momCap: p.momCap ?? 6,
    devWeight: p.devWeight ?? 1,
    devCap: p.devCap ?? 5,
  });
  const probsFor = (p: MethodParams): ProbSample[] => {
    const out: ProbSample[] = [];
    for (let i = 130; i < history.length; i++) {
      const day = history[i];
      if (!day) continue;
      out.push({
        date: day.date,
        probability: techProbability(history, i - 1, sub(p)),
        actualChangePct: day.changePct,
      });
    }
    return out;
  };
  const thresholdPairs: Array<[number, number]> = [
    [current.upThreshold ?? 55, current.downThreshold ?? 45],
    [55, 45],
    [58, 42],
    [52, 48],
  ];
  const seenPairs = new Set<string>();
  const pairs = thresholdPairs.filter(([u, d]) => {
    const k = `${u}/${d}`;
    if (seenPairs.has(k)) return false;
    seenPairs.add(k);
    return true;
  });
  let best: {
    params: MethodParams;
    aBin: number;
    aThree: number;
    dist: number;
  } | null = null;
  for (const baseWindow of [60, 100, 140]) {
    for (const momWeight of [1.0, 1.5, 2.0]) {
      for (const devWeight of [0.5, 1.0, 1.5]) {
        const combo: MethodParams = {
          ...current,
          baseWindow,
          momWeight,
          devWeight,
        };
        const { a } = splitSamples(probsFor(combo));
        for (const [u, d] of pairs) {
          const s = scoreProbSamples(a, u, d);
          if (s.binaryRate == null) continue;
          const full: MethodParams = { ...combo, upThreshold: u, downThreshold: d };
          const dist = paramMoveSize("gp", current, full).total;
          const better =
            best == null ||
            s.binaryRate > best.aBin ||
            (s.binaryRate === best.aBin &&
              (s.threeRate ?? 0) > best.aThree) ||
            (s.binaryRate === best.aBin &&
              (s.threeRate ?? 0) === best.aThree &&
              dist < best.dist);
          if (better) {
            best = {
              params: full,
              aBin: s.binaryRate,
              aThree: s.threeRate ?? 0,
              dist,
            };
          }
        }
      }
    }
  }
  if (!best) return null;
  const candB = scoreProbSamples(
    splitSamples(probsFor(best.params)).b,
    best.params.upThreshold ?? 55,
    best.params.downThreshold ?? 45,
  );
  const currB = scoreProbSamples(
    splitSamples(probsFor(current)).b,
    current.upThreshold ?? 55,
    current.downThreshold ?? 45,
  );
  return {
    candidate: best.params,
    selectRate: best.aBin,
    validCandRate: candB.binaryRate,
    validCurrRate: currB.binaryRate,
    validCandTotal: candB.binaryTotal,
    validCurrTotal: currB.binaryTotal,
    detail: `選參段三向命中率 ${best.aThree}%`,
  };
}

/** 方法 3 search: grid over (ppPerVote × RSI pair × intlBand) on the
 *  7-month history with the same indicator series and international
 *  votes the live trial uses; thresholds tuned in stage two. The
 *  Bollinger %B threshold stays at its current value. */
async function searchTechParams(
  current: MethodParams,
): Promise<OptSearchResult | null> {
  const history = await fetchIndexHistory();
  if (history.length < 110) return null;
  const closes = history.map((h) => h.close);
  const series = computeIndicatorSeries(closes);
  const intl = await fetchIntlIndices().catch(() => [] as IntlIndexData[]);
  type Row = {
    date: string;
    actualChangePct: number;
    set: IndicatorSet;
    targetDate: string;
    asOf: string;
  };
  const rows: Row[] = [];
  for (let i = 45; i < history.length; i++) {
    const set = series.sets[i - 1];
    const day = history[i];
    const prevDay = history[i - 1];
    if (!set || !day || !prevDay) continue;
    rows.push({
      date: day.date,
      actualChangePct: day.changePct,
      set,
      targetDate: day.date,
      asOf: prevDay.date,
    });
  }
  if (rows.length < 60) return null;
  const probsFor = (p: MethodParams): ProbSample[] =>
    rows.map((r) => ({
      date: r.date,
      probability: techCallOf(
        [
          ...techVotes(r.set, p),
          ...intlVotes(intl, r.targetDate, r.asOf, p.intlBand ?? INTL_VOTE_BAND),
        ],
        p.ppPerVote ?? 5,
      ).probability,
      actualChangePct: r.actualChangePct,
    }));
  const thresholdPairs: Array<[number, number]> = [
    [current.upThreshold ?? 55, current.downThreshold ?? 45],
    [55, 45],
    [58, 42],
    [52, 48],
  ];
  const seenPairs = new Set<string>();
  const pairs = thresholdPairs.filter(([u, d]) => {
    const k = `${u}/${d}`;
    if (seenPairs.has(k)) return false;
    seenPairs.add(k);
    return true;
  });
  const rsiPairs: Array<[number, number]> = [
    [55, 45],
    [60, 40],
    [52, 48],
  ];
  let best: {
    params: MethodParams;
    aBin: number;
    aThree: number;
    dist: number;
  } | null = null;
  for (const ppPerVote of [3, 5, 7]) {
    for (const [rsiUp, rsiDown] of rsiPairs) {
      for (const intlBand of [0.2, 0.3, 0.5]) {
        const combo: MethodParams = { ...current, ppPerVote, rsiUp, rsiDown, intlBand };
        const { a } = splitSamples(probsFor(combo));
        for (const [u, d] of pairs) {
          const s = scoreProbSamples(a, u, d);
          if (s.binaryRate == null) continue;
          const full: MethodParams = { ...combo, upThreshold: u, downThreshold: d };
          const dist = paramMoveSize("tech", current, full).total;
          const better =
            best == null ||
            s.binaryRate > best.aBin ||
            (s.binaryRate === best.aBin && (s.threeRate ?? 0) > best.aThree) ||
            (s.binaryRate === best.aBin &&
              (s.threeRate ?? 0) === best.aThree &&
              dist < best.dist);
          if (better) {
            best = { params: full, aBin: s.binaryRate, aThree: s.threeRate ?? 0, dist };
          }
        }
      }
    }
  }
  if (!best) return null;
  const candB = scoreProbSamples(
    splitSamples(probsFor(best.params)).b,
    best.params.upThreshold ?? 55,
    best.params.downThreshold ?? 45,
  );
  const currB = scoreProbSamples(
    splitSamples(probsFor(current)).b,
    current.upThreshold ?? 55,
    current.downThreshold ?? 45,
  );
  return {
    candidate: best.params,
    selectRate: best.aBin,
    validCandRate: candB.binaryRate,
    validCurrRate: currB.binaryRate,
    validCandTotal: candB.binaryTotal,
    validCurrTotal: currB.binaryTotal,
    detail: `選參段三向命中率 ${best.aThree}%`,
  };
}

/** 方法 4 search: grid over the (p, q) order caps, refitting on a
 *  rolling 160-session window over the last ~44 sessions — the same
 *  replay shape as the track's own backtest. fitWindow is excluded
 *  (see the method's parameter note). */
async function searchArimaParams(
  current: MethodParams,
): Promise<OptSearchResult | null> {
  const history = await fetchIndexHistory();
  if (history.length < 130) return null;
  const closes = history.map((h) => h.close);
  const intl = await fetchIntlIndices().catch(() => [] as IntlIndexData[]);
  const exogByIndex = buildExogByIndex(intl, history);
  const combos: Array<{ maxP: number; maxQ: number }> = [
    { maxP: 2, maxQ: 2 },
    { maxP: 3, maxQ: 2 },
    { maxP: 2, maxQ: 3 },
    { maxP: 3, maxQ: 3 },
    { maxP: 1, maxQ: 1 },
    { maxP: 4, maxQ: 2 },
  ];
  const probsFor = (maxP: number, maxQ: number): ProbSample[] => {
    const out: ProbSample[] = [];
    for (let i = history.length - 44; i < history.length; i++) {
      const day = history[i];
      if (!day || i < 40) continue;
      const start = Math.max(0, i - 160);
      const fit = fitArima(
        closes.slice(start, i),
        exogByIndex.slice(start, i),
        exogByIndex[i] ?? null,
        { maxP, maxQ, maxDiffs: 250 },
      );
      if (!fit) continue;
      out.push({
        date: day.date,
        probability: fit.probability,
        actualChangePct: day.changePct,
      });
    }
    return out;
  };
  let best: {
    params: MethodParams;
    aBin: number;
    aThree: number;
    dist: number;
  } | null = null;
  for (const c of combos) {
    const { a } = splitSamples(probsFor(c.maxP, c.maxQ));
    const s = scoreProbSamples(a, 55, 45);
    if (s.binaryRate == null) continue;
    const full: MethodParams = { ...current, maxP: c.maxP, maxQ: c.maxQ };
    const dist = paramMoveSize("arima", current, full).total;
    const better =
      best == null ||
      s.binaryRate > best.aBin ||
      (s.binaryRate === best.aBin && (s.threeRate ?? 0) > best.aThree) ||
      (s.binaryRate === best.aBin &&
        (s.threeRate ?? 0) === best.aThree &&
        dist < best.dist);
    if (better) {
      best = { params: full, aBin: s.binaryRate, aThree: s.threeRate ?? 0, dist };
    }
  }
  if (!best) return null;
  const candSamples = probsFor(best.params.maxP ?? 2, best.params.maxQ ?? 2);
  const currSamples = probsFor(current.maxP ?? 2, current.maxQ ?? 2);
  const candB = scoreProbSamples(splitSamples(candSamples).b, 55, 45);
  const currB = scoreProbSamples(splitSamples(currSamples).b, 55, 45);
  return {
    candidate: best.params,
    selectRate: best.aBin,
    validCandRate: candB.binaryRate,
    validCurrRate: currB.binaryRate,
    validCandTotal: candB.binaryTotal,
    validCurrTotal: currB.binaryTotal,
    detail: `選參段三向命中率 ${best.aThree}%`,
  };
}

/** 方法 6 search: grid over (windowA × windowB × flatBand); a combo
 *  is scored by the mean of its two windows' hit rates, each window
 *  replayed week by week exactly like the live computation. */
async function searchWeeklyParams(
  current: MethodParams,
): Promise<OptSearchResult | null> {
  const history = await fetchIndexHistory(14);
  if (history.length < 220) return null;
  const weeks = buildWeeks(history);
  const lastWeek = weeks[weeks.length - 1];
  const asOf = history[history.length - 1]?.date ?? "";
  if (!lastWeek) return null;
  type DirSample = {
    date: string;
    direction: "up" | "down" | "flat";
    actualChangePct: number;
  };
  const samplesFor = (windowDays: number, band: number): DirSample[] => {
    const out: DirSample[] = [];
    for (let k = 0; k + 1 < weeks.length; k++) {
      const wk = weeks[k];
      const next = weeks[k + 1];
      if (!wk || !next || next.changePct == null) continue;
      if (next === lastWeek && asOf < next.friday) continue;
      const e = weeklyExpectation(weeks, wk.lastIndex, windowDays);
      if (!e) continue;
      out.push({
        date: next.lastDate,
        direction: bandClass(e.expectedPct, band),
        actualChangePct: next.changePct,
      });
    }
    return out;
  };
  const scoreDir = (
    samples: DirSample[],
    band: number,
  ): { binaryRate: number | null; binaryTotal: number; threeRate: number | null } => {
    let binHits = 0;
    let binTotal = 0;
    let threeHits = 0;
    for (const s of samples) {
      if (gradeOutcomeBand(s.direction, s.actualChangePct, band) === "right") {
        threeHits += 1;
      }
      if (s.direction !== "flat") {
        binTotal += 1;
        if (
          (s.direction === "up" && s.actualChangePct > 0) ||
          (s.direction === "down" && s.actualChangePct < 0)
        ) {
          binHits += 1;
        }
      }
    }
    const rate = (h: number, t: number) =>
      t > 0 ? Math.round((h / t) * 1000) / 10 : null;
    return {
      binaryRate: rate(binHits, binTotal),
      binaryTotal: binTotal,
      threeRate: rate(threeHits, samples.length),
    };
  };
  // Mean of the two windows' binary rates on one segment; null when
  // either window has no directional samples there.
  const comboScore = (
    p: MethodParams,
    seg: "a" | "b",
  ): { bin: number; three: number; total: number } | null => {
    const band = p.flatBand ?? 0.3;
    const parts: Array<{ bin: number; three: number; total: number }> = [];
    for (const w of [p.windowA ?? 60, p.windowB ?? 120]) {
      const segSamples = splitSamples(samplesFor(w, band))[seg];
      const s = scoreDir(segSamples, band);
      if (s.binaryRate == null || s.threeRate == null) return null;
      parts.push({ bin: s.binaryRate, three: s.threeRate, total: s.binaryTotal });
    }
    const first = parts[0];
    const second = parts[1];
    if (!first || !second) return null;
    return {
      bin: Math.round(((first.bin + second.bin) / 2) * 10) / 10,
      three: Math.round(((first.three + second.three) / 2) * 10) / 10,
      total: first.total + second.total,
    };
  };
  let best: {
    params: MethodParams;
    aBin: number;
    aThree: number;
    dist: number;
  } | null = null;
  for (const windowA of [40, 60, 90]) {
    for (const windowB of [90, 120, 180]) {
      if (windowA >= windowB) continue;
      for (const flatBand of [0.2, 0.3, 0.45]) {
        const combo: MethodParams = { ...current, windowA, windowB, flatBand };
        const s = comboScore(combo, "a");
        if (!s) continue;
        const dist = paramMoveSize("weekly", current, combo).total;
        const better =
          best == null ||
          s.bin > best.aBin ||
          (s.bin === best.aBin && s.three > best.aThree) ||
          (s.bin === best.aBin && s.three === best.aThree && dist < best.dist);
        if (better) {
          best = { params: combo, aBin: s.bin, aThree: s.three, dist };
        }
      }
    }
  }
  if (!best) return null;
  const candB = comboScore(best.params, "b");
  const currB = comboScore(current, "b");
  if (!candB || !currB) return null;
  return {
    candidate: best.params,
    selectRate: best.aBin,
    validCandRate: candB.bin,
    validCurrRate: currB.bin,
    validCandTotal: candB.total,
    validCurrTotal: currB.total,
    detail: `選參段三向命中率（兩窗口平均）${best.aThree}%`,
  };
}

/** 方法 2 search: grid over (bigMove × flatBand) on the full
 *  1999→now OHLC history; the score is the mantras' aggregate hit
 *  rate (right / (right + wrong) over mantras with >= 30 judged
 *  appearances in the segment). The history is split chronologically
 *  at 60% — the same walk-forward shape as the other tracks. */
/** 方法 7 search: EMD scores are computed once per (windowDays ×
 *  maxImfs) configuration over the last ~90 sessions (the expensive
 *  part), then the probability scale and call thresholds are tuned
 *  cheaply over those cached scores. */
async function searchHhtParams(
  current: MethodParams,
): Promise<OptSearchResult | null> {
  const history = await fetchIndexHistory();
  if (history.length < 200) return null;
  const closes = history.map((h) => h.close);
  type ScoreSample = {
    date: string;
    score: number;
    actualChangePct: number;
  };
  const cache = new Map<string, ScoreSample[]>();
  const scoresFor = (windowDays: number, maxImfs: number): ScoreSample[] => {
    const key = `${windowDays}|${maxImfs}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const out: ScoreSample[] = [];
    for (let i = history.length - 90; i < history.length; i++) {
      const day = history[i];
      if (!day || i < 60) continue;
      const res = hhtAnalyze(closes.slice(0, i), {
        windowDays,
        maxImfs,
        probScale: 1,
      });
      if (!res) continue;
      out.push({
        date: day.date,
        score: res.score,
        actualChangePct: day.changePct,
      });
    }
    cache.set(key, out);
    return out;
  };
  const toSamples = (scores: ScoreSample[], scale: number): ProbSample[] =>
    scores.map((s) => ({
      date: s.date,
      probability: Math.max(5, Math.min(95, 50 + s.score * scale)),
      actualChangePct: s.actualChangePct,
    }));
  const configs: Array<{ windowDays: number; maxImfs: number }> = [
    { windowDays: 140, maxImfs: 5 },
    { windowDays: 140, maxImfs: 6 },
    { windowDays: 160, maxImfs: 5 },
    { windowDays: 160, maxImfs: 6 },
    { windowDays: 200, maxImfs: 6 },
    {
      windowDays: current.windowDays ?? 160,
      maxImfs: current.maxImfs ?? 6,
    },
  ];
  const thresholdPairs: Array<[number, number]> = [
    [current.upThreshold ?? 55, current.downThreshold ?? 45],
    [55, 45],
    [58, 42],
    [52, 48],
  ];
  const seenPairs = new Set<string>();
  const pairs = thresholdPairs.filter(([u, d]) => {
    const k = `${u}/${d}`;
    if (seenPairs.has(k)) return false;
    seenPairs.add(k);
    return true;
  });
  let best: {
    params: MethodParams;
    aBin: number;
    aThree: number;
    dist: number;
  } | null = null;
  for (const cfg of configs) {
    const scores = scoresFor(cfg.windowDays, cfg.maxImfs);
    if (scores.length < 40) continue;
    for (const scale of [20, 30, 40]) {
      const { a } = splitSamples(toSamples(scores, scale));
      for (const [u, d] of pairs) {
        const s = scoreProbSamples(a, u, d);
        if (s.binaryRate == null) continue;
        const full: MethodParams = {
          ...current,
          windowDays: cfg.windowDays,
          maxImfs: cfg.maxImfs,
          probScale: scale,
          upThreshold: u,
          downThreshold: d,
        };
        const dist = paramMoveSize("hht", current, full).total;
        const better =
          best == null ||
          s.binaryRate > best.aBin ||
          (s.binaryRate === best.aBin && (s.threeRate ?? 0) > best.aThree) ||
          (s.binaryRate === best.aBin &&
            (s.threeRate ?? 0) === best.aThree &&
            dist < best.dist);
        if (better) {
          best = {
            params: full,
            aBin: s.binaryRate,
            aThree: s.threeRate ?? 0,
            dist,
          };
        }
      }
    }
  }
  if (!best) return null;
  const candScores = scoresFor(
    best.params.windowDays ?? 160,
    best.params.maxImfs ?? 6,
  );
  const currScores = scoresFor(
    current.windowDays ?? 160,
    current.maxImfs ?? 6,
  );
  const candB = scoreProbSamples(
    splitSamples(toSamples(candScores, best.params.probScale ?? 30)).b,
    best.params.upThreshold ?? 55,
    best.params.downThreshold ?? 45,
  );
  const currB = scoreProbSamples(
    splitSamples(toSamples(currScores, current.probScale ?? 30)).b,
    current.upThreshold ?? 55,
    current.downThreshold ?? 45,
  );
  return {
    candidate: best.params,
    selectRate: best.aBin,
    validCandRate: candB.binaryRate,
    validCurrRate: currB.binaryRate,
    validCandTotal: candB.binaryTotal,
    validCurrTotal: currB.binaryTotal,
    detail: `選參段三向命中率 ${best.aThree}%`,
  };
}

async function searchMantraParams(
  current: MethodParams,
): Promise<OptSearchResult | null> {
  const { days } = await fetchIndexOhlcHistory();
  if (days.length < 500) return null;
  const cut = Math.floor(days.length * WF_SPLIT);
  const segA = days.slice(0, cut);
  // Segment B keeps a 25-session lead-in so the 20-day lookback
  // rules (mantra 08) grade the same way they do in the full replay.
  const segB = days.slice(Math.max(0, cut - 25));
  const aggregate = (
    rows: MantraBacktestRow[],
  ): { rate: number | null; judged: number } => {
    let right = 0;
    let wrong = 0;
    for (const r of rows) {
      if (r.right + r.wrong < 30) continue;
      right += r.right;
      wrong += r.wrong;
    }
    return {
      rate:
        right + wrong > 0
          ? Math.round((right / (right + wrong)) * 1000) / 10
          : null,
      judged: right + wrong,
    };
  };
  let best: {
    params: MethodParams;
    aRate: number;
    dist: number;
  } | null = null;
  for (const bigMove of [0.8, 1.0, 1.25]) {
    for (const flatBand of [0.2, 0.3, 0.4]) {
      const combo: MethodParams = { ...current, bigMove, flatBand };
      const s = aggregate(computeMantraBacktest(segA, bigMove, flatBand));
      if (s.rate == null) continue;
      const dist = paramMoveSize("mantra", current, combo).total;
      const better =
        best == null || s.rate > best.aRate || (s.rate === best.aRate && dist < best.dist);
      if (better) best = { params: combo, aRate: s.rate, dist };
    }
  }
  if (!best) return null;
  const candB = aggregate(
    computeMantraBacktest(segB, best.params.bigMove ?? 1, best.params.flatBand ?? 0.3),
  );
  const currB = aggregate(
    computeMantraBacktest(segB, current.bigMove ?? 1, current.flatBand ?? 0.3),
  );
  return {
    candidate: best.params,
    selectRate: best.aRate,
    validCandRate: candB.rate,
    validCurrRate: currB.rate,
    validCandTotal: candB.judged,
    validCurrTotal: currB.judged,
    detail: "口訣以八條合計命中率（對／（對＋錯），單條判定未滿 30 次不計）比較",
  };
}

/** Bollinger band-cross call for one session's closes: the previous
 *  close vs the current close against the previous / current bands
 *  (bbandsSeries, population σ). A cross below the lower band reads
 *  oversold (expect a rebound → higher probability); a cross above
 *  the upper band reads overbought (expect a pullback → lower
 *  probability); no cross is flat at 50%. The cross day's
 *  probability scales with how far the close overshoots the band
 *  (in σ units). Copied verbatim from the Space implementation. */
function bbandsCallFor(
  closes: number[],
  period: number,
  mult: number,
): {
  probability: number;
  cross: "down" | "up" | "none";
  close: number;
  mid: number;
  upper: number;
  lower: number;
  pctB: number;
} | null {
  const n = closes.length;
  if (n < period + 1) return null;
  const bb = bbandsSeries(closes, period, mult);
  const now = n - 1;
  const prev = n - 2;
  const nowClose = closes[now] ?? NaN;
  const prevClose = closes[prev] ?? NaN;
  const nowUpper = bb.upper[now] ?? NaN;
  const nowLower = bb.lower[now] ?? NaN;
  const nowMid = bb.mid[now] ?? NaN;
  const prevUpper = bb.upper[prev] ?? NaN;
  const prevLower = bb.lower[prev] ?? NaN;
  if (
    !Number.isFinite(nowClose) ||
    !Number.isFinite(prevClose) ||
    !Number.isFinite(nowUpper) ||
    !Number.isFinite(nowLower) ||
    !Number.isFinite(prevUpper) ||
    !Number.isFinite(prevLower)
  ) {
    return null;
  }
  const sd = (nowUpper - nowLower) / (2 * mult);
  let cross: "down" | "up" | "none" = "none";
  let probability = 50;
  if (prevClose >= prevLower && nowClose < nowLower) {
    cross = "down";
    const overshoot = sd > 0 ? (nowLower - nowClose) / sd : 0;
    probability = 50 + Math.min(30, 20 + overshoot * 10);
  } else if (prevClose <= prevUpper && nowClose > nowUpper) {
    cross = "up";
    const overshoot = sd > 0 ? (nowClose - nowUpper) / sd : 0;
    probability = 50 - Math.min(30, 20 + overshoot * 10);
  }
  return {
    probability: Math.round(probability * 10) / 10,
    cross,
    close: nowClose,
    mid: nowMid,
    upper: nowUpper,
    lower: nowLower,
    pctB: Math.round((bb.pctB[now] ?? 0) * 10000) / 10000,
  };
}

/** 方法8 search: grid over (bbPeriod × bbMult) on the last ~120
 *  sessions of FMTQIK closes; each session's call is the band cross
 *  at the previous close (bbandsCallFor — the same function the live
 *  trial uses). Cross days are rare by design, so most samples are
 *  flat 50% calls and the binary totals stay small — the shared
 *  walk-forward guard (validation segment needs >= 10 directional
 *  samples) simply leaves the parameters unchanged until enough
 *  cross days accumulate. Call thresholds stay fixed at 55 / 45:
 *  a cross day's probability (70–80 / 20–30) clears any in-range
 *  threshold pair, so tuning them would change nothing. Grid values
 *  sit on the declared 0.1 step for bbMult so the sanitized stored
 *  value matches the validated candidate. */
async function searchBbandsParams(
  current: MethodParams,
): Promise<OptSearchResult | null> {
  const history = await fetchIndexHistory();
  if (history.length < 120) return null;
  const closes = history.map((h) => h.close);
  const samplesFor = (bbPeriod: number, bbMult: number): ProbSample[] => {
    const out: ProbSample[] = [];
    for (let i = history.length - 120; i < history.length; i++) {
      const day = history[i];
      if (!day || i < bbPeriod + 1) continue;
      const call = bbandsCallFor(closes.slice(0, i), bbPeriod, bbMult);
      if (!call) continue;
      out.push({
        date: day.date,
        probability: call.probability,
        actualChangePct: day.changePct,
      });
    }
    return out;
  };
  const up = 55;
  const down = 45;
  const configs: Array<{ bbPeriod: number; bbMult: number }> = [
    { bbPeriod: 15, bbMult: 1.5 },
    { bbPeriod: 15, bbMult: 2 },
    { bbPeriod: 20, bbMult: 1.5 },
    { bbPeriod: 20, bbMult: 2 },
    { bbPeriod: 20, bbMult: 2.5 },
    { bbPeriod: 25, bbMult: 2 },
    { bbPeriod: 25, bbMult: 2.5 },
    { bbPeriod: 30, bbMult: 2.5 },
    {
      bbPeriod: Math.round(current.bbPeriod ?? 20),
      bbMult: current.bbMult ?? 2,
    },
  ];
  let best: {
    params: MethodParams;
    aBin: number;
    aThree: number;
    dist: number;
  } | null = null;
  for (const cfg of configs) {
    const samples = samplesFor(cfg.bbPeriod, cfg.bbMult);
    if (samples.length < 40) continue;
    const s = scoreProbSamples(splitSamples(samples).a, up, down);
    if (s.binaryRate == null) continue;
    const full: MethodParams = { ...current, bbPeriod: cfg.bbPeriod, bbMult: cfg.bbMult };
    const dist = paramMoveSize("bbands", current, full).total;
    const better =
      best == null ||
      s.binaryRate > best.aBin ||
      (s.binaryRate === best.aBin && (s.threeRate ?? 0) > best.aThree) ||
      (s.binaryRate === best.aBin &&
        (s.threeRate ?? 0) === best.aThree &&
        dist < best.dist);
    if (better) {
      best = {
        params: full,
        aBin: s.binaryRate,
        aThree: s.threeRate ?? 0,
        dist,
      };
    }
  }
  if (!best) return null;
  const candB = scoreProbSamples(
    splitSamples(
      samplesFor(
        Math.round(best.params.bbPeriod ?? 20),
        best.params.bbMult ?? 2,
      ),
    ).b,
    up,
    down,
  );
  const currB = scoreProbSamples(
    splitSamples(
      samplesFor(Math.round(current.bbPeriod ?? 20), current.bbMult ?? 2),
    ).b,
    up,
    down,
  );
  return {
    candidate: best.params,
    selectRate: best.aBin,
    validCandRate: candB.binaryRate,
    validCurrRate: currB.binaryRate,
    validCandTotal: candB.binaryTotal,
    validCurrTotal: currB.binaryTotal,
    detail: `選參段三向命中率 ${best.aThree}%（穿越日稀少，方向樣本累積較慢）`,
  };
}

const methodParamDefOut = z.object({
  key: z.string(),
  label: z.string(),
  min: z.number(),
  max: z.number(),
  step: z.number(),
  def: z.number(),
  decimals: z.number(),
});

const methodParamLogOut = z.object({
  id: z.number(),
  source: z.string(),
  note: z.string(),
  before: z.record(z.string(), z.number()),
  after: z.record(z.string(), z.number()),
  createdAt: z.string(),
});

const methodParamsEntryOut = z.object({
  method: z.string(),
  label: z.string(),
  note: z.string(),
  defs: z.array(methodParamDefOut),
  current: z.record(z.string(), z.number()),
  pending: z
    .object({
      params: z.record(z.string(), z.number()),
      note: z.string(),
      createdAt: z.string(),
    })
    .nullable(),
  lockedDays: z.number(),
  guardMet: z.boolean(),
  lastRunNote: z.string(),
  lastRunAt: z.string().nullable(),
  log: z.array(methodParamLogOut),
});

const methodParamsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  methods: z.array(methodParamsEntryOut),
});

const methodParamWriteResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
});

const optimizeResultOut = z.object({
  method: z.string(),
  status: z.enum(["applied", "pending", "nochange", "insufficient", "skipped"]),
  note: z.string(),
});

const optimizeResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  results: z.array(optimizeResultOut),
});

const signalOut = z.object({
  name: z.string(),
  value: z.string(),
  adjustment: z.number(),
  note: z.string(),
});

const predictionPreviewResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string().nullable(),
  probability: z.number().nullable(),
  direction: z.enum(["up", "down", "flat"]).nullable(),
  signals: z.array(signalOut),
  // Live market statistics from the same FMTQIK history (drives the
  // Today page's 成交值 / 週線 tiles — no fixed snapshot constants).
  marketStats: z
    .object({
      tradeValueYi: z.number().nullable(),
      weekChangePoints: z.number().nullable(),
      weekChangePct: z.number().nullable(),
      weekBaseDate: z.string().nullable(),
    })
    .nullable(),
  backtest: z
    .object({
      days: z.number(),
      threeWayHits: z.number(),
      threeWayRate: z.number().nullable(),
      binaryHits: z.number(),
      binaryTotal: z.number(),
      binaryRate: z.number().nullable(),
      controlPrevRate: z.number().nullable(),
      controlBaseRate: z.number().nullable(),
      controlUpRate: z.number().nullable(),
      last20: z.array(
        z.object({
          date: z.string(),
          outcome: z.enum(["right", "wrong", "unclear"]),
        }),
      ),
      wrongList: z.array(
        z.object({
          date: z.string(),
          probability: z.number(),
          actualChangePct: z.number(),
        }),
      ),
    })
    .nullable(),
});

type PredictionPreview = z.infer<typeof predictionPreviewResponse>;

// ---------------------------------------------------------------------------
// International indices — US majors (S&P 500 / Nasdaq Composite /
// Dow Jones) as the overnight signal, plus KOSPI and Nikkei 225,
// which open before the TAIEX (08:00 Taipei) and serve as a same-day
// early reference. Index-level only (no single stocks), per the
// user's scope. Source: Yahoo Finance chart API (daily bars, 1y) —
// tested live 2026-11-30 (^GSPC returned 251 sessions through
// 2026-11-27). Session dates are derived in each exchange's own
// timezone. Used three ways, all disclosed on the page:
//   1. Reference: the Today page's 國際指數 card + the daily
//      report's market overview show each index's latest session.
//      The card also shows the Philadelphia Semiconductor Index
//      (費城半導體, ^SOX, added 2026-12-02 at the user's request,
//      Yahoo chart API tested live the same day) — DISPLAY ONLY:
//      its def carries displayOnly, and every prediction / report
//      consumer below filters displayOnly indices out, so the US
//      averages stay the mean of the same three majors as before.
//   2. Prediction: computePredictionPreview adds two signals —
//      美股隔夜 (mean of the 3 US indices' latest change, +2 pp per
//      +1%, cap ±5) and 日韓早盤 (mean of KOSPI/Nikkei latest
//      change, +1.5 pp per +1%, cap ±4; at the 07:30 final lock the
//      "latest" Asia session is the previous day's close, at the
//      21:30 preliminary it is that day's close).
//   3. Correlation: each index's session change vs the TAIEX change
//      it precedes (US -> next TAIEX session; KOSPI/Nikkei -> the
//      same-date TAIEX session), Pearson r + same-direction share
//      over the available paired history (up to ~120 pairs).
// The LSTM lock prompt also receives the five prediction indices'
// latest changes as context (display-only 費城半導體 excluded).
// Nothing is stored; figures are computed live
// and cached 10 minutes in memory.
// Each index's latest bar also carries a session status for the
// card: prev_close (上一交易日收盤 — the latest bar predates today
// in the exchange's own timezone), intraday (盤中暫值 — the bar IS
// today's session and that market is still trading), or
// closed_today (當日收盤 — today's session, past the close). The
// status is display-only: prediction locks keep reading the latest
// bar exactly as before.
// ---------------------------------------------------------------------------

type IntlIndexDef = {
  key: string;
  yahoo: string;
  name: string;
  tz: string;
  group: "us" | "asia";
  // Regular-session close, minutes after midnight in tz.
  closeMin: number;
  // Display-only indices (費城半導體) are fetched and shown on the
  // 國際指數 card (with their TAIEX correlation, like the others)
  // but are excluded from every prediction input and from the
  // daily report's stored snapshot: intlGroupLatest /
  // intlGroupMeanBefore filter them out, and the LSTM context and
  // buildDailyReport skip them explicitly.
  displayOnly?: boolean;
};

const INTL_INDICES: IntlIndexDef[] = [
  { key: "spx", yahoo: "%5EGSPC", name: "S&P 500", tz: "America/New_York", group: "us", closeMin: 16 * 60 },
  { key: "ixic", yahoo: "%5EIXIC", name: "那斯達克綜合", tz: "America/New_York", group: "us", closeMin: 16 * 60 },
  { key: "dji", yahoo: "%5EDJI", name: "道瓊工業", tz: "America/New_York", group: "us", closeMin: 16 * 60 },
  { key: "sox", yahoo: "%5ESOX", name: "費城半導體", tz: "America/New_York", group: "us", closeMin: 16 * 60, displayOnly: true },
  { key: "kospi", yahoo: "%5EKS11", name: "韓國 KOSPI", tz: "Asia/Seoul", group: "asia", closeMin: 15 * 60 + 30 },
  { key: "nikkei", yahoo: "%5EN225", name: "日經 225", tz: "Asia/Tokyo", group: "asia", closeMin: 15 * 60 + 30 },
];

type IntlIndexDay = { date: string; close: number; changePct: number };
type IntlIndexData = { def: IntlIndexDef; days: IntlIndexDay[] };

type IntlSessionStatus = "prev_close" | "intraday" | "closed_today";

// Current wall-clock date (YYYY-MM-DD) and minutes-after-midnight in
// an IANA timezone.
function tzNowParts(tz: string): { date: string; minutes: number } {
  const now = new Date();
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const hm = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
  const [h = 0, m = 0] = hm.split(":").map(Number);
  return { date, minutes: h * 60 + m };
}

function intlSessionStatus(
  def: IntlIndexDef,
  day: IntlIndexDay,
): IntlSessionStatus {
  const now = tzNowParts(def.tz);
  if (day.date !== now.date) return "prev_close";
  return now.minutes >= def.closeMin ? "closed_today" : "intraday";
}

let intlCache: { at: number; data: IntlIndexData[] } | null = null;
const INTL_CACHE_MS = 10 * 60 * 1000;

function tzDateIso(epochSec: number, tz: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(epochSec * 1000));
}

async function fetchIntlIndices(): Promise<IntlIndexData[]> {
  if (intlCache && Date.now() - intlCache.at < INTL_CACHE_MS) {
    return intlCache.data;
  }
  const fetched = await Promise.all(
    INTL_INDICES.map(async (def) => {
      try {
        const payload = (await fetchJson(
          `https://query1.finance.yahoo.com/v8/finance/chart/${def.yahoo}?range=1y&interval=1d`,
          20000,
        )) as {
          chart?: {
            result?: Array<{
              timestamp?: number[];
              indicators?: { quote?: Array<{ close?: Array<number | null> }> };
            }>;
          };
        };
        const result = payload.chart?.result?.[0];
        const stamps = result?.timestamp ?? [];
        const closes = result?.indicators?.quote?.[0]?.close ?? [];
        const byDate = new Map<string, number>();
        for (let i = 0; i < stamps.length; i++) {
          const ts = stamps[i];
          const close = closes[i];
          if (ts == null || close == null || !Number.isFinite(close)) continue;
          byDate.set(tzDateIso(ts, def.tz), close);
        }
        const dates = [...byDate.keys()].sort();
        const days: IntlIndexDay[] = dates.map((date, i) => {
          const close = byDate.get(date) ?? 0;
          const prev = i > 0 ? (byDate.get(dates[i - 1] ?? "") ?? null) : null;
          return {
            date,
            close: Math.round(close * 100) / 100,
            changePct:
              prev != null && prev > 0
                ? Math.round(((close - prev) / prev) * 10000) / 100
                : 0,
          };
        });
        if (days.length < 2) return null;
        return { def, days } satisfies IntlIndexData;
      } catch {
        return null;
      }
    }),
  );
  const data = fetched.filter((d): d is IntlIndexData => d != null);
  if (data.length > 0) intlCache = { at: Date.now(), data };
  return data;
}

// Durable international-index snapshot: the same data fetchIntlIndices
// keeps in the process-local intlCache, written to intl_snapshots so
// the freshness survives a server-process or VM restart. The 2026-12-01
// 14:10 warm filled only the old process's memory; the VM rebooted at
// 14:34 and getDataStatus then read intl null, while the DB-backed
// quote/market/calendar rows (14:11) survived. The 10-minute TTL still
// governs re-fetching inside fetchIntlIndices; this table only records
// when the cache was last filled, with the same fill time.
async function loadIntlSnapshot(
  ctx: Ctx,
): Promise<{ fetchedAt: string; data: IntlIndexData[] } | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.intlSnapshots)
    .orderBy(desc(schema.intlSnapshots.id))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  try {
    const data = JSON.parse(row.payload) as IntlIndexData[];
    if (!Array.isArray(data) || data.length === 0) return null;
    return { fetchedAt: row.fetchedAt.toISOString(), data };
  } catch {
    return null;
  }
}

async function saveIntlSnapshot(
  ctx: Ctx,
  data: IntlIndexData[],
  fetchedAtMs: number,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db.insert(schema.intlSnapshots).values({
    payload: JSON.stringify(data),
    fetchedAt: new Date(fetchedAtMs),
  });
}

// Latest session of one index group ("us" | "asia"): the freshest
// last-day across the group's indices, with each index's own latest
// day kept (indices can differ by a day around holidays).
// Display-only indices (費城半導體) are excluded: this feeds the
// gp model's 美股隔夜／日韓早盤 signals, whose averages must stay
// exactly as defined (US = the three majors).
function intlGroupLatest(
  data: IntlIndexData[],
  group: "us" | "asia",
): Array<{ def: IntlIndexDef; day: IntlIndexDay }> {
  return data
    .filter((d) => d.def.group === group && !d.def.displayOnly)
    .map((d) => {
      const day = d.days[d.days.length - 1];
      return day ? { def: d.def, day } : null;
    })
    .filter((x): x is { def: IntlIndexDef; day: IntlIndexDay } => x != null);
}

// Correlation of an index's session changes with the TAIEX changes
// they precede. US sessions pair with the first TAIEX session
// strictly after the US date; Asia sessions pair with the TAIEX
// session on the same date (they open earlier that morning), or the
// next one when the TAIEX was closed that day.
function intlCorrelation(
  idx: IntlIndexData,
  history: IndexDay[],
): { samples: number; corr: number | null; sameDirRate: number | null } {
  const pairs: Array<{ x: number; y: number }> = [];
  for (const day of idx.days) {
    if (day.changePct === 0) continue;
    const target =
      idx.def.group === "us"
        ? history.find((h) => h.date > day.date)
        : history.find((h) => h.date >= day.date);
    if (!target) continue;
    pairs.push({ x: day.changePct, y: target.changePct });
  }
  const recent = pairs.slice(-120);
  if (recent.length < 20) return { samples: recent.length, corr: null, sameDirRate: null };
  const mx = recent.reduce((s, p) => s + p.x, 0) / recent.length;
  const my = recent.reduce((s, p) => s + p.y, 0) / recent.length;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  let same = 0;
  for (const p of recent) {
    sxy += (p.x - mx) * (p.y - my);
    sxx += (p.x - mx) ** 2;
    syy += (p.y - my) ** 2;
    if ((p.x > 0 && p.y > 0) || (p.x < 0 && p.y < 0)) same += 1;
  }
  return {
    samples: recent.length,
    corr:
      sxx > 0 && syy > 0
        ? Math.round((sxy / Math.sqrt(sxx * syy)) * 100) / 100
        : null,
    sameDirRate: Math.round((same / recent.length) * 1000) / 10,
  };
}

const intlIndexOut = z.object({
  key: z.string(),
  name: z.string(),
  group: z.enum(["us", "asia"]),
  // True for display-only indices (費城半導體): shown on the card
  // but never counted in any prediction average / signal.
  displayOnly: z.boolean(),
  date: z.string(),
  close: z.number(),
  changePct: z.number(),
  // Session status of the latest bar, judged in the exchange's own
  // timezone: prev_close | intraday | closed_today (see header).
  status: z.enum(["prev_close", "intraday", "closed_today"]),
  corrSamples: z.number(),
  corr: z.number().nullable(),
  sameDirRate: z.number().nullable(),
});

const usMarketResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  indices: z.array(intlIndexOut),
});

type UsMarketOut = z.infer<typeof usMarketResponse>;

async function computeUsMarket(ctx?: Ctx): Promise<UsMarketOut> {
  const [intl, history] = await Promise.all([
    fetchIntlIndices(),
    fetchIndexHistory().catch(() => [] as IndexDay[]),
  ]);
  const indices: UsMarketOut["indices"] = intl.map((d) => {
    const last = d.days[d.days.length - 1];
    const corr = history.length >= 30
      ? intlCorrelation(d, history)
      : { samples: 0, corr: null, sameDirRate: null };
    return {
      key: d.def.key,
      name: d.def.name,
      group: d.def.group,
      displayOnly: d.def.displayOnly ?? false,
      date: last?.date ?? "",
      close: last?.close ?? 0,
      changePct: last?.changePct ?? 0,
      status: last ? intlSessionStatus(d.def, last) : "prev_close",
      corrSamples: corr.samples,
      corr: corr.corr,
      sameDirRate: corr.sameDirRate,
    };
  });
  if (ctx && indices.length > 0 && intlCache) {
    // Durably record this cache fill (same data, same fill time) so
    // getDataStatus still reports it after a process/VM restart.
    // Write only when the durable record is older than this fill, so
    // cache hits inside the 10-minute TTL don't spam rows — this also
    // covers the warm run, where an earlier step (preview / methods)
    // may have filled the memory cache before step 9 runs. A snapshot
    // failure must never fail the read path.
    try {
      const prev = await loadIntlSnapshot(ctx);
      if (!prev || new Date(prev.fetchedAt).getTime() < intlCache.at) {
        await saveIntlSnapshot(ctx, intlCache.data, intlCache.at);
      }
    } catch {
      // Best-effort only; the in-memory cache still serves this call.
    }
  }
  return {
    ok: indices.length > 0,
    message:
      indices.length > 0
        ? "國際指數已更新"
        : "國際指數來源暫時無回應，請稍後再試。",
    indices,
  };
}

// ---------------------------------------------------------------------------
// US watchlist stocks — DISPLAY ONLY (added 2026-12-08 at the user's
// direction: add NVDA / GOOGL / QCOM / MSFT / AAPL / AMZN / META /
// TSLA / AMD / AVGO / TSM to the watchlist; BIIB / FTNT added
// 2026-12-09). Thirteen US-listed names
// shown as a quote-only block on the 觀察名單 page. Source: Yahoo
// Finance chart API (daily bars, 1y, via the shared bar-store
// fetchYearBars) — the same source as the international indices
// above; prices in USD; session dates and status judged in
// America/New_York (16:00 ET close), reusing the intl machinery. These tickers are deliberately NOT part of
// WATCHLIST_STOCKS / ALL_STOCKS: they never enter the mantra ledger,
// the four sim accounts, the focus picker, the factor screener or
// any strategy scope, and nothing about them is stored — fetched
// live through the shared bar-store (10-minute TTL there).
// ---------------------------------------------------------------------------

const US_WATCH_STOCKS: Array<{ symbol: string; name: string }> = [
  { symbol: "NVDA", name: "NVIDIA 輝達" },
  { symbol: "GOOGL", name: "Alphabet（Google）" },
  { symbol: "QCOM", name: "高通 Qualcomm" },
  { symbol: "MSFT", name: "微軟 Microsoft" },
  { symbol: "AAPL", name: "蘋果 Apple" },
  { symbol: "AMZN", name: "亞馬遜 Amazon" },
  { symbol: "META", name: "Meta" },
  { symbol: "TSLA", name: "特斯拉 Tesla" },
  { symbol: "AMD", name: "超微 AMD" },
  { symbol: "AVGO", name: "博通 Broadcom" },
  { symbol: "TSM", name: "台積電 ADR" },
  { symbol: "BIIB", name: "百健 Biogen" },
  { symbol: "FTNT", name: "飛塔 Fortinet" },
];

type UsWatchStockData = {
  symbol: string;
  name: string;
  date: string;
  close: number;
  changePct: number;
  status: IntlSessionStatus;
};

async function fetchUsWatchStocks(): Promise<UsWatchStockData[]> {
  // Reads the shared 1y bar-store (fetchYearBars) and takes the last
  // two bars per ticker — the same close / changePct the old
  // dedicated 3mo fetch computed. There is deliberately no result
  // cache here any more: the bar-store is the single caching layer,
  // so TTL semantics cannot disagree between two stacked caches.
  const fetched = await Promise.all(
    US_WATCH_STOCKS.map(async (s) => {
      try {
        const bars = await fetchYearBars(s.symbol, "America/New_York");
        if (bars.length < 2) return null;
        const lastBar = bars[bars.length - 1];
        const prevBar = bars[bars.length - 2];
        if (!lastBar || !prevBar) return null;
        const close = lastBar.close;
        const prev = prevBar.close;
        const last: IntlIndexDay = {
          date: lastBar.date,
          close: Math.round(close * 100) / 100,
          changePct:
            prev > 0
              ? Math.round(((close - prev) / prev) * 10000) / 100
              : 0,
        };
        const def: IntlIndexDef = {
          key: s.symbol,
          yahoo: s.symbol,
          name: s.name,
          tz: "America/New_York",
          group: "us",
          closeMin: 16 * 60,
        };
        return {
          symbol: s.symbol,
          name: s.name,
          date: last.date,
          close: last.close,
          changePct: last.changePct,
          status: intlSessionStatus(def, last),
        } satisfies UsWatchStockData;
      } catch {
        return null;
      }
    }),
  );
  return fetched.filter((d): d is UsWatchStockData => d != null);
}

type UsYearBar = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
};

// ---------------------------------------------------------------------------
// Single bar-store for Yahoo 1-year daily bars (architecture fix
// #3, 2026-12-10). Before this, the same 1y series was fetched
// 3–4 times for the 13 US tickers (watch quotes, signal lights,
// weekly expectations, boards bundle) and 2–3 times for the 32
// Taiwan tickers, each fetcher carrying its own copy of the parse
// loop and its own (or no) cache. Now every 1y consumer reads
// through fetchYearBars: one cache + in-flight layer keyed by the
// raw Yahoo ticker + range ("NVDA|1y", "2330.TW|1y" — US and TW
// tickers never collide, so one Map serves both), TTL
// INTL_CACHE_MS like the other market-data caches. A failed fetch
// propagates to the caller (US callers rely on the throw) and is
// never cached; an all-empty result is not cached either, so a
// transient empty reply retries on the next call. The other Yahoo
// chart uses in this file (international indices close-only, the
// 3mo quote series, dividend events, monthly bars, 6mo closes)
// have different payload shapes and deliberately do NOT go
// through yahooChart — what is shared is only the fetchJson call
// for the 1y OHLCV shape below.
// ---------------------------------------------------------------------------

type YahooChartPayload = {
  chart?: {
    result?: Array<{
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>;
          high?: Array<number | null>;
          low?: Array<number | null>;
          close?: Array<number | null>;
          volume?: Array<number | null>;
        }>;
      };
    }>;
  };
};

/** Raw Yahoo chart payload for one ticker — fetchJson and nothing
 *  else; parsing is parseYahooChartBars' job. */
async function yahooChart(
  yahooTicker: string,
  range: string,
): Promise<YahooChartPayload> {
  return (await fetchJson(
    `https://query1.finance.yahoo.com/v8/finance/chart/${yahooTicker}?range=${range}&interval=1d`,
    20000,
  )) as YahooChartPayload;
}

/** Parse a Yahoo chart payload into daily OHLCV bars dated in the
 *  given session timezone — the loop fetchUsYearBars and
 *  fetchTwYearBars each used to carry: rows with any missing OHLC
 *  leg are skipped (a partial bar cannot feed the KD / Bollinger
 *  inputs honestly), volume may be null, dates dedupe through a
 *  Map and come out sorted. */
function parseYahooChartBars(
  payload: YahooChartPayload,
  tz: "America/New_York" | "Asia/Taipei",
): UsYearBar[] {
  const result = payload.chart?.result?.[0];
  const stamps = result?.timestamp ?? [];
  const quote = result?.indicators?.quote?.[0];
  const opens = quote?.open ?? [];
  const highs = quote?.high ?? [];
  const lows = quote?.low ?? [];
  const closes = quote?.close ?? [];
  const volumes = quote?.volume ?? [];
  const byDate = new Map<string, UsYearBar>();
  for (let i = 0; i < stamps.length; i++) {
    const ts = stamps[i];
    const open = opens[i];
    const high = highs[i];
    const low = lows[i];
    const close = closes[i];
    if (
      ts == null ||
      open == null || !Number.isFinite(open) ||
      high == null || !Number.isFinite(high) ||
      low == null || !Number.isFinite(low) ||
      close == null || !Number.isFinite(close)
    ) {
      continue;
    }
    const volume = volumes[i];
    const date = tzDateIso(ts, tz);
    byDate.set(date, {
      date,
      open,
      high,
      low,
      close,
      volume: volume != null && Number.isFinite(volume) ? volume : null,
    });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

const yearBarsCache = new Map<string, { at: number; bars: UsYearBar[] }>();
const yearBarsInflight = new Map<string, Promise<UsYearBar[]>>();

/** The one fetch path for Yahoo 1-year daily bars, shared by the
 *  US and Taiwan consumers. `yahooTicker` is the raw Yahoo symbol
 *  ("NVDA", "%5EGSPC", "2330.TW"); `tz` is that market's session
 *  timezone. */
async function fetchYearBars(
  yahooTicker: string,
  tz: "America/New_York" | "Asia/Taipei",
): Promise<UsYearBar[]> {
  const key = `${yahooTicker}|1y`;
  const cached = yearBarsCache.get(key);
  if (cached && Date.now() - cached.at < INTL_CACHE_MS) return cached.bars;
  const inflight = yearBarsInflight.get(key);
  if (inflight) return inflight;
  const promise = (async () => {
    try {
      const payload = await yahooChart(yahooTicker, "1y");
      const bars = parseYahooChartBars(payload, tz);
      if (bars.length > 0) {
        yearBarsCache.set(key, { at: Date.now(), bars });
      }
      return bars;
    } finally {
      yearBarsInflight.delete(key);
    }
  })();
  yearBarsInflight.set(key, promise);
  return promise;
}

/** Yahoo daily OHLCV bars for one US ticker over the past year
 *  (America/New_York session dates) — a thin shell over the shared
 *  bar-store; kept under this name so every existing caller is
 *  untouched. */
async function fetchUsYearBars(symbol: string): Promise<UsYearBar[]> {
  return fetchYearBars(symbol, "America/New_York");
}

const usWatchStockOut = z.object({
  symbol: z.string(),
  name: z.string(),
  // Latest session date (YYYY-MM-DD, America/New_York).
  date: z.string(),
  // Latest close (or intraday value while the session runs), USD.
  close: z.number(),
  changePct: z.number(),
  status: z.enum(["prev_close", "intraday", "closed_today"]),
});

const usWatchlistResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  stocks: z.array(usWatchStockOut),
});

// ---------------------------------------------------------------------------
// Signal lights （燈號引擎 Phase 1, added 2026-12-09) — the
// market-agnostic computeSignalLight (engine.ts) applied to the 13
// US watchlist tickers only. Lights are computed from COMPLETED US
// sessions: a bar dated today (America/New_York) counts only once
// the 16:00 ET close has passed; before that it is an intraday bar
// and is dropped, so the light always rests on the last completed
// close. Freshness guard (the same discipline as the sim
// checkpoint's trading-day check): when the newest completed bar is
// more than 6 calendar days behind the New York date — a broken or
// stale feed, not a holiday stretch — the stock reports 資料不足
// instead of lighting a lamp on old data. Computed lights are
// stored in signal_lights (one row per stock per session) by both
// getSignalLights (when it computes a session with no stored row)
// and updateSignalLights (the daily ~05:45 Taipei cron).
// ---------------------------------------------------------------------------

const SIGNAL_MARKET = "US";

type SignalLightStockResult = {
  symbol: string;
  result: SignalLightResult;
  stale: boolean;
};

/** Trim intraday bars and judge staleness for one ticker's bars. */
function completedUsBars(bars: UsYearBar[]): {
  bars: UsYearBar[];
  stale: boolean;
} {
  const now = tzNowParts("America/New_York");
  let usable = bars;
  const last = bars[bars.length - 1];
  if (last && last.date === now.date && now.minutes < 16 * 60) {
    usable = bars.slice(0, -1);
  }
  const lastUsable = usable[usable.length - 1];
  if (!lastUsable) return { bars: usable, stale: true };
  const ageDays =
    (new Date(`${now.date}T00:00:00Z`).getTime() -
      new Date(`${lastUsable.date}T00:00:00Z`).getTime()) /
    86_400_000;
  return { bars: usable, stale: ageDays > 6 };
}

async function computeUsSignalLights(): Promise<SignalLightStockResult[]> {
  return Promise.all(
    US_WATCH_STOCKS.map(async (s) => {
      let bars: UsYearBar[] = [];
      try {
        bars = await fetchUsYearBars(s.symbol);
      } catch {
        bars = [];
      }
      const { bars: usable, stale } = completedUsBars(bars);
      if (stale || usable.length === 0) {
        return {
          symbol: s.symbol,
          stale: true,
          result: {
            light: "insufficient" as const,
            date: usable[usable.length - 1]?.date ?? null,
            barsUsed: usable.length,
            indicators: null,
            groups: [],
          },
        };
      }
      return {
        symbol: s.symbol,
        stale: false,
        result: computeSignalLight(barsFromRows(usable)),
      };
    }),
  );
}

const signalConditionOut = z.object({
  key: z.string(),
  label: z.string(),
  passed: z.boolean(),
  detail: z.string(),
});

const signalGroupOut = z.object({
  light: z.enum(["buy", "watch", "avoid", "bottom_watch"]),
  label: z.string(),
  rule: z.string(),
  matched: z.boolean(),
  conditions: z.array(signalConditionOut),
});

const signalIndicatorsOut = z.object({
  close: z.number(),
  ma20: z.number(),
  ma60: z.number(),
  ma20Slope5: z.number(),
  rsi: z.number(),
  dif: z.number(),
  dea: z.number(),
  hist: z.number(),
  pctB: z.number(),
  k: z.number(),
  d: z.number(),
  ret20: z.number(),
  dd60: z.number(),
  trendUp: z.boolean(),
  trendDown: z.boolean(),
  macdBull: z.boolean(),
  macdBear: z.boolean(),
});

const signalLightStockOut = z.object({
  symbol: z.string(),
  // Basis session date (America/New_York), null when no usable bar.
  date: z.string().nullable(),
  light: z.enum(["buy", "watch", "avoid", "bottom_watch", "insufficient"]),
  barsUsed: z.number(),
  indicators: signalIndicatorsOut.nullable(),
  groups: z.array(signalGroupOut),
});

const signalLightsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  // The freshest basis date across the 13 tickers (YYYY-MM-DD, ET).
  asOf: z.string().nullable(),
  stocks: z.array(signalLightStockOut),
});

type SignalLightsOut = z.infer<typeof signalLightsResponse>;

function roundSignal(value: SignalLightResult): SignalLightResult {
  const r2 = (v: number) => Math.round(v * 100) / 100;
  if (!value.indicators) return value;
  const ind = value.indicators;
  return {
    ...value,
    indicators: {
      close: r2(ind.close),
      ma20: r2(ind.ma20),
      ma60: r2(ind.ma60),
      ma20Slope5: r2(ind.ma20Slope5),
      rsi: r2(ind.rsi),
      dif: r2(ind.dif),
      dea: r2(ind.dea),
      hist: r2(ind.hist),
      pctB: Math.round(ind.pctB * 1000) / 1000,
      k: r2(ind.k),
      d: r2(ind.d),
      ret20: r2(ind.ret20),
      dd60: r2(ind.dd60),
      trendUp: ind.trendUp,
      trendDown: ind.trendDown,
      macdBull: ind.macdBull,
      macdBear: ind.macdBear,
    },
  };
}

/** Persist one computed light when its (date, market, symbol) row
 *  does not exist yet; returns true when a row was inserted. Never
 *  overwrites: a session's light, once computed from its completed
 *  close, does not change that day. The market is part of the key:
 *  US and TW rows live in the same table but never mix. */
async function storeSignalLightIfMissing(
  ctx: Ctx,
  market: string,
  symbol: string,
  result: SignalLightResult,
): Promise<boolean> {
  if (!result.date || result.light === "insufficient") return false;
  const db = ctx.db<typeof schema>();
  // The (date, market, symbol) unique index is the guard: insert
  // with onConflictDoNothing and let the RETURNING set say whether
  // this call actually wrote the row — no pre-select, no swallowed
  // constraint error.
  const inserted = await db
    .insert(schema.signalLights)
    .values({
      date: result.date,
      market,
      symbol,
      light: result.light,
      snapshot: JSON.stringify({
        indicators: result.indicators,
        groups: result.groups,
        barsUsed: result.barsUsed,
      }),
    })
    .onConflictDoNothing()
    .returning({ id: schema.signalLights.id });
  return inserted.length > 0;
}

let signalLightsCache: { at: number; value: SignalLightsOut } | null = null;

async function buildSignalLights(ctx: Ctx): Promise<SignalLightsOut> {
  if (
    signalLightsCache &&
    Date.now() - signalLightsCache.at < INTL_CACHE_MS
  ) {
    return signalLightsCache.value;
  }
  const computed = await computeUsSignalLights();
  const stocks: SignalLightsOut["stocks"] = [];
  let asOf: string | null = null;
  for (const entry of computed) {
    const rounded = roundSignal(entry.result);
    if (!entry.stale) {
      try {
        await storeSignalLightIfMissing(ctx, SIGNAL_MARKET, entry.symbol, rounded);
      } catch {
        // History is best-effort on the read path; the cron action
        // is the durable writer and reports its own failures.
      }
      if (rounded.date && (asOf == null || rounded.date > asOf)) {
        asOf = rounded.date;
      }
    }
    stocks.push({
      symbol: entry.symbol,
      date: entry.stale ? null : rounded.date,
      light: entry.stale ? "insufficient" : rounded.light,
      barsUsed: rounded.barsUsed,
      indicators: entry.stale ? null : rounded.indicators,
      groups: entry.stale ? [] : rounded.groups,
    });
  }
  const value: SignalLightsOut = {
    ok: stocks.some((s) => s.light !== "insufficient"),
    message: "美股燈號試算完成",
    asOf,
    stocks,
  };
  if (value.ok) signalLightsCache = { at: Date.now(), value };
  return value;
}

// US content for the 排行 / 板塊 / 因子 pages (added 2026-12-10, user:
// 「排行、板塊、行事曆三頁也加入美股成份」) — the 13 US watchlist
// tickers, the S&P 500 benchmark and 11 GICS sector ETFs, all fed by
// the SAME Yahoo Finance 1-year daily bars as the signal lights and
// the 方法6 US weekly expectations (fetchUsYearBars), cached in
// memory as one bundle for INTL_CACHE_MS. Computed live, nothing
// stored; the tickers and ETFs stay display-only — they never enter
// the Taiwan watchlist, the mantra ledger, the sim accounts, the
// focus picker or any strategy scope. Boards that need data the US
// market does not publish for this site （法人買賣超 / 融資） are not
// computed at all; the pages say so.
// ---------------------------------------------------------------------------

// Per-stock 方法6・週期望值 shape, shared by the US boards /
// sectors rows (Space's stockWeeklyOut): one ticker's own weekly
// windows plus its basis session date. The window shape is inlined
// here (identical to stockWeeklyWindowOut, which is declared later
// in this file) so this block stays declaration-order safe. The
// Taiwan per-stock track (getStockWeeklyExpectations) uses
// { code, windows } instead.
const stockWeeklyOut = z.object({
  symbol: z.string(),
  asOf: z.string().nullable(),
  windows: z.array(
    z.object({
      windowDays: z.number(),
      label: z.string(),
      weeksUsed: z.number(),
      expectedPct: z.number().nullable(),
      direction: z.enum(["up", "down", "flat"]).nullable(),
    }),
  ),
});

const US_SPX_KEY = "^GSPC";

/** 1-year daily bars for the 13 US tickers plus the S&P 500
 *  benchmark (map key "^GSPC"), fetched in parallel — the US
 *  boards / sectors / factor views all read from it. No
 *  bundle-level cache here (architecture fix #3): the per-symbol
 *  bar-store underneath fetchUsYearBars is the single caching
 *  layer — this map is just the parallel fan-out. A ticker whose
 *  fetch fails maps to an empty series and its rows honestly
 *  degrade （資料不足）, never invented numbers. */
async function fetchUsBarsBundle(): Promise<Map<string, UsYearBar[]>> {
  const map = new Map<string, UsYearBar[]>();
  const jobs: Array<Promise<void>> = US_WATCH_STOCKS.map(async (s) => {
    try {
      map.set(s.symbol, await fetchUsYearBars(s.symbol));
    } catch {
      map.set(s.symbol, []);
    }
  });
  jobs.push(
    (async () => {
      try {
        map.set(US_SPX_KEY, await fetchUsYearBars("%5EGSPC"));
      } catch {
        map.set(US_SPX_KEY, []);
      }
    })(),
  );
  await Promise.all(jobs);
  return map;
}

/** 方法6・週期望值 windows for one US ticker from bars already in
 *  hand — the identical computation getUsWeeklyExpectations runs
 *  (same windows, same flat band, same fewer-than-4-weekly-changes
 *  資料不足 rule), so the figure agrees everywhere it appears. */
function usWeeklyFor(
  symbol: string,
  bars: UsYearBar[],
  wp: MethodParams,
): z.infer<typeof stockWeeklyOut> {
  const band = wp.flatBand ?? FLAT_BAND;
  const windowDaysList = [
    ...new Set([wp.windowA ?? 60, wp.windowB ?? 120]),
  ].sort((a, b) => a - b);
  const days: IndexDay[] = bars.map((b) => ({
    date: b.date,
    close: b.close,
    changePct: 0,
    valueYi: null,
  }));
  const asOf = days.length > 0 ? (days[days.length - 1]?.date ?? null) : null;
  const weeks = buildWeeks(days);
  const lastIndex = days.length - 1;
  const windows = windowDaysList.map((windowDays) => {
    const exp =
      lastIndex >= 0 ? weeklyExpectation(weeks, lastIndex, windowDays) : null;
    return {
      windowDays,
      label: weeklyWindowLabel(windowDays),
      weeksUsed: exp?.weeksUsed ?? 0,
      expectedPct: exp?.expectedPct ?? null,
      direction: exp ? bandClass(exp.expectedPct, band) : null,
    };
  });
  return { symbol, asOf, windows };
}

/** The signal light for one US ticker computed from bars already in
 *  hand (completed sessions only, the same freshness guard as
 *  computeUsSignalLights) — light + basis date only; the full
 *  per-condition breakdown lives on the 觀察名單 page. */
function usLightFromBars(bars: UsYearBar[]): {
  light: SignalLightResult["light"];
  date: string | null;
} {
  const { bars: usable, stale } = completedUsBars(bars);
  if (stale || usable.length === 0) {
    return { light: "insufficient", date: null };
  }
  const result = computeSignalLight(barsFromRows(usable));
  return { light: result.light, date: result.date };
}

/** Daily change % per session date for one bar series. */
function changePctByDate(bars: UsYearBar[]): Map<string, number> {
  const map = new Map<string, number>();
  bars.forEach((b, i) => {
    const prev = i > 0 ? bars[i - 1] : undefined;
    map.set(
      b.date,
      prev && prev.close > 0
        ? Math.round(((b.close - prev.close) / prev.close) * 10000) / 100
        : 0,
    );
  });
  return map;
}

/** A US ticker's bars as HistStock points (the per-stock model
 *  board's input shape), with the session dates kept alongside. */
type UsSeries = {
  symbol: string;
  name: string;
  dates: string[];
  pts: HistStock[];
};

function usSeriesOf(symbol: string, name: string, bars: UsYearBar[]): UsSeries {
  const dates: string[] = [];
  const pts: HistStock[] = [];
  bars.forEach((b, i) => {
    const prev = i > 0 ? bars[i - 1] : undefined;
    dates.push(b.date);
    pts.push({
      name,
      close: b.close,
      changePct:
        prev && prev.close > 0
          ? Math.round(((b.close - prev.close) / prev.close) * 10000) / 100
          : 0,
      value: b.volume != null ? b.volume * b.close : 0,
      volume: b.volume ?? 0,
    });
  });
  return { symbol, name, dates, pts };
}

const usLightEnum = z.enum([
  "buy",
  "watch",
  "avoid",
  "bottom_watch",
  "insufficient",
]);

const usFactRowOut = z.object({
  symbol: z.string(),
  name: z.string(),
  // Latest session date (YYYY-MM-DD, America/New_York).
  date: z.string(),
  close: z.number(),
  changePct: z.number(),
  status: z.enum(["prev_close", "intraday", "closed_today"]),
  // Latest bar's volume (shares) and traded value (volume × close,
  // USD) from the 1-year bar series.
  volume: z.number().nullable(),
  valueUsd: z.number().nullable(),
  // Prior-year highest high / lowest low the latest close is
  // compared against (null when the series is too short).
  yearHigh: z.number().nullable(),
  yearLow: z.number().nullable(),
  isYearHigh: z.boolean(),
  isYearLow: z.boolean(),
  sessions: z.number(),
  light: usLightEnum,
  lightDate: z.string().nullable(),
  weekly: stockWeeklyOut.nullable(),
});

const usStreakRowOut = z.object({
  symbol: z.string(),
  name: z.string(),
  close: z.number(),
  changePct: z.number(),
  probability: z.number(),
  streakUp: z.number(),
  streakDown: z.number(),
  light: usLightEnum,
  lightDate: z.string().nullable(),
  weekly: stockWeeklyOut.nullable(),
});

const boardValidationOut = z
  .object({
    evalDays: z.number(),
    upSamples: z.number(),
    upHitRate: z.number().nullable(),
    upAvgExcess: z.number().nullable(),
    downSamples: z.number(),
    downHitRate: z.number().nullable(),
    downAvgExcess: z.number().nullable(),
  })
  .nullable();

const usBoardsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  sessionsUsed: z.number(),
  // Latest S&P 500 daily change % — the US boards' benchmark.
  benchmarkChangePct: z.number().nullable(),
  facts: z.array(usFactRowOut),
  up: z.array(usStreakRowOut),
  down: z.array(usStreakRowOut),
  validation: boardValidationOut,
});

type UsBoardsOut = z.infer<typeof usBoardsResponse>;
type UsStreakRow = z.infer<typeof usStreakRowOut>;

function usStreakRowAt(
  series: UsSeries,
  t: number,
  extras: {
    light: UsStreakRow["light"];
    lightDate: string | null;
    weekly: UsStreakRow["weekly"];
  },
): UsStreakRow | null {
  const upto = series.pts.slice(0, t + 1);
  if (upto.length < 21) return null;
  const atPt = series.pts[t];
  if (!atPt) return null;
  const st = streakOf(upto);
  return {
    symbol: series.symbol,
    name: series.name,
    close: atPt.close,
    changePct: atPt.changePct,
    probability: stockProbability(upto),
    streakUp: st.up,
    streakDown: st.down,
    light: extras.light,
    lightDate: extras.lightDate,
    weekly: extras.weekly,
  };
}

let usBoardsCache: { key: string; at: number; value: UsBoardsOut } | null =
  null;

async function computeUsBoards(ctx: Ctx): Promise<UsBoardsOut> {
  const allParams = await loadMethodParams(ctx);
  const wp = allParams.weekly;
  const cacheKey = paramsFingerprint(wp);
  if (
    usBoardsCache &&
    usBoardsCache.key === cacheKey &&
    Date.now() - usBoardsCache.at < INTL_CACHE_MS
  ) {
    return usBoardsCache.value;
  }
  const [bundle, quotes] = await Promise.all([
    fetchUsBarsBundle(),
    fetchUsWatchStocks(),
  ]);
  const quoteBySymbol = new Map(quotes.map((q) => [q.symbol, q]));
  const spxBars = bundle.get(US_SPX_KEY) ?? [];
  const spxChange = changePctByDate(spxBars);
  const lastSpx = spxBars[spxBars.length - 1];
  const benchmarkChangePct = lastSpx
    ? (spxChange.get(lastSpx.date) ?? null)
    : null;

  const facts: UsBoardsOut["facts"] = [];
  const seriesList: UsSeries[] = [];
  const extrasBySymbol = new Map<
    string,
    { light: UsStreakRow["light"]; lightDate: string | null; weekly: UsStreakRow["weekly"] }
  >();
  let tradeDate = "";
  let sessionsUsed = 0;
  for (const s of US_WATCH_STOCKS) {
    const bars = bundle.get(s.symbol) ?? [];
    const series = usSeriesOf(s.symbol, s.name, bars);
    seriesList.push(series);
    const light = usLightFromBars(bars);
    const weekly = bars.length > 0 ? usWeeklyFor(s.symbol, bars, wp) : null;
    extrasBySymbol.set(s.symbol, {
      light: light.light,
      lightDate: light.date,
      weekly,
    });
    const lastBar = bars[bars.length - 1];
    if (lastBar && lastBar.date > tradeDate) tradeDate = lastBar.date;
    sessionsUsed = Math.max(sessionsUsed, bars.length);
    const quote = quoteBySymbol.get(s.symbol);
    if (!lastBar && !quote) continue;
    const prior = bars.slice(0, -1);
    const yearHigh =
      prior.length > 0
        ? Math.max(...prior.map((b) => b.high))
        : null;
    const yearLow =
      prior.length > 0 ? Math.min(...prior.map((b) => b.low)) : null;
    const lastPt = series.pts[bars.length - 1];
    facts.push({
      symbol: s.symbol,
      name: s.name,
      date: quote?.date ?? lastBar?.date ?? "",
      close: quote?.close ?? lastBar?.close ?? 0,
      changePct: quote?.changePct ?? lastPt?.changePct ?? 0,
      status: quote?.status ?? "prev_close",
      volume: lastBar?.volume ?? null,
      valueUsd:
        lastBar?.volume != null
          ? Math.round(lastBar.volume * lastBar.close)
          : null,
      yearHigh: yearHigh != null ? round2(yearHigh) : null,
      yearLow: yearLow != null ? round2(yearLow) : null,
      isYearHigh:
        lastBar != null && yearHigh != null && lastBar.close >= yearHigh,
      isYearLow:
        lastBar != null && yearLow != null && lastBar.close <= yearLow,
      sessions: bars.length,
      light: light.light,
      lightDate: light.date,
      weekly,
    });
  }

  const dummyExtras = {
    light: "insufficient" as const,
    lightDate: null,
    weekly: null,
  };
  const latestRows: UsStreakRow[] = [];
  for (const series of seriesList) {
    if (series.pts.length === 0) continue;
    const row = usStreakRowAt(
      series,
      series.pts.length - 1,
      extrasBySymbol.get(series.symbol) ?? dummyExtras,
    );
    if (row) latestRows.push(row);
  }
  const up = latestRows
    .filter((r) => r.streakUp >= 2)
    .sort((a, b) => b.probability - a.probability || b.streakUp - a.streakUp)
    .slice(0, 20);
  const down = latestRows
    .filter((r) => r.streakDown >= 2)
    .sort((a, b) => a.probability - b.probability || b.streakDown - a.streakDown)
    .slice(0, 20);

  // Validation: replay the same board rule over the last ~20
  // sessions; a pick hits when its next-session return beats (up
  // board) or trails (down board) the S&P 500 that day — the US
  // counterpart of the Taiwan boards' TAIEX benchmark.
  let evalDays = 0;
  let upSamples = 0;
  let upHits = 0;
  let upExcess = 0;
  let downSamples = 0;
  let downHits = 0;
  let downExcess = 0;
  const spxDates = spxBars.map((b) => b.date);
  const dateIdxBySymbol = new Map<string, Map<string, number>>();
  for (const series of seriesList) {
    const m = new Map<string, number>();
    series.dates.forEach((d, i) => m.set(d, i));
    dateIdxBySymbol.set(series.symbol, m);
  }
  const firstEval = Math.max(25, spxDates.length - 21);
  for (let t = firstEval; t < spxDates.length - 1; t++) {
    const evalDate = spxDates[t];
    if (!evalDate) continue;
    evalDays += 1;
    const cand: Array<{ row: UsStreakRow; series: UsSeries; idx: number }> =
      [];
    for (const series of seriesList) {
      const idx = dateIdxBySymbol.get(series.symbol)?.get(evalDate);
      if (idx == null) continue;
      const row = usStreakRowAt(series, idx, dummyExtras);
      if (row) cand.push({ row, series, idx });
    }
    const upPicks = cand
      .filter((c) => c.row.streakUp >= 2)
      .sort(
        (a, b) =>
          b.row.probability - a.row.probability ||
          b.row.streakUp - a.row.streakUp,
      )
      .slice(0, 20);
    const downPicks = cand
      .filter((c) => c.row.streakDown >= 2)
      .sort(
        (a, b) =>
          a.row.probability - b.row.probability ||
          b.row.streakDown - a.row.streakDown,
      )
      .slice(0, 20);
    for (const p of upPicks) {
      const np = p.series.pts[p.idx + 1];
      const nextDate = p.series.dates[p.idx + 1];
      if (!np || !nextDate) continue;
      const bench = spxChange.get(nextDate);
      if (bench == null) continue;
      const excess = np.changePct - bench;
      upSamples += 1;
      upExcess += excess;
      if (excess > 0) upHits += 1;
    }
    for (const p of downPicks) {
      const np = p.series.pts[p.idx + 1];
      const nextDate = p.series.dates[p.idx + 1];
      if (!np || !nextDate) continue;
      const bench = spxChange.get(nextDate);
      if (bench == null) continue;
      const excess = np.changePct - bench;
      downSamples += 1;
      downExcess += excess;
      if (excess < 0) downHits += 1;
    }
  }
  const validation: UsBoardsOut["validation"] =
    evalDays > 0
      ? {
          evalDays,
          upSamples,
          upHitRate:
            upSamples > 0
              ? Math.round((upHits / upSamples) * 1000) / 10
              : null,
          upAvgExcess:
            upSamples > 0
              ? Math.round((upExcess / upSamples) * 100) / 100
              : null,
          downSamples,
          downHitRate:
            downSamples > 0
              ? Math.round((downHits / downSamples) * 1000) / 10
              : null,
          downAvgExcess:
            downSamples > 0
              ? Math.round((downExcess / downSamples) * 100) / 100
              : null,
        }
      : null;

  const value: UsBoardsOut = {
    ok: facts.length > 0,
    message:
      facts.length > 0
        ? "美股排行已計算"
        : "美股日線來源暫時無回應，請稍後再試。",
    tradeDate,
    sessionsUsed,
    benchmarkChangePct:
      benchmarkChangePct != null ? round2(benchmarkChangePct) : null,
    facts,
    up,
    down,
    validation,
  };
  if (value.ok) {
    usBoardsCache = { key: cacheKey, at: Date.now(), value };
  }
  return value;
}

// ---------------------------------------------------------------------------
// US sector rotation （板塊頁美股版） — hybrid design (user-approved
// 2026-12-10): the 11 GICS sector SPDR ETFs are the skeleton (each
// backed by dozens to hundreds of stocks, so the rotation is a real
// sector signal), computed with the SAME rule as the Taiwan sector
// page — 1/5/20-session returns, relative strength vs the benchmark
// (here the S&P 500 instead of the TAIEX), and the same
// 強勢/轉強/轉弱/弱勢 category from the 5- and 20-session RS signs.
// The 13 watchlist tickers are mapped into their sectors and listed
// under each ETF with their own change %, signal light and 方法6
// weekly expectation. The ETFs are display-only. There is no US
// institutional-investor flow source, so the 資金流向 section is
// not computed for the US view (the page states this).
// ---------------------------------------------------------------------------

const US_SECTOR_DEFS: Array<{ etf: string; name: string; members: string[] }> =
  [
    {
      etf: "XLK",
      name: "科技",
      members: ["NVDA", "QCOM", "AMD", "AVGO", "TSM", "MSFT", "AAPL", "FTNT"],
    },
    { etf: "XLC", name: "通訊服務", members: ["GOOGL", "META"] },
    { etf: "XLY", name: "非必需消費", members: ["AMZN", "TSLA"] },
    { etf: "XLV", name: "醫療", members: ["BIIB"] },
    { etf: "XLF", name: "金融", members: [] },
    { etf: "XLE", name: "能源", members: [] },
    { etf: "XLB", name: "原物料", members: [] },
    { etf: "XLI", name: "工業", members: [] },
    { etf: "XLU", name: "公用", members: [] },
    { etf: "XLP", name: "必需消費", members: [] },
    { etf: "XLRE", name: "房地產", members: [] },
  ];

const usSectorMemberOut = z.object({
  symbol: z.string(),
  name: z.string(),
  changePct: z.number().nullable(),
  light: usLightEnum,
  lightDate: z.string().nullable(),
  weekly: stockWeeklyOut.nullable(),
});

const usSectorRowOut = z.object({
  etf: z.string(),
  name: z.string(),
  close: z.number().nullable(),
  chg1d: z.number().nullable(),
  chg5d: z.number().nullable(),
  chg20d: z.number().nullable(),
  // Relative strength vs the S&P 500 over 5 / 20 sessions (pp).
  rs5: z.number().nullable(),
  rs20: z.number().nullable(),
  category: z.enum(["strong", "turningUp", "turningDown", "weak", "unknown"]),
  members: z.array(usSectorMemberOut),
});

const usSectorsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  benchmark: z.object({
    chg1d: z.number().nullable(),
    chg5d: z.number().nullable(),
    chg20d: z.number().nullable(),
  }),
  counts: z.object({
    strong: z.number(),
    turningUp: z.number(),
    turningDown: z.number(),
    weak: z.number(),
  }),
  sectors: z.array(usSectorRowOut),
});

type UsSectorsOut = z.infer<typeof usSectorsResponse>;

async function fetchUsSectorEtfBars(): Promise<Map<string, UsYearBar[]>> {
  // No bundle-level cache here either (architecture fix #3): the
  // per-symbol bar-store underneath fetchUsYearBars is the single
  // caching layer — this map is just the parallel fan-out.
  const map = new Map<string, UsYearBar[]>();
  await Promise.all(
    US_SECTOR_DEFS.map(async (def) => {
      try {
        map.set(def.etf, await fetchUsYearBars(def.etf));
      } catch {
        map.set(def.etf, []);
      }
    }),
  );
  return map;
}

async function computeUsSectors(ctx: Ctx): Promise<UsSectorsOut> {
  const allParams = await loadMethodParams(ctx);
  const wp = allParams.weekly;
  const [bundle, etfBars, quotes] = await Promise.all([
    fetchUsBarsBundle(),
    fetchUsSectorEtfBars(),
    fetchUsWatchStocks(),
  ]);
  const quoteBySymbol = new Map(quotes.map((q) => [q.symbol, q]));
  const nameBySymbol = new Map(US_WATCH_STOCKS.map((s) => [s.symbol, s.name]));
  const spxCloses = (bundle.get(US_SPX_KEY) ?? []).map((b) => b.close);
  const benchmark = {
    chg1d: pctBack(spxCloses, 1),
    chg5d: pctBack(spxCloses, 5),
    chg20d: pctBack(spxCloses, 20),
  };
  let tradeDate = "";
  const rows: UsSectorsOut["sectors"] = US_SECTOR_DEFS.map((def) => {
    const bars = etfBars.get(def.etf) ?? [];
    const closes = bars.map((b) => b.close);
    const lastBar = bars[bars.length - 1];
    if (lastBar && lastBar.date > tradeDate) tradeDate = lastBar.date;
    const chg1d = pctBack(closes, 1);
    const chg5d = pctBack(closes, 5);
    const chg20d = pctBack(closes, 20);
    const rs5 =
      chg5d != null && benchmark.chg5d != null
        ? round2(chg5d - benchmark.chg5d)
        : null;
    const rs20 =
      chg20d != null && benchmark.chg20d != null
        ? round2(chg20d - benchmark.chg20d)
        : null;
    const category: UsSectorsOut["sectors"][number]["category"] =
      rs5 == null || rs20 == null
        ? "unknown"
        : rs20 >= 0 && rs5 >= 0
          ? "strong"
          : rs20 < 0 && rs5 >= 0
            ? "turningUp"
            : rs20 >= 0 && rs5 < 0
              ? "turningDown"
              : "weak";
    const members = def.members.map((symbol) => {
      const memberBars = bundle.get(symbol) ?? [];
      const light = usLightFromBars(memberBars);
      return {
        symbol,
        name: nameBySymbol.get(symbol) ?? symbol,
        changePct: quoteBySymbol.get(symbol)?.changePct ?? null,
        light: light.light,
        lightDate: light.date,
        weekly:
          memberBars.length > 0 ? usWeeklyFor(symbol, memberBars, wp) : null,
      };
    });
    return {
      etf: def.etf,
      name: def.name,
      close: lastBar ? round2(lastBar.close) : null,
      chg1d,
      chg5d,
      chg20d,
      rs5,
      rs20,
      category,
      members,
    };
  });
  const catRank: Record<UsSectorsOut["sectors"][number]["category"], number> =
    { strong: 0, turningUp: 1, turningDown: 2, weak: 3, unknown: 4 };
  rows.sort(
    (a, b) =>
      catRank[a.category] - catRank[b.category] ||
      (b.rs20 ?? -Infinity) - (a.rs20 ?? -Infinity),
  );
  return {
    ok: rows.some((r) => r.close != null),
    message:
      rows.some((r) => r.close != null)
        ? "美股板塊輪動已計算"
        : "美股板塊 ETF 日線來源暫時無回應，請稍後再試。",
    tradeDate,
    benchmark,
    counts: {
      strong: rows.filter((r) => r.category === "strong").length,
      turningUp: rows.filter((r) => r.category === "turningUp").length,
      turningDown: rows.filter((r) => r.category === "turningDown").length,
      weak: rows.filter((r) => r.category === "weak").length,
    },
    sectors: rows,
  };
}

// ---------------------------------------------------------------------------
// US factor screener （因子選股美股縮減版） — only the three families
// the Yahoo daily bars can honestly feed: 動能 (20/60/120-session
// returns), 波動 (ATR % and annualized 20-session historical
// volatility — lower volatility scores higher), 技術面 (RSI-14 and
// MACD from the same computeIndicatorSeries factory as the focus
// page, plus close vs MA20/MA60). 價值/品質/成長/新聞情緒 have no
// US source on this site and are not computed (the page says so).
// Scoring mirrors the Taiwan screener: each component is
// percentile-ranked across the 13 tickers, family scores average
// their components, and the composite is the caller's weighted mean
// over the families available per stock. Read-only research.
// ---------------------------------------------------------------------------

const usFactorWeightsIn = z.object({
  momentum: z.number().min(0).max(100),
  volatility: z.number().min(0).max(100),
  technical: z.number().min(0).max(100),
});

const DEFAULT_US_FACTOR_WEIGHTS: z.infer<typeof usFactorWeightsIn> = {
  momentum: 34,
  volatility: 33,
  technical: 33,
};

const usFactorRowOut = z.object({
  symbol: z.string(),
  name: z.string(),
  dataDate: z.string(),
  close: z.number().nullable(),
  changePct: z.number().nullable(),
  sessions: z.number(),
  mom20: z.number().nullable(),
  mom60: z.number().nullable(),
  mom120: z.number().nullable(),
  atr14: z.number().nullable(),
  atrPct: z.number().nullable(),
  hv20: z.number().nullable(),
  // 20-session average volume (shares) and traded value (USD).
  avgVolShares20: z.number().nullable(),
  avgValueUsd20: z.number().nullable(),
  rsi14: z.number().nullable(),
  macdDif: z.number().nullable(),
  macdDea: z.number().nullable(),
  macdHist: z.number().nullable(),
  ma20: z.number().nullable(),
  ma60: z.number().nullable(),
  vsMa20Pct: z.number().nullable(),
  vsMa60Pct: z.number().nullable(),
  familyScores: z.object({
    momentum: z.number().nullable(),
    volatility: z.number().nullable(),
    technical: z.number().nullable(),
  }),
  familiesUsed: z.array(z.string()),
  composite: z.number().nullable(),
  unavailable: z.array(z.string()),
});

const usFactorScreenerResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOfDate: z.string(),
  weightsUsed: usFactorWeightsIn,
  rows: z.array(usFactorRowOut),
});

type UsFactorScreenerOut = z.infer<typeof usFactorScreenerResponse>;
type UsFactorWeights = z.infer<typeof usFactorWeightsIn>;
type UsFactorRawRow = Omit<
  z.infer<typeof usFactorRowOut>,
  "familyScores" | "familiesUsed" | "composite" | "unavailable"
>;

async function computeUsFactorScreener(
  weights: UsFactorWeights,
): Promise<UsFactorScreenerOut> {
  const bundle = await fetchUsBarsBundle();
  const rawRows: UsFactorRawRow[] = [];
  let asOfDate = "";
  for (const s of US_WATCH_STOCKS) {
    const bars = bundle.get(s.symbol) ?? [];
    const fBars: FactorBar[] = bars.map((b) => ({
      date: b.date,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volumeShares: b.volume,
      value: b.volume != null ? b.close * b.volume : null,
    }));
    const closes = fBars.map((b) => b.close);
    const n = closes.length;
    const last = n - 1;
    const close = n > 0 ? (closes[last] ?? null) : null;
    const dataDate = n > 0 ? (bars[last]?.date ?? "") : "";
    if (dataDate > asOfDate) asOfDate = dataDate;
    const prevClose = n >= 2 ? (closes[last - 1] ?? null) : null;
    const ret = (k: number): number | null => {
      if (last - k < 0 || close == null) return null;
      const base = closes[last - k] ?? 0;
      return base > 0 ? round2((close / base - 1) * 100) : null;
    };
    const atr = atr14Of(fBars);
    const hv = hv20Of(closes);
    const ma20Arr = smaArray(closes, 20);
    const ma60Arr = smaArray(closes, 60);
    const ma20 = last >= 0 ? (ma20Arr[last] ?? null) : null;
    const ma60 = last >= 0 ? (ma60Arr[last] ?? null) : null;
    let rsi14: number | null = null;
    let macdDif: number | null = null;
    let macdDea: number | null = null;
    let macdHist: number | null = null;
    if (n > 0) {
      const { sets } = computeIndicatorSeries(closes);
      for (let i = sets.length - 1; i >= 0; i--) {
        const set = sets[i];
        if (!set) continue;
        rsi14 = round2(set.rsi);
        macdDif = Math.round(set.dif * 1000) / 1000;
        macdDea = Math.round(set.dea * 1000) / 1000;
        macdHist = Math.round(set.hist * 1000) / 1000;
        break;
      }
    }
    const volBars = fBars.filter((b) => b.volumeShares != null).slice(-20);
    let avgVolShares20: number | null = null;
    let avgValueUsd20: number | null = null;
    if (volBars.length >= 20) {
      avgVolShares20 = Math.round(
        volBars.reduce((sum, b) => sum + (b.volumeShares ?? 0), 0) /
          volBars.length,
      );
      avgValueUsd20 = Math.round(
        volBars.reduce(
          (sum, b) => sum + (b.value ?? b.close * (b.volumeShares ?? 0)),
          0,
        ) / volBars.length,
      );
    }
    rawRows.push({
      symbol: s.symbol,
      name: s.name,
      dataDate,
      close: close != null ? round2(close) : null,
      changePct:
        close != null && prevClose != null && prevClose > 0
          ? round2(((close - prevClose) / prevClose) * 100)
          : null,
      sessions: n,
      mom20: ret(20),
      mom60: ret(60),
      mom120: ret(120),
      atr14: atr != null ? round2(atr) : null,
      atrPct:
        atr != null && close != null && close > 0
          ? round2((atr / close) * 100)
          : null,
      hv20: hv != null ? round2(hv) : null,
      avgVolShares20,
      avgValueUsd20,
      rsi14,
      macdDif,
      macdDea,
      macdHist,
      ma20: ma20 != null ? round2(ma20) : null,
      ma60: ma60 != null ? round2(ma60) : null,
      vsMa20Pct:
        ma20 != null && close != null && ma20 > 0
          ? round2((close / ma20 - 1) * 100)
          : null,
      vsMa60Pct:
        ma60 != null && close != null && ma60 > 0
          ? round2((close / ma60 - 1) * 100)
          : null,
    });
  }

  const familyOf = (
    pick: (r: UsFactorRawRow) => Array<{ value: number | null; invert: boolean }>,
  ): Map<string, number | null> => {
    const first = rawRows[0];
    const template = first ? pick(first) : [];
    const componentMaps: Array<Map<string, number>> = [];
    for (let c = 0; c < template.length; c++) {
      componentMaps.push(
        percentileScores(
          rawRows.map((r) => ({
            symbol: r.symbol,
            value: pick(r)[c]?.value ?? null,
          })),
          template[c]?.invert ?? false,
        ),
      );
    }
    const out = new Map<string, number | null>();
    for (const r of rawRows) {
      out.set(
        r.symbol,
        meanOf(componentMaps.map((m) => m.get(r.symbol) ?? null)),
      );
    }
    return out;
  };
  const momentumMap = familyOf((r) => [
    { value: r.mom20, invert: false },
    { value: r.mom60, invert: false },
    { value: r.mom120, invert: false },
  ]);
  const volatilityMap = familyOf((r) => [
    { value: r.atrPct, invert: true },
    { value: r.hv20, invert: true },
  ]);
  const technicalMap = familyOf((r) => [
    { value: r.rsi14, invert: false },
    { value: r.macdHist, invert: false },
    { value: r.vsMa20Pct, invert: false },
    { value: r.vsMa60Pct, invert: false },
  ]);

  const rows: UsFactorScreenerOut["rows"] = rawRows.map((r) => {
    const scores = {
      momentum: momentumMap.get(r.symbol) ?? null,
      volatility: volatilityMap.get(r.symbol) ?? null,
      technical: technicalMap.get(r.symbol) ?? null,
    };
    let denom = 0;
    let numer = 0;
    const familiesUsed: string[] = [];
    for (const key of ["momentum", "volatility", "technical"] as const) {
      const score = scores[key];
      const w = weights[key];
      if (score != null && w > 0) {
        denom += w;
        numer += score * w;
        familiesUsed.push(key);
      }
    }
    const unavailable: string[] = [];
    if (r.mom120 == null)
      unavailable.push(`120 日動能（歷史僅 ${r.sessions} 個交易日）`);
    if (r.atr14 == null) unavailable.push("ATR（資料不足）");
    if (r.hv20 == null) unavailable.push("歷史波動率（資料不足）");
    if (r.avgVolShares20 == null) unavailable.push("流動性（成交量資料不足）");
    if (r.rsi14 == null) unavailable.push("技術指標（資料不足）");
    return {
      ...r,
      familyScores: scores,
      familiesUsed,
      composite: denom > 0 ? Math.round((numer / denom) * 10) / 10 : null,
      unavailable,
    };
  });
  rows.sort((a, b) => (b.composite ?? -1) - (a.composite ?? -1));
  return {
    ok: rows.some((r) => r.sessions > 0),
    message:
      rows.some((r) => r.sessions > 0)
        ? "美股因子 Pipeline 計算完成"
        : "美股日線來源暫時無回應，請稍後再試。",
    asOfDate,
    weightsUsed: weights,
    rows,
  };
}

// ---------------------------------------------------------------------------
// Taiwan signal lights （燈號引擎 Phase 3, added 2026-12-10) — the
// SAME market-agnostic computeSignalLight engine and the SAME
// read-only SIGNAL_LIGHT_THRESHOLDS as the US lights, applied to
// the 32-stock Taiwan watchlist (WATCHLIST_STOCKS) only — the
// selection pool is the watchlist, nothing outside it. Bars are
// Yahoo Finance daily OHLCV for the .TW / .TWO tickers (the same
// source and suffix rule as yahooDailyCloses: TWSE names resolve
// under .TW, TPEx names — the bond ETFs — under .TWO). Lights rest
// on COMPLETED Taiwan sessions only: a bar dated today
// (Asia/Taipei) counts only once the 13:30 close has passed.
// Freshness guard, same discipline as Phase 1: the newest
// completed bar may lag the Taipei date by at most 14 calendar
// days — Taiwan's longest regular closure (the Lunar New Year
// break) runs about 11 days, so 14 still separates a holiday
// stretch from a broken feed; anything older, or a failed fetch,
// reports 資料不足 and never lights a lamp on old data. Rows are
// stored in signal_lights with market "TW", kept apart from the
// US rows by the (date, market, symbol) key, and never overwritten
// once stored. The daily writer is updateTwSignalLights on the
// 14:05 Asia/Taipei run (after the Taiwan close).
// ---------------------------------------------------------------------------

const TW_SIGNAL_MARKET = "TW";

/** The 32-stock selection pool: exactly the watchlist. */
const TW_SIGNAL_STOCKS: Array<{ symbol: string; name: string }> =
  WATCHLIST_STOCKS.map((s) => ({ symbol: s.symbol, name: s.name }));

/** symbol → the Yahoo suffix (.TW / .TWO) that resolved for it,
 *  remembered for the life of the process. Before this cache the
 *  three TPEx bond ETFs paid a wasted .TW probe on every single
 *  fetch; now the probe happens once and every Taiwan Yahoo
 *  consumer (fetchTwYearBars, yahooDailyCloses) shares the verdict. */
const TW_SUFFIX_CACHE = new Map<string, ".TW" | ".TWO">();

/** Suffix probe order for one Taiwan symbol: the remembered suffix
 *  first when known; otherwise OTC_SYMBOLS only decides which
 *  suffix is TRIED first (TPEx names .TWO, TWSE names .TW) — it
 *  never decides the result, the first suffix that returns a
 *  series wins. */
function twSuffixOrder(symbol: string): Array<".TW" | ".TWO"> {
  const known = TW_SUFFIX_CACHE.get(symbol);
  if (known) return [known, known === ".TW" ? ".TWO" : ".TW"];
  return OTC_SYMBOLS.has(symbol) ? [".TWO", ".TW"] : [".TW", ".TWO"];
}

/** Yahoo daily OHLCV bars for one Taiwan ticker over the past
 *  year, through the shared bar-store: TWSE symbols under .TW,
 *  TPEx symbols (the bond ETFs) under .TWO — the first suffix
 *  that returns a series wins and is remembered in
 *  TW_SUFFIX_CACHE. Session dates are Asia/Taipei. Failure
 *  semantics unchanged: both suffixes empty/failed yields []. */
async function fetchTwYearBars(symbol: string): Promise<UsYearBar[]> {
  for (const suffix of twSuffixOrder(symbol)) {
    try {
      const bars = await fetchYearBars(
        `${symbol}${suffix}`,
        "Asia/Taipei",
      );
      if (bars.length > 0) {
        TW_SUFFIX_CACHE.set(symbol, suffix);
        return bars;
      }
    } catch {
      // try the next suffix
    }
  }
  return [];
}

/** Trim the intraday bar and judge staleness for one Taiwan
 *  ticker's bars (13:30 Asia/Taipei close; 14-day freshness bound
 *  sized for the Lunar New Year closure — see the Phase 3 note). */
function completedTwBars(bars: UsYearBar[]): {
  bars: UsYearBar[];
  stale: boolean;
} {
  const now = tzNowParts("Asia/Taipei");
  let usable = bars;
  const last = bars[bars.length - 1];
  if (last && last.date === now.date && now.minutes < 13 * 60 + 30) {
    usable = bars.slice(0, -1);
  }
  const lastUsable = usable[usable.length - 1];
  if (!lastUsable) return { bars: usable, stale: true };
  const ageDays =
    (new Date(`${now.date}T00:00:00Z`).getTime() -
      new Date(`${lastUsable.date}T00:00:00Z`).getTime()) /
    86_400_000;
  return { bars: usable, stale: ageDays > 14 };
}

async function computeTwSignalLights(): Promise<SignalLightStockResult[]> {
  return Promise.all(
    TW_SIGNAL_STOCKS.map(async (s) => {
      let bars: UsYearBar[] = [];
      try {
        bars = await fetchTwYearBars(s.symbol);
      } catch {
        bars = [];
      }
      const { bars: usable, stale } = completedTwBars(bars);
      if (stale || usable.length === 0) {
        return {
          symbol: s.symbol,
          stale: true,
          result: {
            light: "insufficient" as const,
            date: usable[usable.length - 1]?.date ?? null,
            barsUsed: usable.length,
            indicators: null,
            groups: [],
          },
        };
      }
      return {
        symbol: s.symbol,
        stale: false,
        result: computeSignalLight(barsFromRows(usable)),
      };
    }),
  );
}

let twSignalLightsCache: { at: number; value: SignalLightsOut } | null = null;

async function buildTwSignalLights(ctx: Ctx): Promise<SignalLightsOut> {
  if (
    twSignalLightsCache &&
    Date.now() - twSignalLightsCache.at < INTL_CACHE_MS
  ) {
    return twSignalLightsCache.value;
  }
  const computed = await computeTwSignalLights();
  const stocks: SignalLightsOut["stocks"] = [];
  let asOf: string | null = null;
  for (const entry of computed) {
    const rounded = roundSignal(entry.result);
    if (!entry.stale) {
      try {
        await storeSignalLightIfMissing(
          ctx,
          TW_SIGNAL_MARKET,
          entry.symbol,
          rounded,
        );
      } catch {
        // History is best-effort on the read path; the 14:05 cron
        // action is the durable writer and reports its own failures.
      }
      if (rounded.date && (asOf == null || rounded.date > asOf)) {
        asOf = rounded.date;
      }
    }
    stocks.push({
      symbol: entry.symbol,
      date: entry.stale ? null : rounded.date,
      light: entry.stale ? "insufficient" : rounded.light,
      barsUsed: rounded.barsUsed,
      indicators: entry.stale ? null : rounded.indicators,
      groups: entry.stale ? [] : rounded.groups,
    });
  }
  const value: SignalLightsOut = {
    ok: stocks.some((s) => s.light !== "insufficient"),
    message: "台股燈號試算完成",
    asOf,
    stocks,
  };
  if (value.ok) twSignalLightsCache = { at: Date.now(), value };
  return value;
}

// ---------------------------------------------------------------------------
// 型態與背離掃描 (pattern / divergence / volume scan, added
// 2026-12-11) — scanPatterns (engine.ts) over the SAME 32-stock
// Taiwan watchlist pool and the SAME Yahoo 1-year daily bars as the
// Taiwan signal lights (fetchTwYearBars + completedTwBars: only
// completed Taiwan sessions, the 14-day staleness guard sized for
// the Lunar New Year closure). Three fact families per stock —
// K線型態， price-vs-RSI / price-vs-MACD divergences, and volume-
// price anomalies — each hit dated to its occurrence session with
// a one-line factual note. No direction calls, no advice.
// Series that are effectively close-only (the OTC bond ETFs: no
// real intraday range in the feed) are scanned only for what
// closes can prove — the engine reports hasOhlc / hasVolume per
// stock and the page discloses which stocks were close-only.
// Results are cached 10 minutes like the lights; hits are stored
// in pattern_signals keyed by (basis_date, symbol, kind,
// signal_date) — the daily writer is updatePatternScan on the
// 14:05 Asia/Taipei run, and the read path stores best-effort for
// a basis date it computed first, exactly like the lights.
// ---------------------------------------------------------------------------

const patternSignalOut = z.object({
  symbol: z.string(),
  name: z.string(),
  category: z.enum(["pattern", "divergence", "volume"]),
  kind: z.string(),
  // Occurrence session date, YYYY-MM-DD.
  date: z.string(),
  note: z.string(),
  // First swing-point date for the two-point kinds (divergences
  // and double bottoms carry detail.date1 from the engine); the
  // focus chart uses it to anchor the marker / connector at the
  // earlier swing point. Null for single-bar kinds.
  anchorDate: z.string().nullable(),
});

const patternScopeOut = z.object({
  symbol: z.string(),
  name: z.string(),
  // The stock's own basis session (its latest completed bar).
  basisDate: z.string().nullable(),
  // False = effectively close-only feed: only close-provable
  // families were scanned for this stock.
  ohlc: z.boolean(),
  volume: z.boolean(),
});

const patternScanResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  // The freshest basis date across the 32 stocks (YYYY-MM-DD).
  asOf: z.string().nullable(),
  signals: z.array(patternSignalOut),
  scopes: z.array(patternScopeOut),
});

type PatternScanOut = z.infer<typeof patternScanResponse>;

type PatternStockScan = {
  symbol: string;
  name: string;
  stale: boolean;
  basisDate: string | null;
  result: PatternScanResult | null;
};

async function computePatternScan(): Promise<PatternStockScan[]> {
  return Promise.all(
    TW_SIGNAL_STOCKS.map(async (s) => {
      let bars: UsYearBar[] = [];
      try {
        bars = await fetchTwYearBars(s.symbol);
      } catch {
        bars = [];
      }
      const { bars: usable, stale } = completedTwBars(bars);
      if (stale || usable.length === 0) {
        return {
          symbol: s.symbol,
          name: s.name,
          stale: true,
          basisDate: usable[usable.length - 1]?.date ?? null,
          result: null,
        };
      }
      return {
        symbol: s.symbol,
        name: s.name,
        stale: false,
        basisDate: usable[usable.length - 1]?.date ?? null,
        result: scanPatterns(barsFromRows(usable)),
      };
    }),
  );
}

/** Persist one scan hit when its (basis_date, symbol, kind,
 *  signal_date) row does not exist yet; returns true when a row
 *  was inserted. Never overwrites — a stored scan result for a
 *  basis date stands. */
async function storePatternSignalIfMissing(
  ctx: Ctx,
  basisDate: string,
  symbol: string,
  hit: PatternHit,
): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const inserted = await db
    .insert(schema.patternSignals)
    .values({
      basisDate,
      symbol,
      category: hit.category,
      kind: hit.kind,
      signalDate: hit.date,
      note: hit.note,
      detail: JSON.stringify(hit.detail),
    })
    .onConflictDoNothing()
    .returning({ id: schema.patternSignals.id });
  return inserted.length > 0;
}

let patternScanCache: { at: number; value: PatternScanOut } | null = null;

async function buildPatternScan(ctx: Ctx): Promise<PatternScanOut> {
  if (
    patternScanCache &&
    Date.now() - patternScanCache.at < INTL_CACHE_MS
  ) {
    return patternScanCache.value;
  }
  const computed = await computePatternScan();
  const signals: PatternScanOut["signals"] = [];
  const scopes: PatternScanOut["scopes"] = [];
  let asOf: string | null = null;
  for (const entry of computed) {
    scopes.push({
      symbol: entry.symbol,
      name: entry.name,
      basisDate: entry.stale ? null : entry.basisDate,
      ohlc: entry.result?.hasOhlc ?? false,
      volume: entry.result?.hasVolume ?? false,
    });
    if (entry.stale || !entry.result || !entry.basisDate) continue;
    if (asOf == null || entry.basisDate > asOf) asOf = entry.basisDate;
    for (const hit of entry.result.hits) {
      signals.push({
        symbol: entry.symbol,
        name: entry.name,
        category: hit.category,
        kind: hit.kind,
        date: hit.date,
        note: hit.note,
        anchorDate:
          typeof hit.detail.date1 === "string" ? hit.detail.date1 : null,
      });
      try {
        await storePatternSignalIfMissing(
          ctx,
          entry.basisDate,
          entry.symbol,
          hit,
        );
      } catch {
        // History is best-effort on the read path; the 14:05 cron
        // action is the durable writer and reports its own failures.
      }
    }
  }
  signals.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      a.symbol.localeCompare(b.symbol) ||
      a.kind.localeCompare(b.kind),
  );
  const value: PatternScanOut = {
    ok: computed.some((e) => !e.stale),
    message: "型態與背離掃描完成",
    asOf,
    signals,
    scopes,
  };
  if (value.ok) patternScanCache = { at: Date.now(), value };
  return value;
}

// ---------------------------------------------------------------------------
// 支撐壓力與波動提醒 (support / resistance + volatility scan,
// added 2026-12-11) — scanSrVol (engine.ts) over the SAME 32-stock
// Taiwan watchlist pool and the SAME Yahoo 1-year daily bars as
// the pattern scan (fetchTwYearBars + completedTwBars). Two fact
// families per stock: clustered swing-level breaks (levels from
// the bars before the latest session, no look-ahead) and the
// latest session's volatility facts against their published
// thresholds (SR_VOL_THRESHOLDS). Per-stock nearest support /
// resistance levels ride along in the same response — the 專注
// page computes its own copy from its own bars (see
// loadFocusDetail), the watchlist section reads them here.
// Close-only series skip only the ATR fact. Results are cached
// 10 minutes; hits are stored in sr_vol_signals keyed by
// (basis_date, symbol, kind, signal_date) — the daily writer is
// updateSrVolScan on the 14:05 Asia/Taipei run, and the read path
// stores best-effort exactly like the pattern scan.
// ---------------------------------------------------------------------------

const srLevelOut = z.object({
  price: z.number(),
  touches: z.number(),
  lastDate: z.string(),
  distancePct: z.number(),
});

const srVolSignalOut = z.object({
  symbol: z.string(),
  name: z.string(),
  category: z.enum(["sr", "volatility"]),
  kind: z.string(),
  date: z.string(),
  note: z.string(),
});

const srVolStockOut = z.object({
  symbol: z.string(),
  name: z.string(),
  basisDate: z.string().nullable(),
  ohlc: z.boolean(),
  close: z.number().nullable(),
  support: srLevelOut.nullable(),
  resistance: srLevelOut.nullable(),
  ma20: z.number().nullable(),
  biasPct: z.number().nullable(),
  bbWidthPct: z.number().nullable(),
  bbPercentile: z.number().nullable(),
  atr14: z.number().nullable(),
  atrMedian: z.number().nullable(),
  atrRatio: z.number().nullable(),
  high60: z.number().nullable(),
  drawdownPct: z.number().nullable(),
});

const srVolScanResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string().nullable(),
  thresholds: z.object({
    lookback: z.number(),
    clusterTolPct: z.number(),
    minTouches: z.number(),
    biasPct: z.number(),
    bbLookback: z.number(),
    bbSqueezePctile: z.number(),
    bbExpandPctile: z.number(),
    atrPeriod: z.number(),
    atrLookback: z.number(),
    atrRatio: z.number(),
    ddWindow: z.number(),
    ddPct: z.number(),
  }),
  signals: z.array(srVolSignalOut),
  stocks: z.array(srVolStockOut),
});

type SrVolScanOut = z.infer<typeof srVolScanResponse>;

const SR_VOL_THRESHOLDS_OUT = {
  lookback: SR_VOL_THRESHOLDS.lookback,
  clusterTolPct: SR_VOL_THRESHOLDS.clusterTolPct,
  minTouches: SR_VOL_THRESHOLDS.minTouches,
  biasPct: SR_VOL_THRESHOLDS.biasPct,
  bbLookback: SR_VOL_THRESHOLDS.bbLookback,
  bbSqueezePctile: SR_VOL_THRESHOLDS.bbSqueezePctile,
  bbExpandPctile: SR_VOL_THRESHOLDS.bbExpandPctile,
  atrPeriod: SR_VOL_THRESHOLDS.atrPeriod,
  atrLookback: SR_VOL_THRESHOLDS.atrLookback,
  atrRatio: SR_VOL_THRESHOLDS.atrRatio,
  ddWindow: SR_VOL_THRESHOLDS.ddWindow,
  ddPct: SR_VOL_THRESHOLDS.ddPct,
};

type SrVolStockScan = {
  symbol: string;
  name: string;
  stale: boolean;
  basisDate: string | null;
  result: SrVolResult | null;
};

async function computeSrVolScan(): Promise<SrVolStockScan[]> {
  return Promise.all(
    TW_SIGNAL_STOCKS.map(async (s) => {
      let bars: UsYearBar[] = [];
      try {
        bars = await fetchTwYearBars(s.symbol);
      } catch {
        bars = [];
      }
      const { bars: usable, stale } = completedTwBars(bars);
      if (stale || usable.length === 0) {
        return {
          symbol: s.symbol,
          name: s.name,
          stale: true,
          basisDate: usable[usable.length - 1]?.date ?? null,
          result: null,
        };
      }
      return {
        symbol: s.symbol,
        name: s.name,
        stale: false,
        basisDate: usable[usable.length - 1]?.date ?? null,
        result: scanSrVol(barsFromRows(usable)),
      };
    }),
  );
}

async function storeSrVolSignalIfMissing(
  ctx: Ctx,
  basisDate: string,
  symbol: string,
  hit: SrVolHit,
): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const inserted = await db
    .insert(schema.srVolSignals)
    .values({
      basisDate,
      symbol,
      category: hit.category,
      kind: hit.kind,
      signalDate: hit.date,
      note: hit.note,
      detail: JSON.stringify(hit.detail),
    })
    .onConflictDoNothing()
    .returning({ id: schema.srVolSignals.id });
  return inserted.length > 0;
}

let srVolScanCache: { at: number; value: SrVolScanOut } | null = null;

async function buildSrVolScan(ctx: Ctx): Promise<SrVolScanOut> {
  if (
    srVolScanCache &&
    Date.now() - srVolScanCache.at < INTL_CACHE_MS
  ) {
    return srVolScanCache.value;
  }
  const computed = await computeSrVolScan();
  const signals: SrVolScanOut["signals"] = [];
  const stocks: SrVolScanOut["stocks"] = [];
  let asOf: string | null = null;
  for (const entry of computed) {
    const r = entry.stale ? null : entry.result;
    stocks.push({
      symbol: entry.symbol,
      name: entry.name,
      basisDate: r?.basisDate ?? null,
      ohlc: r?.hasOhlc ?? false,
      close: r?.close ?? null,
      support: r?.support ?? null,
      resistance: r?.resistance ?? null,
      ma20: r?.ma20 ?? null,
      biasPct: r?.biasPct ?? null,
      bbWidthPct: r?.bbWidthPct ?? null,
      bbPercentile: r?.bbPercentile ?? null,
      atr14: r?.atr14 ?? null,
      atrMedian: r?.atrMedian ?? null,
      atrRatio: r?.atrRatio ?? null,
      high60: r?.high60 ?? null,
      drawdownPct: r?.drawdownPct ?? null,
    });
    if (entry.stale || !entry.result || !entry.basisDate) continue;
    if (asOf == null || entry.basisDate > asOf) asOf = entry.basisDate;
    for (const hit of entry.result.hits) {
      signals.push({
        symbol: entry.symbol,
        name: entry.name,
        category: hit.category,
        kind: hit.kind,
        date: hit.date,
        note: hit.note,
      });
      try {
        await storeSrVolSignalIfMissing(
          ctx,
          entry.basisDate,
          entry.symbol,
          hit,
        );
      } catch {
        // Best-effort on the read path; the 14:05 cron action is
        // the durable writer.
      }
    }
  }
  signals.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      a.symbol.localeCompare(b.symbol) ||
      a.kind.localeCompare(b.kind),
  );
  const value: SrVolScanOut = {
    ok: computed.some((e) => !e.stale),
    message: "支撐壓力與波動掃描完成",
    asOf,
    thresholds: SR_VOL_THRESHOLDS_OUT,
    signals,
    stocks,
  };
  if (value.ok) srVolScanCache = { at: Date.now(), value };
  return value;
}

// SIGNAL_LIGHT_THRESHOLDS is read, never written, and no variant
// result is ever applied back to the live engine. The replay walks
// each of the 13 US tickers' Yahoo 1-year daily bars day by day and
// recomputes the light from the bar prefix ending that day (the
// engine's indicators are windowed or recursive, so a prefix
// computation is exactly the no-look-ahead value of that day).
// Scoring follows the research report §3.4:
//   - 買進 buy: forward 5 / 20-session close up = right, down =
//     wrong (an exactly-flat forward close is neither — counted
//     separately and excluded from the hit rate).
//   - 避開 avoid: forward close down = right, up = wrong.
//   - 抄底觀察 bottom_watch: within the next 10 sessions the close
//     reaches +5% from the signal-day close before any close
//     breaks −5% = right; a −5% break first, or 10 full sessions
//     with no +5% rebound, = wrong; a truncated window with
//     neither event is unscored (pending).
//   - 觀望 watch: never scored (it is the default, not a call).
// Days without enough forward bars are unscored, never guessed.
// The same completed-session / staleness guard as Phase 1 applies
// (completedUsBars): a stale or missing feed makes that ticker
// 資料不足 and it is excluded from every aggregate — old data
// never produces a replay light.
//
// Walk-forward (the codebase's established 60/40 shape, cf. the
// method optimizer): per ticker the replay days split by signal
// date into an in-sample first 60% and an out-of-sample last 40%.
// In-sample, a small pre-declared grid of variants around the two
// knife-edge buy thresholds (%b cap and RSI cap — the report §4.3 /
// §8 flag the %b 1.05 edge) is scored on buy signals only; the best
// in-sample variant is then compared, untouched, against the
// current thresholds out-of-sample. Variants are re-derived
// analytically from the base day's indicator snapshot and buy-group
// condition flags (the two variant thresholds feed ONLY the buy
// group, so bottom_watch / avoid outcomes are identical across
// variants) — the engine itself always runs the shipped v1
// thresholds. The verdict (the Phase 2 gate) applies the four
// criteria the user confirmed on 2026-12-10 (sample size, combined
// hit rate vs chance, out-of-sample stability, light noisiness) —
// all four must pass; a variant that wins BOTH segments is listed
// as a proposal only.
//
// Self-hosted port: the US pool (Phase 1b) and the Taiwan pool
// replay (Phase 3) are both ported here.
// ---------------------------------------------------------------------------

type ReplayDay = {
  /** Index into the ticker's usable bars (forward scoring). */
  idx: number;
  date: string;
  light: Exclude<SignalLightKind, "insufficient">;
  close: number;
  pctB: number;
  rsi: number;
  bottomMatched: boolean;
  avoidMatched: boolean;
  buyAboveMa: boolean;
  buyTrendLeg: boolean;
  buyMacd: boolean;
  buyRet20: boolean;
  /** Watch day whose ONLY failed buy condition is the %b cap. */
  pctbEdge: boolean;
};

function sliceBarsPrefix(bars: Bars, endExclusive: number): Bars {
  return {
    dates: bars.dates.slice(0, endExclusive),
    open: bars.open.slice(0, endExclusive),
    high: bars.high.slice(0, endExclusive),
    low: bars.low.slice(0, endExclusive),
    close: bars.close.slice(0, endExclusive),
    volume: bars.volume?.slice(0, endExclusive),
  };
}

type ScoreBucket = {
  scored: number;
  right: number;
  wrong: number;
  flat: number;
};

type BuyScore = ScoreBucket & { retSum: number; retCount: number };

function emptyBucket(): ScoreBucket {
  return { scored: 0, right: 0, wrong: 0, flat: 0 };
}

function emptyBuyScore(): BuyScore {
  return { scored: 0, right: 0, wrong: 0, flat: 0, retSum: 0, retCount: 0 };
}

function mergeBucket(a: ScoreBucket, b: ScoreBucket): ScoreBucket {
  return {
    scored: a.scored + b.scored,
    right: a.right + b.right,
    wrong: a.wrong + b.wrong,
    flat: a.flat + b.flat,
  };
}

function mergeBuyScore(a: BuyScore, b: BuyScore): BuyScore {
  return {
    ...mergeBucket(a, b),
    retSum: a.retSum + b.retSum,
    retCount: a.retCount + b.retCount,
  };
}

function hitRateOf(b: ScoreBucket): number | null {
  const decided = b.right + b.wrong;
  return decided > 0 ? Math.round((b.right / decided) * 1000) / 10 : null;
}

type SegmentAcc = {
  days: number;
  buy5: BuyScore;
  buy20: BuyScore;
  avoid5: ScoreBucket;
  avoid20: ScoreBucket;
  bottom10: ScoreBucket;
};

function emptySegment(): SegmentAcc {
  return {
    days: 0,
    buy5: emptyBuyScore(),
    buy20: emptyBuyScore(),
    avoid5: emptyBucket(),
    avoid20: emptyBucket(),
    bottom10: emptyBucket(),
  };
}

function mergeSegment(a: SegmentAcc, b: SegmentAcc): SegmentAcc {
  return {
    days: a.days + b.days,
    buy5: mergeBuyScore(a.buy5, b.buy5),
    buy20: mergeBuyScore(a.buy20, b.buy20),
    avoid5: mergeBucket(a.avoid5, b.avoid5),
    avoid20: mergeBucket(a.avoid20, b.avoid20),
    bottom10: mergeBucket(a.bottom10, b.bottom10),
  };
}

/** Score one segment (a set of replay days of ONE ticker) against
 *  that ticker's close series, per report §3.4. */
function scoreSegment(days: ReplayDay[], closes: number[]): SegmentAcc {
  const acc = emptySegment();
  acc.days = days.length;
  const fwdRet = (idx: number, horizon: number): number | null => {
    const base = closes[idx];
    const fwd = closes[idx + horizon];
    if (base == null || fwd == null || !(base > 0)) return null;
    return (fwd / base - 1) * 100;
  };
  for (const day of days) {
    if (day.light === "buy" || day.light === "avoid") {
      for (const horizon of [5, 20] as const) {
        const ret = fwdRet(day.idx, horizon);
        if (ret == null) continue;
        const isBuy = day.light === "buy";
        const bucket = isBuy
          ? horizon === 5
            ? acc.buy5
            : acc.buy20
          : horizon === 5
            ? acc.avoid5
            : acc.avoid20;
        bucket.scored += 1;
        if (ret === 0) bucket.flat += 1;
        else if (isBuy ? ret > 0 : ret < 0) bucket.right += 1;
        else bucket.wrong += 1;
        if (isBuy) {
          const bs = bucket as BuyScore;
          bs.retSum += ret;
          bs.retCount += 1;
        }
      }
    } else if (day.light === "bottom_watch") {
      const c0 = closes[day.idx];
      if (c0 == null || !(c0 > 0)) continue;
      let outcome: "right" | "wrong" | "pending" = "pending";
      let windowFull = true;
      for (let j = 1; j <= 10; j++) {
        const c = closes[day.idx + j];
        if (c == null) {
          windowFull = false;
          break;
        }
        if (c <= c0 * 0.95) {
          outcome = "wrong";
          break;
        }
        if (c >= c0 * 1.05) {
          outcome = "right";
          break;
        }
      }
      if (outcome === "pending" && windowFull) outcome = "wrong";
      if (outcome === "right") {
        acc.bottom10.scored += 1;
        acc.bottom10.right += 1;
      } else if (outcome === "wrong") {
        acc.bottom10.scored += 1;
        acc.bottom10.wrong += 1;
      }
    }
  }
  return acc;
}

/** The light a variant threshold pair would have produced for one
 *  replay day, derived from the base (v1) day's snapshot: the %b
 *  cap and RSI cap feed only the buy group, so bottom_watch and
 *  avoid carry over unchanged. */
function variantLight(
  day: ReplayDay,
  pctbMax: number,
  rsiMax: number,
): ReplayDay["light"] {
  const T = SIGNAL_LIGHT_THRESHOLDS;
  if (day.bottomMatched) return "bottom_watch";
  if (day.avoidMatched) return "avoid";
  const buy =
    day.buyAboveMa &&
    day.buyTrendLeg &&
    day.buyMacd &&
    day.buyRet20 &&
    day.rsi >= T.rsiBuyMin &&
    day.rsi < rsiMax &&
    day.pctB >= T.pctBBuyMin &&
    day.pctB <= pctbMax;
  return buy ? "buy" : "watch";
}

const replayBucketOut = z.object({
  scored: z.number(),
  right: z.number(),
  wrong: z.number(),
  flat: z.number(),
  hitRate: z.number().nullable(),
});

const replayBuyOut = replayBucketOut.extend({
  avgRet: z.number().nullable(),
});

const replaySegmentOut = z.object({
  days: z.number(),
  buy5: replayBuyOut,
  buy20: replayBuyOut,
  avoid5: replayBucketOut,
  avoid20: replayBucketOut,
  bottom10: replayBucketOut,
});

function bucketOut(b: ScoreBucket) {
  return {
    scored: b.scored,
    right: b.right,
    wrong: b.wrong,
    flat: b.flat,
    hitRate: hitRateOf(b),
  };
}

function buyOut(b: BuyScore) {
  return {
    ...bucketOut(b),
    avgRet:
      b.retCount > 0 ? Math.round((b.retSum / b.retCount) * 100) / 100 : null,
  };
}

function segmentOut(acc: SegmentAcc) {
  return {
    days: acc.days,
    buy5: buyOut(acc.buy5),
    buy20: buyOut(acc.buy20),
    avoid5: bucketOut(acc.avoid5),
    avoid20: bucketOut(acc.avoid20),
    bottom10: bucketOut(acc.bottom10),
  };
}

const replayStockOut = z.object({
  symbol: z.string(),
  name: z.string(),
  ok: z.boolean(),
  message: z.string(),
  barsUsed: z.number(),
  firstDate: z.string().nullable(),
  lastDate: z.string().nullable(),
  latestLight: z
    .enum(["buy", "watch", "avoid", "bottom_watch"])
    .nullable(),
  days: z.number(),
  distBuy: z.number(),
  distWatch: z.number(),
  distAvoid: z.number(),
  distBottom: z.number(),
  flips: z.number(),
  buyWatchFlips: z.number(),
  pctbEdgeFlips: z.number(),
  pctbEdgeDays: z.number(),
  /** Consecutive-buy runs and their mean length in sessions —
   *  gate criterion 4 （燈號不太吵） is judged on the totals. */
  buyRuns: z.number(),
  avgBuyRunDays: z.number().nullable(),
  scores: replaySegmentOut,
});

const replayVariantOut = z.object({
  pctbMax: z.number(),
  rsiMax: z.number(),
  isCurrent: z.boolean(),
  isSelected: z.boolean(),
  inHitRate: z.number().nullable(),
  inScored: z.number(),
  outHitRate: z.number().nullable(),
  outScored: z.number(),
});

const signalReplayResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string().nullable(),
  stocksOk: z.number(),
  stocksTotal: z.number(),
  totals: z.object({
    days: z.number(),
    distBuy: z.number(),
    distWatch: z.number(),
    distAvoid: z.number(),
    distBottom: z.number(),
    flips: z.number(),
    buyWatchFlips: z.number(),
    pctbEdgeFlips: z.number(),
    pctbEdgeDays: z.number(),
    buyRuns: z.number(),
    avgBuyRunDays: z.number().nullable(),
    scores: replaySegmentOut,
  }),
  stocks: z.array(replayStockOut),
  walkForward: z.object({
    splitPct: z.number(),
    inFrom: z.string().nullable(),
    inTo: z.string().nullable(),
    outFrom: z.string().nullable(),
    outTo: z.string().nullable(),
    inSample: replaySegmentOut,
    outSample: replaySegmentOut,
    variants: z.array(replayVariantOut),
    gate: z.enum(["pass", "fail", "insufficient"]),
    gateTitle: z.string(),
    /** The four user-confirmed Phase 2 gate criteria (2026-12-10),
     *  each with its actual numbers and its own pass/fail — ALL
     *  four must pass to enter Phase 2. */
    criteria: z.array(
      z.object({
        key: z.string(),
        title: z.string(),
        pass: z.boolean(),
        detail: z.string(),
      }),
    ),
    reasons: z.array(z.string()),
    proposals: z.array(z.string()),
  }),
  thresholds: z.object({
    pctbBuyMin: z.number(),
    pctbBuyMax: z.number(),
    rsiBuyMin: z.number(),
    rsiBuyMax: z.number(),
    pctbBottomMax: z.number(),
  }),
});

type SignalReplayOut = z.infer<typeof signalReplayResponse>;

type ReplayStockWork = {
  stock: SignalReplayOut["stocks"][number];
  days: ReplayDay[];
  closes: number[];
};

/** One replay run's market binding: which pool, which bar source
 *  and completed-session guard, and how the gate verdict is worded.
 *  Phase 1b runs it for the US pool (gate → Phase 2); Phase 3 runs
 *  the identical computation for the Taiwan watchlist pool (gate →
 *  選股帳戶）. The scoring, walk-forward and criteria are shared —
 *  only the pool, the feed and the verdict wording differ. */
type SignalReplayConfig = {
  stocks: Array<{ symbol: string; name: string }>;
  fetchBars: (symbol: string) => Promise<UsYearBar[]>;
  completed: (bars: UsYearBar[]) => { bars: UsYearBar[]; stale: boolean };
  gatePassTitle: string;
  gateFailTitle: string;
  /** What passing unlocks ("Phase 2" / "選股帳戶"). */
  gateTarget: string;
  /** The account a pass would open ("模擬帳戶" / "選股帳戶"). */
  gateAccount: string;
};

async function computeSignalReplay(
  cfg: SignalReplayConfig,
): Promise<SignalReplayOut> {
  const T = SIGNAL_LIGHT_THRESHOLDS;
  const works: ReplayStockWork[] = await Promise.all(
    cfg.stocks.map(async (s) => {
      const insufficientStock: SignalReplayOut["stocks"][number] = {
        symbol: s.symbol,
        name: s.name,
        ok: false,
        message: "資料不足：來源無回應或資料過舊，本檔不列入回放。",
        barsUsed: 0,
        firstDate: null,
        lastDate: null,
        latestLight: null,
        days: 0,
        distBuy: 0,
        distWatch: 0,
        distAvoid: 0,
        distBottom: 0,
        flips: 0,
        buyWatchFlips: 0,
        pctbEdgeFlips: 0,
        pctbEdgeDays: 0,
        buyRuns: 0,
        avgBuyRunDays: null,
        scores: segmentOut(emptySegment()),
      };
      let bars: UsYearBar[] = [];
      try {
        bars = await cfg.fetchBars(s.symbol);
      } catch {
        bars = [];
      }
      const { bars: usable, stale } = cfg.completed(bars);
      if (stale || usable.length < T.minBars) {
        return { stock: insufficientStock, days: [], closes: [] };
      }
      const allBars = barsFromRows(usable);
      const closes = usable.map((b) => b.close);
      const days: ReplayDay[] = [];
      for (let i = T.minBars - 1; i < usable.length; i++) {
        const res = computeSignalLight(sliceBarsPrefix(allBars, i + 1));
        if (res.light === "insufficient" || !res.indicators) continue;
        const ind = res.indicators;
        const groupOf = (light: SignalLightKind) =>
          res.groups.find((g) => g.light === light);
        const buyGroup = groupOf("buy");
        const cond = (key: string) =>
          buyGroup?.conditions.find((c) => c.key === key)?.passed ?? false;
        const bottomMatched = groupOf("bottom_watch")?.matched ?? false;
        const avoidMatched = groupOf("avoid")?.matched ?? false;
        const buyAboveMa = cond("buy_above_ma");
        const buyTrendLeg = cond("buy_trend_leg");
        const buyMacd = cond("buy_macd");
        const buyRet20 = cond("buy_ret20");
        const pctbEdge =
          res.light === "watch" &&
          !bottomMatched &&
          !avoidMatched &&
          buyAboveMa &&
          buyTrendLeg &&
          buyMacd &&
          buyRet20 &&
          ind.rsi >= T.rsiBuyMin &&
          ind.rsi < T.rsiBuyMax &&
          ind.pctB >= T.pctBBuyMin &&
          ind.pctB > T.pctBBuyMax;
        days.push({
          idx: i,
          date: usable[i]?.date ?? "",
          light: res.light,
          close: ind.close,
          pctB: ind.pctB,
          rsi: ind.rsi,
          bottomMatched,
          avoidMatched,
          buyAboveMa,
          buyTrendLeg,
          buyMacd,
          buyRet20,
          pctbEdge,
        });
      }
      if (days.length === 0) {
        return { stock: insufficientStock, days: [], closes: [] };
      }
      let flips = 0;
      let buyWatchFlips = 0;
      let pctbEdgeFlips = 0;
      let pctbEdgeDays = 0;
      let buyRuns = 0;
      const dist = { buy: 0, watch: 0, avoid: 0, bottom_watch: 0 };
      for (let k = 0; k < days.length; k++) {
        const day = days[k];
        if (!day) continue;
        dist[day.light] += 1;
        if (day.pctbEdge) pctbEdgeDays += 1;
        const prev = k > 0 ? days[k - 1] : undefined;
        if (day.light === "buy" && prev?.light !== "buy") buyRuns += 1;
        if (prev && prev.light !== day.light) {
          flips += 1;
          const pair = [prev.light, day.light].sort().join("/");
          if (pair === "buy/watch") {
            buyWatchFlips += 1;
            if (prev.pctbEdge || day.pctbEdge) pctbEdgeFlips += 1;
          }
        }
      }
      const lastDay = days[days.length - 1];
      const stock: SignalReplayOut["stocks"][number] = {
        symbol: s.symbol,
        name: s.name,
        ok: true,
        message: "",
        barsUsed: usable.length,
        firstDate: days[0]?.date ?? null,
        lastDate: lastDay?.date ?? null,
        latestLight: lastDay?.light ?? null,
        days: days.length,
        distBuy: dist.buy,
        distWatch: dist.watch,
        distAvoid: dist.avoid,
        distBottom: dist.bottom_watch,
        flips,
        buyWatchFlips,
        pctbEdgeFlips,
        pctbEdgeDays,
        buyRuns,
        avgBuyRunDays:
          buyRuns > 0 ? Math.round((dist.buy / buyRuns) * 100) / 100 : null,
        scores: segmentOut(scoreSegment(days, closes)),
      };
      return { stock, days, closes };
    }),
  );

  const okWorks = works.filter((w) => w.stock.ok);
  const stocksOk = okWorks.length;
  let totalsAcc = emptySegment();
  const totalsDist = { buy: 0, watch: 0, avoid: 0, bottom: 0 };
  let totalsFlips = 0;
  let totalsBuyWatchFlips = 0;
  let totalsPctbEdgeFlips = 0;
  let totalsPctbEdgeDays = 0;
  let totalsBuyRuns = 0;
  let asOf: string | null = null;
  for (const w of okWorks) {
    totalsAcc = mergeSegment(totalsAcc, scoreSegment(w.days, w.closes));
    totalsDist.buy += w.stock.distBuy;
    totalsDist.watch += w.stock.distWatch;
    totalsDist.avoid += w.stock.distAvoid;
    totalsDist.bottom += w.stock.distBottom;
    totalsFlips += w.stock.flips;
    totalsBuyWatchFlips += w.stock.buyWatchFlips;
    totalsPctbEdgeFlips += w.stock.pctbEdgeFlips;
    totalsPctbEdgeDays += w.stock.pctbEdgeDays;
    totalsBuyRuns += w.stock.buyRuns;
    if (w.stock.lastDate && (asOf == null || w.stock.lastDate > asOf)) {
      asOf = w.stock.lastDate;
    }
  }

  // Walk-forward: per-ticker 60/40 split by signal date.
  const SPLIT = 0.6;
  let inAcc = emptySegment();
  let outAcc = emptySegment();
  let inFrom: string | null = null;
  let inTo: string | null = null;
  let outFrom: string | null = null;
  let outTo: string | null = null;
  type VariantWork = {
    pctbMax: number;
    rsiMax: number;
    inBuy: BuyScore;
    outBuy: BuyScore;
  };
  const variantGrid: Array<{ pctbMax: number; rsiMax: number }> = [];
  for (const pctbMax of [1.0, 1.05, 1.1, 1.15]) {
    for (const rsiMax of [70, 75, 80]) {
      variantGrid.push({ pctbMax, rsiMax });
    }
  }
  const variantWorks: VariantWork[] = variantGrid.map((v) => ({
    ...v,
    inBuy: emptyBuyScore(),
    outBuy: emptyBuyScore(),
  }));
  for (const w of okWorks) {
    const cut = Math.floor(w.days.length * SPLIT);
    const inDays = w.days.slice(0, cut);
    const outDays = w.days.slice(cut);
    inAcc = mergeSegment(inAcc, scoreSegment(inDays, w.closes));
    outAcc = mergeSegment(outAcc, scoreSegment(outDays, w.closes));
    for (const d of inDays) {
      if (inFrom == null || d.date < inFrom) inFrom = d.date;
      if (inTo == null || d.date > inTo) inTo = d.date;
    }
    for (const d of outDays) {
      if (outFrom == null || d.date < outFrom) outFrom = d.date;
      if (outTo == null || d.date > outTo) outTo = d.date;
    }
    for (const vw of variantWorks) {
      const relabel = (list: ReplayDay[]) =>
        list.map((d) => ({ ...d, light: variantLight(d, vw.pctbMax, vw.rsiMax) }));
      const inSeg = scoreSegment(relabel(inDays), w.closes);
      const outSeg = scoreSegment(relabel(outDays), w.closes);
      vw.inBuy = mergeBuyScore(vw.inBuy, mergeBuyScore(inSeg.buy5, inSeg.buy20));
      vw.outBuy = mergeBuyScore(
        vw.outBuy,
        mergeBuyScore(outSeg.buy5, outSeg.buy20),
      );
    }
  }

  // In-sample selection: best combined buy hit rate (5d + 20d),
  // needs >= 20 decided in-sample buy samples; ties break toward
  // more samples, then toward the shipped v1 thresholds.
  const isCurrentVariant = (v: { pctbMax: number; rsiMax: number }) =>
    v.pctbMax === T.pctBBuyMax && v.rsiMax === T.rsiBuyMax;
  let selected: VariantWork | null = null;
  for (const vw of variantWorks) {
    const decided = vw.inBuy.right + vw.inBuy.wrong;
    if (decided < 20) continue;
    if (!selected) {
      selected = vw;
      continue;
    }
    const selDecided = selected.inBuy.right + selected.inBuy.wrong;
    const rate = hitRateOf(vw.inBuy) ?? -1;
    const selRate = hitRateOf(selected.inBuy) ?? -1;
    if (
      rate > selRate ||
      (rate === selRate && decided > selDecided) ||
      (rate === selRate &&
        decided === selDecided &&
        isCurrentVariant(vw) &&
        !isCurrentVariant(selected))
    ) {
      selected = vw;
    }
  }
  const currentVariant =
    variantWorks.find((v) => isCurrentVariant(v)) ?? null;

  const variants: SignalReplayOut["walkForward"]["variants"] =
    variantWorks.map((vw) => ({
      pctbMax: vw.pctbMax,
      rsiMax: vw.rsiMax,
      isCurrent: isCurrentVariant(vw),
      isSelected: selected === vw,
      inHitRate: hitRateOf(vw.inBuy),
      inScored: vw.inBuy.scored,
      outHitRate: hitRateOf(vw.outBuy),
      outScored: vw.outBuy.scored,
    }));

  // Phase 2 gate — the four criteria the user confirmed on
  // 2026-12-10. ALL four must pass to enter Phase 2; each
  // criterion is reported with its own actual numbers and its own
  // pass/fail, and a failure names the failed criteria — never a
  // bare pass/fail sentence.
  //   1. 樣本夠: scored samples of buy / avoid / bottom_watch
  //      each >= 10 (20-session horizon for buy/avoid, the
  //      10-session rebound window for bottom_watch).
  //   2. 命中率贏過亂猜: buy+avoid COMBINED hit rate > 50% at
  //      both 5 and 20 sessions, and >= 55% at 20 sessions.
  //   3. Walk-forward 樣本外沒崩: the out-of-sample combined
  //      20-session hit rate is no more than 10pp below the
  //      in-sample one, and still above 50%.
  //   4. 燈號不太吵: the buy light's mean run length is >= 3
  //      sessions, and bottom_watch's rebound hit rate is > 50%.
  const fmtRate = (v: number | null) => (v == null ? "—" : `${v.toFixed(1)}%`);
  const combinedRate = (a: ScoreBucket, b: ScoreBucket): number | null => {
    const right = a.right + b.right;
    const decided = right + a.wrong + b.wrong;
    return decided > 0 ? Math.round((right / decided) * 1000) / 10 : null;
  };
  const reasons: string[] = [];
  const proposals: string[] = [];
  type Criterion = SignalReplayOut["walkForward"]["criteria"][number];
  const criteria: Criterion[] = [];

  const c1Pass =
    totalsAcc.buy20.scored >= 10 &&
    totalsAcc.avoid20.scored >= 10 &&
    totalsAcc.bottom10.scored >= 10;
  criteria.push({
    key: "samples",
    title: "一、樣本夠：買進、避開、抄底觀察每種燈號至少 10 次",
    pass: c1Pass,
    detail: `計分樣本：買進（20 日）${totalsAcc.buy20.scored} 筆、避開（20 日）${totalsAcc.avoid20.scored} 筆、抄底觀察（10 日）${totalsAcc.bottom10.scored} 筆；燈號出現次數：買進 ${totalsDist.buy} 日、避開 ${totalsDist.avoid} 日、抄底觀察 ${totalsDist.bottom} 日。三種皆 ≥ 10 筆才算過。`,
  });

  const comb5 = combinedRate(totalsAcc.buy5, totalsAcc.avoid5);
  const comb20 = combinedRate(totalsAcc.buy20, totalsAcc.avoid20);
  const c2Pass =
    comb5 != null && comb20 != null && comb5 > 50 && comb20 > 50 && comb20 >= 55;
  criteria.push({
    key: "combined_hit",
    title:
      "二、命中率贏過亂猜：買進＋避開合計，5 日和 20 日都要高於 50%，20 日合計至少 55%",
    pass: c2Pass,
    detail: `合計命中率：5 日 ${fmtRate(comb5)}、20 日 ${fmtRate(comb20)}。分項：買進 5 日 ${fmtRate(hitRateOf(totalsAcc.buy5))}／20 日 ${fmtRate(hitRateOf(totalsAcc.buy20))}；避開 5 日 ${fmtRate(hitRateOf(totalsAcc.avoid5))}／20 日 ${fmtRate(hitRateOf(totalsAcc.avoid20))}。`,
  });

  const inComb20 = combinedRate(inAcc.buy20, inAcc.avoid20);
  const outComb20 = combinedRate(outAcc.buy20, outAcc.avoid20);
  const wfChange =
    inComb20 != null && outComb20 != null
      ? Math.round((outComb20 - inComb20) * 10) / 10
      : null;
  const c3Pass = wfChange != null && outComb20 != null && wfChange >= -10 && outComb20 > 50;
  criteria.push({
    key: "walk_forward",
    title:
      "三、Walk-forward 樣本外沒崩：後段合計命中率不比前段低超過 10 個百分點，而且仍高於 50%",
    pass: c3Pass,
    detail: `合計命中率（買進＋避開、20 日）：選參段 ${fmtRate(inComb20)} → 驗證段 ${fmtRate(outComb20)}（${wfChange == null ? "無法計算" : `${wfChange >= 0 ? "高" : "低"} ${Math.abs(wfChange).toFixed(1)} 個百分點`}）。`,
  });

  const avgBuyRun =
    totalsBuyRuns > 0
      ? Math.round((totalsDist.buy / totalsBuyRuns) * 100) / 100
      : null;
  const bottomRate = hitRateOf(totalsAcc.bottom10);
  const c4Pass =
    avgBuyRun != null && avgBuyRun >= 3 && bottomRate != null && bottomRate > 50;
  criteria.push({
    key: "stability",
    title:
      "四、燈號不太吵：買進燈號平均持續至少 3 個交易日；抄底觀察的反彈命中率高於 50%",
    pass: c4Pass,
    detail: `買進燈號共 ${totalsDist.buy} 日、分成 ${totalsBuyRuns} 段，平均每段持續 ${avgBuyRun == null ? "—" : avgBuyRun.toFixed(2)} 個交易日；抄底觀察 10 日反彈命中率 ${fmtRate(bottomRate)}（${totalsAcc.bottom10.right} 對／${totalsAcc.bottom10.wrong} 錯）。`,
  });

  let gate: SignalReplayOut["walkForward"]["gate"];
  let gateTitle: string;
  if (stocksOk === 0 || totalsAcc.days === 0) {
    gate = "insufficient";
    gateTitle = "資料不足，無法判定";
    reasons.push(
      "沒有任何一檔取得足夠且夠新的日線，四條準則無從計算——這不是未通過，是沒資料可判。",
    );
  } else if (criteria.every((c) => c.pass)) {
    gate = "pass";
    gateTitle = cfg.gatePassTitle;
  } else {
    gate = "fail";
    gateTitle = cfg.gateFailTitle;
    const shortNames: Record<string, string> = {
      samples: "一、樣本夠",
      combined_hit: "二、命中率贏過亂猜",
      walk_forward: "三、樣本外沒崩",
      stability: "四、燈號不太吵",
    };
    const failed = criteria
      .filter((c) => !c.pass)
      .map((c) => shortNames[c.key] ?? c.key);
    reasons.push(
      `未通過的準則：${failed.join("、")}。四條準則需全過才能進 ${cfg.gateTarget}；未過代表現行門檻的證據還不夠，先累積燈號歷史與評分、檢討規則，不宜直接上${cfg.gateAccount}。`,
    );
  }
  if (selected && currentVariant && !isCurrentVariant(selected)) {
    const selOutRate = hitRateOf(selected.outBuy);
    const curOutRate = hitRateOf(currentVariant.outBuy);
    if (
      selOutRate != null &&
      curOutRate != null &&
      selOutRate > curOutRate + 3 &&
      selected.outBuy.right + selected.outBuy.wrong >= 30
    ) {
      proposals.push(
        `提案（不自動修改）：選參段最佳組合 %b 上限 ${selected.pctbMax.toFixed(2)}／RSI 上限 ${selected.rsiMax} 在驗證段的買進綜合命中率 ${fmtRate(selOutRate)}，高於現行門檻（%b ${T.pctBBuyMax.toFixed(2)}／RSI ${T.rsiBuyMax}）的 ${fmtRate(curOutRate)}。這是單次回放的證據，是否調整門檻需再累積樣本並由你決定；本次未更動 SIGNAL_LIGHT_THRESHOLDS。`,
      );
    } else {
      reasons.push(
        `選參段最佳組合（%b 上限 ${selected.pctbMax.toFixed(2)}／RSI 上限 ${selected.rsiMax}）在驗證段買進綜合命中率 ${fmtRate(selOutRate)}，未勝出現行門檻的 ${fmtRate(curOutRate)}——樣本內選參沒有外推效力，這是不要憑回放手調門檻的直接證據。`,
      );
    }
  } else if (selected && isCurrentVariant(selected)) {
    reasons.push(
      "選參段在 12 組候選門檻中選出的最佳組合就是現行 v1 門檻本身，樣本內沒有證據顯示門檻設錯方向。",
    );
  }

  return {
    ok: stocksOk > 0,
    message:
      stocksOk > 0
        ? `燈號歷史回放完成：${stocksOk}／${cfg.stocks.length} 檔、共 ${totalsAcc.days} 個燈號日（${works.find((w) => w.stock.ok)?.stock.firstDate ?? ""} – ${asOf ?? ""}）。`
        : `燈號回放無法進行：${cfg.stocks.length} 檔全數資料不足。`,
    asOf,
    stocksOk,
    stocksTotal: cfg.stocks.length,
    totals: {
      days: totalsAcc.days,
      distBuy: totalsDist.buy,
      distWatch: totalsDist.watch,
      distAvoid: totalsDist.avoid,
      distBottom: totalsDist.bottom,
      flips: totalsFlips,
      buyWatchFlips: totalsBuyWatchFlips,
      pctbEdgeFlips: totalsPctbEdgeFlips,
      pctbEdgeDays: totalsPctbEdgeDays,
      buyRuns: totalsBuyRuns,
      avgBuyRunDays: avgBuyRun,
      scores: segmentOut(totalsAcc),
    },
    stocks: works.map((w) => w.stock),
    walkForward: {
      splitPct: 60,
      inFrom,
      inTo,
      outFrom,
      outTo,
      inSample: segmentOut(inAcc),
      outSample: segmentOut(outAcc),
      variants,
      gate,
      gateTitle,
      criteria,
      reasons,
      proposals,
    },
    thresholds: {
      pctbBuyMin: T.pctBBuyMin,
      pctbBuyMax: T.pctBBuyMax,
      rsiBuyMin: T.rsiBuyMin,
      rsiBuyMax: T.rsiBuyMax,
      pctbBottomMax: T.pctBBottomMax,
    },
  };
}

const US_REPLAY_CONFIG: SignalReplayConfig = {
  stocks: US_WATCH_STOCKS,
  fetchBars: fetchUsYearBars,
  completed: completedUsBars,
  gatePassTitle: "四條全過：可進 Phase 2（模擬帳戶）",
  gateFailTitle: "未通過：不進 Phase 2",
  gateTarget: "Phase 2",
  gateAccount: "模擬帳戶",
};

let signalReplayCache: { at: number; value: SignalReplayOut } | null = null;

async function buildSignalReplay(): Promise<SignalReplayOut> {
  if (
    signalReplayCache &&
    Date.now() - signalReplayCache.at < INTL_CACHE_MS
  ) {
    return signalReplayCache.value;
  }
  const value = await computeSignalReplay(US_REPLAY_CONFIG);
  if (value.ok) signalReplayCache = { at: Date.now(), value };
  return value;
}

const TW_REPLAY_CONFIG: SignalReplayConfig = {
  stocks: TW_SIGNAL_STOCKS,
  fetchBars: fetchTwYearBars,
  completed: completedTwBars,
  gatePassTitle: "通過：可進選股帳戶",
  gateFailTitle: "未通過：不進選股帳戶",
  gateTarget: "選股帳戶",
  gateAccount: "選股帳戶",
};

let twSignalReplayCache: { at: number; value: SignalReplayOut } | null = null;

async function buildTwSignalReplay(): Promise<SignalReplayOut> {
  if (
    twSignalReplayCache &&
    Date.now() - twSignalReplayCache.at < INTL_CACHE_MS
  ) {
    return twSignalReplayCache.value;
  }
  const value = await computeSignalReplay(TW_REPLAY_CONFIG);
  if (value.ok) twSignalReplayCache = { at: Date.now(), value };
  return value;
}

// The preview is recomputed from ~10 external fetches; without a
// cache every page open paid that cost and the Today page's 大盤預測
// card stayed on 載入中 long enough to look missing. Cache keyed by
// the latest completed session in the fetched history: while the
// market is closed the inputs cannot change, so a cached result for
// the same asOf stays valid for the rest of the day; intraday it
// refreshes at most every 30 minutes.
let previewCache: {
  asOf: string;
  at: number;
  key: string;
  value: PredictionPreview;
} | null = null;
const PREVIEW_CACHE_MS = 30 * 60 * 1000;

async function computePredictionPreview(
  gp?: MethodParams,
  historyArg?: IndexDay[],
): Promise<PredictionPreview> {
  const sub: TechSubParams = {
    baseWindow: gp?.baseWindow ?? TECH_SUB_DEFAULTS.baseWindow,
    momWeight: gp?.momWeight ?? TECH_SUB_DEFAULTS.momWeight,
    momCap: gp?.momCap ?? TECH_SUB_DEFAULTS.momCap,
    devWeight: gp?.devWeight ?? TECH_SUB_DEFAULTS.devWeight,
    devCap: gp?.devCap ?? TECH_SUB_DEFAULTS.devCap,
  };
  const upT = gp?.upThreshold ?? 55;
  const downT = gp?.downThreshold ?? 45;
  const cacheKey = gp ? paramsFingerprint(gp) : "default";
  // historyArg lets the lock path share the one history it already
  // fetched (one FMTQIK pull per lock run, not two); the asOf
  // checked against previewCache below is still derived from the
  // history actually used. Without it, fetchIndexHistory's own
  // cache is the asOf source — the cache check effectively runs
  // before any network fetch.
  const history = historyArg ?? (await fetchIndexHistory());
  const cachedFor = history[history.length - 1]?.date ?? null;
  if (
    previewCache &&
    cachedFor != null &&
    previewCache.asOf === cachedFor &&
    previewCache.key === cacheKey &&
    Date.now() - previewCache.at < PREVIEW_CACHE_MS
  ) {
    return previewCache.value;
  }
  if (history.length < 30) {
    return {
      ok: false,
      message: "大盤歷史資料不足，暫時無法試算。",
      asOf: null,
      probability: null,
      direction: null,
      signals: [],
      marketStats: null,
      backtest: null,
    };
  }
  const lastIdx = history.length - 1;
  const last = history[lastIdx];
  if (!last) throw new Error("history empty");
  const signals: z.infer<typeof signalOut>[] = [];

  const base = upRatio(history.slice(-sub.baseWindow));
  signals.push({
    name: `基礎機率（近 ${sub.baseWindow} 日上漲比例）`,
    value: `${base.toFixed(1)}%`,
    adjustment: 0,
    note: "模型基準；每 5 個交易日重新檢視權重",
  });

  let probability = techProbability(history, lastIdx, sub);
  const techAdj = probability - base;
  signals.push({
    name: "技術面（5 日動能＋月線乖離）",
    value: `加權指數 ${last.close.toLocaleString("zh-TW")}（${last.date}）`,
    adjustment: Math.round(techAdj * 10) / 10,
    note: `5 日動能每 +1% 加 ${sub.momWeight} 點、月線乖離每 +1% 加 ${sub.devWeight} 點，各有上限`,
  });

  // Chips: foreign investor + investment trust net buy/sell (BFI82U
  // on the TWSE main site; the OpenAPI mirror path 404s).
  try {
    const payload = (await fetchJson(
      "https://www.twse.com.tw/rwd/zh/fund/BFI82U?response=json",
      15000,
    )) as { data?: string[][] };
    let net = 0;
    for (const r of payload.data ?? []) {
      const name = r[0] ?? "";
      if (name.includes("外資") || name.includes("投信")) {
        net += parseNum(r[3]) ?? 0; // 買賣差額
      }
    }
    const netYi = net / 1e8; // 元 -> 億元
    const adj = clamp(netYi * 0.015, -5, 5);
    probability = clamp(probability + adj, 5, 95);
    signals.push({
      name: "籌碼面（外資＋投信買賣超）",
      value: `${netYi >= 0 ? "買超" : "賣超"} ${Math.abs(Math.round(netYi)).toLocaleString("zh-TW")} 億元`,
      adjustment: Math.round(adj * 10) / 10,
      note: "證交所三大法人統計（最新完成交易日）",
    });
  } catch {
    signals.push({
      name: "籌碼面（外資＋投信買賣超）",
      value: "資料未取得",
      adjustment: 0,
      note: "來源暫時無回應，本次試算不計入",
    });
  }

  // Chips: margin balance change (MI_MARGN totals, in lots).
  try {
    const rows = (await fetchJson(
      "https://openapi.twse.com.tw/v1/exchangeReport/MI_MARGN",
      25000,
    )) as Array<Record<string, string>>;
    let deltaLots = 0;
    for (const r of rows) {
      const todayBal = parseNum(r["融資今日餘額"]) ?? 0;
      const prevBal = parseNum(r["融資前日餘額"]) ?? 0;
      deltaLots += todayBal - prevBal;
    }
    const adj = clamp((deltaLots / 50000) * -1, -3, 3);
    probability = clamp(probability + adj, 5, 95);
    signals.push({
      name: "籌碼面（融資餘額增減）",
      value: `${deltaLots >= 0 ? "增加" : "減少"} ${Math.abs(Math.round(deltaLots)).toLocaleString("zh-TW")} 張`,
      adjustment: Math.round(adj * 10) / 10,
      note: "全市場融資餘額合計變化；融資大增視為過熱，反向調整",
    });
  } catch {
    signals.push({
      name: "籌碼面（融資餘額增減）",
      value: "資料未取得",
      adjustment: 0,
      note: "來源暫時無回應，本次試算不計入",
    });
  }

  // Futures/options: TX options put/call OI ratio (TAIFEX).
  try {
    const rows = (await fetchJson(
      "https://openapi.taifex.com.tw/v1/PutCallRatio",
      15000,
    )) as Array<Record<string, string>>;
    const latest = rows[0];
    const oiRatio = parseNum(latest?.["PutCallOIRatio%"]);
    if (oiRatio != null) {
      const adj = clamp((50 - oiRatio) * 0.1, -4, 4);
      probability = clamp(probability + adj, 5, 95);
      signals.push({
        name: "選擇權 P/C 比（未平倉）",
        value: `${oiRatio.toFixed(2)}%`,
        adjustment: Math.round(adj * 10) / 10,
        note: "期交所臺指選擇權 Put/Call 未平倉比；低於 50% 偏多解讀",
      });
    } else {
      throw new Error("no P/C row");
    }
  } catch {
    signals.push({
      name: "選擇權 P/C 比（未平倉）",
      value: "資料未取得",
      adjustment: 0,
      note: "來源暫時無回應，本次試算不計入",
    });
  }

  // Futures night session: TAIFEX daily market report, TX front month
  // （一般 session with the highest volume), 盤後 (night) last price vs
  // the day session's settlement price. Weight disclosed: +3 pp per
  // +1% night move, capped ±4 pp.
  try {
    const rows = (await fetchJson(TAIFEX_FUT_URL, 25000)) as Array<
      Record<string, string>
    >;
    const tx = rows.filter((r) => r.Contract === "TX");
    const dayRows = tx.filter((r) => r.TradingSession === "一般");
    let front: Record<string, string> | undefined;
    let frontVol = -1;
    for (const r of dayRows) {
      const v = parseNum(r.Volume) ?? 0;
      if (v > frontVol) {
        frontVol = v;
        front = r;
      }
    }
    const month = front?.["ContractMonth(Week)"] ?? "";
    const night = tx.find(
      (r) => r.TradingSession === "盤後" && r["ContractMonth(Week)"] === month,
    );
    const daySettle =
      parseNum(front?.SettlementPrice) ?? parseNum(front?.Last);
    const nightLast = parseNum(night?.Last);
    if (!front || !night || daySettle == null || nightLast == null || daySettle <= 0) {
      throw new Error("no TX night row");
    }
    const nightPct = ((nightLast - daySettle) / daySettle) * 100;
    const adj = clamp(nightPct * 3, -4, 4);
    probability = clamp(probability + adj, 5, 95);
    const monthLabel = `${month.slice(0, 4)}/${month.slice(4)}`;
    signals.push({
      name: "台指期夜盤",
      value: `TX ${monthLabel} 夜盤收 ${nightLast.toLocaleString("zh-TW")}（較日盤結算 ${nightPct >= 0 ? "+" : "−"}${Math.abs(nightPct).toFixed(2)}%）`,
      adjustment: Math.round(adj * 10) / 10,
      note: `期交所臺股期貨每日行情・盤後交易時段（${front.Date ?? ""}）；夜盤每 +1% 加 3 點，上限 ±4 點`,
    });
  } catch {
    signals.push({
      name: "台指期夜盤",
      value: "資料未取得",
      adjustment: 0,
      note: "期交所來源暫時無回應，本次試算不計入",
    });
  }

  // International indices: US majors overnight + KOSPI/Nikkei
  // early-session reference (see the INTL block above for sources
  // and disclosed weights). Freshness guard: the group's freshest
  // session must be within 6 calendar days of the TAIEX asOf date,
  // otherwise the signal is reported as not counted.
  try {
    const intl = await fetchIntlIndices();
    if (intl.length === 0) throw new Error("no intl data");
    const groups: Array<{
      group: "us" | "asia";
      name: string;
      perPct: number;
      cap: number;
      note: string;
    }> = [
      {
        group: "us",
        name: "美股隔夜（三大指數平均）",
        perPct: 2,
        cap: 5,
        note: "Yahoo Finance 美股大盤指數最新收盤；美股每 +1% 加 2 點，上限 ±5 點",
      },
      {
        group: "asia",
        name: "日韓早盤（KOSPI＋日經平均）",
        perPct: 1.5,
        cap: 4,
        note: "KOSPI 與日經 225 比台股早開盤；07:30 定案時為前一交易日收盤、21:30 初估為當日收盤、盤中試算為當日最新；每 +1% 加 1.5 點，上限 ±4 點",
      },
    ];
    for (const g of groups) {
      const latest = intlGroupLatest(intl, g.group);
      const freshest = latest.map((x) => x.day.date).sort().at(-1) ?? "";
      const fresh =
        freshest !== "" &&
        (new Date(`${last.date}T00:00:00Z`).getTime() -
          new Date(`${freshest}T00:00:00Z`).getTime()) /
          86400000 <=
          6;
      if (latest.length === 0 || !fresh) {
        signals.push({
          name: g.name,
          value: "資料未取得或已過時",
          adjustment: 0,
          note: "本次試算不計入",
        });
        continue;
      }
      const mean =
        latest.reduce((s, x) => s + x.day.changePct, 0) / latest.length;
      const adj = clamp(mean * g.perPct, -g.cap, g.cap);
      probability = clamp(probability + adj, 5, 95);
      signals.push({
        name: g.name,
        value: latest
          .map(
            (x) =>
              `${x.def.name} ${x.day.changePct >= 0 ? "+" : "−"}${Math.abs(x.day.changePct).toFixed(2)}%（${x.day.date}）`,
          )
          .join("、"),
        adjustment: Math.round(adj * 10) / 10,
        note: g.note,
      });
    }
  } catch {
    signals.push({
      name: "國際指數（美股＋日韓）",
      value: "資料未取得",
      adjustment: 0,
      note: "Yahoo Finance 來源暫時無回應，本次試算不計入",
    });
  }

  probability = Math.round(probability * 10) / 10;

  // Market statistics for the Today page tiles, from the same history:
  // latest session's total trade value + this week's index change
  // (vs the last session of the previous week).
  const marketStats: PredictionPreview["marketStats"] = (() => {
    const lastDay = history[history.length - 1];
    if (!lastDay) return null;
    const d = new Date(`${lastDay.date}T00:00:00`);
    const monday = new Date(d);
    monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const mondayIso = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, "0")}-${String(monday.getDate()).padStart(2, "0")}`;
    let baseDay: IndexDay | null = null;
    for (const h of history) {
      if (h.date < mondayIso) baseDay = h;
      else break;
    }
    return {
      tradeValueYi: lastDay.valueYi,
      weekChangePoints:
        baseDay != null
          ? Math.round((lastDay.close - baseDay.close) * 100) / 100
          : null,
      weekChangePct:
        baseDay != null && baseDay.close > 0
          ? Math.round(((lastDay.close - baseDay.close) / baseDay.close) * 10000) / 100
          : null,
      weekBaseDate: baseDay?.date ?? null,
    };
  })();

  // Backtest: technical sub-model over the last 60 sessions.
  const btDays = 60;
  // techProbability works with the history available (base rate uses
  // up to the prior 100 sessions, fewer early on), so the backtest
  // only needs a modest warm-up window.
  const start = Math.max(25, history.length - btDays);
  let threeHits = 0;
  let threeTotal = 0;
  let binHits = 0;
  let binTotal = 0;
  let ctrlPrevHits = 0;
  let ctrlBaseHits = 0;
  let ctrlUpHits = 0;
  const last20: Array<{ date: string; outcome: "right" | "wrong" | "unclear" }> = [];
  const wrongList: Array<{
    date: string;
    probability: number;
    actualChangePct: number;
  }> = [];
  for (let i = start; i < history.length; i++) {
    const day = history[i];
    if (!day) continue;
    const p = techProbability(history, i - 1, sub);
    const call = callOfP(p, upT, downT);
    const actual = outcomeClass(day.changePct);
    const right = call === actual;
    threeTotal += 1;
    if (right) threeHits += 1;
    if (call !== "flat") {
      binTotal += 1;
      const signRight =
        (call === "up" && day.changePct > 0) ||
        (call === "down" && day.changePct < 0);
      if (signRight) binHits += 1;
    }
    const prev = history[i - 1];
    if (prev) {
      if (outcomeClass(prev.changePct) === actual) ctrlPrevHits += 1;
    }
    const baseCall = callOfP(
      upRatio(history.slice(Math.max(0, i - sub.baseWindow), i)),
      upT,
      downT,
    );
    if (baseCall === actual) ctrlBaseHits += 1;
    if (actual === "up") ctrlUpHits += 1;
    if (!right) {
      wrongList.push({
        date: day.date,
        probability: Math.round(p * 10) / 10,
        actualChangePct: day.changePct,
      });
    }
    last20.push({
      date: day.date,
      outcome: right ? "right" : call === "flat" || actual === "flat" ? "unclear" : "wrong",
    });
  }

  const result: PredictionPreview = {
    ok: true,
    message: "試算完成",
    asOf: last.date,
    probability,
    direction: callOfP(probability, upT, downT),
    signals,
    marketStats,
    backtest: {
      days: threeTotal,
      threeWayHits: threeHits,
      threeWayRate:
        threeTotal > 0 ? Math.round((threeHits / threeTotal) * 1000) / 10 : null,
      binaryHits: binHits,
      binaryTotal: binTotal,
      binaryRate:
        binTotal > 0 ? Math.round((binHits / binTotal) * 1000) / 10 : null,
      controlPrevRate:
        threeTotal > 0
          ? Math.round((ctrlPrevHits / threeTotal) * 1000) / 10
          : null,
      controlBaseRate:
        threeTotal > 0
          ? Math.round((ctrlBaseHits / threeTotal) * 1000) / 10
          : null,
      controlUpRate:
        threeTotal > 0
          ? Math.round((ctrlUpHits / threeTotal) * 1000) / 10
          : null,
      last20: last20.slice(-20),
      wrongList: wrongList.slice(-12).reverse(),
    },
  };
  previewCache = { asOf: last.date, at: Date.now(), key: cacheKey, value: result };
  return result;
}

// ---------------------------------------------------------------------------
// Added comparison tracks （方法 3／四／五） — three independent methods
// scored separately from the gp-style model above and from each other:
//
//   tech  （技術指標投票）: KD / RSI / MACD / MA5-MA20 / Bollinger each
//     cast one vote for the next session from the TAIEX close series
//     (FMTQIK carries closes only, so KD's RSV uses the 9-session
//     close range — disclosed on the page), PLUS three international
//     votes (added 2026-11-30 at the user's request): the US majors'
//     mean change (S&P 500 / Nasdaq / Dow), Nikkei 225 and KOSPI each
//     vote up above +0.3%, down below -0.3%, flat in between, using
//     the latest session of each market that precedes the target
//     TAIEX session. Probability = 50 + 5 pp per net vote over all
//     8 votes, clamped 5-95.
//   arima (ARIMAX 統計基準）: ARIMAX(p,1,q), p/q in 0..2, fitted on the
//     TAIEX close differences by iterative conditional least squares,
//     order picked by AIC, with two exogenous regressors known before
//     the target session opens: the US majors' mean change and the
//     KOSPI/Nikkei mean change of the latest sessions preceding it
//     (added 2026-11-30; falls back to plain ARIMA only when the
//     international source returns nothing). Next-day up-probability
//     = Phi(forecast / residual sigma) under a normal assumption —
//     disclosed.
//   lstm  (LSTM 深度學習）: an AI sequence forecast produced at lock
//     time by ctx.inference over the same inputs an LSTM would
//     consume (last 30 sessions of close / change / KD / RSI / MACD /
//     MA plus the latest institutional flow, margin change and TX
//     night session). This environment does not train neural-network
//     weights locally; the page states that plainly. No backtest is
//     fabricated for it — it accumulates locked records only.
//
// All three share the gp model's call rule (>=55% up, <=45% down,
// otherwise flat) and the ±0.3% flat band for grading. Locks are
// written by lockMethodPredictions (21:30 preliminary / 07:30 final,
// mirroring the gp model's schedule) into method_predictions and
// graded there once the target session's close exists in FMTQIK.
// ---------------------------------------------------------------------------

type IndicatorSet = {
  k: number;
  d: number;
  rsi: number;
  dif: number;
  dea: number;
  hist: number;
  ma5: number;
  ma20: number;
  mid: number;
  pctB: number;
};

// The indicator factory (server/src/engine.ts) is the single
// implementation of every indicator on this site: the wrappers below
// keep the historical (number | null)[] shape for existing callers,
// and computeIndicatorSeries runs entirely on factory columns,
// cached per (series, indicator, params). The method-3 tech votes
// and the focus page therefore share one implementation with the
// strategy backtest engine — no second copy exists.
const indicatorFactory = new IndicatorFactory();

function f64ToNullable(arr: Float64Array): Array<number | null> {
  return Array.from(arr, (v) => (Number.isFinite(v) ? v : null));
}

function seriesFingerprint(values: number[]): string {
  let sum = 0;
  let sumSq = 0;
  for (const v of values) {
    sum += v;
    sumSq += v * v;
  }
  return `n${values.length}|${values[0] ?? 0}|${values[values.length - 1] ?? 0}|${sum.toFixed(2)}|${sumSq.toFixed(2)}`;
}

function smaArray(values: number[], period: number): Array<number | null> {
  return f64ToNullable(smaSeries(values, period));
}

type IndicatorSeries = {
  sets: Array<IndicatorSet | null>;
};

function computeIndicatorSeries(closes: number[]): IndicatorSeries {
  const n = closes.length;
  const values = Float64Array.from(closes);
  const key = seriesFingerprint(closes);
  const ma5 = indicatorFactory.sma(key, values, 5);
  const ma20 = indicatorFactory.sma(key, values, 20);
  // KD from closes: RSV over the trailing 9 closes (FMTQIK has no
  // intraday high/low) — the factory's stochastic with highs = lows =
  // closes is exactly that approximation.
  const { k: kArr, d: dArr } = indicatorFactory.stoch(
    key,
    values,
    values,
    values,
    9,
    3,
    3,
  );
  // RSI(14), Wilder smoothing.
  const rsiArr = indicatorFactory.rsi(key, values, 14);
  // MACD: DIF = EMA12 - EMA26; DEA = EMA9 of DIF (SMA-seeded).
  const { dif: difArr, dea: deaArr, hist: histArr } = indicatorFactory.macd(
    key,
    values,
    12,
    26,
    9,
  );
  // Bollinger %B around the 20-session mean (population sd).
  const bb = indicatorFactory.bbands(key, values, 20, 2);

  const sets: Array<IndicatorSet | null> = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const k = kArr[i] ?? NaN;
    const d = dArr[i] ?? NaN;
    const rsi = rsiArr[i] ?? NaN;
    const dif = difArr[i] ?? NaN;
    const dea = deaArr[i] ?? NaN;
    const hist = histArr[i] ?? NaN;
    const m5 = ma5[i] ?? NaN;
    const m20 = ma20[i] ?? NaN;
    const pctB = bb.pctB[i] ?? NaN;
    if (
      !Number.isFinite(k) ||
      !Number.isFinite(d) ||
      !Number.isFinite(rsi) ||
      !Number.isFinite(dif) ||
      !Number.isFinite(dea) ||
      !Number.isFinite(hist) ||
      !Number.isFinite(m5) ||
      !Number.isFinite(m20) ||
      !Number.isFinite(pctB)
    ) {
      continue;
    }
    sets[i] = {
      k,
      d,
      rsi,
      dif,
      dea,
      hist,
      ma5: m5,
      ma20: m20,
      mid: m20,
      pctB,
    };
  }
  return { sets };
}

type TechVote = {
  name: string;
  value: string;
  signal: "up" | "down" | "flat";
};

function fmtNum(n: number, digits = 1): string {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function techVotes(ind: IndicatorSet, p?: MethodParams): TechVote[] {
  const rsiUp = p?.rsiUp ?? 55;
  const rsiDown = p?.rsiDown ?? 45;
  const bbT = p?.bbThreshold ?? 0.5;
  const kd: TechVote["signal"] =
    ind.k > ind.d ? "up" : ind.k < ind.d ? "down" : "flat";
  const rsi: TechVote["signal"] =
    ind.rsi >= rsiUp ? "up" : ind.rsi <= rsiDown ? "down" : "flat";
  const macd: TechVote["signal"] =
    ind.hist > 0 ? "up" : ind.hist < 0 ? "down" : "flat";
  const ma: TechVote["signal"] =
    ind.ma5 > ind.ma20 ? "up" : ind.ma5 < ind.ma20 ? "down" : "flat";
  const bb: TechVote["signal"] =
    ind.pctB > bbT ? "up" : ind.pctB < bbT ? "down" : "flat";
  return [
    {
      name: "KD（9,3,3・收盤近似）",
      value: `K ${ind.k.toFixed(1)}／D ${ind.d.toFixed(1)}`,
      signal: kd,
    },
    {
      name: "RSI（14）",
      value: `RSI ${ind.rsi.toFixed(1)}（≥${rsiUp} 漲／≤${rsiDown} 跌）`,
      signal: rsi,
    },
    {
      name: "MACD（12,26,9）",
      value: `DIF ${fmtNum(ind.dif)}／DEA ${fmtNum(ind.dea)}／柱 ${ind.hist >= 0 ? "+" : "−"}${fmtNum(Math.abs(ind.hist))}`,
      signal: macd,
    },
    {
      name: "均線（MA5 vs MA20）",
      value: `MA5 ${fmtNum(ind.ma5)}／MA20 ${fmtNum(ind.ma20)}`,
      signal: ma,
    },
    {
      name: "布林通道（20, 2σ）",
      value: `%B ${ind.pctB.toFixed(2)}（中軌 ${fmtNum(ind.mid)}）`,
      signal: bb,
    },
  ];
}

function techCallOf(
  votes: TechVote[],
  ppPerVote = 5,
): {
  probability: number;
  upVotes: number;
  downVotes: number;
  flatVotes: number;
} {
  const upVotes = votes.filter((v) => v.signal === "up").length;
  const downVotes = votes.filter((v) => v.signal === "down").length;
  const flatVotes = votes.length - upVotes - downVotes;
  const probability = clamp(50 + (upVotes - downVotes) * ppPerVote, 5, 95);
  return { probability, upVotes, downVotes, flatVotes };
}

// --- International votes + ARIMAX exogenous inputs ------------------------
//
// Shared alignment rule for both added tracks: for a target TAIEX
// session on date D, each foreign market contributes its latest
// completed session with date < D (US sessions close before the next
// Taipei morning; KOSPI/Nikkei open earlier than Taipei but their
// same-date session is not complete at lock time, so the preceding
// close is the honest input — the same pairing the correlation stats
// and method one's signals disclose). A change beyond ±0.3% (the
// shared flat band) votes / loads in that direction.

const INTL_VOTE_BAND = 0.3;

function intlDayBefore(
  data: IntlIndexData,
  cutoff: string,
): IntlIndexDay | null {
  let best: IntlIndexDay | null = null;
  for (const d of data.days) {
    if (d.date < cutoff && (best == null || d.date > best.date)) best = d;
  }
  return best;
}

function intlGroupMeanBefore(
  intl: IntlIndexData[],
  group: "us" | "asia",
  cutoff: string,
): { mean: number; parts: Array<{ def: IntlIndexDef; day: IntlIndexDay }> } | null {
  // Display-only indices (費城半導體) never enter a group mean:
  // this feeds the tech track's 美股大盤 vote and the ARIMAX
  // exogenous inputs, both defined on the three US majors.
  const parts = intl
    .filter((d) => d.def.group === group && !d.def.displayOnly)
    .map((d) => {
      const day = intlDayBefore(d, cutoff);
      return day ? { def: d.def, day } : null;
    })
    .filter((x): x is { def: IntlIndexDef; day: IntlIndexDay } => x != null);
  if (parts.length === 0) return null;
  return {
    mean: parts.reduce((s, x) => s + x.day.changePct, 0) / parts.length,
    parts,
  };
}

function fmtSignedPct(v: number): string {
  return `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}%`;
}

function intlSignalOf(
  changePct: number,
  band: number = INTL_VOTE_BAND,
): TechVote["signal"] {
  return changePct > band ? "up" : changePct < -band ? "down" : "flat";
}

// The three international votes for a target session. `asOf` is the
// latest completed TAIEX session date; a market whose freshest usable
// session is more than 6 calendar days before asOf votes flat with
// the staleness disclosed in its value (same guard as method one).
function intlVotes(
  intl: IntlIndexData[],
  targetDate: string,
  asOf: string,
  band: number = INTL_VOTE_BAND,
): TechVote[] {
  if (intl.length === 0) {
    return [
      {
        name: "國際・美股大盤",
        value: "國際指數資料未取得，本票中性",
        signal: "flat",
      },
      {
        name: "國際・日經 225",
        value: "國際指數資料未取得，本票中性",
        signal: "flat",
      },
      {
        name: "國際・韓國 KOSPI",
        value: "國際指數資料未取得，本票中性",
        signal: "flat",
      },
    ];
  }
  const stale = (date: string) =>
    (new Date(`${asOf}T00:00:00Z`).getTime() -
      new Date(`${date}T00:00:00Z`).getTime()) /
      86400000 >
    6;
  const votes: TechVote[] = [];
  const us = intlGroupMeanBefore(intl, "us", targetDate);
  if (!us) {
    votes.push({
      name: "國際・美股大盤",
      value: "無目標日前的美股交易日，本票中性",
      signal: "flat",
    });
  } else {
    const freshest = us.parts.map((x) => x.day.date).sort().at(-1) ?? "";
    const isStale = freshest === "" || stale(freshest);
    votes.push({
      name: "國際・美股大盤（三大指數平均）",
      value:
        us.parts
          .map((x) => `${x.def.name} ${fmtSignedPct(x.day.changePct)}`)
          .join("／") +
        `，平均 ${fmtSignedPct(us.mean)}（${freshest} 收盤）` +
        (isStale ? "；資料已過時，本票中性" : ""),
      signal: isStale ? "flat" : intlSignalOf(us.mean, band),
    });
  }
  for (const key of ["nikkei", "kospi"] as const) {
    const label = key === "nikkei" ? "國際・日經 225" : "國際・韓國 KOSPI";
    const data = intl.find((d) => d.def.key === key);
    const day = data ? intlDayBefore(data, targetDate) : null;
    if (!data || !day) {
      votes.push({ name: label, value: "無目標日前的交易日，本票中性", signal: "flat" });
    } else if (stale(day.date)) {
      votes.push({
        name: label,
        value: `${fmtSignedPct(day.changePct)}（${day.date} 收盤）；資料已過時，本票中性`,
        signal: "flat",
      });
    } else {
      votes.push({
        name: label,
        value: `${fmtSignedPct(day.changePct)}（${day.date} 收盤）`,
        signal: intlSignalOf(day.changePct, band),
      });
    }
  }
  return votes;
}

// Exogenous inputs for ARIMAX, one entry per TAIEX session index:
// [US majors mean change, KOSPI/Nikkei mean change] of the latest
// foreign sessions preceding that session's date; null when either
// group has no usable session (the fit then starts after the gap).
function buildExogByIndex(
  intl: IntlIndexData[],
  history: IndexDay[],
): Array<[number, number] | null> {
  return history.map((h) => {
    const us = intlGroupMeanBefore(intl, "us", h.date);
    const asia = intlGroupMeanBefore(intl, "asia", h.date);
    if (!us || !asia) return null;
    return [
      Math.round(us.mean * 100) / 100,
      Math.round(asia.mean * 100) / 100,
    ];
  });
}

// --- ARIMA / ARIMAX(p,1,q) on closes --------------------------------------

function solveLinear(aIn: number[][], bIn: number[]): number[] | null {
  const n = bIn.length;
  const a = aIn.map((row) => [...row]);
  const b = [...bIn];
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(a[r]?.[col] ?? 0) > Math.abs(a[pivot]?.[col] ?? 0)) {
        pivot = r;
      }
    }
    if (Math.abs(a[pivot]?.[col] ?? 0) < 1e-12) return null;
    if (pivot !== col) {
      const tmpRow = a[col];
      a[col] = a[pivot] ?? [];
      a[pivot] = tmpRow ?? [];
      const tmpB = b[col];
      b[col] = b[pivot] ?? 0;
      b[pivot] = tmpB ?? 0;
    }
    const pivVal = a[col]?.[col] ?? 0;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = (a[r]?.[col] ?? 0) / pivVal;
      if (factor === 0) continue;
      for (let c = col; c < n; c++) {
        const row = a[r];
        const prow = a[col];
        if (row && prow) row[c] = (row[c] ?? 0) - factor * (prow[c] ?? 0);
      }
      b[r] = (b[r] ?? 0) - factor * (b[col] ?? 0);
    }
  }
  const x: number[] = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    x[i] = (b[i] ?? 0) / (a[i]?.[i] ?? 1);
  }
  return x;
}

function ols(
  xRows: number[][],
  y: number[],
): { beta: number[]; residuals: number[]; sigma: number } | null {
  const k = xRows[0]?.length ?? 0;
  if (k === 0 || xRows.length <= k) return null;
  const xtx: number[][] = Array.from({ length: k }, () =>
    new Array(k).fill(0),
  );
  const xty: number[] = new Array(k).fill(0);
  xRows.forEach((row, ri) => {
    for (let i = 0; i < k; i++) {
      xty[i] = (xty[i] ?? 0) + (row[i] ?? 0) * (y[ri] ?? 0);
      for (let j = 0; j < k; j++) {
        const m = xtx[i];
        if (m) m[j] = (m[j] ?? 0) + (row[i] ?? 0) * (row[j] ?? 0);
      }
    }
  });
  const beta = solveLinear(xtx, xty);
  if (!beta) return null;
  const residuals = xRows.map((row, ri) => {
    let pred = 0;
    for (let i = 0; i < k; i++) pred += (row[i] ?? 0) * (beta[i] ?? 0);
    return (y[ri] ?? 0) - pred;
  });
  const sse = residuals.reduce((s, r) => s + r * r, 0);
  const sigma = Math.sqrt(sse / Math.max(1, residuals.length - k));
  return { beta, residuals, sigma };
}

type ArmaFit = {
  beta: number[];
  sigma: number;
  // Residual per diff index (0 where not estimable).
  residByIdx: number[];
  start: number;
};

function fitArma(
  diffs: number[],
  p: number,
  q: number,
  exogDiffs: Array<[number, number]> | null = null,
): ArmaFit | null {
  const n = diffs.length;
  const start = Math.max(p, q);
  if (n - start < 20) return null;
  let residByIdx: number[] = new Array(n).fill(0);
  let last: { beta: number[]; sigma: number } | null = null;
  for (let iter = 0; iter < 4; iter++) {
    const xRows: number[][] = [];
    const y: number[] = [];
    for (let t = start; t < n; t++) {
      const row: number[] = [1];
      // ARIMAX exogenous regressors sit right after the constant:
      // beta[1] = US mean change, beta[2] = Asia mean change.
      if (exogDiffs) {
        const ex = exogDiffs[t] ?? [0, 0];
        row.push(ex[0], ex[1]);
      }
      for (let i = 1; i <= p; i++) row.push(diffs[t - i] ?? 0);
      for (let j = 1; j <= q; j++) row.push(residByIdx[t - j] ?? 0);
      xRows.push(row);
      y.push(diffs[t] ?? 0);
    }
    const fit = ols(xRows, y);
    if (!fit) return null;
    const next: number[] = new Array(n).fill(0);
    fit.residuals.forEach((r, ri) => {
      next[start + ri] = r;
    });
    residByIdx = next;
    last = { beta: fit.beta, sigma: fit.sigma };
  }
  if (!last) return null;
  return { beta: last.beta, sigma: last.sigma, residByIdx, start };
}

type ArimaResult = {
  p: number;
  q: number;
  forecastDelta: number;
  sigma: number;
  forecastClose: number;
  forecastChangePct: number;
  sigmaPct: number;
  probability: number;
  // ARIMAX exogenous block; null when fitted as plain ARIMA (the
  // international source returned nothing for the fitting window).
  exog: {
    usMean: number;
    asiaMean: number;
    usBeta: number;
    asiaBeta: number;
  } | null;
};

function normCdf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x) / Math.SQRT2;
  // Abramowitz & Stegun 7.1.26 erf approximation.
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t -
      0.284496736) *
      t +
      0.254829592) *
      t *
      Math.exp(-ax * ax);
  return 0.5 * (1 + sign * y);
}

// ARIMAX fit. `exogBySession` (optional) is parallel to `closes`:
// entry i holds the exogenous values known before session i (see
// buildExogByIndex). The fit uses the trailing run of sessions whose
// exogenous values are all present (capped at 250 diffs, as before);
// `forecastExog` is the target session's exogenous pair. When either
// is missing the function degrades to the plain ARIMA fit.
function fitArima(
  closes: number[],
  exogBySession?: Array<[number, number] | null>,
  forecastExog?: [number, number] | null,
  opts?: { maxP?: number; maxQ?: number; maxDiffs?: number },
): ArimaResult | null {
  const maxP = opts?.maxP ?? 2;
  const maxQ = opts?.maxQ ?? 2;
  const maxDiffs = opts?.maxDiffs ?? 250;
  if (closes.length < 40) return null;
  const lastClose = closes[closes.length - 1];
  if (lastClose == null || lastClose <= 0) return null;
  const allDiffs: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    allDiffs.push((closes[i] ?? 0) - (closes[i - 1] ?? 0));
  }
  // Trailing window: at most maxDiffs diffs, and (for ARIMAX) only
  // sessions whose exogenous inputs exist. diffs[k] is the change of
  // session (windowStart + k + 1) in the original closes indexing.
  let windowStart = Math.max(0, closes.length - 1 - maxDiffs);
  const useExog =
    exogBySession != null &&
    forecastExog != null &&
    exogBySession.length === closes.length;
  if (useExog && exogBySession) {
    let runStart = closes.length;
    for (let i = closes.length - 1; i >= 1; i--) {
      if (exogBySession[i] == null) break;
      runStart = i;
    }
    // Need the close before the first usable session for its diff.
    windowStart = Math.max(windowStart, runStart - 1);
  }
  const diffs = allDiffs.slice(windowStart);
  const exogDiffs: Array<[number, number]> | null =
    useExog && exogBySession
      ? diffs.map((_, k) => exogBySession[windowStart + k + 1] ?? [0, 0])
      : null;
  const n = diffs.length;
  const nEx = exogDiffs ? 2 : 0;
  let best: { p: number; q: number; fit: ArmaFit; aic: number } | null = null;
  for (let p = 0; p <= maxP; p++) {
    for (let q = 0; q <= maxQ; q++) {
      const fit = fitArma(diffs, p, q, exogDiffs);
      if (!fit || !(fit.sigma > 0)) continue;
      const nEff = n - fit.start;
      const aic =
        nEff * Math.log(fit.sigma * fit.sigma) + 2 * (p + q + 1 + nEx);
      if (!best || aic < best.aic) best = { p, q, fit, aic };
    }
  }
  if (!best) return null;
  const { p, q, fit } = best;
  let forecastDelta = fit.beta[0] ?? 0;
  let exog: ArimaResult["exog"] = null;
  if (exogDiffs && forecastExog) {
    const usBeta = fit.beta[1] ?? 0;
    const asiaBeta = fit.beta[2] ?? 0;
    forecastDelta += usBeta * forecastExog[0] + asiaBeta * forecastExog[1];
    exog = {
      usMean: forecastExog[0],
      asiaMean: forecastExog[1],
      usBeta: Math.round(usBeta * 100) / 100,
      asiaBeta: Math.round(asiaBeta * 100) / 100,
    };
  }
  for (let i = 1; i <= p; i++) {
    forecastDelta += (fit.beta[nEx + i] ?? 0) * (diffs[n - i] ?? 0);
  }
  for (let j = 1; j <= q; j++) {
    forecastDelta +=
      (fit.beta[nEx + p + j] ?? 0) * (fit.residByIdx[n - j] ?? 0);
  }
  const forecastClose = lastClose + forecastDelta;
  const forecastChangePct = (forecastDelta / lastClose) * 100;
  const sigmaPct = (fit.sigma / lastClose) * 100;
  const probability =
    sigmaPct > 0
      ? Math.round(clamp(normCdf(forecastChangePct / sigmaPct) * 100, 5, 95) * 10) / 10
      : 50;
  return {
    p,
    q,
    forecastDelta,
    sigma: fit.sigma,
    forecastClose: Math.round(forecastClose * 100) / 100,
    forecastChangePct: Math.round(forecastChangePct * 100) / 100,
    sigmaPct: Math.round(sigmaPct * 100) / 100,
    probability,
    exog,
  };
}

// --- Shared backtest scoring for the added tracks -------------------------

const methodBacktestOut = z.object({
  days: z.number(),
  threeWayHits: z.number(),
  threeWayRate: z.number().nullable(),
  binaryHits: z.number(),
  binaryTotal: z.number(),
  binaryRate: z.number().nullable(),
  controlUpRate: z.number().nullable(),
  controlPrevRate: z.number().nullable(),
  last20: z.array(
    z.object({
      date: z.string(),
      outcome: z.enum(["right", "wrong", "unclear"]),
    }),
  ),
});

type MethodBacktest = z.infer<typeof methodBacktestOut>;

function gradeOutcome(
  call: "up" | "down" | "flat",
  actualChangePct: number,
): "right" | "wrong" | "unclear" {
  const actual = outcomeClass(actualChangePct);
  if (call === actual) return "right";
  if (call === "flat" || actual === "flat") return "unclear";
  return "wrong";
}

/** Direction class under an explicit flat band — 方法 6's band is a
 *  tunable parameter, so its calls, backtest and grading all read
 *  the band from the method's parameters instead of FLAT_BAND. */
function bandClass(
  changePct: number,
  band: number,
): "up" | "down" | "flat" {
  if (changePct > band) return "up";
  if (changePct < -band) return "down";
  return "flat";
}

function gradeOutcomeBand(
  call: "up" | "down" | "flat",
  actualChangePct: number,
  band: number,
): "right" | "wrong" | "unclear" {
  const actual = bandClass(actualChangePct, band);
  if (call === actual) return "right";
  if (call === "flat" || actual === "flat") return "unclear";
  return "wrong";
}

function buildMethodBacktest(
  samples: Array<{
    date: string;
    probability: number;
    actualChangePct: number;
    prevChangePct: number | null;
  }>,
  upThreshold = 55,
  downThreshold = 45,
): MethodBacktest {
  let threeHits = 0;
  let binHits = 0;
  let binTotal = 0;
  let upHits = 0;
  let prevHits = 0;
  let prevTotal = 0;
  const last20: MethodBacktest["last20"] = [];
  for (const s of samples) {
    const call = callOfP(s.probability, upThreshold, downThreshold);
    const actual = outcomeClass(s.actualChangePct);
    const outcome = gradeOutcome(call, s.actualChangePct);
    if (outcome === "right") threeHits += 1;
    if (call !== "flat") {
      binTotal += 1;
      if (
        (call === "up" && s.actualChangePct > 0) ||
        (call === "down" && s.actualChangePct < 0)
      ) {
        binHits += 1;
      }
    }
    if (actual === "up") upHits += 1;
    if (s.prevChangePct != null) {
      prevTotal += 1;
      if (outcomeClass(s.prevChangePct) === actual) prevHits += 1;
    }
    last20.push({ date: s.date, outcome });
  }
  const rate = (hits: number, total: number) =>
    total > 0 ? Math.round((hits / total) * 1000) / 10 : null;
  return {
    days: samples.length,
    threeWayHits: threeHits,
    threeWayRate: rate(threeHits, samples.length),
    binaryHits: binHits,
    binaryTotal: binTotal,
    binaryRate: rate(binHits, binTotal),
    controlUpRate: rate(upHits, samples.length),
    controlPrevRate: rate(prevHits, prevTotal),
    last20: last20.slice(-20),
  };
}

// --- 方法 6・週期望值預測 (weekly expectation, added 2026-12-08) ----------
// The weekly track: for each trailing window (60 sessions ≈ 3
// months, 120 sessions ≈ 6 months by default — both lengths are
// tunable 方法 6 parameters), average the TAIEX's weekly changes
// over the window and take that mean as the expected change for the
// NEXT week. The call uses the method's flat-band parameter
// (±0.3% by default: expected > band 偏漲， < −band 偏跌， otherwise
// 持平）. Locked after Friday's close (lockWeeklyPrediction), graded
// against the target week's actual change at the following weekly
// lock under the same band. The two windows are computed and scored
// separately; nothing here touches the five daily methods.

type WeekBar = {
  // Friday of this week (YYYY-MM-DD); sessions group Mon–Fri.
  friday: string;
  // Last session actually present in this week.
  lastDate: string;
  // Index of that session in the history array.
  lastIndex: number;
  close: number;
  // Week-over-week change vs the previous week's close, %.
  changePct: number | null;
};

function fridayOfWeek(iso: string): string {
  const [y = 1970, m = 1, d = 1] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  // Mon=1 … Fri=5, Sat=6, Sun=0 → shift forward to this week's Friday.
  const shift = (5 - date.getUTCDay() + 7) % 7;
  date.setUTCDate(date.getUTCDate() + shift);
  const yy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function addDaysIso(iso: string, days: number): string {
  const [y = 1970, m = 1, d = 1] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  const yy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function buildWeeks(history: IndexDay[]): WeekBar[] {
  const weeks: WeekBar[] = [];
  history.forEach((day, i) => {
    const friday = fridayOfWeek(day.date);
    const cur = weeks[weeks.length - 1];
    if (cur && cur.friday === friday) {
      cur.lastDate = day.date;
      cur.lastIndex = i;
      cur.close = day.close;
    } else {
      weeks.push({
        friday,
        lastDate: day.date,
        lastIndex: i,
        close: day.close,
        changePct: null,
      });
    }
  });
  for (let k = 1; k < weeks.length; k++) {
    const prev = weeks[k - 1];
    const cur = weeks[k];
    if (prev && cur && prev.close > 0) {
      cur.changePct =
        Math.round(((cur.close / prev.close) - 1) * 10000) / 100;
    }
  }
  return weeks;
}

/** Mean weekly change over the trailing `windowDays` sessions ending
 *  at session index `endIndex`: the week-end closes inside the
 *  window, differenced consecutively. Null when the window is not
 *  fully covered or yields fewer than 4 weekly changes. */
function weeklyExpectation(
  weeks: WeekBar[],
  endIndex: number,
  windowDays: number,
): { expectedPct: number; weeksUsed: number } | null {
  const startIndex = endIndex - windowDays + 1;
  if (startIndex < 0) return null;
  const closes: number[] = [];
  for (const w of weeks) {
    if (w.lastIndex >= startIndex && w.lastIndex <= endIndex) {
      closes.push(w.close);
    }
  }
  if (closes.length < 5) return null;
  let sum = 0;
  let n = 0;
  for (let i = 1; i < closes.length; i++) {
    const prev = closes[i - 1];
    const cur = closes[i];
    if (prev != null && cur != null && prev > 0) {
      sum += (cur / prev - 1) * 100;
      n += 1;
    }
  }
  if (n < 4) return null;
  return { expectedPct: Math.round((sum / n) * 100) / 100, weeksUsed: n };
}

function buildWeeklyBacktest(
  samples: Array<{
    date: string;
    direction: "up" | "down" | "flat";
    actualChangePct: number;
    prevChangePct: number | null;
  }>,
  band: number = FLAT_BAND,
): MethodBacktest {
  let threeHits = 0;
  let binHits = 0;
  let binTotal = 0;
  let upHits = 0;
  let prevHits = 0;
  let prevTotal = 0;
  const last20: MethodBacktest["last20"] = [];
  for (const s of samples) {
    const actual = bandClass(s.actualChangePct, band);
    const outcome = gradeOutcomeBand(s.direction, s.actualChangePct, band);
    if (outcome === "right") threeHits += 1;
    if (s.direction !== "flat") {
      binTotal += 1;
      if (
        (s.direction === "up" && s.actualChangePct > 0) ||
        (s.direction === "down" && s.actualChangePct < 0)
      ) {
        binHits += 1;
      }
    }
    if (actual === "up") upHits += 1;
    if (s.prevChangePct != null) {
      prevTotal += 1;
      if (bandClass(s.prevChangePct, band) === actual) prevHits += 1;
    }
    last20.push({ date: s.date, outcome });
  }
  const rate = (hits: number, total: number) =>
    total > 0 ? Math.round((hits / total) * 1000) / 10 : null;
  return {
    days: samples.length,
    threeWayHits: threeHits,
    threeWayRate: rate(threeHits, samples.length),
    binaryHits: binHits,
    binaryTotal: binTotal,
    binaryRate: rate(binHits, binTotal),
    controlUpRate: rate(upHits, samples.length),
    controlPrevRate: rate(prevHits, prevTotal),
    last20: last20.slice(-20),
  };
}

const weeklyWindowOut = z.object({
  windowDays: z.number(),
  label: z.string(),
  weeksUsed: z.number(),
  expectedPct: z.number().nullable(),
  direction: z.enum(["up", "down", "flat"]).nullable(),
  backtest: methodBacktestOut.nullable(),
});

type WeeklyWindow = z.infer<typeof weeklyWindowOut>;

type WeeklyComputation = {
  asOf: string | null;
  // Friday of the week after the latest session's week.
  targetWeekEnd: string | null;
  // The flat band the calls / backtest were computed under.
  flatBand: number;
  windows: WeeklyWindow[];
};

let weeklyCache: {
  asOf: string;
  at: number;
  key: string;
  value: WeeklyComputation;
} | null = null;

function weeklyWindowLabel(windowDays: number): string {
  if (windowDays === 60) return "過去 3 個月";
  if (windowDays === 120) return "過去 6 個月";
  return `過去 ${windowDays} 個交易日`;
}

async function computeWeeklyExpectation(
  wp?: MethodParams,
): Promise<WeeklyComputation> {
  const band = wp?.flatBand ?? FLAT_BAND;
  const windowDaysList = [
    ...new Set([wp?.windowA ?? 60, wp?.windowB ?? 120]),
  ].sort((a, b) => a - b);
  const cacheKey = wp ? paramsFingerprint(wp) : "default";
  const history = await fetchIndexHistory(14);
  const asOf = history[history.length - 1]?.date ?? null;
  if (
    weeklyCache &&
    asOf != null &&
    weeklyCache.asOf === asOf &&
    weeklyCache.key === cacheKey &&
    Date.now() - weeklyCache.at < PREVIEW_CACHE_MS
  ) {
    return weeklyCache.value;
  }
  const empty: WeeklyComputation = {
    asOf,
    targetWeekEnd: null,
    flatBand: band,
    windows: [],
  };
  if (asOf == null || history.length < 130) return empty;
  const weeks = buildWeeks(history);
  const lastWeek = weeks[weeks.length - 1];
  if (!lastWeek) return empty;
  const lastIndex = history.length - 1;
  const windows: WeeklyWindow[] = windowDaysList.map((windowDays) => {
    const label = weeklyWindowLabel(windowDays);
    const exp = weeklyExpectation(weeks, lastIndex, windowDays);
    // Backtest: replay the same rule at every completed week whose
    // trailing window is fully covered, graded against the NEXT
    // week's actual change. Only past data is used at each step.
    const samples: Array<{
      date: string;
      direction: "up" | "down" | "flat";
      actualChangePct: number;
      prevChangePct: number | null;
    }> = [];
    for (let k = 0; k + 1 < weeks.length; k++) {
      const wk = weeks[k];
      const next = weeks[k + 1];
      if (!wk || !next || next.changePct == null) continue;
      // The latest week may still be in progress (asOf before its
      // Friday): its change is provisional, so it is never a graded
      // backtest target. (When Friday is a holiday this also drops
      // that one completed week — conservative, by design.)
      if (next === lastWeek && asOf < next.friday) continue;
      const e = weeklyExpectation(weeks, wk.lastIndex, windowDays);
      if (!e) continue;
      samples.push({
        date: next.lastDate,
        direction: bandClass(e.expectedPct, band),
        actualChangePct: next.changePct,
        prevChangePct: wk.changePct,
      });
    }
    return {
      windowDays,
      label,
      weeksUsed: exp?.weeksUsed ?? 0,
      expectedPct: exp?.expectedPct ?? null,
      direction: exp ? bandClass(exp.expectedPct, band) : null,
      backtest: samples.length > 0 ? buildWeeklyBacktest(samples, band) : null,
    };
  });
  const value: WeeklyComputation = {
    asOf,
    targetWeekEnd: addDaysIso(lastWeek.friday, 7),
    flatBand: band,
    windows,
  };
  weeklyCache = { asOf, at: Date.now(), key: cacheKey, value };
  return value;
}

const weeklyLockOut = z.object({
  id: z.number(),
  targetWeekEnd: z.string(),
  windowDays: z.number(),
  expectedPct: z.number(),
  direction: z.string(),
  basis: z.string(),
  actualChangePct: z.number().nullable(),
  outcome: z.enum(["right", "wrong", "unclear"]).nullable(),
});

const weeklyExpectationResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string().nullable(),
  targetWeekEnd: z.string().nullable(),
  flatBand: z.number(),
  windows: z.array(weeklyWindowOut),
  locks: z.array(weeklyLockOut),
});

// --- 方法 6・個股週期望值 (per-stock weekly expectation, added 2026-12-09) ---
// Same rule as the index-level 方法 6， applied to one stock's own
// close history: build weekly bars from its daily closes, average
// the weekly changes over the two trailing windows (60 / 120
// sessions by default, from the method-6 parameters) and call the
// next week up/down/flat under the same ±0.3% flat band. Read-only
// trial — no locks, no grading; a window with fewer than 4 weekly
// changes (or a series too short to cover the window) returns null
// and the page shows 資料不足. Listed stocks use the TWSE STOCK_DAY
// monthly reports (~7 months); the three OTC bond ETFs use the
// shared 66-session full-market history, so their 120-session window
// is honestly unavailable (null) until a longer OTC series exists.

const stockWeeklyWindowOut = z.object({
  windowDays: z.number(),
  label: z.string(),
  weeksUsed: z.number(),
  expectedPct: z.number().nullable(),
  direction: z.enum(["up", "down", "flat"]).nullable(),
});

const stockWeeklyExpectationsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string().nullable(),
  flatBand: z.number(),
  stocks: z.array(
    z.object({
      code: z.string(),
      windows: z.array(stockWeeklyWindowOut),
    }),
  ),
});

let stockWeeklyCache: {
  key: string;
  at: number;
  value: z.infer<typeof stockWeeklyExpectationsResponse>;
} | null = null;

const lockWeeklyResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  targetWeekEnd: z.string(),
  graded: z.number(),
  lockedWindows: z.array(z.number()),
});

// --- Trial computation for tech + arima (cached like the gp preview) -----

// ---------------------------------------------------------------------------
// 方法 7・HHT 週期預測 (Hilbert-Huang Transform, added 2026-12-08) —
// the index close series is decomposed by Empirical Mode
// Decomposition into Intrinsic Mode Functions (one per time scale)
// plus a monotone-ish residue (the long trend); each IMF then goes
// through the Hilbert transform (FFT-based analytic signal) for its
// instantaneous phase / frequency / amplitude. An IMF's current
// direction is its phase velocity direction at the last point
// (d/dt of a·cos φ ≈ −a·ω·sin φ, normalized by a·ω over the last
// few sessions), the residue contributes its 10-session slope, and
// the components are combined by variance (energy) share into one
// score in [−1, +1] that maps linearly to an up-probability. Calls
// and grading use the shared ±0.3% flat band, exactly like the other
// daily tracks. Everything is deterministic classical signal
// processing — no model inference involved.
// ---------------------------------------------------------------------------

/** Natural cubic spline second derivatives (Numerical Recipes). */
function splineSecondDerivs(xs: number[], ys: number[]): number[] {
  const n = xs.length;
  const m2 = new Array<number>(n).fill(0);
  if (n < 3) return m2;
  const u = new Array<number>(n).fill(0);
  m2[0] = 0;
  u[0] = 0;
  for (let i = 1; i < n - 1; i++) {
    const x0 = xs[i - 1] ?? 0;
    const x1 = xs[i] ?? 0;
    const x2 = xs[i + 1] ?? 0;
    const sig = (x1 - x0) / (x2 - x0);
    const p = sig * (m2[i - 1] ?? 0) + 2;
    m2[i] = (sig - 1) / p;
    const dy2 = (ys[i + 1] ?? 0) - (ys[i] ?? 0);
    const dy1 = (ys[i] ?? 0) - (ys[i - 1] ?? 0);
    u[i] =
      (6 * (dy2 / (x2 - x1) - dy1 / (x1 - x0)) / (x2 - x0) -
        sig * (u[i - 1] ?? 0)) /
      p;
  }
  m2[n - 1] = 0;
  for (let i = n - 2; i >= 0; i--) {
    m2[i] = (m2[i] ?? 0) * (m2[i + 1] ?? 0) + (u[i] ?? 0);
  }
  return m2;
}

function splineEval(
  xs: number[],
  ys: number[],
  m2: number[],
  x: number,
): number {
  const n = xs.length;
  if (n === 0) return 0;
  if (n === 1) return ys[0] ?? 0;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((xs[mid] ?? 0) <= x) lo = mid;
    else hi = mid;
  }
  const x0 = xs[lo] ?? 0;
  const x1 = xs[hi] ?? 0;
  const h = x1 - x0;
  if (h === 0) return ys[lo] ?? 0;
  const a = (x1 - x) / h;
  const b = (x - x0) / h;
  return (
    a * (ys[lo] ?? 0) +
    b * (ys[hi] ?? 0) +
    ((a * a * a - a) * (m2[lo] ?? 0) + (b * b * b - b) * (m2[hi] ?? 0)) *
      h *
      h / 6
  );
}

/** One EMD sifting pass set: extract a single IMF, or null when the
 *  input has too few extrema to form envelopes. */
function extractImf(input: number[]): number[] | null {
  const n = input.length;
  let h = input.slice();
  for (let iter = 0; iter < 12; iter++) {
    const maxIdx: number[] = [];
    const minIdx: number[] = [];
    for (let i = 1; i < n - 1; i++) {
      const v = h[i] ?? 0;
      if (v > (h[i - 1] ?? 0) && v >= (h[i + 1] ?? 0)) maxIdx.push(i);
      else if (v < (h[i - 1] ?? 0) && v <= (h[i + 1] ?? 0)) minIdx.push(i);
    }
    if (maxIdx.length < 2 || minIdx.length < 2) return null;
    const upX = [0, ...maxIdx, n - 1];
    const upY = upX.map((i) => h[i] ?? 0);
    const dnX = [0, ...minIdx, n - 1];
    const dnY = dnX.map((i) => h[i] ?? 0);
    const upM2 = splineSecondDerivs(upX, upY);
    const dnM2 = splineSecondDerivs(dnX, dnY);
    const prev = h;
    let num = 0;
    let den = 0;
    h = prev.map((v, i) => {
      const mean =
        (splineEval(upX, upY, upM2, i) + splineEval(dnX, dnY, dnM2, i)) / 2;
      const nv = v - mean;
      num += (v - nv) * (v - nv);
      den += v * v;
      return nv;
    });
    const sd = den > 0 ? num / den : 0;
    if (sd < 0.25) return h;
  }
  return h;
}

function emdDecompose(
  values: number[],
  maxImfs: number,
): { imfs: number[][]; residue: number[] } {
  const imfs: number[][] = [];
  let residue = values.slice();
  for (let k = 0; k < maxImfs; k++) {
    const imf = extractImf(residue);
    if (!imf) break;
    imfs.push(imf);
    residue = residue.map((v, i) => v - (imf[i] ?? 0));
    // Stop when the residue has too few extrema to sift further.
    let extrema = 0;
    for (let i = 1; i < residue.length - 1; i++) {
      const v = residue[i] ?? 0;
      if (
        (v > (residue[i - 1] ?? 0) && v >= (residue[i + 1] ?? 0)) ||
        (v < (residue[i - 1] ?? 0) && v <= (residue[i + 1] ?? 0))
      ) {
        extrema += 1;
      }
    }
    if (extrema < 3) break;
  }
  return { imfs, residue };
}

/** Iterative radix-2 FFT in place (invert=false forward). */
function fftInPlace(re: number[], im: number[], invert: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i] ?? 0;
      re[i] = re[j] ?? 0;
      re[j] = tr;
      const ti = im[i] ?? 0;
      im[i] = im[j] ?? 0;
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((invert ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1;
      let cwi = 0;
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j] ?? 0;
        const ui = im[i + j] ?? 0;
        const vr = re[i + j + len / 2] ?? 0;
        const vi = im[i + j + len / 2] ?? 0;
        const xr = vr * cwr - vi * cwi;
        const xi = vr * cwi + vi * cwr;
        re[i + j] = ur + xr;
        im[i + j] = ui + xi;
        re[i + j + len / 2] = ur - xr;
        im[i + j + len / 2] = ui - xi;
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr;
        cwr = nwr;
      }
    }
  }
  if (invert) {
    for (let i = 0; i < n; i++) {
      re[i] = (re[i] ?? 0) / n;
      im[i] = (im[i] ?? 0) / n;
    }
  }
}

/** Hilbert-transform analytic signal via FFT (zero-padded). */
function analyticSignal(x: number[]): { amp: number[]; phase: number[] } {
  const n = x.length;
  let size = 1;
  while (size < n) size <<= 1;
  const re = new Array<number>(size).fill(0);
  const im = new Array<number>(size).fill(0);
  for (let i = 0; i < n; i++) re[i] = x[i] ?? 0;
  fftInPlace(re, im, false);
  for (let k = 0; k < size; k++) {
    if (k === 0 || k === size / 2) continue;
    if (k < size / 2) {
      re[k] = (re[k] ?? 0) * 2;
      im[k] = (im[k] ?? 0) * 2;
    } else {
      re[k] = 0;
      im[k] = 0;
    }
  }
  fftInPlace(re, im, true);
  const amp = new Array<number>(n);
  const phase = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const r = re[i] ?? 0;
    const m = im[i] ?? 0;
    amp[i] = Math.hypot(r, m);
    phase[i] = Math.atan2(m, r);
  }
  return { amp, phase };
}

type HhtComponent = {
  name: string;
  periodDays: number | null;
  energyShare: number;
  contribution: number;
  signal: "up" | "down" | "flat";
};

type HhtResult = {
  probability: number;
  score: number;
  dominantPeriod: number | null;
  components: HhtComponent[];
};

function hhtAnalyze(
  closes: number[],
  opts: { windowDays: number; maxImfs: number; probScale: number },
): HhtResult | null {
  const win = closes.slice(-opts.windowDays);
  const n = win.length;
  if (n < 60) return null;
  const { imfs, residue } = emdDecompose(win, opts.maxImfs);
  if (imfs.length === 0) return null;
  const variance = (arr: number[]): number => {
    const mean = arr.reduce((s, v) => s + v, 0) / arr.length;
    return arr.reduce((s, v) => s + (v - mean) * (v - mean), 0) / arr.length;
  };
  const parts: Array<{
    name: string;
    periodDays: number | null;
    variance: number;
    contribution: number;
  }> = [];
  let totalVar = 0;
  imfs.forEach((imf, idx) => {
    const { amp, phase } = analyticSignal(imf);
    // Mean instantaneous frequency over the last 20 sessions from
    // wrapped phase increments; period = 2π / ω̄.
    let omegaSum = 0;
    let omegaCount = 0;
    for (let t = Math.max(1, n - 20); t < n; t++) {
      let d = (phase[t] ?? 0) - (phase[t - 1] ?? 0);
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      if (d > 0.01) {
        omegaSum += d;
        omegaCount += 1;
      }
    }
    const omega = omegaCount > 0 ? omegaSum / omegaCount : 0;
    const periodDays = omega > 0.01 ? (2 * Math.PI) / omega : null;
    // Current direction: the IMF's own 3-session slope normalized by
    // its maximum possible slope a·ω — a phase-velocity reading in
    // [−1, +1] (≈ −sin φ at the last point).
    const aLast = amp[n - 1] ?? 0;
    const slope =
      ((imf[n - 1] ?? 0) - (imf[Math.max(0, n - 4)] ?? 0)) / 3;
    const maxSlope = aLast * Math.max(omega, 0.05);
    const contribution =
      maxSlope > 1e-9
        ? Math.max(-1, Math.min(1, slope / maxSlope))
        : 0;
    const v = variance(imf);
    totalVar += v;
    parts.push({
      name: `IMF${idx + 1}`,
      periodDays,
      variance: v,
      contribution,
    });
  });
  // The residue is the long trend: its 10-session relative move,
  // with a 1.5% move counting as a full-strength direction.
  const rLast = residue[n - 1] ?? 0;
  const rPrev = residue[Math.max(0, n - 11)] ?? rLast;
  const trendContribution =
    rLast !== 0
      ? Math.max(-1, Math.min(1, ((rLast - rPrev) / Math.abs(rLast)) * 100 / 1.5))
      : 0;
  const trendVar = variance(residue);
  totalVar += trendVar;
  parts.push({
    name: "長期趨勢",
    periodDays: null,
    variance: trendVar,
    contribution: trendContribution,
  });
  if (totalVar <= 0) return null;
  let score = 0;
  const components: HhtComponent[] = parts.map((pt) => {
    const share = pt.variance / totalVar;
    score += share * pt.contribution;
    return {
      name: pt.name,
      periodDays:
        pt.periodDays != null ? Math.round(pt.periodDays * 10) / 10 : null,
      energyShare: Math.round(share * 1000) / 10,
      contribution: Math.round(pt.contribution * 100) / 100,
      signal:
        pt.contribution > 0.15
          ? "up"
          : pt.contribution < -0.15
            ? "down"
            : "flat",
    };
  });
  const imfParts = parts.slice(0, -1);
  const dominant = imfParts.reduce<(typeof imfParts)[number] | null>(
    (best, pt) => (best == null || pt.variance > best.variance ? pt : best),
    null,
  );
  return {
    probability: Math.max(
      5,
      Math.min(95, Math.round((50 + score * opts.probScale) * 10) / 10),
    ),
    score: Math.round(score * 1000) / 1000,
    dominantPeriod:
      dominant?.periodDays != null
        ? Math.round(dominant.periodDays * 10) / 10
        : null,
    components,
  };
}

const hhtTrialOut = z.object({
  probability: z.number(),
  direction: z.enum(["up", "down", "flat"]),
  dominantPeriod: z.number().nullable(),
  imfCount: z.number(),
  score: z.number(),
  components: z.array(
    z.object({
      name: z.string(),
      periodDays: z.number().nullable(),
      energyShare: z.number(),
      contribution: z.number(),
      signal: z.enum(["up", "down", "flat"]),
    }),
  ),
});

const techTrialOut = z.object({
  probability: z.number(),
  direction: z.enum(["up", "down", "flat"]),
  upVotes: z.number(),
  downVotes: z.number(),
  flatVotes: z.number(),
  votes: z.array(
    z.object({
      name: z.string(),
      value: z.string(),
      signal: z.enum(["up", "down", "flat"]),
    }),
  ),
});

const arimaTrialOut = z.object({
  probability: z.number(),
  direction: z.enum(["up", "down", "flat"]),
  order: z.string(),
  forecastClose: z.number(),
  forecastChangePct: z.number(),
  sigmaPct: z.number(),
  // ARIMAX exogenous block for the target session; null when the fit
  // fell back to plain ARIMA (international source unavailable).
  exog: z
    .object({
      usMean: z.number(),
      asiaMean: z.number(),
      usBeta: z.number(),
      asiaBeta: z.number(),
    })
    .nullable(),
});

const bbandsTrialOut = z.object({
  probability: z.number(),
  direction: z.enum(["up", "down", "flat"]),
  // Which band cross the latest close made: "down" = crossed below
  // the lower band (oversold → 偏漲 call), "up" = crossed above the
  // upper band (overbought → 偏跌 call), "none" = no cross （持平）.
  cross: z.enum(["down", "up", "none"]),
  close: z.number(),
  mid: z.number(),
  upper: z.number(),
  lower: z.number(),
  pctB: z.number(),
  period: z.number(),
  mult: z.number(),
});

type MethodTrials = {
  asOf: string | null;
  tech: z.infer<typeof techTrialOut> | null;
  arima: z.infer<typeof arimaTrialOut> | null;
  hht: z.infer<typeof hhtTrialOut> | null;
  bbands: z.infer<typeof bbandsTrialOut> | null;
  techBacktest: MethodBacktest | null;
  arimaBacktest: MethodBacktest | null;
  hhtBacktest: MethodBacktest | null;
  bbandsBacktest: MethodBacktest | null;
};

let methodCache: {
  asOf: string;
  at: number;
  key: string;
  value: MethodTrials;
} | null = null;

async function computeMethodTrials(
  techP?: MethodParams,
  arimaP?: MethodParams,
  hhtP?: MethodParams,
  bbandsP?: MethodParams,
  historyArg?: IndexDay[],
): Promise<MethodTrials> {
  const techUp = techP?.upThreshold ?? 55;
  const techDown = techP?.downThreshold ?? 45;
  const arimaOpts = {
    maxP: arimaP?.maxP ?? 2,
    maxQ: arimaP?.maxQ ?? 2,
    maxDiffs: arimaP?.fitWindow ?? 250,
  };
  const hhtOpts = {
    windowDays: hhtP?.windowDays ?? 160,
    maxImfs: hhtP?.maxImfs ?? 6,
    probScale: hhtP?.probScale ?? 30,
  };
  const hhtUp = hhtP?.upThreshold ?? 55;
  const hhtDown = hhtP?.downThreshold ?? 45;
  // Method 8 params use the self-hosted def keys (bbPeriod / bbMult);
  // thresholds are the shared 55 / 45 rule (not separate defs here).
  const bbPeriod = Math.round(bbandsP?.bbPeriod ?? 20);
  const bbMult = bbandsP?.bbMult ?? 2;
  const bbUp = bbandsP?.upThreshold ?? 55;
  const bbDown = bbandsP?.downThreshold ?? 45;
  const cacheKey = `${techP ? paramsFingerprint(techP) : "default"}|${arimaP ? paramsFingerprint(arimaP) : "default"}|${hhtP ? paramsFingerprint(hhtP) : "default"}|${bbandsP ? paramsFingerprint(bbandsP) : "default"}`;
  // Optional caller-supplied history (the method lock shares its
  // one pull). The returned asOf is computed HERE from the history
  // actually used — the lock handler's trialsFresh cross-check
  // compares it against its own last date and stays an independent
  // gate, never a tautology.
  const history = historyArg ?? (await fetchIndexHistory());
  const asOf = history[history.length - 1]?.date ?? null;
  if (
    methodCache &&
    asOf != null &&
    methodCache.asOf === asOf &&
    methodCache.key === cacheKey &&
    Date.now() - methodCache.at < PREVIEW_CACHE_MS
  ) {
    return methodCache.value;
  }
  const empty: MethodTrials = {
    asOf,
    tech: null,
    arima: null,
    hht: null,
    bbands: null,
    techBacktest: null,
    arimaBacktest: null,
    hhtBacktest: null,
    bbandsBacktest: null,
  };
  if (history.length < 60 || asOf == null) return empty;
  const closes = history.map((h) => h.close);
  const series = computeIndicatorSeries(closes);
  // International indices feed both added tracks (tech votes +
  // ARIMAX exogenous inputs). An empty fetch degrades gracefully:
  // the intl votes turn flat and the fit falls back to plain ARIMA.
  const intl = await fetchIntlIndices().catch(() => [] as IntlIndexData[]);
  const targetDate = nextWeekdayIso(asOf);
  const exogByIndex = buildExogByIndex(intl, history);
  // The target (next) session's exogenous pair: the latest foreign
  // sessions preceding it — the same values the live intl votes use.
  const targetExog: [number, number] | null = (() => {
    const us = intlGroupMeanBefore(intl, "us", targetDate);
    const asia = intlGroupMeanBefore(intl, "asia", targetDate);
    if (!us || !asia) return null;
    return [
      Math.round(us.mean * 100) / 100,
      Math.round(asia.mean * 100) / 100,
    ];
  })();

  // Tech trial + backtest (5 technical votes + 3 international votes).
  let tech: MethodTrials["tech"] = null;
  const lastSet = series.sets[series.sets.length - 1];
  if (lastSet) {
    const votes = [
      ...techVotes(lastSet, techP),
      ...intlVotes(intl, targetDate, asOf, techP?.intlBand ?? INTL_VOTE_BAND),
    ];
    const call = techCallOf(votes, techP?.ppPerVote ?? 5);
    tech = {
      probability: call.probability,
      direction: callOfP(call.probability, techUp, techDown),
      upVotes: call.upVotes,
      downVotes: call.downVotes,
      flatVotes: call.flatVotes,
      votes,
    };
  }
  const techSamples: Array<{
    date: string;
    probability: number;
    actualChangePct: number;
    prevChangePct: number | null;
  }> = [];
  for (let i = 45; i < history.length; i++) {
    const set = series.sets[i - 1];
    const day = history[i];
    const prevDay = history[i - 1];
    if (!set || !day || !prevDay) continue;
    const call = techCallOf(
      [
        ...techVotes(set, techP),
        ...intlVotes(intl, day.date, prevDay.date, techP?.intlBand ?? INTL_VOTE_BAND),
      ],
      techP?.ppPerVote ?? 5,
    );
    techSamples.push({
      date: day.date,
      probability: call.probability,
      actualChangePct: day.changePct,
      prevChangePct: prevDay.changePct,
    });
  }
  const techBacktest =
    techSamples.length > 0
      ? buildMethodBacktest(techSamples.slice(-60), techUp, techDown)
      : null;

  // ARIMAX trial + backtest (refit per session on a trailing window;
  // each session's forecast uses only the foreign sessions that
  // preceded it).
  let arima: MethodTrials["arima"] = null;
  const fitNow = fitArima(closes, exogByIndex, targetExog, arimaOpts);
  if (fitNow) {
    arima = {
      probability: fitNow.probability,
      direction: callOf(fitNow.probability),
      order: fitNow.exog
        ? `ARIMAX(${fitNow.p},1,${fitNow.q})`
        : `ARIMA(${fitNow.p},1,${fitNow.q})`,
      forecastClose: fitNow.forecastClose,
      forecastChangePct: fitNow.forecastChangePct,
      sigmaPct: fitNow.sigmaPct,
      exog: fitNow.exog,
    };
  }
  const arimaSamples: Array<{
    date: string;
    probability: number;
    actualChangePct: number;
    prevChangePct: number | null;
  }> = [];
  for (let i = history.length - 60; i < history.length; i++) {
    const day = history[i];
    if (!day || i < 40) continue;
    const start = Math.max(0, i - 160);
    const fit = fitArima(
      closes.slice(start, i),
      exogByIndex.slice(start, i),
      exogByIndex[i] ?? null,
      arimaOpts,
    );
    if (!fit) continue;
    arimaSamples.push({
      date: day.date,
      probability: fit.probability,
      actualChangePct: day.changePct,
      prevChangePct: history[i - 1]?.changePct ?? null,
    });
  }
  const arimaBacktest =
    arimaSamples.length > 0 ? buildMethodBacktest(arimaSamples) : null;

  // HHT trial + backtest (EMD + Hilbert per session on the trailing
  // window; each backtest session decomposes only the closes that
  // precede it).
  let hht: MethodTrials["hht"] = null;
  const hhtNow = hhtAnalyze(closes, hhtOpts);
  if (hhtNow) {
    hht = {
      probability: hhtNow.probability,
      direction: callOfP(hhtNow.probability, hhtUp, hhtDown),
      dominantPeriod: hhtNow.dominantPeriod,
      imfCount: hhtNow.components.length - 1,
      score: hhtNow.score,
      components: hhtNow.components,
    };
  }
  const hhtSamples: Array<{
    date: string;
    probability: number;
    actualChangePct: number;
    prevChangePct: number | null;
  }> = [];
  for (let i = history.length - 60; i < history.length; i++) {
    const day = history[i];
    if (!day || i < 60) continue;
    const res = hhtAnalyze(closes.slice(0, i), hhtOpts);
    if (!res) continue;
    hhtSamples.push({
      date: day.date,
      probability: res.probability,
      actualChangePct: day.changePct,
      prevChangePct: history[i - 1]?.changePct ?? null,
    });
  }
  const hhtBacktest =
    hhtSamples.length > 0
      ? buildMethodBacktest(hhtSamples, hhtUp, hhtDown)
      : null;

  // Method 8 trial + backtest (Bollinger band-cross call, the same
  // rule as the sim-trading bbands account and the method-8 index
  // track: bbandsCallFor on the close series, 60-session backtest).
  let bbands: MethodTrials["bbands"] = null;
  const bbNow = bbandsCallFor(closes, bbPeriod, bbMult);
  if (bbNow) {
    bbands = {
      probability: bbNow.probability,
      direction: callOfP(bbNow.probability, bbUp, bbDown),
      cross: bbNow.cross,
      close: bbNow.close,
      mid: bbNow.mid,
      upper: bbNow.upper,
      lower: bbNow.lower,
      pctB: bbNow.pctB,
      period: bbPeriod,
      mult: bbMult,
    };
  }
  const bbSamples: Array<{
    date: string;
    probability: number;
    actualChangePct: number;
    prevChangePct: number | null;
  }> = [];
  for (let i = history.length - 60; i < history.length; i++) {
    const day = history[i];
    if (!day || i < bbPeriod + 1) continue;
    const call = bbandsCallFor(closes.slice(0, i), bbPeriod, bbMult);
    if (!call) continue;
    bbSamples.push({
      date: day.date,
      probability: call.probability,
      actualChangePct: day.changePct,
      prevChangePct: history[i - 1]?.changePct ?? null,
    });
  }
  const bbandsBacktest =
    bbSamples.length > 0 ? buildMethodBacktest(bbSamples, bbUp, bbDown) : null;

  const value: MethodTrials = {
    asOf,
    tech,
    arima,
    hht,
    bbands,
    techBacktest,
    arimaBacktest,
    hhtBacktest,
    bbandsBacktest,
  };
  methodCache = { asOf, at: Date.now(), key: cacheKey, value };
  return value;
}

// --- Lock-time input snapshots （鎖定輸入快照， added 2026-12-08) --------
//
// Every lock (lockPrediction / lockMethodPredictions /
// lockWeeklyPrediction, and recordDay for the mantra track) stores
// the COMPLETE inputs behind its call in prediction_snapshots, next
// to the locked result, so a lock can later be replayed honestly —
// the optimizer's replays and any long-horizon AI prediction read
// these rows instead of the one-line basis summaries. Payload
// shapes (one JSON document per method, `version: 1`):
//   gp:     { params, signals: [{name, value, adjustment, note}],
//             indexSeries: [{date, close, changePct}] }
//   mantra: { day: {prevClose, open, high, low, close,
//             changePoints, changePct}, matched, mantraOutcomes }
//   tech:   { params, votes: [{name, value, signal}],
//             indicators: {k, d, rsi, dif, dea, hist, ma5, ma20,
//             pctB}, indexSeries }
//   arima:  { params, order, forecastClose, forecastChangePct,
//             sigmaPct, exog, indexSeries }
//   lstm:   { params: {windowDays}, series: [LstmSeriesRow],
//             foreignTrustYi, marginDeltaLots, nightPct, intl,
//             rationale }
//   weekly: { params, windowDays, weeksUsed, expectedPct,
//             weeklySeries: [{friday, lastDate, close, changePct}] }
//   hht:    { params, score, dominantPeriod, components,
//             windowSeries: [{date, close}], imfs: number[][],
//             residue: number[] }
// Snapshots are upserted per (method, targetDate, kind, windowDays)
// exactly like the lock rows they accompany: a re-lock replaces the
// snapshot with the inputs that actually produced the new lock.
// Locks from before this feature have NO snapshot row — the page
// says so; nothing is backfilled.

type SnapshotMethod =
  | "gp"
  | "mantra"
  | "tech"
  | "arima"
  | "lstm"
  | "hht"
  | "weekly"
  | "bbands";

async function savePredictionSnapshot(
  ctx: Ctx,
  snap: {
    method: SnapshotMethod;
    targetDate: string;
    kind: string;
    windowDays?: number | null;
    asOf: string;
    probability?: number | null;
    direction?: string;
    payload: Record<string, unknown>;
    // Mantra only: the account generation the snapshot belongs to.
    // Every other method leaves it null.
    era?: number | null;
  },
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const era = snap.method === "mantra" ? (snap.era ?? null) : null;
  // window_days is part of the (method, target_date, kind,
  // window_days) unique index (migration 0030); SQLite treats NULLs
  // as distinct in a unique index, so "no window" is stored as the
  // -1 sentinel (the migration rewrote the historical NULLs the
  // same way) and the read actions map -1 back to null.
  const values = {
    method: snap.method,
    targetDate: snap.targetDate,
    kind: snap.kind,
    windowDays: snap.windowDays ?? -1,
    asOf: snap.asOf,
    probability: snap.probability ?? null,
    direction: snap.direction ?? "",
    era,
    payload: JSON.stringify({ version: 1, ...snap.payload }),
    updatedAt: now,
  };
  const sameKey = await db
    .select()
    .from(schema.predictionSnapshots)
    .where(
      and(
        eq(schema.predictionSnapshots.method, snap.method),
        eq(schema.predictionSnapshots.targetDate, snap.targetDate),
        eq(schema.predictionSnapshots.kind, snap.kind),
        eq(schema.predictionSnapshots.windowDays, values.windowDays),
        // Mantra snapshots dedupe per era as well, so an era-1 lock
        // and an era-2 lock for the same date never overwrite each
        // other.
        snap.method === "mantra"
          ? era == null
            ? isNull(schema.predictionSnapshots.era)
            : eq(schema.predictionSnapshots.era, era)
          : undefined,
      ),
    )
    .limit(1);
  const existing = sameKey[0];
  if (existing) {
    // Re-lock replaces the snapshot (full-column update by id).
    await db
      .update(schema.predictionSnapshots)
      .set(values)
      .where(eq(schema.predictionSnapshots.id, existing.id));
  } else {
    // onConflictDoNothing is the race backstop: if a row for the
    // unique key appeared since the select (for mantra, one owned
    // by another era), it is left untouched rather than overwritten.
    await db
      .insert(schema.predictionSnapshots)
      .values(values)
      .onConflictDoNothing();
  }
}

/** The index close series as fetched at lock time (the exact series
 *  the daily methods read), rounded for storage. */
function snapshotIndexSeries(
  history: IndexDay[],
  maxSessions?: number,
): Array<{ date: string; close: number; changePct: number }> {
  const rows = maxSessions ? history.slice(-maxSessions) : history;
  return rows.map((h) => ({
    date: h.date,
    close: h.close,
    changePct: Math.round(h.changePct * 100) / 100,
  }));
}

const snapshotSummaryOut = z.object({
  id: z.number(),
  method: z.string(),
  targetDate: z.string(),
  kind: z.string(),
  windowDays: z.number().nullable(),
  asOf: z.string(),
  probability: z.number().nullable(),
  direction: z.string(),
  // Byte size of the stored payload — the list view's size hint.
  payloadBytes: z.number(),
  createdAt: z.string(),
});

const predictionSnapshotsResponse = z.object({
  ok: z.boolean(),
  snapshots: z.array(snapshotSummaryOut),
});

const predictionSnapshotDetailResponse = z.object({
  ok: z.boolean(),
  snapshot: z
    .object({
      id: z.number(),
      method: z.string(),
      targetDate: z.string(),
      kind: z.string(),
      windowDays: z.number().nullable(),
      asOf: z.string(),
      probability: z.number().nullable(),
      direction: z.string(),
      payload: z.string(),
      createdAt: z.string(),
    })
    .nullable(),
});

// --- LSTM (AI sequence forecast, produced at lock time) -------------------

const lstmInferenceSchema = z.object({
  probability: z.number().min(0).max(100),
  rationale: z.string().max(1000),
});

type LstmSeriesRow = {
  date: string;
  close: number;
  changePct: number;
  k: number | null;
  d: number | null;
  rsi: number | null;
  macdHist: number | null;
  ma5: number | null;
  ma20: number | null;
};

async function computeLstmForecast(
  ctx: Ctx,
  history: IndexDay[],
  windowDays = 30,
): Promise<{
  probability: number;
  rationale: string;
  detail: string;
  // The exact inputs behind the AI call, in structured form — the
  // lock-time snapshot （方法 5） stores these verbatim so the lock
  // can be replayed later; the prompt text below is built from the
  // same values.
  seriesRows: LstmSeriesRow[];
  chips: {
    foreignTrustYi: number | null;
    marginDeltaLots: number | null;
    nightPct: number | null;
    intl: Record<string, number>;
  };
} | null> {
  if (history.length < 40) return null;
  const closes = history.map((h) => h.close);
  const series = computeIndicatorSeries(closes);
  const lines: string[] = [
    "日期 收盤 漲跌% K D RSI MACD柱 MA5 MA20",
  ];
  const seriesRows: LstmSeriesRow[] = [];
  const from = Math.max(0, history.length - windowDays);
  for (let i = from; i < history.length; i++) {
    const day = history[i];
    if (!day) continue;
    const set = series.sets[i];
    const r2 = (v: number | null | undefined) =>
      v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100;
    seriesRows.push({
      date: day.date,
      close: day.close,
      changePct: day.changePct,
      k: r2(set?.k),
      d: r2(set?.d),
      rsi: r2(set?.rsi),
      macdHist: r2(set?.hist),
      ma5: r2(set?.ma5),
      ma20: r2(set?.ma20),
    });
    const f = (v: number | null | undefined) =>
      v == null ? "—" : v.toFixed(1);
    lines.push(
      `${day.date} ${day.close.toFixed(2)} ${day.changePct >= 0 ? "+" : ""}${day.changePct.toFixed(2)} ${f(set?.k)} ${f(set?.d)} ${f(set?.rsi)} ${f(set?.hist)} ${f(set?.ma5)} ${f(set?.ma20)}`,
    );
  }

  // Latest chips context (same public sources as the gp preview).
  let foreignTrustYi: number | null = null;
  try {
    const payload = (await fetchJson(
      "https://www.twse.com.tw/rwd/zh/fund/BFI82U?response=json",
      15000,
    )) as { data?: string[][] };
    let net = 0;
    for (const r of payload.data ?? []) {
      const name = r[0] ?? "";
      if (name.includes("外資") || name.includes("投信")) {
        net += parseNum(r[3]) ?? 0;
      }
    }
    foreignTrustYi = Math.round((net / 1e8) * 10) / 10;
  } catch {
    foreignTrustYi = null;
  }
  let marginDeltaLots: number | null = null;
  try {
    const rows = (await fetchJson(
      "https://openapi.twse.com.tw/v1/exchangeReport/MI_MARGN",
      25000,
    )) as Array<Record<string, string>>;
    let delta = 0;
    for (const r of rows) {
      delta +=
        (parseNum(r["融資今日餘額"]) ?? 0) - (parseNum(r["融資前日餘額"]) ?? 0);
    }
    marginDeltaLots = Math.round(delta);
  } catch {
    marginDeltaLots = null;
  }
  let nightPct: number | null = null;
  try {
    const rows = (await fetchJson(TAIFEX_FUT_URL, 25000)) as Array<
      Record<string, string>
    >;
    const tx = rows.filter((r) => r.Contract === "TX");
    const dayRows = tx.filter((r) => r.TradingSession === "一般");
    let front: Record<string, string> | undefined;
    let frontVol = -1;
    for (const r of dayRows) {
      const v = parseNum(r.Volume) ?? 0;
      if (v > frontVol) {
        frontVol = v;
        front = r;
      }
    }
    const month = front?.["ContractMonth(Week)"] ?? "";
    const night = tx.find(
      (r) => r.TradingSession === "盤後" && r["ContractMonth(Week)"] === month,
    );
    const daySettle = parseNum(front?.SettlementPrice) ?? parseNum(front?.Last);
    const nightLast = parseNum(night?.Last);
    if (daySettle != null && nightLast != null && daySettle > 0) {
      nightPct = Math.round(((nightLast - daySettle) / daySettle) * 10000) / 100;
    }
  } catch {
    nightPct = null;
  }

  // International context: US majors overnight + KOSPI/Nikkei
  // latest session changes (same Yahoo Finance source as the gp
  // model's international signals).
  let intlText = "未取得";
  let intlDetail: Record<string, number> = {};
  try {
    const intl = await fetchIntlIndices();
    const parts: string[] = [];
    for (const d of intl) {
      // Display-only indices (費城半導體) stay out of the LSTM
      // prompt context too — card display only, per the user.
      if (d.def.displayOnly) continue;
      const day = d.days[d.days.length - 1];
      if (!day) continue;
      parts.push(
        `${d.def.name} ${day.changePct >= 0 ? "+" : ""}${day.changePct.toFixed(2)}%（${day.date}）`,
      );
      intlDetail[d.def.key] = day.changePct;
    }
    if (parts.length > 0) intlText = parts.join("、");
  } catch {
    intlText = "未取得";
    intlDetail = {};
  }

  const chipsText = [
    `法人（外資＋投信）最新買賣超：${foreignTrustYi != null ? `${foreignTrustYi >= 0 ? "買超" : "賣超"} ${Math.abs(foreignTrustYi)} 億元` : "未取得"}`,
    `融資餘額最新變化：${marginDeltaLots != null ? `${marginDeltaLots >= 0 ? "增加" : "減少"} ${Math.abs(marginDeltaLots).toLocaleString("en-US")} 張` : "未取得"}`,
    `台指期夜盤最新漲跌（對日盤結算）：${nightPct != null ? `${nightPct >= 0 ? "+" : ""}${nightPct}%` : "未取得"}`,
    `國際指數最新漲跌（美股為隔夜收盤；日韓比台股早開盤，定案鎖定時為前一交易日收盤）：${intlText}`,
  ].join("\n");

  const prompt = `你是一個以 LSTM 類序列學習架構運作的台股指數預測模型，輸入是加權股價指數的歷史序列與籌碼面資訊。請只根據下列數據，估計下一個交易日加權指數上漲的機率（0 到 100），並用一到兩句繁體中文說明主要依據（趨勢、動能、超買超賣、籌碼方向等）。不要提及你是語言模型，不要給投資建議，不要輸出數據以外的內容。

最近 ${windowDays} 個交易日序列：
${lines.join("\n")}

籌碼面（最新完成交易日）：
${chipsText}`;

  const result = await ctx.inference.complete(prompt, {
    schema: lstmInferenceSchema,
  });
  const probability = Math.round(clamp(result.probability, 5, 95) * 10) / 10;
  return {
    probability,
    rationale: result.rationale.trim(),
    detail: JSON.stringify({
      asOf: history[history.length - 1]?.date ?? "",
      sessions: history.length - from,
      foreignTrustYi,
      marginDeltaLots,
      nightPct,
      intl: intlDetail,
    }),
    seriesRows,
    chips: { foreignTrustYi, marginDeltaLots, nightPct, intl: intlDetail },
  };
}

function nextWeekdayIso(iso: string): string {
  const [y = 1970, m = 1, d = 1] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  do {
    date.setUTCDate(date.getUTCDate() + 1);
  } while (date.getUTCDay() === 0 || date.getUTCDay() === 6);
  const yy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

const methodLockOut = z.object({
  id: z.number(),
  date: z.string(),
  method: z.enum(["tech", "arima", "lstm", "hht", "bbands"]),
  kind: z.enum(["preliminary", "final"]),
  probability: z.number().nullable(),
  direction: z.string(),
  basis: z.string(),
  detail: z.string(),
  actualClose: z.number().nullable(),
  actualChangePct: z.number().nullable(),
  outcome: z.enum(["right", "wrong", "unclear"]).nullable(),
  // Data-quality flag ("stale_input" for the 2026-12-01 preliminary
  // tech/arima rows locked from a truncated series); flagged rows
  // are records only — never graded, never counted in tallies.
  dataQuality: z.string().nullable(),
});

const methodForecastsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string().nullable(),
  tech: techTrialOut.nullable(),
  arima: arimaTrialOut.nullable(),
  hht: hhtTrialOut.nullable(),
  bbands: bbandsTrialOut.nullable(),
  lstm: z
    .object({
      probability: z.number().nullable(),
      direction: z.string(),
      basis: z.string(),
      targetDate: z.string(),
      kind: z.enum(["preliminary", "final"]),
    })
    .nullable(),
  techBacktest: methodBacktestOut.nullable(),
  arimaBacktest: methodBacktestOut.nullable(),
  hhtBacktest: methodBacktestOut.nullable(),
  bbandsBacktest: methodBacktestOut.nullable(),
  locks: z.array(methodLockOut),
});

const lockMethodsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  targetDate: z.string(),
  graded: z.number(),
  lockedMethods: z.array(z.string()),
});

const flagStaleResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  flagged: z.number(),
});

const marketTableResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  rows: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      open: z.number().nullable(),
      high: z.number().nullable(),
      low: z.number().nullable(),
      close: z.number(),
      change: z.number(),
      changePct: z.number(),
      volume: z.number(),
      value: z.number(),
    }),
  ),
});

// ---------------------------------------------------------------------------
// 方法 2・口訣歷史回測 — the 8 mantras replayed over the longest TAIEX
// daily history the exchange publishes.
//
// Source: TWSE 發行量加權股價指數歷史資料 (the MI_5MINS_HIST monthly
// tables: per-session index open / high / low / close). The exchange
// serves these back to 1999-01-05 — its own stated floor ("查詢日期
// 小於88年1月5日") — so the backtest covers 1999-01 to the latest
// completed session (~28 years). Verified 2026-11-28: the 2026-11-27
// row (39,168.57 / 39,495.41 / 38,890.53 / 39,308.08) matches the MIS
// quote and the FMTQIK close exactly.
//
// Approximation (disclosed on the page): the live mantra checkpoints
// read intraday prices at 09:05 / 12:10 / 13:20, for which no public
// historical snapshots exist. The backtest therefore maps each
// checkpoint onto the daily OHLC: 09:05 -> the open, the afternoon
// session -> the close move, 13:20 -> the close, intraday surges /
// plunges -> the day's high / low. Thresholds are the system's own:
// big move = +/-1% vs the previous close, sideways band = +/-0.3%.
// Grading mirrors the live convention: a directional call is right
// when the graded move lands beyond the band in the called direction,
// wrong when it lands beyond the band the other way, unclear when it
// stays inside the band; a flat （橫盤/等待） call is right when the
// close stays inside the band and wrong when it leaves it (the
// 2026-11-27 live precedent for mantra 07). Each mantra's exact
// backtest rule travels with its result row and is printed on the
// page. Results are stored as a snapshot; the live mantra_stats
// records are never touched or summed with the backtest.
// ---------------------------------------------------------------------------

const MANTRA_TEXTS: Record<string, string> = {
  "01": "早上大跌就要買，早上大漲就要賣",
  "02": "下午大漲不追，下午大跌次日買",
  "03": "早上大跌不割，不漲不跌就睡覺",
  "04": "不沖高不賣，不跳水不買，橫盤不交易",
  "05": "買陰不買陽，賣陽不賣陰",
  "06": "逆勢而動，方為英雄",
  "07": "高低盤整，再等一等",
  "08": "高位橫盤再沖高，抓住時機趕緊拋",
};

/** The mantra backtest's approximation rules, worded with the
 *  method's CURRENT parameters （大漲／大跌門檻 bigMove、橫盤帶
 *  band) — the defaults (1% / ±0.3%) reproduce the original text. */
function mantraBacktestRules(
  bigMove: number,
  band: number,
): Record<string, string> {
  const bm = String(Math.round(bigMove * 100) / 100);
  const bd = String(Math.round(band * 100) / 100);
  return {
    "01": `開盤近似 09:05：開盤較昨收跌 ≥${bm}% 為買訊、漲 ≥${bm}% 為賣訊，以當日開盤→收盤的走勢驗證方向（逾 ±${bd}% 才算明確）。`,
    "02": `下午盤勢以當日收盤漲跌近似：收盤跌 ≥${bm}% 為次日買訊、漲 ≥${bm}% 為不追（看次日不漲），以次一交易日收盤漲跌驗證。`,
    "03": `開盤跌 ≥${bm}% 為不割（抱牢）：當日開盤後未再跌逾 ${bd}% 記對、再跌 ≥${bm}% 記錯、介於其間未判定；開盤在 ±${bd}% 內為睡覺（橫盤），以當日收盤是否仍在 ±${bd}% 內驗證。`,
    "04": `盤中以當日高低近似：最高較昨收漲 ≥${bm}% 為沖高賣訊，以收盤自高點回落 ≥${bd}% 記對、幾乎不回落（≤0.05%）記錯；最低跌 ≥${bm}% 為跳水買訊，以收盤自低點反彈幅度比照驗證；全日振幅 ≤0.6% 為橫盤不交易，以收盤是否在 ±${bd}% 內驗證。`,
    "05": "以當日 K 線陰陽為訊號（收盤近似 13:20）：陰線（收＜開）買、陽線（收＞開）賣，以次一交易日收盤漲跌驗證。",
    "06": `收盤漲 ≥${bm}% 逆勢賣、跌 ≥${bm}% 逆勢買，以次一交易日收盤漲跌驗證。`,
    "07": `開盤在 ±${bd}% 內且全日振幅 ≥0.5% 為高低盤整（等待），以當日收盤是否仍在 ±${bd}% 橫盤帶內驗證。`,
    "08": `昨收位於近 20 日收盤高位區（不低於最高收盤的 99%）、開盤在 ±${bd}% 內橫盤、且盤中最高再漲 ≥${bm}% 為沖高賣訊，以收盤自高點回落幅度驗證（同 04 沖高）。`,
  };
}

type IndexOhlcDay = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
};

async function fetchIndexOhlcHistory(): Promise<{
  days: IndexOhlcDay[];
  monthsLoaded: number;
  monthsRequested: number;
}> {
  // One monthly table per call, 1999-01 (the exchange's floor) through
  // the current month. Fetched in parallel batches of 8: a faster
  // burst trips the TWSE WAF block page, whose HTML payload then just
  // fails JSON parsing and the month is skipped + counted.
  const now = new Date();
  const params: string[] = [];
  for (let y = 1999; y <= now.getFullYear(); y++) {
    const mFrom = y === 1999 ? 1 : 1;
    const mTo = y === now.getFullYear() ? now.getMonth() + 1 : 12;
    for (let m = mFrom; m <= mTo; m++) {
      params.push(`${y}${String(m).padStart(2, "0")}01`);
    }
  }
  const byDate = new Map<string, IndexOhlcDay>();
  let monthsLoaded = 0;
  const loadedParams = new Set<string>();
  const absorb = (
    dateParam: string,
    payload: { data?: string[][] } | null,
  ) => {
    const rows = payload?.data ?? [];
    if (rows.length === 0) return;
    monthsLoaded += 1;
    loadedParams.add(dateParam);
    for (const row of rows) {
      const rawDate = (row[0] ?? "").trim();
      const open = parseNum(row[1]);
      const high = parseNum(row[2]);
      const low = parseNum(row[3]);
      const close = parseNum(row[4]);
      if (!rawDate || open == null || high == null || low == null || close == null) {
        continue;
      }
      const parts = rawDate.split("/");
      if (parts.length !== 3) continue;
      const iso = `${Number(parts[0]) + 1911}-${parts[1]}-${parts[2]}`;
      byDate.set(iso, { date: iso, open, high, low, close });
    }
  };
  const fetchMonth = async (dateParam: string) => {
    try {
      return (await fetchJson(
        `https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST?date=${dateParam}&response=json`,
        15000,
      )) as { data?: string[][] };
    } catch {
      return null;
    }
  };
  const BATCH = 8;
  for (let i = 0; i < params.length; i += BATCH) {
    const batch = params.slice(i, i + BATCH);
    const payloads = await Promise.all(batch.map(fetchMonth));
    batch.forEach((p, j) => absorb(p, payloads[j] ?? null));
  }
  // Retry pass: months the parallel burst missed (usually the TWSE
  // WAF block page) are retried in small batches of 3 — sampled months
  // all return data when fetched gently, so this recovers most gaps.
  // Months still missing afterwards stay missing and are reported
  // through monthsLoaded / monthsRequested, never papered over.
  const missing = params.filter((p) => !loadedParams.has(p));
  const RETRY_BATCH = 3;
  for (let i = 0; i < missing.length; i += RETRY_BATCH) {
    const batch = missing.slice(i, i + RETRY_BATCH);
    const payloads = await Promise.all(batch.map(fetchMonth));
    batch.forEach((p, j) => absorb(p, payloads[j] ?? null));
  }
  return {
    days: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    monthsLoaded,
    monthsRequested: params.length,
  };
}

type BtOutcome = "right" | "wrong" | "unclear";

function gradeDirectional(
  call: "up" | "down",
  actualPct: number,
  band: number = FLAT_BAND,
): BtOutcome {
  const cls = bandClass(actualPct, band);
  if (cls === "flat") return "unclear";
  return cls === call ? "right" : "wrong";
}

function gradeFlat(actualPct: number, band: number = FLAT_BAND): BtOutcome {
  return Math.abs(actualPct) <= band ? "right" : "wrong";
}

// Surge / plunge grading from the day's extreme: selling into a surge
// (or buying a plunge) is right when the close retraces at least the
// flat band from the extreme, wrong when the close essentially holds
// the extreme (within 0.05%), unclear in between.
function gradeFromExtreme(
  retracePct: number,
  band: number = FLAT_BAND,
): BtOutcome {
  if (retracePct >= band) return "right";
  if (retracePct <= 0.05) return "wrong";
  return "unclear";
}

type MantraBacktestRow = {
  mantra: string;
  text: string;
  rule: string;
  appear: number;
  right: number;
  wrong: number;
  unclear: number;
  hitRate: number | null;
};

function computeMantraBacktest(
  days: IndexOhlcDay[],
  bigMove = 1,
  band: number = FLAT_BAND,
): MantraBacktestRow[] {
  const acc = new Map<string, { right: number; wrong: number; unclear: number }>();
  for (const no of Object.keys(MANTRA_TEXTS)) {
    acc.set(no, { right: 0, wrong: 0, unclear: 0 });
  }
  const record = (no: string, outcome: BtOutcome) => {
    const entry = acc.get(no);
    if (entry) entry[outcome] += 1;
  };

  for (let i = 1; i < days.length; i++) {
    const d = days[i];
    const prev = days[i - 1];
    if (!d || !prev) continue;
    const pc = prev.close;
    if (pc <= 0 || d.open <= 0) continue;
    const openPct = ((d.open - pc) / pc) * 100;
    const closePct = ((d.close - pc) / pc) * 100;
    const highPct = ((d.high - pc) / pc) * 100;
    const lowPct = ((d.low - pc) / pc) * 100;
    const rangePct = ((d.high - d.low) / pc) * 100;
    const rocOpenClose = ((d.close - d.open) / d.open) * 100;
    const next = days[i + 1];
    const nextPct =
      next && d.close > 0 ? ((next.close - d.close) / d.close) * 100 : null;

    // 01 — morning big move (open approximates the 09:05 checkpoint).
    if (openPct <= -bigMove) record("01", gradeDirectional("up", rocOpenClose, band));
    else if (openPct >= bigMove) record("01", gradeDirectional("down", rocOpenClose, band));

    // 02 — afternoon big drop -> buy next day; afternoon big rise ->
    // do not chase (graded as a next-day not-up call).
    if (nextPct != null) {
      if (closePct <= -bigMove) record("02", gradeDirectional("up", nextPct, band));
      else if (closePct >= bigMove) record("02", gradeDirectional("down", nextPct, band));
    }

    // 03 — morning big drop -> do not cut; flat open -> sleep (flat).
    if (openPct <= -bigMove) {
      record(
        "03",
        rocOpenClose > -band
          ? "right"
          : rocOpenClose <= -bigMove
            ? "wrong"
            : "unclear",
      );
    } else if (Math.abs(openPct) <= band) {
      record("03", gradeFlat(closePct, band));
    }

    // 04 — surge then sell / plunge then buy / narrow range no trade.
    if (highPct >= bigMove) {
      record("04", gradeFromExtreme(((d.high - d.close) / d.high) * 100, band));
    } else if (lowPct <= -bigMove) {
      record("04", gradeFromExtreme(((d.close - d.low) / d.low) * 100, band));
    } else if (rangePct <= 0.6) {
      record("04", gradeFlat(closePct, band));
    }

    // 05 — buy a yin candle, sell a yang candle (next-day grading).
    if (nextPct != null) {
      if (d.close < d.open) record("05", gradeDirectional("up", nextPct, band));
      else if (d.close > d.open) record("05", gradeDirectional("down", nextPct, band));
    }

    // 06 — contrarian on a big close (next-day grading).
    if (nextPct != null) {
      if (closePct >= bigMove) record("06", gradeDirectional("down", nextPct, band));
      else if (closePct <= -bigMove) record("06", gradeDirectional("up", nextPct, band));
    }

    // 07 — flat open with a real intraday range = consolidation, wait.
    if (Math.abs(openPct) <= band && rangePct >= 0.5) {
      record("07", gradeFlat(closePct, band));
    }

    // 08 — sideways at a 20-session high, then another surge: sell.
    if (i >= 20 && Math.abs(openPct) <= band && highPct >= bigMove) {
      let maxClose20 = 0;
      for (let j = i - 20; j < i; j++) {
        const c = days[j]?.close ?? 0;
        if (c > maxClose20) maxClose20 = c;
      }
      if (maxClose20 > 0 && pc >= 0.99 * maxClose20) {
        record("08", gradeFromExtreme(((d.high - d.close) / d.high) * 100, band));
      }
    }
  }

  const rules = mantraBacktestRules(bigMove, band);
  return Object.keys(MANTRA_TEXTS)
    .sort()
    .map((no) => {
      const entry = acc.get(no) ?? { right: 0, wrong: 0, unclear: 0 };
      const judged = entry.right + entry.wrong;
      return {
        mantra: no,
        text: MANTRA_TEXTS[no] ?? "",
        rule: rules[no] ?? "",
        appear: entry.right + entry.wrong + entry.unclear,
        right: entry.right,
        wrong: entry.wrong,
        unclear: entry.unclear,
        hitRate:
          judged > 0 ? Math.round((entry.right / judged) * 1000) / 10 : null,
      };
    });
}

const mantraBacktestRowOut = z.object({
  mantra: z.string(),
  text: z.string(),
  rule: z.string(),
  appear: z.number(),
  right: z.number(),
  wrong: z.number(),
  unclear: z.number(),
  hitRate: z.number().nullable(),
});

const mantraBacktestResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  snapshot: z
    .object({
      fromDate: z.string(),
      toDate: z.string(),
      sessions: z.number(),
      monthsLoaded: z.number(),
      monthsRequested: z.number(),
      computedAt: z.string(),
      // The 方法 2 parameters this snapshot was computed with;
      // null for snapshots stored before parameters existed.
      paramsUsed: z
        .object({ bigMove: z.number(), flatBand: z.number() })
        .nullable(),
      rows: z.array(mantraBacktestRowOut),
    })
    .nullable(),
});

const refreshMantraBacktestResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  fromDate: z.string().nullable(),
  toDate: z.string().nullable(),
  sessions: z.number(),
});

type MantraBacktestPayload = {
  monthsLoaded: number;
  monthsRequested: number;
  paramsUsed?: { bigMove: number; flatBand: number };
  rows: MantraBacktestRow[];
};

async function loadMantraBacktest(
  ctx: Ctx,
): Promise<z.infer<typeof mantraBacktestResponse>> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.mantraBacktestSnapshots)
    .orderBy(desc(schema.mantraBacktestSnapshots.id))
    .limit(1);
  const row = rows[0];
  if (!row) {
    return { ok: true, message: "尚無回測結果，等待首次計算。", snapshot: null };
  }
  try {
    const payload = JSON.parse(row.payload) as MantraBacktestPayload;
    return {
      ok: true,
      message: "",
      snapshot: {
        fromDate: row.fromDate,
        toDate: row.toDate,
        sessions: row.sessions,
        monthsLoaded: payload.monthsLoaded,
        monthsRequested: payload.monthsRequested,
        computedAt: row.fetchedAt.toISOString(),
        paramsUsed: payload.paramsUsed ?? null,
        rows: payload.rows,
      },
    };
  } catch {
    return { ok: false, message: "回測結果讀取失敗，請重新計算。", snapshot: null };
  }
}

let mantraBacktestInFlight = false;

async function computeAndStoreMantraBacktest(
  ctx: Ctx,
): Promise<z.infer<typeof refreshMantraBacktestResponse>> {
  const { days, monthsLoaded, monthsRequested } =
    await fetchIndexOhlcHistory();
  const first = days[0];
  const last = days[days.length - 1];
  if (!first || !last || days.length < 100) {
    return {
      ok: false,
      message: `歷史資料取得不足（僅 ${days.length} 個交易日），未寫入回測結果，請稍後再試。`,
      fromDate: null,
      toDate: null,
      sessions: days.length,
    };
  }
  const allParams = await loadMethodParams(ctx);
  const mantraP = allParams.mantra;
  const bigMove = mantraP.bigMove ?? 1;
  const band = mantraP.flatBand ?? FLAT_BAND;
  const rows = computeMantraBacktest(days, bigMove, band);
  const payload: MantraBacktestPayload = {
    monthsLoaded,
    monthsRequested,
    paramsUsed: { bigMove, flatBand: band },
    rows,
  };
  const db = ctx.db<typeof schema>();
  await db.insert(schema.mantraBacktestSnapshots).values({
    fromDate: first.date,
    toDate: last.date,
    sessions: days.length,
    payload: JSON.stringify(payload),
  });
  return {
    ok: true,
    message: `回測完成：${first.date} 至 ${last.date}，共 ${days.length} 個交易日（月份資料 ${monthsLoaded}/${monthsRequested}）。`,
    fromDate: first.date,
    toDate: last.date,
    sessions: days.length,
  };
}

// ---------------------------------------------------------------------------
// Calendar （行事曆） — diverse, real events from public sources.
//
// Auto rows (replaced on every refreshCalendar):
//   - Ex-dividend / ex-rights forecasts: TWSE OpenAPI TWT48U_ALL
//     (listed) + TPEx OpenAPI tpex_exright_prepost (OTC).
//   - Investor conferences: MOPS daily major-news feed (TWSE OpenAPI
//     t187ap04_L); announcements whose subject mentions 法人說明會 /
//     法說會 are parsed for the conference date, time and venue from
//     the announcement body.
//   - US dividend events (added 2026-12-10): Yahoo Finance chart API
//     with events=div,split for the 13 US watchlist tickers —
//     verified live 2026-12-10 that the events payload carries
//     declared dividends (ex-date + amount per share; splits are
//     returned too but not used). US auto rows are insert-if-missing
//     and are NOT deleted by a refresh: the refresh's auto-row
//     replacement covers Taiwan auto rows only (Yahoo only carries
//     declared dividends, so a US row Yahoo stops returning is a
//     past event that stays true, not a forecast to retract).
// US earnings dates are KNOWN_EVENTS below (manual, like 00919's):
// no reliable free auto source exists; the 13 next-quarter dates
// were checked 2026-12-10 against published earnings calendars and
// are labelled 預估 with their sources.
// Known rows (insert-if-missing, never overwritten): user-confirmed
// dividend events (00878 / 00679B pay 2026-12-11; 00919 Q4 amount
// announcement expected 2026-11-30–12-01), the 006208 split vote and
// beneficiaries' meeting, the E.Sun (2884) conference already carried
// by this page, statutory / exchange-rule domestic dates, and
// international events verified against the official published
// schedules (Federal Reserve FOMC calendar; BLS December 2026 release
// schedule; ECB and BoJ meeting calendars). Times for US releases are
// shown in both ET and Taipei time (EST = UTC-5 in December).
// ---------------------------------------------------------------------------

const CAL_RANGE_START = "2026-11-28";
const CAL_RANGE_END = "2027-01-15";
const CAL_SHOW_FROM = "2026-11-17";

type KnownEvent = {
  date: string;
  endDate?: string;
  timeLabel: string;
  title: string;
  detail: string;
  kind: string;
  symbol?: string;
  name?: string;
  source: string;
  sourceUrl?: string;
  sortOrder: number;
};

const KNOWN_EVENTS: KnownEvent[] = [
  {
    date: "2026-11-17",
    timeLabel: "",
    title: "00878 國泰永續高股息・除息",
    detail: "每股配息 NT$1.25，預定 2026-12-11 發放。",
    kind: "exdiv",
    symbol: "00878",
    name: "國泰永續高股息",
    source: "使用者確認之配息紀錄（國泰投信公告）",
    sortOrder: 10,
  },
  // --- US watchlist earnings dates (added 2026-12-10): the next
  // quarterly report date for each of the 13 US tickers, checked
  // 2026-12-10 against published earnings calendars. All are
  // ESTIMATES (the companies have not formally announced most of
  // them yet) and are labelled 預估 with the Eastern date stated;
  // Taipei conversions assume EST (UTC−5, +13h vs Taipei). AVGO had
  // just reported on 2026-12-09, so its next date is Q1 FY2027.
  {
    date: "2027-01-21",
    timeLabel: "14:00 台北／01:00 美東",
    title: "台積電 ADR（TSM）・2026 年第四季財報（預估）",
    detail:
      "台積電 2026 年第四季法說會，預估於台北時間 14:00 舉行（美東 01:00）。日期為財報日曆預估（Zacks／MarketBeat），公司尚未正式公告；部分日曆列 1 月中旬，以台積電正式公告為準。",
    kind: "company",
    symbol: "TSM",
    name: "台積電 ADR",
    source: "財報日曆預估（Zacks／MarketBeat，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-01-27",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "微軟 Microsoft（MSFT）・財報日（預估）",
    detail:
      "微軟公布 2027 會計年度第二季財報（美東盤後，電話會議約 17:30 美東／隔日 06:30 台北）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "MSFT",
    name: "微軟 Microsoft",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-01-27",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "Meta（META）・財報日（預估）",
    detail:
      "Meta 公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "META",
    name: "Meta",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-01-27",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "特斯拉 Tesla（TSLA）・財報日（預估）",
    detail:
      "特斯拉公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "TSLA",
    name: "特斯拉 Tesla",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-02",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "超微 AMD（AMD）・財報日（預估）",
    detail:
      "超微公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "AMD",
    name: "超微 AMD",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-03",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "Alphabet（GOOGL）・財報日（預估）",
    detail:
      "Alphabet 公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "GOOGL",
    name: "Alphabet（Google）",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-03",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "高通 Qualcomm（QCOM）・財報日（預估）",
    detail:
      "高通公布 2027 會計年度第一季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "QCOM",
    name: "高通 Qualcomm",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-04",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "蘋果 Apple（AAPL）・財報日（預估）",
    detail:
      "蘋果公布 2027 會計年度第一季財報（美東盤後，約 16:30 美東／隔日 05:30 台北）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "AAPL",
    name: "蘋果 Apple",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-04",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "亞馬遜 Amazon（AMZN）・財報日（預估）",
    detail:
      "亞馬遜公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "AMZN",
    name: "亞馬遜 Amazon",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-04",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "飛塔 Fortinet（FTNT）・財報日（預估）",
    detail:
      "飛塔公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告；各日曆估計介於 2 月 3–9 日），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "FTNT",
    name: "飛塔 Fortinet",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-05",
    timeLabel: "盤前（美東）／同日晚間（台北）",
    title: "百健 Biogen（BIIB）・財報日（預估）",
    detail:
      "百健公布 2026 年第四季財報（美東盤前）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告；各日曆估計介於 2 月 4–5 日），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "BIIB",
    name: "百健 Biogen",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-02-24",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "NVIDIA 輝達（NVDA）・財報日（預估）",
    detail:
      "輝達公布 2027 會計年度第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "NVDA",
    name: "NVIDIA 輝達",
    source: "MarketBeat 財報日曆（預估，2026-12-10 查核）",
    sortOrder: 12,
  },
  {
    date: "2027-03-03",
    timeLabel: "盤後（美東）／隔日清晨（台北）",
    title: "博通 Broadcom（AVGO）・財報日（預估）",
    detail:
      "博通公布 2027 會計年度第一季財報（美東盤後，電話會議 17:00 美東／隔日 06:00 台北）。上一季已於 2026-12-09 公布；本日為下一季的預估日期（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
    kind: "company",
    symbol: "AVGO",
    name: "博通 Broadcom",
    source: "財報日曆預估（howmanytradingdays，2026-12-10 查核）",
    sourceUrl: "https://howmanytradingdays.com/earnings/avgo",
    sortOrder: 12,
  },
  {
    date: "2026-11-20",
    timeLabel: "",
    title: "00679B 元大美債20年・除息",
    detail: "每股配息 NT$0.28，預定 2026-12-11 發放。",
    kind: "exdiv",
    symbol: "00679B",
    name: "元大美債20年",
    source: "使用者確認之配息紀錄（元大投信公告）",
    sortOrder: 10,
  },
  {
    date: "2026-11-30",
    endDate: "2026-12-01",
    timeLabel: "",
    title: "00919 群益台灣精選高息・第四季配息金額公告（預計）",
    detail: "公告時點預計 11/30 或 12/01，每股金額待群益投信正式公告後確認。",
    kind: "announce",
    symbol: "00919",
    name: "群益台灣精選高息",
    source: "使用者提供（群益投信配息公告時程）",
    sortOrder: 5,
  },
  {
    date: "2026-12-01",
    timeLabel: "10:00 美東／23:00 台北",
    title: "美國 JOLTS 職缺報告（10 月）",
    detail: "美國勞工統計局（BLS）公布 10 月職缺與勞動力流動調查。",
    kind: "intl",
    source: "美國勞工統計局（BLS）2026 年 12 月發布行事曆",
    sourceUrl: BLS_DEC2026_URL,
    sortOrder: 20,
  },
  {
    date: "2026-12-01",
    timeLabel: "",
    title: "玉山金（2884）線上法說會",
    detail: "玉山金控線上法人說明會。",
    kind: "conference",
    symbol: "2884",
    name: "玉山金",
    source: "公開資訊觀測站法說會公告",
    sortOrder: 15,
  },
  {
    date: "2026-12-04",
    timeLabel: "08:30 美東／21:30 台北",
    title: "美國非農就業報告（11 月 Employment Situation）",
    detail: "BLS 公布 11 月非農就業人數與失業率。",
    kind: "intl",
    source: "美國勞工統計局（BLS）2026 年 12 月發布行事曆",
    sourceUrl: BLS_DEC2026_URL,
    sortOrder: 20,
  },
  {
    date: "2026-12-08",
    endDate: "2026-12-09",
    timeLabel: "決策 12/09 14:00 美東／12/10 03:00 台北",
    title: "美國聯準會 FOMC 利率會議（12/08–12/09）",
    detail: "2026 年最後一次 FOMC 會議，附經濟預測摘要（SEP）與點陣圖；決策聲明於 12/09 美東 14:00 公布，主席記者會 14:30。",
    kind: "intl",
    source: "美國聯準會（Federal Reserve）FOMC 會議行事曆",
    sourceUrl: "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
    sortOrder: 20,
  },
  {
    date: "2026-12-10",
    timeLabel: "08:30 美東／21:30 台北",
    title: "美國 CPI 消費者物價指數（11 月）",
    detail: "BLS 公布 11 月 CPI。",
    kind: "intl",
    source: "美國勞工統計局（BLS）2026 年 12 月發布行事曆",
    sourceUrl: BLS_DEC2026_URL,
    sortOrder: 20,
  },
  {
    date: "2026-12-10",
    timeLabel: "",
    title: "上市櫃公司 11 月營收公告截止",
    detail: "依規定，上市櫃公司應於每月 10 日前公告上月營業收入（遇假日順延）。",
    kind: "domestic",
    source: "公開資訊觀測站每月營收公告規定",
    sortOrder: 25,
  },
  {
    date: "2026-12-11",
    timeLabel: "",
    title: "00878 國泰永續高股息・配息發放日",
    detail: "每股 NT$1.25 入帳。",
    kind: "exdiv",
    symbol: "00878",
    name: "國泰永續高股息",
    source: "使用者確認（國泰投信配息公告）",
    sortOrder: 8,
  },
  {
    date: "2026-12-11",
    timeLabel: "",
    title: "00679B 元大美債20年・配息發放日",
    detail: "每股 NT$0.28 入帳，與 00878 同日發放。",
    kind: "exdiv",
    symbol: "00679B",
    name: "元大美債20年",
    source: "使用者確認（元大投信配息公告）",
    sortOrder: 9,
  },
  {
    date: "2026-12-15",
    timeLabel: "08:30 美東／21:30 台北",
    title: "美國 PPI 生產者物價指數（11 月）",
    detail: "BLS 公布 11 月 PPI。",
    kind: "intl",
    source: "美國勞工統計局（BLS）2026 年 12 月發布行事曆",
    sourceUrl: BLS_DEC2026_URL,
    sortOrder: 20,
  },
  {
    date: "2026-12-15",
    timeLabel: "",
    title: "006208 富邦台50・一分割為七電子投票截止",
    detail: "006208 分割議案受益人會議電子投票截止日。",
    kind: "company",
    symbol: "006208",
    name: "富邦台50",
    source: "富邦投信受益人會議公告（使用者投票紀錄）",
    sortOrder: 10,
  },
  {
    date: "2026-12-16",
    timeLabel: "",
    title: "台指期 12 月合約最後交易日（結算）",
    detail: "期交所股價指數期貨月合約於到期月份第三個星期三最後交易，2026 年 12 月第三個星期三為 12/16。",
    kind: "domestic",
    source: "臺灣期貨交易所契約規格（第三個星期三規則）",
    sortOrder: 25,
  },
  {
    date: "2026-12-16",
    endDate: "2026-12-17",
    timeLabel: "決策 12/17 14:15 歐洲中部／21:15 台北",
    title: "歐洲央行 ECB 貨幣政策會議（12/16–12/17）",
    detail: "ECB 管理委員會貨幣政策會議，利率決策與記者會於 12/17。",
    kind: "intl",
    source: "歐洲央行（ECB）會議行事曆",
    sourceUrl: "https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html",
    sortOrder: 20,
  },
  {
    date: "2026-12-17",
    endDate: "2026-12-18",
    timeLabel: "決策 12/18（無固定公布時間）",
    title: "日本央行 BoJ 金融政策決定會議（12/17–12/18）",
    detail: "日本銀行金融政策決定會議，政策決定於 12/18 公布（無固定時刻）。",
    kind: "intl",
    source: "日本銀行（BoJ）會議行事曆",
    sourceUrl: "http://www.boj.or.jp/en/mopo/mpmsche_minu/index.htm",
    sortOrder: 20,
  },
  {
    date: "2026-12-18",
    timeLabel: "",
    title: "006208 富邦台50・受益人會議",
    detail: "006208 一分割為七議案受益人會議。",
    kind: "company",
    symbol: "006208",
    name: "富邦台50",
    source: "富邦投信受益人會議公告（使用者投票紀錄）",
    sortOrder: 10,
  },
];

// ROC slash date "115/12/01" -> "2026-12-01"; "" when unparsable.
function rocSlashToIso(raw: string): string {
  const parts = raw.trim().split("/");
  if (parts.length !== 3) return "";
  const y = Number(parts[0]);
  if (!Number.isFinite(y) || y < 100) return "";
  return `${y + 1911}-${parts[1]}-${parts[2]}`;
}

const calendarEventOut = z.object({
  id: z.number(),
  date: z.string(),
  endDate: z.string().nullable(),
  timeLabel: z.string(),
  title: z.string(),
  detail: z.string(),
  kind: z.string(),
  symbol: z.string().nullable(),
  name: z.string().nullable(),
  source: z.string(),
  sourceUrl: z.string().nullable(),
  origin: z.enum(["known", "auto"]),
});

const calendarResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  events: z.array(calendarEventOut),
  autoCount: z.number(),
  fetchedAt: z.string().nullable(),
});

type CalendarEventRow = typeof schema.calendarEvents.$inferSelect;

function toCalendarEventOut(
  row: CalendarEventRow,
): z.infer<typeof calendarEventOut> {
  return {
    id: row.id,
    date: row.date,
    endDate: row.endDate,
    timeLabel: row.timeLabel,
    title: row.title,
    detail: row.detail,
    kind: row.kind,
    symbol: row.symbol,
    name: row.name,
    source: row.source,
    sourceUrl: row.sourceUrl,
    origin: row.origin,
  };
}

async function ensureKnownCalendarEvents(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const existing = await db
    .select()
    .from(schema.calendarEvents)
    .where(eq(schema.calendarEvents.origin, "known"));
  const keys = new Set(existing.map((r) => `${r.date}|${r.title}`));
  const byKey = new Map(existing.map((r) => [`${r.date}|${r.title}`, r]));
  const now = new Date();
  for (const e of KNOWN_EVENTS) {
    // Backfill the official source link onto rows inserted before the
    // link was recorded (insert-if-missing alone would never add it).
    const existingRow = byKey.get(`${e.date}|${e.title}`);
    if (existingRow && e.sourceUrl && !existingRow.sourceUrl) {
      await db
        .update(schema.calendarEvents)
        .set({ sourceUrl: e.sourceUrl, updatedAt: now })
        .where(eq(schema.calendarEvents.id, existingRow.id));
    }
    if (keys.has(`${e.date}|${e.title}`)) continue;
    await db.insert(schema.calendarEvents).values({
      date: e.date,
      endDate: e.endDate ?? null,
      timeLabel: e.timeLabel,
      title: e.title,
      detail: e.detail,
      kind: e.kind,
      symbol: e.symbol ?? null,
      name: e.name ?? null,
      source: e.source,
      sourceUrl: e.sourceUrl ?? null,
      origin: "known",
      sortOrder: e.sortOrder,
      createdAt: now,
      updatedAt: now,
    });
  }
}

async function loadCalendar(
  ctx: Ctx,
): Promise<z.infer<typeof calendarResponse>> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.calendarEvents)
    .orderBy(
      asc(schema.calendarEvents.date),
      asc(schema.calendarEvents.sortOrder),
      asc(schema.calendarEvents.id),
    );
  const visible = rows.filter((r) => r.date >= CAL_SHOW_FROM);
  const auto = rows.filter((r) => r.origin === "auto");
  const latestAuto = auto[auto.length - 1];
  return {
    ok: true,
    message: "行事曆已載入",
    events: visible.map(toCalendarEventOut),
    autoCount: auto.length,
    fetchedAt: latestAuto ? latestAuto.createdAt.toISOString() : null,
  };
}

async function doRefreshCalendar(
  ctx: Ctx,
): Promise<z.infer<typeof calendarResponse>> {
  const db = ctx.db<typeof schema>();
  await ensureKnownCalendarEvents(ctx);
  const errors: string[] = [];
  const fresh: Array<typeof schema.calendarEvents.$inferInsert> = [];
  const now = new Date();

  // --- Ex-dividend / ex-rights: TWSE listed forecast table ---
  try {
    const rows = (await fetchJson(TWT48U_ALL_URL, 25000)) as Array<
      Record<string, string>
    >;
    for (const r of rows) {
      const iso = r.Date ? rocToIso(r.Date) : "";
      if (!iso || iso < CAL_RANGE_START || iso > CAL_RANGE_END) continue;
      const code = r.Code ?? "";
      const name = r.Name ?? "";
      if (!code || !name) continue;
      const type = (r.Exdividend ?? "").trim(); // 息 / 權 / 權息
      const cash = parseNum(r.CashDividend);
      const detail =
        cash != null && cash > 0
          ? `每股現金股利 NT$${Number.parseFloat(cash.toFixed(6))} 元（證交所除權除息預告表）。`
          : "股利金額以發行公司於公開資訊觀測站的公告為準。";
      fresh.push({
        date: iso,
        endDate: null,
        timeLabel: "",
        title: `${name}（${code}）除${type || "權息"}`,
        detail,
        kind: "exdiv",
        symbol: code,
        name,
        source: "證交所 OpenAPI 除權除息預告表（TWT48U）",
        sourceUrl: TWT48U_ALL_URL,
        origin: "auto",
        sortOrder: 30,
        createdAt: now,
        updatedAt: now,
      });
    }
  } catch (err) {
    errors.push(`上市除權息：${err instanceof Error ? err.message : String(err)}`);
  }

  // --- Ex-dividend / ex-rights: TPEx OTC forecast table ---
  try {
    const rows = (await fetchJson(TPEX_EXRIGHT_URL, 30000)) as Array<
      Record<string, string>
    >;
    for (const r of rows) {
      const iso = r.ExRrightsExDividendDate
        ? rocToIso(r.ExRrightsExDividendDate)
        : "";
      if (!iso || iso < CAL_RANGE_START || iso > CAL_RANGE_END) continue;
      const code = r.SecuritiesCompanyCode ?? "";
      const name = r.CompanyName ?? "";
      if (!code || !name || /[購售]/.test(name)) continue;
      const type = (r.ExRrightsExDividend ?? "").trim(); // 除息 / 除權
      const cash = parseNum(r.CashDividend);
      const detail =
        cash != null && cash > 0
          ? `每股現金股利 NT$${cash} 元（櫃買中心除權除息預告表）。`
          : "股利金額以發行公司於公開資訊觀測站的公告為準。";
      fresh.push({
        date: iso,
        endDate: null,
        timeLabel: "",
        title: `${name}（${code}）${type || "除權息"}`,
        detail,
        kind: "exdiv",
        symbol: code,
        name,
        source: "櫃買中心 OpenAPI 除權除息預告表",
        sourceUrl: TPEX_EXRIGHT_URL,
        origin: "auto",
        sortOrder: 31,
        createdAt: now,
        updatedAt: now,
      });
    }
  } catch (err) {
    errors.push(`上櫃除權息：${err instanceof Error ? err.message : String(err)}`);
  }

  // --- Investor conferences: MOPS daily major-news feed ---
  try {
    const rows = (await fetchJson(MOPS_NEWS_URL, 30000)) as Array<
      Record<string, string>
    >;
    const seen = new Set<string>();
    for (const r of rows) {
      const subject = r["主旨 "] ?? r["主旨"] ?? "";
      if (!subject.includes("法人說明會") && !subject.includes("法說會")) {
        continue;
      }
      const body = r["說明"] ?? "";
      const dateMatch = body.match(
        /召開法人說明會之日期：\s*(\d{3}\/\d{2}\/\d{2})/,
      );
      if (!dateMatch?.[1]) continue;
      const iso = rocSlashToIso(dateMatch[1]);
      if (!iso || iso < CAL_RANGE_START || iso > CAL_RANGE_END) continue;
      const code = r["公司代號"] ?? "";
      const name = r["公司名稱"] ?? "";
      if (!code || !name) continue;
      const key = `${code}|${iso}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const timeMatch = body.match(
        /召開法人說明會之時間：\s*(\d{1,2})\s*時\s*(\d{1,2})\s*分/,
      );
      const timeLabel =
        timeMatch?.[1] && timeMatch?.[2]
          ? `${timeMatch[1].padStart(2, "0")}:${timeMatch[2].padStart(2, "0")}`
          : "";
      const locMatch = body.match(/召開法人說明會之地點：\s*([^\r\n]+)/);
      const venue = locMatch?.[1]?.trim() ?? "";
      const agendaMatch = body.match(
        /法人說明會擇要訊息：\s*([^\r\n]+(?:\r?\n[^\r\n]+)?)/,
      );
      const agenda = (agendaMatch?.[1] ?? "")
        .replace(/\s+/g, " ")
        .split(/5\.其他應敘明事項/)[0]
        ?.trim() ?? "";
      const detailParts: string[] = [];
      if (venue) detailParts.push(`地點：${venue}`);
      if (agenda) detailParts.push(agenda.slice(0, 160));
      fresh.push({
        date: iso,
        endDate: null,
        timeLabel,
        title: `${name}（${code}）法人說明會`,
        detail:
          detailParts.join("・") ||
          "法人說明會，議程以公開資訊觀測站公告為準。",
        kind: "conference",
        symbol: code,
        name,
        source: "公開資訊觀測站重大訊息（法說會公告）",
        sourceUrl: MOPS_NEWS_URL,
        origin: "auto",
        sortOrder: 15,
        createdAt: now,
        updatedAt: now,
      });
      if (seen.size >= 80) break;
    }
  } catch (err) {
    errors.push(`法說會：${err instanceof Error ? err.message : String(err)}`);
  }

  // --- US dividend events: Yahoo Finance chart events=div,split ---
  // Verified live 2026-12-10: the chart payload's events.dividends
  // carries declared dividends (ex-date timestamp + amount). The
  // period window reaches ~200 days forward so already-declared
  // upcoming ex-dates are included; undeclared future dividends do
  // not exist in the source and are never invented. Rows are
  // insert-if-missing (the refresh never deletes US auto rows).
  let usDivInserted = 0;
  try {
    const usSymbols = US_WATCH_STOCKS.map((s) => s.symbol);
    const existingAuto = await db
      .select({
        date: schema.calendarEvents.date,
        symbol: schema.calendarEvents.symbol,
        kind: schema.calendarEvents.kind,
      })
      .from(schema.calendarEvents)
      .where(eq(schema.calendarEvents.origin, "auto"));
    const existingKeys = new Set(
      existingAuto
        .filter((r) => r.symbol != null && usSymbols.includes(r.symbol))
        .map((r) => `${r.date}|${r.symbol}|${r.kind}`),
    );
    const nowSec = Math.floor(Date.now() / 1000);
    const period1 = nowSec - 150 * 86_400;
    const period2 = nowSec + 200 * 86_400;
    for (const s of US_WATCH_STOCKS) {
      try {
        const payload = (await fetchJson(
          `https://query1.finance.yahoo.com/v8/finance/chart/${s.symbol}?period1=${period1}&period2=${period2}&interval=1d&events=div,split`,
          20000,
        )) as {
          chart?: {
            result?: Array<{
              events?: {
                dividends?: Record<
                  string,
                  { amount?: number; date?: number }
                >;
              };
            }>;
          };
        };
        const dividends =
          payload.chart?.result?.[0]?.events?.dividends ?? {};
        for (const ev of Object.values(dividends)) {
          if (ev.date == null || ev.amount == null) continue;
          const iso = tzDateIso(ev.date, "America/New_York");
          if (!iso || iso < CAL_SHOW_FROM) continue;
          const key = `${iso}|${s.symbol}|exdiv`;
          if (existingKeys.has(key)) continue;
          existingKeys.add(key);
          await db.insert(schema.calendarEvents).values({
            date: iso,
            endDate: null,
            timeLabel: "",
            title: `${s.name}（${s.symbol}）除息`,
            detail: `每股現金股利 US$${ev.amount} 元（除息日為美東日期；Yahoo Finance chart events 公布之已宣告股利事件）。`,
            kind: "exdiv",
            symbol: s.symbol,
            name: s.name,
            source: "Yahoo Finance 股利事件（chart API events=div）",
            sourceUrl: null,
            origin: "auto",
            sortOrder: 32,
            createdAt: now,
            updatedAt: now,
          });
          usDivInserted += 1;
        }
      } catch {
        // One ticker's failure must not sink the others; the TW
        // sources above already reported their own errors.
      }
    }
  } catch (err) {
    errors.push(
      `美股除息：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (fresh.length > 0) {
    // Replace TAIWAN auto rows only: US auto rows (the dividend
    // events above, keyed by their US ticker symbols) are excluded
    // from the delete — they are insert-if-missing by design.
    await db
      .delete(schema.calendarEvents)
      .where(
        and(
          eq(schema.calendarEvents.origin, "auto"),
          notInArray(
            schema.calendarEvents.symbol,
            US_WATCH_STOCKS.map((s) => s.symbol),
          ),
        ),
      );
    // Dedupe across sources by date+symbol+kind (a security appears in
    // only one of TWSE / TPEx, but be safe).
    const dedup = new Map<string, (typeof fresh)[number]>();
    for (const f of fresh) {
      dedup.set(`${f.date}|${f.symbol}|${f.kind}`, f);
    }
    for (const f of dedup.values()) {
      await db.insert(schema.calendarEvents).values(f);
    }
  }
  const loaded = await loadCalendar(ctx);
  return {
    ...loaded,
    ok: errors.length === 0,
    message:
      errors.length === 0
        ? `行事曆已更新：自動事件 ${loaded.autoCount} 筆（除權息預告＋法說會公告＋美股除息${usDivInserted > 0 ? `，本次新增 ${usDivInserted} 筆` : ""}）`
        : `行事曆部分更新（${errors.join("；")}），其餘來源已更新`,
  };
}

// ---------------------------------------------------------------------------
// Full-market history + per-stock model boards （連漲榜／連空榜）
//
// History: the last 66 completed sessions of ALL listed + OTC stocks
// (TWSE MI_INDEX by date, table 每日收盤行情（全部）; TPEx stk_wn1430
// se=EW by date), keeping close / changePct / trade value per stock.
// Built lazily, cached in memory keyed by the latest session (the
// inputs cannot change while the market is closed; 30-min TTL while
// intraday). The per-stock model mirrors the index model's disclosed
// method: base = the stock's own up-day share over the last 40
// sessions; adjustments = 5-day momentum (+1.5 pp per +1%, cap ±6)
// and deviation from the 20-day mean (+1 pp per +1%, cap ±5).
// Boards: 連漲 = up-streak ≥ 2 sessions ranked by next-day up
// probability; 連空 = down-streak ≥ 2 ranked by lowest probability.
// Validation replays the same rule over the last ~20 sessions and
// scores each pick's next-day excess return vs the TAIEX.
// ---------------------------------------------------------------------------

type HistStock = {
  name: string;
  close: number;
  changePct: number;
  value: number;
  // Shares traded that session （成交股數） — the sector rotation
  // page aggregates these into per-sector volume.
  volume: number;
};
type HistSession = {
  date: string;
  indexChangePct: number;
  listed: Map<string, HistStock>;
  otc: Map<string, HistStock>;
  // Official TWSE sector （類股） index closes for the session, from
  // the same MI_INDEX-by-date payload's 指數 table (name without the
  // 類指數 suffix) — the 板塊 page's 1/5/20-day sector returns and
  // relative strength are computed from these closes.
  sectorCloses: Map<string, number>;
  // TAIEX close for the session (0 when the index table was absent).
  taiexClose: number;
};

// ISO date round-trip helper ONLY (Date <-> YYYY-MM-DD in the
// runtime's local zone). Never use it to compute "today": the
// canonical Taipei today / now is taipeiNowParts().
function toIsoLocal(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function rocSlashOf(iso: string): string {
  const [y = "2026", m = "01", dd = "01"] = iso.split("-");
  return `${Number(y) - 1911}/${m}/${dd}`;
}

async function fetchListedDay(iso: string): Promise<{
  indexChangePct: number;
  stocks: Map<string, HistStock>;
  sectorCloses: Map<string, number>;
  taiexClose: number;
} | null> {
  const data = (await fetchJson(
    MI_INDEX_DAY_URL(iso.replace(/-/g, "")),
    25000,
  )) as {
    stat?: string;
    tables?: Array<{ fields?: string[]; data?: string[][] }>;
  };
  if (data.stat !== "OK" || !data.tables) return null;
  let indexChangePct = 0;
  const idxTable = data.tables.find((t) => t.fields?.[0] === "指數");
  const idxRow = idxTable?.data?.find((r) =>
    (r[0] ?? "").startsWith("發行量加權股價指數"),
  );
  if (idxRow) indexChangePct = parseNum(idxRow[4]) ?? 0;
  // The same 指數 table carries every 類股指數 close plus the TAIEX
  // close — captured for the sector rotation page (verified
  // 2026-11-29: 37 類指數 rows alongside 發行量加權股價指數）.
  const sectorCloses = new Map<string, number>();
  let taiexClose = 0;
  for (const r of idxTable?.data ?? []) {
    const nm = (r[0] ?? "").trim();
    const close = parseNum(r[1]);
    if (close == null || close <= 0) continue;
    if (nm.startsWith("發行量加權股價指數")) taiexClose = close;
    else if (nm.endsWith("類指數"))
      sectorCloses.set(nm.replace(/類指數$/, ""), close);
  }
  const table = data.tables.find((t) => t.fields?.[0] === "證券代號");
  if (!table?.data) return null;
  const stocks = new Map<string, HistStock>();
  for (const r of table.data) {
    const code = (r[0] ?? "").trim();
    const close = parseNum(r[8]);
    if (!code || close == null || close <= 0) continue;
    const signHtml = r[9] ?? "";
    const sign = signHtml.includes("+") ? 1 : signHtml.includes("-") ? -1 : 0;
    const change = sign * (parseNum(r[10]) ?? 0);
    const prev = close - change;
    stocks.set(code, {
      name: (r[1] ?? "").trim(),
      close,
      changePct: prev > 0 ? Math.round((change / prev) * 10000) / 100 : 0,
      value: parseNum(r[4]) ?? 0,
      volume: parseNum(r[2]) ?? 0,
    });
  }
  return { indexChangePct, stocks, sectorCloses, taiexClose };
}

async function fetchOtcDay(iso: string): Promise<Map<string, HistStock>> {
  const data = (await fetchJson(TPEX_DAY_URL(rocSlashOf(iso)), 25000, {
    Referer: TPEX_DAY_REFERER,
  })) as { tables?: Array<{ data?: string[][] }> };
  const rows = data.tables?.[0]?.data ?? [];
  const stocks = new Map<string, HistStock>();
  for (const r of rows) {
    const code = (r[0] ?? "").trim();
    const close = parseNum(r[2]);
    const change = parseNum(r[3]);
    if (!code || close == null || close <= 0 || change == null) continue;
    const prev = close - change;
    stocks.set(code, {
      name: (r[1] ?? "").trim(),
      close,
      changePct: prev > 0 ? Math.round((change / prev) * 10000) / 100 : 0,
      value: parseNum(r[8]) ?? 0,
      // TPEx daily table: r[7] = 成交股數， r[8] = 成交金額.
      volume: parseNum(r[7]) ?? 0,
    });
  }
  return stocks;
}

const HIST_SESSIONS = 66;
let histCache: { key: string; at: number; data: HistSession[] } | null = null;
let histInflight: Promise<HistSession[]> | null = null;

async function buildHistory(latestIso: string): Promise<HistSession[]> {
  if (
    histCache &&
    histCache.key === latestIso &&
    Date.now() - histCache.at < 30 * 60 * 1000
  ) {
    return histCache.data;
  }
  if (histInflight) return histInflight;
  histInflight = (async () => {
    try {
      const sessions: HistSession[] = [];
      const cursor = new Date(`${latestIso}T00:00:00`);
      let scanned = 0;
      while (sessions.length < HIST_SESSIONS && scanned < 150) {
        const batch: string[] = [];
        while (batch.length < 6 && scanned < 150) {
          const iso = toIsoLocal(cursor);
          const dow = cursor.getDay();
          cursor.setDate(cursor.getDate() - 1);
          scanned += 1;
          if (dow === 0 || dow === 6) continue;
          batch.push(iso);
        }
        const results = await Promise.all(
          batch.map(async (iso) => {
            const listed = await fetchListedDay(iso).catch(() => null);
            if (!listed || listed.stocks.size < 100) return null;
            const otc = await fetchOtcDay(iso).catch(
              () => new Map<string, HistStock>(),
            );
            return {
              date: iso,
              indexChangePct: listed.indexChangePct,
              listed: listed.stocks,
              otc,
              sectorCloses: listed.sectorCloses,
              taiexClose: listed.taiexClose,
            } satisfies HistSession;
          }),
        );
        for (const r of results) if (r) sessions.push(r);
      }
      sessions.sort((a, b) => a.date.localeCompare(b.date));
      histCache = { key: latestIso, at: Date.now(), data: sessions };
      return sessions;
    } finally {
      histInflight = null;
    }
  })();
  return histInflight;
}

type AlignedStock = {
  code: string;
  name: string;
  market: "listed" | "otc";
  pts: Array<HistStock | null>;
};

function alignSeries(sessions: HistSession[]): Map<string, AlignedStock> {
  const map = new Map<string, AlignedStock>();
  sessions.forEach((s, i) => {
    for (const market of ["listed", "otc"] as const) {
      for (const [code, st] of s[market]) {
        const key = `${market}:${code}`;
        let entry = map.get(key);
        if (!entry) {
          entry = {
            code,
            name: st.name,
            market,
            pts: new Array<HistStock | null>(sessions.length).fill(null),
          };
          map.set(key, entry);
        }
        entry.pts[i] = st;
        if (st.name) entry.name = st.name;
      }
    }
  });
  return map;
}

function stockProbability(pts: HistStock[]): number {
  const win = pts.slice(-41);
  const last = win[win.length - 1];
  if (!last) return 50;
  const baseWin = win.slice(-40);
  const ups = baseWin.filter((p) => p.changePct > 0).length;
  const base = baseWin.length > 0 ? (ups / baseWin.length) * 100 : 50;
  let adj = 0;
  if (win.length >= 6) {
    const ref = win[win.length - 6];
    if (ref && ref.close > 0) {
      adj += clamp(((last.close - ref.close) / ref.close) * 100 * 1.5, -6, 6);
    }
  }
  if (win.length >= 20) {
    const ma = win.slice(-20).reduce((s, p) => s + p.close, 0) / 20;
    if (ma > 0) adj += clamp(((last.close - ma) / ma) * 100 * 1.0, -5, 5);
  }
  return Math.round(clamp(base + adj, 5, 95) * 10) / 10;
}

function streakOf(pts: HistStock[]): { up: number; down: number } {
  let up = 0;
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    if (!p || p.changePct <= 0) break;
    up += 1;
  }
  let down = 0;
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    if (!p || p.changePct >= 0) break;
    down += 1;
  }
  return { up, down };
}

const stockBoardRow = z.object({
  code: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  close: z.number(),
  changePct: z.number(),
  probability: z.number(),
  streakUp: z.number(),
  streakDown: z.number(),
});

type StockBoardRow = z.infer<typeof stockBoardRow>;

function boardRowAt(
  s: AlignedStock,
  uptoPts: HistStock[],
  atPt: HistStock,
): StockBoardRow {
  const st = streakOf(uptoPts);
  return {
    code: s.code,
    name: s.name,
    market: s.market,
    close: atPt.close,
    changePct: atPt.changePct,
    probability: stockProbability(uptoPts),
    streakUp: st.up,
    streakDown: st.down,
  };
}

const stockBoardsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  sessionsUsed: z.number(),
  up: z.array(stockBoardRow),
  down: z.array(stockBoardRow),
  etfBullish: z.array(stockBoardRow),
  validation: z
    .object({
      evalDays: z.number(),
      upSamples: z.number(),
      upHitRate: z.number().nullable(),
      upAvgExcess: z.number().nullable(),
      downSamples: z.number(),
      downHitRate: z.number().nullable(),
      downAvgExcess: z.number().nullable(),
    })
    .nullable(),
});

type StockBoards = z.infer<typeof stockBoardsResponse>;

function computeStockBoards(sessions: HistSession[]): StockBoards {
  const aligned = alignSeries(sessions);
  const latestIdx = sessions.length - 1;
  const rows: StockBoardRow[] = [];
  for (const s of aligned.values()) {
    const atPt = s.pts[latestIdx];
    if (!atPt) continue;
    const pts = s.pts.filter((p): p is HistStock => p != null);
    if (pts.length < 21) continue;
    rows.push(boardRowAt(s, pts, atPt));
  }
  const up = rows
    .filter((r) => r.streakUp >= 2)
    .sort((a, b) => b.probability - a.probability || b.streakUp - a.streakUp)
    .slice(0, 20);
  const down = rows
    .filter((r) => r.streakDown >= 2)
    .sort((a, b) => a.probability - b.probability || b.streakDown - a.streakDown)
    .slice(0, 20);
  const etfBullish = rows
    .filter(
      (r) => r.market === "listed" && r.code.startsWith("00") && r.probability >= 55,
    )
    .sort((a, b) => b.probability - a.probability)
    .slice(0, 12);

  // Validation: replay the board rule on the last ~20 sessions; a pick
  // hits when its next-session return beats (up board) or trails
  // (down board) the TAIEX that day.
  let evalDays = 0;
  let upSamples = 0;
  let upHits = 0;
  let upExcess = 0;
  let downSamples = 0;
  let downHits = 0;
  let downExcess = 0;
  const firstEval = Math.max(25, sessions.length - 21);
  for (let t = firstEval; t < sessions.length - 1; t++) {
    const next = sessions[t + 1];
    if (!next) continue;
    evalDays += 1;
    const cand: StockBoardRow[] = [];
    for (const s of aligned.values()) {
      const atPt = s.pts[t];
      if (!atPt) continue;
      const upto = s.pts
        .slice(0, t + 1)
        .filter((p): p is HistStock => p != null);
      if (upto.length < 21) continue;
      cand.push(boardRowAt(s, upto, atPt));
    }
    const upPicks = cand
      .filter((r) => r.streakUp >= 2)
      .sort((a, b) => b.probability - a.probability)
      .slice(0, 20);
    const downPicks = cand
      .filter((r) => r.streakDown >= 2)
      .sort((a, b) => a.probability - b.probability)
      .slice(0, 20);
    for (const p of upPicks) {
      const s = aligned.get(`${p.market}:${p.code}`);
      const np = s?.pts[t + 1];
      if (!np) continue;
      const excess = np.changePct - next.indexChangePct;
      upSamples += 1;
      upExcess += excess;
      if (excess > 0) upHits += 1;
    }
    for (const p of downPicks) {
      const s = aligned.get(`${p.market}:${p.code}`);
      const np = s?.pts[t + 1];
      if (!np) continue;
      const excess = np.changePct - next.indexChangePct;
      downSamples += 1;
      downExcess += excess;
      if (excess < 0) downHits += 1;
    }
  }
  const latest = sessions[latestIdx];
  return {
    ok: true,
    message: "個股模型榜已計算",
    tradeDate: latest?.date ?? "",
    sessionsUsed: sessions.length,
    up,
    down,
    etfBullish,
    validation: {
      evalDays,
      upSamples,
      upHitRate:
        upSamples > 0 ? Math.round((upHits / upSamples) * 1000) / 10 : null,
      upAvgExcess:
        upSamples > 0 ? Math.round((upExcess / upSamples) * 100) / 100 : null,
      downSamples,
      downHitRate:
        downSamples > 0
          ? Math.round((downHits / downSamples) * 1000) / 10
          : null,
      downAvgExcess:
        downSamples > 0
          ? Math.round((downExcess / downSamples) * 100) / 100
          : null,
    },
  };
}

// ---------------------------------------------------------------------------
// Institutional streak boards （連買／連賣） + margin board （融資大增）
//
// 連買／連賣： foreign investors (incl. dealer) + investment trust net
// buy/sell per stock, consecutive sessions — TWSE T86 by date for
// listed, TPEx 3insti hedge table by date for OTC; last 8 sessions.
// 融資大增： margin balance change (today − previous, in lots) — TWSE
// MI_MARGN per-stock rows for listed, TPEx margin balance table for
// OTC, latest session only.
// ---------------------------------------------------------------------------

// net keeps the long-standing page convention （外資＋投信）;
// foreign / trust / dealer are the three-party split in shares —
// foreign includes the foreign-investor dealer desks, dealer is
// the proprietary dealers' total （自行買賣＋避險）.
type InstNet = {
  name: string;
  net: number;
  foreign: number;
  trust: number;
  dealer: number;
};

type InstDay = {
  date: string;
  nets: Map<string, InstNet>;
};

async function fetchT86Day(iso: string): Promise<InstDay | null> {
  const data = (await fetchJson(T86_URL(iso.replace(/-/g, "")), 25000)) as {
    stat?: string;
    data?: string[][];
  };
  if (data.stat !== "OK" || !data.data || data.data.length < 100) return null;
  const nets = new Map<string, InstNet>();
  for (const r of data.data) {
    const code = (r[0] ?? "").trim();
    if (!code) continue;
    // T86 columns (verified 2026-11-30 against the payload's own
    // fields header; the three parties sum to its 三大法人 column):
    // 外陸資買賣超（不含外資自營商） r[4]、外資自營商 r[7]、
    // 投信 r[10]、自營商合計 r[11]（自行買賣＋避險）.
    const foreign = (parseNum(r[4]) ?? 0) + (parseNum(r[7]) ?? 0);
    const trust = parseNum(r[10]) ?? 0;
    const dealer = parseNum(r[11]) ?? 0;
    nets.set(code, {
      name: (r[1] ?? "").trim(),
      net: foreign + trust,
      foreign,
      trust,
      dealer,
    });
  }
  return { date: iso, nets };
}

async function fetchTpex3InstiDay(iso: string): Promise<InstDay | null> {
  const data = (await fetchJson(TPEX_3INSTI_URL(rocSlashOf(iso)), 25000, {
    Referer: TPEX_3INSTI_REFERER,
  })) as { tables?: Array<{ data?: string[][] }> };
  const rows = data.tables?.[0]?.data ?? [];
  if (rows.length < 100) return null;
  const nets = new Map<string, InstNet>();
  for (const r of rows) {
    const code = (r[0] ?? "").trim();
    if (!code) continue;
    // TPEx 3insti columns are seven （買進／賣出／買賣超） groups
    // (verified 2026-11-30; the three parties sum to the payload's
    // own 三大法人買賣超合計 last column): 外資及陸資合計買賣超
    // r[10]、投信 r[13]、自營商合計 r[22]（自行買賣 r[16]＋避險 r[19]）.
    const foreign = parseNum(r[10]) ?? 0;
    const trust = parseNum(r[13]) ?? 0;
    const dealer = parseNum(r[22]) ?? 0;
    nets.set(code, {
      name: (r[1] ?? "").trim(),
      net: foreign + trust,
      foreign,
      trust,
      dealer,
    });
  }
  return { date: iso, nets };
}

async function collectInstDays(
  latestIso: string,
  fetcher: (iso: string) => Promise<InstDay | null>,
  want = 8,
): Promise<InstDay[]> {
  const days: InstDay[] = [];
  const cursor = new Date(`${latestIso}T00:00:00`);
  let scanned = 0;
  while (days.length < want && scanned < 22) {
    const batch: string[] = [];
    while (batch.length < 4 && scanned < 22) {
      const iso = toIsoLocal(cursor);
      const dow = cursor.getDay();
      cursor.setDate(cursor.getDate() - 1);
      scanned += 1;
      if (dow === 0 || dow === 6) continue;
      batch.push(iso);
    }
    const results = await Promise.all(
      batch.map(async (iso) => {
        try {
          return await fetcher(iso);
        } catch {
          return null;
        }
      }),
    );
    for (const r of results) if (r) days.push(r);
  }
  return days.slice(0, want);
}

type InstStreakRow = {
  code: string;
  name: string;
  market: "listed" | "otc";
  streakBuy: number;
  streakSell: number;
  buyTotal: number;
  sellTotal: number;
  latestNet: number;
};

function instStreakRows(days: InstDay[], market: "listed" | "otc"): InstStreakRow[] {
  const first = days[0];
  if (!first) return [];
  const out: InstStreakRow[] = [];
  for (const [code, info] of first.nets) {
    let streakBuy = 0;
    let buyTotal = 0;
    for (const d of days) {
      const e = d.nets.get(code);
      if (!e || e.net <= 0) break;
      streakBuy += 1;
      buyTotal += e.net;
    }
    let streakSell = 0;
    let sellTotal = 0;
    for (const d of days) {
      const e = d.nets.get(code);
      if (!e || e.net >= 0) break;
      streakSell += 1;
      sellTotal += e.net;
    }
    out.push({
      code,
      name: info.name,
      market,
      streakBuy,
      streakSell,
      buyTotal,
      sellTotal,
      latestNet: info.net,
    });
  }
  return out;
}

const instRowOut = z.object({
  code: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  streak: z.number(),
  totalNetLots: z.number(),
  latestNetLots: z.number(),
});
const marginRowOut = z.object({
  code: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  deltaLots: z.number(),
  todayLots: z.number(),
});
// 今日法人買超金額排行 row: one session's foreign + trust net
// buying converted to NT$ 億 at that session's close (net shares ×
// close ÷ 1e8). foreignYi / trustYi are signed (a party can be a
// net seller while the combined total still ranks positive).
const instBuyRowOut = z.object({
  code: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  close: z.number(),
  changePct: z.number(),
  foreignYi: z.number(),
  trustYi: z.number(),
  totalYi: z.number(),
});
const instBoardsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  daysUsed: z.number(),
  netBuy: z.array(instRowOut),
  netSell: z.array(instRowOut),
  marginUp: z.array(marginRowOut),
  // The latest session actually present in the T86 / TPEx 3insti
  // reports (T86 is published after the close, so intraday this is
  // the previous session — the page labels the ranking with it).
  instDate: z.string(),
  topBuy: z.array(instBuyRowOut),
});

type MarginRow = z.infer<typeof marginRowOut>;

async function fetchMarginRows(latestIso: string): Promise<MarginRow[]> {
  const rows: MarginRow[] = [];
  try {
    const data = (await fetchJson(
      "https://openapi.twse.com.tw/v1/exchangeReport/MI_MARGN",
      25000,
    )) as Array<Record<string, string>>;
    for (const r of data) {
      const prev = parseNum(r["融資前日餘額"]);
      const today = parseNum(r["融資今日餘額"]);
      const code = (r["股票代號"] ?? "").trim();
      if (!code || prev == null || today == null) continue;
      rows.push({
        code,
        name: (r["股票名稱"] ?? "").trim(),
        market: "listed",
        deltaLots: today - prev,
        todayLots: today,
      });
    }
  } catch {
    // listed margin unavailable; OTC may still come through
  }
  try {
    const data = (await fetchJson(TPEX_MARGIN_URL(rocSlashOf(latestIso)), 25000, {
      Referer: TPEX_MARGIN_REFERER,
    })) as { tables?: Array<{ data?: string[][] }> };
    for (const r of data.tables?.[0]?.data ?? []) {
      const prev = parseNum(r[2]);
      const today = parseNum(r[6]);
      const code = (r[0] ?? "").trim();
      if (!code || prev == null || today == null) continue;
      rows.push({
        code,
        name: (r[1] ?? "").trim(),
        market: "otc",
        deltaLots: today - prev,
        todayLots: today,
      });
    }
  } catch {
    // OTC margin unavailable
  }
  return rows;
}

let instCache: {
  key: string;
  at: number;
  data: {
    daysUsed: number;
    all: InstStreakRow[];
    marginUp: MarginRow[];
    listedDays: InstDay[];
    otcDays: InstDay[];
  };
} | null = null;

async function computeInstData(latestIso: string) {
  if (
    instCache &&
    instCache.key === latestIso &&
    Date.now() - instCache.at < 30 * 60 * 1000
  ) {
    return instCache.data;
  }
  const [listedDays, otcDays, marginRows] = await Promise.all([
    collectInstDays(latestIso, fetchT86Day),
    collectInstDays(latestIso, fetchTpex3InstiDay),
    fetchMarginRows(latestIso),
  ]);
  const all = [
    ...instStreakRows(listedDays, "listed"),
    ...instStreakRows(otcDays, "otc"),
  ];
  const marginUp = marginRows
    .filter((r) => r.deltaLots > 0)
    .sort((a, b) => b.deltaLots - a.deltaLots)
    .slice(0, 30);
  const data = {
    daysUsed: Math.max(listedDays.length, otcDays.length),
    all,
    marginUp,
    // Raw day maps, kept so the 今日法人買超金額排行 can reuse the
    // same fetched days instead of re-fetching them.
    listedDays,
    otcDays,
  };
  instCache = { key: latestIso, at: Date.now(), data };
  return data;
}

// 今日法人買超金額排行： the latest session present in the T86
// (listed) / TPEx 3insti (OTC) reports, ranked by foreign + trust
// combined net buying in NT$ 億 (net shares × that session's close
// from the full-market history, the same conversion the 板塊
// money-flow distribution uses). T86 is published after the close,
// so before publication the latest available session is the
// previous trading day — its date is returned as instDate and the
// page labels the ranking with it.
async function computeTopBuyAmount(
  listedDays: InstDay[],
  otcDays: InstDay[],
): Promise<{ instDate: string; topBuy: z.infer<typeof instBuyRowOut>[] }> {
  // Closes / change % for the ranking come from that same session's
  // daily close tables (one fetch per market — NOT the 66-session
  // history, which would make this board as slow as the model
  // boards). Each market uses its own report's latest date, which
  // can differ by a day around publication time.
  const listedDate = listedDays[0]?.date ?? "";
  const otcDate = otcDays[0]?.date ?? "";
  const [listedDay, otcStocks] = await Promise.all([
    listedDate
      ? fetchListedDay(listedDate).catch(() => null)
      : Promise.resolve(null),
    otcDate ? fetchOtcDay(otcDate).catch(() => null) : Promise.resolve(null),
  ]);
  const rows: z.infer<typeof instBuyRowOut>[] = [];
  const collect = (
    days: InstDay[],
    market: "listed" | "otc",
    closes: Map<string, HistStock> | null,
  ) => {
    const day = days[0];
    if (!day || !closes) return;
    for (const [code, info] of day.nets) {
      if (info.net <= 0) continue;
      const st = closes.get(code);
      if (!st) continue;
      const yi = (shares: number) =>
        Math.round(((shares * st.close) / 1e8) * 100) / 100;
      rows.push({
        code,
        name: info.name || st.name,
        market,
        close: st.close,
        changePct: st.changePct,
        foreignYi: yi(info.foreign),
        trustYi: yi(info.trust),
        totalYi: yi(info.net),
      });
    }
  };
  collect(listedDays, "listed", listedDay?.stocks ?? null);
  collect(otcDays, "otc", otcStocks);
  rows.sort((a, b) => b.totalYi - a.totalYi);
  return {
    instDate: listedDate || otcDate,
    topBuy: rows.slice(0, 10),
  };
}

// ---------------------------------------------------------------------------
// 52-week high / low boards （創一年新高／新低）
//
// Candidates: the latest snapshot's listed top movers (gainers,
// losers, trade value — the stocks that can plausibly print a new
// extreme). Each candidate's last 12 months of daily bars come from
// the TWSE per-stock STOCK_DAY report; the latest close is compared
// with the prior 52 weeks' highest high / lowest low (today excluded
// from the range). OTC per-stock history has no working public
// endpoint (TPEx st43 returns empty), so the boards cover listed
// candidates and say so.
// ---------------------------------------------------------------------------

const yearRowOut = z.object({
  code: z.string(),
  name: z.string(),
  close: z.number(),
  yearHigh: z.number().nullable(),
  yearLow: z.number().nullable(),
  sessions: z.number(),
});
const yearBoardsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  coverage: z.number(),
  highs: z.array(yearRowOut),
  lows: z.array(yearRowOut),
});
type YearBoards = z.infer<typeof yearBoardsResponse>;

let yearCache: { key: string; at: number; data: YearBoards } | null = null;

async function computeYearBoards(ctx: Ctx): Promise<YearBoards> {
  const market = await loadMarket(ctx);
  if (!market) {
    return {
      ok: false,
      message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
      tradeDate: "",
      coverage: 0,
      highs: [],
      lows: [],
    };
  }
  const latestIso = market.tradeDate;
  if (
    yearCache &&
    yearCache.key === latestIso &&
    Date.now() - yearCache.at < 6 * 60 * 60 * 1000
  ) {
    return yearCache.data;
  }
  // Candidates are picked from the FULL listed market (the 66-session
  // history's latest session): top 15 by trade value, top 15 gainers,
  // top 15 losers — not just the snapshot's top-10 lists. The page
  // states this coverage explicitly; it is not an all-stock scan
  // (per-stock 12-month fetches are the bottleneck).
  const candidates = new Map<string, { name: string; close: number }>();
  try {
    const sessions = await buildHistory(latestIso);
    const aligned = alignSeries(sessions);
    const latestIdx = sessions.length - 1;
    type Cand = { code: string; name: string; close: number; changePct: number; value: number };
    const all: Cand[] = [];
    for (const s of aligned.values()) {
      if (s.market !== "listed") continue;
      const pt = s.pts[latestIdx];
      if (!pt) continue;
      all.push({
        code: s.code,
        name: s.name,
        close: pt.close,
        changePct: pt.changePct,
        value: pt.value,
      });
    }
    const picks: Cand[] = [
      ...all.slice().sort((a, b) => b.value - a.value).slice(0, 15),
      ...all.slice().sort((a, b) => b.changePct - a.changePct).slice(0, 15),
      ...all.slice().sort((a, b) => a.changePct - b.changePct).slice(0, 15),
    ];
    for (const m of picks) {
      if (!candidates.has(m.code)) {
        candidates.set(m.code, { name: m.name, close: m.close });
      }
    }
  } catch {
    // History unavailable: fall back to the snapshot's top lists.
  }
  if (candidates.size === 0) {
    for (const m of [
      ...market.listed.valueTop,
      ...market.listed.up,
      ...market.listed.down,
    ]) {
      if (!candidates.has(m.code)) {
        candidates.set(m.code, { name: m.name, close: m.close });
      }
    }
  }
  const codes = [...candidates.keys()].slice(0, 45);
  const months: string[] = [];
  {
    const d = new Date(`${latestIso}T00:00:00`);
    for (let i = 0; i < 12; i++) {
      months.push(
        `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`,
      );
      d.setMonth(d.getMonth() - 1);
    }
  }
  const tasks: Array<{ code: string; month: string }> = [];
  for (const code of codes) {
    for (const month of months) tasks.push({ code, month });
  }
  const bars = new Map<string, Array<{ date: string; high: number; low: number }>>();
  for (let i = 0; i < tasks.length; i += 30) {
    const chunk = tasks.slice(i, i + 30);
    await Promise.all(
      chunk.map(async (t) => {
        try {
          const data = (await fetchJson(STOCK_DAY_URL(t.month, t.code), 12000)) as {
            stat?: string;
            data?: string[][];
          };
          if (data.stat !== "OK" || !data.data) return;
          const list = bars.get(t.code) ?? [];
          for (const r of data.data) {
            const iso = r[0] ? rocSlashToIso(r[0]) : "";
            const high = parseNum(r[4]);
            const low = parseNum(r[5]);
            if (!iso || high == null || low == null) continue;
            list.push({ date: iso, high, low });
          }
          bars.set(t.code, list);
        } catch {
          // one missing month just shortens that stock's range
        }
      }),
    );
  }
  const highs: z.infer<typeof yearRowOut>[] = [];
  const lows: z.infer<typeof yearRowOut>[] = [];
  for (const code of codes) {
    const cand = candidates.get(code);
    const list = (bars.get(code) ?? []).filter((b) => b.date < latestIso);
    if (!cand || list.length < 100) continue;
    const yearHigh = Math.max(...list.map((b) => b.high));
    const yearLow = Math.min(...list.map((b) => b.low));
    const row = {
      code,
      name: cand.name,
      close: cand.close,
      yearHigh,
      yearLow,
      sessions: list.length,
    };
    if (cand.close >= yearHigh) highs.push(row);
    if (cand.close <= yearLow) lows.push(row);
  }
  highs.sort(
    (a, b) => b.close / (b.yearHigh ?? 1) - a.close / (a.yearHigh ?? 1),
  );
  lows.sort((a, b) => a.close / (a.yearLow ?? 1) - b.close / (b.yearLow ?? 1));
  const result: YearBoards = {
    ok: true,
    message: "一年新高／新低已比對",
    tradeDate: latestIso,
    coverage: codes.length,
    highs: highs.slice(0, 12),
    lows: lows.slice(0, 12),
  };
  yearCache = { key: latestIso, at: Date.now(), data: result };
  return result;
}

// ---------------------------------------------------------------------------
// ETF basics (TWSE OpenAPI t187ap47_L 上市 ETF 基本資料） — units
// outstanding per fund, shared by the ETF page and the ETF
// browser's long/short lists. Scale
// is estimated as units × latest close and labeled as an estimate.
// NOTE: TWSE BWIBBU_ALL （殖利率彙總） covers individual stocks only —
// verified 2026-11-28: 1,088 rows, zero 00-prefixed codes — so it
// cannot supply ETF dividend yields, and no other official aggregate
// ETF yield / NAV feed was reachable; the pages state that gap
// instead of substituting another metric.
// ---------------------------------------------------------------------------

const ETF_BASICS_URL =
  "https://openapi.twse.com.tw/v1/opendata/t187ap47_L";
let etfBasicsCache: {
  at: number;
  tradeDate: string;
  map: Map<string, number>;
} | null = null;

async function fetchEtfBasics(): Promise<{
  tradeDate: string;
  map: Map<string, number>;
}> {
  if (etfBasicsCache && Date.now() - etfBasicsCache.at < 6 * 60 * 60 * 1000) {
    return etfBasicsCache;
  }
  const rows = (await fetchJson(ETF_BASICS_URL, 25000)) as Array<
    Record<string, string>
  >;
  const map = new Map<string, number>();
  for (const r of rows) {
    const code = (r["基金代號"] ?? "").trim();
    const units = parseNum(r["發行單位數/轉換數"]);
    if (code && units != null) map.set(code, units);
  }
  const first = rows[0];
  const tradeDate = first?.["出表日期"] ? rocToIso(first["出表日期"]) : "";
  etfBasicsCache = { at: Date.now(), tradeDate, map };
  return etfBasicsCache;
}

// ---------------------------------------------------------------------------
// ETF browser lists — computed from the history + institutional data above.
// Long-term: listed ETFs ranked by 20-day average trade value
// (liquidity), with estimated scale (units outstanding × close,
// t187ap47_L), ~60-session return and max drawdown over the fetched
// window. Short-term screen: the published conditions （外資＋投信連買
// ≥ 3 日、站上月線與季線、近 20 日平均成交金額 ≥ 5,000 萬、股價 ≥ 10
// 元） applied for real.
// ---------------------------------------------------------------------------

const beginnerResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  longEtfs: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      close: z.number(),
      changePct: z.number(),
      avgValueYi: z.number(),
      scaleYi: z.number().nullable(),
      retPct: z.number(),
      retSessions: z.number(),
      maxDrawdownPct: z.number(),
    }),
  ),
  shortPicks: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      market: z.enum(["listed", "otc"]),
      close: z.number(),
      changePct: z.number(),
      streak: z.number(),
      avgValueYi: z.number(),
      ma20: z.number(),
      ma60: z.number(),
    }),
  ),
});
type BeginnerLists = z.infer<typeof beginnerResponse>;

async function computeBeginnerLists(ctx: Ctx): Promise<BeginnerLists> {
  const market = await loadMarket(ctx);
  if (!market) {
    return {
      ok: false,
      message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
      tradeDate: "",
      longEtfs: [],
      shortPicks: [],
    };
  }
  const latestIso = market.tradeDate;
  const sessions = await buildHistory(latestIso);
  const aligned = alignSeries(sessions);
  const etfBasics = await fetchEtfBasics().catch(() => null);
  const latestIdx = sessions.length - 1;

  const longEtfs: BeginnerLists["longEtfs"] = [];
  for (const s of aligned.values()) {
    if (s.market !== "listed" || !s.code.startsWith("00")) continue;
    const atPt = s.pts[latestIdx];
    if (!atPt) continue;
    const pts = s.pts.filter((p): p is HistStock => p != null);
    if (pts.length < 40) continue;
    const last20 = pts.slice(-20);
    const avgValue = last20.reduce((sum, p) => sum + p.value, 0) / last20.length;
    const backIdx = Math.max(0, pts.length - 61);
    const base = pts[backIdx];
    if (!base || base.close <= 0) continue;
    let peak = pts[0]?.close ?? 0;
    let maxDd = 0;
    for (const p of pts) {
      if (p.close > peak) peak = p.close;
      if (peak > 0) maxDd = Math.min(maxDd, ((p.close - peak) / peak) * 100);
    }
    longEtfs.push({
      code: s.code,
      name: s.name,
      close: atPt.close,
      changePct: atPt.changePct,
      avgValueYi: Math.round((avgValue / 1e8) * 100) / 100,
      scaleYi: (() => {
        const units = etfBasics?.map.get(s.code);
        return units != null
          ? Math.round(((units * atPt.close) / 1e8) * 100) / 100
          : null;
      })(),
      retPct: Math.round(((atPt.close / base.close) - 1) * 10000) / 100,
      retSessions: pts.length - 1 - backIdx,
      maxDrawdownPct: Math.round(maxDd * 100) / 100,
    });
  }
  longEtfs.sort((a, b) => b.avgValueYi - a.avgValueYi);

  const inst = await computeInstData(latestIso);
  const shortPicks: BeginnerLists["shortPicks"] = [];
  for (const row of inst.all) {
    if (row.streakBuy < 3) continue;
    const s = aligned.get(`${row.market}:${row.code}`);
    if (!s) continue;
    const atPt = s.pts[latestIdx];
    if (!atPt || atPt.close < 10) continue;
    const pts = s.pts.filter((p): p is HistStock => p != null);
    if (pts.length < 61) continue;
    const last20 = pts.slice(-20);
    const avgValue = last20.reduce((sum, p) => sum + p.value, 0) / last20.length;
    if (avgValue < 5e7) continue;
    const ma20 = last20.reduce((sum, p) => sum + p.close, 0) / 20;
    const ma60 = pts.slice(-60).reduce((sum, p) => sum + p.close, 0) / 60;
    if (!(atPt.close > ma20 && atPt.close > ma60)) continue;
    shortPicks.push({
      code: row.code,
      name: row.name,
      market: row.market,
      close: atPt.close,
      changePct: atPt.changePct,
      streak: row.streakBuy,
      avgValueYi: Math.round((avgValue / 1e8) * 100) / 100,
      ma20: Math.round(ma20 * 100) / 100,
      ma60: Math.round(ma60 * 100) / 100,
    });
  }
  shortPicks.sort((a, b) => b.streak - a.streak || b.avgValueYi - a.avgValueYi);

  const latest = sessions[latestIdx];
  return {
    ok: true,
    message: "ETF 名單已計算",
    tradeDate: latest?.date ?? latestIso,
    longEtfs: longEtfs.slice(0, 10),
    shortPicks: shortPicks.slice(0, 15),
  };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

const recordDayResponse = z.object({ ok: z.literal(true), dayId: z.number() });
const recordImprovedMantraResponse = z.object({
  ok: z.literal(true),
  id: z.number(),
});
const deleteDayResponse = z.object({ ok: z.literal(true) });
const resetPortfolioResponse = z.object({ ok: z.literal(true) });
const refreshQuoteResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  quote: quoteOut.nullable(),
});
const refreshMarketResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  market: marketOut.nullable(),
});
const warmStepOut = z.object({
  key: z.string(),
  label: z.string(),
  ok: z.boolean(),
  message: z.string(),
  ms: z.number(),
});
const warmMarketResponse = z.object({
  ok: z.boolean(),
  marketTradeDate: z.string(),
  warmedAt: z.string(),
  steps: z.array(warmStepOut),
});
const dataStatusResponse = z.object({
  quote: z.object({
    fetchedAt: z.string().nullable(),
    tradeDate: z.string().nullable(),
  }),
  market: z.object({
    fetchedAt: z.string().nullable(),
    tradeDate: z.string().nullable(),
  }),
  calendar: z.object({ updatedAt: z.string().nullable() }),
  intl: z.object({ fetchedAt: z.string().nullable() }),
});
const portfolioTradeResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  cash: z.number(),
  trade: portfolioTradeOut.nullable(),
});
const openingHoldingsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  cash: z.number(),
  trades: z.array(portfolioTradeOut),
});
const recordPredictionResponse = z.object({
  ok: z.literal(true),
  id: z.number(),
});
const lockPredictionResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  targetDate: z.string(),
  graded: z.number(),
  locked: z.boolean(),
});
const seedResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
});

const portfolioTradeRequest = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  // The mantra ledger trades the whole watchlist since 2026-12-10
  // (user decision); the sim accounts stay on the 21 in
  // STOCK_SYMBOLS / TRADABLE_SYMBOLS.
  symbol: z.enum(WATCHLIST_SYMBOLS),
  side: z.enum(["buy", "sell"]),
  price: z.number().positive(),
  shares: z.number().int().positive().max(10000000).optional(),
  mantra: z.string().max(8).default(""),
  note: z.string().max(1000).nullable().optional(),
});

// ---------------------------------------------------------------------------
// 專注模式 (focus mode) — one of the 32 watchlist stocks tracked in
// depth: daily bars / K-line, the same five technical indicators the
// method-3 model votes with, institutional net buy/sell, margin
// balance, the per-stock model probability, that stock's MOPS
// announcements and calendar events, plus a user-set target price
// stored per symbol (focus_state / focus_targets). Everything is
// fetched live from the same public sources as the rest of the
// dashboard; nothing here touches the simulation ledger, the
// prediction locks, the daily records or the mantra stats.
// ---------------------------------------------------------------------------

const focusBarOut = z.object({
  date: z.string(),
  open: z.number().nullable(),
  high: z.number().nullable(),
  low: z.number().nullable(),
  close: z.number(),
  changePct: z.number().nullable(),
  volumeLots: z.number().nullable(),
  ma5: z.number().nullable(),
  ma10: z.number().nullable(),
  ma20: z.number().nullable(),
  ma60: z.number().nullable(),
  // Per-bar technical-indicator series for the chart's KD / MACD /
  // RSI sub-panels (same computeIndicatorSeries factory as the
  // method-3 votes; null until the series has enough warmup bars).
  k: z.number().nullable(),
  d: z.number().nullable(),
  rsi: z.number().nullable(),
  dif: z.number().nullable(),
  dea: z.number().nullable(),
  hist: z.number().nullable(),
});

const focusDetailResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  isRealHolding: z.boolean(),
  quote: quoteOut.nullable(),
  bars: z.array(focusBarOut),
  // True when the historical bars carry real OHLC (listed stocks,
  // TWSE STOCK_DAY). The three OTC bond ETFs have no working public
  // per-stock OHLC endpoint, so their bars are closes only and the
  // page draws a close line instead of candles — stated on the page.
  ohlc: z.boolean(),
  historyNote: z.string(),
  indicators: z
    .object({
      asOf: z.string(),
      k: z.number(),
      d: z.number(),
      rsi: z.number(),
      dif: z.number(),
      dea: z.number(),
      hist: z.number(),
      ma5: z.number(),
      ma20: z.number(),
      ma60: z.number().nullable(),
      bbUpper: z.number(),
      bbLower: z.number(),
      pctB: z.number(),
      // Method-8 （布林帶均值回歸） cross state for this stock at the
      // latest close: "down" = crossed below the lower band
      // (oversold → 偏漲）, "up" = crossed above the upper band
      // (overbought → 偏跌）, "none" = no cross. Same 20-day / 2σ
      // rule as the bbands sim account and the method-8 index track.
      bbCross: z.enum(["down", "up", "none"]),
      votes: z.array(
        z.object({
          name: z.string(),
          value: z.string(),
          signal: z.enum(["up", "down", "flat"]),
        }),
      ),
    })
    .nullable(),
  inst: z
    .object({
      daysUsed: z.number(),
      rows: z.array(
        z.object({ date: z.string(), netLots: z.number().nullable() }),
      ),
      streakBuy: z.number(),
      streakSell: z.number(),
      totalNetLots: z.number(),
    })
    .nullable(),
  margin: z
    .object({
      date: z.string(),
      todayLots: z.number(),
      deltaLots: z.number(),
    })
    .nullable(),
  model: z
    .object({
      probability: z.number(),
      streakUp: z.number(),
      streakDown: z.number(),
      sessionsUsed: z.number(),
    })
    .nullable(),
  news: z.array(
    z.object({ date: z.string(), time: z.string(), subject: z.string() }),
  ),
  events: z.array(calendarEventOut),
  targetPrice: z.number().nullable(),
  // 支撐壓力 (added 2026-12-11): nearest clustered swing levels
  // from scanSrVol (engine.ts) over this stock's own bars — the
  // last 120 sessions' swing highs/lows clustered by price
  // (1.5% tolerance, >= 2 pivots = clustered level, nearest
  // single-touch cluster as fallback). Distances are signed %
  // vs the reference price: the live MIS quote when one exists,
  // otherwise the latest completed close (reference field says
  // which). Null when the history is too short to cluster.
  supportResistance: z
    .object({
      basisDate: z.string(),
      reference: z.number(),
      referenceLabel: z.string(),
      ohlc: z.boolean(),
      support: srLevelOut.nullable(),
      resistance: srLevelOut.nullable(),
    })
    .nullable(),
});

type FocusDetail = z.infer<typeof focusDetailResponse>;

const focusStateResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  targetPrice: z.number().nullable(),
});

// --- 股息入帳紀錄 (real dividend receipts) ---------------------------
// One row per distribution notice the user hands over; amounts are
// transcribed verbatim from the notice, never derived from holdings
// or calendar forecasts.
const dividendBreakdownItem = z.object({
  code: z.string(),
  label: z.string(),
  amount: z.number(),
});

const dividendRecordOut = z.object({
  id: z.number(),
  symbol: z.string(),
  account: z.string(),
  name: z.string(),
  currency: z.string(),
  exDate: z.string(),
  payDate: z.string(),
  units: z.number(),
  perUnit: z.number(),
  grossAmount: z.number(),
  taxWithheld: z.number(),
  nhiPremium: z.number(),
  unclaimed: z.number(),
  fee: z.number(),
  netAmount: z.number(),
  paymentMethod: z.string(),
  bankAccount: z.string(),
  breakdown: z.array(dividendBreakdownItem),
  source: z.string(),
  note: z.string().nullable(),
});

const dividendRecordsResponse = z.object({
  records: z.array(dividendRecordOut),
  // Combined across ALL broker accounts — the user's rule is that
  // dividend totals always sum both accounts together.
  totalNet: z.number(),
  totalGross: z.number(),
  // Per-account subtotals (records stay listed per account; only
  // the headline totals combine). account "" = the notice did not
  // name a broker account.
  byAccount: z.array(
    z.object({
      account: z.string(),
      count: z.number(),
      totalNet: z.number(),
      totalGross: z.number(),
    }),
  ),
});

const dividendWriteResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
});

type DividendRow = typeof schema.dividendRecords.$inferSelect;

function brokerAccountLabel(account: string): string {
  switch (account) {
    case "主要帳戶":
      return "帳號一";
    case "第二帳戶":
      return "帳號二";
    default:
      return account;
  }
}

function dividendRowOut(r: DividendRow): z.infer<typeof dividendRecordOut> {
  let breakdown: Array<{ code: string; label: string; amount: number }> = [];
  try {
    const parsed: unknown = JSON.parse(r.breakdown);
    if (Array.isArray(parsed)) {
      breakdown = parsed
        .filter(
          (b): b is { code: unknown; label: unknown; amount: unknown } =>
            typeof b === "object" && b !== null,
        )
        .map((b) => ({
          code: String(b.code ?? ""),
          label: String(b.label ?? ""),
          amount: Number(b.amount ?? 0),
        }))
        .filter((b) => Number.isFinite(b.amount));
    }
  } catch {
    breakdown = [];
  }
  return {
    id: r.id,
    symbol: r.symbol,
    account: brokerAccountLabel(r.account),
    name: r.name,
    currency: r.currency,
    exDate: r.exDate,
    payDate: r.payDate,
    units: r.units,
    perUnit: r.perUnit,
    grossAmount: r.grossAmount,
    taxWithheld: r.taxWithheld,
    nhiPremium: r.nhiPremium,
    unclaimed: r.unclaimed,
    fee: r.fee,
    netAmount: r.netAmount,
    paymentMethod: r.paymentMethod,
    bankAccount: r.bankAccount,
    breakdown,
    source: r.source,
    note: r.note,
  };
}

// Published defaults omit user records.
type DividendSeed = Omit<typeof schema.dividendRecords.$inferInsert, "breakdown"> & {
  breakdown: Array<{ code: string; label: string; amount: number }>;
};
const SEED_DIVIDEND_RECORDS: readonly DividendSeed[] = [];

type FocusBar = {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  changePct: number | null;
  volumeLots: number | null;
  /** Exact traded volume in shares (strategy engine's layer-2
   *  volume models); null where the source carries none. */
  volumeShares?: number | null;
};

// Listed per-stock daily bars from TWSE STOCK_DAY monthly reports
// (~14 months back). Cached per (symbol, latest month) for 30 min.
const focusBarsCache = new Map<
  string,
  { at: number; bars: FocusBar[] }
>();

async function fetchListedFocusBars(
  symbol: string,
  latestIso: string,
): Promise<FocusBar[]> {
  const ym = latestIso.slice(0, 7).replace("-", "");
  const key = `${symbol}:${ym}`;
  const hit = focusBarsCache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.bars;
  const months: string[] = [];
  {
    const d = new Date(`${latestIso}T00:00:00`);
    for (let i = 0; i < 14; i++) {
      months.push(
        `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`,
      );
      d.setMonth(d.getMonth() - 1);
    }
  }
  const byDate = new Map<string, FocusBar>();
  await Promise.all(
    months.map(async (month) => {
      try {
        const data = (await fetchJson(STOCK_DAY_URL(month, symbol), 15000)) as {
          stat?: string;
          data?: string[][];
        };
        if (data.stat !== "OK" || !data.data) return;
        for (const r of data.data) {
          const iso = r[0] ? rocSlashToIso(r[0]) : "";
          const close = parseNum(r[6]);
          if (!iso || close == null || close <= 0) continue;
          const shares = parseNum(r[1]);
          byDate.set(iso, {
            date: iso,
            open: parseNum(r[3]),
            high: parseNum(r[4]),
            low: parseNum(r[5]),
            close,
            changePct: null,
            volumeLots: shares != null ? Math.round(shares / 1000) : null,
            volumeShares: shares,
          });
        }
      } catch {
        // one missing month just shortens the series
      }
    }),
  );
  const bars = [...byDate.values()].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  focusBarsCache.set(key, { at: Date.now(), bars });
  return bars;
}

// Whole-market institutional day maps, cached per market + latest
// session for the focus page (collectInstDays fetches 8 sessions of
// T86 / TPEx 3insti — too heavy to redo on every stock switch).
const focusInstCache = new Map<
  string,
  { at: number; days: InstDay[] }
>();

async function focusInstDays(
  market: "listed" | "otc",
  latestIso: string,
): Promise<InstDay[]> {
  const key = `${market}:${latestIso}`;
  const hit = focusInstCache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.days;
  const days = await collectInstDays(
    latestIso,
    market === "listed" ? fetchT86Day : fetchTpex3InstiDay,
  );
  focusInstCache.set(key, { at: Date.now(), days });
  return days;
}

const focusMarginCache = new Map<
  string,
  { at: number; rows: MarginRow[] }
>();

async function focusMarginRows(latestIso: string): Promise<MarginRow[]> {
  const hit = focusMarginCache.get(latestIso);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.rows;
  const rows = await fetchMarginRows(latestIso);
  focusMarginCache.set(latestIso, { at: Date.now(), rows });
  return rows;
}

async function loadFocusDetail(
  ctx: Ctx,
  symbol: string,
): Promise<FocusDetail> {
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const market: "listed" | "otc" = OTC_SYMBOLS.has(symbol)
    ? "otc"
    : "listed";
  const db = ctx.db<typeof schema>();
  const quotes = await latestQuoteBySymbol(ctx);
  const quote = quotes.get(symbol) ?? null;
  const marketSnap = await loadMarket(ctx);
  const latestIso =
    marketSnap?.tradeDate || quote?.tradeDate || taipeiNowParts().today;

  const targetRows = await db
    .select()
    .from(schema.focusTargets)
    .where(eq(schema.focusTargets.symbol, symbol))
    .limit(1);
  const targetPrice = targetRows[0]?.targetPrice ?? null;

  const base: FocusDetail = {
    ok: false,
    message: "",
    symbol,
    name,
    market,
    isRealHolding: CORE_SAMPLE_SYMBOLS.has(symbol),
    quote,
    bars: [],
    ohlc: market === "listed",
    historyNote: "",
    indicators: null,
    inst: null,
    margin: null,
    model: null,
    news: [],
    events: [],
    targetPrice,
    supportResistance: null,
  };

  // --- Bars ------------------------------------------------------------
  let bars: FocusBar[] = [];
  let sessions: HistSession[] = [];
  try {
    sessions = await buildHistory(latestIso);
  } catch {
    sessions = [];
  }
  if (market === "listed") {
    try {
      bars = await fetchListedFocusBars(symbol, latestIso);
    } catch {
      bars = [];
    }
    base.historyNote =
      "上市個股逐日 OHLC 與成交量：證交所 STOCK_DAY 月報（近 14 個月）";
  }
  if (bars.length === 0 && sessions.length > 0) {
    // OTC (or listed fallback): closes from the full-market daily
    // history — no public per-stock OHLC endpoint for TPEx stocks.
    const aligned = alignSeries(sessions);
    const entry = aligned.get(`${market}:${symbol}`);
    if (entry) {
      entry.pts.forEach((pt, i) => {
        const s = sessions[i];
        if (!pt || !s) return;
        bars.push({
          date: s.date,
          open: null,
          high: null,
          low: null,
          close: pt.close,
          changePct: pt.changePct,
          volumeLots: null,
        });
      });
    }
    base.ohlc = false;
    base.historyNote =
      market === "otc"
        ? "櫃買個股無公開逐日 OHLC 來源，收盤走勢取自櫃買中心每日收盤行情（近 66 個交易日）"
        : "逐日 OHLC 暫時無法取得，改以證交所每日收盤行情的收盤序列顯示";
  }
  // Append today's live bar from the MIS quote when it is newer than
  // the last completed bar.
  const lastBar = bars[bars.length - 1];
  if (
    quote &&
    quote.latest != null &&
    quote.tradeDate &&
    (!lastBar || lastBar.date < quote.tradeDate)
  ) {
    bars.push({
      date: quote.tradeDate,
      open: quote.open,
      high: quote.high,
      low: quote.low,
      close: quote.latest,
      changePct: quote.changePct,
      volumeLots: null,
    });
  }
  // Fill changePct from consecutive closes where missing.
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const prev = bars[i - 1];
    if (!b) continue;
    if (b.changePct == null && prev && prev.close > 0) {
      b.changePct = round2(((b.close - prev.close) / prev.close) * 100);
    }
  }

  // MA overlays + indicators from the bar closes.
  const closes = bars.map((b) => b.close);
  const ma5Arr = smaArray(closes, 5);
  const ma10Arr = smaArray(closes, 10);
  const ma20Arr = smaArray(closes, 20);
  const ma60Arr = smaArray(closes, 60);
  const { sets: barSets } =
    bars.length > 0
      ? computeIndicatorSeries(closes)
      : { sets: [] as Array<IndicatorSet | null> };
  const r3n = (v: number | null | undefined) =>
    v != null && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null;
  base.bars = bars.map((b, i) => {
    const s = barSets[i] ?? null;
    return {
      ...b,
      ma5: ma5Arr[i] != null ? round2(ma5Arr[i] as number) : null,
      ma10: ma10Arr[i] != null ? round2(ma10Arr[i] as number) : null,
      ma20: ma20Arr[i] != null ? round2(ma20Arr[i] as number) : null,
      ma60: ma60Arr[i] != null ? round2(ma60Arr[i] as number) : null,
      k: s ? round2(s.k) : null,
      d: s ? round2(s.d) : null,
      rsi: s ? round2(s.rsi) : null,
      dif: s ? r3n(s.dif) : null,
      dea: s ? r3n(s.dea) : null,
      hist: s ? r3n(s.hist) : null,
    };
  });

  if (bars.length > 0) {
    const { sets } = computeIndicatorSeries(closes);
    for (let i = sets.length - 1; i >= 0; i--) {
      const set = sets[i];
      const bar = bars[i];
      if (!set || !bar) continue;
      let sd = 0;
      for (let j = i - 19; j <= i; j++) {
        const dev = (closes[j] ?? 0) - set.mid;
        sd += dev * dev;
      }
      sd = Math.sqrt(sd / 20);
      const r3 = (n: number) => Math.round(n * 1000) / 1000;
      // Method-8 cross state: previous close vs previous bands.
      let bbCross: "down" | "up" | "none" = "none";
      const prevSet = i > 0 ? sets[i - 1] : undefined;
      const prevClose = i > 0 ? closes[i - 1] : undefined;
      if (prevSet && prevClose != null) {
        let psd = 0;
        for (let j = i - 20; j <= i - 1; j++) {
          const dev = (closes[j] ?? 0) - prevSet.mid;
          psd += dev * dev;
        }
        psd = Math.sqrt(psd / 20);
        const pUp = prevSet.mid + 2 * psd;
        const pLo = prevSet.mid - 2 * psd;
        const cUp = set.mid + 2 * sd;
        const cLo = set.mid - 2 * sd;
        if (prevClose >= pLo && bar.close < cLo) bbCross = "down";
        else if (prevClose <= pUp && bar.close > cUp) bbCross = "up";
      }
      base.indicators = {
        asOf: bar.date,
        k: round2(set.k),
        d: round2(set.d),
        rsi: round2(set.rsi),
        dif: r3(set.dif),
        dea: r3(set.dea),
        hist: r3(set.hist),
        ma5: round2(set.ma5),
        ma20: round2(set.ma20),
        ma60: ma60Arr[i] != null ? round2(ma60Arr[i] as number) : null,
        bbUpper: round2(set.mid + 2 * sd),
        bbLower: round2(set.mid - 2 * sd),
        pctB: round2(set.pctB),
        bbCross,
        votes: techVotes(set),
      };
      break;
    }
  }

  // --- Support / resistance (scanSrVol over this stock's bars) --------
  // Levels rest on COMPLETED bars only: when the live MIS bar for
  // today was appended above it is excluded from the clustering
  // (its date is the quote's trade date and it is the last bar);
  // the live quote itself is the distance reference when present.
  try {
    const lastBarDate = bars[bars.length - 1]?.date ?? null;
    const liveAppended =
      quote != null &&
      quote.latest != null &&
      quote.tradeDate !== "" &&
      lastBarDate === quote.tradeDate &&
      bars.length > 1 &&
      // The appended bar is the only bar carrying the quote date
      // beyond the completed history: completed bars end earlier.
      (bars[bars.length - 2]?.date ?? "") < quote.tradeDate &&
      quote.tradeTime < "13:30";
    const completedBars = liveAppended ? bars.slice(0, -1) : bars;
    if (completedBars.length >= SR_VOL_THRESHOLDS.minBars) {
      const sr = scanSrVol(
        barsFromRows(
          completedBars.map((b) => ({
            date: b.date,
            open: b.open ?? b.close,
            high: b.high ?? b.close,
            low: b.low ?? b.close,
            close: b.close,
            volume: b.volumeShares ?? null,
          })),
        ),
        quote?.latest ?? undefined,
      );
      if (sr.basisDate != null && sr.close != null) {
        const useLive =
          quote?.latest != null && Number.isFinite(quote.latest) && quote.latest > 0;
        base.supportResistance = {
          basisDate: sr.basisDate,
          reference: useLive ? (quote?.latest as number) : sr.close,
          referenceLabel: useLive ? "即時價" : "最新收盤",
          ohlc: sr.hasOhlc,
          support: sr.support,
          resistance: sr.resistance,
        };
      }
    }
  } catch {
    base.supportResistance = null;
  }

  // --- Institutional + margin ------------------------------------------
  try {
    const days = await focusInstDays(market, latestIso);
    if (days.length > 0) {
      const rows = days.map((d) => {
        const e = d.nets.get(symbol);
        return {
          date: d.date,
          netLots: e ? Math.round(e.net / 1000) : null,
        };
      });
      let streakBuy = 0;
      for (const r of rows) {
        if (r.netLots == null || r.netLots <= 0) break;
        streakBuy += 1;
      }
      let streakSell = 0;
      for (const r of rows) {
        if (r.netLots == null || r.netLots >= 0) break;
        streakSell += 1;
      }
      base.inst = {
        daysUsed: days.length,
        rows,
        streakBuy,
        streakSell,
        totalNetLots: rows.reduce((s, r) => s + (r.netLots ?? 0), 0),
      };
    }
  } catch {
    base.inst = null;
  }
  try {
    const rows = await focusMarginRows(latestIso);
    const row = rows.find((r) => r.code === symbol);
    if (row) {
      base.margin = {
        date: latestIso,
        todayLots: row.todayLots,
        deltaLots: row.deltaLots,
      };
    }
  } catch {
    base.margin = null;
  }

  // --- Per-stock model probability (same disclosed model as 排行） ----
  if (sessions.length >= 30) {
    const aligned = alignSeries(sessions);
    const entry = aligned.get(`${market}:${symbol}`);
    if (entry) {
      const pts = entry.pts.filter((p): p is HistStock => p != null);
      if (pts.length >= 21) {
        const st = streakOf(pts);
        base.model = {
          probability: stockProbability(pts),
          streakUp: st.up,
          streakDown: st.down,
          sessionsUsed: sessions.length,
        };
      }
    }
  }

  // --- News (MOPS major announcements for this stock) ------------------
  try {
    const rows = (await fetchJson(MOPS_NEWS_URL, 30000)) as Array<
      Record<string, string>
    >;
    base.news = rows
      .filter((r) => (r["公司代號"] ?? "").trim() === symbol)
      .map((r) => {
        const dateRaw = (r["發言日期"] ?? "").trim();
        const date = /^\d{3}\/\d{2}\/\d{2}$/.test(dateRaw)
          ? rocSlashToIso(dateRaw)
          : /^\d{7}$/.test(dateRaw)
            ? rocToIso(dateRaw)
            : dateRaw;
        return {
          date,
          time: (r["發言時間"] ?? "").trim(),
          subject: ((r["主旨 "] ?? r["主旨"]) ?? "").trim(),
        };
      })
      .filter((i) => i.subject)
      .sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`))
      .slice(0, 8);
  } catch {
    base.news = [];
  }

  // --- Calendar events for this stock -----------------------------------
  try {
    const cal = await loadCalendar(ctx);
    base.events = cal.events.filter((e) => e.symbol === symbol);
  } catch {
    base.events = [];
  }

  base.ok = bars.length > 0 || quote != null;
  base.message = base.ok
    ? "專注資料已更新"
    : "專注資料暫時無法取得，請稍後重新整理。";
  return base;
}

// ---------------------------------------------------------------------------
// Index chart （大盤走勢） — TAIEX daily bars for the Today page's
// broker-style chart: ~16 months of sessions with OHLC (TWSE
// MI_5MINS_HIST via the durable index_history cache), closes and
// listed-market trade value in NT$ 億 (TWSE FMTQIK — the volume
// panel plots 成交金額）, MA5/10/20/60 overlays and per-bar KD /
// RSI / MACD series from the same computeIndicatorSeries factory
// as method 3 and the focus page (KD's RSV is the close-range
// approximation — FMTQIK carries closes only — disclosed on the
// page). Today's in-progress session is appended from the live MIS
// t00 quote, like the focus page. Read-only; nothing is stored
// beyond the index_history cache fill fetchIndexOhlcWindow already
// performs.
// ---------------------------------------------------------------------------

const indexChartBarOut = z.object({
  date: z.string(),
  open: z.number(),
  high: z.number(),
  low: z.number(),
  close: z.number(),
  changePct: z.number().nullable(),
  // Listed-market total trade value that day, NT$ 億 (FMTQIK 成交金額）.
  volumeYi: z.number().nullable(),
  ma5: z.number().nullable(),
  ma10: z.number().nullable(),
  ma20: z.number().nullable(),
  ma60: z.number().nullable(),
  k: z.number().nullable(),
  d: z.number().nullable(),
  rsi: z.number().nullable(),
  dif: z.number().nullable(),
  dea: z.number().nullable(),
  hist: z.number().nullable(),
});

const indexChartResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string().nullable(),
  bars: z.array(indexChartBarOut),
});

type IndexChartOut = z.infer<typeof indexChartResponse>;

async function loadIndexChart(ctx: Ctx): Promise<IndexChartOut> {
  const history = await fetchIndexHistory(16).catch(
    () => [] as IndexDay[],
  );
  if (history.length === 0) {
    return {
      ok: false,
      message: "大盤走勢資料暫時無法取得（證交所 FMTQIK 無回應）。",
      asOf: null,
      bars: [],
    };
  }
  const firstDay = history[0];
  const lastDay = history[history.length - 1];
  if (!firstDay || !lastDay) {
    return { ok: false, message: "大盤走勢資料不足。", asOf: null, bars: [] };
  }
  const ohlcDays = await fetchIndexOhlcWindow(
    ctx,
    firstDay.date,
    lastDay.date,
  ).catch(() => [] as IndexOhlcDay[]);
  const ohlcByDate = new Map(ohlcDays.map((d) => [d.date, d]));

  type RawBar = {
    date: string;
    open: number;
    high: number;
    low: number;
    close: number;
    changePct: number | null;
    volumeYi: number | null;
  };
  const raw: RawBar[] = history.map((d) => {
    const o = ohlcByDate.get(d.date);
    return {
      date: d.date,
      open: o?.open ?? d.close,
      high: o?.high ?? d.close,
      low: o?.low ?? d.close,
      close: d.close,
      changePct: d.changePct,
      volumeYi: d.valueYi,
    };
  });

  // Append today's live bar from the MIS t00 quote when it is newer
  // than the last completed FMTQIK session (same rule as focus).
  try {
    const quotes = await latestQuoteBySymbol(ctx);
    const q = quotes.get("t00");
    const lastRaw = raw[raw.length - 1];
    if (
      q &&
      q.latest != null &&
      q.tradeDate &&
      lastRaw &&
      lastRaw.date < q.tradeDate
    ) {
      raw.push({
        date: q.tradeDate,
        open: q.open ?? q.latest,
        high: q.high ?? q.latest,
        low: q.low ?? q.latest,
        close: q.latest,
        changePct: q.changePct,
        volumeYi: null,
      });
    }
  } catch {
    // The completed-session series stands on its own.
  }

  const closes = raw.map((b) => b.close);
  const ma5Arr = smaArray(closes, 5);
  const ma10Arr = smaArray(closes, 10);
  const ma20Arr = smaArray(closes, 20);
  const ma60Arr = smaArray(closes, 60);
  const { sets } = computeIndicatorSeries(closes);
  const r2n = (v: number | null | undefined) =>
    v != null && Number.isFinite(v) ? round2(v) : null;
  const bars = raw.map((b, i) => {
    const s = sets[i] ?? null;
    return {
      ...b,
      ma5: r2n(ma5Arr[i]),
      ma10: r2n(ma10Arr[i]),
      ma20: r2n(ma20Arr[i]),
      ma60: r2n(ma60Arr[i]),
      k: s ? round2(s.k) : null,
      d: s ? round2(s.d) : null,
      rsi: s ? round2(s.rsi) : null,
      dif: s ? round2(s.dif) : null,
      dea: s ? round2(s.dea) : null,
      hist: s ? round2(s.hist) : null,
    };
  });
  return {
    ok: bars.length > 0,
    message: bars.length > 0 ? "大盤走勢已更新" : "大盤走勢資料不足。",
    asOf: bars[bars.length - 1]?.date ?? null,
    bars,
  };
}

// ---------------------------------------------------------------------------
// Sector rotation （板塊輪動）
//
// One row per TWSE sector index (the 37 類股指數 already shown on the
// Today page). Everything is computed live at open from the same
// public sources as the rest of the dashboard — nothing is stored:
//
//   - 1/5/20-session returns: from the official sector index closes
//     carried by the 66-session full-market history (MI_INDEX by
//     date, 指數 table). Relative strength (RS) = the sector return
//     minus the TAIEX return over the same horizon.
//   - Rotation category (RRG-style quadrants on RS): 強勢 = RS5 ≥ 0
//     and RS20 ≥ 0; 轉強 = RS5 ≥ 0, RS20 < 0; 轉弱 = RS5 < 0,
//     RS20 ≥ 0; 弱勢 = both < 0.
//   - Volume change: the sector's constituent share volume on the
//     latest session vs the average of the prior 5 sessions (%).
//     Constituents come from the official industry classification
//     (TWSE t187ap03_L 產業別 for listed, TPEx mopsfin_t187ap03_O
//     SecuritiesIndustryCode for OTC — the same code table; verified
//     2026-11-29 against known companies, e.g. 2330→24 半導體，
//     2317→31 其他電子， 6505→23 油電燃氣， 1707→22 生技醫療）.
//   - Institutional flow: per-stock foreign + trust net (TWSE T86 /
//     TPEx 3insti, the same nets as the 排行 boards) summed over the
//     sector's constituents — latest session and last-5-session
//     cumulative, in lots.
//   - Money-flow distribution （資金流向分布）: the same reports'
//     three-party split （外資 / 投信 / 自營商 — dealer from T86
//     column 11, TPEx 3insti column 22, both 自行買賣＋避險 totals,
//     verified 2026-11-30 against each payload's own total column)
//     converted to money amounts as net shares × that session's
//     close (NT$ 億）, per sector and for the whole market.
//   - Leader / laggard: the sector's strongest / weakest stock on
//     the latest session by change %, among constituents with at
//     least NT$5M traded value (fallback: all traded constituents).
//
// Composite indices aggregate their primary industries: 電子工業 =
// the eight electronics industries; 化學生技醫療 = 化學＋生技醫療；
// 水泥窯製 = 水泥＋玻璃陶瓷； 塑膠化工 = 塑膠＋化學； 機電 = 電機機械
// ＋電器電纜＋電子工業. OTC industries 32 文化創意 / 33 農業科技
// have no TWSE sector index and are not aggregated.
// ---------------------------------------------------------------------------

const TWSE_COMPANY_URL = "https://openapi.twse.com.tw/v1/opendata/t187ap03_L";
const TPEX_COMPANY_URL = "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O";

// Official industry code -> the matching TWSE sector index name
// (name without the 類指數 suffix). Codes 07/13/19/32/33/34/91 have
// no sector index (07 化學工業 was renumbered 21; 91 = TDRs).
const INDUSTRY_TO_SECTOR: Record<string, string> = {
  "01": "水泥",
  "02": "食品",
  "03": "塑膠",
  "04": "紡織纖維",
  "05": "電機機械",
  "06": "電器電纜",
  "08": "玻璃陶瓷",
  "09": "造紙",
  "10": "鋼鐵",
  "11": "橡膠",
  "12": "汽車",
  "14": "建材營造",
  "15": "航運",
  "16": "觀光餐旅",
  "17": "金融保險",
  "18": "貿易百貨",
  "20": "其他",
  "21": "化學",
  "22": "生技醫療",
  "23": "油電燃氣",
  "24": "半導體",
  "25": "電腦及週邊設備",
  "26": "光電",
  "27": "通信網路",
  "28": "電子零組件",
  "29": "電子通路",
  "30": "資訊服務",
  "31": "其他電子",
  "35": "綠能環保",
  "36": "數位雲端",
  "37": "運動休閒",
  "38": "居家生活",
};

const ELECTRONICS_SECTORS = [
  "半導體",
  "電腦及週邊設備",
  "光電",
  "通信網路",
  "電子零組件",
  "電子通路",
  "資訊服務",
  "其他電子",
];
const COMPOSITE_SECTORS: Record<string, string[]> = {
  電子工業: ELECTRONICS_SECTORS,
  化學生技醫療: ["化學", "生技醫療"],
  水泥窯製: ["水泥", "玻璃陶瓷"],
  塑膠化工: ["塑膠", "化學"],
  機電: ["電機機械", "電器電纜", ...ELECTRONICS_SECTORS],
};

/** All sector-index names a stock belongs to (primary + composites). */
function sectorsOf(primary: string | undefined): string[] {
  if (!primary) return [];
  const out = [primary];
  for (const [composite, parts] of Object.entries(COMPOSITE_SECTORS)) {
    if (parts.includes(primary)) out.push(composite);
  }
  return out;
}

let industryCache: { at: number; map: Map<string, string> } | null = null;

/** code (per market) -> primary sector name, from the official
 *  listed / OTC company basic-data tables. Cached 12 h; a failed
 *  fetch yields an empty map and the aggregates degrade to null. */
async function fetchIndustryMap(): Promise<Map<string, string>> {
  if (industryCache && Date.now() - industryCache.at < 12 * 60 * 60 * 1000) {
    return industryCache.map;
  }
  const map = new Map<string, string>();
  try {
    const rows = (await fetchJson(TWSE_COMPANY_URL, 30000)) as Array<
      Record<string, string>
    >;
    for (const r of rows) {
      const code = (r["公司代號"] ?? "").trim();
      const sector = INDUSTRY_TO_SECTOR[(r["產業別"] ?? "").trim()];
      if (code && sector) map.set(`listed:${code}`, sector);
    }
  } catch {
    // listed industry table unavailable; OTC may still come through
  }
  try {
    const rows = (await fetchJson(TPEX_COMPANY_URL, 30000)) as Array<
      Record<string, string>
    >;
    for (const r of rows) {
      const code = (r.SecuritiesCompanyCode ?? "").trim();
      const sector =
        INDUSTRY_TO_SECTOR[(r.SecuritiesIndustryCode ?? "").trim()];
      if (code && sector) map.set(`otc:${code}`, sector);
    }
  } catch {
    // OTC industry table unavailable
  }
  if (map.size > 0) industryCache = { at: Date.now(), map };
  return map;
}

const sectorStockOut = z.object({
  code: z.string(),
  name: z.string(),
  changePct: z.number(),
});
const sectorRowOut = z.object({
  name: z.string(),
  close: z.number().nullable(),
  chg1d: z.number().nullable(),
  chg5d: z.number().nullable(),
  chg20d: z.number().nullable(),
  // Relative strength vs the TAIEX over 5 / 20 sessions (pp).
  rs5: z.number().nullable(),
  rs20: z.number().nullable(),
  category: z.enum(["strong", "turningUp", "turningDown", "weak", "unknown"]),
  // Latest-session constituent volume vs the prior-5-session average.
  volumeChangePct: z.number().nullable(),
  // Foreign + trust net over the sector's constituents, in lots.
  instLatestLots: z.number().nullable(),
  inst5dLots: z.number().nullable(),
  // 資金流向分布： true for the five composite indices （電子工業 /
  // 化學生技醫療 / 水泥窯製 / 塑膠化工 / 機電） whose constituents are
  // already counted under their primary sectors — the distribution
  // ranking excludes them to avoid double counting.
  composite: z.boolean(),
  // Three-party net amounts in NT$ 億， estimated as net shares ×
  // that session's close (the exchanges publish per-stock share
  // counts, not money amounts). total = foreign + trust + dealer.
  foreignLatestYi: z.number().nullable(),
  trustLatestYi: z.number().nullable(),
  dealerLatestYi: z.number().nullable(),
  totalLatestYi: z.number().nullable(),
  foreign5dYi: z.number().nullable(),
  trust5dYi: z.number().nullable(),
  dealer5dYi: z.number().nullable(),
  total5dYi: z.number().nullable(),
  leader: sectorStockOut.nullable(),
  laggard: sectorStockOut.nullable(),
  stockCount: z.number(),
});
const sectorRotationResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  taiex: z.object({
    chg1d: z.number().nullable(),
    chg5d: z.number().nullable(),
    chg20d: z.number().nullable(),
  }),
  counts: z.object({
    strong: z.number(),
    turningUp: z.number(),
    turningDown: z.number(),
    weak: z.number(),
  }),
  sectors: z.array(sectorRowOut),
  sessionsUsed: z.number(),
  instDaysUsed: z.number(),
  // Whole-market three-party money flow (NT$ 億， same close-price
  // estimate as the per-sector amounts), summed over every stock in
  // the TWSE T86 + TPEx 3insti reports — independent of the sector
  // mapping, so unclassified stocks are included here.
  flow: z.object({
    latestDate: z.string(),
    foreignYi: z.number().nullable(),
    trustYi: z.number().nullable(),
    dealerYi: z.number().nullable(),
    totalYi: z.number().nullable(),
    foreign5dYi: z.number().nullable(),
    trust5dYi: z.number().nullable(),
    dealer5dYi: z.number().nullable(),
    total5dYi: z.number().nullable(),
  }),
});

type SectorRotation = z.infer<typeof sectorRotationResponse>;
type SectorRow = z.infer<typeof sectorRowOut>;

function pctBack(series: Array<number | null>, back: number): number | null {
  const lastIdx = series.length - 1;
  const last = series[lastIdx];
  if (last == null || last <= 0) return null;
  const ref = series[lastIdx - back];
  if (ref == null || ref <= 0) return null;
  return round2(((last - ref) / ref) * 100);
}

let sectorCache: { key: string; at: number; data: SectorRotation } | null =
  null;
let sectorInflight: Promise<SectorRotation> | null = null;

async function computeSectorRotation(ctx: Ctx): Promise<SectorRotation> {
  const empty: SectorRotation = {
    ok: false,
    message: "",
    tradeDate: "",
    taiex: { chg1d: null, chg5d: null, chg20d: null },
    counts: { strong: 0, turningUp: 0, turningDown: 0, weak: 0 },
    sectors: [],
    sessionsUsed: 0,
    instDaysUsed: 0,
    flow: {
      latestDate: "",
      foreignYi: null,
      trustYi: null,
      dealerYi: null,
      totalYi: null,
      foreign5dYi: null,
      trust5dYi: null,
      dealer5dYi: null,
      total5dYi: null,
    },
  };
  const market = await loadMarket(ctx);
  if (!market) {
    return {
      ...empty,
      message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
    };
  }
  if (
    sectorCache &&
    sectorCache.key === market.tradeDate &&
    Date.now() - sectorCache.at < 30 * 60 * 1000
  ) {
    return sectorCache.data;
  }
  if (sectorInflight) return sectorInflight;
  sectorInflight = (async (): Promise<SectorRotation> => {
    try {
      const sessions = await buildHistory(market.tradeDate);
      if (sessions.length < 6) {
        return {
          ...empty,
          tradeDate: market.tradeDate,
          message: "全市場歷史資料不足，板塊輪動暫時無法計算。",
          sessionsUsed: sessions.length,
        };
      }
      const [industry, listedInstDays, otcInstDays] = await Promise.all([
        fetchIndustryMap(),
        focusInstDays("listed", market.tradeDate),
        focusInstDays("otc", market.tradeDate),
      ]);
      const n = sessions.length;
      const lastSession = sessions[n - 1];

      // TAIEX reference returns from the official closes.
      const taiexSeries = sessions.map((s) =>
        s.taiexClose > 0 ? s.taiexClose : null,
      );
      const taiex = {
        chg1d: pctBack(taiexSeries, 1),
        chg5d: pctBack(taiexSeries, 5),
        chg20d: pctBack(taiexSeries, 20),
      };

      // Sector names: the snapshot's 37 類股 (canonical list), in the
      // snapshot's own order as a fallback ordering.
      const names = market.sectors.map((s) => s.name);

      // Per-sector constituent volume by session index + latest
      // session leader / laggard candidates.
      const volBySector = new Map<string, number[]>();
      const latestPool = new Map<
        string,
        Array<{ code: string; name: string; changePct: number; value: number }>
      >();
      sessions.forEach((s, i) => {
        for (const mkt of ["listed", "otc"] as const) {
          for (const [code, st] of s[mkt]) {
            const targets = sectorsOf(industry.get(`${mkt}:${code}`));
            if (targets.length === 0) continue;
            for (const sec of targets) {
              let arr = volBySector.get(sec);
              if (!arr) {
                arr = new Array<number>(n).fill(0);
                volBySector.set(sec, arr);
              }
              arr[i] = (arr[i] ?? 0) + st.volume;
              if (i === n - 1) {
                let pool = latestPool.get(sec);
                if (!pool) {
                  pool = [];
                  latestPool.set(sec, pool);
                }
                pool.push({
                  code,
                  name: st.name,
                  changePct: st.changePct,
                  value: st.value,
                });
              }
            }
          }
        }
      });

      // Per-sector institutional nets (shares), keyed by session
      // date — the listed and OTC day lists are fetched separately
      // and could misalign by index if one source drops a day.
      const instBySector = new Map<string, Map<string, number>>();
      const addInst = (days: InstDay[], mkt: "listed" | "otc") => {
        for (const day of days) {
          for (const [code, info] of day.nets) {
            const targets = sectorsOf(industry.get(`${mkt}:${code}`));
            for (const sec of targets) {
              let byDate = instBySector.get(sec);
              if (!byDate) {
                byDate = new Map<string, number>();
                instBySector.set(sec, byDate);
              }
              byDate.set(day.date, (byDate.get(day.date) ?? 0) + info.net);
            }
          }
        }
      };
      addInst(listedInstDays, "listed");
      addInst(otcInstDays, "otc");
      const instDates = [
        ...new Set([
          ...listedInstDays.map((d) => d.date),
          ...otcInstDays.map((d) => d.date),
        ]),
      ].sort((a, b) => b.localeCompare(a));
      const instDaysUsed = instDates.length;

      // --- 資金流向分布： three-party money flow -------------------
      // Amounts are estimated per stock as net shares × that
      // session's close from the full-market history, in NT$ 億.
      // Sector amounts aggregate over the same sector targets as
      // the share nets above; market totals aggregate over every
      // stock in the two institutional reports, independent of the
      // sector mapping. A stock-day whose close is missing from the
      // history is skipped here (its shares still count in the lots
      // columns above).
      type PartyAmt = { foreign: number; trust: number; dealer: number };
      const zeroAmt = (): PartyAmt => ({ foreign: 0, trust: 0, dealer: 0 });
      const closeOf = new Map<string, number>();
      for (const s of sessions) {
        for (const mkt of ["listed", "otc"] as const) {
          for (const [code, st] of s[mkt]) {
            if (st.close > 0) closeOf.set(`${s.date}|${mkt}:${code}`, st.close);
          }
        }
      }
      const flowBySector = new Map<string, Map<string, PartyAmt>>();
      const marketByKey = new Map<string, PartyAmt>();
      const addFlow = (days: InstDay[], mkt: "listed" | "otc") => {
        for (const day of days) {
          for (const [code, info] of day.nets) {
            const close = closeOf.get(`${day.date}|${mkt}:${code}`);
            if (close == null) continue;
            const f = (info.foreign * close) / 1e8;
            const t = (info.trust * close) / 1e8;
            const d = (info.dealer * close) / 1e8;
            const mk = `${mkt}|${day.date}`;
            let m = marketByKey.get(mk);
            if (!m) {
              m = zeroAmt();
              marketByKey.set(mk, m);
            }
            m.foreign += f;
            m.trust += t;
            m.dealer += d;
            for (const sec of sectorsOf(industry.get(`${mkt}:${code}`))) {
              let byDate = flowBySector.get(sec);
              if (!byDate) {
                byDate = new Map<string, PartyAmt>();
                flowBySector.set(sec, byDate);
              }
              let a = byDate.get(day.date);
              if (!a) {
                a = zeroAmt();
                byDate.set(day.date, a);
              }
              a.foreign += f;
              a.trust += t;
              a.dealer += d;
            }
          }
        }
      };
      addFlow(listedInstDays, "listed");
      addFlow(otcInstDays, "otc");
      // Whole-market totals: each market contributes its own latest
      // session and its own last-5-session window.
      const marketPick = (pick: (a: PartyAmt) => number) => {
        const latestParts: number[] = [];
        const cumParts: number[] = [];
        const per = (days: InstDay[], mkt: "listed" | "otc") => {
          const first = days[0];
          const l = first
            ? marketByKey.get(`${mkt}|${first.date}`)
            : undefined;
          if (l) latestParts.push(pick(l));
          for (const d of days.slice(0, 5)) {
            const a = marketByKey.get(`${mkt}|${d.date}`);
            if (a) cumParts.push(pick(a));
          }
        };
        per(listedInstDays, "listed");
        per(otcInstDays, "otc");
        const sum = (xs: number[]) => xs.reduce((s, v) => s + v, 0);
        return {
          latest: latestParts.length > 0 ? round2(sum(latestParts)) : null,
          cum: cumParts.length > 0 ? round2(sum(cumParts)) : null,
        };
      };
      const mForeign = marketPick((a) => a.foreign);
      const mTrust = marketPick((a) => a.trust);
      const mDealer = marketPick((a) => a.dealer);
      const mTotal = marketPick((a) => a.foreign + a.trust + a.dealer);
      const flow = {
        latestDate: instDates[0] ?? "",
        foreignYi: mForeign.latest,
        trustYi: mTrust.latest,
        dealerYi: mDealer.latest,
        totalYi: mTotal.latest,
        foreign5dYi: mForeign.cum,
        trust5dYi: mTrust.cum,
        dealer5dYi: mDealer.cum,
        total5dYi: mTotal.cum,
      };

      const catRank: Record<SectorRow["category"], number> = {
        strong: 0,
        turningUp: 1,
        turningDown: 2,
        weak: 3,
        unknown: 4,
      };
      const rows: SectorRow[] = names.map((name) => {
        const series = sessions.map((s) => s.sectorCloses.get(name) ?? null);
        const chg1d = pctBack(series, 1);
        const chg5d = pctBack(series, 5);
        const chg20d = pctBack(series, 20);
        const rs5 =
          chg5d != null && taiex.chg5d != null
            ? round2(chg5d - taiex.chg5d)
            : null;
        const rs20 =
          chg20d != null && taiex.chg20d != null
            ? round2(chg20d - taiex.chg20d)
            : null;
        const category: SectorRow["category"] =
          rs5 == null || rs20 == null
            ? "unknown"
            : rs20 >= 0 && rs5 >= 0
              ? "strong"
              : rs20 < 0 && rs5 >= 0
                ? "turningUp"
                : rs20 >= 0 && rs5 < 0
                  ? "turningDown"
                  : "weak";

        const vols = volBySector.get(name);
        let volumeChangePct: number | null = null;
        if (vols && n >= 6) {
          const latest = vols[n - 1] ?? 0;
          const prior = vols.slice(n - 6, n - 1);
          const avg =
            prior.length > 0
              ? prior.reduce((a, b) => a + b, 0) / prior.length
              : 0;
          if (avg > 0) volumeChangePct = round2((latest / avg - 1) * 100);
        }

        const inst = instBySector.get(name);
        const instLatestLots =
          inst && instDates.length > 0
            ? Math.round((inst.get(instDates[0] ?? "") ?? 0) / 1000)
            : null;
        const inst5dLots =
          inst && instDates.length > 0
            ? Math.round(
                instDates
                  .slice(0, 5)
                  .reduce((sum, d) => sum + (inst.get(d) ?? 0), 0) / 1000,
              )
            : null;

        const flowMap = flowBySector.get(name);
        const fLatest =
          flowMap && instDates.length > 0
            ? flowMap.get(instDates[0] ?? "")
            : undefined;
        const f5 = (pick: (a: PartyAmt) => number): number | null =>
          flowMap
            ? round2(
                instDates.slice(0, 5).reduce((s, d) => {
                  const a = flowMap.get(d);
                  return a ? s + pick(a) : s;
                }, 0),
              )
            : null;

        const pool = latestPool.get(name) ?? [];
        const liquid = pool.filter((p) => p.value >= 5_000_000);
        const pick = liquid.length > 0 ? liquid : pool;
        let leader: SectorRow["leader"] = null;
        let laggard: SectorRow["laggard"] = null;
        if (pick.length > 0) {
          const byPct = [...pick].sort((a, b) => b.changePct - a.changePct);
          const top = byPct[0];
          const bot = byPct[byPct.length - 1];
          if (top)
            leader = { code: top.code, name: top.name, changePct: top.changePct };
          if (bot)
            laggard = {
              code: bot.code,
              name: bot.name,
              changePct: bot.changePct,
            };
        }

        return {
          name,
          close: lastSession?.sectorCloses.get(name) ?? null,
          chg1d,
          chg5d,
          chg20d,
          rs5,
          rs20,
          category,
          volumeChangePct,
          instLatestLots,
          inst5dLots,
          composite: name in COMPOSITE_SECTORS,
          foreignLatestYi: fLatest ? round2(fLatest.foreign) : null,
          trustLatestYi: fLatest ? round2(fLatest.trust) : null,
          dealerLatestYi: fLatest ? round2(fLatest.dealer) : null,
          totalLatestYi: fLatest
            ? round2(fLatest.foreign + fLatest.trust + fLatest.dealer)
            : null,
          foreign5dYi: f5((a) => a.foreign),
          trust5dYi: f5((a) => a.trust),
          dealer5dYi: f5((a) => a.dealer),
          total5dYi: f5((a) => a.foreign + a.trust + a.dealer),
          leader,
          laggard,
          stockCount: pool.length,
        };
      });
      rows.sort(
        (a, b) =>
          catRank[a.category] - catRank[b.category] ||
          (b.rs20 ?? -999) - (a.rs20 ?? -999),
      );
      const counts = {
        strong: rows.filter((r) => r.category === "strong").length,
        turningUp: rows.filter((r) => r.category === "turningUp").length,
        turningDown: rows.filter((r) => r.category === "turningDown").length,
        weak: rows.filter((r) => r.category === "weak").length,
      };
      const data: SectorRotation = {
        ok: true,
        message: "板塊輪動已計算",
        tradeDate: market.tradeDate,
        taiex,
        counts,
        sectors: rows,
        sessionsUsed: n,
        instDaysUsed,
        flow,
      };
      sectorCache = { key: market.tradeDate, at: Date.now(), data };
      return data;
    } catch (err) {
      return {
        ...empty,
        tradeDate: market.tradeDate,
        message: `板塊輪動計算失敗：${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      sectorInflight = null;
    }
  })();
  return sectorInflight;
}

// ---------------------------------------------------------------------------
// Layer 3: Factor Pipeline + stock screener （因子選股） — a unified
// factor-analysis flow over the 32-stock watchlist only (16 real
// holdings + 5 picks + 11 watch-only stocks added 2026-12-03), in
// the spirit of zipline-reloaded's Pipeline Engine: every stock is
// turned into the same factor vector, each factor family is
// cross-sectionally standardized (percentile rank across the 32)
// and the composite is
// a weighted mean over the families that are actually available for
// that stock (weights renormalized; the page lists which families
// entered each stock's score). Sources are the ones the dashboard
// already uses — TWSE STOCK_DAY per-stock bars (listed) / the
// 66-session full-market history (OTC closes), the indicator factory
// via computeIndicatorSeries (the SAME implementation as the focus
// page, so RSI / MACD match it exactly), calendar_events
// ex-dividend records with amounts (loadDividendRecords), the MOPS
// announcement feed scored by the same ctx.inference sentiment
// approach as the daily report, and TWSE BWIBBU_ALL for PE / PB /
// yield of individual stocks. Bar series are split-adjusted through
// the trading-rules layer's corporate-actions table (split-only,
// via adjustRowsForActions) so a split never fabricates a return.
// Anything without a real source stays
// null and is shown as —／待接資料： quality (ROE/ROA) and growth
// (EPS/revenue growth) have no financial-statement source and are
// always unavailable; BWIBBU covers individual stocks only, so ETFs
// have no PE/PB; stocks with no recent MOPS announcement have no
// sentiment (never a fabricated 0); stocks with no ex-dividend
// record have no dividend factor. Raw factors are cached in memory
// for 30 minutes keyed by the latest session (the site's usual TTL);
// family scores and the composite are recomputed per request from
// the cached raw factors so page-adjusted weights apply instantly.
// Read-only: writes no stored rows, touches no other feature.
// ---------------------------------------------------------------------------

const BWIBBU_ALL_URL =
  "https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL";

type FactorWeights = {
  value: number;
  quality: number;
  growth: number;
  momentum: number;
  dividend: number;
  sentiment: number;
  risk: number;
};

const DEFAULT_FACTOR_WEIGHTS: FactorWeights = {
  value: 20,
  quality: 15,
  growth: 15,
  momentum: 20,
  dividend: 10,
  sentiment: 10,
  risk: 10,
};

const FACTOR_FAMILY_KEYS = [
  "value",
  "quality",
  "growth",
  "momentum",
  "dividend",
  "sentiment",
  "risk",
] as const;
type FactorFamilyKey = (typeof FACTOR_FAMILY_KEYS)[number];

const factorWeightsIn = z.object({
  value: z.number().min(0).max(100),
  quality: z.number().min(0).max(100),
  growth: z.number().min(0).max(100),
  momentum: z.number().min(0).max(100),
  dividend: z.number().min(0).max(100),
  sentiment: z.number().min(0).max(100),
  risk: z.number().min(0).max(100),
});

const factorRowOut = z.object({
  symbol: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  isRealHolding: z.boolean(),
  dataDate: z.string(),
  close: z.number().nullable(),
  sessions: z.number(),
  mom20: z.number().nullable(),
  mom60: z.number().nullable(),
  mom120: z.number().nullable(),
  atr14: z.number().nullable(),
  atrPct: z.number().nullable(),
  hv20: z.number().nullable(),
  avgVolLots20: z.number().nullable(),
  avgValueYi20: z.number().nullable(),
  rsi14: z.number().nullable(),
  macdDif: z.number().nullable(),
  macdDea: z.number().nullable(),
  macdHist: z.number().nullable(),
  ma20: z.number().nullable(),
  ma60: z.number().nullable(),
  vsMa20Pct: z.number().nullable(),
  vsMa60Pct: z.number().nullable(),
  beta: z.number().nullable(),
  maxDrawdownPct: z.number().nullable(),
  divYield: z.number().nullable(),
  divPayouts1y: z.number().nullable(),
  divAmount1y: z.number().nullable(),
  divCv: z.number().nullable(),
  pe: z.number().nullable(),
  pb: z.number().nullable(),
  bwYield: z.number().nullable(),
  sentimentScore: z.number().nullable(),
  sentimentCount: z.number(),
  sentimentLatestDate: z.string().nullable(),
  familyScores: z.object({
    value: z.number().nullable(),
    quality: z.number().nullable(),
    growth: z.number().nullable(),
    momentum: z.number().nullable(),
    dividend: z.number().nullable(),
    sentiment: z.number().nullable(),
    risk: z.number().nullable(),
  }),
  familiesUsed: z.array(z.string()),
  composite: z.number().nullable(),
  unavailable: z.array(z.string()),
});

const factorScreenerResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOfDate: z.string(),
  bwibbuDate: z.string().nullable(),
  sentimentOk: z.boolean(),
  weightsUsed: factorWeightsIn,
  rows: z.array(factorRowOut),
});

type FactorScreenerOut = z.infer<typeof factorScreenerResponse>;
type FactorRowOut = z.infer<typeof factorRowOut>;

type FactorBar = {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  volumeShares: number | null;
  // Traded value (NT$) when the source carries it (STOCK_DAY 成交金額
  // / TPEx 成交金額）; otherwise estimated as close × shares.
  value: number | null;
};

type RawFactorRow = Omit<
  FactorRowOut,
  "familyScores" | "familiesUsed" | "composite" | "unavailable"
> & {
  // Scoring-only inputs kept off the wire shape: PE/PB enter the
  // value percentile only when positive (a negative PE is a loss,
  // not a bargain); stability enters via -CV.
  peForScore: number | null;
  pbForScore: number | null;
};

type FactorBundle = {
  asOfDate: string;
  bwibbuDate: string | null;
  sentimentOk: boolean;
  rows: RawFactorRow[];
};

const factorBarsCache = new Map<
  string,
  { at: number; bars: FactorBar[] }
>();

async function fetchFactorListedBars(
  symbol: string,
  latestIso: string,
): Promise<FactorBar[]> {
  const ym = latestIso.slice(0, 7).replace("-", "");
  const key = `${symbol}:${ym}`;
  const hit = factorBarsCache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.bars;
  const months: string[] = [];
  {
    const d = new Date(`${latestIso}T00:00:00`);
    for (let i = 0; i < 7; i++) {
      months.push(
        `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`,
      );
      d.setMonth(d.getMonth() - 1);
    }
  }
  const byDate = new Map<string, FactorBar>();
  const fetchMonth = async (month: string): Promise<boolean> => {
    try {
      const data = (await fetchJson(STOCK_DAY_URL(month, symbol), 15000)) as {
        stat?: string;
        data?: string[][];
      };
      if (data.stat !== "OK" || !data.data) return false;
      for (const r of data.data) {
        const iso = r[0] ? rocSlashToIso(r[0]) : "";
        const close = parseNum(r[6]);
        if (!iso || close == null || close <= 0) continue;
        byDate.set(iso, {
          date: iso,
          open: parseNum(r[3]),
          high: parseNum(r[4]),
          low: parseNum(r[5]),
          close,
          volumeShares: parseNum(r[1]),
          value: parseNum(r[2]),
        });
      }
      return true;
    } catch {
      return false;
    }
  };
  const results = await Promise.all(months.map(fetchMonth));
  // One retry for any month that failed (TWSE drops months under
  // load; a missing month silently shortens the series and shifts
  // the 120-day base).
  const failed = months.filter((_, i) => !results[i]);
  if (failed.length > 0) {
    await Promise.all(failed.map(fetchMonth));
  }
  const bars = [...byDate.values()].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  // Only cache a substantially complete pull (~7 months ≈ 140
  // sessions); a short series stays uncached so the next open
  // retries the missing months instead of serving thin data.
  if (bars.length >= 120) {
    factorBarsCache.set(key, { at: Date.now(), bars });
  }
  return bars;
}

let bwibbuCache: {
  at: number;
  date: string | null;
  byCode: Map<string, { pe: number | null; pb: number | null; yield: number | null }>;
} | null = null;

async function fetchBwibbu(): Promise<{
  date: string | null;
  byCode: Map<string, { pe: number | null; pb: number | null; yield: number | null }>;
}> {
  if (bwibbuCache && Date.now() - bwibbuCache.at < 30 * 60 * 1000) {
    return bwibbuCache;
  }
  const empty = new Map<
    string,
    { pe: number | null; pb: number | null; yield: number | null }
  >();
  try {
    const rows = (await fetchJson(BWIBBU_ALL_URL, 30000)) as Array<
      Record<string, string>
    >;
    const byCode = new Map<
      string,
      { pe: number | null; pb: number | null; yield: number | null }
    >();
    let date: string | null = null;
    for (const r of rows) {
      const code = (r["Code"] ?? "").trim();
      if (!code) continue;
      if (!date && r["Date"]) {
        const iso = rocToIso(r["Date"].trim());
        if (iso) date = iso;
      }
      byCode.set(code, {
        pe: parseNum(r["PEratio"]),
        pb: parseNum(r["PBratio"]),
        yield: parseNum(r["DividendYield"]),
      });
    }
    bwibbuCache = { at: Date.now(), date, byCode };
    return bwibbuCache;
  } catch {
    // BWIBBU unreachable this run: value factors stay 待接資料.
    return { date: null, byCode: empty };
  }
}

const factorSentimentSchema = z.object({
  scores: z.array(
    z.object({
      index: z.number(),
      score: z.number().min(-100).max(100),
    }),
  ),
});

/** MOPS announcement sentiment for the 32 watchlist stocks — the
 *  daily report's pipeline (t187ap04_L feed + one ctx.inference
 *  scoring pass, -100..+100) widened from the research universe to all 21.
 *  "Recent" = the feed's announcements dated within 45 days before
 *  the latest session; at most the 3 newest per stock are scored and
 *  averaged. A stock with no recent announcement gets NO entry —
 *  sentiment unavailable, never a fabricated 0. */
async function scoreFactorSentiment(
  ctx: Ctx,
  asOf: string,
): Promise<{
  ok: boolean;
  bySymbol: Map<string, { score: number; count: number; latestDate: string }>;
}> {
  const bySymbol = new Map<
    string,
    { score: number; count: number; latestDate: string }
  >();
  let rows: Array<Record<string, string>>;
  try {
    rows = (await fetchJson(MOPS_NEWS_URL, 30000)) as Array<
      Record<string, string>
    >;
  } catch {
    return { ok: false, bySymbol };
  }
  const cutoff = shiftIso(asOf, -45);
  type Item = { symbol: string; date: string; subject: string };
  const perSymbol = new Map<string, Item[]>();
  for (const r of rows) {
    const code = (r["公司代號"] ?? "").trim();
    if (!NAME_BY_SYMBOL.has(code)) continue;
    const dateRaw = (r["發言日期"] ?? "").trim();
    const date = /^\d{3}\/\d{2}\/\d{2}$/.test(dateRaw)
      ? rocSlashToIso(dateRaw)
      : /^\d{7}$/.test(dateRaw)
        ? rocToIso(dateRaw)
        : dateRaw;
    const subject = ((r["主旨 "] ?? r["主旨"]) ?? "").trim();
    if (!subject || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (date > asOf || date < cutoff) continue;
    const list = perSymbol.get(code) ?? [];
    list.push({ symbol: code, date, subject });
    perSymbol.set(code, list);
  }
  const items: Item[] = [];
  for (const list of perSymbol.values()) {
    list.sort((a, b) => b.date.localeCompare(a.date));
    items.push(...list.slice(0, 3));
  }
  if (items.length === 0) return { ok: true, bySymbol };
  try {
    const prompt = `你是台股公告情緒分析師。請逐條評斷下列公開資訊觀測站重大訊息對該公司股價的情緒分數（-100 最負面到 +100 最正面，例行公告、無實質影響者給接近 0 的分數）。只能依公告主旨本身判斷，不得編造公告未提及的資訊，不得給買賣建議。index 對應下方編號。\n\n${items
      .map((it, i) => `${i}. [${it.symbol} ${NAME_BY_SYMBOL.get(it.symbol) ?? ""}] ${it.subject}（${it.date}）`)
      .join("\n")}`;
    const result = await ctx.inference.complete(prompt, {
      schema: factorSentimentSchema,
      timeout_secs: 30,
    });
    const sums = new Map<string, { sum: number; count: number; latest: string }>();
    for (const s of result.scores) {
      const it = items[s.index];
      if (!it) continue;
      const cur = sums.get(it.symbol) ?? { sum: 0, count: 0, latest: it.date };
      cur.sum += s.score;
      cur.count += 1;
      if (it.date > cur.latest) cur.latest = it.date;
      sums.set(it.symbol, cur);
    }
    for (const [symbol, v] of sums) {
      bySymbol.set(symbol, {
        score: Math.round((v.sum / v.count) * 10) / 10,
        count: v.count,
        latestDate: v.latest,
      });
    }
    return { ok: true, bySymbol };
  } catch {
    // AI unavailable: sentiment stays unavailable for every stock
    // this run — never a heuristic stand-in.
    return { ok: false, bySymbol: new Map() };
  }
}

/** Wilder ATR(14) over the bars that carry real OHLC (listed only);
 *  null when fewer than 14 true ranges exist. */
function atr14Of(bars: FactorBar[]): number | null {
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    const prev = bars[i - 1];
    if (!b || !prev) continue;
    if (b.high == null || b.low == null) continue;
    trs.push(
      Math.max(
        b.high - b.low,
        Math.abs(b.high - prev.close),
        Math.abs(b.low - prev.close),
      ),
    );
  }
  if (trs.length < 14) return null;
  let atr = 0;
  for (let i = 0; i < 14; i++) atr += trs[i] ?? 0;
  atr /= 14;
  for (let i = 14; i < trs.length; i++) {
    atr = (atr * 13 + (trs[i] ?? 0)) / 14;
  }
  return atr;
}

/** Annualized 20-session historical volatility (%): population SD
 *  of the last 20 daily log returns × √252. */
function hv20Of(closes: number[]): number | null {
  if (closes.length < 21) return null;
  const rets: number[] = [];
  for (let i = closes.length - 20; i < closes.length; i++) {
    const cur = closes[i] ?? 0;
    const prev = closes[i - 1] ?? 0;
    if (cur > 0 && prev > 0) rets.push(Math.log(cur / prev));
  }
  if (rets.length < 20) return null;
  const mean = rets.reduce((s, v) => s + v, 0) / rets.length;
  const variance =
    rets.reduce((s, v) => s + (v - mean) * (v - mean), 0) / rets.length;
  return Math.sqrt(variance) * Math.sqrt(252) * 100;
}

let factorCache: { key: string; at: number; data: FactorBundle } | null =
  null;
let factorInflight: Promise<FactorBundle> | null = null;
// Partial-input caches so a cold first computation that has to be
// retried converges instead of refetching everything.
const factorOtcCache = new Map<
  string,
  { at: number; bySymbol: Map<string, FactorBar[]> }
>();
let factorOtcPartial: {
  key: string;
  byDate: Map<string, Map<string, FactorBar>>;
} | null = null;
let factorIndexCache: { at: number; days: IndexDay[] } | null = null;

async function computeFactorBundle(ctx: Ctx): Promise<FactorBundle> {
  const quotes = await latestQuoteBySymbol(ctx);
  const marketSnap = await loadMarket(ctx);
  let latestIso = marketSnap?.tradeDate ?? "";
  for (const q of quotes.values()) {
    if (q.tradeDate && q.tradeDate > latestIso) latestIso = q.tradeDate;
  }
  if (!latestIso) latestIso = taipeiNowParts().today;

  if (
    factorCache &&
    factorCache.key === latestIso &&
    Date.now() - factorCache.at < 30 * 60 * 1000
  ) {
    return factorCache.data;
  }
  if (factorInflight) return factorInflight;
  factorInflight = (async (): Promise<FactorBundle> => {
    try {
      // All inputs load concurrently: TPEx daily tables for the 3
      // OTC bond ETFs (closes + volume + value only — TPEx publishes
      // no per-stock OHLC, so their ATR stays unavailable), TAIEX
      // closes (beta), BWIBBU (value), MOPS sentiment, and the 18
      // listed stocks' STOCK_DAY bars in parallel groups.
      const otcBarsPromise = (async (): Promise<Map<string, FactorBar[]>> => {
        const cached = factorOtcCache.get(latestIso);
        if (cached && Date.now() - cached.at < 30 * 60 * 1000) {
          return cached.bySymbol;
        }
        // Preferred source: the shared 66-session full-market
        // history (same TPEx daily tables, already parsed) when it
        // is warm or completes quickly. Its inflight promise keeps
        // warming in the background for later calls either way.
        const hist = await Promise.race([
          buildHistory(latestIso).catch(() => null),
          new Promise<null>((resolve) =>
            setTimeout(() => resolve(null), 20000),
          ),
        ]);
        if (hist && hist.length > 0) {
          const aligned = alignSeries(hist);
          const fromHist = new Map<string, FactorBar[]>();
          let complete = true;
          for (const s of ALL_STOCKS) {
            if (!OTC_SYMBOLS.has(s.symbol)) continue;
            const list: FactorBar[] = [];
            const entry = aligned.get(`otc:${s.symbol}`);
            if (entry) {
              entry.pts.forEach((pt, i) => {
                const sess = hist[i];
                if (!pt || !sess) return;
                list.push({
                  date: sess.date,
                  open: null,
                  high: null,
                  low: null,
                  close: pt.close,
                  volumeShares: pt.volume,
                  value: pt.value,
                });
              });
            }
            if (list.length < 40) complete = false;
            fromHist.set(s.symbol, list);
          }
          if (complete) {
            factorOtcCache.set(latestIso, {
              at: Date.now(),
              bySymbol: fromHist,
            });
            return fromHist;
          }
        }
        // Fallback: scan the TPEx daily tables directly, resuming
        // from the partial progress of earlier attempts (kept in
        // factorOtcPartial) so repeated opens converge on the full
        // 66 sessions even when the endpoint is slow.
        if (!factorOtcPartial || factorOtcPartial.key !== latestIso) {
          factorOtcPartial = { key: latestIso, byDate: new Map() };
          for (const s of ALL_STOCKS) {
            if (OTC_SYMBOLS.has(s.symbol)) {
              factorOtcPartial.byDate.set(s.symbol, new Map());
            }
          }
        }
        const partial = factorOtcPartial;
        const collectedDates = (): number => {
          const first = partial.byDate.values().next().value;
          return first ? first.size : 0;
        };
        const cursor = new Date(`${latestIso}T00:00:00`);
        const startedAt = Date.now();
        let scanned = 0;
        // Overall 45s budget: the TPEx web endpoint can hang until
        // its per-fetch timeout; a partial series (fewer sessions,
        // some factors honestly unavailable) beats a hung pipeline.
        while (
          collectedDates() < 66 &&
          scanned < 150 &&
          Date.now() - startedAt < 45000
        ) {
          const batch: string[] = [];
          while (batch.length < 8 && scanned < 150) {
            const iso = toIsoLocal(cursor);
            const dow = cursor.getDay();
            cursor.setDate(cursor.getDate() - 1);
            scanned += 1;
            if (dow === 0 || dow === 6) continue;
            batch.push(iso);
          }
          const results = await Promise.all(
            batch.map(async (iso) => {
              const otc = await fetchOtcDay(iso).catch(
                () => new Map<string, HistStock>(),
              );
              return { iso, otc };
            }),
          );
          for (const { iso, otc } of results) {
            for (const [symbol, byDateMap] of partial.byDate) {
              const pt = otc.get(symbol);
              if (!pt || byDateMap.has(iso)) continue;
              byDateMap.set(iso, {
                date: iso,
                open: null,
                high: null,
                low: null,
                close: pt.close,
                volumeShares: pt.volume,
                value: pt.value,
              });
            }
          }
        }
        const bySymbol = new Map<string, FactorBar[]>();
        for (const [symbol, byDateMap] of partial.byDate) {
          bySymbol.set(
            symbol,
            [...byDateMap.values()].sort((a, b) =>
              a.date.localeCompare(b.date),
            ),
          );
        }
        const minLen = Math.min(
          ...[...bySymbol.values()].map((l) => l.length),
          Number.POSITIVE_INFINITY,
        );
        if (minLen >= 40) {
          factorOtcCache.set(latestIso, { at: Date.now(), bySymbol });
          factorOtcPartial = null;
        }
        return bySymbol;
      })();
      const listedBarsPromise = (async (): Promise<Map<string, FactorBar[]>> => {
        const listed = WATCHLIST_STOCKS.filter(
          (s) => !OTC_SYMBOLS.has(s.symbol),
        );
        const bySymbol = new Map<string, FactorBar[]>();
        for (let i = 0; i < listed.length; i += 6) {
          const group = listed.slice(i, i + 6);
          await Promise.all(
            group.map(async (s) => {
              try {
                bySymbol.set(
                  s.symbol,
                  await fetchFactorListedBars(s.symbol, latestIso),
                );
              } catch {
                bySymbol.set(s.symbol, []);
              }
            }),
          );
        }
        return bySymbol;
      })();
      const idxHistoryPromise = (async (): Promise<IndexDay[]> => {
        if (
          factorIndexCache &&
          Date.now() - factorIndexCache.at < 30 * 60 * 1000
        ) {
          return factorIndexCache.days;
        }
        const days = await fetchIndexHistory().catch(() => [] as IndexDay[]);
        if (days.length > 0) factorIndexCache = { at: Date.now(), days };
        return days;
      })();
      const [otcBars, listedBars, idxHistory, bwibbu, sentiment] =
        await Promise.all([
          otcBarsPromise,
          listedBarsPromise,
          idxHistoryPromise,
          fetchBwibbu(),
          scoreFactorSentiment(ctx, latestIso),
        ]);
      const indexCloses = new Map(idxHistory.map((d) => [d.date, d.close]));
      try {
        await ensureCorporateActions(ctx);
      } catch {
        // actions table unavailable: bars stay raw (no worse than
        // the focus page's series)
      }

      const rows: RawFactorRow[] = [];
      for (const stock of WATCHLIST_STOCKS) {
        const symbol = stock.symbol;
        const market: "listed" | "otc" = OTC_SYMBOLS.has(symbol)
          ? "otc"
          : "listed";
        let bars: FactorBar[] =
          market === "listed"
            ? (listedBars.get(symbol) ?? [])
            : (otcBars.get(symbol) ?? []);
        // Append today's live bar from the MIS quote when newer than
        // the last completed bar — the same assembly as the focus
        // page, so RSI / MACD agree with it bar for bar.
        const quote = quotes.get(symbol) ?? null;
        const lastBar = bars[bars.length - 1];
        if (
          quote &&
          quote.latest != null &&
          quote.tradeDate &&
          (!lastBar || lastBar.date < quote.tradeDate)
        ) {
          bars.push({
            date: quote.tradeDate,
            open: quote.open,
            high: quote.high,
            low: quote.low,
            close: quote.latest,
            volumeShares: null,
            value: null,
          });
        }
        // Split adjustment via the trading-rules layer's own
        // corporate-actions table and adjuster (split-only: cash
        // dividends are real price moves for factor purposes, but an
        // unadjusted split would fabricate a −80% "return", e.g.
        // 00662's 1-for-5 split on 2026-11-17). Pre-split volumes
        // scale by the same ratio so liquidity averages stay
        // continuous.
        try {
          const actions = await getCorporateActions(ctx, symbol);
          const splits = actions.filter(
            (a) => a.kind === "split" && a.ratio != null && a.ratio > 0,
          );
          if (splits.length > 0 && bars.length > 0) {
            const asRows: BarRow[] = bars.map((b) => ({
              date: b.date,
              open: b.open ?? b.close,
              high: b.high ?? b.close,
              low: b.low ?? b.close,
              close: b.close,
            }));
            const adjusted = adjustRowsForActions(asRows, actions, false);
            bars = bars.map((b, i) => {
              const a = adjusted[i];
              if (!a) return b;
              let splitFactor = 1;
              for (const s of splits) {
                if (b.date < s.actionDate) splitFactor *= s.ratio ?? 1;
              }
              return {
                ...b,
                open: b.open != null ? a.open : null,
                high: b.high != null ? a.high : null,
                low: b.low != null ? a.low : null,
                close: a.close,
                volumeShares:
                  b.volumeShares != null
                    ? b.volumeShares * splitFactor
                    : null,
              };
            });
          }
        } catch {
          // no corporate actions recorded: raw series
        }
        const closes = bars.map((b) => b.close);
        const n = closes.length;
        const last = n - 1;
        const close = n > 0 ? (closes[last] ?? null) : null;
        const dataDate = n > 0 ? (bars[last]?.date ?? "") : "";
        const ret = (k: number): number | null => {
          if (last - k < 0 || close == null) return null;
          const base = closes[last - k] ?? 0;
          return base > 0 ? round2((close / base - 1) * 100) : null;
        };

        const atr = atr14Of(bars);
        const hv = hv20Of(closes);
        const ma20Arr = smaArray(closes, 20);
        const ma60Arr = smaArray(closes, 60);
        const ma20 = last >= 0 ? (ma20Arr[last] ?? null) : null;
        const ma60 = last >= 0 ? (ma60Arr[last] ?? null) : null;
        let rsi14: number | null = null;
        let macdDif: number | null = null;
        let macdDea: number | null = null;
        let macdHist: number | null = null;
        if (n > 0) {
          const { sets } = computeIndicatorSeries(closes);
          for (let i = sets.length - 1; i >= 0; i--) {
            const set = sets[i];
            if (!set) continue;
            rsi14 = round2(set.rsi);
            macdDif = Math.round(set.dif * 1000) / 1000;
            macdDea = Math.round(set.dea * 1000) / 1000;
            macdHist = Math.round(set.hist * 1000) / 1000;
            break;
          }
        }

        // Liquidity: last 20 bars that carry a volume figure.
        const volBars = bars.filter((b) => b.volumeShares != null).slice(-20);
        let avgVolLots20: number | null = null;
        let avgValueYi20: number | null = null;
        if (volBars.length >= 20) {
          const totalShares = volBars.reduce(
            (s, b) => s + (b.volumeShares ?? 0),
            0,
          );
          avgVolLots20 = Math.round(totalShares / volBars.length / 1000);
          const totalValue = volBars.reduce(
            (s, b) => s + (b.value ?? b.close * (b.volumeShares ?? 0)),
            0,
          );
          avgValueYi20 = round2(totalValue / volBars.length / 1e8);
        }

        // Beta vs TAIEX over date-aligned daily returns (last 120
        // pairs, at least 40 required).
        let beta: number | null = null;
        {
          const pairs: Array<{ s: number; m: number }> = [];
          for (let i = 1; i < n; i++) {
            const b = bars[i];
            const prev = bars[i - 1];
            if (!b || !prev) continue;
            const mCur = indexCloses.get(b.date);
            const mPrev = indexCloses.get(prev.date);
            if (mCur == null || mPrev == null || mPrev <= 0 || prev.close <= 0)
              continue;
            pairs.push({
              s: b.close / prev.close - 1,
              m: mCur / mPrev - 1,
            });
          }
          const use = pairs.slice(-120);
          if (use.length >= 40) {
            const ms = use.reduce((s, p) => s + p.s, 0) / use.length;
            const mm = use.reduce((s, p) => s + p.m, 0) / use.length;
            let cov = 0;
            let varM = 0;
            for (const p of use) {
              cov += (p.s - ms) * (p.m - mm);
              varM += (p.m - mm) * (p.m - mm);
            }
            if (varM > 0) beta = Math.round((cov / varM) * 100) / 100;
          }
        }

        // Max drawdown over the whole fetched window, computed by
        // the engine's own drawdown analysis on the close series.
        let maxDrawdownPct: number | null = null;
        if (n >= 2 && close != null) {
          const dd = computeDrawdowns({
            dates: bars.map((b) => b.date),
            equity: Float64Array.from(closes),
            initCash: closes[0] ?? close,
          });
          maxDrawdownPct = round2(dd.maxDrawdownPct);
        }

        // Dividend family: calendar ex-dividend records with amounts
        // only, payments dated on/before the latest session.
        let divYield: number | null = null;
        let divPayouts1y: number | null = null;
        let divAmount1y: number | null = null;
        let divCv: number | null = null;
        try {
          const div = await loadDividendRecords(ctx, symbol);
          const past = div.records.filter((r) => r.date <= latestIso);
          if (past.length > 0 && close != null && close > 0) {
            const since1y = shiftIso(latestIso, -365);
            const in1y = past.filter((r) => r.date > since1y);
            const amount1y = in1y.reduce((s, r) => s + r.amountPerShare, 0);
            divAmount1y = round2(amount1y);
            divPayouts1y = in1y.length;
            divYield = round2((amount1y / close) * 100);
            const since3y = shiftIso(latestIso, -1095);
            const amounts3y = past
              .filter((r) => r.date > since3y)
              .map((r) => r.amountPerShare);
            if (amounts3y.length >= 2) {
              const mean =
                amounts3y.reduce((s, v) => s + v, 0) / amounts3y.length;
              if (mean > 0) {
                const sd = Math.sqrt(
                  amounts3y.reduce((s, v) => s + (v - mean) * (v - mean), 0) /
                    amounts3y.length,
                );
                divCv = Math.round((sd / mean) * 1000) / 1000;
              }
            }
          }
        } catch {
          // no usable dividend records: family stays unavailable
        }

        const bw = bwibbu.byCode.get(symbol) ?? null;
        const sent = sentiment.bySymbol.get(symbol) ?? null;

        rows.push({
          symbol,
          name: stock.name,
          market,
          isRealHolding: CORE_SAMPLE_SYMBOLS.has(symbol),
          dataDate,
          close,
          sessions: n,
          mom20: ret(20),
          mom60: ret(60),
          mom120: ret(120),
          atr14: atr != null ? round2(atr) : null,
          atrPct:
            atr != null && close != null && close > 0
              ? round2((atr / close) * 100)
              : null,
          hv20: hv != null ? round2(hv) : null,
          avgVolLots20,
          avgValueYi20,
          rsi14,
          macdDif,
          macdDea,
          macdHist,
          ma20: ma20 != null ? round2(ma20) : null,
          ma60: ma60 != null ? round2(ma60) : null,
          vsMa20Pct:
            ma20 != null && close != null && ma20 > 0
              ? round2((close / ma20 - 1) * 100)
              : null,
          vsMa60Pct:
            ma60 != null && close != null && ma60 > 0
              ? round2((close / ma60 - 1) * 100)
              : null,
          beta,
          maxDrawdownPct,
          divYield,
          divPayouts1y,
          divAmount1y,
          divCv,
          pe: bw?.pe ?? null,
          pb: bw?.pb ?? null,
          bwYield: bw?.yield ?? null,
          peForScore: bw?.pe != null && bw.pe > 0 ? bw.pe : null,
          pbForScore: bw?.pb != null && bw.pb > 0 ? bw.pb : null,
          sentimentScore: sent?.score ?? null,
          sentimentCount: sent?.count ?? 0,
          sentimentLatestDate: sent?.latestDate ?? null,
        });
      }

      const bundle: FactorBundle = {
        asOfDate: latestIso,
        bwibbuDate: bwibbu.date,
        sentimentOk: sentiment.ok,
        rows,
      };
      // A bundle whose OTC series came out degraded (the TPEx scan
      // hit its time budget) is returned but NOT cached, so the next
      // open retries instead of serving thin data for 30 minutes.
      const otcMin = Math.min(
        ...rows
          .filter((r) => r.market === "otc")
          .map((r) => r.sessions),
        Number.POSITIVE_INFINITY,
      );
      if (otcMin >= 40) {
        factorCache = { key: latestIso, at: Date.now(), data: bundle };
      }
      return bundle;
    } finally {
      factorInflight = null;
    }
  })();
  return factorInflight;
}

/** Cross-sectional percentile rank (0-100) of each present value in
 *  the sample; ties share the average rank; a single present value
 *  scores 50. invert=true makes smaller raw values score higher. */
function percentileScores(
  entries: Array<{ symbol: string; value: number | null }>,
  invert: boolean,
): Map<string, number> {
  const present = entries.filter(
    (e): e is { symbol: string; value: number } => e.value != null,
  );
  const out = new Map<string, number>();
  const n = present.length;
  if (n === 0) return out;
  if (n === 1) {
    const only = present[0];
    if (only) out.set(only.symbol, 50);
    return out;
  }
  for (const e of present) {
    let less = 0;
    let equal = 0;
    for (const o of present) {
      if (o.value < e.value) less += 1;
      else if (o.value === e.value) equal += 1;
    }
    const rank = less + (equal + 1) / 2;
    let pct = ((rank - 1) / (n - 1)) * 100;
    if (invert) pct = 100 - pct;
    out.set(e.symbol, Math.round(pct * 10) / 10);
  }
  return out;
}

function meanOf(values: Array<number | null>): number | null {
  const present = values.filter((v): v is number => v != null);
  if (present.length === 0) return null;
  return (
    Math.round(
      (present.reduce((s, v) => s + v, 0) / present.length) * 10,
    ) / 10
  );
}

async function computeFactorScreener(
  ctx: Ctx,
  weights: FactorWeights,
): Promise<FactorScreenerOut> {
  const bundle = await computeFactorBundle(ctx);
  const rows = bundle.rows;

  const byFamily = (
    pick: (r: RawFactorRow) => Array<{ value: number | null; invert: boolean }>,
  ): Map<string, number | null> => {
    // Each component is percentile-ranked separately, then averaged
    // per stock over the components that exist for it.
    const first = rows[0];
    const template = first ? pick(first) : [];
    const componentMaps: Array<Map<string, number>> = [];
    for (let c = 0; c < template.length; c++) {
      componentMaps.push(
        percentileScores(
          rows.map((r) => ({
            symbol: r.symbol,
            value: pick(r)[c]?.value ?? null,
          })),
          template[c]?.invert ?? false,
        ),
      );
    }
    const out = new Map<string, number | null>();
    for (const r of rows) {
      out.set(
        r.symbol,
        meanOf(componentMaps.map((m) => m.get(r.symbol) ?? null)),
      );
    }
    return out;
  };

  const familyScores = new Map<string, Record<FactorFamilyKey, number | null>>();
  const valueMap = byFamily((r) => [
    { value: r.peForScore, invert: true },
    { value: r.pbForScore, invert: true },
    { value: r.bwYield, invert: false },
  ]);
  const momentumMap = byFamily((r) => [
    { value: r.mom20, invert: false },
    { value: r.mom60, invert: false },
    { value: r.mom120, invert: false },
  ]);
  const dividendMap = byFamily((r) => [
    { value: r.divYield, invert: false },
    { value: r.divCv != null ? -r.divCv : null, invert: false },
  ]);
  const sentimentMap = byFamily((r) => [
    { value: r.sentimentScore, invert: false },
  ]);
  const riskMap = byFamily((r) => [
    { value: r.maxDrawdownPct, invert: false },
    { value: r.beta != null ? -Math.abs(r.beta - 1) : null, invert: false },
  ]);
  for (const r of rows) {
    familyScores.set(r.symbol, {
      value: valueMap.get(r.symbol) ?? null,
      quality: null,
      growth: null,
      momentum: momentumMap.get(r.symbol) ?? null,
      dividend: dividendMap.get(r.symbol) ?? null,
      sentiment: sentimentMap.get(r.symbol) ?? null,
      risk: riskMap.get(r.symbol) ?? null,
    });
  }

  const outRows: FactorRowOut[] = rows.map((r) => {
    const scores = familyScores.get(r.symbol) ?? {
      value: null,
      quality: null,
      growth: null,
      momentum: null,
      dividend: null,
      sentiment: null,
      risk: null,
    };
    let denom = 0;
    let numer = 0;
    const familiesUsed: string[] = [];
    for (const key of FACTOR_FAMILY_KEYS) {
      const score = scores[key];
      const w = weights[key];
      if (score != null && w > 0) {
        denom += w;
        numer += score * w;
        familiesUsed.push(key);
      }
    }
    const composite =
      denom > 0 ? Math.round((numer / denom) * 10) / 10 : null;

    const unavailable: string[] = [];
    if (r.mom120 == null)
      unavailable.push(`120 日動能（歷史僅 ${r.sessions} 個交易日）`);
    if (r.atr14 == null)
      unavailable.push(
        r.market === "otc" ? "ATR（櫃買無逐日 OHLC）" : "ATR（資料不足）",
      );
    if (r.hv20 == null) unavailable.push("歷史波動率（資料不足）");
    if (r.avgVolLots20 == null) unavailable.push("流動性（成交量資料不足）");
    if (r.rsi14 == null) unavailable.push("技術指標（資料不足）");
    if (r.beta == null) unavailable.push("Beta（與指數配對不足）");
    if (r.divYield == null) unavailable.push("股息（行事曆無附金額除息紀錄）");
    if (r.sentimentScore == null)
      unavailable.push(
        bundle.sentimentOk
          ? "新聞情緒（近期無公告）"
          : "新聞情緒（AI 情緒評分未回應）",
      );
    if (r.pe == null && r.pb == null && r.bwYield == null)
      unavailable.push("價值（BWIBBU 無此股資料）");
    unavailable.push("品質（ROE／ROA 待接資料：無財報來源）");
    unavailable.push("成長（EPS／營收成長 待接資料：無財報來源）");

    const { peForScore: _pe, pbForScore: _pb, ...wire } = r;
    void _pe;
    void _pb;
    return {
      ...wire,
      familyScores: scores,
      familiesUsed,
      composite,
      unavailable,
    };
  });

  outRows.sort((a, b) => {
    if (a.composite == null && b.composite == null) return 0;
    if (a.composite == null) return 1;
    if (b.composite == null) return -1;
    return b.composite - a.composite;
  });

  return {
    ok: true,
    message: "因子 Pipeline 已計算",
    asOfDate: bundle.asOfDate,
    bwibbuDate: bundle.bwibbuDate,
    sentimentOk: bundle.sentimentOk,
    weightsUsed: weights,
    rows: outRows,
  };
}

// ---------------------------------------------------------------------------
// AI 日報 (daily market report) — one report per target session,
// generated in the morning after the 07:30 final prediction locks
// (weekday 07:45 artifact-action cron) or on demand from the 日報
// page's regenerate button. Everything in the report is assembled
// live at generation time from the same verified sources the rest of
// the dashboard uses — FMTQIK index history, the locked prediction
// rows (market_predictions + method_predictions), the TAIFEX futures
// daily report (TX night session + CDF 台積電期貨）, the sector
// rotation computation, the MOPS holdings announcements and the
// latest mantra daily record — then one ctx.inference call scores
// each news item's sentiment and writes the headline + market
// summary. The finished report is stored as one JSON payload row in
// daily_reports so past reports stay readable exactly as generated.
// If the AI call fails, the data sections are still stored with
// aiOk=false (shown as 待更新 on the page) — never a heuristic
// stand-in — BUT a same-day row that already holds a successful AI
// headline/summary is never overwritten with empty text: the prior
// headline, summary and AI news scores are preserved, the payload's
// aiStatus marks the run as preserved, and every failed inference
// attempt is appended to daily_report_ai_failures with its time and
// error message so the failure stays visible instead of erasing the
// good summary without a trace.
// ---------------------------------------------------------------------------

type HoldingsNewsItem = {
  date: string;
  time: string;
  code: string;
  name: string;
  subject: string;
};

async function fetchHoldingsNewsItems(): Promise<HoldingsNewsItem[]> {
  const rows = (await fetchJson(MOPS_NEWS_URL, 30000)) as Array<
    Record<string, string>
  >;
  return rows
    .filter((r) => CORE_SAMPLE_SYMBOLS.has((r["公司代號"] ?? "").trim()))
    .map((r) => {
      const dateRaw = (r["發言日期"] ?? "").trim();
      const date = /^\d{3}\/\d{2}\/\d{2}$/.test(dateRaw)
        ? rocSlashToIso(dateRaw)
        : /^\d{7}$/.test(dateRaw)
          ? rocToIso(dateRaw)
          : dateRaw;
      return {
        date,
        time: (r["發言時間"] ?? "").trim(),
        code: (r["公司代號"] ?? "").trim(),
        name: (r["公司名稱"] ?? "").trim(),
        subject: ((r["主旨 "] ?? r["主旨"]) ?? "").trim(),
      };
    })
    .filter((i) => i.subject)
    .sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
}

type FuturesLeg = {
  month: string;
  dayLast: number | null;
  daySettle: number | null;
  nightLast: number | null;
  nightPct: number | null;
};

// One TAIFEX daily-report fetch -> the front-month leg of a contract
// (highest day-session volume, spread months excluded): day last /
// settlement and the 盤後 (night) last vs the day settlement.
async function fetchTaifexFutures(): Promise<{
  tx: FuturesLeg | null;
  tsmc: FuturesLeg | null;
}> {
  const rows = (await fetchJson(TAIFEX_FUT_URL, 25000)) as Array<
    Record<string, string>
  >;
  const leg = (contract: string): FuturesLeg | null => {
    const all = rows.filter(
      (r) =>
        r.Contract === contract &&
        !String(r["ContractMonth(Week)"] ?? "").includes("/"),
    );
    let front: Record<string, string> | undefined;
    let frontVol = -1;
    for (const r of all) {
      if (r.TradingSession !== "一般") continue;
      const v = parseNum(r.Volume) ?? 0;
      if (v > frontVol) {
        frontVol = v;
        front = r;
      }
    }
    if (!front) return null;
    const month = front["ContractMonth(Week)"] ?? "";
    const night = all.find(
      (r) => r.TradingSession === "盤後" && r["ContractMonth(Week)"] === month,
    );
    const daySettle = parseNum(front.SettlementPrice) ?? parseNum(front.Last);
    const nightLast = parseNum(night?.Last);
    return {
      month,
      dayLast: parseNum(front.Last),
      daySettle,
      nightLast,
      nightPct:
        daySettle != null && nightLast != null && daySettle > 0
          ? round2(((nightLast - daySettle) / daySettle) * 100)
          : null,
    };
  };
  // TX = 臺股期貨 (the night-session signal); CDF = 台積電期貨
  // (TAIFEX single-stock futures code for 2330, verified against the
  // 2026-11-27 payload: CDF 202612 day last 2175 vs TSMC close 2180).
  return { tx: leg("TX"), tsmc: leg("CDF") };
}

const reportPredictionOut = z.object({
  method: z.string(),
  label: z.string(),
  probability: z.number().nullable(),
  direction: z.string(),
  // 定案鎖定 / 初估鎖定 / 即時試算 / 最新鎖定 / 無盤前預測 / 待更新
  status: z.string(),
  basis: z.string(),
});
const reportVerifyOut = z.object({
  label: z.string(),
  targetDate: z.string(),
  direction: z.string(),
  probability: z.number().nullable(),
  actualChangePct: z.number().nullable(),
  outcome: z.enum(["right", "wrong", "unclear"]).nullable(),
});
const reportSectorOut = z.object({
  name: z.string(),
  chg1d: z.number().nullable(),
  rs20: z.number().nullable(),
  leaderName: z.string().nullable(),
  leaderPct: z.number().nullable(),
});
const reportNewsItemOut = z.object({
  date: z.string(),
  code: z.string(),
  name: z.string(),
  subject: z.string(),
  sentiment: z.enum(["positive", "neutral", "negative"]).nullable(),
  // -100 (very negative) .. +100 (very positive); null when unscored.
  score: z.number().nullable(),
  reason: z.string(),
});
// AI status of a stored report: whether the latest generation's
// inference call succeeded (ok), whether the displayed headline /
// summary were preserved from an earlier successful generation
// because the latest attempt failed (preserved), when the displayed
// summary was produced (summaryAt), and the most recent failed
// attempt's time + error (lastFailureAt / lastFailureError).
const reportAiStatusOut = z.object({
  ok: z.boolean(),
  preserved: z.boolean(),
  summaryAt: z.string().nullable(),
  lastFailureAt: z.string().nullable(),
  lastFailureError: z.string().nullable(),
});
type ReportAiStatus = z.infer<typeof reportAiStatusOut>;

const dailyReportOut = z.object({
  date: z.string(),
  headline: z.string(),
  summary: z.string(),
  generatedAt: z.string(),
  aiOk: z.boolean(),
  aiStatus: reportAiStatusOut,
  market: z.object({
    asOfDate: z.string(),
    taiexClose: z.number().nullable(),
    taiexChangePct: z.number().nullable(),
    taiexChangePoints: z.number().nullable(),
    tradeValueYi: z.number().nullable(),
    txNight: z
      .object({
        month: z.string(),
        last: z.number().nullable(),
        settle: z.number().nullable(),
        pct: z.number().nullable(),
      })
      .nullable(),
    tsmcFut: z
      .object({
        month: z.string(),
        dayLast: z.number().nullable(),
        daySettle: z.number().nullable(),
        nightLast: z.number().nullable(),
        nightPct: z.number().nullable(),
      })
      .nullable(),
    // International indices' latest sessions at generation time
    // (US majors overnight + KOSPI / Nikkei 225). Optional: reports
    // stored before this field existed simply omit it.
    intl: z
      .array(
        z.object({
          name: z.string(),
          group: z.enum(["us", "asia"]),
          date: z.string(),
          close: z.number(),
          changePct: z.number(),
        }),
      )
      .nullable()
      .optional(),
  }),
  predictions: z.array(reportPredictionOut),
  yesterday: z.array(reportVerifyOut),
  sectors: z
    .object({
      tradeDate: z.string(),
      strong: z.array(reportSectorOut),
      turningDown: z.array(reportSectorOut),
      counts: z.object({
        strong: z.number(),
        turningUp: z.number(),
        turningDown: z.number(),
        weak: z.number(),
      }),
    })
    .nullable(),
  news: z.object({
    positive: z.number(),
    neutral: z.number(),
    negative: z.number(),
    unscored: z.number(),
    avgScore: z.number().nullable(),
    items: z.array(reportNewsItemOut),
  }),
  mantra: z
    .object({
      date: z.string(),
      close: z.number().nullable(),
      changePct: z.number().nullable(),
      matched: z.string(),
      verdict: z.string(),
    })
    .nullable(),
});

type DailyReport = z.infer<typeof dailyReportOut>;
type DailyReportPayload = Omit<DailyReport, "date" | "headline" | "summary" | "generatedAt">;

const dailyReportsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  reports: z.array(
    z.object({
      date: z.string(),
      headline: z.string(),
      generatedAt: z.string(),
    }),
  ),
  selected: dailyReportOut.nullable(),
  // Inference-failure log for the selected report's date, newest
  // first (empty when the AI never failed for that date).
  failures: z.array(
    z.object({
      at: z.string(),
      error: z.string(),
    }),
  ),
});

const generateReportResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  date: z.string(),
  generatedAt: z.string().nullable(),
});

const reportInferenceSchema = z.object({
  headline: z.string().max(120),
  summary: z.string().max(3000),
  news: z
    .array(
      z.object({
        index: z.number().int().min(0).max(50),
        sentiment: z.enum(["positive", "neutral", "negative"]),
        score: z.number().min(-100).max(100),
        reason: z.string().max(200),
      }),
    )
    .max(20),
});

function dirText(direction: string): string {
  return direction === "up"
    ? "偏漲"
    : direction === "down"
      ? "偏跌"
      : direction === "flat"
        ? "持平"
        : "—";
}

function monthLabel(month: string): string {
  return month.length === 6 ? `${month.slice(0, 4)}/${month.slice(4)}` : month;
}

let reportInFlight = false;

async function buildDailyReport(
  ctx: Ctx,
): Promise<{ date: string; generatedAt: Date }> {
  const db = ctx.db<typeof schema>();
  const history = await fetchIndexHistory();
  const last = history[history.length - 1];
  if (!last || history.length < 30) {
    throw new Error("大盤歷史資料不足，日報未產生。");
  }
  const prev = history[history.length - 2];
  const changePoints =
    prev != null ? round2(last.close - prev.close) : null;

  const reportGpParams = (await loadMethodParams(ctx)).gp;
  const [preview, futures, rotation, newsRaw, gpRows, methodRows, dayRows, intlData] =
    await Promise.all([
      computePredictionPreview(reportGpParams).catch(() => null),
      fetchTaifexFutures().catch(() => ({ tx: null, tsmc: null })),
      computeSectorRotation(ctx).catch(() => null),
      fetchHoldingsNewsItems().catch(() => [] as HoldingsNewsItem[]),
      db
        .select()
        .from(schema.marketPredictions)
        .orderBy(desc(schema.marketPredictions.date)),
      db
        .select()
        .from(schema.methodPredictions)
        .orderBy(desc(schema.methodPredictions.date)),
      db.select().from(schema.days).orderBy(desc(schema.days.date)),
      fetchIntlIndices().catch(() => [] as IntlIndexData[]),
    ]);

  // Report date: the session this morning's report is written for —
  // the newest locked prediction target when one exists, otherwise
  // the next weekday after the latest completed close. After the
  // 07:30 final locks both agree on today.
  const lockDates = [...gpRows, ...methodRows].map((r) => r.date);
  const reportDate = [nextWeekdayIso(last.date), ...lockDates].sort().at(-1) ?? nextWeekdayIso(last.date);

  // ---- Today's calls: the five methods for the report date --------
  const gpFor = (kind: "final" | "preliminary") =>
    gpRows.find((r) => r.date === reportDate && r.kind === kind);
  const methodFor = (
    method: "tech" | "arima" | "lstm" | "hht" | "bbands",
    kind: "final" | "preliminary",
  ) => methodRows.find((r) => r.date === reportDate && r.method === method && r.kind === kind);

  const predictions: DailyReport["predictions"] = [];
  const gpFinal = gpFor("final");
  const gpPrelim = gpFor("preliminary");
  if (gpFinal) {
    predictions.push({
      method: "gp",
      label: "方法 1・大盤預測模型",
      probability: gpFinal.probability,
      direction: gpFinal.direction,
      status: "定案鎖定",
      basis: gpFinal.basis,
    });
  } else if (gpPrelim) {
    predictions.push({
      method: "gp",
      label: "方法 1・大盤預測模型",
      probability: gpPrelim.probability,
      direction: gpPrelim.direction,
      status: "初估鎖定（定案待 07:30 鎖定）",
      basis: gpPrelim.basis,
    });
  } else if (preview?.ok && preview.probability != null && preview.direction != null) {
    predictions.push({
      method: "gp",
      label: "方法 1・大盤預測模型",
      probability: preview.probability,
      direction: preview.direction,
      status: "即時試算（尚未鎖定）",
      basis: preview.signals
        .map((s) => `${s.name} ${s.value}`)
        .join("；"),
    });
  } else {
    predictions.push({
      method: "gp",
      label: "方法 1・大盤預測模型",
      probability: null,
      direction: "",
      status: "待更新",
      basis: "",
    });
  }

  const latestDay = dayRows[0];
  predictions.push({
    method: "mantra",
    label: "方法 2・口訣預測",
    probability: null,
    direction: "",
    status: "無盤前預測",
    basis: latestDay
      ? `口訣為盤中判斷、收盤驗收，最新判斷為 ${latestDay.date} 的收盤驗收（見下方口訣觀察摘要）。`
      : "尚無每日紀錄。",
  });

  let trials: MethodTrials | null = null;
  const methodLabels: Array<["tech" | "arima" | "lstm" | "hht" | "bbands", string]> = [
    ["tech", "方法 3・技術指標投票"],
    ["arima", "方法 4・ARIMAX 統計基準"],
    ["lstm", "方法 5・LSTM 深度學習"],
    ["hht", "方法 7・HHT 週期預測"],
    ["bbands", "布林通道策略（方法8・布林帶均值回歸）"],
  ];
  for (const [method, label] of methodLabels) {
    const fin = methodFor(method, "final");
    const pre = methodFor(method, "preliminary");
    const lockedRow = fin ?? pre;
    if (lockedRow) {
      const row = lockedRow;
      predictions.push({
        method,
        label,
        probability: row.probability,
        direction: row.direction,
        status: fin ? "定案鎖定" : "初估鎖定（定案待 07:30 鎖定）",
        basis: row.basis,
      });
      continue;
    }
    if (method === "lstm") {
      const anyLstm = methodRows.find((r) => r.method === "lstm");
      predictions.push(
        anyLstm
          ? {
              method,
              label,
              probability: anyLstm.probability,
              direction: anyLstm.direction,
              status: `最新鎖定・目標日 ${anyLstm.date}（${anyLstm.kind === "final" ? "定案" : "初估"}）`,
              basis: anyLstm.basis,
            }
          : {
              method,
              label,
              probability: null,
              direction: "",
              status: "待更新",
              basis: "",
            },
      );
      continue;
    }
    if (!trials) {
      const reportParams = await loadMethodParams(ctx);
      trials = await computeMethodTrials(
        reportParams.tech,
        reportParams.arima,
        reportParams.hht,
        reportParams.bbands,
      ).catch(() => null);
    }
    if (method === "bbands" && trials?.bbands) {
      const b = trials.bbands;
      predictions.push({
        method,
        label,
        probability: b.probability,
        direction: b.direction,
        status: "即時試算（尚未鎖定）",
        basis: `布林帶（${b.period} 日、${b.mult}σ）試算：收盤 ${fmtNum(b.close, 2)}、上軌 ${fmtNum(b.upper, 2)}、中線 ${fmtNum(b.mid, 2)}、下軌 ${fmtNum(b.lower, 2)}，${b.cross === "down" ? "下穿下軌（超賣，預期反彈）" : b.cross === "up" ? "上穿上軌（超買，預期拉回）" : "未穿越軌道（無訊號）"}`,
      });
    } else if (method === "tech" && trials?.tech) {
      const t = trials.tech;
      predictions.push({
        method,
        label,
        probability: t.probability,
        direction: t.direction,
        status: "即時試算（尚未鎖定）",
        basis: `八指標投票（五技術＋三國際）：偏漲 ${t.upVotes} 票、偏跌 ${t.downVotes} 票、中性 ${t.flatVotes} 票（試算）`,
      });
    } else if (method === "arima" && trials?.arima) {
      const a = trials.arima;
      predictions.push({
        method,
        label,
        probability: a.probability,
        direction: a.direction,
        status: "即時試算（尚未鎖定）",
        basis: `${a.order} 試算預測次日收盤 ${fmtNum(a.forecastClose, 2)}（${a.forecastChangePct >= 0 ? "+" : ""}${a.forecastChangePct.toFixed(2)}%）${a.exog ? `；外生變數美股平均 ${fmtSignedPct(a.exog.usMean)}、日韓平均 ${fmtSignedPct(a.exog.asiaMean)}` : ""}`,
      });
    } else if (method === "hht" && trials?.hht) {
      const hht = trials.hht;
      predictions.push({
        method,
        label,
        probability: hht.probability,
        direction: hht.direction,
        status: "即時試算（尚未鎖定）",
        basis: `EMD 與希爾伯特轉換・${hht.imfCount} 個分量・主週期 ${hht.dominantPeriod ?? "—"} 日`,
      });
    } else {
      predictions.push({
        method,
        label,
        probability: null,
        direction: "",
        status: "待更新",
        basis: "",
      });
    }
  }

  const weekEnd = fridayOfWeek(reportDate);
  const weeklyRows = await db.select().from(schema.weeklyPredictions)
    .where(eq(schema.weeklyPredictions.targetWeekEnd, weekEnd))
    .orderBy(asc(schema.weeklyPredictions.windowDays));
  predictions.splice(predictions.length - 1, 0, {
    method: "weekly",
    label: "方法 6・週期望值預測",
    probability: null,
    direction: "",
    status: weeklyRows.length ? "週鎖定" : "本週尚無鎖定",
    basis: weeklyRows.length
      ? `目標週五 ${weekEnd}・${weeklyRows.map((row) =>
          `${row.windowDays} 日窗口 ${row.direction === "up" ? "偏漲" : row.direction === "down" ? "偏跌" : "持平"} ${fmtSignedPct(row.expectedPct)}`,
        ).join("；")}`
      : "",
  });

  // ---- Yesterday's verification: the most recent graded date -----
  const gradedGp = gpRows.filter((r) => r.outcome != null);
  const gradedMethods = methodRows.filter((r) => r.outcome != null);
  const gradedDates = [...gradedGp, ...gradedMethods]
    .map((r) => r.date)
    .sort();
  const verifyDate = gradedDates.at(-1);
  const yesterday: DailyReport["yesterday"] = [];
  if (verifyDate) {
    for (const r of gradedGp.filter((x) => x.date === verifyDate)) {
      yesterday.push({
        label: `方法 1・大盤預測模型（${r.kind === "final" ? "定案" : "初估"}）`,
        targetDate: r.date,
        direction: r.direction,
        probability: r.probability,
        actualChangePct: r.actualChangePct,
        outcome: r.outcome,
      });
    }
    const mLabel: Record<string, string> = {
      tech: "方法 3・技術指標投票",
      arima: "方法 4・ARIMAX 統計基準",
      lstm: "方法 5・LSTM 深度學習",
      hht: "方法 7・HHT 週期預測",
      bbands: "布林通道策略（方法8・布林帶均值回歸）",
    };
    for (const r of gradedMethods.filter((x) => x.date === verifyDate)) {
      yesterday.push({
        label: `${mLabel[r.method] ?? r.method}（${r.kind === "final" ? "定案" : "初估"}）`,
        targetDate: r.date,
        direction: r.direction,
        probability: r.probability,
        actualChangePct: r.actualChangePct,
        outcome: r.outcome,
      });
    }
  }

  // ---- Sector highlights ------------------------------------------
  const sectors: DailyReport["sectors"] =
    rotation && rotation.ok
      ? {
          tradeDate: rotation.tradeDate,
          strong: rotation.sectors
            .filter((s) => s.category === "strong")
            .slice(0, 5)
            .map((s) => ({
              name: s.name,
              chg1d: s.chg1d,
              rs20: s.rs20,
              leaderName: s.leader?.name ?? null,
              leaderPct: s.leader?.changePct ?? null,
            })),
          turningDown: rotation.sectors
            .filter((s) => s.category === "turningDown")
            .slice(0, 5)
            .map((s) => ({
              name: s.name,
              chg1d: s.chg1d,
              rs20: s.rs20,
              leaderName: s.leader?.name ?? null,
              leaderPct: s.leader?.changePct ?? null,
            })),
          counts: rotation.counts,
        }
      : null;

  const newsItems = newsRaw.slice(0, 12);
  const mantra: DailyReport["mantra"] = latestDay
    ? {
        date: latestDay.date,
        close: latestDay.close,
        changePct: latestDay.changePct,
        matched: latestDay.matched,
        verdict: latestDay.verdict,
      }
    : null;

  const market: DailyReport["market"] = {
    asOfDate: last.date,
    taiexClose: last.close,
    taiexChangePct: last.changePct,
    taiexChangePoints: changePoints,
    tradeValueYi: preview?.marketStats?.tradeValueYi ?? last.valueYi,
    txNight: futures.tx
      ? {
          month: futures.tx.month,
          last: futures.tx.nightLast,
          settle: futures.tx.daySettle,
          pct: futures.tx.nightPct,
        }
      : null,
    tsmcFut: futures.tsmc
      ? {
          month: futures.tsmc.month,
          dayLast: futures.tsmc.dayLast,
          daySettle: futures.tsmc.daySettle,
          nightLast: futures.tsmc.nightLast,
          nightPct: futures.tsmc.nightPct,
        }
      : null,
    // Display-only indices (費城半導體) are not stored in the
    // report snapshot: the user asked for card display only, and
    // the report's one-line group summary counts its rows.
    intl:
      intlData.length > 0
        ? intlData
            .filter((d) => !d.def.displayOnly)
            .map((d) => {
              const day = d.days[d.days.length - 1];
              return day
                ? {
                    name: d.def.name,
                    group: d.def.group,
                    date: day.date,
                    close: day.close,
                    changePct: day.changePct,
                  }
                : null;
            })
            .filter((x): x is NonNullable<typeof x> => x != null)
        : null,
  };

  // ---- Existing same-day row (read BEFORE the AI call) -----------
  // A failed regeneration must not erase a same-day report that
  // already holds a successful AI headline/summary: when the AI does
  // not respond, the prior headline, summary and news scores are
  // preserved below and the failure is logged instead.
  const existingRows = await db
    .select()
    .from(schema.dailyReports)
    .where(eq(schema.dailyReports.date, reportDate))
    .limit(1);
  const existingRow = existingRows[0] ?? null;
  let existingPayload: (DailyReportPayload & { aiStatus?: ReportAiStatus }) | null =
    null;
  if (existingRow) {
    try {
      existingPayload = JSON.parse(existingRow.payload) as
        | (DailyReportPayload & { aiStatus?: ReportAiStatus })
        | null;
    } catch {
      existingPayload = null;
    }
  }
  const existingHasSummary =
    existingRow != null && existingRow.summary.trim() !== "";

  // ---- AI: news sentiment + headline + market summary -------------
  let aiOk = false;
  let aiError: string | null = null;
  let headline = "";
  let summary = "";
  const scored = new Map<
    number,
    { sentiment: "positive" | "neutral" | "negative"; score: number; reason: string }
  >();
  try {
    const predLines = predictions
      .map(
        (p) =>
          `- ${p.label}：${p.probability != null ? `上漲機率 ${p.probability.toFixed(1)}%・${dirText(p.direction)}` : p.status}（${p.status}）`,
      )
      .join("\n");
    const verifyLines =
      yesterday.length > 0
        ? yesterday
            .map(
              (v) =>
                `- ${v.label}（目標日 ${v.targetDate}）：預測${dirText(v.direction)}，實際 ${v.actualChangePct != null ? `${v.actualChangePct >= 0 ? "+" : ""}${v.actualChangePct.toFixed(2)}%` : "—"}，驗收${v.outcome === "right" ? "方向對" : v.outcome === "wrong" ? "方向錯" : "未明確判定"}`,
            )
            .join("\n")
        : "（尚無已驗收的鎖定紀錄）";
    const sectorText = sectors
      ? `強勢類股：${sectors.strong.map((s) => s.name).join("、") || "無"}；轉弱類股：${sectors.turningDown.map((s) => s.name).join("、") || "無"}（強勢 ${sectors.counts.strong}、轉強 ${sectors.counts.turningUp}、轉弱 ${sectors.counts.turningDown}、弱勢 ${sectors.counts.weak}）`
      : "板塊輪動資料未取得";
    const newsText =
      newsItems.length > 0
        ? newsItems
            .map((n, i) => `${i}. [${n.code} ${n.name}] ${n.subject}（${n.date}）`)
            .join("\n")
        : "（最近一期重大訊息中無持股相關公告）";
    const prompt = `你是台股市場日報的編輯。請根據下列 ${reportDate} 日報的全部數據，完成三件事，全程使用繁體中文：
1. headline：一句不超過 40 字的今日標題，點出盤勢與預測共識。
2. summary：300 到 600 字的市場總結，只寫解讀，不重述數字：依序談夜盤／台積電期貨指向、美股隔夜與日韓指數指向、各日頻方法對今日的看法與共識或分歧（週期望值單獨解讀，口訣情境不計入日頻共識）、昨日驗收結果、板塊輪動亮點、持股新聞情緒、今日開盤前的觀察重點。收盤點數、漲跌幅、機率、情緒分數等具體數字已在日報下方各節完整列出，總結裡不要再抄寫這些數字，只引用方向與結論（例如「夜盤偏多」「日頻共識偏漲」「昨日全數命中」）。上述每個主題各成一段，段與段之間以換行分隔，不要把所有主題擠在同一段。只能使用下列數據，不得編造任何數字或事件，不得給買賣建議。
3. news：逐條評斷持股相關公告的情緒（positive／neutral／negative）、分數（-100 最負面到 +100 最正面）與一句理由；index 對應下方新聞編號。沒有新聞時回傳空陣列。

市場總覽：加權指數 ${market.asOfDate} 收盤 ${last.close.toLocaleString("en-US")}（${last.changePct >= 0 ? "+" : ""}${last.changePct.toFixed(2)}%）；台指期夜盤 ${market.txNight ? `${monthLabel(market.txNight.month)} 收 ${market.txNight.last ?? "—"}，較日盤結算 ${market.txNight.pct != null ? `${market.txNight.pct >= 0 ? "+" : ""}${market.txNight.pct.toFixed(2)}%` : "—"}` : "未取得"}；台積電期貨 ${market.tsmcFut ? `${monthLabel(market.tsmcFut.month)} 日盤收 ${market.tsmcFut.dayLast ?? "—"}、夜盤 ${market.tsmcFut.nightLast ?? "—"}（${market.tsmcFut.nightPct != null ? `${market.tsmcFut.nightPct >= 0 ? "+" : ""}${market.tsmcFut.nightPct.toFixed(2)}%` : "—"}）` : "未取得"}；國際指數 ${market.intl && market.intl.length > 0 ? market.intl.map((i) => `${i.name} ${i.changePct >= 0 ? "+" : ""}${i.changePct.toFixed(2)}%（${i.date}）`).join("、") : "未取得"}。
預測與情境紀錄（日頻目標日 ${reportDate}）：
${predLines}
昨日驗收：
${verifyLines}
板塊輪動（${sectors?.tradeDate ?? ""}）：${sectorText}
口訣觀察：${mantra ? `${mantra.date} 收盤 ${mantra.changePct != null ? `${mantra.changePct >= 0 ? "+" : ""}${mantra.changePct.toFixed(2)}%` : "—"}；情境判斷：${mantra.matched}；收盤驗收：${mantra.verdict}` : "尚無每日紀錄"}
持股相關公告（公開資訊觀測站重大訊息，研究清單）：
${newsText}`;
    const result = await ctx.inference.complete(prompt, {
      schema: reportInferenceSchema,
    });
    headline = result.headline.trim();
    summary = result.summary.trim();
    for (const n of result.news) {
      if (n.index >= 0 && n.index < newsItems.length) {
        scored.set(n.index, {
          sentiment: n.sentiment,
          score: Math.round(n.score),
          reason: n.reason.trim(),
        });
      }
    }
    aiOk = true;
  } catch (err) {
    // AI unavailable this run: the report still stores every data
    // section; the error is captured so the failed attempt is logged
    // (daily_report_ai_failures) and shown on the page — and when a
    // prior successful summary exists for this date it is preserved
    // below instead of being overwritten with empty text.
    aiOk = false;
    aiError = (err instanceof Error ? err.message : String(err)).slice(
      0,
      500,
    );
  }
  if (aiOk && summary.trim() === "") {
    // The AI responded but produced no usable summary: treat it as
    // a failed attempt (logged, prior summary preserved) rather
    // than storing an empty summary as if it were a success.
    aiOk = false;
    aiError = "AI 回傳的標題／總結為空白";
  }

  const items: DailyReport["news"]["items"] = newsItems.map((n, i) => {
    const s = scored.get(i);
    return {
      date: n.date,
      code: n.code,
      name: n.name,
      subject: n.subject,
      sentiment: s?.sentiment ?? null,
      score: s?.score ?? null,
      reason: s?.reason ?? "",
    };
  });
  const scoredItems = items.filter((i) => i.score != null);
  let newsSection: DailyReport["news"] = {
    positive: items.filter((i) => i.sentiment === "positive").length,
    neutral: items.filter((i) => i.sentiment === "neutral").length,
    negative: items.filter((i) => i.sentiment === "negative").length,
    unscored: items.filter((i) => i.sentiment == null).length,
    avgScore:
      scoredItems.length > 0
        ? Math.round(
            (scoredItems.reduce((s, i) => s + (i.score ?? 0), 0) /
              scoredItems.length) *
              10,
          ) / 10
        : null,
    items,
  };

  // ---- Failure handling: log the attempt, preserve prior AI text --
  const now = new Date();
  let finalHeadline = headline;
  let finalSummary = summary;
  let preserved = false;
  let summaryAt: string | null = aiOk ? now.toISOString() : null;
  if (!aiOk) {
    try {
      await db.insert(schema.dailyReportAiFailures).values({
        reportDate,
        attemptedAt: now,
        error: aiError ?? "AI 推論失敗（無錯誤訊息）",
      });
    } catch {
      // The failure log must never break report generation itself.
    }
    if (existingRow && existingHasSummary) {
      // Preserve the last successful AI output for this date: the
      // headline/summary columns keep the prior text and the prior
      // AI news scores stay as they were; only the data sections
      // refresh. Nothing here is hand-written — the preserved text
      // is the earlier AI generation, labeled as such on the page.
      preserved = true;
      finalHeadline = existingRow.headline;
      finalSummary = existingRow.summary;
      summaryAt =
        existingPayload?.aiStatus?.summaryAt ??
        existingRow.generatedAt.toISOString();
      if (existingPayload?.news) newsSection = existingPayload.news;
    }
  }
  const aiStatus: ReportAiStatus = {
    ok: aiOk,
    preserved,
    summaryAt,
    lastFailureAt: aiOk
      ? (existingPayload?.aiStatus?.lastFailureAt ?? null)
      : now.toISOString(),
    lastFailureError: aiOk
      ? (existingPayload?.aiStatus?.lastFailureError ?? null)
      : (aiError ?? "AI 推論失敗（無錯誤訊息）"),
  };

  const payload: DailyReportPayload = {
    aiOk,
    aiStatus,
    market,
    predictions,
    yesterday,
    sectors,
    news: newsSection,
    mantra,
  };

  if (existingRow) {
    await db
      .update(schema.dailyReports)
      .set({
        headline: finalHeadline,
        summary: finalSummary,
        payload: JSON.stringify(payload),
        generatedAt: now,
      })
      .where(eq(schema.dailyReports.date, reportDate));
  } else {
    await db.insert(schema.dailyReports).values({
      date: reportDate,
      headline: finalHeadline,
      summary: finalSummary,
      payload: JSON.stringify(payload),
      generatedAt: now,
    });
  }
  return { date: reportDate, generatedAt: now };
}

function toDailyReportOut(
  row: typeof schema.dailyReports.$inferSelect,
): DailyReport | null {
  try {
    const payload = JSON.parse(row.payload) as DailyReportPayload & {
      aiStatus?: ReportAiStatus;
    };
    // Payloads stored before aiStatus existed are backfilled from
    // what the row itself proves: aiOk as stored, and the row's own
    // generatedAt as the summary's production time when a summary
    // is present. No failure history is invented for old rows.
    const aiStatus: ReportAiStatus = payload.aiStatus ?? {
      ok: payload.aiOk ?? false,
      preserved: false,
      summaryAt: row.summary.trim()
        ? row.generatedAt.toISOString()
        : null,
      lastFailureAt: null,
      lastFailureError: null,
    };
    return {
      date: row.date,
      headline: row.headline,
      summary: row.summary,
      generatedAt: row.generatedAt.toISOString(),
      ...payload,
      aiStatus,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 策略回測 (strategy backtest, phase 1 of the vectorbt-style research
// engine) — runStrategyBacktest runs one strategy template over one
// symbol through the core engine in server/src/engine.ts: indicator
// factory columns -> entry/exit boolean columns -> portfolio
// simulation from signals -> performance stats vs the buy-and-hold
// benchmark. Read-only: it writes no rows and touches no existing
// track (mantra simulation, the five prediction methods, the paper
// ledger, daily records, schedules all untouched).
//
// Data (the site's existing, verified pipelines only):
//   - 加權指數 (symbol "t00"): TWSE 發行量加權股價指數歷史資料
//     (MI_5MINS_HIST monthly OHLC tables, 1999-01-05 -> now, the
//     same source the mantra backtest uses). Months are cached in
//     the index_history table — past months are immutable and never
//     refetched; only the current month refreshes — fetched in
//     WAF-safe batches of 8 with a gentle retry pass, exactly like
//     fetchIndexOhlcHistory, and stored per batch so a long first
//     fill resumes instead of restarting.
//   - Listed watchlist stocks: TWSE STOCK_DAY monthly reports
//     (~7 months of OHLC), via the focus page's fetchListedFocusBars.
//   - The three OTC bond ETFs: TPEx daily quote tables DO carry
//     open/high/low (fields 4-6, verified 2026-11-30 against the
//     115/11/27 payload), so real OHLC bars are assembled per session
//     over the same ~66-session window buildHistory covers.
// Signals are computed on closes (with pre-window warmup bars) and
// executed at the next session's open; the run window starts flat.
// ---------------------------------------------------------------------------

const STRATEGY_LABELS: Record<StrategyId, string> = {
  ma_cross: "雙均線交叉",
  rsi: "RSI 超買超賣",
  macd: "MACD 趨勢",
  bbands: "布林通道策略（方法8・布林帶均值回歸）",
  buyhold: "買進持有",
  dca: "定期定額",
  momentum: "動能",
  mean_rev: "均值回歸",
  rotation: "ETF 輪動",
  rebalance: "再平衡",
  dividend: "股息再投入",
  gp_model: "大盤預測模型（技術子模型）",
};

const STRATEGY_PARAM_LABELS: Record<
  StrategyId,
  Array<{ key: keyof StrategyParams; label: string }>
> = {
  ma_cross: [
    { key: "fastPeriod", label: "快速均線期間（SMA）" },
    { key: "slowPeriod", label: "慢速均線期間（SMA）" },
  ],
  rsi: [
    { key: "rsiPeriod", label: "RSI 期間" },
    { key: "rsiEntry", label: "進場門檻（下穿）" },
    { key: "rsiExit", label: "出場門檻（上穿）" },
  ],
  macd: [
    { key: "macdFast", label: "快線期間（EMA）" },
    { key: "macdSlow", label: "慢線期間（EMA）" },
    { key: "macdSignal", label: "訊號線期間" },
  ],
  bbands: [
    { key: "bbPeriod", label: "布林帶期間" },
    { key: "bbMult", label: "標準差倍數" },
  ],
  buyhold: [],
  dca: [{ key: "dcaAmount", label: "每次買進金額（元）" }],
  momentum: [{ key: "momentumPeriod", label: "動能回看期間（日）" }],
  mean_rev: [
    { key: "mrPeriod", label: "均線期間（SMA）" },
    { key: "mrThreshold", label: "進場偏離門檻（%）" },
  ],
  rotation: [{ key: "rotationPeriod", label: "輪動回看期間（日）" }],
  rebalance: [],
  dividend: [],
  gp_model: [
    { key: "gpEntry", label: "進場門檻（上漲機率 ≥）" },
    { key: "gpExit", label: "出場門檻（上漲機率 ≤）" },
  ],
};

// Phase 4: stop-loss / take-profit is an exit overlay that can be
// attached to any signal strategy — not a template of its own. Its
// two parameters join a strategy's parameter list whenever the
// overlay is enabled, so grid search / walk-forward / robustness can
// sweep them like any other parameter.
const STOP_PARAM_LABELS: Array<{ key: keyof StrategyParams; label: string }> =
  [
    { key: "stopLossPct", label: "停損幅度（%）" },
    { key: "takeProfitPct", label: "停利幅度（%）" },
  ];

const SIGNAL_STRATEGIES = new Set<StrategyId>([
  "ma_cross",
  "rsi",
  "macd",
  "bbands",
  "momentum",
  "mean_rev",
  "gp_model",
]);

const MULTI_STRATEGIES = new Set<StrategyId>(["rotation", "rebalance"]);

function paramLabelsFor(
  strategy: StrategyId,
  stopEnabled: boolean,
): Array<{ key: keyof StrategyParams; label: string }> {
  const base = STRATEGY_PARAM_LABELS[strategy];
  return stopEnabled && SIGNAL_STRATEGIES.has(strategy)
    ? [...base, ...STOP_PARAM_LABELS]
    : base;
}

/** Non-numeric strategy configuration shared by the four research
 *  actions: the stop overlay switch, DCA frequency, and the basket
 *  configuration for the two portfolio strategies. */
type StrategyConfig = {
  stopEnabled: boolean;
  dcaFreq: "monthly" | "weekly";
  basket: string[];
  weights: Array<{ symbol: string; weightPct: number }>;
  rebalanceFreq: "monthly" | "quarterly";
  /** Trading rules: odd-lot buys allowed (default false = whole
   *  lots, preserving pre-rules backtest numbers). */
  allowOddLot: boolean;
  /** Trading rules: use corporate-action-adjusted prices (default
   *  true); false = raw exchange prices. */
  useAdjusted: boolean;
  /** Layer 2 (real mode): master switch, default false — off means
   *  every simulator behaves exactly as before. */
  realMode: boolean;
  /** Real mode: commission discount multiplier (0.6 = 六折）. */
  feeDiscount: number;
  /** Real mode: fixed slippage, basis points. */
  slippageBps: number;
  /** Real mode: volume-share cap, % of the session's volume. */
  volumeLimitPct: number;
  /** Real mode: settlement rule — "loose" (default; sale proceeds
   *  usable for buys immediately, like most Taiwan brokers) or
   *  "strict" (T+2: proceeds usable two sessions after the sale). */
  settlementRule: "loose" | "strict";
};

const DEFAULT_ROTATION_BASKET = ["0050", "0056", "00878", "00919", "006208"];
const DEFAULT_REBALANCE_WEIGHTS = [
  { symbol: "0050", weightPct: 60 },
  { symbol: "00679B", weightPct: 40 },
];

function weightsMapOf(
  weights: Array<{ symbol: string; weightPct: number }>,
): Map<string, number> {
  return new Map(weights.map((w) => [w.symbol, w.weightPct / 100]));
}

// --- Index OHLC by month, cached ------------------------------------------

function parseIndexMonth(payload: { data?: string[][] } | null): IndexOhlcDay[] {
  const days: IndexOhlcDay[] = [];
  for (const row of payload?.data ?? []) {
    const rawDate = (row[0] ?? "").trim();
    const open = parseNum(row[1]);
    const high = parseNum(row[2]);
    const low = parseNum(row[3]);
    const close = parseNum(row[4]);
    if (!rawDate || open == null || high == null || low == null || close == null) {
      continue;
    }
    const parts = rawDate.split("/");
    if (parts.length !== 3) continue;
    const iso = `${Number(parts[0]) + 1911}-${parts[1]}-${parts[2]}`;
    days.push({ date: iso, open, high, low, close });
  }
  return days;
}

// The durable cache is the index_history table: a past month with
// rows present is complete and never refetched; fetched months are
// written per batch, so even a first full-history fill that runs
// long leaves its progress stored and the next call resumes where
// it stopped. The current month is refreshed on use (its table
// gains sessions as the month progresses).

async function fetchIndexOhlcWindow(
  ctx: Ctx,
  fromIso: string,
  toIso: string,
): Promise<IndexOhlcDay[]> {
  const db = ctx.db<typeof schema>();
  const params: string[] = [];
  const paramYm = new Map<string, string>();
  {
    // The exchange's floor is 1999-01; a warmup start before that
    // clamps to the floor instead of ending the scan.
    const startYm =
      fromIso.slice(0, 7) < "1999-01" ? "1999-01" : fromIso.slice(0, 7);
    const cursor = new Date(`${startYm}-01T00:00:00`);
    const endYm = toIso.slice(0, 7);
    while (true) {
      const ym = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`;
      if (ym > endYm) break;
      const param = `${cursor.getFullYear()}${String(cursor.getMonth() + 1).padStart(2, "0")}01`;
      params.push(param);
      paramYm.set(param, ym);
      cursor.setMonth(cursor.getMonth() + 1);
    }
  }
  const now = new Date();
  const currentYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const rangeStart = `${paramYm.get(params[0] ?? "") ?? fromIso.slice(0, 7)}-01`;

  const presentMonths = new Set<string>();
  const stored = await db
    .select({ date: schema.indexHistory.date })
    .from(schema.indexHistory)
    .where(
      and(
        gte(schema.indexHistory.date, rangeStart),
        lte(schema.indexHistory.date, toIso),
      ),
    );
  for (const r of stored) presentMonths.add(r.date.slice(0, 7));

  const fetchAndStore = async (param: string): Promise<void> => {
    const ym = paramYm.get(param) ?? "";
    try {
      const payload = (await fetchJson(
        `https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST?date=${param}&response=json`,
        15000,
      )) as { data?: string[][] };
      const days = parseIndexMonth(payload);
      if (days.length === 0) return;
      if (ym === currentYm) {
        // The current month gains sessions over time: replace its
        // rows wholesale with the fresh table.
        await db
          .delete(schema.indexHistory)
          .where(
            and(
              gte(schema.indexHistory.date, `${ym}-01`),
              lte(schema.indexHistory.date, `${ym}-31`),
            ),
          );
      }
      await db
        .insert(schema.indexHistory)
        .values(
          days.map((d) => ({
            date: d.date,
            open: d.open,
            high: d.high,
            low: d.low,
            close: d.close,
          })),
        )
        .onConflictDoNothing();
      presentMonths.add(ym);
    } catch {
      // A missed month just shortens the history; the response
      // reports the actual data range, never a padded one.
    }
  };

  const missing = params.filter((p) => {
    const ym = paramYm.get(p) ?? "";
    return ym === currentYm || !presentMonths.has(ym);
  });
  const BATCH = 8;
  for (let i = 0; i < missing.length; i += BATCH) {
    await Promise.all(missing.slice(i, i + BATCH).map(fetchAndStore));
  }
  // Retry pass in gentle batches of 3 for months the parallel burst
  // missed (usually the TWSE WAF block page), same as the mantra
  // backtest's fetcher.
  const stillMissing = params.filter((p) => {
    const ym = paramYm.get(p) ?? "";
    return ym !== currentYm && !presentMonths.has(ym);
  });
  const RETRY_BATCH = 3;
  for (let i = 0; i < stillMissing.length; i += RETRY_BATCH) {
    await Promise.all(stillMissing.slice(i, i + RETRY_BATCH).map(fetchAndStore));
  }

  const rows = await db
    .select()
    .from(schema.indexHistory)
    .where(
      and(
        gte(schema.indexHistory.date, fromIso),
        lte(schema.indexHistory.date, toIso),
      ),
    )
    .orderBy(asc(schema.indexHistory.date));
  return rows.map((r) => ({
    date: r.date,
    open: r.open,
    high: r.high,
    low: r.low,
    close: r.close,
  }));
}

// --- OTC per-stock OHLC bars (~66 sessions) --------------------------------

const otcStrategyBarsCache = new Map<
  string,
  { at: number; bars: FocusBar[] }
>();

async function fetchOtcStrategyBars(
  symbol: string,
  latestIso: string,
): Promise<FocusBar[]> {
  const key = `${symbol}:${latestIso.slice(0, 7)}`;
  const hit = otcStrategyBarsCache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.bars;
  const byDate = new Map<string, FocusBar>();
  const cursor = new Date(`${latestIso}T00:00:00`);
  let scanned = 0;
  while (byDate.size < 66 && scanned < 150) {
    const batch: string[] = [];
    while (batch.length < 6 && scanned < 150) {
      const iso = toIsoLocal(cursor);
      const dow = cursor.getDay();
      cursor.setDate(cursor.getDate() - 1);
      scanned += 1;
      if (dow === 0 || dow === 6) continue;
      batch.push(iso);
    }
    await Promise.all(
      batch.map(async (iso) => {
        try {
          const data = (await fetchJson(TPEX_DAY_URL(rocSlashOf(iso)), 25000, {
            Referer: TPEX_DAY_REFERER,
          })) as { tables?: Array<{ data?: string[][] }> };
          const row = (data.tables?.[0]?.data ?? []).find(
            (r) => (r[0] ?? "").trim() === symbol,
          );
          if (!row) return;
          const close = parseNum(row[2]);
          if (close == null || close <= 0) return;
          byDate.set(iso, {
            date: iso,
            open: parseNum(row[4]),
            high: parseNum(row[5]),
            low: parseNum(row[6]),
            close,
            changePct: null,
            volumeLots: null,
            // TPEx daily table field 8 = 成交股數 (shares).
            volumeShares: parseNum(row[8]),
          });
        } catch {
          // one missing session just shortens the series
        }
      }),
    );
  }
  const bars = [...byDate.values()].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  otcStrategyBarsCache.set(key, { at: Date.now(), bars });
  return bars;
}

// Grid-search prewarm for the OTC symbols: fetchOtcStrategyBars
// scans ~66 daily TPEx tables per symbol, and each table takes
// seconds to arrive, so broadcasting over the three OTC watchlist
// symbols one by one stacks three slow scans and can exceed the
// action time limit. The three symbols need the SAME day tables, so
// the grid handler first fetches each date once — in wider parallel
// batches, stopping as soon as every missing symbol has its 66
// sessions, mirroring fetchOtcStrategyBars' scan window and row
// parsing exactly — and stores the per-symbol bars in the same
// otcStrategyBarsCache the normal path reads. Best effort: on any
// failure nothing is stored and the normal per-symbol path runs.
async function prewarmOtcGridBars(ctx: Ctx, symbols: string[]): Promise<void> {
  const wanted = symbols.filter((s) => OTC_SYMBOLS.has(s));
  if (wanted.length === 0) return;
  try {
    const marketSnap = await loadMarket(ctx);
    const latestIso = marketSnap?.tradeDate || taipeiNowParts().today;
    const keyOf = (s: string): string => `${s}:${latestIso.slice(0, 7)}`;
    const missing = wanted.filter((s) => {
      const hit = otcStrategyBarsCache.get(keyOf(s));
      return !(hit && Date.now() - hit.at < 30 * 60 * 1000);
    });
    if (missing.length === 0) return;

    // Candidate weekdays, newest first, over the same 150-calendar-
    // day scan window fetchOtcStrategyBars uses.
    const dates: string[] = [];
    {
      const cursor = new Date(`${latestIso}T00:00:00`);
      let scanned = 0;
      while (scanned < 150) {
        const iso = toIsoLocal(cursor);
        const dow = cursor.getDay();
        cursor.setDate(cursor.getDate() - 1);
        scanned += 1;
        if (dow === 0 || dow === 6) continue;
        dates.push(iso);
      }
    }
    const bySymbol = new Map<string, Map<string, FocusBar>>(
      missing.map((s) => [s, new Map<string, FocusBar>()]),
    );
    const BATCH = 18;
    for (let i = 0; i < dates.length; i += BATCH) {
      const allFull = missing.every(
        (s) => (bySymbol.get(s)?.size ?? 0) >= 66,
      );
      if (allFull) break;
      await Promise.all(
        dates.slice(i, i + BATCH).map(async (iso) => {
          try {
            const data = (await fetchJson(
              TPEX_DAY_URL(rocSlashOf(iso)),
              25000,
              { Referer: TPEX_DAY_REFERER },
            )) as { tables?: Array<{ data?: string[][] }> };
            const rows = data.tables?.[0]?.data ?? [];
            for (const s of missing) {
              const m = bySymbol.get(s);
              if (!m || m.has(iso)) continue;
              const row = rows.find((r) => (r[0] ?? "").trim() === s);
              if (!row) continue;
              const close = parseNum(row[2]);
              if (close == null || close <= 0) continue;
              m.set(iso, {
                date: iso,
                open: parseNum(row[4]),
                high: parseNum(row[5]),
                low: parseNum(row[6]),
                close,
                changePct: null,
                volumeLots: null,
                volumeShares: parseNum(row[8]),
              });
            }
          } catch {
            // one missing session just shortens the series
          }
        }),
      );
    }
    for (const s of missing) {
      const bars = [...(bySymbol.get(s)?.values() ?? [])].sort((a, b) =>
        a.date.localeCompare(b.date),
      );
      if (bars.length > 0) {
        otcStrategyBarsCache.set(keyOf(s), { at: Date.now(), bars });
      }
    }
  } catch {
    // Best effort only — the normal per-symbol path still runs.
  }
}

// --- Trading rules: tick kind, corporate actions, price adjustment ---
//
// The zipline-style market-rules layer over the existing pipelines:
//   - Tick kind: codes starting with "00" are ETFs (beneficiary
//     certificates, two tick bands); everything else is a stock
//     (six bands). The TAIEX index itself has no tick / limit rules.
//   - Corporate actions live in the corporate_actions table, synced
//     by ensureCorporateActions: the user-confirmed 00662 1-for-5
//     split (effective 2026-11-17) plus one cash-dividend row per
//     calendar ex-dividend record that carries an amount (the same
//     records loadDividendRecords reads). The proposed 006208
//     1-for-7 split is deliberately absent — it is not effective
//     yet (beneficiaries' meeting 2026-12-18).
//   - Adjustment: sessions before an action's date are restated —
//     splits divide OHLC by the ratio, cash dividends subtract the
//     per-share amount. Backtests default to adjusted prices;
//     callers can ask for raw prices instead. The dividend
//     strategy adjusts splits only (it models cash dividends
//     explicitly, so subtracting them too would double-count).

function tickKindOf(symbol: string): TickKind | null {
  if (symbol === "t00") return null;
  return symbol.startsWith("00") ? "etf" : "stock";
}

type CorpActionRow = {
  symbol: string;
  actionDate: string;
  kind: string;
  ratio: number | null;
  cashAmount: number | null;
  source: string;
  note: string | null;
};

let corporateActionsSyncedAt = 0;

async function ensureCorporateActions(ctx: Ctx): Promise<void> {
  // Sync at most once per 30 minutes per server process; the
  // underlying sources (one seed row + the calendar table) change
  // rarely, and every strategy action calls this first. The
  // timestamp is stamped up front to keep concurrent callers out,
  // but RESET on failure so a transient error retries on the next
  // call instead of leaving the table empty for the whole window
  // (the 2026-11-30 inspection found the table at 0 rows while the
  // adjuster reads it as its only source).
  if (Date.now() - corporateActionsSyncedAt < 30 * 60 * 1000) return;
  corporateActionsSyncedAt = Date.now();
  try {
    await syncCorporateActions(ctx);
  } catch {
    corporateActionsSyncedAt = 0;
  }
}

async function syncCorporateActions(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const existing = await db
    .select({
      symbol: schema.corporateActions.symbol,
      actionDate: schema.corporateActions.actionDate,
      kind: schema.corporateActions.kind,
    })
    .from(schema.corporateActions);
  const have = new Set(
    existing.map((r) => `${r.symbol}|${r.actionDate}|${r.kind}`),
  );
  const inserts: Array<typeof schema.corporateActions.$inferInsert> = [];
  const add = (row: typeof schema.corporateActions.$inferInsert): void => {
    const key = `${row.symbol}|${row.actionDate}|${row.kind}`;
    if (have.has(key)) return;
    have.add(key);
    inserts.push(row);
  };
  // Seed: 00662 富邦 NASDAQ-100 1 拆 5, effective 2026-11-17
  // (user-confirmed). 006208's proposed 1-for-7 is NOT seeded.
  // The split seed is inserted FIRST, on its own, so a failure in
  // the calendar-dividend pass below can never leave the table
  // without the one row the price adjuster depends on. (The same
  // row is also seeded by migration 0012 for databases that have
  // never run a strategy action.)
  add({
    symbol: "00662",
    actionDate: "2026-11-17",
    kind: "split",
    ratio: 5,
    cashAmount: null,
    source: "使用者確認（2026-11-30）",
    note: "1 拆 5（每 1 股拆為 5 股），2026-11-17 生效",
  });
  if (inserts.length > 0) {
    await db.insert(schema.corporateActions).values(inserts);
    inserts.length = 0;
  }
  // Cash dividends from the calendar's own ex-dividend records.
  // Per-symbol: one symbol's calendar read failing must not abort
  // the whole sync (it previously could, leaving the table empty).
  for (const symbol of NAME_BY_SYMBOL.keys()) {
    let coverage: Awaited<ReturnType<typeof loadDividendRecords>>;
    try {
      coverage = await loadDividendRecords(ctx, symbol);
    } catch {
      continue;
    }
    for (const rec of coverage.records) {
      add({
        symbol,
        actionDate: rec.date,
        kind: "cash_dividend",
        ratio: null,
        cashAmount: rec.amountPerShare,
        source: "行事曆除息事件（證交所／櫃買中心除權除息預告＋使用者確認紀錄）",
        note: `現金股利每股 NT$${rec.amountPerShare}`,
      });
    }
  }
  if (inserts.length > 0) {
    await db.insert(schema.corporateActions).values(inserts);
  }
}

async function getCorporateActions(
  ctx: Ctx,
  symbol: string,
): Promise<CorpActionRow[]> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.corporateActions)
    .where(eq(schema.corporateActions.symbol, symbol))
    .orderBy(asc(schema.corporateActions.actionDate));
  return rows.map((r) => ({
    symbol: r.symbol,
    actionDate: r.actionDate,
    kind: r.kind,
    ratio: r.ratio,
    cashAmount: r.cashAmount,
    source: r.source,
    note: r.note,
  }));
}

type BarRow = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Traded volume in shares; null where the source has none
   *  (the TAIEX index history). Feeds the layer-2 volume models. */
  volume?: number | null;
};

/** Display shape for one corporate action (strategy responses). */
function corpActionOut(a: CorpActionRow): {
  date: string;
  kind: string;
  label: string;
  detail: string;
  source: string;
} {
  return {
    date: a.actionDate,
    kind: a.kind,
    label:
      a.kind === "split"
        ? `股票分割 1 拆 ${a.ratio ?? "—"}`
        : "除息（現金股利）",
    detail:
      a.note ??
      (a.kind === "split"
        ? `比例 ${a.ratio ?? "—"}`
        : `每股 NT$${a.cashAmount ?? "—"}`),
    source: a.source,
  };
}

/** Restates pre-action sessions for the given corporate actions. */
function adjustRowsForActions(
  rows: BarRow[],
  actions: CorpActionRow[],
  includeCash: boolean,
): BarRow[] {
  if (actions.length === 0) return rows;
  const sorted = [...actions].sort((a, b) =>
    b.actionDate.localeCompare(a.actionDate),
  );
  const out = rows.map((r) => ({ ...r }));
  for (const a of sorted) {
    for (const r of out) {
      if (r.date >= a.actionDate) continue;
      if (a.kind === "split" && a.ratio != null && a.ratio > 0) {
        r.open /= a.ratio;
        r.high /= a.ratio;
        r.low /= a.ratio;
        r.close /= a.ratio;
      } else if (
        a.kind === "cash_dividend" &&
        includeCash &&
        a.cashAmount != null &&
        a.cashAmount > 0
      ) {
        r.open = Math.max(r.open - a.cashAmount, 0.01);
        r.high = Math.max(r.high - a.cashAmount, 0.01);
        r.low = Math.max(r.low - a.cashAmount, 0.01);
        r.close = Math.max(r.close - a.cashAmount, 0.01);
      }
    }
  }
  return out;
}

// --- Backtest plumbing ------------------------------------------------------

function shiftIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  return toIsoLocal(d);
}

type StrategyBarsResult = {
  rows: Array<{
    date: string;
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number | null;
  }>;
  isIndex: boolean;
  name: string;
  historyNote: string;
};

async function loadStrategyBars(
  ctx: Ctx,
  symbol: string,
  fromIso: string,
  toIso: string,
  adjustMode: "full" | "splitOnly" | "none" = "full",
): Promise<StrategyBarsResult> {
  const finish = async (
    result: StrategyBarsResult,
  ): Promise<StrategyBarsResult> => {
    if (result.isIndex || adjustMode === "none") return result;
    const actions = await getCorporateActions(ctx, symbol);
    // Only actions already effective inside the data span restate
    // prices: the calendar also carries FUTURE ex-dividend forecasts
    // (e.g. 2330's 2026-12-10), and shifting every earlier price for
    // a dividend that has not gone ex yet would misstate the traded
    // prices. Future actions still appear in the action list.
    const lastDate = result.rows[result.rows.length - 1]?.date ?? "";
    const effective = actions.filter((a) => a.actionDate <= lastDate);
    if (effective.length === 0) return result;
    return {
      ...result,
      rows: adjustRowsForActions(
        result.rows,
        effective,
        adjustMode === "full",
      ),
    };
  };
  if (symbol === "t00") {
    // 400 extra days of warmup so a 250-period slow MA is already
    // defined when the run window opens.
    const days = await fetchIndexOhlcWindow(ctx, shiftIso(fromIso, -400), toIso);
    return {
      // The index history carries no volume column: layer-2 volume
      // models do not apply to the index (fixed-bps slippage only).
      rows: days.map((d) => ({ ...d, volume: null })),
      isIndex: true,
      name: "加權指數",
      historyNote:
        "加權指數逐日 OHLC：證交所發行量加權股價指數歷史資料（MI_5MINS_HIST 月表），1999 年起",
    };
  }
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const marketSnap = await loadMarket(ctx);
  const quotes = await latestQuoteBySymbol(ctx);
  const quote = quotes.get(symbol) ?? null;
  const latestIso =
    marketSnap?.tradeDate || quote?.tradeDate || taipeiNowParts().today;
  if (OTC_SYMBOLS.has(symbol)) {
    const bars = await fetchOtcStrategyBars(symbol, latestIso);
    return finish({
      rows: bars
        .filter((b) => b.close > 0)
        .map((b) => ({
          date: b.date,
          open: b.open ?? b.close,
          high: b.high ?? b.close,
          low: b.low ?? b.close,
          close: b.close,
          volume: b.volumeShares ?? null,
        })),
      isIndex: false,
      name,
      historyNote:
        "櫃買個股逐日 OHLC：櫃買中心每日收盤行情（近 66 個交易日）",
    });
  }
  const bars = await fetchListedFocusBars(symbol, latestIso);
  return finish({
    rows: bars
      .filter((b) => b.close > 0)
      .map((b) => ({
        date: b.date,
        open: b.open ?? b.close,
        high: b.high ?? b.close,
        low: b.low ?? b.close,
        close: b.close,
        volume:
          b.volumeShares ??
          (b.volumeLots != null ? b.volumeLots * 1000 : null),
      })),
    isIndex: false,
    name,
    historyNote:
      "上市個股逐日 OHLC：證交所 STOCK_DAY 月報（近 7 個月）",
  });
}

// --- Seasonality analysis ---------------------------------------------------
// Monthly seasonality for the TAIEX and the 32 watchlist stocks: per-
// calendar-month return statistics over complete years, plus an
// exhaustive search for the "hold only in these months" combination
// with the highest compounded return at each round-trip count
// (1 / 2 / 3 blocks of consecutive months per year; a block wraps the
// year boundary, so Nov–Feb counts as one round trip). Months outside
// the combination earn 0% (cash), no fees — the same zero-fee
// convention as the mantra ledger, disclosed on the page together
// with the overfitting warning.
// Sources: TAIEX month-end closes come from the durable index_history
// cache (TWSE MI_5MINS_HIST, 1999→) with Yahoo Finance ^TWII monthly
// bars filling any months the cache is missing (the TWSE tables fail
// intermittently); per-stock month closes come from Yahoo Finance
// monthly bars (adjclose — dividend/split-adjusted — falling back to
// close), one request per symbol, cached in memory for 12 hours. The
// current, still-incomplete month is excluded. Yahoo's monthly bars
// are not split-consistent across their whole history (0050, below),
// so every fetched series passes through repairMonthlyScaleBreaks
// before any return is computed from it.

type MonthClose = { ym: string; close: number };

type YahooMonthly = { months: MonthClose[]; repairNotes: string[] };

// Yahoo's monthly bars carry a scale seam where a later split was
// applied to only part of the history: 0050's series switches scale
// at 2014-01 — bars before it were never adjusted for the 2025 1:4
// split, bars from it on were (verified 2026-12-01 against TWSE
// STOCK_DAY: the 2014-02 month-end raw close is NT$58.30, exactly
// Yahoo's 14.575 × 4; the 2014-01 seam ratio is 0.2453, which
// fabricated a −75.47% month that poisoned every January statistic,
// the buy-and-hold total and the combination search). Repair rule: a
// month-over-month jump beyond ±40% whose implied factor snaps to a
// whole number (2–10, within 5%) and whose new level persists (the
// following month does not jump back by the same factor) is a scale
// seam, not a market move — rescale every earlier month by the
// snapped factor so all returns are computed on one scale. Genuine
// crash / rally months never snap to a whole-number factor (checked
// across the whole watchlist on 2026-12-01: the worst genuine months,
// e.g. 2891 2008-10 −44.8% and 2317 2000-01 −46.8%, sit 6–20% away
// from any integer factor) and are left untouched. Each repair is
// reported in repairNotes and disclosed on the page via sourceNote.
function repairMonthlyScaleBreaks(input: MonthClose[]): YahooMonthly {
  const months = input.map((m) => ({ ...m }));
  const notes: string[] = [];
  for (let i = 1; i < months.length; i++) {
    const prev = months[i - 1];
    const cur = months[i];
    if (!prev || !cur || prev.close <= 0 || cur.close <= 0) continue;
    const ratio = cur.close / prev.close;
    if (Math.abs(ratio - 1) <= 0.4) continue;
    const k = ratio > 1 ? ratio : 1 / ratio;
    const snapped = Math.round(k);
    if (snapped < 2 || snapped > 10) continue;
    if (Math.abs(k - snapped) / snapped > 0.05) continue;
    const next = months[i + 1];
    if (next && next.close > 0) {
      const back = next.close / cur.close;
      if (Math.abs(back - 1) > 0.4) {
        const kb = back > 1 ? back : 1 / back;
        if (Math.abs(kb - snapped) / snapped <= 0.05) continue;
      }
    }
    const mult = ratio > 1 ? snapped : 1 / snapped;
    for (let j = 0; j < i; j++) {
      const m = months[j];
      if (m) m.close *= mult;
    }
    notes.push(
      `資料校正：Yahoo 月線在 ${cur.ym} 前後有約 ${snapped} 倍的尺度斷點（分割調整不一致），${cur.ym} 之前的月收盤已換算至同一尺度`,
    );
  }
  return { months, repairNotes: notes };
}

const yahooMonthlyCache = new Map<
  string,
  { at: number; data: YahooMonthly }
>();
const YAHOO_MONTHLY_CACHE_MS = 12 * 60 * 60 * 1000;

async function fetchYahooMonthlyCloses(
  symbol: string,
): Promise<YahooMonthly> {
  const suffix = OTC_SYMBOLS.has(symbol) ? "TWO" : "TW";
  return fetchYahooMonthlyByTicker(`${symbol}.${suffix}`, symbol);
}

async function fetchYahooMonthlyByTicker(
  ticker: string,
  cacheKey: string,
): Promise<YahooMonthly> {
  const hit = yahooMonthlyCache.get(cacheKey);
  if (hit && Date.now() - hit.at < YAHOO_MONTHLY_CACHE_MS) return hit.data;
  const payload = (await fetchJson(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=max&interval=1mo`,
    20000,
  )) as {
    chart?: {
      result?: Array<{
        timestamp?: number[];
        indicators?: {
          quote?: Array<{ close?: Array<number | null> }>;
          adjclose?: Array<{ adjclose?: Array<number | null> }>;
        };
      }>;
    };
  };
  const result = payload.chart?.result?.[0];
  const stamps = result?.timestamp ?? [];
  const closes = result?.indicators?.quote?.[0]?.close ?? [];
  const adjs = result?.indicators?.adjclose?.[0]?.adjclose ?? [];
  const nowYm = taipeiNowParts().today.slice(0, 7);
  const byYm = new Map<string, number>();
  for (let i = 0; i < stamps.length; i++) {
    const ts = stamps[i];
    if (ts == null) continue;
    const adj = adjs[i];
    const raw = closes[i];
    const close =
      adj != null && Number.isFinite(adj) && adj > 0
        ? adj
        : raw != null && Number.isFinite(raw) && raw > 0
          ? raw
          : null;
    if (close == null) continue;
    const ym = tzDateIso(ts, "Asia/Taipei").slice(0, 7);
    if (ym >= nowYm) continue; // the current month has not ended yet
    byYm.set(ym, close);
  }
  const rawMonths = [...byYm.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([ym, close]) => ({ ym, close }));
  const data = repairMonthlyScaleBreaks(rawMonths);
  if (data.months.length > 0) {
    yahooMonthlyCache.set(cacheKey, { at: Date.now(), data });
  }
  return data;
}

async function fetchIndexMonthlyCloses(ctx: Ctx): Promise<MonthClose[]> {
  const days = await fetchIndexOhlcWindow(
    ctx,
    "1999-01-01",
    taipeiNowParts().today,
  );
  // Days ascend, so the last write per year-month is the month-end close.
  const twse = new Map<string, number>();
  for (const d of days) twse.set(d.date.slice(0, 7), d.close);
  // The TWSE monthly tables fail intermittently (HiNetCDN 502s inside
  // the loader's parallel bursts), which can leave whole years
  // missing from the cache; Yahoo's ^TWII monthly bars — verified to
  // match the official month-end closes mid-series (2020-02: 11,292.17,
  // 2020-03: 9,708.06) — fill the gaps. TWSE values win wherever the
  // cache has them, which in practice covers the recent years,
  // including the latest month (Yahoo's newest complete monthly bar
  // can lag its final session).
  const yahoo = await fetchYahooMonthlyByTicker("^TWII", "^TWII").catch(
    () => ({ months: [] as MonthClose[], repairNotes: [] as string[] }),
  );
  const nowYm = taipeiNowParts().today.slice(0, 7);
  const merged = new Map<string, number>();
  for (const m of yahoo.months) {
    if (m.ym >= "1999-01" && m.ym < nowYm) merged.set(m.ym, m.close);
  }
  for (const [ym, close] of twse) {
    if (ym >= "1999-01" && ym < nowYm) merged.set(ym, close);
  }
  return [...merged.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([ym, close]) => ({ ym, close }));
}

function nextYm(ym: string): string {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  return m === 12
    ? `${y + 1}-01`
    : `${y}-${String(m + 1).padStart(2, "0")}`;
}

const seasonalityMonthStatOut = z.object({
  month: z.number(),
  samples: z.number(),
  avgPct: z.number().nullable(),
  medianPct: z.number().nullable(),
  winRatePct: z.number().nullable(),
  bestPct: z.number().nullable(),
  worstPct: z.number().nullable(),
  compoundPct: z.number().nullable(),
});

const seasonalityComboOut = z.object({
  months: z.array(z.number()),
  blocks: z.number(),
  tradesPerYear: z.number(),
  totalPct: z.number(),
  annualPct: z.number(),
  yearsBeatPct: z.number(),
  positiveYearsPct: z.number(),
  worstYearPct: z.number(),
});

const seasonalityResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  isIndex: z.boolean(),
  sourceNote: z.string(),
  dataFrom: z.string().nullable(),
  dataTo: z.string().nullable(),
  completeYears: z.array(z.number()),
  monthStats: z.array(seasonalityMonthStatOut),
  yearRows: z.array(
    z.object({
      year: z.number(),
      months: z.array(z.number().nullable()),
      yearPct: z.number().nullable(),
    }),
  ),
  buyHold: z
    .object({ totalPct: z.number(), annualPct: z.number() })
    .nullable(),
  combos: z.array(seasonalityComboOut),
});
type SeasonalityOut = z.infer<typeof seasonalityResponse>;

async function computeSeasonality(
  ctx: Ctx,
  symbol: string,
  yearsBack: number,
): Promise<SeasonalityOut> {
  const isIndex = symbol === "t00";
  const name = isIndex
    ? "加權指數"
    : (NAME_BY_SYMBOL.get(symbol) ?? symbol);
  const fail = (message: string): SeasonalityOut => ({
    ok: false,
    message,
    symbol,
    name,
    isIndex,
    sourceNote: "",
    dataFrom: null,
    dataTo: null,
    completeYears: [],
    monthStats: [],
    yearRows: [],
    buyHold: null,
    combos: [],
  });
  if (!isIndex && !NAME_BY_SYMBOL.has(symbol)) {
    return fail(`標的「${symbol}」不在 32 檔觀察名單內。`);
  }
  const fetched = isIndex
    ? {
        months: await fetchIndexMonthlyCloses(ctx),
        repairNotes: [] as string[],
      }
    : await fetchYahooMonthlyCloses(symbol);
  const months = fetched.months;
  if (months.length < 13) {
    return fail(
      `「${name}」的月線資料不足（僅 ${months.length} 個月），無法計算季節性。`,
    );
  }
  // Monthly returns, only across consecutive months.
  type MonthReturn = { year: number; month: number; ret: number };
  const rets: MonthReturn[] = [];
  for (let i = 1; i < months.length; i++) {
    const prev = months[i - 1];
    const cur = months[i];
    if (!prev || !cur || nextYm(prev.ym) !== cur.ym || prev.close <= 0) {
      continue;
    }
    rets.push({
      year: Number(cur.ym.slice(0, 4)),
      month: Number(cur.ym.slice(5, 7)),
      ret: cur.close / prev.close - 1,
    });
  }
  // Complete years = all 12 monthly returns present.
  const byYear = new Map<number, Map<number, number>>();
  for (const r of rets) {
    let y = byYear.get(r.year);
    if (!y) {
      y = new Map();
      byYear.set(r.year, y);
    }
    y.set(r.month, r.ret);
  }
  const allComplete = [...byYear.entries()]
    .filter(([, m]) => m.size === 12)
    .map(([y]) => y)
    .sort((a, b) => a - b);
  const completeYears =
    yearsBack > 0 ? allComplete.slice(-yearsBack) : allComplete;
  if (completeYears.length === 0) {
    return fail(
      `「${name}」沒有完整的 12 個月年度資料（上市時間太短），無法計算季節性。`,
    );
  }
  const yearSet = new Set(completeYears);
  const winRets = rets.filter((r) => yearSet.has(r.year));

  const pct = (frac: number): number => Math.round(frac * 10000) / 100;
  const monthStats: SeasonalityOut["monthStats"] = [];
  for (let m = 1; m <= 12; m++) {
    const vals = winRets
      .filter((r) => r.month === m)
      .map((r) => r.ret)
      .sort((a, b) => a - b);
    if (vals.length === 0) {
      monthStats.push({
        month: m,
        samples: 0,
        avgPct: null,
        medianPct: null,
        winRatePct: null,
        bestPct: null,
        worstPct: null,
        compoundPct: null,
      });
      continue;
    }
    const mid = Math.floor(vals.length / 2);
    const median =
      vals.length % 2 === 1
        ? (vals[mid] ?? 0)
        : ((vals[mid - 1] ?? 0) + (vals[mid] ?? 0)) / 2;
    monthStats.push({
      month: m,
      samples: vals.length,
      avgPct: pct(vals.reduce((s, v) => s + v, 0) / vals.length),
      medianPct: pct(median),
      winRatePct: pct(vals.filter((v) => v > 0).length / vals.length),
      bestPct: pct(vals[vals.length - 1] ?? 0),
      worstPct: pct(vals[0] ?? 0),
      compoundPct: pct(vals.reduce((s, v) => s * (1 + v), 1) - 1),
    });
  }

  const yearRows: SeasonalityOut["yearRows"] = completeYears.map((y) => {
    const ym = byYear.get(y);
    const cells: Array<number | null> = [];
    let yearFrac: number | null = null;
    if (ym) {
      let acc = 1;
      for (let m = 1; m <= 12; m++) {
        const r = ym.get(m);
        cells.push(r == null ? null : pct(r));
        if (r != null) acc *= 1 + r;
      }
      yearFrac = acc - 1;
    } else {
      for (let m = 1; m <= 12; m++) cells.push(null);
    }
    return {
      year: y,
      months: cells,
      yearPct: yearFrac == null ? null : pct(yearFrac),
    };
  });

  const bhYearFrac = new Map<number, number>();
  let bhTotal = 1;
  for (const y of completeYears) {
    const ym = byYear.get(y);
    if (!ym) continue;
    let acc = 1;
    for (let m = 1; m <= 12; m++) acc *= 1 + (ym.get(m) ?? 0);
    bhYearFrac.set(y, acc - 1);
    bhTotal *= acc;
  }
  const nYears = completeYears.length;
  const buyHold = {
    totalPct: pct(bhTotal - 1),
    annualPct: pct(Math.pow(bhTotal, 1 / nYears) - 1),
  };

  // Exhaustive subset search: for each round-trip count (circular
  // blocks of consecutive months), the subset with the highest
  // compounded return over the window's complete years.
  const combos: SeasonalityOut["combos"] = [];
  if (nYears >= 3) {
    const bestByBlocks = new Map<
      number,
      { mask: number; total: number; yearFracs: number[] }
    >();
    for (let mask = 1; mask < 4096; mask++) {
      let pop = 0;
      let blocks = 0;
      for (let m = 0; m < 12; m++) {
        if (mask & (1 << m)) {
          pop++;
          const prevBit = mask & (1 << ((m + 11) % 12));
          if (!prevBit) blocks++;
        }
      }
      if (pop === 12 || pop > 8 || blocks < 1 || blocks > 3) continue;
      let total = 1;
      const yearFracs: number[] = [];
      for (const y of completeYears) {
        const ym = byYear.get(y);
        if (!ym) continue;
        let acc = 1;
        for (let m = 1; m <= 12; m++) {
          if (mask & (1 << (m - 1))) acc *= 1 + (ym.get(m) ?? 0);
        }
        yearFracs.push(acc - 1);
        total *= acc;
      }
      const cur = bestByBlocks.get(blocks);
      if (!cur || total > cur.total) {
        bestByBlocks.set(blocks, { mask, total, yearFracs });
      }
    }
    for (const blocks of [1, 2, 3]) {
      const best = bestByBlocks.get(blocks);
      if (!best) continue;
      const comboMonths: number[] = [];
      for (let m = 1; m <= 12; m++) {
        if (best.mask & (1 << (m - 1))) comboMonths.push(m);
      }
      const beat = best.yearFracs.filter(
        (f, i) => f > (bhYearFrac.get(completeYears[i] ?? 0) ?? 0),
      ).length;
      combos.push({
        months: comboMonths,
        blocks,
        tradesPerYear: blocks * 2,
        totalPct: pct(best.total - 1),
        annualPct: pct(Math.pow(best.total, 1 / nYears) - 1),
        yearsBeatPct: pct(beat / Math.max(1, best.yearFracs.length)),
        positiveYearsPct: pct(
          best.yearFracs.filter((f) => f > 0).length /
            Math.max(1, best.yearFracs.length),
        ),
        worstYearPct: pct(Math.min(...best.yearFracs)),
      });
    }
  }

  return {
    ok: true,
    message:
      nYears >= 3
        ? ""
        : `完整年度僅 ${nYears} 年（少於 3 年），只列每月統計，不做最佳組合搜尋。`,
    symbol,
    name,
    isIndex,
    sourceNote:
      (isIndex
        ? "加權指數月末收盤：證交所發行量加權股價指數歷史資料（MI_5MINS_HIST）快取為主，缺月以 Yahoo Finance ^TWII 月線補齊；價格指數不含配息"
        : "個股月末收盤：Yahoo Finance 月線還原收盤（adjclose，含配息與分割調整）") +
      (fetched.repairNotes.length > 0
        ? `；${fetched.repairNotes.join("；")}`
        : ""),
    dataFrom: months[0]?.ym ?? null,
    dataTo: months[months.length - 1]?.ym ?? null,
    completeYears,
    monthStats,
    yearRows,
    buyHold,
    combos,
  };
}

const strategyStatsOut = z.object({
  startDate: z.string(),
  endDate: z.string(),
  periodDays: z.number(),
  tradingDays: z.number(),
  startValue: z.number(),
  endValue: z.number(),
  totalReturnPct: z.number(),
  benchmarkReturnPct: z.number().nullable(),
  maxDrawdownPct: z.number(),
  maxDrawdownDays: z.number(),
  totalTrades: z.number(),
  winRatePct: z.number().nullable(),
  bestTradePct: z.number().nullable(),
  worstTradePct: z.number().nullable(),
  avgWinPct: z.number().nullable(),
  avgLossPct: z.number().nullable(),
  profitFactor: z.number().nullable(),
  expectancy: z.number().nullable(),
  sharpe: z.number().nullable(),
  sortino: z.number().nullable(),
  calmar: z.number().nullable(),
  omega: z.number().nullable(),
});

// Layer 2 (real mode): the order log and cost summary shared by the
// strategy responses. Empty / null whenever real mode was off.
const strategyOrderOut = z.object({
  signalDate: z.string(),
  date: z.string(),
  symbol: z.string().nullable(),
  side: z.enum(["buy", "sell"]),
  status: z.enum(["filled", "partial", "unfilled", "pending"]),
  orderedShares: z.number(),
  filledShares: z.number(),
  refPrice: z.number().nullable(),
  price: z.number().nullable(),
  amount: z.number(),
  commission: z.number(),
  tax: z.number(),
  slippageCost: z.number(),
  reason: z.string(),
  note: z.string(),
});

const strategyCostOut = z.object({
  totalCommission: z.number(),
  totalTax: z.number(),
  totalSlippage: z.number(),
  totalCosts: z.number(),
  grossProfit: z.number(),
  netProfit: z.number(),
  grossReturnPct: z.number(),
  netReturnPct: z.number(),
  costSharePct: z.number().nullable(),
  settledCashEnd: z.number(),
  unsettledCashEnd: z.number(),
});

type StrategyCostOut = z.infer<typeof strategyCostOut>;

function orderToOut(o: SimOrder): z.infer<typeof strategyOrderOut> {
  const r2 = (v: number): number => Math.round(v * 100) / 100;
  return {
    signalDate: o.signalDate,
    date: o.date,
    symbol: o.symbol,
    side: o.side,
    status: o.status,
    orderedShares: Math.round(o.orderedShares * 10000) / 10000,
    filledShares: Math.round(o.filledShares * 10000) / 10000,
    refPrice: o.refPrice == null ? null : r2(o.refPrice),
    price: o.price == null ? null : r2(o.price),
    amount: r2(o.amount),
    commission: r2(o.commission),
    tax: r2(o.tax),
    slippageCost: r2(o.slippageCost),
    reason: o.reason,
    note: o.note,
  };
}

function costsToOut(c: CostSummary | null): StrategyCostOut | null {
  if (!c) return null;
  const r2 = (v: number): number => Math.round(v * 100) / 100;
  const r4 = (v: number): number => Math.round(v * 10000) / 10000;
  return {
    totalCommission: r2(c.totalCommission),
    totalTax: r2(c.totalTax),
    totalSlippage: r2(c.totalSlippage),
    totalCosts: r2(c.totalCosts),
    grossProfit: r2(c.grossProfit),
    netProfit: r2(c.netProfit),
    grossReturnPct: r4(c.grossReturnPct),
    netReturnPct: r4(c.netReturnPct),
    costSharePct: c.costSharePct == null ? null : r4(c.costSharePct),
    settledCashEnd: r2(c.settledCashEnd),
    unsettledCashEnd: r2(c.unsettledCashEnd),
  };
}

// ---------------------------------------------------------------------------
// FinRL-style multi-objective reward (evaluation layer only — this is
// NOT a trained model and there is no RL training anywhere in this
// artifact; it scores an already-computed backtest run):
//
//   Reward = 年化報酬
//          − 回撤權重 × 最大回撤（幅度）
//          − 波動權重 × 年化波動率
//          − 成本權重 × 交易成本占比（真實模式實際成本 ÷ 初始資金；
//            真實模式關閉時此項為 0）
//          − 換手權重 × 年化換手率（期間總成交金額 ÷ 平均組合價值，年化）
//          ＋ 現金流權重 × 年化股息現金流占比（持有期間實際收到的
//            股息現金 ÷ 初始資金，年化）
//
// Every input comes from the run's own engine outputs (equity curve,
// trades / legs / order log, real-mode cost summary) plus the
// calendar's own ex-dividend records (loadDividendRecords) — no new
// data source. Symbols without dividend records contribute 0 cash
// flow (never estimated); the TAIEX index has no dividends. The
// reward is an ADDITIONAL score: no existing performance figure is
// recomputed or changed by it.
// ---------------------------------------------------------------------------

type RewardWeights = {
  drawdown: number;
  volatility: number;
  cost: number;
  turnover: number;
  cashflow: number;
};

const DEFAULT_REWARD_WEIGHTS: RewardWeights = {
  drawdown: 1,
  volatility: 0.5,
  cost: 1,
  turnover: 0.5,
  cashflow: 1,
};

/** Optional reward-weight request fields shared by the four
 *  research actions. Defaults are the brief's starting point
 *  (drawdown 1.0 / volatility 0.5 / cost 1.0 / turnover 0.5 /
 *  cashflow 1.0) — a starting point only, not backtest-validated. */
const rewardWeightsArg = {
  rewardDrawdownWeight: z.number().min(0).max(10).optional(),
  rewardVolatilityWeight: z.number().min(0).max(10).optional(),
  rewardCostWeight: z.number().min(0).max(10).optional(),
  rewardTurnoverWeight: z.number().min(0).max(10).optional(),
  rewardCashflowWeight: z.number().min(0).max(10).optional(),
};

function rewardWeightsFromArgs(args: {
  rewardDrawdownWeight?: number;
  rewardVolatilityWeight?: number;
  rewardCostWeight?: number;
  rewardTurnoverWeight?: number;
  rewardCashflowWeight?: number;
}): RewardWeights {
  return {
    drawdown: args.rewardDrawdownWeight ?? DEFAULT_REWARD_WEIGHTS.drawdown,
    volatility:
      args.rewardVolatilityWeight ?? DEFAULT_REWARD_WEIGHTS.volatility,
    cost: args.rewardCostWeight ?? DEFAULT_REWARD_WEIGHTS.cost,
    turnover: args.rewardTurnoverWeight ?? DEFAULT_REWARD_WEIGHTS.turnover,
    cashflow: args.rewardCashflowWeight ?? DEFAULT_REWARD_WEIGHTS.cashflow,
  };
}

/** One executed fill, normalized across the engine's result shapes
 *  (single-symbol trades, real-mode order log, basket legs). */
type RewardFill = {
  date: string;
  symbol: string;
  side: "buy" | "sell";
  shares: number;
  amount: number;
};

/** Fills of a single-symbol run: the real-mode order log when it
 *  exists (exact filled amounts incl. partial fills), otherwise the
 *  trade list (entry fill + exit fill per trade). */
function rewardFillsFromSim(sim: SimResult, defaultSymbol: string): RewardFill[] {
  if (sim.orders.length > 0) {
    return sim.orders
      .filter((o) => o.filledShares > 0 && o.date !== "")
      .map((o) => ({
        date: o.date,
        symbol: o.symbol ?? defaultSymbol,
        side: o.side,
        shares: o.filledShares,
        amount: o.amount,
      }));
  }
  const fills: RewardFill[] = [];
  for (const t of sim.trades) {
    fills.push({
      date: t.entryDate,
      symbol: t.symbol ?? defaultSymbol,
      side: "buy",
      shares: t.shares,
      amount: t.shares * t.entryPrice,
    });
    if (!t.open && t.exitDate != null && t.exitPrice != null) {
      fills.push({
        date: t.exitDate,
        symbol: t.symbol ?? defaultSymbol,
        side: "sell",
        shares: t.shares,
        amount: t.shares * t.exitPrice,
      });
    }
  }
  return fills;
}

/** Fills of a basket run: the real-mode order log when present,
 *  otherwise the leg list. */
function rewardFillsFromMulti(sim: MultiSimResult): RewardFill[] {
  if (sim.orders.length > 0) {
    return sim.orders
      .filter((o) => o.filledShares > 0 && o.date !== "")
      .map((o) => ({
        date: o.date,
        symbol: o.symbol ?? "",
        side: o.side,
        shares: o.filledShares,
        amount: o.amount,
      }));
  }
  return sim.legs.map((l) => ({
    date: l.date,
    symbol: l.symbol,
    side: l.side,
    shares: l.shares,
    amount: l.amount,
  }));
}

/**
 * Dividend cash actually received inside [from, to], from the
 * calendar's ex-dividend records and the run's own fills. Entitlement
 * convention (matches the ex-date mechanics): shares bought strictly
 * before the ex-date count; shares sold strictly before the ex-date
 * no longer count (a sale executed AT the ex-date's open was still
 * held at the record close). Symbols with no records contribute 0 —
 * nothing is estimated.
 */
function rewardDividendCash(
  fills: RewardFill[],
  recordsBySymbol: Map<string, DividendRecord[]>,
  from: string,
  to: string,
): number {
  let total = 0;
  for (const [symbol, records] of recordsBySymbol) {
    const symFills = fills.filter((f) => f.symbol === symbol);
    if (symFills.length === 0) continue;
    for (const rec of records) {
      if (rec.date < from || rec.date > to) continue;
      let held = 0;
      for (const f of symFills) {
        if (f.date < rec.date) {
          held += f.side === "buy" ? f.shares : -f.shares;
        }
      }
      if (held > 0) total += held * rec.amountPerShare;
    }
  }
  return total;
}

type RewardCalc = {
  /** The reward score, as a fraction (0.12 = 12 points). */
  score: number;
  annReturn: number;
  drawdown: number;
  volatility: number;
  costRatio: number;
  costApplied: boolean;
  turnoverAnn: number;
  tradedAmount: number;
  cashflowAnn: number;
  dividendCash: number;
  weights: RewardWeights;
};

/**
 * Scores one finished run. Annualization uses the run's own trading
 * days (252/year), exactly like the engine's other annualized
 * figures. Returns null when the run is too short to annualize
 * (< 2 sessions) or has no positive starting value — the UI then
 * shows —／待更新 instead of a fabricated score.
 */
function computeReward(args: {
  stats: PerfStats;
  equity: Float64Array;
  initCash: number;
  realMode: boolean;
  costs: CostSummary | null;
  tradedAmount: number;
  dividendCash: number;
  weights: RewardWeights;
}): RewardCalc | null {
  const { stats, equity, initCash, weights } = args;
  const n = stats.tradingDays;
  if (n < 2 || !(initCash > 0) || !(stats.startValue > 0)) return null;
  const annReturn =
    stats.endValue > 0
      ? Math.pow(stats.endValue / stats.startValue, 252 / n) - 1
      : -1;
  // Annualized volatility from the equity curve's daily returns —
  // the same return column computeStats builds (day 0 vs initCash).
  const rets: number[] = [];
  for (let i = 0; i < equity.length; i++) {
    const prev = i === 0 ? initCash : (equity[i - 1] ?? initCash);
    const cur = equity[i] ?? initCash;
    rets.push(prev > 0 ? cur / prev - 1 : 0);
  }
  let volatility = 0;
  if (rets.length >= 2) {
    const mean = rets.reduce((s, r) => s + r, 0) / rets.length;
    const variance =
      rets.reduce((s, r) => s + (r - mean) * (r - mean), 0) /
      (rets.length - 1);
    volatility = Math.sqrt(Math.max(0, variance)) * Math.sqrt(252);
  }
  const drawdown = Math.abs(stats.maxDrawdownPct) / 100;
  const costRatio =
    args.realMode && args.costs ? args.costs.totalCosts / initCash : 0;
  let avgEquity = 0;
  for (let i = 0; i < equity.length; i++) avgEquity += equity[i] ?? 0;
  avgEquity = equity.length > 0 ? avgEquity / equity.length : 0;
  const turnoverPeriod =
    avgEquity > 0 ? args.tradedAmount / avgEquity : 0;
  const turnoverAnn = turnoverPeriod * (252 / n);
  const cashflowAnn = (args.dividendCash / initCash) * (252 / n);
  const score =
    annReturn -
    weights.drawdown * drawdown -
    weights.volatility * volatility -
    weights.cost * costRatio -
    weights.turnover * turnoverAnn +
    weights.cashflow * cashflowAnn;
  return {
    score,
    annReturn,
    drawdown,
    volatility,
    costRatio,
    costApplied: args.realMode,
    turnoverAnn,
    tradedAmount: args.tradedAmount,
    cashflowAnn,
    dividendCash: args.dividendCash,
    weights,
  };
}

/** Convenience wrapper: fills → traded amount + dividend cash →
 *  reward, for one single-symbol or basket run. When the run is the
 *  dividend-reinvestment simulation, its own totalDividends (the
 *  cash it actually credited) is authoritative for the cash-flow
 *  term instead of the fills reconstruction. */
function rewardForRun(args: {
  stats: PerfStats;
  equity: Float64Array;
  initCash: number;
  realMode: boolean;
  costs: CostSummary | null;
  fills: RewardFill[];
  recordsBySymbol: Map<string, DividendRecord[]>;
  from: string;
  to: string;
  weights: RewardWeights;
  simTotalDividends?: number | null;
}): RewardCalc | null {
  const tradedAmount = args.fills.reduce((s, f) => s + f.amount, 0);
  const dividendCash =
    args.simTotalDividends != null
      ? args.simTotalDividends
      : rewardDividendCash(args.fills, args.recordsBySymbol, args.from, args.to);
  return computeReward({
    stats: args.stats,
    equity: args.equity,
    initCash: args.initCash,
    realMode: args.realMode,
    costs: args.costs,
    tradedAmount,
    dividendCash,
    weights: args.weights,
  });
}

/** The dividend-reinvestment simulation's own credited dividend
 *  total, when the run's result carries one (structural check — the
 *  shared SimResult type does not declare it). */
function simDividendsOf(sim: SimResult): number | null {
  const v = (sim as { totalDividends?: unknown }).totalDividends;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

const rewardOut = z.object({
  /** Reward score in percentage points (百分點）. */
  score: z.number(),
  annReturnPct: z.number(),
  /** Max drawdown magnitude, positive %. */
  drawdownPct: z.number(),
  drawdownPenalty: z.number(),
  volatilityPct: z.number(),
  volatilityPenalty: z.number(),
  /** Real-mode actual costs ÷ initial cash, % (0 when off). */
  costPct: z.number(),
  costPenalty: z.number(),
  /** Whether real mode was on (the cost term's basis). */
  costApplied: z.boolean(),
  /** Annualized turnover, %. */
  turnoverPct: z.number(),
  turnoverPenalty: z.number(),
  /** Total traded amount inside the window, NT$. */
  tradedAmount: z.number(),
  /** Annualized dividend-cash ratio, %. */
  cashflowPct: z.number(),
  cashflowBonus: z.number(),
  /** Dividend cash actually received inside the window, NT$. */
  dividendCash: z.number(),
  weights: z.object({
    drawdown: z.number(),
    volatility: z.number(),
    cost: z.number(),
    turnover: z.number(),
    cashflow: z.number(),
  }),
});

type RewardOut = z.infer<typeof rewardOut>;

function rewardToOut(r: RewardCalc | null): RewardOut | null {
  if (!r) return null;
  const p = (v: number): number => Math.round(v * 10000) / 100;
  const m = (v: number): number => Math.round(v * 100) / 100;
  return {
    score: p(r.score),
    annReturnPct: p(r.annReturn),
    drawdownPct: p(r.drawdown),
    drawdownPenalty: p(r.weights.drawdown * r.drawdown),
    volatilityPct: p(r.volatility),
    volatilityPenalty: p(r.weights.volatility * r.volatility),
    costPct: p(r.costRatio),
    costPenalty: p(r.weights.cost * r.costRatio),
    costApplied: r.costApplied,
    turnoverPct: p(r.turnoverAnn),
    turnoverPenalty: p(r.weights.turnover * r.turnoverAnn),
    tradedAmount: m(r.tradedAmount),
    cashflowPct: p(r.cashflowAnn),
    cashflowBonus: p(r.weights.cashflow * r.cashflowAnn),
    dividendCash: m(r.dividendCash),
    weights: { ...r.weights },
  };
}

const strategyBacktestResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  isIndex: z.boolean(),
  strategy: z.string(),
  strategyLabel: z.string(),
  paramsUsed: z.array(
    z.object({ key: z.string(), label: z.string(), value: z.number() }),
  ),
  historyNote: z.string(),
  dataFrom: z.string().nullable(),
  dataTo: z.string().nullable(),
  runFrom: z.string().nullable(),
  runTo: z.string().nullable(),
  sessions: z.number(),
  dates: z.array(z.string()),
  opens: z.array(z.number()),
  highs: z.array(z.number()),
  lows: z.array(z.number()),
  closes: z.array(z.number()),
  overlays: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      panel: z.enum(["price", "osc"]),
      values: z.array(z.number().nullable()),
    }),
  ),
  equity: z.array(z.number()),
  benchmarkEquity: z.array(z.number()),
  // Drawdown analysis (phase 3): per-bar drawdown % of the strategy
  // equity, the top-10 deepest drawdown episodes, and the underwater
  // summary. Empty / null when the run failed.
  drawdown: z.array(z.number()),
  drawdownEvents: z.array(
    z.object({
      startDate: z.string(),
      troughDate: z.string(),
      recoveryDate: z.string().nullable(),
      depthPct: z.number(),
      durationDays: z.number(),
      underwaterDays: z.number(),
    }),
  ),
  drawdownSummary: z
    .object({
      maxDrawdownPct: z.number(),
      longestUnderwaterDays: z.number(),
      underwaterPct: z.number(),
      eventCount: z.number(),
    })
    .nullable(),
  trades: z.array(
    z.object({
      entryIndex: z.number(),
      entryDate: z.string(),
      entryPrice: z.number(),
      exitIndex: z.number().nullable(),
      exitDate: z.string().nullable(),
      exitPrice: z.number().nullable(),
      shares: z.number(),
      pnl: z.number().nullable(),
      returnPct: z.number().nullable(),
      open: z.boolean(),
      // Phase 4: basket strategies tag each trade with its symbol;
      // the stop overlay tags its exits. Null for plain signal runs.
      symbol: z.string().nullable(),
      exitReason: z.string().nullable(),
    }),
  ),
  // Phase 4: order-level record for the portfolio strategies
  // (rotation switches and rebalance adjustments).
  portfolioTrades: z.array(
    z.object({
      date: z.string(),
      symbol: z.string(),
      name: z.string(),
      side: z.enum(["buy", "sell"]),
      shares: z.number(),
      price: z.number(),
      amount: z.number(),
      reason: z.string(),
    }),
  ),
  // Phase 4: dividend reinvestment detail + the honest coverage
  // statement for the calendar's dividend records.
  dividendEvents: z.array(
    z.object({
      date: z.string(),
      amountPerShare: z.number(),
      sharesHeld: z.number(),
      cashAmount: z.number(),
      reinvestDate: z.string().nullable(),
      reinvestPrice: z.number().nullable(),
      reinvestShares: z.number(),
    }),
  ),
  dividendCoverage: z
    .object({
      recordsTotal: z.number(),
      recordsInWindow: z.number(),
      coverageFrom: z.string().nullable(),
      coverageTo: z.string().nullable(),
      totalDividends: z.number(),
      note: z.string(),
    })
    .nullable(),
  // Phase 4: DCA totals (null for other strategies).
  totalInvested: z.number().nullable(),
  investedReturnPct: z.number().nullable(),
  // Trading rules layer: the symbol's corporate-action list (splits
  // + cash dividends from the corporate_actions table), whether this
  // run's prices were adjusted by them, the odd-lot mode echo, and
  // the signals the ±10% price limit kept from executing.
  corporateActions: z.array(
    z.object({
      date: z.string(),
      kind: z.string(),
      label: z.string(),
      detail: z.string(),
      source: z.string(),
    }),
  ),
  priceAdjusted: z.boolean(),
  oddLotAllowed: z.boolean(),
  // Layer 2: whether real mode was on for this run, its order log
  // and its cost summary (empty / null when off).
  realMode: z.boolean(),
  orders: z.array(strategyOrderOut),
  costs: strategyCostOut.nullable(),
  blockedSignals: z.array(
    z.object({
      signalDate: z.string(),
      executeDate: z.string(),
      side: z.enum(["buy", "sell"]),
      reason: z.enum(["limit_up", "limit_down"]),
      limitPrice: z.number(),
      signalClose: z.number(),
    }),
  ),
  stats: strategyStatsOut.nullable(),
  benchmarkStats: strategyStatsOut.nullable(),
  // FinRL-style multi-objective reward breakdown for the strategy
  // run (null when the run failed or is too short to annualize).
  reward: rewardOut.nullable(),
});

type StrategyBacktestOut = z.infer<typeof strategyBacktestResponse>;

function statsToOut(s: PerfStats): z.infer<typeof strategyStatsOut> {
  const r2 = (v: number | null): number | null =>
    v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100;
  const r4 = (v: number | null): number | null =>
    v == null || !Number.isFinite(v) ? null : Math.round(v * 10000) / 10000;
  return {
    startDate: s.startDate,
    endDate: s.endDate,
    periodDays: s.periodDays,
    tradingDays: s.tradingDays,
    startValue: Math.round(s.startValue * 100) / 100,
    endValue: Math.round(s.endValue * 100) / 100,
    totalReturnPct: r2(s.totalReturnPct) ?? 0,
    benchmarkReturnPct: r2(s.benchmarkReturnPct),
    maxDrawdownPct: r2(s.maxDrawdownPct) ?? 0,
    maxDrawdownDays: s.maxDrawdownDays,
    totalTrades: s.totalTrades,
    winRatePct: r2(s.winRatePct),
    bestTradePct: r2(s.bestTradePct),
    worstTradePct: r2(s.worstTradePct),
    avgWinPct: r2(s.avgWinPct),
    avgLossPct: r2(s.avgLossPct),
    profitFactor: r4(s.profitFactor),
    expectancy:
      s.expectancy == null || !Number.isFinite(s.expectancy)
        ? null
        : Math.round(s.expectancy * 100) / 100,
    sharpe: r4(s.sharpe),
    sortino: r4(s.sortino),
    calmar: r4(s.calmar),
    omega: r4(s.omega),
  };
}

// Drawdown output helpers (phase 3): round to 2 decimals, and pick
// the 10 deepest episodes (shallowest-last order is depth ascending,
// i.e. most negative first).
function r2num(v: number): number {
  return Math.round(v * 100) / 100;
}

function ddTopEvents(events: DrawdownEvent[]): Array<{
  startDate: string;
  troughDate: string;
  recoveryDate: string | null;
  depthPct: number;
  durationDays: number;
  underwaterDays: number;
}> {
  return [...events]
    .sort((a, b) => a.depthPct - b.depthPct)
    .slice(0, 10)
    .map((e) => ({ ...e, depthPct: r2num(e.depthPct) }));
}

// ---------------------------------------------------------------------------
// 參數網格搜尋 (grid search, phase 2 of the vectorbt-style research
// engine) — runGridSearch broadcasts one strategy over the cross
// product of (symbols x parameter combinations): bars are loaded once
// per symbol through the same loadStrategyBars pipeline, indicator
// columns are shared across combinations through the indicator
// factory cache, and every combination is simulated + scored with
// the same engine pieces as runStrategyBacktest. One run is capped
// at GRID_LIMIT combinations; above the cap the action refuses with
// a message asking for a smaller grid instead of running partially.
// When exactly one symbol and exactly two swept parameters are
// given, the response also carries a heatmap matrix of the sort
// metric (x = second swept parameter, y = first, in strategy order).
// Read-only like runStrategyBacktest: writes nothing, touches no
// other track.
// ---------------------------------------------------------------------------

const GRID_LIMIT = 1000;

const PARAM_RANGES: Record<
  keyof StrategyParams,
  { min: number; max: number; integer: boolean }
> = {
  fastPeriod: { min: 2, max: 120, integer: true },
  slowPeriod: { min: 3, max: 250, integer: true },
  rsiPeriod: { min: 2, max: 50, integer: true },
  rsiEntry: { min: 5, max: 50, integer: true },
  rsiExit: { min: 50, max: 95, integer: true },
  macdFast: { min: 2, max: 60, integer: true },
  macdSlow: { min: 3, max: 120, integer: true },
  macdSignal: { min: 2, max: 50, integer: true },
  bbPeriod: { min: 5, max: 120, integer: true },
  bbMult: { min: 0.5, max: 4, integer: false },
  dcaAmount: { min: 100, max: 10000000, integer: true },
  momentumPeriod: { min: 2, max: 250, integer: true },
  mrPeriod: { min: 2, max: 250, integer: true },
  mrThreshold: { min: 0.5, max: 50, integer: false },
  stopLossPct: { min: 0.5, max: 50, integer: false },
  takeProfitPct: { min: 0.5, max: 200, integer: false },
  rotationPeriod: { min: 5, max: 250, integer: true },
  gpEntry: { min: 50, max: 95, integer: true },
  gpExit: { min: 5, max: 50, integer: true },
};

const gridParamSpec = z.object({
  mode: z.enum(["fixed", "sweep"]),
  value: z.number().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().positive().optional(),
});
type GridParamSpec = z.infer<typeof gridParamSpec>;

const gridSortBySchema = z.enum([
  "totalReturn",
  "sharpe",
  "profitFactor",
  "maxDrawdown",
  "reward",
]);
type GridSortBy = z.infer<typeof gridSortBySchema>;

const GRID_SORT_LABELS: Record<GridSortBy, string> = {
  totalReturn: "總報酬率",
  sharpe: "Sharpe Ratio",
  profitFactor: "獲利因子",
  maxDrawdown: "最大回撤（越小越好）",
  reward: "獎勵分數",
};

function gridMetricValue(s: PerfStats, sortBy: GridSortBy): number | null {
  const v =
    sortBy === "totalReturn"
      ? s.totalReturnPct
      : sortBy === "sharpe"
        ? s.sharpe
        : sortBy === "profitFactor"
          ? s.profitFactor
          : s.maxDrawdownPct;
  return v != null && Number.isFinite(v) ? v : null;
}

function expandGridParam(
  key: keyof StrategyParams,
  label: string,
  spec: GridParamSpec | undefined,
): { values: number[] } | { error: string } {
  const range = PARAM_RANGES[key];
  const round = (v: number): number =>
    range.integer ? Math.round(v) : Math.round(v * 10000) / 10000;
  if (!spec || spec.mode === "fixed") {
    const v = spec?.value ?? DEFAULT_STRATEGY_PARAMS[key];
    if (!Number.isFinite(v) || v < range.min || v > range.max) {
      return {
        error: `參數「${label}」的固定值 ${v} 超出允許範圍 ${range.min}–${range.max}，請調整後再試。`,
      };
    }
    return { values: [round(v)] };
  }
  const { min, max, step } = spec;
  if (min == null || max == null || step == null) {
    return {
      error: `參數「${label}」選擇掃描時需要最小值、最大值與步進。`,
    };
  }
  if (step <= 0) {
    return { error: `參數「${label}」的步進必須大於 0。` };
  }
  if (min > max) {
    return {
      error: `參數「${label}」的最小值不可大於最大值。`,
    };
  }
  if (min < range.min || max > range.max) {
    return {
      error: `參數「${label}」的掃描範圍須在 ${range.min}–${range.max} 之間。`,
    };
  }
  const count = Math.floor((max - min) / step + 1e-9) + 1;
  if (count > 250) {
    return {
      error: `參數「${label}」掃描共 ${count} 個值，過多；請加大步進或縮小範圍。`,
    };
  }
  const values: number[] = [];
  for (let i = 0; i < count; i++) {
    const v = round(min + i * step);
    if (values[values.length - 1] !== v) values.push(v);
  }
  return { values };
}

const gridSearchResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  strategy: z.string(),
  strategyLabel: z.string(),
  sortBy: z.string(),
  sortLabel: z.string(),
  limit: z.number(),
  totalCombos: z.number(),
  combosRun: z.number(),
  elapsedMs: z.number(),
  rows: z.array(
    z.object({
      symbol: z.string(),
      name: z.string(),
      isIndex: z.boolean(),
      params: z.array(
        z.object({ key: z.string(), label: z.string(), value: z.number() }),
      ),
      runFrom: z.string(),
      runTo: z.string(),
      sessions: z.number(),
      stats: strategyStatsOut,
      // Layer 2: the combination's cost summary (null when real
      // mode was off).
      costs: strategyCostOut.nullable(),
      // FinRL-style reward score for this combination, in
      // percentage points (null when too short to annualize).
      rewardScore: z.number().nullable(),
    }),
  ),
  heatmap: z
    .object({
      xKey: z.string(),
      xLabel: z.string(),
      yKey: z.string(),
      yLabel: z.string(),
      xValues: z.array(z.number()),
      yValues: z.array(z.number()),
      cells: z.array(z.array(z.number().nullable())),
    })
    .nullable(),
  skipped: z.array(
    z.object({ symbol: z.string(), name: z.string(), message: z.string() }),
  ),
});

type GridSearchOut = z.infer<typeof gridSearchResponse>;

// ---------------------------------------------------------------------------
// Walk-Forward 驗證 + 穩健性測試 (phase 3 of the vectorbt-style
// research engine) — runWalkForward rolls through the history in
// consecutive windows: each window first picks the best parameter
// combination on its TRAIN slice (the same grid expansion + sort
// metrics as runGridSearch), then runs that combination on the
// following TEST slice untouched by the selection. The out-of-sample
// equity curve stitches the test slices' equity together (each test
// slice starts from the running chained value). runRobustnessCheck
// takes one parameter set and re-runs the single backtest for every
// neighbouring combination (each parameter at ±1 and ±2 grid steps,
// the steps being the grid search's step definitions, supplied by
// the caller or defaulted below), reporting the performance range,
// the full neighbour table and a sensitivity conclusion. Both are
// read-only like the other strategy actions: they write nothing and
// touch no other track.
// ---------------------------------------------------------------------------

const WF_WINDOW_LIMIT = 60;
const ROBUSTNESS_LIMIT = 200;

// Default neighbour steps per parameter — the grid search's step
// definitions (client GRID_DEFAULT_SPECS). The caller may pass its
// own steps; these are the fallback.
const PARAM_STEPS: Record<keyof StrategyParams, number> = {
  fastPeriod: 5,
  slowPeriod: 10,
  rsiPeriod: 7,
  rsiEntry: 5,
  rsiExit: 5,
  macdFast: 4,
  macdSlow: 5,
  macdSignal: 2,
  bbPeriod: 5,
  bbMult: 0.5,
  dcaAmount: 5000,
  momentumPeriod: 5,
  mrPeriod: 5,
  mrThreshold: 1,
  stopLossPct: 2,
  takeProfitPct: 5,
  rotationPeriod: 10,
  gpEntry: 5,
  gpExit: 5,
};

const gridParamsArg = z
  .object({
    fastPeriod: gridParamSpec.optional(),
    slowPeriod: gridParamSpec.optional(),
    rsiPeriod: gridParamSpec.optional(),
    rsiEntry: gridParamSpec.optional(),
    rsiExit: gridParamSpec.optional(),
    macdFast: gridParamSpec.optional(),
    macdSlow: gridParamSpec.optional(),
    macdSignal: gridParamSpec.optional(),
    bbPeriod: gridParamSpec.optional(),
    bbMult: gridParamSpec.optional(),
    dcaAmount: gridParamSpec.optional(),
    momentumPeriod: gridParamSpec.optional(),
    mrPeriod: gridParamSpec.optional(),
    mrThreshold: gridParamSpec.optional(),
    stopLossPct: gridParamSpec.optional(),
    takeProfitPct: gridParamSpec.optional(),
    rotationPeriod: gridParamSpec.optional(),
    gpEntry: gridParamSpec.optional(),
    gpExit: gridParamSpec.optional(),
  })
  .optional();

/** The strategy enum shared by all research actions (phase 4: the
 *  full 11-template library; gp_model added 2026-12-01 as the 12th —
 *  方法 1's technical sub-model as a trading rule; stop-loss /
 *  take-profit is an overlay, not a template). */
const strategyEnum = z.enum([
  "ma_cross",
  "rsi",
  "macd",
  "bbands",
  "buyhold",
  "dca",
  "momentum",
  "mean_rev",
  "rotation",
  "rebalance",
  "dividend",
  "gp_model",
]);

/** Flat optional numeric parameters shared by the single backtest,
 *  robustness and comparison requests. */
const flatParamsArg = {
  fastPeriod: z.number().int().min(2).max(120).optional(),
  slowPeriod: z.number().int().min(3).max(250).optional(),
  rsiPeriod: z.number().int().min(2).max(50).optional(),
  rsiEntry: z.number().int().min(5).max(50).optional(),
  rsiExit: z.number().int().min(50).max(95).optional(),
  macdFast: z.number().int().min(2).max(60).optional(),
  macdSlow: z.number().int().min(3).max(120).optional(),
  macdSignal: z.number().int().min(2).max(50).optional(),
  bbPeriod: z.number().int().min(5).max(120).optional(),
  bbMult: z.number().min(0.5).max(4).optional(),
  dcaAmount: z.number().int().min(100).max(10000000).optional(),
  momentumPeriod: z.number().int().min(2).max(250).optional(),
  mrPeriod: z.number().int().min(2).max(250).optional(),
  mrThreshold: z.number().min(0.5).max(50).optional(),
  stopLossPct: z.number().min(0.5).max(50).optional(),
  takeProfitPct: z.number().min(0.5).max(200).optional(),
  rotationPeriod: z.number().int().min(5).max(250).optional(),
  gpEntry: z.number().int().min(50).max(95).optional(),
  gpExit: z.number().int().min(5).max(50).optional(),
};

/** Non-numeric strategy configuration shared by the research
 *  requests (all optional; defaults applied in the handlers). */
const strategyConfigArg = {
  stopEnabled: z.boolean().optional(),
  dcaFreq: z.enum(["monthly", "weekly"]).optional(),
  basket: z.array(z.string().min(1).max(10)).min(2).max(21).optional(),
  weights: z
    .array(
      z.object({
        symbol: z.string().min(1).max(10),
        weightPct: z.number().min(1).max(99),
      }),
    )
    .min(2)
    .max(5)
    .optional(),
  rebalanceFreq: z.enum(["monthly", "quarterly"]).optional(),
  allowOddLot: z.boolean().optional(),
  useAdjusted: z.boolean().optional(),
  realMode: z.boolean().optional(),
  feeDiscount: z.number().min(0).max(1).optional(),
  slippageBps: z.number().min(0).max(1000).optional(),
  volumeLimitPct: z.number().min(0.01).max(100).optional(),
  settlementRule: z.enum(["loose", "strict"]).optional(),
};

function configFromArgs(args: {
  stopEnabled?: boolean;
  dcaFreq?: "monthly" | "weekly";
  basket?: string[];
  weights?: Array<{ symbol: string; weightPct: number }>;
  rebalanceFreq?: "monthly" | "quarterly";
  allowOddLot?: boolean;
  useAdjusted?: boolean;
  realMode?: boolean;
  feeDiscount?: number;
  slippageBps?: number;
  volumeLimitPct?: number;
  settlementRule?: "loose" | "strict";
}): StrategyConfig {
  return {
    stopEnabled: args.stopEnabled ?? false,
    dcaFreq: args.dcaFreq ?? "monthly",
    basket: args.basket ?? [...DEFAULT_ROTATION_BASKET],
    weights: args.weights ?? DEFAULT_REBALANCE_WEIGHTS.map((w) => ({ ...w })),
    rebalanceFreq: args.rebalanceFreq ?? "monthly",
    allowOddLot: args.allowOddLot ?? false,
    useAdjusted: args.useAdjusted ?? true,
    realMode: args.realMode ?? false,
    feeDiscount: args.feeDiscount ?? 0.6,
    slippageBps: args.slippageBps ?? 5,
    volumeLimitPct: args.volumeLimitPct ?? 2.5,
    settlementRule: args.settlementRule ?? "loose",
  };
}

/** The engine's real-mode options for a run, or null when the
 *  master switch is off (the default — behavior unchanged). */
function realModeOf(config: StrategyConfig): RealModeOptions | null {
  if (!config.realMode) return null;
  return {
    feeDiscount: config.feeDiscount,
    slippageBps: config.slippageBps,
    volumeLimitPct: config.volumeLimitPct,
    settlementRule: config.settlementRule,
  };
}

function paramsFromFlatArgs(args: {
  fastPeriod?: number;
  slowPeriod?: number;
  rsiPeriod?: number;
  rsiEntry?: number;
  rsiExit?: number;
  macdFast?: number;
  macdSlow?: number;
  macdSignal?: number;
  bbPeriod?: number;
  bbMult?: number;
  dcaAmount?: number;
  momentumPeriod?: number;
  mrPeriod?: number;
  mrThreshold?: number;
  stopLossPct?: number;
  takeProfitPct?: number;
  rotationPeriod?: number;
  gpEntry?: number;
  gpExit?: number;
}): StrategyParams {
  const p: StrategyParams = { ...DEFAULT_STRATEGY_PARAMS };
  for (const key of Object.keys(DEFAULT_STRATEGY_PARAMS) as Array<
    keyof StrategyParams
  >) {
    const v = args[key];
    if (v != null) p[key] = v;
  }
  return p;
}

type GridExpansion = {
  key: keyof StrategyParams;
  label: string;
  values: number[];
  swept: boolean;
};

/** Expands a strategy's parameter grid exactly like runGridSearch. */
function expandStrategyGrid(
  strategy: StrategyId,
  paramsArg: z.infer<typeof gridParamsArg>,
  stopEnabled = false,
): { expansions: GridExpansion[]; combos: StrategyParams[] } | { error: string } {
  const expansions: GridExpansion[] = [];
  for (const p of paramLabelsFor(strategy, stopEnabled)) {
    const spec = paramsArg?.[p.key];
    const exp = expandGridParam(p.key, p.label, spec);
    if ("error" in exp) return { error: exp.error };
    expansions.push({
      key: p.key,
      label: p.label,
      values: exp.values,
      swept: spec?.mode === "sweep",
    });
  }
  let combos: StrategyParams[] = [{ ...DEFAULT_STRATEGY_PARAMS }];
  for (const exp of expansions) {
    const next: StrategyParams[] = [];
    for (const c of combos) {
      for (const v of exp.values) next.push({ ...c, [exp.key]: v });
    }
    combos = next;
  }
  return { expansions, combos };
}

function paramsUsedOf(
  expansions: GridExpansion[],
  params: StrategyParams,
): Array<{ key: string; label: string; value: number }> {
  return expansions.map((e) => ({
    key: e.key,
    label: e.label,
    value: params[e.key],
  }));
}

function paramsKeyOf(
  expansions: GridExpansion[],
  params: StrategyParams,
): string {
  return expansions.map((e) => `${e.key}=${params[e.key]}`).join("|");
}

/** Slices a Bars column set to [start, end) — a window's own series. */
function sliceBars(bars: Bars, start: number, end: number): Bars {
  return {
    dates: bars.dates.slice(start, end),
    open: bars.open.slice(start, end),
    high: bars.high.slice(start, end),
    low: bars.low.slice(start, end),
    close: bars.close.slice(start, end),
    volume: bars.volume?.slice(start, end),
  };
}

/**
 * Runs one (strategy, params) over one bar window through the same
 * engine path as the single backtest: signals are built over the
 * full warmup-inclusive series and sliced to the window, the window
 * starts flat, and stats are computed against the window's own
 * buy-and-hold benchmark. Phase 4: also dispatches the two
 * order-schedule strategies (DCA, dividend reinvestment) and passes
 * the stop overlay into the signal simulation when enabled.
 */
function runWindowBacktest(args: {
  factory: IndicatorFactory;
  seriesKey: string;
  uptoBars: Bars;
  winBars: Bars;
  runStart: number;
  strategy: StrategyId;
  params: StrategyParams;
  opts: {
    initCash: number;
    lotSize: number;
    feeRate: number;
    allowOddLot?: boolean;
    tickKind?: TickKind | null;
    realMode?: RealModeOptions | null;
  };
  config?: { stopEnabled?: boolean; dcaFreq?: "monthly" | "weekly" };
  dividends?: DividendRecord[];
}): {
  stats: PerfStats;
  equity: Float64Array;
  costs: CostSummary | null;
  /** Layer 4: the full simulation result, so the order book /
   *  position recorder can derive this run's executions. Purely
   *  additive — stats / equity / costs are computed exactly as
   *  before. */
  sim: SimResult;
} {
  const bench = simulateBuyHold(args.winBars, args.opts);
  const benchStats = (equity: Float64Array, closedTrades: SimTrade[]) =>
    computeStats({
      dates: args.winBars.dates,
      equity,
      initCash: args.opts.initCash,
      closedTrades,
      benchmarkEquity: bench.equity,
    });
  if (args.strategy === "buyhold") {
    return {
      stats: benchStats(bench.equity, bench.trades.filter((t) => !t.open)),
      equity: bench.equity,
      costs: bench.costs,
      sim: bench,
    };
  }
  if (args.strategy === "dca") {
    const sim = simulateDca(args.winBars, {
      ...args.opts,
      amount: args.params.dcaAmount,
      freq: args.config?.dcaFreq ?? "monthly",
    });
    return { stats: benchStats(sim.equity, []), equity: sim.equity, costs: sim.costs, sim };
  }
  if (args.strategy === "dividend") {
    const sim = simulateDividendReinvest(
      args.winBars,
      args.dividends ?? [],
      args.opts,
    );
    return { stats: benchStats(sim.equity, []), equity: sim.equity, costs: sim.costs, sim };
  }
  const signals = buildStrategySignals(
    args.factory,
    args.seriesKey,
    args.uptoBars,
    args.strategy,
    args.params,
  );
  const simOpts: SimOptions = {
    ...args.opts,
    firstPrevClose:
      args.runStart > 0
        ? (args.uptoBars.close[args.runStart - 1] ?? undefined)
        : undefined,
    ...(args.config?.stopEnabled
      ? {
          stopLossPct: args.params.stopLossPct,
          takeProfitPct: args.params.takeProfitPct,
        }
      : {}),
  };
  const sim = simulateFromSignals(
    args.winBars,
    signals.entries.slice(args.runStart),
    signals.exits.slice(args.runStart),
    simOpts,
  );
  return {
    stats: benchStats(sim.equity, sim.trades.filter((t) => !t.open)),
    equity: sim.equity,
    costs: sim.costs,
    sim,
  };
}

// --- Dividend records from the calendar -----------------------------------
//
// The dividend-reinvestment strategy's only dividend source is the
// 行事曆's own ex-dividend events (calendar_events, kind "exdiv") —
// the user-confirmed known rows and the TWSE / TPEx forecast tables
// refreshCalendar maintains. An event counts only when its title
// marks it as the ex-dividend day itself (the payment-day rows are
// also kind "exdiv" and must not double-count) and its detail text
// carries a parseable per-share cash amount. Coverage is whatever
// the calendar actually holds — the response reports the record
// count and span so the page can state it honestly.

type DividendCoverage = {
  records: DividendRecord[];
  /** Earliest / latest record date for the symbol, any window. */
  from: string | null;
  to: string | null;
};

async function loadDividendRecords(
  ctx: Ctx,
  symbol: string,
): Promise<DividendCoverage> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.calendarEvents)
    .where(
      and(
        eq(schema.calendarEvents.kind, "exdiv"),
        eq(schema.calendarEvents.symbol, symbol),
      ),
    )
    .orderBy(asc(schema.calendarEvents.date));
  const byDate = new Map<string, number>();
  for (const r of rows) {
    if (r.title.includes("發放")) continue;
    if (!r.title.includes("除息") && !r.title.includes("除權息")) continue;
    const m = r.detail.match(/NT\$\s*([0-9]+(?:\.[0-9]+)?)/);
    if (!m?.[1]) continue;
    const amount = Number.parseFloat(m[1]);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    if (!byDate.has(r.date)) byDate.set(r.date, amount);
  }
  const records = [...byDate.entries()]
    .map(([date, amountPerShare]) => ({ date, amountPerShare }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return {
    records,
    from: records[0]?.date ?? null,
    to: records[records.length - 1]?.date ?? null,
  };
}

// --- Multi-symbol (rotation / rebalance) plumbing -------------------------

type BasketLoad = {
  series: BasketSeries[];
  /** Union of the members' session dates inside [from, to]. */
  axis: string[];
  /** Data span across all loaded member rows. */
  dataFrom: string | null;
  dataTo: string | null;
  names: Map<string, string>;
};

async function loadBasket(
  ctx: Ctx,
  symbols: string[],
  fromIso: string,
  toIso: string,
  adjustMode: "full" | "splitOnly" | "none" = "full",
): Promise<BasketLoad> {
  const series: BasketSeries[] = [];
  const names = new Map<string, string>();
  const axisSet = new Set<string>();
  let dataFrom: string | null = null;
  let dataTo: string | null = null;
  for (const symbol of symbols) {
    const loaded = await loadStrategyBars(ctx, symbol, fromIso, toIso, adjustMode);
    names.set(symbol, loaded.name);
    const rows = loaded.rows;
    if (rows.length > 0) {
      const firstDate = rows[0]?.date ?? null;
      const lastDate = rows[rows.length - 1]?.date ?? null;
      if (firstDate && (dataFrom === null || firstDate < dataFrom)) {
        dataFrom = firstDate;
      }
      if (lastDate && (dataTo === null || lastDate > dataTo)) {
        dataTo = lastDate;
      }
    }
    for (const r of rows) {
      if (r.date >= fromIso && r.date <= toIso) axisSet.add(r.date);
    }
    series.push({
      symbol,
      bars: barsFromRows(rows),
      tickKind: tickKindOf(symbol),
    });
  }
  return {
    series,
    axis: [...axisSet].sort(),
    dataFrom,
    dataTo,
    names,
  };
}

/** Runs one portfolio strategy (rotation / rebalance) over one axis
 *  window: the members' full bar series supply the warmup, the axis
 *  slice is the trading window, and the benchmark is the same basket
 *  bought and held (equal weights for rotation, target weights for
 *  rebalancing). */
function runMultiWindow(args: {
  basket: BasketLoad;
  axisDates: string[];
  strategy: StrategyId;
  params: StrategyParams;
  config: StrategyConfig;
  opts: {
    initCash: number;
    lotSize: number;
    feeRate: number;
    realMode?: RealModeOptions | null;
  };
}): { stats: PerfStats; equity: Float64Array; sim: MultiSimResult } {
  const { axisDates } = args;
  let sim: MultiSimResult;
  let bench: { equity: Float64Array };
  if (args.strategy === "rotation") {
    sim = simulateRotation(args.basket.series, axisDates, {
      ...args.opts,
      lookback: args.params.rotationPeriod,
    });
    bench = simulateBasketBuyHold(
      args.basket.series,
      axisDates,
      null,
      args.opts,
    );
  } else {
    const weights = weightsMapOf(args.config.weights);
    sim = simulateRebalance(
      args.basket.series,
      axisDates,
      weights,
      args.config.rebalanceFreq,
      args.opts,
    );
    bench = simulateBasketBuyHold(
      args.basket.series,
      axisDates,
      weights,
      args.opts,
    );
  }
  const stats = computeStats({
    dates: axisDates,
    equity: sim.equity,
    initCash: args.opts.initCash,
    closedTrades: sim.closedTrades,
    benchmarkEquity: bench.equity,
  });
  return { stats, equity: sim.equity, sim };
}

const wfWindowOut = z.object({
  index: z.number(),
  trainFrom: z.string(),
  trainTo: z.string(),
  testFrom: z.string(),
  testTo: z.string(),
  bestParams: z.array(
    z.object({ key: z.string(), label: z.string(), value: z.number() }),
  ),
  trainReturnPct: z.number(),
  testReturnPct: z.number(),
  testSharpe: z.number().nullable(),
  testMaxDrawdownPct: z.number(),
  testTrades: z.number(),
  // Layer 2: the test slice's cost summary (null when real mode
  // was off).
  costs: strategyCostOut.nullable(),
});

const walkForwardResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  isIndex: z.boolean(),
  strategy: z.string(),
  strategyLabel: z.string(),
  sortBy: z.string(),
  sortLabel: z.string(),
  historyNote: z.string(),
  dataFrom: z.string().nullable(),
  dataTo: z.string().nullable(),
  runFrom: z.string().nullable(),
  runTo: z.string().nullable(),
  trainDays: z.number(),
  testDays: z.number(),
  stepDays: z.number(),
  windowLimit: z.number(),
  combosPerWindow: z.number(),
  elapsedMs: z.number(),
  windows: z.array(wfWindowOut),
  summary: z
    .object({
      windowCount: z.number(),
      oosTotalReturnPct: z.number(),
      avgWindowReturnPct: z.number(),
      /** Mean of the test windows' FinRL-style reward scores, in
       *  percentage points (null when no window could be scored). */
      avgRewardScore: z.number().nullable(),
      profitableWindowPct: z.number(),
      stableParams: z.array(
        z.object({ key: z.string(), label: z.string(), value: z.number() }),
      ),
      stableParamsLabel: z.string(),
      stableCount: z.number(),
    })
    .nullable(),
  oosDates: z.array(z.string()),
  oosEquity: z.array(z.number()),
});

type WalkForwardOut = z.infer<typeof walkForwardResponse>;

const robustnessResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  isIndex: z.boolean(),
  strategy: z.string(),
  strategyLabel: z.string(),
  historyNote: z.string(),
  dataFrom: z.string().nullable(),
  dataTo: z.string().nullable(),
  runFrom: z.string().nullable(),
  runTo: z.string().nullable(),
  sessions: z.number(),
  elapsedMs: z.number(),
  baseParams: z.array(
    z.object({ key: z.string(), label: z.string(), value: z.number() }),
  ),
  base: z
    .object({
      totalReturnPct: z.number(),
      sharpe: z.number().nullable(),
      maxDrawdownPct: z.number(),
      profitFactor: z.number().nullable(),
      winRatePct: z.number().nullable(),
      totalTrades: z.number(),
    })
    .nullable(),
  rows: z.array(
    z.object({
      params: z.array(
        z.object({ key: z.string(), label: z.string(), value: z.number() }),
      ),
      isBase: z.boolean(),
      totalReturnPct: z.number(),
      sharpe: z.number().nullable(),
      maxDrawdownPct: z.number(),
      profitFactor: z.number().nullable(),
      winRatePct: z.number().nullable(),
      totalTrades: z.number(),
    }),
  ),
  summary: z
    .object({
      combos: z.number(),
      returnBest: z.number(),
      returnWorst: z.number(),
      returnMedian: z.number(),
      sharpeBest: z.number().nullable(),
      sharpeWorst: z.number().nullable(),
      sharpeMedian: z.number().nullable(),
      profitableSharePct: z.number(),
      maxDeviationPp: z.number(),
    })
    .nullable(),
  conclusion: z.string(),
});

type RobustnessOut = z.infer<typeof robustnessResponse>;

// ---------------------------------------------------------------------------
// 策略比較 (strategy comparison, phase 4) — runStrategyComparison runs
// every library template (or a chosen subset) over ONE symbol and
// ONE period with each template's default parameters, so the results
// sit side by side: total return, Sharpe, max drawdown, win rate,
// trade count and the same-period benchmark. Signal strategies run
// with the stop overlay at its defaults （停損 8% / 停利 15%); the
// two portfolio strategies run over their default baskets; dividend
// reinvestment runs only when the symbol has calendar dividend
// records (otherwise its row says so). Read-only like the others.
// ---------------------------------------------------------------------------

const STRATEGY_GROUPS: Record<StrategyId, string> = {
  ma_cross: "趨勢類",
  macd: "趨勢類",
  momentum: "趨勢類",
  gp_model: "趨勢類",
  rsi: "震盪類",
  bbands: "震盪類",
  mean_rev: "震盪類",
  dca: "資產配置類",
  rotation: "資產配置類",
  rebalance: "資產配置類",
  dividend: "資產配置類",
  buyhold: "基準類",
};

const LIBRARY_ORDER: StrategyId[] = [
  "ma_cross",
  "macd",
  "momentum",
  "gp_model",
  "rsi",
  "bbands",
  "mean_rev",
  "dca",
  "rotation",
  "rebalance",
  "dividend",
  "buyhold",
];

const comparisonResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  isIndex: z.boolean(),
  runFrom: z.string().nullable(),
  runTo: z.string().nullable(),
  sessions: z.number(),
  elapsedMs: z.number(),
  rows: z.array(
    z.object({
      strategy: z.string(),
      label: z.string(),
      group: z.string(),
      ok: z.boolean(),
      message: z.string(),
      paramsNote: z.string(),
      totalReturnPct: z.number().nullable(),
      sharpe: z.number().nullable(),
      maxDrawdownPct: z.number().nullable(),
      winRatePct: z.number().nullable(),
      tradeCount: z.number(),
      benchmarkReturnPct: z.number().nullable(),
      // Layer 2: the strategy's cost summary under real mode
      // (null when real mode was off or the row did not run).
      costs: strategyCostOut.nullable(),
      // FinRL-style reward score for this strategy's run, in
      // percentage points (null when the row did not run or the
      // run is too short to annualize).
      rewardScore: z.number().nullable(),
    }),
  ),
});

type ComparisonOut = z.infer<typeof comparisonResponse>;

// ---------------------------------------------------------------------------
// Layer 4 — order book & position management (zipline-style Order
// Management / Position Management formalized over layers 1–3).
//
// Every run of the four research tools records its executions into
// strategy_orders and replaces its strategy's rows in
// strategy_positions with the run's end-of-window holdings:
//   - 單一回測 (single) and 策略比較 (compare) record ALL orders.
//   - 網格搜尋 (grid) records only the best-ranked combination's
//     orders (re-run once after ranking); Walk-Forward records only
//     the most-stable (most frequent winning) combination's orders,
//     re-run over the full requested range.
// Orders are derived from the run's OWN simulation result, never
// recomputed differently: in real mode they are the engine's order
// log verbatim (status / partial fills / commission / tax /
// slippage); with real mode off they are normalized from the
// trades (signal strategies / buy-and-hold / DCA / dividend) or the
// portfolio legs (rotation / rebalance), with commission = the
// run's fee rate × amount (0 at the default 0% fee), tax and
// slippage 0 — the layer-2 models simply were not active — plus one
// unfilled order per price-limit-blocked signal. Positions replay
// the recorded orders with the average-cost method (buy fees
// included), the same cost basis the engine's own P/L uses.
// Recording is best-effort: it runs after the response figures are
// computed and any failure is swallowed, so a backtest's numbers
// can never change because of the bookkeeping. The book keeps the
// newest 1,000 orders; older ones are deleted on write.
// ---------------------------------------------------------------------------

type OrderSource = "single" | "compare" | "grid" | "walk_forward";

const ORDER_SOURCE_LABELS: Record<OrderSource, string> = {
  single: "單一回測",
  compare: "策略比較",
  grid: "網格搜尋",
  walk_forward: "Walk-Forward",
};

const STRATEGY_ORDER_RETENTION = 1000;

type NormalizedOrder = {
  signalDate: string;
  fillDate: string | null;
  symbol: string;
  side: "buy" | "sell";
  status: "filled" | "partial" | "unfilled" | "pending";
  reason: string;
  orderedShares: number;
  filledShares: number;
  price: number | null;
  amount: number;
  commission: number;
  tax: number;
  slippageCost: number;
  note: string;
};

function strategySymbolName(symbol: string): string {
  return symbol === "t00"
    ? "加權指數"
    : symbol === "basket"
      ? "組合"
      : (NAME_BY_SYMBOL.get(symbol) ?? symbol);
}

/** Real mode: the engine's order log, verbatim. */
function ordersFromRealOrders(
  simOrders: SimOrder[],
  defaultSymbol: string,
): NormalizedOrder[] {
  return simOrders.map((o) => ({
    signalDate: o.signalDate,
    fillDate:
      (o.status === "filled" || o.status === "partial") && o.date
        ? o.date
        : null,
    symbol: o.symbol ?? defaultSymbol,
    side: o.side,
    status: o.status,
    reason: o.reason,
    orderedShares: o.orderedShares,
    filledShares: o.filledShares,
    price: o.price,
    amount: o.amount,
    commission: o.commission,
    tax: o.tax,
    slippageCost: o.slippageCost,
    note: o.note,
  }));
}

/**
 * Real mode off, single-symbol strategies: one filled order per
 * trade entry and per trade exit, plus one unfilled order per
 * price-limit-blocked signal. Signal strategies date the order to
 * the signal session (the close that produced it); the scheduled
 * strategies (buy-and-hold / DCA / dividend reinvestment) date it
 * to the execution session itself, matching the real-mode logs.
 */
function ordersFromTrades(args: {
  trades: SimTrade[];
  blocked: BlockedSignal[];
  feeRate: number;
  dates: string[];
  defaultSymbol: string;
  scheduled: boolean;
}): NormalizedOrder[] {
  const out: NormalizedOrder[] = [];
  const signalDateOf = (idx: number, execDate: string): string =>
    args.scheduled
      ? execDate
      : idx > 0
        ? (args.dates[idx - 1] ?? execDate)
        : execDate;
  for (const t of args.trades) {
    const symbol = t.symbol ?? args.defaultSymbol;
    const buyAmount = t.shares * t.entryPrice;
    out.push({
      signalDate: signalDateOf(t.entryIndex, t.entryDate),
      fillDate: t.entryDate,
      symbol,
      side: "buy",
      status: "filled",
      reason: "",
      orderedShares: t.shares,
      filledShares: t.shares,
      price: t.entryPrice,
      amount: buyAmount,
      commission: buyAmount * args.feeRate,
      tax: 0,
      slippageCost: 0,
      note: "",
    });
    if (!t.open && t.exitDate != null && t.exitPrice != null) {
      const sellAmount = t.shares * t.exitPrice;
      const stopNote =
        t.exitReason === "stop_loss"
          ? "停損出場"
          : t.exitReason === "take_profit"
            ? "停利出場"
            : "";
      out.push({
        signalDate:
          t.exitReason != null
            ? t.exitDate
            : signalDateOf(t.exitIndex ?? t.entryIndex, t.exitDate),
        fillDate: t.exitDate,
        symbol,
        side: "sell",
        status: "filled",
        reason: "",
        orderedShares: t.shares,
        filledShares: t.shares,
        price: t.exitPrice,
        amount: sellAmount,
        commission: sellAmount * args.feeRate,
        tax: 0,
        slippageCost: 0,
        note: stopNote,
      });
    }
  }
  for (const b of args.blocked) {
    out.push({
      signalDate: b.signalDate,
      fillDate: null,
      symbol: args.defaultSymbol,
      side: b.side,
      status: "unfilled",
      reason: b.reason,
      orderedShares: 0,
      filledShares: 0,
      price: null,
      amount: 0,
      commission: 0,
      tax: 0,
      slippageCost: 0,
      note:
        b.reason === "limit_up"
          ? `訊號日收盤達漲停 ${Math.round(b.limitPrice * 100) / 100}，原定 ${b.executeDate} 買進未成交`
          : `訊號日收盤達跌停 ${Math.round(b.limitPrice * 100) / 100}，原定 ${b.executeDate} 賣出未成交`,
    });
  }
  out.sort((a, b) =>
    (a.fillDate ?? a.signalDate).localeCompare(b.fillDate ?? b.signalDate),
  );
  return out;
}

/** Real mode off, portfolio strategies: one filled order per leg. */
function ordersFromLegs(
  legs: PortfolioLeg[],
  feeRate: number,
): NormalizedOrder[] {
  return legs.map((l) => ({
    signalDate: l.date,
    fillDate: l.date,
    symbol: l.symbol,
    side: l.side,
    status: "filled" as const,
    reason: "",
    orderedShares: l.shares,
    filledShares: l.shares,
    price: l.price,
    amount: l.amount,
    commission: l.amount * feeRate,
    tax: 0,
    slippageCost: 0,
    note: l.reason,
  }));
}

/** End-of-run holdings from the recorded orders: average-cost
 *  replay (buy commission folded into the cost basis, exactly the
 *  basis the engine's trade P/L uses; sells shrink the share count
 *  at the running average). */
function replayPositions(
  orders: NormalizedOrder[],
): Array<{ symbol: string; shares: number; avgCost: number }> {
  const by = new Map<string, { shares: number; cost: number }>();
  for (const o of orders) {
    if (
      (o.status !== "filled" && o.status !== "partial") ||
      o.filledShares <= 0 ||
      o.price == null
    ) {
      continue;
    }
    const cur = by.get(o.symbol) ?? { shares: 0, cost: 0 };
    if (o.side === "buy") {
      cur.cost += o.filledShares * o.price + o.commission;
      cur.shares += o.filledShares;
    } else {
      const avg = cur.shares > 0 ? cur.cost / cur.shares : 0;
      cur.shares -= o.filledShares;
      if (cur.shares < 1e-9) {
        cur.shares = 0;
        cur.cost = 0;
      } else {
        cur.cost = avg * cur.shares;
      }
    }
    by.set(o.symbol, cur);
  }
  return [...by.entries()]
    .filter(([, v]) => v.shares > 1e-6)
    .map(([symbol, v]) => ({
      symbol,
      shares: Math.round(v.shares * 10000) / 10000,
      avgCost:
        v.shares > 0 ? Math.round((v.cost / v.shares) * 1000000) / 1000000 : 0,
    }));
}

/** Records one finished run: appends its orders (trimming the book
 *  to the newest 1,000), replaces the strategy's position rows with
 *  the run's end holdings, and upserts the strategy's latest-run
 *  header. Best-effort — never throws into the caller's response. */
async function recordStrategyRun(
  ctx: Ctx,
  args: {
    strategy: StrategyId;
    source: OrderSource;
    runSymbol: string;
    runFrom: string | null;
    runTo: string | null;
    paramsNote: string;
    orders: NormalizedOrder[];
  },
): Promise<void> {
  try {
    const db = ctx.db<typeof schema>();
    const now = new Date();
    const r2 = (v: number): number => Math.round(v * 100) / 100;
    const r4 = (v: number): number => Math.round(v * 10000) / 10000;
    if (args.orders.length > 0) {
      await db.insert(schema.strategyOrders).values(
        args.orders.map((o) => ({
          strategy: args.strategy,
          strategyLabel: STRATEGY_LABELS[args.strategy],
          symbol: o.symbol,
          symbolName: strategySymbolName(o.symbol),
          side: o.side,
          status: o.status,
          reason: o.reason,
          orderedShares: r4(o.orderedShares),
          filledShares: r4(o.filledShares),
          orderDate: o.signalDate,
          fillDate: o.fillDate,
          price: o.price == null ? null : r2(o.price),
          amount: r2(o.amount),
          commission: r2(o.commission),
          tax: r2(o.tax),
          slippageCost: r2(o.slippageCost),
          source: args.source,
          note: o.note,
        })),
      );
      // Retention: keep only the newest STRATEGY_ORDER_RETENTION.
      const boundary = await db
        .select({ id: schema.strategyOrders.id })
        .from(schema.strategyOrders)
        .orderBy(desc(schema.strategyOrders.id))
        .limit(1)
        .offset(STRATEGY_ORDER_RETENTION - 1);
      const cutoff = boundary[0]?.id;
      if (cutoff != null) {
        await db
          .delete(schema.strategyOrders)
          .where(lt(schema.strategyOrders.id, cutoff));
      }
    }
    const positions = replayPositions(args.orders);
    await db
      .delete(schema.strategyPositions)
      .where(eq(schema.strategyPositions.strategy, args.strategy));
    if (positions.length > 0) {
      await db.insert(schema.strategyPositions).values(
        positions.map((p) => ({
          strategy: args.strategy,
          strategyLabel: STRATEGY_LABELS[args.strategy],
          symbol: p.symbol,
          symbolName: strategySymbolName(p.symbol),
          shares: p.shares,
          avgCost: p.avgCost,
          source: args.source,
          runSymbol: args.runSymbol,
          runFrom: args.runFrom,
          runTo: args.runTo,
          updatedAt: now,
        })),
      );
    }
    await db
      .delete(schema.strategyLatestRuns)
      .where(eq(schema.strategyLatestRuns.strategy, args.strategy));
    await db.insert(schema.strategyLatestRuns).values({
      strategy: args.strategy,
      strategyLabel: STRATEGY_LABELS[args.strategy],
      source: args.source,
      runSymbol: args.runSymbol,
      runFrom: args.runFrom,
      runTo: args.runTo,
      paramsNote: args.paramsNote,
      orderCount: args.orders.length,
      updatedAt: now,
    });
    ctx.invalidateQueries();
  } catch {
    // Bookkeeping must never break or alter a backtest response.
  }
}

/** Taipei calendar date (YYYY-MM-DD) for "today". */
function taipeiTodayIso(): string {
  const d = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

const strategyOrderRowOut = z.object({
  id: z.number(),
  strategy: z.string(),
  strategyLabel: z.string(),
  symbol: z.string(),
  symbolName: z.string(),
  side: z.enum(["buy", "sell"]),
  status: z.enum(["filled", "partial", "unfilled", "pending"]),
  reason: z.string(),
  orderedShares: z.number(),
  filledShares: z.number(),
  orderDate: z.string(),
  fillDate: z.string().nullable(),
  price: z.number().nullable(),
  amount: z.number(),
  commission: z.number(),
  tax: z.number(),
  slippageCost: z.number(),
  source: z.string(),
  sourceLabel: z.string(),
  note: z.string(),
  createdAt: z.string(),
});

const strategyOrdersResponse = z.object({
  total: z.number(),
  matched: z.number(),
  retentionLimit: z.number(),
  orders: z.array(strategyOrderRowOut),
});

const strategyPositionsResponse = z.object({
  runs: z.array(
    z.object({
      strategy: z.string(),
      strategyLabel: z.string(),
      source: z.string(),
      sourceLabel: z.string(),
      runSymbol: z.string(),
      runFrom: z.string().nullable(),
      runTo: z.string().nullable(),
      paramsNote: z.string(),
      orderCount: z.number(),
      updatedAt: z.string(),
    }),
  ),
  positions: z.array(
    z.object({
      strategy: z.string(),
      strategyLabel: z.string(),
      symbol: z.string(),
      symbolName: z.string(),
      shares: z.number(),
      avgCost: z.number(),
      latestPrice: z.number().nullable(),
      quoteDate: z.string().nullable(),
      marketValue: z.number().nullable(),
      unrealizedPnl: z.number().nullable(),
      unrealizedPct: z.number().nullable(),
      source: z.string(),
      sourceLabel: z.string(),
    }),
  ),
});

const strategyScheduleResponse = z.object({
  today: z.string(),
  lastSession: z.string().nullable(),
  schedules: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      rule: z.string(),
      nextDate: z.string(),
      estimated: z.boolean(),
    }),
  ),
});

// ---------------------------------------------------------------------------
// Background warmup (背景預熱）: run by the weekday 14:10 artifact-action
// cron so the heavy data paths are already warm when the user opens the
// page. Steps run SEQUENTIALLY (never parallel fan-out against the
// exchange APIs) and each step is isolated: one source failing records
// its own failure and the remaining steps still run. Durable results
// land in the existing stores (quote_snapshots / market_snapshots /
// calendar_events); the compute steps only fill the existing in-memory
// caches (66-session history, prediction preview, method trials,
// sector rotation, institutional data, international indices) — no
// prediction, lock, grading or ledger logic runs here.
// ---------------------------------------------------------------------------

async function doWarmMarketData(
  ctx: Ctx,
): Promise<z.infer<typeof warmMarketResponse>> {
  const steps: Array<z.infer<typeof warmStepOut>> = [];
  const run = async (
    key: string,
    label: string,
    fn: () => Promise<{ ok: boolean; message: string }>,
  ): Promise<void> => {
    const started = Date.now();
    try {
      const r = await fn();
      steps.push({
        key,
        label,
        ok: r.ok,
        message: r.message,
        ms: Date.now() - started,
      });
    } catch (err) {
      steps.push({
        key,
        label,
        ok: false,
        message: err instanceof Error ? err.message : String(err),
        ms: Date.now() - started,
      });
    }
  };

  // The warm is the scheduled maintainer: it forces its fetches so a
  // newly published close file is picked up even when a page open
  // fetched (and cached the older file) minutes earlier.
  await run("quote", "即時報價", async () => {
    const r = await doRefreshQuote(ctx, { force: true });
    return { ok: r.ok, message: r.message };
  });
  await run("market", "全市場快照", async () => {
    const r = await doRefreshMarket(ctx, { force: true });
    return { ok: r.ok, message: r.message };
  });
  await run("calendar", "行事曆", async () => {
    const r = await doRefreshCalendar(ctx);
    return { ok: r.ok, message: r.message };
  });

  const market = await loadMarket(ctx);
  const tradeDate = market?.tradeDate ?? "";
  if (tradeDate) {
    await run("history", "66 日全市場歷史與模型榜", async () => {
      const sessions = await buildHistory(tradeDate);
      if (sessions.length < 30) {
        return {
          ok: false,
          message: `歷史交易日不足（${sessions.length} 日）`,
        };
      }
      const boards = computeStockBoards(sessions);
      return {
        ok: boards.ok,
        message: `${boards.message}（${sessions.length} 個交易日）`,
      };
    });
    await run("inst", "法人與融資資料", async () => {
      const data = await computeInstData(tradeDate);
      return {
        ok: data.daysUsed > 0,
        message: `法人資料 ${data.daysUsed} 個交易日`,
      };
    });
  } else {
    steps.push({
      key: "history",
      label: "66 日全市場歷史與模型榜",
      ok: false,
      message: "全市場快照尚未建立，略過",
      ms: 0,
    });
    steps.push({
      key: "inst",
      label: "法人與融資資料",
      ok: false,
      message: "全市場快照尚未建立，略過",
      ms: 0,
    });
  }

  const warmParams = await loadMethodParams(ctx);
  await run("preview", "大盤預測試算", async () => {
    const r = await computePredictionPreview(warmParams.gp);
    return {
      ok: r.ok,
      message: r.ok ? `試算基準日 ${r.asOf ?? "—"}` : r.message,
    };
  });
  await run("methods", "方法 3／四試算", async () => {
    const r = await computeMethodTrials(warmParams.tech, warmParams.arima);
    const ok = r.tech != null || r.arima != null;
    return {
      ok,
      message: ok
        ? `試算基準日 ${r.asOf ?? "—"}`
        : "方法 3／四試算未產生結果",
    };
  });
  await run("sectors", "板塊輪動", async () => {
    const r = await computeSectorRotation(ctx);
    return { ok: r.ok, message: r.message };
  });
  await run("intl", "國際指數", async () => {
    const r = await computeUsMarket(ctx);
    return {
      ok: r.ok,
      message: r.ok ? `已取得 ${r.indices.length} 個指數` : r.message,
    };
  });

  return {
    ok: steps.every((s) => s.ok),
    marketTradeDate: tradeDate,
    warmedAt: new Date().toISOString(),
    steps,
  };
}

// ---------------------------------------------------------------------------
// 模擬交易 (three-layer restructure, 2026-12-01): two zones. The
// 策略比較 zone holds the paper accounts (sim_accounts /
// sim_positions / sim_trades). The original four (gp_model /
// ma_cross / dca / buyhold) all opened 2026-12-02 with NT$1,000,000
// cash and zero shares; two method accounts joined on 2026-12-08
// (weekly = 方法 6・週期望值， hht = 方法 7・HHT) under the same
// rules — NT$1,000,000 cash opening on the day the account is first
// seeded, the same three daily checkpoints (09:05 / 12:10 / 13:20)
// and the same backtest real-mode cost rules (commission 0.1425% x
// 0.6 min NT$20; sell tax 0.3% stocks / 0.1% ETFs) — only the
// strategy differs, so the comparison reflects the strategies
// themselves. Both method accounts trade only 0050, because methods
// six and seven predict the TAIEX itself. A strategy-library
// template account (bbands = 布林通道策略（方法8・布林帶均值回歸）， 20-session 2σ) joined
// the same day under the same opening / checkpoint / cost rules,
// trading only 0050 as the TAIEX proxy. The 實盤對照 zone is the
// mantra ledger (positions / portfolio_trades, opened 2026-11-26
// with 16 core x 1 lot + cash, zero-fee), presented as 口訣策略
// and never ranked with the comparison accounts. Backtest tables
// are never written from here.
// ---------------------------------------------------------------------------

const SIM_OPEN_DATE = "2026-12-02";
const SIM_PRICE_DATE = "2026-12-01";
// Published defaults omit user records.
const MANTRA_OPEN_TOTAL = 0;
// Era 1 of the mantra ledger opened 2026-11-26; era 2 (the restart)
// started 2026-12-10 with cash only and joins the comparison.
// MANTRA_RESTART_DATE is only a data fallback for eras whose
// restartDate was never recorded (openDate / startDate when
// state.restartDate is null) — it is NOT a date gate: restarts are
// purely manual, from the 模擬交易 page's restart button.
const MANTRA_ERA1_START = "2026-11-26";
const MANTRA_RESTART_DATE = "2026-12-10";

const SIM_TEMPLATE_ACCOUNTS: Array<{
  key: string;
  label: string;
  ruleNote: string;
  // Accounts added after the original 2026-12-02 opening open on
  // the day they are first seeded (dynamicStart) instead of being
  // backdated to SIM_OPEN_DATE — their ledgers only ever contain
  // checkpoints that actually ran after they existed.
  dynamicStart?: boolean;
}> = [
  {
    key: "gp_model",
    label: "gp_model 策略",
    ruleNote:
      "方法 1技術子模型的大盤訊號決定全帳進出：上漲機率 ≥55% 時現金全數買進 0050（大盤代理）、≤45% 時 0050 全數賣出轉現金，介於中間維持現狀。門檻與回測範本預設相同（55／45）。",
  },
  {
    key: "ma_cross",
    label: "DMAC 策略（雙均線交叉）",
    ruleNote:
      "21 檔逐檔各自的雙均線訊號（SMA 10／50，比照回測範本預設）：黃金交叉買進至等權重目標（帳本總值 ÷ 21）、死亡交叉全數賣出。均線以 Yahoo Finance 日線收盤計算，穿越以檢查點當下價格判定。",
  },
  {
    key: "dca",
    label: "DCA 策略（定期定額）",
    ruleNote:
      "每月第一個交易日的 09:05 檢查點固定 NT$10,000 買進 0050（比照回測範本預設金額；整數股數、餘額留現金），其餘時點不動作。",
  },
  {
    key: "buyhold",
    label: "買進持有（對照基準）",
    ruleNote:
      "開局第一個檢查點把現金全數買進 0050，之後不再交易，作為對照基準。",
  },
  {
    key: "weekly",
    label: "週期望值策略（方法 6）",
    ruleNote:
      "方法 6・週期望值預測的操作帳：每週五收盤後鎖定的下週期望值決定整週部位——把 3 個月與 6 個月兩窗口的期望週漲幅平均，再以方法 6的持平帶（±0.3%）判方向：平均期望值偏漲時現金全數買進 0050 持有、偏跌時 0050 全數賣出轉現金、持平則維持現狀不動。交易在下一個交易日的檢查點以即時價執行（鎖定在週五 21:35、晚於當日檢查點），部位維持到次週五的新鎖定生效為止。方法 6預測的對象是加權指數，故只交易 0050（大盤代理）。",
    dynamicStart: true,
  },
  {
    key: "hht",
    label: "HHT 策略（方法 7）",
    ruleNote:
      "方法 7・HHT 週期預測的操作帳：每日鎖定預測（07:30 定案優先，無定案時用前晚 21:30 初估；被標記資料品質問題的鎖定不採用）決定當日部位——偏漲時現金全數買進 0050 持有、偏跌時 0050 全數賣出轉現金、持平維持現狀。方法 7預測的對象是加權指數，故只交易 0050（大盤代理）。當日尚無鎖定時不交易。",
    dynamicStart: true,
  },
  {
    key: "bbands",
    // Display name per the user (2026-12-10): 布林通道. This is
    // the SAME account as 布林通道策略（方法8・布林帶均值回歸） (the strategy
    // library's Bollinger mean-reversion template, 0050 only,
    // 20-session 2σ) — the label leads with 布林通道 so the user
    // recognises it in the comparison table; the rule note keeps
    // the method-8 identity explicit.
    label: "布林通道策略（方法8・布林帶均值回歸）",
    ruleNote:
      "策略庫「布林通道策略（方法8・布林帶均值回歸）」範本的操作帳（20 日、2σ，比照回測範本預設）：以 0050 日線收盤計算布林帶，檢查點價格下穿下軌時現金全數買進 0050、上穿上軌時 0050 全數賣出轉現金，未穿越維持現狀。策略標的以 0050 為加權指數代理，故只交易 0050。",
    dynamicStart: true,
  },
];

// Sim-account cost model = the backtest's real mode (engine
// realCommission / realTax): 0.1425% x 0.6 discount, min NT$20 per
// order; sell tax by tickKindOf (stock 0.3% / ETF 0.1%). Buy cost
// basis includes the commission, as in the backtest.
const SIM_FEE_DISCOUNT = 0.6;

// ---------------------------------------------------------------------------
// Sim-account parameters （模擬帳戶參數・手動調整， added 2026-12-09)
//
// Each strategy-comparison account's key parameters are tunable from
// its own panel on the 模擬交易 page (updateSimAccountParams),
// stored in sim_account_params and logged in sim_account_param_log
// — the same shape as the 成績 page's method parameters, but a
// separate layer: these steer the paper accounts only, never the
// prediction methods or the backtest templates. Defaults below are
// exactly the values the accounts have always run with (they mirror
// DEFAULT_STRATEGY_PARAMS), so an untouched artifact behaves
// identically. runSimCheckpoint reads the active set at each
// checkpoint, so a saved change steers FUTURE checkpoints only —
// executed trades, snapshots and history are never recomputed.
// The weekly account's flat band falls back to 方法 6's own flat
// band (method_params) until the account has a stored value of its
// own; the hht account's follow thresholds gate the account's trades
// on top of 方法 7's locks, whose own thresholds are untouched.
// Buy-and-hold has no tunable parameters by definition.

type SimAccountKey =
  | "gp_model"
  | "ma_cross"
  | "dca"
  | "buyhold"
  | "weekly"
  | "hht"
  | "bbands";
const SIM_ACCOUNT_KEYS: SimAccountKey[] = [
  "gp_model",
  "ma_cross",
  "dca",
  "buyhold",
  "weekly",
  "hht",
  "bbands",
];

const SIM_PARAM_DEFS: Record<
  SimAccountKey,
  { label: string; note: string; defs: ParamDef[] }
> = {
  gp_model: {
    label: "gp_model 策略",
    note: "技術子模型上漲機率達到進場門檻時現金全數買進 0050、跌到出場門檻時全數賣出轉現金，介於中間維持現狀。門檻調整只影響之後的檢查點。",
    defs: [
      { key: "gpEntry", label: "進場門檻（上漲機率 ≥ %）", min: 51, max: 95, step: 1, def: 55, decimals: 0 },
      { key: "gpExit", label: "出場門檻（上漲機率 ≤ %）", min: 5, max: 49, step: 1, def: 45, decimals: 0 },
    ],
  },
  ma_cross: {
    label: "DMAC 策略（雙均線交叉）",
    note: "21 檔逐檔以短／長均線交叉決定進出：黃金交叉買進至等權重目標、死亡交叉全數賣出。天數調整後均線改用新天數計算，只影響之後的檢查點。",
    defs: [
      { key: "fastPeriod", label: "短均線天數（SMA）", min: 2, max: 60, step: 1, def: 10, decimals: 0 },
      { key: "slowPeriod", label: "長均線天數（SMA）", min: 10, max: 250, step: 1, def: 50, decimals: 0 },
    ],
  },
  dca: {
    label: "DCA 策略（定期定額）",
    note: "每月第一個交易日的 09:05 檢查點以此金額買進 0050（整數股數、餘額留現金）。金額調整自下一個月的月投起適用，本月已買進的不重算。",
    defs: [
      { key: "dcaAmount", label: "每月投入金額（NT$）", min: 1000, max: 200000, step: 500, def: 10000, decimals: 0 },
    ],
  },
  buyhold: {
    label: "買進持有（對照基準）",
    note: "買進持有沒有可調參數：開局第一個檢查點把現金全數買進 0050、之後不再交易——不再交易正是它的定義，因此本帳戶不開放參數調整。",
    defs: [],
  },
  weekly: {
    label: "週期望值策略（方法 6）",
    note: "本帳戶以兩窗口平均期望值對持平帶判方向：超過 +帶寬判偏漲（買進持有）、低於 −帶寬判偏跌（轉現金）、帶內維持現狀。未在本面板儲存過時，帶寬跟隨成績頁方法 6的持平帶；在此儲存後本帳戶改用自己儲存的值，方法 6本身的鎖定與驗收不受影響。",
    defs: [
      { key: "flatBand", label: "持平帶寬（±%）", min: 0.05, max: 1, step: 0.05, def: 0.3, decimals: 2 },
    ],
  },
  hht: {
    label: "HHT 策略（方法 7）",
    note: "本帳戶跟隨方法 7每日鎖定的方向，但另有跟進門檻：偏漲鎖定的機率未達買進門檻、或偏跌鎖定的機率未達賣出門檻時，該日維持現狀不交易。方法 7本身的鎖定與門檻（成績頁）不受影響；鎖定未記錄機率時只依方向跟進。",
    defs: [
      { key: "buyThreshold", label: "偏漲跟進門檻（鎖定機率 ≥ %）", min: 51, max: 90, step: 1, def: 55, decimals: 0 },
      { key: "sellThreshold", label: "偏跌跟進門檻（鎖定機率 ≤ %）", min: 10, max: 49, step: 1, def: 45, decimals: 0 },
    ],
  },
  bbands: {
    label: "布林通道策略（方法8・布林帶均值回歸）",
    note: "以 0050 日線收盤計算布林帶：檢查點價格下穿下軌買進、上穿上軌賣出。天數與標準差倍數調整只影響之後的檢查點。",
    defs: [
      { key: "bbPeriod", label: "均線天數", min: 5, max: 60, step: 1, def: 20, decimals: 0 },
      { key: "bbMult", label: "標準差倍數（σ）", min: 0.5, max: 4, step: 0.1, def: 2, decimals: 1 },
    ],
  },
};

/** The merge base for one sim account: the declared defaults, with
 *  the weekly account's flat band defaulting to 方法 6's active
 *  flat band until the account stores its own value. */
async function simParamBase(
  ctx: Ctx,
  key: SimAccountKey,
): Promise<Record<string, number>> {
  const base: Record<string, number> = {};
  for (const d of SIM_PARAM_DEFS[key].defs) base[d.key] = d.def;
  if (key === "weekly") {
    const mp = await loadMethodParams(ctx);
    base.flatBand = mp.weekly.flatBand ?? FLAT_BAND;
  }
  return base;
}

/** Clamp / snap an arbitrary stored or submitted sim-parameter
 *  object to the account's declared ranges over the given base;
 *  unknown keys are dropped. DMAC keeps fast < slow. */
function sanitizeSimParams(
  key: SimAccountKey,
  raw: unknown,
  base: Record<string, number>,
): Record<string, number> {
  const out = { ...base };
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    for (const d of SIM_PARAM_DEFS[key].defs) {
      const v = rec[d.key];
      if (typeof v === "number" && Number.isFinite(v)) {
        const clamped = clamp(v, d.min, d.max);
        const steps = Math.round((clamped - d.min) / d.step);
        out[d.key] = Math.round((d.min + steps * d.step) * 1000) / 1000;
      }
    }
  }
  if (key === "ma_cross") {
    const fast = out.fastPeriod ?? 10;
    const slow = out.slowPeriod ?? 50;
    if (fast >= slow) out.fastPeriod = Math.max(2, slow - 1);
  }
  return out;
}

/** The active parameter set of every sim account (stored values
 *  merged over the defaults / fallbacks). */
async function loadSimAccountParams(
  ctx: Ctx,
): Promise<Record<SimAccountKey, Record<string, number>>> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.simAccountParams);
  const out = {} as Record<SimAccountKey, Record<string, number>>;
  for (const key of SIM_ACCOUNT_KEYS) {
    const base = await simParamBase(ctx, key);
    const row = rows.find((r) => r.accountKey === key);
    out[key] = sanitizeSimParams(
      key,
      row ? parseParamsJson(row.params) : null,
      base,
    );
  }
  return out;
}

const simPositionOut = z.object({
  symbol: z.string(),
  name: z.string(),
  shares: z.number(),
  avgCost: z.number(),
  latestPrice: z.number().nullable(),
  marketValue: z.number(),
  unrealizedPnl: z.number(),
  unrealizedPct: z.number().nullable(),
});

const simTradeOut = z.object({
  id: z.number(),
  date: z.string(),
  checkpoint: z.string(),
  symbol: z.string(),
  name: z.string(),
  side: z.enum(["buy", "sell"]),
  shares: z.number(),
  price: z.number(),
  amount: z.number(),
  commission: z.number(),
  tax: z.number(),
  cashAfter: z.number(),
  realizedPnl: z.number().nullable(),
  signal: z.string(),
  note: z.string().nullable(),
});

const simAccountOut = z.object({
  key: z.string(),
  generation: z.number().int().optional(),
  label: z.string(),
  ruleNote: z.string(),
  startDate: z.string(),
  startingCash: z.number(),
  openingTotal: z.number(),
  commonBase: z.number().nullable(),
  cash: z.number(),
  positionsValue: z.number(),
  totalAssets: z.number(),
  returnSinceStartPct: z.number().nullable(),
  commonReturnPct: z.number().nullable(),
  maxDrawdownPct: z.number().nullable(),
  tradeCount: z.number(),
  positions: z.array(simPositionOut),
  trades: z.array(simTradeOut),
  curve: z.array(z.object({ date: z.string(), total: z.number() })),
  // Per-account parameter panel （模擬帳戶參數）: definitions, the
  // active values, the panel note and the recent change log. Empty
  // for the mantra account (its rules are the mantras themselves).
  paramDefs: z.array(methodParamDefOut),
  params: z.record(z.string(), z.number()),
  paramNote: z.string(),
  paramLog: z.array(methodParamLogOut),
  // Comparison-table membership: the seven template accounts are
  // always in; the mantra account joins from its restart (era 2,
  // restartDate set — era 2 actually restarted 2026-12-10) and is
  // excluded before.
  inComparison: z.boolean(),
  restartDate: z.string().nullable(),
});

const simAccountsResponse = z.object({
  accounts: z.array(simAccountOut),
  seeded: z.boolean(),
  commonStart: z.string(),
});

const simWriteResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  actions: z.array(z.string()),
});

/** Close price of a watchlist symbol on an exact past date: the
 * cached MIS quote first when its trade date matches (exact and
 * instant — the normal case for the most recent session), otherwise
 * the same bar loaders the backtest engine uses. */
async function closePriceOn(
  ctx: Ctx,
  symbol: string,
  date: string,
): Promise<number | null> {
  const quotes = await latestQuoteBySymbol(ctx);
  const q = quotes.get(symbol);
  if (q && q.tradeDate === date && q.latest != null) return q.latest;
  try {
    const bars = await loadStrategyBars(
      ctx,
      symbol,
      shiftIso(date, -10),
      shiftIso(date, 3),
      "none",
    );
    const row = bars.rows.find((r) => r.date === date);
    if (row && row.close > 0) return row.close;
  } catch {
    // no price available for that date
  }
  return null;
}

async function upsertSimSnapshot(
  ctx: Ctx,
  accountKey: string,
  date: string,
  cash: number,
  positionsValue: number,
  totalAssets: number,
  era: number,
  stale = false,
  staleSymbols: string[] = [],
): Promise<void> {
  const db = ctx.db<typeof schema>();
  // One row per (account, era, date) — the (account_key, era, date)
  // unique index (migration 0029) backs this upsert: a later
  // checkpoint the same day replaces the earlier checkpoint's
  // values for that day.
  await db
    .insert(schema.simSnapshots)
    .values({
      accountKey,
      era,
      date,
      cash,
      positionsValue,
      totalAssets,
      stale: stale ? 1 : 0,
      staleSymbols: JSON.stringify(staleSymbols),
    })
    .onConflictDoUpdate({
      target: [
        schema.simSnapshots.accountKey,
        schema.simSnapshots.era,
        schema.simSnapshots.date,
      ],
      set: {
        cash,
        positionsValue,
        totalAssets,
        stale: stale ? 1 : 0,
        staleSymbols: JSON.stringify(staleSymbols),
      },
    });
}

function maxDrawdownPctOf(totals: number[]): number | null {
  if (totals.length < 2) return null;
  let peak = -Infinity;
  let worst = 0;
  for (const t of totals) {
    if (t > peak) peak = t;
    if (peak > 0) worst = Math.min(worst, ((t - peak) / peak) * 100);
  }
  return Math.round(worst * 100) / 100;
}

/** The mantra account's totals on a past date, reconstructed from
 * portfolio_trades (cash from the last trade's cashAfter; positions
 * replayed share-by-share) priced at that date's closes. Returns
 * null when any held symbol has no price for the date. */
async function mantraTotalsOn(
  ctx: Ctx,
  date: string,
): Promise<{ cash: number; positionsValue: number; total: number } | null> {
  const db = ctx.db<typeof schema>();
  const trades = await db
    .select()
    .from(schema.portfolioTrades)
    .where(lte(schema.portfolioTrades.date, date))
    .orderBy(asc(schema.portfolioTrades.id));
  let cash = STARTING_CASH;
  const shares = new Map<string, number>();
  for (const t of trades) {
    cash = t.cashAfter;
    const cur = shares.get(t.symbol) ?? 0;
    shares.set(t.symbol, t.side === "buy" ? cur + t.shares : cur - t.shares);
  }
  const held = [...shares].filter(([, sh]) => sh > 0);
  const priced = await Promise.all(
    held.map(async ([symbol, sh]) => ({
      sh,
      price: await closePriceOn(ctx, symbol, date),
    })),
  );
  let positionsValue = 0;
  for (const { sh, price } of priced) {
    if (price == null) return null;
    positionsValue += sh * price;
  }
  return {
    cash,
    positionsValue: round2(positionsValue),
    total: round2(cash + positionsValue),
  };
}

let simulationWrites: Promise<unknown> = Promise.resolve();

function withSimulationWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = simulationWrites.then(operation);
  simulationWrites = result.catch(() => {});
  return result;
}

function simDisplayLabel(key: string, fallback: string): string {
  switch (key) {
    case "gp_model": return "方法 1・gp_model 策略";
    case "weekly": return "方法 6・週期望值策略";
    case "hht": return "方法 7・HHT 策略";
    case "bbands": return "布林通道策略（方法8・布林帶均值回歸）";
    default: return fallback;
  }
}

function simArchiveKey(id: number): string {
  return `archive:${id}`;
}

/** Replay one era's trades into its end positions (shares and the
 *  running weighted average cost), using the exact arithmetic the
 *  trade executors use: a buy folds its total cash cost (amount,
 *  plus commission for the sim accounts) into the average, rounded
 *  to 4 decimals at each step; a sell only removes shares. `cost`
 *  is the buy's total cash cost (mantra: amount; sim: amount +
 *  commission). Used to rebuild an archive's final positions when
 *  the live positions table was lost mid-restart, and to verify
 *  the mantra ledger against its trade history. */
function replayPositionsFromTrades(
  trades: Array<{
    symbol: string;
    name: string;
    side: "buy" | "sell";
    shares: number;
    cost: number;
  }>,
): Array<{ symbol: string; name: string; shares: number; avgCost: number }> {
  const map = new Map<
    string,
    { symbol: string; name: string; shares: number; avgCost: number }
  >();
  for (const t of trades) {
    const cur = map.get(t.symbol);
    if (t.side === "buy") {
      if (cur) {
        const totalShares = cur.shares + t.shares;
        cur.avgCost =
          Math.round(((cur.avgCost * cur.shares + t.cost) / totalShares) * 10000) /
          10000;
        cur.shares = totalShares;
      } else {
        map.set(t.symbol, {
          symbol: t.symbol,
          name: t.name,
          shares: t.shares,
          avgCost: Math.round((t.cost / t.shares) * 10000) / 10000,
        });
      }
    } else if (cur) {
      cur.shares -= t.shares;
      if (cur.shares <= 0) map.delete(t.symbol);
    }
  }
  return [...map.values()].filter((p) => p.shares > 0);
}

async function replayMantraPositions(
  ctx: Ctx,
  era: number,
): Promise<Array<{ symbol: string; name: string; shares: number; avgCost: number }>> {
  const db = ctx.db<typeof schema>();
  const trades = await db
    .select()
    .from(schema.portfolioTrades)
    .where(eq(schema.portfolioTrades.era, era))
    .orderBy(asc(schema.portfolioTrades.id));
  return replayPositionsFromTrades(
    trades.map((t) => ({
      symbol: t.symbol,
      name: t.name,
      side: t.side,
      shares: t.shares,
      cost: t.amount,
    })),
  );
}

/** Restart repair (the no-transaction fallback for the era
 *  transitions): the restart steps run in the order archive insert
 *  → opening snapshot → era flip → positions delete (the delete,
 *  the only irreversible step, goes last), so a crash can leave
 *  only benign or detectable half-states. On this codebase the
 *  restarts themselves run inside db.transaction, so a torn state
 *  cannot arise from the current code — this helper is the safety
 *  net for rows left by an older step order, called from
 *  loadPortfolio before anything reads the ledger. It repairs the
 *  two detectable half-states:
 *   1. The closed era's archive row exists and the positions are
 *      already gone, but the era was never flipped: complete the
 *      restart — flip the era, reset the cash, write the opening
 *      snapshot. The archive row is the source of truth and is
 *      never rewritten; the era is re-read before flipping, so
 *      running the repair twice changes nothing the second time.
 *   2. The era WAS flipped but the positions delete never ran
 *      (the new step order's only torn state): the leftover rows
 *      predate the era and the era has no trades of its own yet —
 *      positions in this ledger only ever come from trades — so
 *      delete them to complete the restart. */
async function repairInterruptedMantraRestart(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const state = await ensurePortfolioState(ctx);
  const archiveRows = await db
    .select()
    .from(schema.mantraArchives)
    .where(eq(schema.mantraArchives.era, state.era))
    .limit(1);
  if (archiveRows[0]) {
    const posRows = await db.select().from(schema.positions);
    if (posRows.some((p) => p.shares > 0)) return;
    // Case 1: complete the restart. Re-read the era first — if it
    // moved since, another path already repaired it.
    const fresh = await ensurePortfolioState(ctx);
    if (fresh.era !== state.era) return;
    const today = taipeiNowParts().today;
    await db
      .update(schema.portfolioState)
      .set({
        cash: STARTING_CASH,
        era: state.era + 1,
        restartDate: today,
        updatedAt: new Date(),
      })
      .where(eq(schema.portfolioState.id, 1));
    await upsertSimSnapshot(
      ctx,
      "mantra",
      today,
      STARTING_CASH,
      0,
      STARTING_CASH,
      state.era + 1,
    );
    return;
  }
  // Case 2: era flipped, positions delete never ran.
  if (state.era >= 2 && state.restartDate) {
    const prevRows = await db
      .select()
      .from(schema.mantraArchives)
      .where(eq(schema.mantraArchives.era, state.era - 1))
      .limit(1);
    const prev = prevRows[0];
    if (!prev || prev.endDate > state.restartDate) return;
    const eraTrades = await db
      .select({ id: schema.portfolioTrades.id })
      .from(schema.portfolioTrades)
      .where(eq(schema.portfolioTrades.era, state.era))
      .limit(1);
    if (eraTrades.length > 0) return;
    const posRows = await db.select().from(schema.positions);
    if (posRows.some((p) => p.shares > 0)) {
      await db.delete(schema.positions);
    }
  }
}

/** Orphan-state repair for the mantra ledger: positions and cash
 *  are a pure function of the era's trades (every executor writes
 *  position → cash → trade, in that order), so a crash between the
 *  cash update and the trade insert leaves the stored cash /
 *  positions disagreeing with the trade history. Detected on the
 *  loadPortfolio read path and repaired by replaying the era's
 *  trades — the trade rows are the facts; cash and positions are
 *  rebuilt to match them. In a healthy ledger the replay is
 *  identical and nothing is written. */
async function repairMantraLedgerIfTorn(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const state = await ensurePortfolioState(ctx);
  const trades = await db
    .select()
    .from(schema.portfolioTrades)
    .where(eq(schema.portfolioTrades.era, state.era))
    .orderBy(asc(schema.portfolioTrades.id));
  const last = trades[trades.length - 1];
  if (!last) return;
  if (Math.abs(state.cash - last.cashAfter) > 0.005) {
    await db
      .update(schema.portfolioState)
      .set({ cash: last.cashAfter, updatedAt: new Date() })
      .where(eq(schema.portfolioState.id, 1));
  }
  const replayed = replayPositionsFromTrades(
    trades.map((t) => ({
      symbol: t.symbol,
      name: t.name,
      side: t.side,
      shares: t.shares,
      cost: t.amount,
    })),
  );
  const posRows = await db.select().from(schema.positions);
  const current = new Map(
    posRows.filter((p) => p.shares > 0).map((p) => [p.symbol, p]),
  );
  let diverged = current.size !== replayed.length;
  if (!diverged) {
    for (const r of replayed) {
      const c = current.get(r.symbol);
      if (!c || c.shares !== r.shares || Math.abs(c.avgCost - r.avgCost) > 0.01) {
        diverged = true;
        break;
      }
    }
  }
  if (diverged) {
    await db.delete(schema.positions);
    const now = new Date();
    for (const r of replayed) {
      await db.insert(schema.positions).values({
        symbol: r.symbol,
        name: r.name,
        shares: r.shares,
        avgCost: r.avgCost,
        updatedAt: now,
      });
    }
  }
}

/** Sim-account counterpart of repairInterruptedMantraRestart: an
 *  account whose CURRENT generation already has a
 *  sim_account_archives row but whose generation was never flipped
 *  (and whose live positions are already gone) gets its restart
 *  completed — leftover live rows are renamed to the archive key,
 *  generation flipped, cash reset to the account's starting cash,
 *  opening snapshot written. The archive row is never rewritten
 *  and the generation is re-read before flipping, so the repair is
 *  idempotent. (On this codebase restarts run inside
 *  db.transaction, so this state cannot arise from the current
 *  code — the helper is the safety net for older step orders.) */
async function repairInterruptedSimRestarts(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const accounts = await db.select().from(schema.simAccounts);
  const today = taipeiNowParts().today;
  for (const acc of accounts) {
    const archiveRows = await db
      .select()
      .from(schema.simAccountArchives)
      .where(
        and(
          eq(schema.simAccountArchives.accountKey, acc.key),
          eq(schema.simAccountArchives.generation, acc.generation),
        ),
      )
      .limit(1);
    if (!archiveRows[0]) continue;
    const positions = await simAccountPositions(ctx, acc.key);
    if (positions.some((p) => p.shares > 0)) continue;
    const freshRows = await db
      .select()
      .from(schema.simAccounts)
      .where(eq(schema.simAccounts.key, acc.key))
      .limit(1);
    const fresh = freshRows[0];
    if (!fresh || fresh.generation !== acc.generation) continue;
    const archivedKey = simArchiveKey(archiveRows[0].id);
    await db
      .update(schema.simTrades)
      .set({ accountKey: archivedKey })
      .where(eq(schema.simTrades.accountKey, acc.key));
    await db
      .update(schema.simPositions)
      .set({ accountKey: archivedKey })
      .where(eq(schema.simPositions.accountKey, acc.key));
    await db
      .update(schema.simSnapshots)
      .set({ accountKey: archivedKey })
      .where(eq(schema.simSnapshots.accountKey, acc.key));
    await db
      .update(schema.simAccounts)
      .set({
        cash: acc.startingCash,
        openingValue: 0,
        openingTotal: acc.startingCash,
        startDate: today,
        generation: acc.generation + 1,
        updatedAt: new Date(),
      })
      .where(eq(schema.simAccounts.id, acc.id));
    await upsertSimSnapshot(
      ctx,
      acc.key,
      today,
      acc.startingCash,
      0,
      acc.startingCash,
      acc.generation + 1,
    );
  }
}

async function restartSimAccount(ctx: Ctx, key: string, generation: number): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const quotes = await latestQuoteBySymbol(ctx);
  const date = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
  return db.transaction((tx) => {
    const account = tx.select().from(schema.simAccounts).where(eq(schema.simAccounts.key, key)).get();
    if (!account || account.generation !== generation) return false;
    const positions = tx.select().from(schema.simPositions).where(eq(schema.simPositions.accountKey, key)).all();
    const finalTotal = round2(account.cash + positions.reduce(
      (sum, row) => sum + row.shares * (quotes.get(row.symbol)?.latest ?? row.avgCost), 0,
    ));
    const archive = tx.insert(schema.simAccountArchives).values({
      accountKey: key, generation, startDate: account.startDate, endDate: date,
      openingTotal: account.openingTotal, finalTotal,
    }).returning({ id: schema.simAccountArchives.id }).get();
    const archivedKey = simArchiveKey(archive.id);
    tx.update(schema.simTrades).set({ accountKey: archivedKey }).where(eq(schema.simTrades.accountKey, key)).run();
    tx.update(schema.simPositions).set({ accountKey: archivedKey }).where(eq(schema.simPositions.accountKey, key)).run();
    tx.update(schema.simSnapshots).set({ accountKey: archivedKey }).where(eq(schema.simSnapshots.accountKey, key)).run();
    tx.update(schema.simAccounts).set({
      startDate: date, generation: generation + 1, startingCash: STARTING_CASH,
      openingValue: 0, openingTotal: STARTING_CASH, cash: STARTING_CASH, updatedAt: new Date(),
    }).where(eq(schema.simAccounts.key, key)).run();
    tx.insert(schema.simSnapshots).values({
      accountKey: key, era: generation + 1, date, cash: STARTING_CASH, positionsValue: 0, totalAssets: STARTING_CASH,
    }).run();
    return true;
  }, { behavior: "immediate" });
}

async function restartMantra(ctx: Ctx, generation: number): Promise<boolean> {
  await ensurePortfolioState(ctx);
  const quotes = await latestQuoteBySymbol(ctx);
  const date = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
  const db = ctx.db<typeof schema>();
  // Final positions come from the live table; when it is already
  // empty (a torn earlier restart) they are rebuilt from the
  // closing era's trade history so the archive is still complete.
  const preState = await ensurePortfolioState(ctx);
  let finalPositions = (await db.select().from(schema.positions))
    .filter((row) => row.shares > 0)
    .map(({ symbol, name, shares, avgCost }) => ({ symbol, name, shares, avgCost }));
  if (finalPositions.length === 0) {
    finalPositions = await replayMantraPositions(ctx, preState.era);
  }
  return db.transaction((tx) => {
    const state = tx.select().from(schema.portfolioState).where(eq(schema.portfolioState.id, 1)).get();
    if (!state || state.era !== generation) return false;
    const startDate = state.era === 1 ? MANTRA_ERA1_START : state.restartDate ?? MANTRA_RESTART_DATE;

    const snapshots = tx.select().from(schema.simSnapshots)
      .where(eq(schema.simSnapshots.accountKey, "mantra"))
      .orderBy(asc(schema.simSnapshots.date)).all();
    const finalPositionsValue = round2(finalPositions.reduce(
      (sum, row) => sum + row.shares * (quotes.get(row.symbol)?.latest ?? row.avgCost), 0,
    ));
    const finalTotalAssets = round2(state.cash + finalPositionsValue);
    const curve = snapshots.filter((row) => row.era === state.era && row.date >= startDate && row.date < date)
      .map((row) => ({ date: row.date, total: row.totalAssets }));
    curve.push({ date, total: finalTotalAssets });

    // Step order (archive insert → opening snapshot → era flip →
    // positions delete LAST) mirrors the no-transaction fallback;
    // the transaction itself is the atomicity guarantee, the order
    // keeps any torn state detectable and repairable.
    tx.insert(schema.mantraArchives).values({
      era: state.era,
      startDate,
      endDate: date,
      startingCash: state.startingCash,
      openingTotal: state.era === 1
        ? snapshots.find((row) => row.era === state.era && row.date === startDate)?.totalAssets ?? MANTRA_OPEN_TOTAL
        : state.startingCash,
      finalCash: state.cash,
      finalPositionsValue,
      finalTotalAssets,
      positionsJson: JSON.stringify(finalPositions),
      curveJson: JSON.stringify(curve),
      note: "使用者確認重新開局。舊口訣帳戶已封存，交易紀錄保留。",
    }).onConflictDoNothing().run();
    const opening = { cash: STARTING_CASH, positionsValue: 0, totalAssets: STARTING_CASH };
    const openingExists = snapshots.some((row) => row.era === state.era + 1 && row.date === date);
    if (!openingExists) {
      tx.insert(schema.simSnapshots).values({ accountKey: "mantra", era: state.era + 1, date, ...opening }).run();
    }
    tx.update(schema.portfolioState)
      .set({ cash: STARTING_CASH, startingCash: STARTING_CASH, era: state.era + 1, restartDate: date, updatedAt: new Date() })
      .where(eq(schema.portfolioState.id, 1)).run();
    tx.delete(schema.positions).run();
    return true;
  }, { behavior: "immediate" });
}



/** Idempotent seeding of the 模擬交易 layer: the comparison
 * accounts with NT$1,000,000 cash and zero shares (the original four
 * opened 2026-12-02; the weekly / hht method accounts and the bbands
 * template account open on the day they are first seeded), plus the
 * mantra account's opening
 * (2026-11-26) and common-start baseline (2026-12-01 close)
 * snapshots. Existing rows are never overwritten. */
async function ensureSimSeed(
  ctx: Ctx,
): Promise<{ created: string[]; problems: string[] }> {
  const db = ctx.db<typeof schema>();
  const created: string[] = [];
  const problems: string[] = [];
  const now = new Date();

  const mantraSnaps = await db
    .select()
    .from(schema.simSnapshots)
    .where(eq(schema.simSnapshots.accountKey, "mantra"));
  if (!mantraSnaps.some((s) => s.date === "2026-11-26")) {
    await db.insert(schema.simSnapshots).values({
      accountKey: "mantra",
      era: 1,
      date: "2026-11-26",
      cash: STARTING_CASH,
      positionsValue: MANTRA_OPEN_TOTAL - STARTING_CASH,
      totalAssets: MANTRA_OPEN_TOTAL,
    });
    created.push("口訣策略開局快照（2026-11-26）");
  }
  if (!mantraSnaps.some((s) => s.date === SIM_PRICE_DATE)) {
    const base = await mantraTotalsOn(ctx, SIM_PRICE_DATE);
    if (base) {
      await db.insert(schema.simSnapshots).values({
        accountKey: "mantra",
        era: 1,
        date: SIM_PRICE_DATE,
        cash: base.cash,
        positionsValue: base.positionsValue,
        totalAssets: base.total,
      });
      created.push("口訣策略共同起點基準（2026-12-01 收盤）");
    } else {
      problems.push("口訣策略 2026-12-01 基準暫時無法計算（部分持股缺當日收盤價）");
    }
  }

  for (const tpl of SIM_TEMPLATE_ACCOUNTS) {
    const existing = await db
      .select()
      .from(schema.simAccounts)
      .where(eq(schema.simAccounts.key, tpl.key))
      .limit(1);
    if (existing[0]) {
      // The rule note is code-owned descriptive copy (the strategy
      // definition), not account data: keep the stored copy in sync
      // when the template's wording changes (e.g. the weekly
      // account's direction rule, revised 2026-12-08). Cash,
      // positions and trades are never touched here.
      if (existing[0].ruleNote !== tpl.ruleNote) {
        await db
          .update(schema.simAccounts)
          .set({ ruleNote: tpl.ruleNote, updatedAt: now })
          .where(eq(schema.simAccounts.key, tpl.key));
      }
      continue;
    }
    // Cash-only opening (user's 2026-12-01 revision): NT$1,000,000
    // cash, zero shares — no granted positions, no opening trades.
    // The original four open on SIM_OPEN_DATE; accounts added later
    // (dynamicStart) open on the day they are first seeded, never
    // backdated.
    const openDate = tpl.dynamicStart ? taipeiNowParts().today : SIM_OPEN_DATE;
    await db.insert(schema.simAccounts).values({
      key: tpl.key,
      label: tpl.label,
      startDate: openDate,
      startingCash: STARTING_CASH,
      openingValue: 0,
      openingTotal: STARTING_CASH,
      cash: STARTING_CASH,
      ruleNote: tpl.ruleNote,
      createdAt: now,
      updatedAt: now,
    });
    await upsertSimSnapshot(
      ctx,
      tpl.key,
      openDate,
      STARTING_CASH,
      0,
      STARTING_CASH,
      1,
    );
    created.push(`${tpl.label}（現金 NT$1,000,000・持股 0）`);
  }
  return { created, problems };
}

type SimAccountRow = typeof schema.simAccounts.$inferSelect;

async function simAccountPositions(
  ctx: Ctx,
  accountKey: string,
): Promise<Array<typeof schema.simPositions.$inferSelect>> {
  const db = ctx.db<typeof schema>();
  return db
    .select()
    .from(schema.simPositions)
    .where(eq(schema.simPositions.accountKey, accountKey));
}

/** Largest integer share count whose amount + commission fits the
 * cash on hand (commission model: realCommission at SIM_FEE_DISCOUNT). */
function maxAffordableShares(cash: number, price: number): number {
  if (!(price > 0) || !(cash > 0)) return 0;
  let shares = Math.floor(cash / price);
  while (
    shares > 0 &&
    shares * price + realCommission(shares * price, SIM_FEE_DISCOUNT) > cash
  ) {
    shares -= 1;
  }
  return shares;
}

/** Buy integer shares into a sim comparison account under the
 * real-mode cost rules (commission into the cost basis, cash cap,
 * one buy per checkpoint/symbol). Returns an action line or null. */
async function simBuy(
  ctx: Ctx,
  account: SimAccountRow,
  args: {
    date: string;
    checkpoint: string;
    symbol: string;
    price: number;
    shares: number;
    signal: string;
    note?: string | null;
  },
): Promise<string | null> {
  const db = ctx.db<typeof schema>();
  const dup = await db
    .select()
    .from(schema.simTrades)
    .where(
      and(
        eq(schema.simTrades.accountKey, account.key),
        eq(schema.simTrades.era, account.generation),
        eq(schema.simTrades.date, args.date),
        eq(schema.simTrades.checkpoint, args.checkpoint),
        eq(schema.simTrades.symbol, args.symbol),
        eq(schema.simTrades.side, "buy"),
      ),
    )
    .limit(1);
  if (dup[0]) return null;
  const shares = Math.min(
    Math.floor(args.shares),
    maxAffordableShares(account.cash, args.price),
  );
  if (shares <= 0) return null;
  const amount = round2(shares * args.price);
  const commission = realCommission(amount, SIM_FEE_DISCOUNT);
  const totalCost = round2(amount + commission);
  const cashAfter = round2(account.cash - totalCost);
  const name = NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol;
  const now = new Date();
  // Position first, then cash, then the trade row (the in-memory
  // account.cash sync below is what later trades in the same
  // checkpoint read, so this order must not change). The position
  // insert cannot be an onConflictDoUpdate — the weighted average
  // is computed from the row it folds into — so the (account, era,
  // symbol) unique index is the race backstop: on a conflict,
  // re-read and fold into the row that appeared, once.
  const foldIntoPosition = async (
    pos: typeof schema.simPositions.$inferSelect,
  ): Promise<void> => {
    const totalShares = pos.shares + shares;
    const avgCost =
      Math.round(
        ((pos.avgCost * pos.shares + totalCost) / totalShares) * 10000,
      ) / 10000;
    await db
      .update(schema.simPositions)
      .set({ shares: totalShares, avgCost, name, updatedAt: now })
      .where(eq(schema.simPositions.id, pos.id));
  };
  const positions = await simAccountPositions(ctx, account.key);
  const pos = positions.find((p) => p.symbol === args.symbol);
  if (pos) {
    await foldIntoPosition(pos);
  } else {
    try {
      await db.insert(schema.simPositions).values({
        accountKey: account.key,
        era: account.generation,
        symbol: args.symbol,
        name,
        shares,
        avgCost: Math.round((totalCost / shares) * 10000) / 10000,
        updatedAt: now,
      });
    } catch {
      const fresh = await simAccountPositions(ctx, account.key);
      const appeared = fresh.find((p) => p.symbol === args.symbol);
      if (!appeared) throw new Error("simBuy: position insert failed");
      await foldIntoPosition(appeared);
    }
  }
  await db
    .update(schema.simAccounts)
    .set({ cash: cashAfter, updatedAt: now })
    .where(eq(schema.simAccounts.id, account.id));
  account.cash = cashAfter;
  // The trade row is a fact record — never overwritten. The unique
  // key (account, era, date, checkpoint, symbol, side) plus
  // onConflictDoNothing makes a concurrent duplicate a no-op; an
  // empty RETURNING means this exact trade was already recorded.
  const tradeInserted = await db
    .insert(schema.simTrades)
    .values({
      accountKey: account.key,
      era: account.generation,
      date: args.date,
      checkpoint: args.checkpoint,
      symbol: args.symbol,
      name,
      side: "buy",
      shares,
      price: args.price,
      amount,
      commission,
      tax: 0,
      cashAfter,
      realizedPnl: null,
      signal: args.signal,
      note: args.note ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: schema.simTrades.id });
  if (tradeInserted.length === 0) return null;
  return `${account.label}：買進 ${args.symbol} ${name} ${shares.toLocaleString("zh-TW")} 股 @ ${args.price}（${args.signal}）`;
}

/** Sell integer shares from a sim comparison account under the
 * real-mode cost rules (commission + sell tax out of the proceeds;
 * no day trading — shares bought today are locked). shares = null
 * sells every sellable share. Returns an action line or null. */
async function simSell(
  ctx: Ctx,
  account: SimAccountRow,
  args: {
    date: string;
    checkpoint: string;
    symbol: string;
    price: number;
    shares: number | null;
    signal: string;
    note?: string | null;
  },
): Promise<string | null> {
  const db = ctx.db<typeof schema>();
  const dup = await db
    .select()
    .from(schema.simTrades)
    .where(
      and(
        eq(schema.simTrades.accountKey, account.key),
        eq(schema.simTrades.era, account.generation),
        eq(schema.simTrades.date, args.date),
        eq(schema.simTrades.checkpoint, args.checkpoint),
        eq(schema.simTrades.symbol, args.symbol),
        eq(schema.simTrades.side, "sell"),
      ),
    )
    .limit(1);
  if (dup[0]) return null;
  const positions = await simAccountPositions(ctx, account.key);
  const pos = positions.find((p) => p.symbol === args.symbol);
  if (!pos || pos.shares <= 0) return null;
  const todayBuys = await db
    .select()
    .from(schema.simTrades)
    .where(
      and(
        eq(schema.simTrades.accountKey, account.key),
        eq(schema.simTrades.symbol, args.symbol),
        eq(schema.simTrades.date, args.date),
        eq(schema.simTrades.side, "buy"),
      ),
    );
  const boughtToday = todayBuys.reduce((s, t) => s + t.shares, 0);
  const sellable = Math.max(0, pos.shares - boughtToday);
  const shares =
    args.shares == null ? sellable : Math.min(sellable, Math.floor(args.shares));
  if (shares <= 0) return null;
  const amount = round2(shares * args.price);
  const commission = realCommission(amount, SIM_FEE_DISCOUNT);
  const tax = realTax(amount, tickKindOf(args.symbol));
  const proceeds = round2(amount - commission - tax);
  const realizedPnl = round2(proceeds - pos.avgCost * shares);
  const cashAfter = round2(account.cash + proceeds);
  const now = new Date();
  const remaining = pos.shares - shares;
  if (remaining > 0) {
    await db
      .update(schema.simPositions)
      .set({ shares: remaining, updatedAt: now })
      .where(eq(schema.simPositions.id, pos.id));
  } else {
    await db
      .delete(schema.simPositions)
      .where(eq(schema.simPositions.id, pos.id));
  }
  await db
    .update(schema.simAccounts)
    .set({ cash: cashAfter, updatedAt: now })
    .where(eq(schema.simAccounts.id, account.id));
  account.cash = cashAfter;
  // Fact record, never overwritten: onConflictDoNothing on the
  // (account, era, date, checkpoint, symbol, side) unique key; an
  // empty RETURNING means this exact trade was already recorded.
  const tradeInserted = await db
    .insert(schema.simTrades)
    .values({
      accountKey: account.key,
      era: account.generation,
      date: args.date,
      checkpoint: args.checkpoint,
      symbol: args.symbol,
      name: pos.name,
      side: "sell",
      shares,
      price: args.price,
      amount,
      commission,
      tax,
      cashAfter,
      realizedPnl,
      signal: args.signal,
      note: args.note ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: schema.simTrades.id });
  if (tradeInserted.length === 0) return null;
  return `${account.label}：賣出 ${args.symbol} ${pos.name} ${shares.toLocaleString("zh-TW")} 股 @ ${args.price}（${args.signal}）`;
}

// Yahoo Finance daily closes (signal computation only for the DMAC
// account — execution prices always come from the TWSE MIS quotes).
// Cached per symbol for 10 minutes inside a checkpoint run.
const yahooClosesCache = new Map<
  string,
  { at: number; rows: Array<{ date: string; close: number }> }
>();

async function yahooDailyCloses(
  symbol: string,
): Promise<Array<{ date: string; close: number }>> {
  const cached = yahooClosesCache.get(symbol);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.rows;
  // Yahoo lists TWSE symbols as .TW and TPEx symbols as .TWO (the
  // three bond ETFs are TPEx-listed); probe in twSuffixOrder —
  // the suffix verdict is shared with fetchTwYearBars through
  // TW_SUFFIX_CACHE, so a symbol's suffix is only ever probed
  // once per process — and a symbol with no series simply yields
  // no rows: it must never abort the run. The range stays 6mo;
  // only the suffix probing is shared, not the bar-store.
  let rows: Array<{ date: string; close: number }> = [];
  for (const suffix of twSuffixOrder(symbol)) {
    try {
      const data = (await fetchJson(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}${suffix}?range=6mo&interval=1d`,
        15000,
      )) as {
        chart?: {
          result?: Array<{
            timestamp?: number[];
            indicators?: { quote?: Array<{ close?: Array<number | null> }> };
          }>;
        };
      };
      const result = data.chart?.result?.[0];
      const stamps = result?.timestamp ?? [];
      const closes = result?.indicators?.quote?.[0]?.close ?? [];
      const parsed: Array<{ date: string; close: number }> = [];
      for (let i = 0; i < stamps.length; i++) {
        const ts = stamps[i];
        const close = closes[i];
        if (ts == null || close == null || close <= 0) continue;
        // Bar dates are Taipei session dates (same convention as
        // fetchTwYearBars): never derive them in the runtime zone.
        parsed.push({ date: tzDateIso(ts, "Asia/Taipei"), close });
      }
      if (parsed.length > 0) {
        rows = parsed;
        TW_SUFFIX_CACHE.set(symbol, suffix);
        break;
      }
    } catch {
      // try the next suffix
    }
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : 1));
  yahooClosesCache.set(symbol, { at: Date.now(), rows });
  return rows;
}

// US-listed symbols: Yahoo Finance daily closes with no exchange
// suffix, 1y of sessions so the 120-session 方法 6 window is
// comfortably covered. Dates are America/New_York session dates,
// the same convention as the US watchlist quotes. A symbol with no
// series simply yields no rows — it must never abort the run.
const yahooUsClosesCache = new Map<
  string,
  { at: number; rows: Array<{ date: string; close: number }> }
>();

async function yahooUsDailyCloses(
  symbol: string,
): Promise<Array<{ date: string; close: number }>> {
  const cached = yahooUsClosesCache.get(symbol);
  if (cached && Date.now() - cached.at < 30 * 60 * 1000) return cached.rows;
  let rows: Array<{ date: string; close: number }> = [];
  try {
    const data = (await fetchJson(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1y&interval=1d`,
      20000,
    )) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: { quote?: Array<{ close?: Array<number | null> }> };
        }>;
      };
    };
    const result = data.chart?.result?.[0];
    const stamps = result?.timestamp ?? [];
    const closes = result?.indicators?.quote?.[0]?.close ?? [];
    const byDate = new Map<string, number>();
    for (let i = 0; i < stamps.length; i++) {
      const ts = stamps[i];
      const close = closes[i];
      if (ts == null || close == null || close <= 0) continue;
      byDate.set(tzDateIso(ts, "America/New_York"), close);
    }
    rows = [...byDate.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([date, close]) => ({ date, close }));
  } catch {
    // no rows -> the caller renders 資料不足
  }
  yahooUsClosesCache.set(symbol, { at: Date.now(), rows });
  return rows;
}

function smaOf(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  return slice.reduce((s, v) => s + v, 0) / period;
}

// getMarketTable cache (local-reuse policy): the exchanges' daily
// quote files change at most once per session, so a parsed table is
// reused while it still IS the latest completed session's file, or
// for 10 minutes after any fetch (the post-close publication lag
// window, where a refetch returns the same older file).
type MarketTableCacheEntry = {
  at: number;
  tradeDate: string;
  message: string;
  rows: z.infer<typeof marketTableResponse>["rows"];
};
const marketTableCache = new Map<string, MarketTableCacheEntry>();

export const Actions = {
  getLedger: defineAction({
    description:
      "Returns the full state of 我的台股 Live: the mantra paper portfolio (cash, positions with live marks, trade history, realized/unrealized P/L), the daily records (TAIEX OHLC + change, matched mantra scenario, closing verdict, that day's actual trades), per-mantra outcome stats, the latest cached quotes for the 21 tradable stocks and the TAIEX index, the latest whole-market snapshot (sector indices + listed/OTC top movers), and the independent prediction track's rows (empty until the prediction model's rules land).",
    request: z.object({}),
    response: ledgerResponse,
    async handler(ctx): Promise<Ledger> {
      return loadLedger(ctx);
    },
  }),

  getHoldingQuotes: defineAction({
    description: "Reads cached stock and index quotes for the holdings page.",
    request: z.object({}),
    response: z.object({ quotes: z.array(quoteOut), indexQuote: quoteOut.nullable() }),
    async handler(ctx) {
      const quotes = await latestQuoteBySymbol(ctx, [...WATCHLIST_STOCKS, { symbol: "t00" }]);
      const indexQuote = quotes.get("t00") ?? null;
      quotes.delete("t00");
      return { quotes: [...quotes.values()], indexQuote };
    },
  }),

  getTodayMarket: defineAction({
    description: "Reads the cached Taiwan indices and market snapshot for the Today page.",
    request: z.object({}),
    response: z.object({
      indexQuote: quoteOut.nullable(),
      otcIndexQuote: quoteOut.nullable(),
      market: marketOut.nullable(),
      predictions: z.array(predictionOut),
    }),
    async handler(ctx) {
      const quotes = await latestQuoteBySymbol(ctx, [{ symbol: "t00" }, { symbol: "o00" }]);
      return {
        indexQuote: quotes.get("t00") ?? null,
        otcIndexQuote: quotes.get("o00") ?? null,
        market: await loadMarket(ctx),
        predictions: await loadMarketPredictions(ctx),
      };
    },
  }),

  refreshQuote: defineAction({
    description:
      "Fetches the latest quotes for all 21 tradable stocks plus the TAIEX index from the TWSE MIS API, caches them as quote snapshots, and returns the 0050 quote. The price falls back z -> pz -> the payload's nested last-trade price (trade.z), because MIS intermittently returns \"-\" for the headline fields mid-session. A fetch that writes no priced row at all returns ok:false. On non-trading days the exchange returns the last session's values. Local reuse: when the stored quotes already hold the final close of the latest completed session (e.g. after the 13:30 close), the stored rows are returned without refetching unless force is set — the manual 更新行情 button passes force, automatic page-open refreshes do not.",
    request: z.object({ force: z.boolean().optional() }),
    response: refreshQuoteResponse,
    async handler(ctx, args): Promise<z.infer<typeof refreshQuoteResponse>> {
      const result = await doRefreshQuote(ctx, { force: args.force });
      if (result.ok) ctx.invalidateQueries();
      return result;
    },
  }),

  refreshMarketData: defineAction({
    description:
      "Fetches whole-market data from public exchange sources — TWSE OpenAPI STOCK_DAY_ALL (all listed stocks) and MI_INDEX (all sector indices), plus TPEx OpenAPI daily quotes (all OTC stocks) — computes the listed/OTC top-10 gainers and losers and the sector strength table, caches the snapshot, and returns it. Figures are the latest completed session's official closes. Local reuse: the snapshot is a once-a-day closing dataset, so when the stored snapshot already is the latest completed session (or was fetched within the last 30 minutes) it is returned without refetching unless force is set — the manual 更新行情 button passes force, automatic page-open refreshes do not.",
    request: z.object({ force: z.boolean().optional() }),
    response: refreshMarketResponse,
    async handler(ctx, args): Promise<z.infer<typeof refreshMarketResponse>> {
      const result = await doRefreshMarket(ctx, { force: args.force });
      if (result.market) ctx.invalidateQueries();
      return result;
    },
  }),

  warmMarketData: defineAction({
    description:
      "Background warmup （背景預熱）: sequentially refreshes the durable snapshots (TWSE MIS quotes, the whole-market snapshot, the calendar) and then pre-computes the heavy read paths into their server caches — the 66-session full-market history and stock boards, institutional/margin data, the index prediction trial, the method 3/4 trials, sector rotation and the international indices — so pages opened afterwards read warm data instead of computing on open. Run by the weekday 14:10 artifact-action cron; each step is isolated and reported with its own ok/message/duration, and no prediction lock, grading or ledger logic runs here.",
    request: z.object({}),
    response: warmMarketResponse,
    async handler(ctx): Promise<z.infer<typeof warmMarketResponse>> {
      const result = await doWarmMarketData(ctx);
      ctx.invalidateQueries();
      return result;
    },
  }),

  getDataStatus: defineAction({
    description:
      "Returns the per-section data freshness shown on the Today page: when the quote snapshots were last fetched (and their exchange trade date), when the whole-market snapshot was last fetched (and its session date), when the calendar rows were last written, and when the international-index cache was last filled — the durable intl_snapshots row if present, else this server process's in-memory cache (null until the first fetch). Read-only; never triggers a fetch.",
    request: z.object({}),
    response: dataStatusResponse,
    async handler(ctx): Promise<z.infer<typeof dataStatusResponse>> {
      const db = ctx.db<typeof schema>();
      const quoteRows = await db
        .select()
        .from(schema.quoteSnapshots)
        .orderBy(desc(schema.quoteSnapshots.id))
        .limit(1);
      const quoteRow = quoteRows[0];
      const market = await loadMarket(ctx);
      const calRows = await db
        .select()
        .from(schema.calendarEvents)
        .orderBy(desc(schema.calendarEvents.updatedAt))
        .limit(1);
      const calRow = calRows[0];
      const intlSnap = await loadIntlSnapshot(ctx).catch(() => null);
      const intlMem = intlCache
        ? new Date(intlCache.at).toISOString()
        : null;
      const intlDb = intlSnap ? intlSnap.fetchedAt : null;
      const intlFetchedAt =
        intlDb && (!intlMem || intlDb > intlMem) ? intlDb : intlMem;
      return {
        quote: {
          fetchedAt: quoteRow ? quoteRow.fetchedAt.toISOString() : null,
          tradeDate: quoteRow ? quoteRow.tradeDate : null,
        },
        market: {
          fetchedAt: market ? market.fetchedAt : null,
          tradeDate: market ? market.tradeDate : null,
        },
        calendar: {
          updatedAt: calRow ? calRow.updatedAt.toISOString() : null,
        },
        intl: {
          fetchedAt: intlFetchedAt,
        },
      };
    },
  }),

  getPredictionPreview: defineAction({
    description:
      "Computes the independent index-prediction model's current trial calculation from public signals (TWSE index history, institutional investors, margin balance, TAIFEX put/call ratio, TX night session, and international indices — US majors overnight and KOSPI/Nikkei 225 via Yahoo Finance): next-session up-probability, direction call (>=55% 偏漲 / <=45% 偏跌 / otherwise 持平）, the per-signal breakdown with our disclosed weights, and a 60-session backtest of the technical sub-model with the two control groups and the wrong-call review list. This is a live trial calculation, NOT a locked preliminary/final record — locked records live in market_predictions via recordPrediction.",
    request: z.object({}),
    response: predictionPreviewResponse,
    async handler(ctx): Promise<PredictionPreview> {
      try {
        const allParams = await loadMethodParams(ctx);
        return await computePredictionPreview(allParams.gp);
      } catch (err) {
        return {
          ok: false,
          message: `試算失敗：${err instanceof Error ? err.message : String(err)}`,
          asOf: null,
          probability: null,
          direction: null,
          signals: [],
          marketStats: null,
          backtest: null,
        };
      }
    },
  }),

  getUsMarket: defineAction({
    description:
      "Returns the international index reference block: the latest session (date, close, change %) of the US majors (S&P 500, Nasdaq Composite, Dow Jones), the display-only Philadelphia Semiconductor Index (費城半導體, flagged displayOnly — shown for reference but never counted in any prediction average or signal), and of KOSPI and Nikkei 225 — which open before the TAIEX — from Yahoo Finance daily bars, each with a session status judged in the exchange's own timezone (prev_close = 上一交易日收盤, intraday = 盤中暫值, closed_today = 當日收盤), plus each index's correlation with the TAIEX session it precedes (US -> next TAIEX session; KOSPI/Nikkei -> same-date TAIEX session): Pearson r and same-direction share over up to 120 paired sessions computed against the TWSE FMTQIK history. Index-level only, no single stocks. The three US majors' and the Asia pair's figures feed the prediction model's 美股隔夜 / 日韓早盤 signals. Unavailable sources return ok=false with an empty list, never invented numbers.",
    request: z.object({}),
    response: usMarketResponse,
    async handler(ctx): Promise<UsMarketOut> {
      try {
        return await computeUsMarket(ctx);
      } catch {
        return { ok: false, message: "國際指數暫時無法取得。", indices: [] };
      }
    },
  }),

  getUsWatchlist: defineAction({
    description:
      "Returns the latest session (date, close in USD, change %, session status judged in America/New_York: prev_close = 上一交易日收盤 / intraday = 盤中暫值 / closed_today = 當日收盤） for the 13 display-only US watchlist stocks (NVDA / GOOGL / QCOM / MSFT / AAPL / AMZN / META / TSLA / AMD / AVGO / TSM / BIIB / FTNT) from Yahoo Finance daily bars — the same source as the international indices. Quote display only: these tickers are not part of the Taiwan watchlist or tradable universe and never enter the mantra ledger, the sim accounts, focus mode or any strategy scope. Unavailable sources return ok=false with an empty list, never invented numbers.",
    request: z.object({}),
    response: usWatchlistResponse,
    async handler(): Promise<z.infer<typeof usWatchlistResponse>> {
      try {
        const stocks = await fetchUsWatchStocks();
        return {
          ok: stocks.length > 0,
          message:
            stocks.length > 0
              ? "美股觀察名單已更新"
              : "美股報價來源暫時無回應，請稍後再試。",
          stocks,
        };
      } catch {
        return { ok: false, message: "美股報價暫時無法取得。", stocks: [] };
      }
    },
  }),

  getUsBoards: defineAction({
    description:
      "Returns the 美股 boards for the 排行 page (added 2026-12-10): for the 13 display-only US watchlist tickers — the factual rankings inputs (latest close and change % from the same Yahoo Finance quotes as getUsWatchlist; latest-bar volume in shares and traded value = volume × close in USD from the 1-year daily bars; 52-week high/low flags from the latest close vs the prior year's highest high / lowest low over the same bars), each row carrying its signal light (same engine as getSignalLights, computed from the bars in hand) and its 方法6 weekly-expectation windows (same computation as getUsWeeklyExpectations) as extra columns; plus the 連漲/連空 model boards — the SAME disclosed per-stock model as the Taiwan boards (own 40-session up-day base rate + 5-day momentum and 20-day-mean deviation adjustments, streaks from daily closes) ranked over the 13 tickers — and a validation block replaying that rule over the last ~20 sessions against the S&P 500 (^GSPC) instead of the TAIEX. 連買/連賣 and 融資 boards are NOT computed: the US has no institutional-investor or margin data source on this site. Computed live from Yahoo Finance 1-year daily bars, cached in memory 10 minutes; nothing is stored.",
    request: z.object({}),
    response: usBoardsResponse,
    async handler(ctx): Promise<UsBoardsOut> {
      try {
        return await computeUsBoards(ctx);
      } catch (err) {
        return {
          ok: false,
          message: `美股排行計算失敗：${err instanceof Error ? err.message : String(err)}`,
          tradeDate: "",
          sessionsUsed: 0,
          benchmarkChangePct: null,
          facts: [],
          up: [],
          down: [],
          validation: null,
        };
      }
    },
  }),

  getUsSectors: defineAction({
    description:
      "Returns the 美股 sector rotation for the 板塊 page (added 2026-12-10, hybrid design): the 11 GICS sector SPDR ETFs (XLK 科技 / XLV 醫療 / XLF 金融 / XLE 能源 / XLB 原物料 / XLI 工業 / XLU 公用 / XLP 必需消費 / XLY 非必需消費 / XLRE 房地產 / XLC 通訊服務） as the skeleton — each ETF's 1/5/20-session returns from Yahoo Finance daily bars, relative strength vs the S&P 500, and the SAME rotation category rule as the Taiwan sector page （強勢/轉強/轉弱/弱勢 from the 5- and 20-session RS signs) — with the 13 US watchlist tickers mapped into their sectors (XLK: NVDA/QCOM/AMD/AVGO/TSM/MSFT/AAPL/FTNT; XLC: GOOGL/META; XLY: AMZN/TSLA; XLV: BIIB), each member listed under its sector with its latest change %, signal light and 方法6 weekly expectation. The ETFs are display-only (never in the watchlist, sim trading or mantra scope). No 資金流向 section: the US has no institutional-investor flow source on this site. Computed live, cached in memory 10 minutes; nothing is stored.",
    request: z.object({}),
    response: usSectorsResponse,
    async handler(ctx): Promise<UsSectorsOut> {
      try {
        return await computeUsSectors(ctx);
      } catch (err) {
        return {
          ok: false,
          message: `美股板塊計算失敗：${err instanceof Error ? err.message : String(err)}`,
          tradeDate: "",
          benchmark: { chg1d: null, chg5d: null, chg20d: null },
          counts: { strong: 0, turningUp: 0, turningDown: 0, weak: 0 },
          sectors: [],
        };
      }
    },
  }),

  getUsFactorScreener: defineAction({
    description:
      "Runs the reduced US factor Pipeline over the 13 display-only US watchlist tickers (added 2026-12-10): only the three families Yahoo Finance daily bars can honestly feed — 動能 (20/60/120-session returns), 波動 (Wilder ATR-14 as % of close and annualized 20-session historical volatility, both scored so lower volatility ranks higher) and 技術面 (RSI-14 and MACD 12/26/9 from computeIndicatorSeries — the same indicator factory as the focus page — plus close vs MA20/MA60). 價值/品質/成長/新聞情緒 are NOT computed (no US fundamentals or announcement-sentiment source on this site). Each component is percentile-ranked across the 13 tickers, family scores average their components, and the composite is the caller-weighted mean over the families available per stock (defaults 34/33/33), renormalized — the same scoring discipline as the Taiwan screener. Read-only research: writes nothing, no trading advice.",
    request: z.object({
      weights: usFactorWeightsIn.optional(),
    }),
    response: usFactorScreenerResponse,
    async handler(_ctx, args): Promise<UsFactorScreenerOut> {
      const weights = args.weights ?? DEFAULT_US_FACTOR_WEIGHTS;
      try {
        return await computeUsFactorScreener(weights);
      } catch (err) {
        return {
          ok: false,
          message: `美股因子 Pipeline 計算失敗：${err instanceof Error ? err.message : String(err)}`,
          asOfDate: "",
          weightsUsed: weights,
          rows: [],
        };
      }
    },
  }),

  getSignalLights: defineAction({
    description:
      "Returns the 燈號 (signal light) for each of the 13 US watchlist tickers, computed live by the market-agnostic computeSignalLight engine from Yahoo Finance 1-year daily OHLCV bars: checks run in order — 抄底觀察 bottom_watch (oversold %b<0.15 / RSI<30 / K<20, plus a deep pullback, and not uptrend; an observation flag, never a buy signal), 避開 avoid (close < MA20 < MA60 with weak momentum and negative 20-day return), 買進 buy (all six trend/momentum conditions), otherwise 觀望 watch; fewer than 60 completed bars or a stale feed (newest completed bar over 6 days behind the New York date) honestly returns insufficient （資料不足） and never lights a lamp on old data. Each stock carries its basis session date (America/New_York), the indicator snapshot and the per-condition pass/fail groups for the expandable UI. Results are cached 10 minutes (INTL_CACHE_MS, like the other US reads); a freshly computed session's light is also written to signal_lights if no row exists yet. Phase 1 is US-only: no Taiwan lights, no scoring, no sim account reads these.",
    request: z.object({}),
    response: signalLightsResponse,
    async handler(ctx): Promise<SignalLightsOut> {
      try {
        return await buildSignalLights(ctx);
      } catch {
        return {
          ok: false,
          message: "美股燈號暫時無法取得。",
          asOf: null,
          stocks: [],
        };
      }
    },
  }),

  updateSignalLights: defineAction({
    description:
      "Daily post-close writer for the 燈號 history (scheduled ~05:45 Asia/Taipei, after the US close): fetches Yahoo Finance 1-year daily bars for the 13 US watchlist tickers, computes each ticker's signal light from completed sessions only (intraday bars dropped; stale feeds skipped, never stored), and inserts one signal_lights row per ticker for its latest completed session when that (date, market, symbol) row does not exist yet — a session's light, once stored, is never rewritten. Returns how many rows were written and the basis date. Phase 1 is US-only.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      asOf: z.string().nullable(),
      written: z.number(),
      // Total signal_lights rows stored for the basis date after
      // this run (newly written + already present from an earlier
      // same-day computation — the dedupe count).
      storedRows: z.number(),
    }),
    async handler(ctx) {
      const computed = await computeUsSignalLights();
      let written = 0;
      let computedCount = 0;
      let asOf: string | null = null;
      for (const entry of computed) {
        if (entry.stale || entry.result.light === "insufficient") continue;
        const rounded = roundSignal(entry.result);
        if (!rounded.date) continue;
        computedCount += 1;
        if (await storeSignalLightIfMissing(ctx, SIGNAL_MARKET, entry.symbol, rounded)) {
          written += 1;
        }
        if (asOf == null || rounded.date > asOf) asOf = rounded.date;
      }
      let storedRows = 0;
      if (asOf) {
        const db = ctx.db<typeof schema>();
        const rows = await db
          .select({ id: schema.signalLights.id })
          .from(schema.signalLights)
          .where(
            and(
              eq(schema.signalLights.date, asOf),
              eq(schema.signalLights.market, SIGNAL_MARKET),
            ),
          );
        storedRows = rows.length;
      }
      signalLightsCache = null;
      if (written > 0) ctx.invalidateQueries();
      return {
        ok: computedCount > 0,
        message:
          computedCount > 0
            ? `美股燈號已更新：基準日 ${asOf ?? ""}，${computedCount} 檔有燈號，本次新寫入 ${written} 列，歷史表該日共存 ${storedRows} 列（同日已存者去重跳過、不覆寫）。`
            : "美股燈號未寫入：資料不足或來源暫時無回應。",
        asOf,
        written,
        storedRows,
      };
    },
  }),

  runSignalLightReplay: defineAction({
    description:
      "Phase 1b validation of the US signal-light rules (computeSignalLight v1): replays the light day by day over Yahoo Finance 1-year daily bars for the 13 US watchlist tickers (prefix recomputation, no look-ahead) and scores it per research report §3.4 — buy: forward 5/20-session close up = right; avoid: forward close down = right; bottom_watch: a +5% close rebound within 10 sessions before any −5% break = right; watch is never scored. Returns per-ticker and total hit rates with sample counts, light distribution, flip counts (including flips attributable solely to the %b 1.05 cap — watch days where every other buy condition passed), buy signals' average forward returns, and a 60/40 walk-forward: a small pre-declared grid of %b-cap / RSI-cap variants is selected on the in-sample segment and compared untouched against the shipped thresholds out-of-sample, ending in a Phase 2 gate verdict judged by the four user-confirmed criteria (each scored light type has >= 10 samples; buy+avoid combined hit rate above 50% at 5 and 20 sessions and at least 55% at 20; the out-of-sample combined rate drops no more than 10pp versus in-sample and stays above 50%; the buy light's mean run is at least 3 sessions and bottom_watch's rebound hit rate is above 50%) — all four must pass, each is reported with its actual numbers and its own pass/fail — plus proposal-only threshold notes. The shipped SIGNAL_LIGHT_THRESHOLDS are never modified by this action. Tickers whose feed is missing or stale (newest completed bar over 6 days behind the New York date) report 資料不足 and are excluded from every aggregate. Read-only; cached 10 minutes like the other US reads.",
    request: z.object({}),
    response: signalReplayResponse,
    async handler(): Promise<SignalReplayOut> {
      try {
        return await buildSignalReplay();
      } catch {
        return {
          ok: false,
          message: "燈號回放暫時無法執行，請稍後再試。",
          asOf: null,
          stocksOk: 0,
          stocksTotal: US_WATCH_STOCKS.length,
          totals: {
            days: 0,
            distBuy: 0,
            distWatch: 0,
            distAvoid: 0,
            distBottom: 0,
            flips: 0,
            buyWatchFlips: 0,
            pctbEdgeFlips: 0,
            pctbEdgeDays: 0,
            buyRuns: 0,
            avgBuyRunDays: null,
            scores: segmentOut(emptySegment()),
          },
          stocks: [],
          walkForward: {
            splitPct: 60,
            inFrom: null,
            inTo: null,
            outFrom: null,
            outTo: null,
            inSample: segmentOut(emptySegment()),
            outSample: segmentOut(emptySegment()),
            variants: [],
            gate: "insufficient",
            gateTitle: "資料不足，無法判定",
            criteria: [],
            reasons: ["回放執行失敗，沒有可用的結果。"],
            proposals: [],
          },
          thresholds: {
            pctbBuyMin: SIGNAL_LIGHT_THRESHOLDS.pctBBuyMin,
            pctbBuyMax: SIGNAL_LIGHT_THRESHOLDS.pctBBuyMax,
            rsiBuyMin: SIGNAL_LIGHT_THRESHOLDS.rsiBuyMin,
            rsiBuyMax: SIGNAL_LIGHT_THRESHOLDS.rsiBuyMax,
            pctbBottomMax: SIGNAL_LIGHT_THRESHOLDS.pctBBottomMax,
          },
        };
      }
    },
  }),

  getTwSignalLights: defineAction({
    description:
      "Returns the 燈號 (signal light) for each of the 32 Taiwan watchlist stocks — the Phase 3 selection pool is exactly the watchlist, nothing outside it — computed live by the same market-agnostic computeSignalLight engine and the same read-only SIGNAL_LIGHT_THRESHOLDS as the US lights, from Yahoo Finance 1-year daily OHLCV bars (.TW for TWSE names, .TWO for TPEx names such as the bond ETFs): checks run in the same order — 抄底觀察 bottom_watch (an observation flag, never a buy signal), 避開 avoid, 買進 buy, otherwise 觀望 watch. Only completed Taiwan sessions are used (today's bar counts only after the 13:30 Asia/Taipei close); fewer than 60 completed bars, a failed fetch, or a stale feed (newest completed bar over 14 calendar days behind the Taipei date — the bound is sized for the Lunar New Year closure) honestly returns insufficient （資料不足） and never lights a lamp on old data. Each stock carries its basis date (the Taiwan trading day), the indicator snapshot and the per-condition pass/fail groups for the expandable UI. Results are cached 10 minutes; a freshly computed session's light is also written to signal_lights with market TW (kept apart from the US rows) if no row exists yet. No sim account reads these lights in this phase.",
    request: z.object({}),
    response: signalLightsResponse,
    async handler(ctx): Promise<SignalLightsOut> {
      try {
        return await buildTwSignalLights(ctx);
      } catch {
        return {
          ok: false,
          message: "台股燈號暫時無法取得。",
          asOf: null,
          stocks: [],
        };
      }
    },
  }),

  updateTwSignalLights: defineAction({
    description:
      "Daily post-close writer for the Taiwan 燈號 history (scheduled 14:05 Asia/Taipei, after the Taiwan close, on the same run as the daily quote refresh): fetches Yahoo Finance 1-year daily bars for the 32 watchlist stocks (.TW / .TWO), computes each stock's signal light from completed Taiwan sessions only (the intraday bar is dropped before the 13:30 close; stale or missing feeds are skipped, never stored), and inserts one signal_lights row per stock with market TW for its latest completed session when that (date, market, symbol) row does not exist yet — a session's light, once stored, is never rewritten, and TW rows never mix with the US rows. Returns how many rows were written and the basis date (the Taiwan trading day).",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      asOf: z.string().nullable(),
      written: z.number(),
      // Total signal_lights rows stored for market TW on the basis
      // date after this run (newly written + already present from
      // an earlier same-day computation — the dedupe count).
      storedRows: z.number(),
    }),
    async handler(ctx) {
      const computed = await computeTwSignalLights();
      let written = 0;
      let computedCount = 0;
      let asOf: string | null = null;
      for (const entry of computed) {
        if (entry.stale || entry.result.light === "insufficient") continue;
        const rounded = roundSignal(entry.result);
        if (!rounded.date) continue;
        computedCount += 1;
        if (
          await storeSignalLightIfMissing(
            ctx,
            TW_SIGNAL_MARKET,
            entry.symbol,
            rounded,
          )
        ) {
          written += 1;
        }
        if (asOf == null || rounded.date > asOf) asOf = rounded.date;
      }
      let storedRows = 0;
      if (asOf) {
        const db = ctx.db<typeof schema>();
        const rows = await db
          .select({ id: schema.signalLights.id })
          .from(schema.signalLights)
          .where(
            and(
              eq(schema.signalLights.date, asOf),
              eq(schema.signalLights.market, TW_SIGNAL_MARKET),
            ),
          );
        storedRows = rows.length;
      }
      twSignalLightsCache = null;
      if (written > 0) ctx.invalidateQueries();
      return {
        ok: computedCount > 0,
        message:
          computedCount > 0
            ? `台股燈號已更新：基準日 ${asOf ?? ""}，${computedCount} 檔有燈號，本次新寫入 ${written} 列，歷史表該日共存 ${storedRows} 列（同日已存者去重跳過、不覆寫）。`
            : "台股燈號未寫入：資料不足或來源暫時無回應。",
        asOf,
        written,
        storedRows,
      };
    },
  }),

  getPatternScan: defineAction({
    description:
      "Returns the 型態與背離掃描 for the 32 Taiwan watchlist stocks: scanPatterns (engine.ts) over Yahoo Finance 1-year daily bars (.TW / .TWO, the same source and completed-session guard as the Taiwan signal lights — today's bar counts only after the 13:30 close; a stale or missing feed yields no signals for that stock, never marks on old data). Three fact families: (1) K線型態 — bullish/bearish engulfing, doji, hammer / hanging man (same shape, named by the prior 10 sessions' drift), double bottom, head & shoulders top/bottom (counted only once price closes through the neckline), and unfilled gaps, occurring in the last 10 sessions (structural completions in the last 20); (2) divergences — price vs RSI(14) and price vs MACD DIF(12,26,9), bottom divergence = lower price swing low with a higher indicator swing low, top mirrored, the two swing points 10–20 sessions apart with the second recent; (3) 量價異常 — volume >= 2x the prior 20-session mean （爆量）, close up on below-mean volume （價漲量縮）, close down on above-mean volume （價跌量增）, in the last 5 sessions. Per kind only the most recent occurrence per stock is returned, each with its occurrence date and a one-line factual note carrying the qualifying numbers — facts only, no buy/sell advice. Two-point kinds (divergences, double bottoms) also carry anchorDate, the first swing point's date, so the focus page's K線圖 can mark both swing points. Stocks whose feed is effectively close-only (no real intraday range — the OTC bond ETFs) are scanned only for what closes can prove (close-pivot double bottom / head & shoulders, divergences, volume) and are flagged in scopes with ohlc=false; nothing is reconstructed for them. Results are cached 10 minutes; hits are also stored in pattern_signals for the basis date when missing.",
    request: z.object({}),
    response: patternScanResponse,
    async handler(ctx): Promise<PatternScanOut> {
      try {
        return await buildPatternScan(ctx);
      } catch {
        return {
          ok: false,
          message: "型態與背離掃描暫時無法取得。",
          asOf: null,
          signals: [],
          scopes: [],
        };
      }
    },
  }),

  updatePatternScan: defineAction({
    description:
      "Daily post-close writer for the 型態與背離掃描 history (scheduled 14:05 Asia/Taipei, after the Taiwan close, on the same run as the Taiwan signal-light update): recomputes scanPatterns for the 32 watchlist stocks from Yahoo Finance 1-year daily bars (completed Taiwan sessions only; stale or missing feeds are skipped, never stored) and inserts one pattern_signals row per detected hit keyed by (basis_date, symbol, kind, signal_date) when that row does not exist yet — a stored scan result for a basis date is never rewritten. Returns the basis date, how many hits the fresh scan found, how many rows were newly written, and how many rows the history table holds for that basis date in total.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      asOf: z.string().nullable(),
      found: z.number(),
      written: z.number(),
      storedRows: z.number(),
    }),
    async handler(ctx) {
      const computed = await computePatternScan();
      let written = 0;
      let found = 0;
      let scanned = 0;
      let asOf: string | null = null;
      for (const entry of computed) {
        if (entry.stale || !entry.result || !entry.basisDate) continue;
        scanned += 1;
        if (asOf == null || entry.basisDate > asOf) asOf = entry.basisDate;
        for (const hit of entry.result.hits) {
          found += 1;
          if (
            await storePatternSignalIfMissing(
              ctx,
              entry.basisDate,
              entry.symbol,
              hit,
            )
          ) {
            written += 1;
          }
        }
      }
      let storedRows = 0;
      if (asOf) {
        const db = ctx.db<typeof schema>();
        const rows = await db
          .select({ id: schema.patternSignals.id })
          .from(schema.patternSignals)
          .where(eq(schema.patternSignals.basisDate, asOf));
        storedRows = rows.length;
      }
      patternScanCache = null;
      if (written > 0) ctx.invalidateQueries();
      return {
        ok: scanned > 0,
        message:
          scanned > 0
            ? `型態與背離掃描已更新：基準日 ${asOf ?? ""}，${scanned} 檔完成掃描，共標出 ${found} 項，本次新寫入 ${written} 列，歷史表該基準日共存 ${storedRows} 列（同日已存者去重跳過、不覆寫）。`
            : "型態與背離掃描未寫入：資料不足或來源暫時無回應。",
        asOf,
        found,
        written,
        storedRows,
      };
    },
  }),

  getSrVolScan: defineAction({
    description:
      "Returns the 支撐壓力與波動提醒掃描 for the Taiwan watchlist stocks: scanSrVol (engine.ts) over Yahoo Finance 1-year daily bars (.TW / .TWO, the same source and completed-session guard as the pattern scan — today's bar counts only after the 13:30 close; a stale or missing feed yields no facts for that stock). Support / resistance levels come from clustering the last 120 sessions' swing highs/lows (5-bar pivots, prices within 1.5% of a cluster median join it, the level is the cluster median; a clustered level needs >= 2 pivots, with the nearest single-touch cluster as fallback). Two fact families, each dated to the latest completed session with a one-line note carrying value + threshold: (1) 支撐壓力 — close breaks below a clustered support / above a clustered resistance, judged against levels computed from the bars BEFORE that session (no look-ahead); (2) 波動 — |close vs MA20| >= 8% （乖離過大）, Bollinger (20, 2σ) bandwidth at/below its 120-session 10th percentile （壓縮） or at/above the 90th （擴張）, ATR(14) >= 1.5x its 120-session median （波動放大）, close drawdown from the 60-session high <= -10%. The response also carries every stock's nearest support / resistance (price, touches, last pivot date, signed distance % vs the latest close) and its indicator values. Stocks whose feed is effectively close-only (the OTC bond ETFs) run everything closes can prove and skip only the ATR fact; nothing is reconstructed. Facts only, no buy/sell advice. Results are cached 10 minutes; hits are also stored in sr_vol_signals for the basis date when missing.",
    request: z.object({}),
    response: srVolScanResponse,
    async handler(ctx): Promise<SrVolScanOut> {
      try {
        return await buildSrVolScan(ctx);
      } catch {
        return {
          ok: false,
          message: "支撐壓力與波動掃描暫時無法取得。",
          asOf: null,
          thresholds: SR_VOL_THRESHOLDS_OUT,
          signals: [],
          stocks: [],
        };
      }
    },
  }),

  updateSrVolScan: defineAction({
    description:
      "Daily post-close writer for the 支撐壓力與波動提醒 history (scheduled 14:05 Asia/Taipei, after the Taiwan close, on the same run as the pattern scan): recomputes scanSrVol for the watchlist stocks from Yahoo Finance 1-year daily bars (completed Taiwan sessions only; stale or missing feeds are skipped, never stored) and inserts one sr_vol_signals row per detected fact keyed by (basis_date, symbol, kind, signal_date) when that row does not exist yet — a stored scan result for a basis date is never rewritten. Returns the basis date, how many facts the fresh scan found, how many rows were newly written, and how many rows the history table holds for that basis date in total.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      asOf: z.string().nullable(),
      found: z.number(),
      written: z.number(),
      storedRows: z.number(),
    }),
    async handler(ctx) {
      const computed = await computeSrVolScan();
      let written = 0;
      let found = 0;
      let scanned = 0;
      let asOf: string | null = null;
      for (const entry of computed) {
        if (entry.stale || !entry.result || !entry.basisDate) continue;
        scanned += 1;
        if (asOf == null || entry.basisDate > asOf) asOf = entry.basisDate;
        for (const hit of entry.result.hits) {
          found += 1;
          if (
            await storeSrVolSignalIfMissing(
              ctx,
              entry.basisDate,
              entry.symbol,
              hit,
            )
          ) {
            written += 1;
          }
        }
      }
      let storedRows = 0;
      if (asOf) {
        const db = ctx.db<typeof schema>();
        const rows = await db
          .select({ id: schema.srVolSignals.id })
          .from(schema.srVolSignals)
          .where(eq(schema.srVolSignals.basisDate, asOf));
        storedRows = rows.length;
      }
      srVolScanCache = null;
      if (written > 0) ctx.invalidateQueries();
      return {
        ok: scanned > 0,
        message:
          scanned > 0
            ? `支撐壓力與波動掃描已更新：基準日 ${asOf ?? ""}，${scanned} 檔完成掃描，共標出 ${found} 項，本次新寫入 ${written} 列，歷史表該基準日共存 ${storedRows} 列（同日已存者去重跳過、不覆寫）。`
            : "支撐壓力與波動掃描未寫入：資料不足或來源暫時無回應。",
        asOf,
        found,
        written,
        storedRows,
      };
    },
  }),

  runTwSignalLightReplay: defineAction({
    description:
      "Phase 3 validation of the Taiwan signal-light rules: the identical replay as runSignalLightReplay (same computeSignalLight v1, same read-only SIGNAL_LIGHT_THRESHOLDS, same research-report §3.4 scoring — buy: forward 5/20-session close up = right; avoid: forward close down = right; bottom_watch: a +5% close rebound within 10 sessions before any −5% break = right; watch never scored — and the same 60/40 walk-forward with the pre-declared %b-cap / RSI-cap variant grid selected in-sample and compared untouched out-of-sample), run over Yahoo Finance 1-year daily bars (.TW / .TWO) for the 32 Taiwan watchlist stocks, prefix-recomputed day by day with no look-ahead. The gate verdict applies the same four user-confirmed criteria as Phase 1b (each scored light type >= 10 samples; buy+avoid combined hit rate above 50% at 5 and 20 sessions and at least 55% at 20; the out-of-sample combined rate drops no more than 10pp versus in-sample and stays above 50%; the buy light's mean run is at least 3 sessions and bottom_watch's rebound hit rate is above 50%) — all four must pass, each reported with its actual numbers and its own pass/fail, and the banner reads 通過：可進選股帳戶 or 未通過：不進選股帳戶 naming the failed criteria. No selection sim account is created by this action either way, and the shipped thresholds are never modified. Stocks whose feed is missing or stale report 資料不足 and are excluded from every aggregate. Read-only; cached 10 minutes like the US replay.",
    request: z.object({}),
    response: signalReplayResponse,
    async handler(): Promise<SignalReplayOut> {
      try {
        return await buildTwSignalReplay();
      } catch {
        return {
          ok: false,
          message: "台股燈號回放暫時無法執行，請稍後再試。",
          asOf: null,
          stocksOk: 0,
          stocksTotal: TW_SIGNAL_STOCKS.length,
          totals: {
            days: 0,
            distBuy: 0,
            distWatch: 0,
            distAvoid: 0,
            distBottom: 0,
            flips: 0,
            buyWatchFlips: 0,
            pctbEdgeFlips: 0,
            pctbEdgeDays: 0,
            buyRuns: 0,
            avgBuyRunDays: null,
            scores: segmentOut(emptySegment()),
          },
          stocks: [],
          walkForward: {
            splitPct: 60,
            inFrom: null,
            inTo: null,
            outFrom: null,
            outTo: null,
            inSample: segmentOut(emptySegment()),
            outSample: segmentOut(emptySegment()),
            variants: [],
            gate: "insufficient",
            gateTitle: "資料不足，無法判定",
            criteria: [],
            reasons: ["回放執行失敗，沒有可用的結果。"],
            proposals: [],
          },
          thresholds: {
            pctbBuyMin: SIGNAL_LIGHT_THRESHOLDS.pctBBuyMin,
            pctbBuyMax: SIGNAL_LIGHT_THRESHOLDS.pctBBuyMax,
            rsiBuyMin: SIGNAL_LIGHT_THRESHOLDS.rsiBuyMin,
            rsiBuyMax: SIGNAL_LIGHT_THRESHOLDS.rsiBuyMax,
            pctbBottomMax: SIGNAL_LIGHT_THRESHOLDS.pctBBottomMax,
          },
        };
      }
    },
  }),

  getMarketTable: defineAction({
    description:
      "Returns the full latest-session quote table for one market (listed = TWSE STOCK_DAY_ALL, otc = TPEx daily quotes): code, name, close, change, change percent, volume and trade value for every traded stock, for the 行情 page and the ETF list (ETF rows are the codes starting with 00). The source files are once-a-day closing tables, so a parsed table is cached server-side and reused while it is still the latest completed session's file (or within 10 minutes of a fetch) instead of refetching the identical payload on every call.",
    request: z.object({
      market: z.enum(["listed", "otc"]),
    }),
    response: marketTableResponse,
    async handler(ctx, args): Promise<z.infer<typeof marketTableResponse>> {
      const cached = marketTableCache.get(args.market);
      if (cached && cached.rows.length > 0) {
        const completed = latestCompletedSession(
          await latestIndexQuoteRow(ctx).catch(() => null),
          taipeiNowParts(),
        );
        if (
          (completed != null &&
            cached.tradeDate !== "" &&
            cached.tradeDate >= completed) ||
          Date.now() - cached.at < 10 * 60 * 1000
        ) {
          return {
            ok: true,
            message: `${cached.message}（沿用本地快取・資料日期 ${cached.tradeDate || "待更新"}）`,
            tradeDate: cached.tradeDate,
            rows: cached.rows,
          };
        }
      }
      try {
        if (args.market === "listed") {
          const rows = (await fetchJson(STOCK_DAY_ALL_URL, 25000)) as Array<
            Record<string, string>
          >;
          const first = rows[0];
          const parsed = rows
            .map((r) => {
              const close = parseNum(r.ClosingPrice) ?? 0;
              const change = parseNum(r.Change) ?? 0;
              const prev = close - change;
              return {
                code: r.Code ?? "",
                name: r.Name ?? "",
                open: parseNum(r.OpeningPrice),
                high: parseNum(r.HighestPrice),
                low: parseNum(r.LowestPrice),
                close,
                change,
                changePct:
                  prev > 0 ? Math.round((change / prev) * 10000) / 100 : 0,
                volume: parseNum(r.TradeVolume) ?? 0,
                value: parseNum(r.TradeValue) ?? 0,
              };
            })
            .filter((r) => r.code && r.close > 0 && r.volume > 0);
          const listedResult = {
            ok: true as const,
            message: "上市行情已取得",
            tradeDate: first?.Date ? rocToIso(first.Date) : "",
            rows: parsed,
          };
          if (parsed.length > 0) {
            marketTableCache.set(args.market, {
              at: Date.now(),
              tradeDate: listedResult.tradeDate,
              message: listedResult.message,
              rows: parsed,
            });
          }
          return listedResult;
        }
        const rows = (await fetchJson(TPEX_QUOTES_URL, 30000)) as Array<
          Record<string, string>
        >;
        const first = rows[0];
        const parsed = rows
          .map((r) => {
            const close = parseNum(r.Close) ?? 0;
            const change = parseNum(r.Change) ?? 0;
            const prev = close - change;
            return {
              code: r.SecuritiesCompanyCode ?? "",
              name: r.CompanyName ?? "",
              open: parseNum(r.Open),
              high: parseNum(r.High),
              low: parseNum(r.Low),
              close,
              change,
              changePct:
                prev > 0 ? Math.round((change / prev) * 10000) / 100 : 0,
              volume: parseNum(r.TradingShares) ?? 0,
              value: parseNum(r.TransactionAmount) ?? 0,
            };
          })
          .filter(
            (r) =>
              r.code && r.close > 0 && r.volume > 0 && !/[購售]/.test(r.name),
          );
        const otcResult = {
          ok: true as const,
          message: "櫃買行情已取得",
          tradeDate: first?.Date ? rocToIso(first.Date) : "",
          rows: parsed,
        };
        if (parsed.length > 0) {
          marketTableCache.set(args.market, {
            at: Date.now(),
            tradeDate: otcResult.tradeDate,
            message: otcResult.message,
            rows: parsed,
          });
        }
        return otcResult;
      } catch (err) {
        return {
          ok: false,
          message: `行情取得失敗：${err instanceof Error ? err.message : String(err)}`,
          tradeDate: "",
          rows: [],
        };
      }
    },
  }),

  getStockBoards: defineAction({
    description:
      "Computes the per-stock model boards （連漲榜／連空榜） from the last 66 completed sessions of full-market daily quotes (TWSE MI_INDEX by date + TPEx daily quotes by date): for every listed and OTC stock, its consecutive up/down streak and a next-day up-probability from our disclosed model (own 40-session up-day base rate + 5-day momentum and 20-day-mean deviation adjustments, same weights as the index model). 連漲 = up-streak >= 2 ranked by probability, 連空 = down-streak >= 2 ranked by lowest probability; also returns the bullish-ETF list (probability >= 55%) and a validation block replaying the board rule over the last ~20 sessions (next-day excess return vs the TAIEX, hit rates). First computation per session fetches ~66 days of market history server-side and is cached in memory.",
    request: z.object({}),
    response: stockBoardsResponse,
    async handler(ctx): Promise<StockBoards> {
      const market = await loadMarket(ctx);
      if (!market) {
        return {
          ok: false,
          message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
          tradeDate: "",
          sessionsUsed: 0,
          up: [],
          down: [],
          etfBullish: [],
          validation: null,
        };
      }
      try {
        const sessions = await buildHistory(market.tradeDate);
        if (sessions.length < 30) {
          return {
            ok: false,
            message: "全市場歷史資料不足，模型榜暫時無法計算。",
            tradeDate: market.tradeDate,
            sessionsUsed: sessions.length,
            up: [],
            down: [],
            etfBullish: [],
            validation: null,
          };
        }
        return computeStockBoards(sessions);
      } catch (err) {
        return {
          ok: false,
          message: `模型榜計算失敗：${err instanceof Error ? err.message : String(err)}`,
          tradeDate: market.tradeDate,
          sessionsUsed: 0,
          up: [],
          down: [],
          etfBullish: [],
          validation: null,
        };
      }
    },
  }),

  getInstBoards: defineAction({
    description:
      "Returns the factual institutional and margin boards for the 排行 page: 連買／連賣 — per-stock consecutive sessions of net buying/selling by foreign investors (incl. dealer) plus investment trusts, from TWSE T86 (listed) and the TPEx institutional report (OTC) over the last 8 sessions, ranked by streak length then total net lots; 融資大增 — the latest session's margin-balance increase in lots per stock (TWSE MI_MARGN + TPEx margin balance table); and 今日法人買超金額排行 (topBuy) — the latest session present in the T86 / TPEx reports ranked by foreign + trust combined net buying converted to NT$ 億 at that session's close (top 10 across listed + OTC), with the foreign and trust legs split out and the stock's same-day change %; instDate is that session's date (T86 is published after the close, so before publication it is the previous trading day). All figures are exchange-published facts, no prediction.",
    request: z.object({}),
    response: instBoardsResponse,
    async handler(ctx): Promise<z.infer<typeof instBoardsResponse>> {
      const market = await loadMarket(ctx);
      if (!market) {
        return {
          ok: false,
          message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
          tradeDate: "",
          daysUsed: 0,
          netBuy: [],
          netSell: [],
          marginUp: [],
          instDate: "",
          topBuy: [],
        };
      }
      try {
        const data = await computeInstData(market.tradeDate);
        const toOut = (
          r: InstStreakRow,
          streak: number,
          total: number,
        ): z.infer<typeof instRowOut> => ({
          code: r.code,
          name: r.name,
          market: r.market,
          streak,
          totalNetLots: Math.round(total / 1000),
          latestNetLots: Math.round(r.latestNet / 1000),
        });
        // The amount ranking is an add-on: if its extra inputs
        // (history closes) fail, the streak / margin boards still
        // return with an empty topBuy rather than failing whole.
        const topBuyResult = await computeTopBuyAmount(
          data.listedDays,
          data.otcDays,
        ).catch(() => ({ instDate: "", topBuy: [] }));
        return {
          ok: true,
          message: "法人與融資排行已計算",
          tradeDate: market.tradeDate,
          daysUsed: data.daysUsed,
          netBuy: data.all
            .filter((r) => r.streakBuy >= 2)
            .sort((a, b) => b.streakBuy - a.streakBuy || b.buyTotal - a.buyTotal)
            .slice(0, 30)
            .map((r) => toOut(r, r.streakBuy, r.buyTotal)),
          netSell: data.all
            .filter((r) => r.streakSell >= 2)
            .sort(
              (a, b) => b.streakSell - a.streakSell || a.sellTotal - b.sellTotal,
            )
            .slice(0, 30)
            .map((r) => toOut(r, r.streakSell, r.sellTotal)),
          marginUp: data.marginUp.slice(0, 12),
          instDate: topBuyResult.instDate,
          topBuy: topBuyResult.topBuy,
        };
      } catch (err) {
        return {
          ok: false,
          message: `法人排行計算失敗：${err instanceof Error ? err.message : String(err)}`,
          tradeDate: market.tradeDate,
          daysUsed: 0,
          netBuy: [],
          netSell: [],
          marginUp: [],
          instDate: "",
          topBuy: [],
        };
      }
    },
  }),

  getSectorRotation: defineAction({
    description:
      "Computes the 板塊 (sector rotation) view for all 37 TWSE sector indices, live at open: each sector's 1/5/20-session returns from the official sector index closes in the 66-session full-market history (MI_INDEX by date), relative strength vs the TAIEX, an RRG-style rotation category （強勢/轉強/轉弱/弱勢 from the 5- and 20-session relative strength signs), constituent volume change (latest session vs the prior-5-session average, constituents from the official TWSE/TPEx industry classification), foreign + trust net buying summed over constituents (latest session and last 5 sessions, lots, from TWSE T86 / TPEx institutional reports), and the sector's leading / lagging stock on the latest session. Also returns the 資金流向分布 (money-flow distribution): the three institutional parties split out — foreign, investment trust, and dealers (the dealer leg is new; T86 column 11 / TPEx 3insti column 22, 自行買賣＋避險） — as per-sector net amounts in NT$ 億 (net shares × that session's close, latest session and 5-session cumulative) plus whole-market party totals over every stock in the two reports. Computed server-side and cached in memory per session (30 min); no stored rows are read or written.",
    request: z.object({}),
    response: sectorRotationResponse,
    async handler(ctx): Promise<SectorRotation> {
      return computeSectorRotation(ctx);
    },
  }),

  getSeasonality: defineAction({
    description:
      "Computes the 季節性 (seasonality) analysis for the TAIEX (symbol t00) or one of the 32 watchlist stocks over complete calendar years (yearsBack 0 = all available, otherwise the most recent N complete years): per-calendar-month return statistics (mean / median / win rate / best / worst / compounded, from month-end closes), the year × month return matrix, the buy-and-hold total and annualized return over the same window, and — when at least 3 complete years exist — an exhaustive subset search returning, for each round-trip count (1 / 2 / 3 blocks of consecutive held months per year, blocks wrapping the year boundary), the month combination with the highest compounded return (months outside the combination earn 0%, zero fees), with its years-beating-buy-and-hold share and worst year. TAIEX month-end closes come from the durable TWSE MI_5MINS_HIST index_history cache (1999→, price index), with Yahoo Finance ^TWII monthly bars filling months the cache misses; stock month closes come from Yahoo Finance monthly adjclose bars cached in memory for 12 hours; every Yahoo monthly series first passes a scale-seam repair (a >±40% month whose implied factor snaps to a whole number 2–10 within 5% and whose new level persists is a split-adjustment seam, not a market move: earlier months are rescaled by that factor and the repair is disclosed in sourceNote — this fixes 0050's fabricated 2014-01 −75.47%, a seam where Yahoo applied the 2025 1:4 split only from 2014-01 on); the current incomplete month is excluded. Historical statistics only — in-sample best combinations carry overfitting risk, which the page states. Read-only: writes nothing except the index_history cache fill the strategy engine already performs.",
    request: z.object({
      symbol: z.string().min(1).max(10),
      yearsBack: z.number().int().min(0).max(40).optional(),
    }),
    response: seasonalityResponse,
    async handler(ctx, args): Promise<SeasonalityOut> {
      try {
        return await computeSeasonality(ctx, args.symbol, args.yearsBack ?? 0);
      } catch (err) {
        return {
          ok: false,
          message: `季節性計算失敗：${err instanceof Error ? err.message : String(err)}`,
          symbol: args.symbol,
          name:
            args.symbol === "t00"
              ? "加權指數"
              : (NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol),
          isIndex: args.symbol === "t00",
          sourceNote: "",
          dataFrom: null,
          dataTo: null,
          completeYears: [],
          monthStats: [],
          yearRows: [],
          buyHold: null,
          combos: [],
        };
      }
    },
  }),

  getFactorScreener: defineAction({
    description:
      "Runs the Layer-3 factor Pipeline over the 32-stock watchlist and returns the stock screener: per stock, the raw factors computed live from the dashboard's existing sources — momentum (20/60/120-session returns from TWSE STOCK_DAY bars; 120-day is null when the ~7-month history is too short), volatility (Wilder ATR-14, listed only since TPEx publishes no per-stock OHLC; annualized 20-session historical volatility), liquidity (20-session average volume in lots and average traded value), technicals (RSI-14 and MACD 12/26/9 from computeIndicatorSeries — the same indicator-factory implementation as the focus page, so the values agree — plus close vs MA20/MA60), risk (beta vs the TAIEX over date-aligned returns, and maximum drawdown from the engine's own drawdown analysis), dividend (trailing-12-month yield and payout stability from calendar_events ex-dividend records with amounts only; null when no such record exists), value (PE / PB / dividend yield from TWSE BWIBBU_ALL, which covers individual stocks only, so ETFs return null), and news sentiment (the daily report's MOPS-announcement AI scoring pipeline widened to all 32 stocks; null — never 0 — when a stock has no announcement in the last 45 days or the AI did not respond). Quality (ROE/ROA) and growth (EPS/revenue growth) have no financial-statement source and are always null （待接資料）. Each of the seven scored families （價值／品質／成長／動能／股息／新聞情緒／風險） is cross-sectionally percentile-ranked across the 32 stocks per component and averaged; the composite is the weighted mean over the families available for that stock with the caller-supplied weights (defaults 20/15/15/20/10/10/10 — an architecture demonstration, not backtest-validated), renormalized over the participating families, which are listed per row as familiesUsed. Raw factors are cached server-side for 30 minutes keyed by the latest session; scores and composites are recomputed per call. Read-only research: writes nothing, no trading advice.",
    request: z.object({
      weights: factorWeightsIn.optional(),
    }),
    response: factorScreenerResponse,
    async handler(ctx, args): Promise<FactorScreenerOut> {
      const weights = args.weights ?? DEFAULT_FACTOR_WEIGHTS;
      try {
        return await computeFactorScreener(ctx, weights);
      } catch (err) {
        return {
          ok: false,
          message: `因子 Pipeline 計算失敗：${err instanceof Error ? err.message : String(err)}`,
          asOfDate: "",
          bwibbuDate: null,
          sentimentOk: false,
          weightsUsed: weights,
          rows: [],
        };
      }
    },
  }),

  getYearBoards: defineAction({
    description:
      "Returns the 創一年新高／新低 boards: candidates are the full listed market's top 15 by trade value, top 15 gainers and top 15 losers (up to 45, picked from the 66-session full-market history); fetches each candidate's last 12 months of daily bars from the TWSE per-stock STOCK_DAY report and flags stocks whose latest close is at or above the prior 52 weeks' highest high, or at or below the lowest low. OTC candidates are excluded because TPEx publishes no working per-stock history endpoint; the candidate coverage (not an all-stock scan) is stated in the response and on the page.",
    request: z.object({}),
    response: yearBoardsResponse,
    async handler(ctx): Promise<YearBoards> {
      try {
        return await computeYearBoards(ctx);
      } catch (err) {
        return {
          ok: false,
          message: `一年新高／新低比對失敗：${err instanceof Error ? err.message : String(err)}`,
          tradeDate: "",
          coverage: 0,
          highs: [],
          lows: [],
        };
      }
    },
  }),

  getBeginnerLists: defineAction({
    description:
      "Returns the ETF browser long-term screen's two computed lists. Long-term: listed ETFs ranked by 20-day average trade value (liquidity), each with estimated scale (units outstanding from TWSE t187ap47_L × latest close), return over the fetched ~60-session window and the window's maximum drawdown, all computed from real daily quotes. Short-term: stocks passing the published screen — foreign+trust net buying for at least 3 consecutive sessions (T86 / TPEx institutional reports), close above both the 20-day and 60-day means, 20-day average trade value at least NT$50M, price at least NT$10 — computed from the same 66-session full-market history.",
    request: z.object({}),
    response: beginnerResponse,
    async handler(ctx): Promise<BeginnerLists> {
      try {
        return await computeBeginnerLists(ctx);
      } catch (err) {
        return {
          ok: false,
          message: `ETF 名單計算失敗：${err instanceof Error ? err.message : String(err)}`,
          tradeDate: "",
          longEtfs: [],
          shortPicks: [],
        };
      }
    },
  }),

  getEtfData: defineAction({
    description:
      "Returns listed-ETF basics from TWSE OpenAPI t187ap47_L （上市 ETF 基本資料）: units outstanding per fund, for the ETF page to estimate scale as units × latest close. Fetched live from the TWSE OpenAPI and cached server-side for 6 hours. (TWSE's BWIBBU yield table covers individual stocks only, so no official ETF yield aggregate exists to merge.)",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      tradeDate: z.string(),
      rows: z.array(
        z.object({
          code: z.string(),
          units: z.number(),
        }),
      ),
    }),
    async handler(): Promise<{
      ok: boolean;
      tradeDate: string;
      rows: Array<{ code: string; units: number }>;
    }> {
      try {
        const { tradeDate, map } = await fetchEtfBasics();
        return {
          ok: true,
          tradeDate,
          rows: [...map.entries()].map(([code, units]) => ({ code, units })),
        };
      } catch {
        return { ok: false, tradeDate: "", rows: [] };
      }
    },
  }),

  getHoldingsNews: defineAction({
    description:
      "Returns the latest MOPS major-announcement feed entries (TWSE OpenAPI t187ap04_L) that belong to the research universe — date, time, company and subject — for the Today page's announcements section. Live exchange disclosure data, refreshed on each call.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      items: z.array(
        z.object({
          date: z.string(),
          time: z.string(),
          code: z.string(),
          name: z.string(),
          subject: z.string(),
        }),
      ),
    }),
    async handler(): Promise<{
      ok: boolean;
      message: string;
      items: Array<{
        date: string;
        time: string;
        code: string;
        name: string;
        subject: string;
      }>;
    }> {
      try {
        const items = await fetchHoldingsNewsItems();
        return { ok: true, message: "持股公告已取得", items: items.slice(0, 10) };
      } catch (err) {
        return {
          ok: false,
          message: `持股公告取得失敗：${err instanceof Error ? err.message : String(err)}`,
          items: [],
        };
      }
    },
  }),

  getCalendar: defineAction({
    description:
      "Returns the 行事曆 (calendar) events: verified known events (00878 and 00679B dividend payment day 2026-12-11, the expected 00919 Q4 dividend-amount announcement window 2026-11-30 to 12-01, the 006208 split e-vote deadline and beneficiaries' meeting, domestic market dates, and international events from the official Fed / BLS / ECB / BoJ published schedules) plus auto-fetched rows (TWSE + TPEx ex-dividend/ex-rights forecasts and MOPS investor-conference announcements with date, time and venue), sorted by date. Events carry a related stock symbol when they belong to one security.",
    request: z.object({}),
    response: calendarResponse,
    async handler(ctx): Promise<z.infer<typeof calendarResponse>> {
      await ensureKnownCalendarEvents(ctx);
      return loadCalendar(ctx);
    },
  }),

  refreshCalendar: defineAction({
    description:
      "Refreshes the calendar's auto events from public sources — TWSE OpenAPI TWT48U_ALL and TPEx OpenAPI ex-right forecast tables (upcoming ex-dividend / ex-rights dates with cash dividend per share), the MOPS daily major-news feed via TWSE OpenAPI t187ap04_L (investor-conference announcements parsed for date, time and venue), and Yahoo Finance chart events=div,split for the 13 US watchlist tickers (declared dividend ex-dates with amounts, verified feasible 2026-12-10) — replacing the previous TAIWAN auto rows only (US auto rows are insert-if-missing and are never deleted by a refresh), and ensures the verified known events (dividend payment days, 00919 announcement window, 006208 meetings, Fed/BLS/ECB/BoJ schedule events, US earnings-date estimates) exist. Returns the full calendar.",
    request: z.object({}),
    response: calendarResponse,
    async handler(ctx): Promise<z.infer<typeof calendarResponse>> {
      const result = await doRefreshCalendar(ctx);
      ctx.invalidateQueries();
      return result;
    },
  }),

  recordPortfolioTrade: defineAction({
    description:
      "Executes one paper trade against the cash portfolio (any watchlist stock). Buys are paid from cash, whole lots only — no odd-lot buys: shares default to 1,000 (1 lot); a whole-lot count is rounded down to whole lots and to what the cash affords; if cash cannot afford 1 lot the buy is 0 shares (ok=false); a non-lot count is rejected (ok=false). Zero fees; long-only. No day trading: shares bought on the trade date cannot be sold that same day (server-enforced). Sells: for the 16 core holdings only shares above the 1-lot minimum are sold — the minimum applies once a position exists (era 1: the granted opening lot; era 2, from the 2026-12-10 restart: a position established by buying); for the picks (the non-core watchlist names — the current watchlist minus the 16 core holdings, derived dynamically so the pool follows watchlist additions/removals, ETFs included) a sell liquidates the pick's sellable holding and frees its slot when nothing remains. At most 10 pick stocks at once (5 in era 1; pool and slots widened 2026-12-10 by user decision, applied to era 2). Returns ok=false with a message when the trade cannot execute.",
    request: portfolioTradeRequest,
    response: portfolioTradeResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof portfolioTradeResponse>> {
      const result = await withSimulationWrite(() =>
        args.side === "buy"
          ? executeBuy(ctx, args)
          : executeSell(ctx, args),
      );
      const state = await ensurePortfolioState(ctx);
      if (result.ok) ctx.invalidateQueries();
      return {
        ok: result.ok,
        message: result.message,
        cash: state.cash,
        trade: result.trade,
      };
    },
  }),

  recordOpeningHoldings: defineAction({
    description:
      "Grants the portfolio's opening holdings for one date: each listed stock becomes a position at the given cost price WITHOUT deducting cash (starting holdings), and a matching history row is recorded with the cash balance unchanged. Runs only when the portfolio has no positions and no trades yet; otherwise returns ok=false and changes nothing.",
    request: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      note: z.string().max(1000).default("開局起始持有（不扣現金）"),
      holdings: z
        .array(
          z.object({
            symbol: z.enum(STOCK_SYMBOLS),
            price: z.number().positive(),
            shares: z.number().int().positive().max(10000000).default(1000),
          }),
        )
        .min(1)
        .max(21),
    }),
    response: openingHoldingsResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof openingHoldingsResponse>> {
      const db = ctx.db<typeof schema>();
      const state = await ensurePortfolioState(ctx);
      const existingTrades = await db
        .select()
        .from(schema.portfolioTrades)
        .limit(1);
      const existingPositions = await db
        .select()
        .from(schema.positions)
        .limit(1);
      if (existingTrades.length > 0 || existingPositions.length > 0) {
        return {
          ok: false,
          message: "組合已有持股或交易紀錄，開局起始持有未重複執行。",
          cash: state.cash,
          trades: [],
        };
      }
      const now = new Date();
      const done: z.infer<typeof portfolioTradeOut>[] = [];
      for (const h of args.holdings) {
        const name = NAME_BY_SYMBOL.get(h.symbol) ?? h.symbol;
        await db.insert(schema.positions).values({
          symbol: h.symbol,
          name,
          shares: h.shares,
          avgCost: h.price,
          updatedAt: now,
        });
        const inserted = await db
          .insert(schema.portfolioTrades)
          .values({
            date: args.date,
            symbol: h.symbol,
            name,
            side: "buy",
            shares: h.shares,
            price: h.price,
            amount: round2(h.shares * h.price),
            mantra: "",
            note: args.note,
            cashAfter: state.cash,
            realizedPnl: null,
            era: state.era ?? 1,
          })
          .returning();
        const row = inserted[0];
        if (row) done.push(toPortfolioTradeOut(row));
      }
      if (done.length > 0) ctx.invalidateQueries();
      return {
        ok: done.length === args.holdings.length,
        message: `已記錄 ${done.length} 檔開局起始持有（不扣現金），現金餘額 NT$${state.cash.toLocaleString("zh-TW")}。`,
        cash: state.cash,
        trades: done,
      };
    },
  }),

  recordImprovedMantra: defineAction({
    description:
      "Records one improved mantra induced from the simulation data (per-mantra hit rates and per-signal paper P/L), with an optional note on the data basis. Intended to stay unused until a few weeks of data have accumulated.",
    request: z.object({
      text: z.string().min(1).max(2000),
      note: z.string().max(2000).nullable().optional(),
    }),
    response: recordImprovedMantraResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof recordImprovedMantraResponse>> {
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.improvedMantras)
        .values({ text: args.text, note: args.note ?? null })
        .returning({ id: schema.improvedMantras.id });
      const row = inserted[0];
      if (!row) throw new Error("recordImprovedMantra: insert returned no rows");
      ctx.invalidateQueries();
      return { ok: true as const, id: row.id };
    },
  }),

  resetPortfolio: defineAction({
    description:
      "Resets the cash paper portfolio: deletes all positions and portfolio trades and restores the cash balance to the NT$1,000,000 starting amount. Daily records are not touched.",
    request: z.object({}),
    response: resetPortfolioResponse,
    async handler(ctx): Promise<z.infer<typeof resetPortfolioResponse>> {
      const db = ctx.db<typeof schema>();
      await ensurePortfolioState(ctx);
      await db.delete(schema.portfolioTrades);
      await db.delete(schema.positions);
      await db
        .update(schema.portfolioState)
        .set({ cash: STARTING_CASH, updatedAt: new Date() })
        .where(eq(schema.portfolioState.id, 1));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  recordDay: defineAction({
    description:
      "Records (or replaces) one daily record for a trading day: the date, the day's TAIEX open/high/low/close with change points and percent, the matched mantra scenario text (the day's judgment + hypothetical operations), and the closing verdict text. Optionally also records that day's structured per-mantra outcomes (mantraOutcomes) for the win-rate section, replacing any previously stored outcomes for the date. The day's trades are NOT recorded here — they come from recordPortfolioTrade and attach to the day automatically by date.",
    request: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      prevClose: z.number().positive().nullable().optional(),
      open: z.number().positive().nullable().optional(),
      high: z.number().positive().nullable().optional(),
      low: z.number().positive().nullable().optional(),
      close: z.number().positive().nullable().optional(),
      changePoints: z.number().nullable().optional(),
      changePct: z.number().nullable().optional(),
      matched: z.string().max(2000).default(""),
      verdict: z.string().max(4000).default(""),
      note: z.string().max(2000).nullable().optional(),
      mantraOutcomes: z
        .array(
          z.object({
            mantra: z.string().regex(/^\d{2}$/),
            outcome: z.enum(["right", "wrong", "unclear"]),
          }),
        )
        .max(8)
        .optional(),
    }),
    response: recordDayResponse,
    async handler(ctx, args): Promise<z.infer<typeof recordDayResponse>> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const existing = await db
        .select()
        .from(schema.days)
        .where(eq(schema.days.date, args.date))
        .limit(1);
      let dayId: number;
      // New rows belong to the current era; re-recording an old day
      // keeps that day's era so its judgments stay with their
      // generation (see migration 0028).
      const state = await ensurePortfolioState(ctx);
      const existingRow = existing[0];
      const era = existingRow?.era ?? state.era;
      const dayValues = {
        era,
        prevClose: args.prevClose ?? null,
        open: args.open ?? null,
        high: args.high ?? null,
        low: args.low ?? null,
        close: args.close ?? null,
        changePoints: args.changePoints ?? null,
        changePct: args.changePct ?? null,
        matched: args.matched,
        verdict: args.verdict,
        note: args.note ?? null,
        updatedAt: now,
      };
      if (existingRow) {
        dayId = existingRow.id;
        await db
          .update(schema.days)
          .set(dayValues)
          .where(eq(schema.days.id, dayId));
      } else {
        const inserted = await db
          .insert(schema.days)
          .values({ date: args.date, ...dayValues })
          .returning({ id: schema.days.id });
        const row = inserted[0];
        if (!row) throw new Error("recordDay: day insert returned no rows");
        dayId = row.id;
      }
      if (args.mantraOutcomes) {
        await db
          .delete(schema.mantraStats)
          .where(
            and(
              eq(schema.mantraStats.date, args.date),
              eq(schema.mantraStats.era, era),
            ),
          );
        for (const o of args.mantraOutcomes) {
          // The delete above already makes this a wholesale
          // replace; onConflictDoNothing on the (era, date, mantra)
          // unique index only guards a concurrent re-record of the
          // same day from leaving duplicate stat rows.
          await db
            .insert(schema.mantraStats)
            .values({
              date: args.date,
              era,
              mantra: o.mantra,
              outcome: o.outcome,
            })
            .onConflictDoNothing();
        }
      }
      // Lock-time input snapshot for the mantra track: the day's
      // index context and scenario judgment exactly as recorded, so
      // the daily record keeps its inputs next to its verdict.
      await savePredictionSnapshot(ctx, {
        method: "mantra",
        targetDate: args.date,
        kind: "",
        era,
        asOf: args.date,
        payload: {
          day: {
            prevClose: args.prevClose ?? null,
            open: args.open ?? null,
            high: args.high ?? null,
            low: args.low ?? null,
            close: args.close ?? null,
            changePoints: args.changePoints ?? null,
            changePct: args.changePct ?? null,
          },
          matched: args.matched,
          mantraOutcomes: args.mantraOutcomes ?? null,
        },
      });
      ctx.invalidateQueries();
      return { ok: true, dayId };
    },
  }),

  deleteDay: defineAction({
    description:
      "Deletes one daily record by day id, together with that date's per-mantra outcome rows. The cash portfolio and its trade history are not affected.",
    request: z.object({ dayId: z.number().int().positive() }),
    response: deleteDayResponse,
    async handler(ctx, args): Promise<z.infer<typeof deleteDayResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.days)
        .where(eq(schema.days.id, args.dayId))
        .limit(1);
      const row = rows[0];
      if (row) {
        await db
          .delete(schema.mantraStats)
          .where(
            and(
              eq(schema.mantraStats.date, row.date),
              eq(schema.mantraStats.era, row.era),
            ),
          );
      }
      await db.delete(schema.days).where(eq(schema.days.id, args.dayId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  recordPrediction: defineAction({
    description:
      "Records (or replaces) one row of the INDEPENDENT index-prediction track for a (date, kind): kind is preliminary （初估， locked 21:30 the prior trading day) or final （定案， locked 07:30 before the open, includes the TX futures night session). Stores the model's up-probability, direction call and stated basis, plus — once known — the actual close, actual change percent and backtest outcome. This track is separate from the mantra simulation and never reads its daily records.",
    request: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      kind: z.enum(["preliminary", "final"]).default("final"),
      probability: z.number().min(0).max(100).nullable().optional(),
      direction: z.string().max(16).default(""),
      basis: z.string().max(4000).default(""),
      actualClose: z.number().positive().nullable().optional(),
      actualChangePct: z.number().nullable().optional(),
      outcome: z.enum(["right", "wrong", "unclear"]).nullable().optional(),
      note: z.string().max(2000).nullable().optional(),
    }),
    response: recordPredictionResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof recordPredictionResponse>> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const values = {
        kind: args.kind,
        probability: args.probability ?? null,
        direction: args.direction,
        basis: args.basis,
        actualClose: args.actualClose ?? null,
        actualChangePct: args.actualChangePct ?? null,
        outcome: args.outcome ?? null,
        note: args.note ?? null,
        updatedAt: now,
      };
      // One row per (date, kind): upsert on the unique index.
      // recordPrediction's set INCLUDES the grading fields (it is
      // the manual record path and may write a graded row) — unlike
      // lockPrediction below, whose set resets them; the two paths
      // deliberately do not share one upsert call.
      const upserted = await db
        .insert(schema.marketPredictions)
        .values({ date: args.date, ...values })
        .onConflictDoUpdate({
          target: [schema.marketPredictions.date, schema.marketPredictions.kind],
          set: values,
        })
        .returning({ id: schema.marketPredictions.id });
      const row = upserted[0];
      if (!row) throw new Error("recordPrediction: upsert returned no rows");
      const id = row.id;
      ctx.invalidateQueries();
      return { ok: true as const, id };
    },
  }),

  lockPrediction: defineAction({
    description:
      "Daily lock for the INDEPENDENT index-prediction model （方法 1， the gp-style track): first grades every still-ungraded market_predictions row whose target session now has an actual close in the TWSE FMTQIK history (same ±0.3% flat band and right/wrong/unclear rules as the other tracks), then computes the model's current forecast from the latest completed close (computePredictionPreview — the same disclosed signal weights, including the TAIFEX night session for the 07:30 final) and upserts the market_predictions row for the next weekday session under the given kind (preliminary = 21:30 lock, final = 07:30 lock). Refuses to lock when the computed target date is already in the past (stale preview). Idempotent per (date, kind): re-running replaces that row. This replaces the old agent-cron flow (getPredictionPreview + recordPrediction by hand) that missed the 2026-11-30 preliminary because the goal-owned agent cron was only created on 2026-11-28 and never ran before that target's lock window.",
    request: z.object({
      kind: z.enum(["preliminary", "final"]).default("final"),
    }),
    response: lockPredictionResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof lockPredictionResponse>> {
      const db = ctx.db<typeof schema>();
      const history = await fetchIndexHistory();
      const last = history[history.length - 1];
      if (!last || history.length < 30) {
        return {
          ok: false,
          message: "大盤歷史資料不足或來源暫時無回應，本次未鎖定。",
          targetDate: "",
          graded: 0,
          locked: false,
        };
      }
      const byDate = new Map(history.map((h) => [h.date, h]));

      // 1) Grade ungraded locks whose target session has closed.
      let graded = 0;
      const pending = await db
        .select()
        .from(schema.marketPredictions)
        .where(isNull(schema.marketPredictions.outcome));
      const now = new Date();
      for (const row of pending) {
        const actual = byDate.get(row.date);
        if (!actual) continue;
        const call =
          row.direction === "up" || row.direction === "down"
            ? row.direction
            : "flat";
        await db
          .update(schema.marketPredictions)
          .set({
            actualClose: actual.close,
            actualChangePct: actual.changePct,
            outcome: gradeOutcome(call, actual.changePct),
            updatedAt: now,
          })
          .where(eq(schema.marketPredictions.id, row.id));
        graded += 1;
      }

      // 2) Lock the model's current forecast for the next weekday.
      const allParams = await loadMethodParams(ctx);
      const preview = await computePredictionPreview(allParams.gp, history);
      if (
        !preview.ok ||
        preview.probability == null ||
        preview.direction == null ||
        !preview.asOf
      ) {
        return {
          ok: false,
          message: preview.message || "模型試算未取得，本次未鎖定。",
          targetDate: "",
          graded,
          locked: false,
        };
      }
      const todayTaipei = taipeiNowParts().today;
      // Freshness gates (aligned with the other locks): refuse when
      // the stored history itself is stale, and when the preview was
      // computed from anything but the latest close.
      const staleHistory = historyFreshnessError(last.date, todayTaipei);
      if (staleHistory) {
        return {
          ok: false,
          message: staleHistory,
          targetDate: "",
          graded,
          locked: false,
        };
      }
      if (preview.asOf !== last.date) {
        return {
          ok: false,
          message: `預覽基準日 ${preview.asOf} 與最新收盤 ${last.date} 不一致，本次未鎖定（待更新）。`,
          targetDate: "",
          graded,
          locked: false,
        };
      }
      const targetDate = nextWeekdayIso(preview.asOf);
      if (targetDate < todayTaipei) {
        return {
          ok: false,
          message: `預覽基準日 ${preview.asOf} 尚未更新到最近收盤，目標日 ${targetDate} 已是過去，本次未鎖定。`,
          targetDate,
          graded,
          locked: false,
        };
      }
      const basis = preview.signals
        .map(
          (s) =>
            `${s.name} ${s.value}（${s.adjustment >= 0 ? "+" : ""}${s.adjustment.toFixed(1)}）`,
        )
        .join("；");
      const values = {
        kind: args.kind,
        probability: preview.probability,
        direction: preview.direction,
        basis,
        actualClose: null,
        actualChangePct: null,
        outcome: null,
        note: null,
        updatedAt: now,
      };
      // Upsert on the (date, kind) unique index with
      // lockPrediction's OWN set: a re-lock resets the grading
      // fields to null (a fresh lock is ungraded by definition) —
      // recordPrediction above uses a different set on the same
      // key, so the two never share an upsert call.
      await db
        .insert(schema.marketPredictions)
        .values({ date: targetDate, ...values })
        .onConflictDoUpdate({
          target: [schema.marketPredictions.date, schema.marketPredictions.kind],
          set: values,
        });
      // Lock-time input snapshot: every signal's raw value and
      // adjustment, the parameters in force, and the index series
      // the technical sub-model read — stored with the result so
      // this lock can be replayed later.
      await savePredictionSnapshot(ctx, {
        method: "gp",
        targetDate,
        kind: args.kind,
        asOf: preview.asOf ?? "",
        probability: preview.probability,
        direction: preview.direction ?? "",
        payload: {
          params: allParams.gp ?? {},
          signals: preview.signals,
          indexSeries: snapshotIndexSeries(
            history.filter((h) => h.date <= (preview.asOf ?? "")),
          ),
        },
      });
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `已鎖定 ${targetDate}（${args.kind === "final" ? "定案" : "初估"}）：上漲機率 ${preview.probability.toFixed(1)}%・${preview.direction === "up" ? "偏漲" : preview.direction === "down" ? "偏跌" : "持平"}；本次驗收 ${graded} 筆。`,
        targetDate,
        graded,
        locked: true,
      };
    },
  }),

  getMethodForecasts: defineAction({
    description:
      "Returns the three added comparison tracks for the 成績 page: （三） 技術指標投票 — KD/RSI/MACD/MA/Bollinger votes from the TAIEX close series (TWSE FMTQIK) plus three international votes (US majors mean change, Nikkei 225, KOSPI; ±0.3% band, latest foreign session preceding the target session), the majority-vote next-session call under the shared >=55% / <=45% rule, and a 60-session backtest; （四） ARIMAX 統計基準 — an ARIMAX(p,1,q) fit on TAIEX closes with the US majors' and KOSPI/Nikkei mean changes as exogenous regressors (plain-ARIMA fallback only when the international source is down), its forecast, sigma, exogenous coefficients, implied up-probability and a 60-session backtest; （五） LSTM 深度學習 — the latest AI sequence forecast locked by lockMethodPredictions (no live trial: the AI runs at lock time). Also returns every locked record in method_predictions (all methods and kinds, newest first) with grading outcomes. All figures are computed live from TWSE/TAIFEX public data; unavailable data returns null fields, never invented numbers.",
    request: z.object({}),
    response: methodForecastsResponse,
    async handler(
      ctx,
    ): Promise<z.infer<typeof methodForecastsResponse>> {
      const db = ctx.db<typeof schema>();
      let trials: MethodTrials = {
        asOf: null,
        tech: null,
        arima: null,
        hht: null,
        bbands: null,
        techBacktest: null,
        arimaBacktest: null,
        hhtBacktest: null,
        bbandsBacktest: null,
      };
      let ok = true;
      let message = "四種方法試算完成";
      try {
        const allParams = await loadMethodParams(ctx);
        trials = await computeMethodTrials(
          allParams.tech,
          allParams.arima,
          allParams.hht,
          allParams.bbands,
        );
        if (trials.tech == null && trials.arima == null) {
          ok = false;
          message = "大盤歷史資料不足或來源暫時無回應，技術投票與 ARIMAX 待更新。";
        }
      } catch (err) {
        ok = false;
        message = `方法試算失敗：${err instanceof Error ? err.message : String(err)}`;
      }
      const lockRows = await db
        .select()
        .from(schema.methodPredictions)
        .orderBy(desc(schema.methodPredictions.date));
      const locks: z.infer<typeof methodLockOut>[] = lockRows.map((r) => ({
        id: r.id,
        date: r.date,
        method: r.method,
        kind: r.kind,
        probability: r.probability,
        direction: r.direction,
        basis: r.basis,
        detail: r.detail,
        actualClose: r.actualClose,
        actualChangePct: r.actualChangePct,
        outcome: r.outcome,
        dataQuality: r.dataQuality ?? null,
      }));
      const lstmRow =
        locks.find((l) => l.method === "lstm" && l.kind === "final") ??
        locks.find((l) => l.method === "lstm") ??
        null;
      return {
        ok,
        message,
        asOf: trials.asOf,
        tech: trials.tech,
        arima: trials.arima,
        hht: trials.hht,
        bbands: trials.bbands,
        lstm: lstmRow
          ? {
              probability: lstmRow.probability,
              direction: lstmRow.direction,
              basis: lstmRow.basis,
              targetDate: lstmRow.date,
              kind: lstmRow.kind,
            }
          : null,
        techBacktest: trials.techBacktest,
        arimaBacktest: trials.arimaBacktest,
        hhtBacktest: trials.hhtBacktest,
        bbandsBacktest: trials.bbandsBacktest,
        locks,
      };
    },
  }),

  lockMethodPredictions: defineAction({
    description:
      "Daily lock for the three added comparison tracks （技術指標投票 / ARIMAX / LSTM): first grades every still-ungraded method_predictions row whose target session now has an actual close in the TWSE FMTQIK history (same ±0.3% flat band and right/wrong/unclear rules as the other tracks), then computes fresh forecasts for the next weekday session from the latest completed close and upserts one row per method for the given kind (preliminary = 21:30 lock, final = 07:30 lock). The tech track votes with 5 TAIEX technical indicators plus 3 international index votes (US majors mean, Nikkei, KOSPI); the arima track is ARIMAX with the US and KOSPI/Nikkei mean changes as exogenous regressors. The LSTM row is an AI sequence forecast produced by ctx.inference over the last 30 sessions of index/indicator data plus institutional flow, margin change and the TX night session; if the AI call fails, the tech and arima rows still lock and lstm is simply absent from lockedMethods. Idempotent per (date, method, kind): re-running replaces that row. Two freshness gates protect the lock (added after the 2026-12-01 preliminary incident, where the trials' own history fetch silently lost a month and stale numbers locked under a fresh target): the run refuses entirely when its latest completed session is more than 14 calendar days before today (Asia/Taipei), and the tech/arima trials only lock when their own asOf equals this run's latest session — on mismatch those two tracks stay unlocked （待更新） while grading and the LSTM lock proceed. Rows flagged with data_quality (see flagStaleMethodLocks) are never graded and never overwritten by a re-lock.",
    request: z.object({
      kind: z.enum(["preliminary", "final"]).default("final"),
    }),
    response: lockMethodsResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof lockMethodsResponse>> {
      const db = ctx.db<typeof schema>();
      const history = await fetchIndexHistory();
      const last = history[history.length - 1];
      if (!last || history.length < 40) {
        return {
          ok: false,
          message: "大盤歷史資料不足或來源暫時無回應，本次未鎖定。",
          targetDate: "",
          graded: 0,
          lockedMethods: [],
        };
      }
      const byDate = new Map(history.map((h) => [h.date, h]));

      // Wall-clock freshness gate: the latest completed session must
      // be plausibly recent against TODAY (Asia/Taipei), not merely
      // self-consistent. 14 calendar days covers the longest regular
      // market closure (Lunar New Year plus weekends); a series
      // truncated a month back fails here instead of locking
      // silently.
      const todayTaipei = taipeiNowParts().today;
      const staleHistory = historyFreshnessError(last.date, todayTaipei);
      if (staleHistory) {
        return {
          ok: false,
          message: staleHistory,
          targetDate: "",
          graded: 0,
          lockedMethods: [],
        };
      }

      // 1) Grade ungraded locks whose target session has closed.
      let graded = 0;
      const pending = await db
        .select()
        .from(schema.methodPredictions)
        .where(isNull(schema.methodPredictions.outcome));
      const now = new Date();
      for (const row of pending) {
        // Data-quality-flagged rows are preserved records of invalid
        // locks; they are never graded and never enter any tally.
        if (row.dataQuality) continue;
        const actual = byDate.get(row.date);
        if (!actual) continue;
        const call =
          row.direction === "up" || row.direction === "down"
            ? row.direction
            : "flat";
        await db
          .update(schema.methodPredictions)
          .set({
            actualClose: actual.close,
            actualChangePct: actual.changePct,
            outcome: gradeOutcome(call, actual.changePct),
            updatedAt: now,
          })
          .where(eq(schema.methodPredictions.id, row.id));
        graded += 1;
      }

      // 2) Lock fresh forecasts for the next weekday session.
      const targetDate = nextWeekdayIso(last.date);
      if (targetDate < todayTaipei) {
        return {
          ok: false,
          message: `大盤歷史最新只到 ${last.date}，目標日 ${targetDate} 已是過去，本次未鎖定。`,
          targetDate,
          graded,
          lockedMethods: [],
        };
      }
      const allParams = await loadMethodParams(ctx);
      const trials = await computeMethodTrials(
        allParams.tech,
        allParams.arima,
        allParams.hht,
        allParams.bbands,
        history,
      ).catch(() => null);
      // Cross-check: the tech/arima trials carry their own asOf from
      // an independent history fetch, and they may only lock when
      // that asOf IS this run's latest completed session. In the
      // 2026-11-30 preliminary incident the trials' fetch lost the
      // November FMTQIK table, so their asOf was 2026-10-30 while
      // this run's history ended 2026-11-30 — and the stale trials
      // were locked under the fresh target date (the international
      // votes were also selected against the stale asOf, which made
      // the intl staleness guard pass silently). On mismatch the two
      // tracks stay unlocked (shown as 待更新） instead of locking
      // numbers computed from old data.
      const trialsFresh = trials != null && trials.asOf === last.date;
      const lockedMethods: string[] = [];
      const upsert = async (values: {
        method: "tech" | "arima" | "lstm" | "hht" | "bbands";
        probability: number;
        direction: string;
        basis: string;
        detail: string;
        // The lock-time input snapshot payload for this method
        // (built by the caller from the same values the forecast
        // was computed from); stored right after the lock row.
        snapshotPayload?: Record<string, unknown>;
      }) => {
        const { snapshotPayload, ...rowValues } = values;
        const existing = await db
          .select()
          .from(schema.methodPredictions)
          .where(eq(schema.methodPredictions.date, targetDate));
        const row = existing.find(
          (r) => r.method === values.method && r.kind === args.kind,
        );
        if (row?.dataQuality) {
          // A data-quality-flagged row is a preserved record of an
          // invalid lock; a re-lock never overwrites it. This
          // pre-check stays on purpose: a plain onConflictDoUpdate
          // would wash the flagged row away.
          return;
        }
        // Upsert on the (date, method, kind) unique index. The set
        // deliberately excludes the grading fields (actualClose /
        // actualChangePct / outcome), exactly like the update this
        // replaces: re-locking must not erase a graded result.
        await db
          .insert(schema.methodPredictions)
          .values({
            date: targetDate,
            kind: args.kind,
            ...rowValues,
          })
          .onConflictDoUpdate({
            target: [
              schema.methodPredictions.date,
              schema.methodPredictions.method,
              schema.methodPredictions.kind,
            ],
            set: {
              probability: rowValues.probability,
              direction: rowValues.direction,
              basis: rowValues.basis,
              detail: rowValues.detail,
              updatedAt: now,
            },
          });
        if (snapshotPayload) {
          await savePredictionSnapshot(ctx, {
            method: values.method,
            targetDate,
            kind: args.kind,
            asOf: last.date,
            probability: values.probability,
            direction: values.direction,
            payload: snapshotPayload,
          });
        }
        lockedMethods.push(values.method);
      };

      // Raw indicator set behind the tech votes, recomputed from
      // this run's own history — identical inputs, since trialsFresh
      // guarantees the trials' asOf is this history's last session.
      const snapRound = (v: number | null | undefined) =>
        v == null || !Number.isFinite(v)
          ? null
          : Math.round(v * 10000) / 10000;
      const techLastSet = trialsFresh
        ? computeIndicatorSeries(history.map((h) => h.close)).sets.at(-1)
        : undefined;

      if (trialsFresh && trials?.tech) {
        const t = trials.tech;
        await upsert({
          method: "tech",
          probability: t.probability,
          direction: t.direction,
          basis: `八指標投票（五技術＋美股／日經／KOSPI 三國際）：偏漲 ${t.upVotes} 票、偏跌 ${t.downVotes} 票、中性 ${t.flatVotes} 票（每淨票 ±${allParams.tech.ppPerVote ?? 5} 個百分點）`,
          detail: JSON.stringify({ votes: t.votes }),
          snapshotPayload: {
            params: allParams.tech,
            votes: t.votes,
            indicators: techLastSet
              ? {
                  k: snapRound(techLastSet.k),
                  d: snapRound(techLastSet.d),
                  rsi: snapRound(techLastSet.rsi),
                  dif: snapRound(techLastSet.dif),
                  dea: snapRound(techLastSet.dea),
                  hist: snapRound(techLastSet.hist),
                  ma5: snapRound(techLastSet.ma5),
                  ma20: snapRound(techLastSet.ma20),
                  pctB: snapRound(techLastSet.pctB),
                }
              : null,
            indexSeries: snapshotIndexSeries(history),
          },
        });
      }
      if (trialsFresh && trials?.arima) {
        const a = trials.arima;
        await upsert({
          method: "arima",
          probability: a.probability,
          direction: a.direction,
          basis:
            `${a.order}（AIC 選階）預測次日收盤 ${fmtNum(a.forecastClose, 2)}（${a.forecastChangePct >= 0 ? "+" : ""}${a.forecastChangePct.toFixed(2)}%），殘差 σ ${a.sigmaPct.toFixed(2)}%，機率＝Φ（預測漲幅／σ）` +
            (a.exog
              ? `；外生變數：美股平均 ${fmtSignedPct(a.exog.usMean)}（係數 ${a.exog.usBeta.toFixed(2)}）、日韓平均 ${fmtSignedPct(a.exog.asiaMean)}（係數 ${a.exog.asiaBeta.toFixed(2)}）`
              : "；國際指數未取得，本次以 ARIMA 單變量配適"),
          detail: JSON.stringify({
            order: a.order,
            forecastClose: a.forecastClose,
            forecastChangePct: a.forecastChangePct,
            sigmaPct: a.sigmaPct,
            exog: a.exog,
          }),
          snapshotPayload: {
            params: allParams.arima,
            order: a.order,
            forecastClose: a.forecastClose,
            forecastChangePct: a.forecastChangePct,
            sigmaPct: a.sigmaPct,
            exog: a.exog,
            indexSeries: snapshotIndexSeries(history),
          },
        });
      }
      if (trialsFresh && trials?.hht) {
        const h = trials.hht;
        const top = h.components
          .filter((c) => c.name !== "長期趨勢")
          .sort((a, b) => b.energyShare - a.energyShare)
          .slice(0, 2)
          .map(
            (c) =>
              `${c.name}（週期 ${c.periodDays != null ? `約 ${c.periodDays} 日` : "—"}、能量 ${c.energyShare}%、方向 ${c.contribution >= 0 ? "+" : ""}${c.contribution}）`,
          )
          .join("、");
        await upsert({
          method: "hht",
          probability: h.probability,
          direction: h.direction,
          basis: `EMD 分解 ${h.imfCount} 個 IMF＋長期趨勢，能量加權方向分數 ${h.score >= 0 ? "+" : ""}${h.score}，主導週期 ${h.dominantPeriod != null ? `約 ${h.dominantPeriod} 日` : "—"}；主要分量：${top}`,
          detail: JSON.stringify({
            dominantPeriod: h.dominantPeriod,
            imfCount: h.imfCount,
            score: h.score,
            components: h.components,
          }),
          snapshotPayload: (() => {
            // The full EMD decomposition behind this lock, rerun on
            // this run's own history with the same window / IMF cap
            // the trial used (deterministic — the same series the
            // trial decomposed, since trialsFresh pins the asOf).
            const winDays = allParams.hht.windowDays ?? 160;
            const maxImfs = allParams.hht.maxImfs ?? 6;
            const win = history.slice(-winDays);
            const { imfs, residue } = emdDecompose(
              win.map((x) => x.close),
              maxImfs,
            );
            const r2arr = (arr: number[]) =>
              arr.map((v) => Math.round(v * 100) / 100);
            return {
              params: allParams.hht,
              score: h.score,
              dominantPeriod: h.dominantPeriod,
              components: h.components,
              windowSeries: win.map((x) => ({
                date: x.date,
                close: x.close,
              })),
              imfs: imfs.map(r2arr),
              residue: r2arr(residue),
            };
          })(),
        });
      }
      if (trialsFresh && trials?.bbands) {
        const b = trials.bbands;
        await upsert({
          method: "bbands",
          probability: b.probability,
          direction: b.direction,
          basis: `布林帶（${b.period} 日、${b.mult}σ，母體標準差）：${last.date} 收盤 ${fmtNum(b.close, 2)}、上軌 ${fmtNum(b.upper, 2)}、中線 ${fmtNum(b.mid, 2)}、下軌 ${fmtNum(b.lower, 2)}、%B ${b.pctB.toFixed(2)}，${b.cross === "down" ? "收盤下穿下軌（前一日收盤仍在下軌之上）——超賣均值回歸，預期反彈" : b.cross === "up" ? "收盤上穿上軌（前一日收盤仍在上軌之下）——超買均值回歸，預期拉回" : "未穿越軌道，無訊號（持平）"}`,
          detail: JSON.stringify({
            period: b.period,
            mult: b.mult,
            close: b.close,
            mid: b.mid,
            upper: b.upper,
            lower: b.lower,
            pctB: b.pctB,
            cross: b.cross,
          }),
          snapshotPayload: {
            params: allParams.bbands,
            close: b.close,
            mid: b.mid,
            upper: b.upper,
            lower: b.lower,
            pctB: b.pctB,
            cross: b.cross,
            indexSeries: snapshotIndexSeries(history),
          },
        });
      }
      try {
        const lstm = await computeLstmForecast(
          ctx,
          history,
          allParams.lstm.windowDays ?? 30,
        );
        if (lstm) {
          await upsert({
            method: "lstm",
            probability: lstm.probability,
            direction: callOf(lstm.probability),
            basis: lstm.rationale,
            detail: lstm.detail,
            snapshotPayload: {
              params: { windowDays: allParams.lstm.windowDays ?? 30 },
              series: lstm.seriesRows,
              foreignTrustYi: lstm.chips.foreignTrustYi,
              marginDeltaLots: lstm.chips.marginDeltaLots,
              nightPct: lstm.chips.nightPct,
              intl: lstm.chips.intl,
              rationale: lstm.rationale,
            },
          });
        }
      } catch {
        // AI unavailable this run: tech/arima locks stand; the lstm
        // track simply has no row for this kind/date (shown as 待更新）.
      }

      ctx.invalidateQueries();
      const staleNote =
        trials != null && !trialsFresh
          ? `方法 3／四試算基準日 ${trials.asOf ?? "未取得"} 與最新收盤 ${last.date} 不一致，本次未鎖定（待更新）。`
          : "";
      return {
        ok: lockedMethods.length > 0,
        message:
          (lockedMethods.length > 0
            ? `已鎖定 ${targetDate}（${args.kind === "final" ? "定案" : "初估"}）：${lockedMethods.join("、")}；本次驗收 ${graded} 筆。`
            : "本次沒有任何方法成功鎖定（來源或 AI 暫時無回應）。") +
          staleNote,
        targetDate,
        graded,
        lockedMethods,
      };
    },
  }),

  getWeeklyExpectation: defineAction({
    description:
      "Returns 方法 6・週期望值預測 for the 成績 page: for each trailing window (the method's two window-length parameters, 60 sessions ≈ 3 months and 120 sessions ≈ 6 months by default) the mean weekly change of the TAIEX (TWSE FMTQIK history, 14 months) as the expected change for next week, the up/down/flat call under the method's flat-band parameter (±0.3% by default), a weekly backtest replaying the same rule over history (binary + three-way hit rates with the fixed-up and previous-week control groups), and every locked record in weekly_predictions (both windows, newest first) with grading outcomes. The two windows are computed and scored separately. Computed live and cached per latest session and parameter set; unavailable data returns null fields, never invented numbers.",
    request: z.object({}),
    response: weeklyExpectationResponse,
    async handler(ctx): Promise<z.infer<typeof weeklyExpectationResponse>> {
      const db = ctx.db<typeof schema>();
      const allParams = await loadMethodParams(ctx);
      let comp: WeeklyComputation = {
        asOf: null,
        targetWeekEnd: null,
        flatBand: allParams.weekly.flatBand ?? FLAT_BAND,
        windows: [],
      };
      let ok = true;
      let message = "週期望值試算完成";
      try {
        comp = await computeWeeklyExpectation(allParams.weekly);
        if (comp.windows.length === 0) {
          ok = false;
          message = "大盤歷史資料不足或來源暫時無回應，週期望值待更新。";
        }
      } catch (err) {
        ok = false;
        message = `週期望值試算失敗：${err instanceof Error ? err.message : String(err)}`;
      }
      const lockRows = await db
        .select()
        .from(schema.weeklyPredictions)
        .orderBy(desc(schema.weeklyPredictions.targetWeekEnd));
      const locks: z.infer<typeof weeklyLockOut>[] = lockRows.map((r) => ({
        id: r.id,
        targetWeekEnd: r.targetWeekEnd,
        windowDays: r.windowDays,
        expectedPct: r.expectedPct,
        direction: r.direction,
        basis: r.basis,
        actualChangePct: r.actualChangePct,
        outcome: r.outcome,
      }));
      return {
        ok,
        message,
        asOf: comp.asOf,
        targetWeekEnd: comp.targetWeekEnd,
        flatBand: comp.flatBand,
        windows: comp.windows,
        locks,
      };
    },
  }),

  getStockWeeklyExpectations: defineAction({
    description:
      "Returns 方法 6・週期望值預測 for individual stocks: for each requested code, the mean weekly change of that stock's own close history over the method-6 trailing windows (60 sessions ≈ 3 months and 120 sessions ≈ 6 months by default, from the method-6 parameters) as the expected change for next week, with the up/down/flat call under the same ±0.3% flat band. Listed Taiwan stocks use TWSE STOCK_DAY monthly reports (~7 months); the three OTC bond ETFs (00679B / 00687B / 00937B) use the shared 66-session full-market history, so their 120-session window is honestly null; US-listed symbols (alphabetic codes, e.g. NVDA) use Yahoo Finance 1y daily bars in USD. Read-only trial — no locks, no grading, no writes. A window with too few weekly changes returns null (the page shows 資料不足）. Computed live and cached 30 minutes per latest session, parameter set and code set.",
    request: z.object({ codes: z.array(z.string()).min(1).max(64) }),
    response: stockWeeklyExpectationsResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof stockWeeklyExpectationsResponse>> {
      const allParams = await loadMethodParams(ctx);
      const wp = allParams.weekly;
      const band = wp?.flatBand ?? FLAT_BAND;
      const windowDaysList = [...new Set([wp?.windowA ?? 60, wp?.windowB ?? 120])].sort(
        (a, b) => a - b,
      );
      const codes = [
        ...new Set(args.codes.map((c) => c.trim().toUpperCase()).filter(Boolean)),
      ];
      // Latest session date (only the month matters for the STOCK_DAY
      // fetch range; the market snapshot is the freshest cheap source).
      const market = await loadMarket(ctx).catch(() => null);
      const latestIso = market?.tradeDate ?? taipeiNowParts().today;
      const cacheKey = `${latestIso}|${paramsFingerprint(wp ?? {})}|${codes.join(",")}`;
      if (
        stockWeeklyCache &&
        stockWeeklyCache.key === cacheKey &&
        Date.now() - stockWeeklyCache.at < 30 * 60 * 1000
      ) {
        return stockWeeklyCache.value;
      }
      const toDays = (bars: Array<{ date: string; close: number }>): IndexDay[] =>
        bars
          .filter((b) => b.close > 0)
          .sort((a, b) => a.date.localeCompare(b.date))
          .map((b) => ({ date: b.date, close: b.close, changePct: 0, valueYi: null }));
      const windowsFor = (days: IndexDay[]) => {
        const weeks = buildWeeks(days);
        const lastIndex = days.length - 1;
        return windowDaysList.map((windowDays) => {
          const e = days.length > 0 ? weeklyExpectation(weeks, lastIndex, windowDays) : null;
          return {
            windowDays,
            label: weeklyWindowLabel(windowDays),
            weeksUsed: e?.weeksUsed ?? 0,
            expectedPct: e?.expectedPct ?? null,
            direction: e ? bandClass(e.expectedPct, band) : null,
          };
        });
      };
      // OTC bond ETFs: closes from the shared 66-session full-market
      // history (same source the focus page falls back to).
      const otcDays = new Map<string, IndexDay[]>();
      const otcCodes = codes.filter((c) => OTC_SYMBOLS.has(c));
      if (otcCodes.length > 0) {
        try {
          const sessions = await buildHistory(latestIso);
          const aligned = alignSeries(sessions);
          for (const code of otcCodes) {
            const entry = aligned.get(`otc:${code}`);
            const list: Array<{ date: string; close: number }> = [];
            entry?.pts.forEach((pt, i) => {
              const s = sessions[i];
              if (pt && s && pt.close > 0) list.push({ date: s.date, close: pt.close });
            });
            otcDays.set(code, toDays(list));
          }
        } catch {
          // leave empty -> windows come back null (資料不足)
        }
      }
      // Listed Taiwan stocks: STOCK_DAY bars in chunks of 6 (the 7
      // monthly reports per stock are already fetched in parallel
      // inside fetchListedFocusBars and cached 30 min per
      // symbol+month). Taiwan codes always start with a digit.
      const listedDays = new Map<string, IndexDay[]>();
      const listedCodes = codes.filter(
        (c) => !OTC_SYMBOLS.has(c) && /^[0-9]/.test(c),
      );
      for (let i = 0; i < listedCodes.length; i += 6) {
        const chunk = listedCodes.slice(i, i + 6);
        const settled = await Promise.all(
          chunk.map(async (code) => {
            try {
              const bars = await fetchListedFocusBars(code, latestIso);
              return {
                code,
                days: toDays(bars.map((b) => ({ date: b.date, close: b.close }))),
              };
            } catch {
              return { code, days: [] as IndexDay[] };
            }
          }),
        );
        for (const r of settled) listedDays.set(r.code, r.days);
      }
      // US-listed symbols (alphabetic codes): Yahoo Finance 1y daily
      // bars in USD, fetched in chunks of 4.
      const usDays = new Map<string, IndexDay[]>();
      const usCodes = codes.filter(
        (c) => !OTC_SYMBOLS.has(c) && !/^[0-9]/.test(c),
      );
      for (let i = 0; i < usCodes.length; i += 4) {
        const chunk = usCodes.slice(i, i + 4);
        const settled = await Promise.all(
          chunk.map(async (code) => {
            try {
              const bars = await yahooUsDailyCloses(code);
              return { code, days: toDays(bars) };
            } catch {
              return { code, days: [] as IndexDay[] };
            }
          }),
        );
        for (const r of settled) usDays.set(r.code, r.days);
      }
      const daysFor = (code: string): IndexDay[] => {
        if (OTC_SYMBOLS.has(code)) return otcDays.get(code) ?? [];
        if (!/^[0-9]/.test(code)) return usDays.get(code) ?? [];
        return listedDays.get(code) ?? [];
      };
      const stocks = codes.map((code) => ({
        code,
        windows: windowsFor(daysFor(code)),
      }));
      // asOf is the newest close date actually present across the
      // returned series (not just the snapshot's trade date).
      let newest = "";
      for (const code of codes) {
        const days = daysFor(code);
        const last = days.length > 0 ? (days[days.length - 1]?.date ?? "") : "";
        if (last > newest) newest = last;
      }
      const value: z.infer<typeof stockWeeklyExpectationsResponse> = {
        ok: true,
        message: "個股週期望值試算完成",
        asOf: newest || null,
        flatBand: band,
        stocks,
      };
      stockWeeklyCache = { key: cacheKey, at: Date.now(), value };
      return value;
    },
  }),

  lockWeeklyPrediction: defineAction({
    description:
      "Weekly lock for 方法 6・週期望值預測 (runs Fridays after the close): first grades every still-ungraded weekly_predictions row whose target week has ended — the week's actual change is its last session close vs the prior week's last session close from the TWSE FMTQIK history, graded with the shared ±0.3% band (right/wrong/unclear) — then locks next week's call for both windows (60 and 120 sessions) as rows keyed by the target week's Friday. Refuses to lock when the latest completed session's week has not ended yet (Taipei today before that week's Friday) or when the history is more than 14 calendar days stale. Idempotent per (targetWeekEnd, windowDays): re-running replaces that row. Never touches the five daily methods, their locks, or any other table.",
    request: z.object({}),
    response: lockWeeklyResponse,
    async handler(ctx): Promise<z.infer<typeof lockWeeklyResponse>> {
      const db = ctx.db<typeof schema>();
      const history = await fetchIndexHistory(14);
      const last = history[history.length - 1];
      if (!last || history.length < 130) {
        return {
          ok: false,
          message: "大盤歷史資料不足或來源暫時無回應，本次未鎖定。",
          targetWeekEnd: "",
          graded: 0,
          lockedWindows: [],
        };
      }
      const todayTaipei = taipeiNowParts().today;
      const staleHistory = historyFreshnessError(last.date, todayTaipei);
      if (staleHistory) {
        return {
          ok: false,
          message: staleHistory,
          targetWeekEnd: "",
          graded: 0,
          lockedWindows: [],
        };
      }
      const weeks = buildWeeks(history);
      const lastWeek = weeks[weeks.length - 1];
      if (!lastWeek) {
        return {
          ok: false,
          message: "大盤歷史資料不足，本次未鎖定。",
          targetWeekEnd: "",
          graded: 0,
          lockedWindows: [],
        };
      }
      const byFriday = new Map(weeks.map((w) => [w.friday, w]));
      const now = new Date();
      const allParams = await loadMethodParams(ctx);
      const weeklyBand = allParams.weekly.flatBand ?? FLAT_BAND;

      // 1) Grade ungraded locks whose target week has fully ended:
      // the target week's Friday must be on or before the latest
      // completed week's Friday, and its actual change must exist.
      // Grading uses the method's CURRENT flat-band parameter (the
      // same band the calls are made under; disclosed on the panel).
      let graded = 0;
      const pending = await db
        .select()
        .from(schema.weeklyPredictions)
        .where(isNull(schema.weeklyPredictions.outcome));
      for (const row of pending) {
        if (row.targetWeekEnd > lastWeek.friday) continue;
        const wk = byFriday.get(row.targetWeekEnd);
        if (!wk || wk.changePct == null) continue;
        const call =
          row.direction === "up" || row.direction === "down"
            ? row.direction
            : "flat";
        await db
          .update(schema.weeklyPredictions)
          .set({
            actualChangePct: wk.changePct,
            outcome: gradeOutcomeBand(call, wk.changePct, weeklyBand),
            updatedAt: now,
          })
          .where(eq(schema.weeklyPredictions.id, row.id));
        graded += 1;
      }

      // 2) Lock next week's call — only once the latest session's
      // week has ended (the Friday lock runs after Friday's close;
      // a mid-week run must not lock a half-finished week).
      if (todayTaipei < lastWeek.friday) {
        return {
          ok: true,
          message: `本週尚未結束（最新交易日 ${last.date}），不鎖定下週預測；本次驗收 ${graded} 筆。`,
          targetWeekEnd: "",
          graded,
          lockedWindows: [],
        };
      }
      const comp = await computeWeeklyExpectation(allParams.weekly).catch(
        () => null,
      );
      const targetWeekEnd = addDaysIso(lastWeek.friday, 7);
      if (!comp || comp.asOf !== last.date || comp.windows.length === 0) {
        return {
          ok: false,
          message: "週期望值試算未完成，本次未鎖定。",
          targetWeekEnd,
          graded,
          lockedWindows: [],
        };
      }
      const lockedWindows: number[] = [];
      for (const w of comp.windows) {
        if (w.expectedPct == null || w.direction == null) continue;
        const basis = `${w.label}（近 ${w.windowDays} 個交易日・${w.weeksUsed} 週）平均週漲幅 ${w.expectedPct >= 0 ? "+" : ""}${w.expectedPct.toFixed(2)}% → ${w.direction === "up" ? "偏漲" : w.direction === "down" ? "偏跌" : "持平"}（±${weeklyBand}% 持平帶）`;
        // Upsert on the (target_week_end, window_days) unique
        // index; the set excludes the grading fields
        // (actualChangePct / outcome) so a re-lock never erases a
        // graded week.
        await db
          .insert(schema.weeklyPredictions)
          .values({
            targetWeekEnd,
            windowDays: w.windowDays,
            expectedPct: w.expectedPct,
            direction: w.direction,
            basis,
          })
          .onConflictDoUpdate({
            target: [
              schema.weeklyPredictions.targetWeekEnd,
              schema.weeklyPredictions.windowDays,
            ],
            set: {
              expectedPct: w.expectedPct,
              direction: w.direction,
              basis,
              updatedAt: now,
            },
          });
        // Lock-time input snapshot: the week-end closes and weekly
        // changes inside this window — the exact series the mean
        // weekly change was averaged over.
        const endIndex = history.length - 1;
        const startIndex = endIndex - w.windowDays + 1;
        await savePredictionSnapshot(ctx, {
          method: "weekly",
          targetDate: targetWeekEnd,
          kind: "",
          windowDays: w.windowDays,
          asOf: last.date,
          probability: w.expectedPct,
          direction: w.direction,
          payload: {
            params: allParams.weekly,
            windowDays: w.windowDays,
            weeksUsed: w.weeksUsed,
            expectedPct: w.expectedPct,
            weeklySeries: weeks
              .filter(
                (wk) => wk.lastIndex >= startIndex && wk.lastIndex <= endIndex,
              )
              .map((wk) => ({
                friday: wk.friday,
                lastDate: wk.lastDate,
                close: wk.close,
                changePct: wk.changePct,
              })),
          },
        });
        lockedWindows.push(w.windowDays);
      }
      return {
        ok: lockedWindows.length > 0,
        message:
          lockedWindows.length > 0
            ? `已鎖定下週（目標週五 ${targetWeekEnd}）：${lockedWindows.map((d) => weeklyWindowLabel(d)).join("、")}窗口；本次驗收 ${graded} 筆。`
            : "本次沒有任何窗口成功鎖定（資料不足）。",
        targetWeekEnd,
        graded,
        lockedWindows,
      };
    },
  }),

  getPredictionSnapshots: defineAction({
    description:
      "Returns the lock-time input snapshots' summaries for the 成績 page's 快照 section: one row per stored snapshot (method, target date, lock kind, weekly window, input as-of date, the locked probability/direction and the payload's byte size), newest target first. Snapshots exist only for locks made since the snapshot feature landed — earlier locks keep their summary rows only and are never backfilled. Payloads are fetched one at a time via getPredictionSnapshot. Read-only.",
    request: z.object({
      method: z
        .enum(["gp", "mantra", "tech", "arima", "lstm", "hht", "weekly", "bbands"])
        .nullable()
        .optional(),
      limit: z.number().int().min(1).max(200).default(60),
    }),
    response: predictionSnapshotsResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof predictionSnapshotsResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.predictionSnapshots)
        .where(
          args.method
            ? eq(schema.predictionSnapshots.method, args.method)
            : undefined,
        )
        .orderBy(
          desc(schema.predictionSnapshots.targetDate),
          desc(schema.predictionSnapshots.id),
        )
        .limit(args.limit);
      return {
        ok: true,
        snapshots: rows.map((r) => ({
          id: r.id,
          method: r.method,
          targetDate: r.targetDate,
          kind: r.kind,
          windowDays: r.windowDays === -1 ? null : r.windowDays,
          asOf: r.asOf,
          probability: r.probability,
          direction: r.direction,
          payloadBytes: new TextEncoder().encode(r.payload).length,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  getPredictionSnapshot: defineAction({
    description:
      "Returns one lock-time input snapshot in full, including its JSON payload (the complete inputs stored at lock time: per-method series, votes, signals, exogenous values or IMF components, plus the parameters in force). Returns snapshot=null for an unknown id. Read-only.",
    request: z.object({ id: z.number().int().positive() }),
    response: predictionSnapshotDetailResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof predictionSnapshotDetailResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.predictionSnapshots)
        .where(eq(schema.predictionSnapshots.id, args.id))
        .limit(1);
      const r = rows[0];
      return {
        ok: true,
        snapshot: r
          ? {
              id: r.id,
              method: r.method,
              targetDate: r.targetDate,
              kind: r.kind,
              windowDays: r.windowDays === -1 ? null : r.windowDays,
              asOf: r.asOf,
              probability: r.probability,
              direction: r.direction,
              payload: r.payload,
              createdAt: r.createdAt.toISOString(),
            }
          : null,
      };
    },
  }),

  getMethodParams: defineAction({
    description:
      "Returns the 成績 page's parameter panels for all eight prediction methods: each method's parameter definitions (label, allowed range, step, default), its currently active values (stored in method_params, defaults when never changed), any pending optimizer proposal awaiting approval, the graded locked-days count behind the optimizer's 20-day guard, the latest optimizer run note, and the method's recent parameter-change log (manual edits, auto-applied optimizations, proposals, approvals, rejections). Read-only.",
    request: z.object({}),
    response: methodParamsResponse,
    async handler(ctx): Promise<z.infer<typeof methodParamsResponse>> {
      const db = ctx.db<typeof schema>();
      const all = await loadMethodParams(ctx);
      const locked = await countLockedDays(ctx);
      const rows = await db.select().from(schema.methodParams);
      const logRows = await db
        .select()
        .from(schema.methodParamLog)
        .orderBy(desc(schema.methodParamLog.id))
        .limit(120);
      const methods: z.infer<typeof methodParamsEntryOut>[] = METHOD_KEYS.map(
        (m) => {
          const def = METHOD_PARAM_DEFS[m];
          const row = rows.find((r) => r.method === m);
          const pendingRaw = row
            ? parseParamsJson(row.pendingParams)
            : null;
          const pending =
            row?.pendingParams && pendingRaw
              ? {
                  params: sanitizeMethodParams(m, pendingRaw),
                  note: row.pendingNote,
                  createdAt: row.pendingAt
                    ? row.pendingAt.toISOString()
                    : "",
                }
              : null;
          const log: z.infer<typeof methodParamLogOut>[] = logRows
            .filter((l) => l.method === m)
            .slice(0, 8)
            .map((l) => ({
              id: l.id,
              source: l.source,
              note: l.note,
              before: sanitizeMethodParams(m, parseParamsJson(l.before)),
              after: sanitizeMethodParams(m, parseParamsJson(l.after)),
              createdAt: l.createdAt.toISOString(),
            }));
          return {
            method: m,
            label: def.label,
            note: def.note,
            defs: def.defs,
            current: all[m],
            pending,
            lockedDays: locked[m],
            guardMet: locked[m] >= LOCKED_DAYS_GUARD,
            lastRunNote: row?.lastRunNote ?? "",
            lastRunAt: row?.lastRunAt
              ? row.lastRunAt.toISOString()
              : null,
            log,
          };
        },
      );
      return { ok: true, message: "參數已載入", methods };
    },
  }),

  updateMethodParams: defineAction({
    description:
      "Manually sets one prediction method's parameters from the 成績 page panel. Values are validated against the method's declared ranges and snapped to its steps server-side (the same sanitize the reader uses); unknown keys are dropped. Saving clears any pending optimizer proposal for that method (the manual values supersede it) and writes a 'manual' row to the parameter-change log. Only future trials, locks and backtest replays use the new values — stored prediction records and grades are never rewritten.",
    request: z.object({
      method: z.enum(["gp", "mantra", "tech", "arima", "lstm", "weekly", "hht", "bbands"]),
      params: z.record(z.string(), z.number()),
    }),
    response: methodParamWriteResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof methodParamWriteResponse>> {
      const method = args.method as MethodKey;
      const all = await loadMethodParams(ctx);
      const before = all[method];
      const next = sanitizeMethodParams(method, args.params);
      await patchMethodParamsRow(ctx, method, {
        params: JSON.stringify(next),
        pendingParams: null,
        pendingNote: "",
        pendingAt: null,
      });
      await logMethodParamChange(
        ctx,
        method,
        "manual",
        before,
        next,
        "成績頁手動調整參數",
      );
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `${METHOD_PARAM_DEFS[method].label}參數已儲存，之後的試算、鎖定與回測會改用新參數（既有紀錄不重算）。`,
      };
    },
  }),

  resolveMethodParamPending: defineAction({
    description:
      "Approves or rejects a pending optimizer proposal for one method. Approving writes the proposed parameters as the active set (logged as 'approve'); rejecting discards the proposal and keeps the current parameters (logged as 'reject'). Either way the pending proposal is cleared.",
    request: z.object({
      method: z.enum(["gp", "mantra", "tech", "arima", "lstm", "weekly", "hht", "bbands"]),
      approve: z.boolean(),
    }),
    response: methodParamWriteResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof methodParamWriteResponse>> {
      const method = args.method as MethodKey;
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.methodParams)
        .where(eq(schema.methodParams.method, method))
        .limit(1);
      const row = rows[0];
      const pendingRaw = row ? parseParamsJson(row.pendingParams) : null;
      if (!row?.pendingParams || !pendingRaw) {
        return { ok: false, message: "目前沒有待確認的自動調整提案。" };
      }
      const proposal = sanitizeMethodParams(method, pendingRaw);
      const all = await loadMethodParams(ctx);
      const before = all[method];
      if (args.approve) {
        await patchMethodParamsRow(ctx, method, {
          params: JSON.stringify(proposal),
          pendingParams: null,
          pendingNote: "",
          pendingAt: null,
        });
        await logMethodParamChange(
          ctx,
          method,
          "approve",
          before,
          proposal,
          row.pendingNote || "核准自動優化提案",
        );
        ctx.invalidateQueries();
        return {
          ok: true,
          message: `${METHOD_PARAM_DEFS[method].label}已套用待確認的參數調整。`,
        };
      }
      await patchMethodParamsRow(ctx, method, {
        pendingParams: null,
        pendingNote: "",
        pendingAt: null,
      });
      await logMethodParamChange(
        ctx,
        method,
        "reject",
        before,
        proposal,
        row.pendingNote || "駁回自動優化提案",
      );
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `${METHOD_PARAM_DEFS[method].label}的待確認提案已駁回，參數維持不變。`,
      };
    },
  }),

  runParamOptimization: defineAction({
    description:
      "Runs the parameter auto-optimizer for the eight prediction methods (also scheduled weekly). For each replayable method it grid-searches parameter combinations on historical replays, choosing on the first 60% of the window and requiring the winner to beat the CURRENT parameters on the remaining 40% (walk-forward validation against overfitting). Guards: a method with fewer than 20 graded locked trading days is never changed; a winning move that is large (any parameter travelling >= 25% of its range, or summed normalized distance >= 0.5) is stored as a pending proposal for the user to approve on the 成績 page, while a small validated move applies immediately — both are written to the parameter-change log with the walk-forward evidence. 方法 5 (LSTM / AI) cannot be replayed and is always reported as skipped (manual tuning only). Returns one status line per method; every run also refreshes each method's last-run note shown on its panel.",
    request: z.object({}),
    response: optimizeResponse,
    async handler(ctx): Promise<z.infer<typeof optimizeResponse>> {
      const all = await loadMethodParams(ctx);
      const locked = await countLockedDays(ctx);
      const now = new Date();
      const results: z.infer<typeof optimizeResultOut>[] = [];
      const fmtRate = (v: number | null) => (v == null ? "—" : `${v}%`);
      for (const method of METHOD_KEYS) {
        const label = METHOD_PARAM_DEFS[method].label;
        const current = all[method];
        let status: z.infer<typeof optimizeResultOut>["status"] = "nochange";
        let note = "";
        if (method === "lstm") {
          status = "skipped";
          note =
            "AI 序列預測無法回放歷史回測，自動優化不適用；參數僅支援手動調整。";
        } else if (locked[method] < LOCKED_DAYS_GUARD) {
          status = "insufficient";
          note = `鎖定資料 ${locked[method]}/${LOCKED_DAYS_GUARD} 個交易日，未達門檻，本次不調整參數（手動調整不受此限）。`;
        } else {
          let search: OptSearchResult | null = null;
          try {
            if (method === "gp") search = await searchGpParams(current);
            else if (method === "tech") search = await searchTechParams(current);
            else if (method === "arima") search = await searchArimaParams(current);
            else if (method === "weekly") search = await searchWeeklyParams(current);
            else if (method === "mantra") search = await searchMantraParams(current);
            else if (method === "hht") search = await searchHhtParams(current);
            else if (method === "bbands") search = await searchBbandsParams(current);
          } catch {
            search = null;
          }
          if (!search) {
            status = "nochange";
            note = "歷史資料不足或來源暫時無回應，本次未搜尋參數。";
          } else if (
            search.validCandRate == null ||
            search.validCurrRate == null ||
            search.validCandTotal < 10
          ) {
            status = "nochange";
            note = `walk-forward 驗證段的方向樣本不足（候補 ${search.validCandTotal} 筆），本次不調整。`;
          } else if (search.validCandRate <= search.validCurrRate) {
            status = "nochange";
            note = `walk-forward 驗證未通過：候補參數在驗證段二元命中率 ${fmtRate(search.validCandRate)}（${search.validCandTotal} 筆）未優於現行 ${fmtRate(search.validCurrRate)}（${search.validCurrTotal} 筆），維持現行參數（選參段候補 ${fmtRate(search.selectRate)}；${search.detail}）。`;
          } else {
            const evidence = `walk-forward 驗證通過：選參段候補二元命中率 ${fmtRate(search.selectRate)}；驗證段候補 ${fmtRate(search.validCandRate)}（${search.validCandTotal} 筆）優於現行 ${fmtRate(search.validCurrRate)}（${search.validCurrTotal} 筆）；${search.detail}。`;
            const move = paramMoveSize(method, current, search.candidate);
            const sameParams =
              paramsFingerprint(current) ===
              paramsFingerprint(search.candidate);
            if (sameParams) {
              status = "nochange";
              note = `現行參數已是回測最佳組合，無需調整（${evidence}）`;
            } else if (move.large) {
              status = "pending";
              note = `${evidence}變動幅度較大（正規化距離 ${move.total.toFixed(2)}），已列為待確認提案，未自動套用。`;
              await patchMethodParamsRow(ctx, method, {
                pendingParams: JSON.stringify(search.candidate),
                pendingNote: note,
                pendingAt: now,
              });
              await logMethodParamChange(
                ctx,
                method,
                "pending",
                current,
                search.candidate,
                note,
              );
            } else {
              status = "applied";
              note = `${evidence}變動幅度小，已自動套用並留紀錄。`;
              await patchMethodParamsRow(ctx, method, {
                params: JSON.stringify(search.candidate),
                pendingParams: null,
                pendingNote: "",
                pendingAt: null,
              });
              await logMethodParamChange(
                ctx,
                method,
                "auto",
                current,
                search.candidate,
                note,
              );
            }
          }
        }
        await patchMethodParamsRow(ctx, method, {
          lastRunNote: note,
          lastRunAt: now,
        });
        results.push({ method, status, note: `${label}：${note}` });
      }
      ctx.invalidateQueries();
      const changed = results.filter(
        (r) => r.status === "applied" || r.status === "pending",
      ).length;
      return {
        ok: true,
        message:
          changed > 0
            ? `自動優化完成：${changed} 種方法有參數調整（見各方法面板）。`
            : "自動優化完成：本次沒有參數被調整（原因見各方法面板的最新檢查結果）。",
        results,
      };
    },
  }),

  flagStaleMethodLocks: defineAction({
    description:
      "One-time data-quality repair for the 2026-12-01 preliminary incident: the tech and arima preliminary rows for target 2026-12-01 were locked from a TAIEX series truncated at 2026-10-30 (the November FMTQIK table failed inside the trials' parallel fetch) plus that date's international closes, while the same run's own history and the LSTM row were correct. This action flags exactly those rows — matched by date, kind and method, plus stored evidence of the stale input: the tech row's detail cites the 2026-10-30 international closes verbatim, and the arima row's implied base close (forecastClose / (1 + forecastChangePct)) sits ~10% above the actual 2026-11-30 close in index_history, which no fresh lock can do (a fresh ARIMAX forecast anchors on the latest close). Flagged rows get data_quality='stale_input' and an annotation appended to the basis; they keep their original probability / direction / detail verbatim, are never graded, never overwritten by a re-lock, and are excluded from every hit-rate tally on the 成績 page. Idempotent: rows already flagged (or no longer matching the evidence) are left untouched.",
    request: z.object({}),
    response: flagStaleResponse,
    async handler(ctx): Promise<z.infer<typeof flagStaleResponse>> {
      const db = ctx.db<typeof schema>();
      const candidates = await db
        .select()
        .from(schema.methodPredictions)
        .where(eq(schema.methodPredictions.date, "2026-12-01"));
      // The actual latest close before the target session, from the
      // durable index cache — the anchor every fresh lock must use.
      const anchorRows = await db
        .select()
        .from(schema.indexHistory)
        .where(eq(schema.indexHistory.date, "2026-11-30"));
      const anchorClose = anchorRows[0]?.close ?? null;
      const now = new Date();
      let flagged = 0;
      for (const row of candidates) {
        if (
          row.kind !== "preliminary" ||
          (row.method !== "tech" && row.method !== "arima") ||
          row.dataQuality != null ||
          row.outcome != null
        ) {
          continue;
        }
        let staleEvidence = row.detail.includes("2026-10-30");
        if (!staleEvidence && anchorClose != null) {
          try {
            const d = JSON.parse(row.detail) as {
              forecastClose?: number;
              forecastChangePct?: number;
            };
            if (
              typeof d.forecastClose === "number" &&
              typeof d.forecastChangePct === "number" &&
              d.forecastChangePct > -100
            ) {
              const impliedBase =
                d.forecastClose / (1 + d.forecastChangePct / 100);
              staleEvidence =
                Math.abs(impliedBase - anchorClose) / anchorClose > 0.02;
            }
          } catch {
            staleEvidence = false;
          }
        }
        if (!staleEvidence) continue;
        await db
          .update(schema.methodPredictions)
          .set({
            dataQuality: "stale_input",
            basis:
              row.basis +
              "【資料品質異常：本列鎖定時誤用截斷至 2026-10-30 的舊加權序列與當日國際收盤，已標註排除、不驗收、不計入命中率；原始紀錄保留】",
            updatedAt: now,
          })
          .where(eq(schema.methodPredictions.id, row.id));
        flagged += 1;
      }
      if (flagged > 0) ctx.invalidateQueries();
      return {
        ok: true,
        message:
          flagged > 0
            ? `已標註 ${flagged} 筆資料品質異常（2026-12-01 初估・方法 3／四）：不驗收、不計入命中率，原始紀錄保留。`
            : "沒有符合條件的未標註列（已標註或證據不符），未做任何變更。",
        flagged,
      };
    },
  }),

  getMantraBacktest: defineAction({
    description:
      "Returns the latest stored 方法 2 mantra historical backtest snapshot: the 8 mantras replayed over the TWSE TAIEX daily OHLC history (1999-01-05, the exchange's floor, to the latest completed session), with per-mantra appearances and right / wrong / unclear counts plus hit rate, the exact daily-OHLC approximation rule used per mantra, and the covered range / session count / month coverage. Returns snapshot=null until refreshMantraBacktest has run; never fabricates numbers.",
    request: z.object({}),
    response: mantraBacktestResponse,
    handler: async (
      ctx,
    ): Promise<z.infer<typeof mantraBacktestResponse>> =>
      loadMantraBacktest(ctx),
  }),

  refreshMantraBacktest: defineAction({
    description:
      "Recomputes the 方法 2 mantra historical backtest from scratch: fetches the TWSE 發行量加權股價指數歷史資料 monthly tables (daily index open/high/low/close) from 1999-01 through the current month, replays the 8 mantras' disclosed daily-OHLC approximation rules day by day (09:05 -> open, afternoon -> close move, 13:20 -> close, surges/plunges -> high/low; the big-move and sideways thresholds are the method's current parameters, ±1% / ±0.3% by default, and the parameters used are stored in the snapshot), and stores the aggregate counts as a new snapshot row read by getMantraBacktest. Takes a while (300+ monthly fetches); refuses to store anything when fewer than 100 sessions come back.",
    request: z.object({}),
    response: refreshMantraBacktestResponse,
    async handler(
      ctx,
    ): Promise<z.infer<typeof refreshMantraBacktestResponse>> {
      if (mantraBacktestInFlight) {
        return {
          ok: false,
          message: "回測計算已在進行中，請稍候再讀取結果。",
          fromDate: null,
          toDate: null,
          sessions: 0,
        };
      }
      mantraBacktestInFlight = true;
      try {
        const result = await computeAndStoreMantraBacktest(ctx);
        if (result.ok) ctx.invalidateQueries();
        return result;
      } finally {
        mantraBacktestInFlight = false;
      }
    },
  }),

  getFocus: defineAction({
    description:
      "Returns the 專注 (focus mode) page's saved state: the currently focused stock (one of the 32 watchlist symbols; defaults to 0050 before anything is saved) and its user-set target price, if any.",
    request: z.object({}),
    response: focusStateResponse,
    async handler(ctx): Promise<z.infer<typeof focusStateResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.focusState)
        .where(eq(schema.focusState.id, 1))
        .limit(1);
      const saved = rows[0]?.symbol;
      const symbol =
        saved && NAME_BY_SYMBOL.has(saved) ? saved : "0050";
      const t = await db
        .select()
        .from(schema.focusTargets)
        .where(eq(schema.focusTargets.symbol, symbol))
        .limit(1);
      return {
        ok: true,
        message: "專注設定已載入",
        symbol,
        targetPrice: t[0]?.targetPrice ?? null,
      };
    },
  }),

  setFocusSymbol: defineAction({
    description:
      "Saves which of the 32 watchlist stocks the 專注 (focus mode) page is focused on, so the choice persists across opens. Rejects symbols outside the 32-stock watchlist.",
    request: z.object({ symbol: z.string().min(1).max(10) }),
    response: focusStateResponse,
    async handler(ctx, args): Promise<z.infer<typeof focusStateResponse>> {
      if (!NAME_BY_SYMBOL.has(args.symbol)) {
        return {
          ok: false,
          message: "只能從 32 檔觀察名單中選擇專注標的。",
          symbol: args.symbol,
          targetPrice: null,
        };
      }
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const existing = await db
        .select()
        .from(schema.focusState)
        .where(eq(schema.focusState.id, 1))
        .limit(1);
      if (existing.length > 0) {
        await db
          .update(schema.focusState)
          .set({ symbol: args.symbol, updatedAt: now })
          .where(eq(schema.focusState.id, 1));
      } else {
        await db
          .insert(schema.focusState)
          .values({ id: 1, symbol: args.symbol, updatedAt: now });
      }
      const t = await db
        .select()
        .from(schema.focusTargets)
        .where(eq(schema.focusTargets.symbol, args.symbol))
        .limit(1);
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `專注標的已切換為 ${args.symbol}`,
        symbol: args.symbol,
        targetPrice: t[0]?.targetPrice ?? null,
      };
    },
  }),

  setFocusTarget: defineAction({
    description:
      "Sets (or clears, with targetPrice=null) the user-entered profit target price for one watchlist stock on the 專注 page. Stored per symbol in focus_targets; never seeded — a target exists only when the user saves one.",
    request: z.object({
      symbol: z.string().min(1).max(10),
      targetPrice: z.number().positive().max(1000000).nullable(),
    }),
    response: focusStateResponse,
    async handler(ctx, args): Promise<z.infer<typeof focusStateResponse>> {
      if (!NAME_BY_SYMBOL.has(args.symbol)) {
        return {
          ok: false,
          message: "只能為 32 檔觀察名單中的股票設定目標價。",
          symbol: args.symbol,
          targetPrice: null,
        };
      }
      const db = ctx.db<typeof schema>();
      if (args.targetPrice == null) {
        await db
          .delete(schema.focusTargets)
          .where(eq(schema.focusTargets.symbol, args.symbol));
      } else {
        const now = new Date();
        const existing = await db
          .select()
          .from(schema.focusTargets)
          .where(eq(schema.focusTargets.symbol, args.symbol))
          .limit(1);
        if (existing.length > 0) {
          await db
            .update(schema.focusTargets)
            .set({ targetPrice: args.targetPrice, updatedAt: now })
            .where(eq(schema.focusTargets.symbol, args.symbol));
        } else {
          await db.insert(schema.focusTargets).values({
            symbol: args.symbol,
            targetPrice: args.targetPrice,
            updatedAt: now,
          });
        }
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        message:
          args.targetPrice == null
            ? "目標價已清除"
            : `目標價已儲存：${args.targetPrice}`,
        symbol: args.symbol,
        targetPrice: args.targetPrice,
      };
    },
  }),

  getFocusDetail: defineAction({
    description:
      "Returns the 專注 (focus mode) deep view for one of the 32 watchlist stocks, all live: the latest MIS quote; daily bars (listed: TWSE STOCK_DAY OHLC + volume for ~14 months; the three OTC bond ETFs: closes from TPEx daily quotes, since TPEx has no working per-stock OHLC endpoint — flagged via ohlc=false), each bar carrying MA5/10/20/60 and the per-bar KD / RSI / MACD series for the chart's sub-panels; the latest KD / RSI / MACD / MA5 / MA20 / MA60 / Bollinger values with the same five indicator votes the method-3 model uses; institutional (foreign + trust) net buy/sell in lots for the last 8 sessions with buy/sell streaks (TWSE T86 / TPEx 3insti); the latest margin balance and its day change; the per-stock model's next-day up-probability (same disclosed model as the 排行 boards); the stock's recent MOPS major announcements; its calendar events (e.g. ex-dividend dates); the nearest support / resistance levels from 120-session swing clustering (scanSrVol over the stock's own completed bars, live quote as distance reference when present); and the user's saved target price for it. Read-only with respect to the simulation ledger, prediction locks, daily records and mantra stats.",
    request: z.object({ symbol: z.string().min(1).max(10) }),
    response: focusDetailResponse,
    async handler(ctx, args): Promise<FocusDetail> {
      if (!NAME_BY_SYMBOL.has(args.symbol)) {
        return {
          ok: false,
          message: "專注標的必須是 32 檔觀察名單之一。",
          symbol: args.symbol,
          name: args.symbol,
          market: "listed",
          isRealHolding: false,
          quote: null,
          bars: [],
          ohlc: false,
          historyNote: "",
          indicators: null,
          inst: null,
          margin: null,
          model: null,
          news: [],
          events: [],
          targetPrice: null,
          supportResistance: null,
        };
      }
      return loadFocusDetail(ctx, args.symbol);
    },
  }),

  getIndexChart: defineAction({
    description:
      "Returns the TAIEX daily bars for the Today page's broker-style 大盤走勢 chart: ~16 months of sessions with OHLC (TWSE MI_5MINS_HIST via the durable index_history cache), closes and listed-market trade value in NT$ 億 (TWSE FMTQIK — the volume panel plots 成交金額）, MA5/10/20/60 overlays and per-bar KD / RSI / MACD series from the same computeIndicatorSeries factory as method 3 and the focus page (KD's RSV uses the close-range approximation, disclosed on the page), plus today's in-progress session appended from the live MIS t00 quote when newer than the last completed session. The client slices 1M / 3M / 6M / 1Y ranges from the full series so the moving averages and indicators keep their warmup. Read-only apart from the index_history cache fill; unavailable sources return ok=false with no bars, never invented numbers.",
    request: z.object({}),
    response: indexChartResponse,
    async handler(ctx): Promise<IndexChartOut> {
      return loadIndexChart(ctx);
    },
  }),

  getDailyReports: defineAction({
    description:
      "Returns the AI 日報 (daily report) history and one full report: the list of stored report dates with their AI headlines (newest first, up to 60), plus the selected report (the requested date, or the latest report when no date is given) and that report date's AI inference-failure log (time + error per failed attempt, newest first). Each report was assembled live at generation time — market overview (TAIEX latest close, TX night session, TSMC futures day/night), the five prediction methods' calls for the report's target date with their lock status, the previous graded session's verification, sector-rotation highlights, AI-scored sentiment for the holdings' MOPS announcements, the latest mantra daily record, and the AI-written headline and market summary. Each report also carries an aiStatus: whether the latest generation's AI call succeeded, whether the displayed headline/summary were preserved from an earlier successful generation after a failed attempt, when the displayed summary was produced, and the most recent failure's time and error. Reports are stored snapshots of their generation moment; an empty list means no report has been generated yet.",
    request: z.object({
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    }),
    response: dailyReportsResponse,
    async handler(ctx, args): Promise<z.infer<typeof dailyReportsResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.dailyReports)
        .orderBy(desc(schema.dailyReports.date))
        .limit(60);
      const list = rows.map((r) => ({
        date: r.date,
        headline: r.headline,
        generatedAt: r.generatedAt.toISOString(),
      }));
      const picked = args.date
        ? (rows.find((r) => r.date === args.date) ??
          (
            await db
              .select()
              .from(schema.dailyReports)
              .where(eq(schema.dailyReports.date, args.date))
              .limit(1)
          )[0])
        : rows[0];
      const failureRows = picked
        ? await db
            .select()
            .from(schema.dailyReportAiFailures)
            .where(eq(schema.dailyReportAiFailures.reportDate, picked.date))
            .orderBy(desc(schema.dailyReportAiFailures.attemptedAt))
            .limit(20)
        : [];
      return {
        ok: true,
        message:
          rows.length > 0 ? `共有 ${rows.length} 份日報` : "尚無日報",
        reports: list,
        selected: picked ? toDailyReportOut(picked) : null,
        failures: failureRows.map((f) => ({
          at: f.attemptedAt.toISOString(),
          error: f.error,
        })),
      };
    },
  }),

  generateDailyReport: defineAction({
    description:
      "Generates (or regenerates) the AI 日報 for the current target session and stores it in daily_reports, replacing any existing report for the same date. Assembles everything live: TAIEX latest close from the TWSE FMTQIK history, TX night session and TSMC futures (CDF) day/night from the TAIFEX daily futures report, the five prediction methods' locked calls for the target date (final locks preferred — this is why the daily cron runs at 07:45, after the 07:30 final locks — with preliminary locks or live trials labeled as such), the most recent graded verification across the gp and method tracks, sector-rotation highlights, the holdings' latest MOPS announcements with AI sentiment scores, the latest mantra daily record, and an AI-written headline + market summary via ctx.inference. If the AI call fails (or returns an empty summary) the data sections are still stored with aiOk=false, but a same-day row that already holds a successful AI headline/summary keeps that headline, summary and news scores (marked preserved in the payload's aiStatus) instead of being overwritten with empty text, and the failed attempt is appended to the daily_report_ai_failures log with its time and error. Never touches the simulation ledger, prediction locks, daily records or mantra stats.",
    request: z.object({}),
    response: generateReportResponse,
    async handler(ctx): Promise<z.infer<typeof generateReportResponse>> {
      if (reportInFlight) {
        return {
          ok: false,
          message: "日報正在產生中，請稍候再重新整理。",
          date: "",
          generatedAt: null,
        };
      }
      reportInFlight = true;
      try {
        const result = await buildDailyReport(ctx);
        ctx.invalidateQueries();
        return {
          ok: true,
          message: `日報已產生：${result.date}`,
          date: result.date,
          generatedAt: result.generatedAt.toISOString(),
        };
      } catch (err) {
        return {
          ok: false,
          message: `日報產生失敗：${err instanceof Error ? err.message : String(err)}`,
          date: "",
          generatedAt: null,
        };
      } finally {
        reportInFlight = false;
      }
    },
  }),

  getTradingRules: defineAction({
    description:
      "Returns the Taiwan market-rules layer for the strategy page: the official tick-size tables (TWSE Operating Rules Article 62 for stocks — six bands, NT$1,000+ at NT$5 until the amended NT$1 band takes effect 2027-07-05 — and the TWSE trading-system guide's two bands for ETFs / beneficiary certificates), the ±10% daily price limit, the 1,000-share lot size, a trading-calendar summary built from the index_history table's actual sessions (1999 onward: first / last session, total session count, the previous session and the next session after it, computed with the engine's calendar helpers), a live tick-legality check on 006208's latest cached close, and the requested symbol's corporate-action list (splits + cash dividends from the corporate_actions table, synced from the user-confirmed 00662 1-for-5 split and the calendar's ex-dividend records; the proposed 006208 1-for-7 split is excluded because it is not yet effective). Read-only apart from the idempotent corporate-action sync; paper research only, no trading advice.",
    request: z.object({
      symbol: z.string().min(1).max(10).optional(),
    }),
    response: z.object({
      tickStock: z.array(
        z.object({ label: z.string(), tick: z.number() }),
      ),
      tickEtf: z.array(z.object({ label: z.string(), tick: z.number() })),
      priceLimitPct: z.number(),
      lotSize: z.number(),
      calendar: z
        .object({
          firstDate: z.string(),
          lastDate: z.string(),
          totalSessions: z.number(),
          prevDate: z.string().nullable(),
          nextAfterPrev: z.string().nullable(),
          lastIsTradingDay: z.boolean(),
        })
        .nullable(),
      tickCheck: z
        .object({
          symbol: z.string(),
          name: z.string(),
          price: z.number(),
          tradeDate: z.string(),
          kind: z.string(),
          tick: z.number(),
          valid: z.boolean(),
        })
        .nullable(),
      symbol: z.string(),
      symbolName: z.string(),
      actions: z.array(
        z.object({
          date: z.string(),
          kind: z.string(),
          label: z.string(),
          detail: z.string(),
          source: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await ensureCorporateActions(ctx);
      const symbol = args.symbol ?? "00662";
      const db = ctx.db<typeof schema>();
      const calRows = await db
        .select({ date: schema.indexHistory.date })
        .from(schema.indexHistory)
        .orderBy(asc(schema.indexHistory.date));
      const calendar = calRows.map((r) => r.date);
      const lastDate = calendar[calendar.length - 1] ?? null;
      const prevDate = lastDate ? prevTradingDay(calendar, lastDate) : null;
      const calendarOut =
        lastDate != null
          ? {
              firstDate: calendar[0] ?? lastDate,
              lastDate,
              totalSessions: countTradingDays(
                calendar,
                calendar[0] ?? lastDate,
                lastDate,
              ),
              prevDate,
              nextAfterPrev: prevDate
                ? nextTradingDay(calendar, prevDate)
                : null,
              lastIsTradingDay: isTradingDay(calendar, lastDate),
            }
          : null;
      const quotes = await latestQuoteBySymbol(ctx);
      const q = quotes.get("006208");
      const qLatest = q?.latest ?? null;
      const tickCheck =
        q != null && qLatest != null && qLatest > 0
          ? {
              symbol: "006208",
              name: NAME_BY_SYMBOL.get("006208") ?? "006208",
              price: qLatest,
              tradeDate: q.tradeDate,
              kind: "etf",
              tick: tickSizeFor(qLatest, "etf"),
              valid: isValidTickPrice(qLatest, "etf"),
            }
          : null;
      const actions =
        symbol === "t00" ? [] : await getCorporateActions(ctx, symbol);
      return {
        tickStock: TICK_TABLE_STOCK.map((b) => ({
          label: b.label,
          tick: b.tick,
        })),
        tickEtf: TICK_TABLE_ETF.map((b) => ({ label: b.label, tick: b.tick })),
        priceLimitPct: 10,
        lotSize: 1000,
        calendar: calendarOut,
        tickCheck,
        symbol,
        symbolName:
          symbol === "t00"
            ? "加權指數"
            : (NAME_BY_SYMBOL.get(symbol) ?? symbol),
        actions: actions.map(corpActionOut),
      };
    },
  }),

  runStrategyBacktest: defineAction({
    description:
      "Runs one strategy-library template （雙均線交叉 / RSI 超買超賣 / MACD 趨勢 / 布林通道策略（方法8・布林帶均值回歸） / 買進持有 / 定期定額 / 動能 / 均值回歸 / ETF 輪動 / 再平衡 / 股息再投入 / 大盤預測模型（技術子模型）, with the stop-loss/take-profit exit overlay attachable to any signal strategy) over one symbol — the TAIEX index (symbol t00, full history from 1999) or one of the 32 watchlist stocks; the two portfolio strategies run over a basket instead (rotation default 0050/0056/00878/00919/006208, rebalance default 0050 60% / 00679B 40%) — through the vectorbt-style core engine (server/src/engine.ts): indicator-factory columns, crossed_above/crossed_below signal columns, portfolio simulation (long-only all-in/all-out from signals, whole 1,000-share lots for stocks, fractional units for the index, signals computed on the close and executed at the next session's open, fee rate default 0; DCA and dividend reinvestment buy fractional odd lots on their schedules; stops execute intraday at the stop/take price), and portfolio.stats()-equivalent performance metrics against the buy-and-hold benchmark on the same symbol, period and starting cash (for portfolios: the same basket bought and held). Dividend reinvestment uses only the calendar's own ex-dividend records and reports their coverage honestly. Returns the window's price series, indicator overlays, trades, both equity curves and both stat blocks. Layer 4: the run's executions are also recorded into the strategy order book and its end positions replace the strategy's rows in strategy_positions (paper records only; the response figures are computed exactly as before, and it never touches the mantra ledger, prediction locks, daily records or schedules). Paper simulation only — no trading advice. Also returns the FinRL-style multi-objective reward breakdown for the run (annualized return − drawdown/volatility/turnover penalties − real-mode cost ratio + dividend cash-flow bonus, with adjustable weights; an evaluation score only — no existing figure changes).",
    request: z.object({
      symbol: z.string().min(1).max(10),
      strategy: strategyEnum,
      ...flatParamsArg,
      ...strategyConfigArg,
      ...rewardWeightsArg,
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      initCash: z.number().min(1000).max(1000000000000).optional(),
      feePct: z.number().min(0).max(1).optional(),
    }),
    response: strategyBacktestResponse,
    async handler(ctx, args): Promise<StrategyBacktestOut> {
      const strategy = args.strategy as StrategyId;
      const params: StrategyParams = paramsFromFlatArgs(args);
      const config = configFromArgs(args);
      const initCash = args.initCash ?? 1000000;
      const feeRate = (args.feePct ?? 0) / 100;
      const paramsUsed = paramLabelsFor(strategy, config.stopEnabled).map(
        (p) => ({
          key: p.key,
          label: p.label,
          value: params[p.key],
        }),
      );
      const fail = (message: string): StrategyBacktestOut => ({
        ok: false,
        message,
        symbol: args.symbol,
        name:
          args.symbol === "t00"
            ? "加權指數"
            : (NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol),
        isIndex: args.symbol === "t00",
        strategy,
        strategyLabel: STRATEGY_LABELS[strategy],
        paramsUsed,
        historyNote: "",
        dataFrom: null,
        dataTo: null,
        runFrom: null,
        runTo: null,
        sessions: 0,
        dates: [],
        opens: [],
        highs: [],
        lows: [],
        closes: [],
        overlays: [],
        equity: [],
        benchmarkEquity: [],
        drawdown: [],
        drawdownEvents: [],
        drawdownSummary: null,
        trades: [],
        portfolioTrades: [],
        dividendEvents: [],
        dividendCoverage: null,
        totalInvested: null,
        investedReturnPct: null,
        corporateActions: [],
        priceAdjusted: false,
        oddLotAllowed: config.allowOddLot,
        realMode: config.realMode,
        orders: [],
        costs: null,
        blockedSignals: [],
        stats: null,
        benchmarkStats: null,
        reward: null,
      });

      if (args.from > args.to) {
        return fail("起始日期不可晚於結束日期。");
      }
      await ensureCorporateActions(ctx);

      // --- Portfolio strategies (ETF rotation / rebalancing): the
      // symbol argument is replaced by the basket configuration. ---
      if (MULTI_STRATEGIES.has(strategy)) {
        const basketSymbols =
          strategy === "rotation"
            ? [...new Set(config.basket)]
            : [...new Set(config.weights.map((w) => w.symbol))];
        for (const s of basketSymbols) {
          if (!NAME_BY_SYMBOL.has(s)) {
            return fail(
              `組合標的「${s}」不在 32 檔觀察名單內，請重新勾選成分標的。`,
            );
          }
        }
        if (basketSymbols.length < 2) {
          return fail("組合策略至少需要 2 檔成分標的。");
        }
        let basket: BasketLoad;
        try {
          basket = await loadBasket(
            ctx,
            basketSymbols,
            args.from,
            args.to,
            config.useAdjusted ? "full" : "none",
          );
        } catch {
          return fail("歷史資料暫時無法取得，請稍後再試。");
        }
        const axis = basket.axis;
        if (axis.length < 20) {
          return {
            ...fail(
              `區間內僅 ${axis.length} 個交易日，不足以計算績效（至少需要 20 個交易日）。成分標的的資料範圍為 ${basket.dataFrom ?? "—"} 至 ${basket.dataTo ?? "—"}。`,
            ),
            dataFrom: basket.dataFrom,
            dataTo: basket.dataTo,
          };
        }
        const opts = {
          initCash,
          lotSize: 1000,
          feeRate,
          realMode: realModeOf(config),
        };
        const { stats, sim } = runMultiWindow({
          basket,
          axisDates: axis,
          strategy,
          params,
          config,
          opts,
        });
        const bench = simulateBasketBuyHold(
          basket.series,
          axis,
          strategy === "rotation" ? null : weightsMapOf(config.weights),
          opts,
        );
        const benchStats = computeStats({
          dates: axis,
          equity: bench.equity,
          initCash,
          closedTrades: [],
          benchmarkEquity: bench.equity,
        });
        const dd = computeDrawdowns({ dates: axis, equity: sim.equity, initCash });
        // Price series for the chart: an equal-weight price index of
        // the basket members (each member's close rebased to 100 at
        // its first axis session, then averaged) — a real computed
        // series from the members' closes, labeled as such.
        const alignedCloses = basket.series.map((s) => {
          const byDate = new Map(s.bars.dates.map((d, i) => [d, s.bars.close[i] ?? NaN]));
          let first = NaN;
          const col = axis.map((d) => {
            const c = byDate.get(d);
            if (c != null && Number.isFinite(c)) {
              if (!Number.isFinite(first)) first = c;
              return first > 0 ? (c / first) * 100 : NaN;
            }
            return NaN;
          });
          // Forward-fill gaps so the average is defined every session.
          let last = NaN;
          return col.map((v) => {
            if (Number.isFinite(v)) last = v;
            return last;
          });
        });
        const basketIndex = axis.map((_, j) => {
          const vals = alignedCloses
            .map((c) => c[j] ?? NaN)
            .filter((v) => Number.isFinite(v));
          return vals.length > 0
            ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) /
                100
            : 0;
        });
        const colE = (arr: Float64Array): number[] =>
          Array.from(arr, (v) => Math.round(v * 100) / 100);
        const basketName =
          strategy === "rotation"
            ? `ETF 輪動組合（${basketSymbols.join("、")}）`
            : `再平衡組合（${config.weights.map((w) => `${w.symbol} ${w.weightPct}%`).join("、")}）`;
        // Layer 4: record this run's orders + end positions.
        await recordStrategyRun(ctx, {
          strategy,
          source: "single",
          runSymbol: "basket",
          runFrom: axis[0] ?? null,
          runTo: axis[axis.length - 1] ?? null,
          paramsNote: paramsUsed
            .map((p) => `${p.label} ${p.value}`)
            .join("、"),
          orders: config.realMode
            ? ordersFromRealOrders(sim.orders, "basket")
            : ordersFromLegs(sim.legs, feeRate),
        });
        // Reward layer: score this basket run from its own legs /
        // order log plus each member's calendar dividend records.
        const basketRecords = new Map<string, DividendRecord[]>();
        for (const s of basketSymbols) {
          const cov = await loadDividendRecords(ctx, s);
          if (cov.records.length > 0) basketRecords.set(s, cov.records);
        }
        const basketReward = rewardForRun({
          stats,
          equity: sim.equity,
          initCash,
          realMode: config.realMode,
          costs: sim.costs,
          fills: rewardFillsFromMulti(sim),
          recordsBySymbol: basketRecords,
          from: axis[0] ?? "",
          to: axis[axis.length - 1] ?? "",
          weights: rewardWeightsFromArgs(args),
        });
        return {
          ok: true,
          message: "",
          symbol: "basket",
          name: basketName,
          isIndex: false,
          strategy,
          strategyLabel: STRATEGY_LABELS[strategy],
          paramsUsed,
          historyNote:
            "組合標的逐日 OHLC：上市個股為證交所 STOCK_DAY 月報（近 7 個月）、櫃買債券 ETF 為櫃買中心每日收盤行情（近 66 個交易日），各標的以其實際資料範圍對齊",
          dataFrom: basket.dataFrom,
          dataTo: basket.dataTo,
          runFrom: axis[0] ?? null,
          runTo: axis[axis.length - 1] ?? null,
          sessions: axis.length,
          dates: axis,
          opens: basketIndex,
          highs: basketIndex,
          lows: basketIndex,
          closes: basketIndex,
          overlays: [],
          equity: colE(sim.equity),
          benchmarkEquity: colE(bench.equity),
          drawdown: colE(dd.series),
          drawdownEvents: ddTopEvents(dd.events),
          drawdownSummary: {
            maxDrawdownPct: r2num(dd.maxDrawdownPct),
            longestUnderwaterDays: dd.longestUnderwaterDays,
            underwaterPct: r2num(dd.underwaterPct),
            eventCount: dd.events.length,
          },
          trades: sim.trades.map((t) => ({
            entryIndex: t.entryIndex,
            entryDate: t.entryDate,
            entryPrice: Math.round(t.entryPrice * 100) / 100,
            exitIndex: t.exitIndex,
            exitDate: t.exitDate,
            exitPrice:
              t.exitPrice == null
                ? null
                : Math.round(t.exitPrice * 100) / 100,
            shares: Math.round(t.shares * 10000) / 10000,
            pnl: t.pnl == null ? null : Math.round(t.pnl * 100) / 100,
            returnPct:
              t.returnPct == null
                ? null
                : Math.round(t.returnPct * 100) / 100,
            open: t.open,
            symbol: t.symbol ?? null,
            exitReason: t.exitReason ?? null,
          })),
          portfolioTrades: sim.legs.map((l) => ({
            date: l.date,
            symbol: l.symbol,
            name: basket.names.get(l.symbol) ?? l.symbol,
            side: l.side,
            shares: Math.round(l.shares * 10000) / 10000,
            price: Math.round(l.price * 100) / 100,
            amount: Math.round(l.amount * 100) / 100,
            reason: l.reason,
          })),
          dividendEvents: [],
          dividendCoverage: null,
          totalInvested: null,
          investedReturnPct: null,
          corporateActions: [],
          priceAdjusted: config.useAdjusted,
          oddLotAllowed: config.allowOddLot,
          realMode: config.realMode,
          orders: sim.orders.map(orderToOut),
          costs: costsToOut(sim.costs),
          blockedSignals: [],
          stats: statsToOut(stats),
          benchmarkStats: statsToOut(benchStats),
          reward: rewardToOut(basketReward),
        };
      }

      if (args.symbol !== "t00" && !NAME_BY_SYMBOL.has(args.symbol)) {
        return fail("不支援的標的代號，請選擇加權指數或 32 檔觀察名單。");
      }

      let loaded: StrategyBarsResult;
      try {
        loaded = await loadStrategyBars(
          ctx,
          args.symbol,
          args.from,
          args.to,
          !config.useAdjusted
            ? "none"
            : strategy === "dividend"
              ? "splitOnly"
              : "full",
        );
      } catch {
        return fail("歷史資料暫時無法取得，請稍後再試。");
      }
      const allRows = loaded.rows;
      const dataFrom = allRows[0]?.date ?? null;
      const dataTo = allRows[allRows.length - 1]?.date ?? null;

      // Run window: first bar on/after `from` through last bar
      // on/before `to`. Indicators are computed over every bar up to
      // the window's end (warmup included), signals are sliced to
      // the window, and the portfolio starts flat at the window open.
      let runStart = -1;
      let runEnd = -1;
      allRows.forEach((r, i) => {
        if (runStart < 0 && r.date >= args.from) runStart = i;
        if (r.date <= args.to) runEnd = i;
      });
      if (runStart < 0 || runEnd < runStart) {
        return {
          ...fail(
            `所選區間（${args.from} 至 ${args.to}）沒有可用交易日資料；此標的的資料範圍為 ${dataFrom ?? "—"} 至 ${dataTo ?? "—"}。`,
          ),
          historyNote: loaded.historyNote,
          dataFrom,
          dataTo,
        };
      }
      const sessions = runEnd - runStart + 1;
      if (sessions < 20) {
        return {
          ...fail(
            `區間內僅 ${sessions} 個交易日，不足以計算指標與績效（至少需要 20 個交易日）。`,
          ),
          historyNote: loaded.historyNote,
          dataFrom,
          dataTo,
        };
      }

      const uptoRows = allRows.slice(0, runEnd + 1);
      const uptoBars: Bars = barsFromRows(uptoRows);
      const winRows = allRows.slice(runStart, runEnd + 1);
      const winBars: Bars = barsFromRows(winRows);
      const seriesKey = `${args.symbol}|${uptoRows[0]?.date ?? ""}|${uptoRows[uptoRows.length - 1]?.date ?? ""}|${uptoRows.length}`;
      const opts = {
        initCash,
        lotSize: loaded.isIndex ? 0 : 1000,
        feeRate,
        allowOddLot: config.allowOddLot,
        tickKind: tickKindOf(args.symbol),
        realMode: realModeOf(config),
      };
      const bench = simulateBuyHold(winBars, opts);

      // Dividend reinvestment is enabled only for symbols that have
      // dividend records in the calendar; the coverage is reported
      // with the result either way.
      let dividendCoverage: StrategyBacktestOut["dividendCoverage"] = null;
      let divSim: ReturnType<typeof simulateDividendReinvest> | null = null;
      if (strategy === "dividend") {
        const coverage = await loadDividendRecords(ctx, args.symbol);
        const winFrom = winBars.dates[0] ?? "";
        const winTo = winBars.dates[winBars.dates.length - 1] ?? "";
        const inWindow = coverage.records.filter(
          (r) => r.date >= winFrom && r.date <= winTo,
        );
        if (coverage.records.length === 0) {
          return {
            ...fail(
              `${loaded.name}（${args.symbol}）在行事曆中沒有任何附金額的除息紀錄，股息再投入不適用。行事曆的配息資料涵蓋使用者確認的除息紀錄與證交所／櫃買中心除權除息預告表，涵蓋期間以外的配息不在資料內，本策略不會以推測金額計算。`,
            ),
            historyNote: loaded.historyNote,
            dataFrom,
            dataTo,
            dividendCoverage: {
              recordsTotal: 0,
              recordsInWindow: 0,
              coverageFrom: null,
              coverageTo: null,
              totalDividends: 0,
              note: "行事曆中查無此標的的除息紀錄（附金額者）。",
            },
          };
        }
        divSim = simulateDividendReinvest(winBars, inWindow, opts);
        dividendCoverage = {
          recordsTotal: coverage.records.length,
          recordsInWindow: inWindow.length,
          coverageFrom: coverage.from,
          coverageTo: coverage.to,
          totalDividends: Math.round(divSim.totalDividends * 100) / 100,
          note:
            inWindow.length === 0
              ? `行事曆共有 ${coverage.records.length} 筆此標的的除息紀錄（${coverage.from} 至 ${coverage.to}），但都不在本次回測區間內，本次結果與買進持有相同。行事曆涵蓋期間以外的歷史配息不在資料內，未納入計算。`
              : `配息資料來源：行事曆除息事件（使用者確認紀錄＋證交所／櫃買中心除權除息預告表），涵蓋 ${coverage.from} 至 ${coverage.to} 共 ${coverage.records.length} 筆；本次區間內 ${inWindow.length} 筆。涵蓋期間以外的歷史配息不在資料內，未納入計算，數字不是完整的歷史總報酬。`,
        };
      }

      let dcaSim: ReturnType<typeof simulateDca> | null = null;
      const signals = SIGNAL_STRATEGIES.has(strategy)
        ? buildStrategySignals(
            indicatorFactory,
            seriesKey,
            uptoBars,
            strategy,
            params,
          )
        : { entries: new Uint8Array(0), exits: new Uint8Array(0), overlays: [] };
      let sim: SimResult;
      if (strategy === "buyhold") {
        sim = bench;
      } else if (strategy === "dca") {
        dcaSim = simulateDca(winBars, {
          ...opts,
          amount: params.dcaAmount,
          freq: config.dcaFreq,
        });
        sim = dcaSim;
      } else if (strategy === "dividend" && divSim) {
        sim = divSim;
      } else {
        const simOpts: SimOptions = {
          ...opts,
          firstPrevClose:
            runStart > 0 ? (allRows[runStart - 1]?.close ?? undefined) : undefined,
          ...(config.stopEnabled
            ? {
                stopLossPct: params.stopLossPct,
                takeProfitPct: params.takeProfitPct,
              }
            : {}),
        };
        sim = simulateFromSignals(
          winBars,
          signals.entries.slice(runStart),
          signals.exits.slice(runStart),
          simOpts,
        );
      }
      const closedTrades = sim.trades.filter((t) => !t.open);
      const stats = computeStats({
        dates: winBars.dates,
        equity: sim.equity,
        initCash,
        closedTrades,
        benchmarkEquity: bench.equity,
      });
      // Benchmark trade statistics treat the holding as liquidated
      // at the final close (that is what its end value means).
      const benchTrade: SimTrade | null =
        bench.trades[0] != null
          ? {
              ...bench.trades[0],
              exitIndex: winBars.dates.length - 1,
              exitDate: winBars.dates[winBars.dates.length - 1] ?? "",
              exitPrice: winBars.close[winBars.close.length - 1] ?? 0,
              open: false,
            }
          : null;
      const benchStats = computeStats({
        dates: winBars.dates,
        equity: bench.equity,
        initCash,
        closedTrades: benchTrade ? [benchTrade] : [],
      });
      const dd = computeDrawdowns({
        dates: winBars.dates,
        equity: sim.equity,
        initCash,
      });

      const col = (arr: Float64Array): number[] =>
        Array.from(arr, (v) => Math.round(v * 100) / 100);
      const colNullable = (arr: Float64Array): Array<number | null> =>
        Array.from(arr, (v) =>
          Number.isFinite(v) ? Math.round(v * 100) / 100 : null,
        );
      const corpActions = loaded.isIndex
        ? []
        : await getCorporateActions(ctx, args.symbol);

      // Layer 4: record this run's orders + end positions.
      await recordStrategyRun(ctx, {
        strategy,
        source: "single",
        runSymbol: args.symbol,
        runFrom: winBars.dates[0] ?? null,
        runTo: winBars.dates[winBars.dates.length - 1] ?? null,
        paramsNote: paramsUsed.map((p) => `${p.label} ${p.value}`).join("、"),
        orders: config.realMode
          ? ordersFromRealOrders(sim.orders, args.symbol)
          : ordersFromTrades({
              trades: sim.trades,
              blocked: sim.blocked,
              feeRate,
              dates: winBars.dates,
              defaultSymbol: args.symbol,
              scheduled:
                strategy === "buyhold" ||
                strategy === "dca" ||
                strategy === "dividend",
            }),
      });

      // Reward layer: score this run from its own trades / order
      // log plus the calendar's dividend records for the symbol
      // (the index has none — its cash-flow term is 0). For the
      // dividend-reinvestment strategy the simulation's own
      // credited total is authoritative.
      const rewardRecords = new Map<string, DividendRecord[]>();
      if (!loaded.isIndex && strategy !== "dividend") {
        const cov = await loadDividendRecords(ctx, args.symbol);
        if (cov.records.length > 0) {
          rewardRecords.set(args.symbol, cov.records);
        }
      }
      const runReward = rewardForRun({
        stats,
        equity: sim.equity,
        initCash,
        realMode: config.realMode,
        costs: sim.costs,
        fills: rewardFillsFromSim(sim, args.symbol),
        recordsBySymbol: rewardRecords,
        from: winBars.dates[0] ?? "",
        to: winBars.dates[winBars.dates.length - 1] ?? "",
        weights: rewardWeightsFromArgs(args),
        simTotalDividends: divSim ? divSim.totalDividends : null,
      });

      return {
        ok: true,
        message: "",
        symbol: args.symbol,
        name: loaded.name,
        isIndex: loaded.isIndex,
        strategy,
        strategyLabel: STRATEGY_LABELS[strategy],
        paramsUsed,
        historyNote: loaded.historyNote,
        dataFrom,
        dataTo,
        runFrom: winBars.dates[0] ?? null,
        runTo: winBars.dates[winBars.dates.length - 1] ?? null,
        sessions,
        dates: winBars.dates,
        opens: col(winBars.open),
        highs: col(winBars.high),
        lows: col(winBars.low),
        closes: col(winBars.close),
        overlays: signals.overlays.map((o) => ({
          key: o.key,
          label: o.label,
          panel: o.panel,
          values: colNullable(o.values.slice(runStart)),
        })),
        equity: col(sim.equity),
        benchmarkEquity: col(bench.equity),
        drawdown: col(dd.series),
        drawdownEvents: ddTopEvents(dd.events),
        drawdownSummary: {
          maxDrawdownPct: r2num(dd.maxDrawdownPct),
          longestUnderwaterDays: dd.longestUnderwaterDays,
          underwaterPct: r2num(dd.underwaterPct),
          eventCount: dd.events.length,
        },
        trades: sim.trades.map((t) => ({
          entryIndex: t.entryIndex,
          entryDate: t.entryDate,
          entryPrice: Math.round(t.entryPrice * 100) / 100,
          exitIndex: t.exitIndex,
          exitDate: t.exitDate,
          exitPrice:
            t.exitPrice == null
              ? null
              : Math.round(t.exitPrice * 100) / 100,
          shares: Math.round(t.shares * 10000) / 10000,
          pnl:
            t.pnl == null ? null : Math.round(t.pnl * 100) / 100,
          returnPct:
            t.returnPct == null
              ? null
              : Math.round(t.returnPct * 100) / 100,
          open: t.open,
          symbol: t.symbol ?? null,
          exitReason:
            t.exitReason === "stop_loss"
              ? "停損"
              : t.exitReason === "take_profit"
                ? "停利"
                : null,
        })),
        portfolioTrades: [],
        dividendEvents:
          divSim?.events.map((e) => ({
            date: e.date,
            amountPerShare: e.amountPerShare,
            sharesHeld: Math.round(e.sharesHeld * 10000) / 10000,
            cashAmount: Math.round(e.cashAmount * 100) / 100,
            reinvestDate: e.reinvestDate,
            reinvestPrice:
              e.reinvestPrice == null
                ? null
                : Math.round(e.reinvestPrice * 100) / 100,
            reinvestShares: Math.round(e.reinvestShares * 10000) / 10000,
          })) ?? [],
        dividendCoverage,
        totalInvested: dcaSim
          ? Math.round(dcaSim.totalInvested * 100) / 100
          : null,
        investedReturnPct:
          dcaSim && dcaSim.totalInvested > 0
            ? Math.round(
                (((sim.equity[sim.equity.length - 1] ?? initCash) -
                  (initCash - dcaSim.totalInvested)) /
                  dcaSim.totalInvested -
                  1) *
                  10000,
              ) / 100
            : null,
        corporateActions: corpActions.map(corpActionOut),
        priceAdjusted:
          config.useAdjusted &&
          corpActions.some(
            (a) =>
              a.actionDate <= (dataTo ?? "") &&
              (strategy === "dividend" ? a.kind === "split" : true),
          ),
        oddLotAllowed: config.allowOddLot,
        realMode: config.realMode,
        orders: sim.orders.map(orderToOut),
        costs: costsToOut(sim.costs),
        blockedSignals: sim.blocked.map((b) => ({
          signalDate: b.signalDate,
          executeDate: b.executeDate,
          side: b.side,
          reason: b.reason,
          limitPrice: Math.round(b.limitPrice * 100) / 100,
          signalClose: Math.round(b.signalClose * 100) / 100,
        })),
        stats: statsToOut(stats),
        benchmarkStats: statsToOut(benchStats),
        reward: rewardToOut(runReward),
      };
    },
  }),

  runGridSearch: defineAction({
    description:
      "Runs a parameter grid search with multi-symbol broadcasting over the full strategy library （雙均線交叉 / RSI / MACD / 布林通道策略（方法8・布林帶均值回歸） / 買進持有 / 定期定額 / 動能 / 均值回歸 / ETF 輪動 / 再平衡 / 股息再投入 / 大盤預測模型（技術子模型）; the stop-loss/take-profit overlay's two parameters join the grid when the overlay is enabled): one strategy template is run over the cross product of the given symbols (TAIEX t00 and/or any of the 32 watchlist stocks) and the given parameter grid — each parameter is either fixed at one value or swept over min/max/step. For the two portfolio strategies the symbols are the basket and each combination runs once over the whole basket. Every combination goes through the same core engine as runStrategyBacktest (indicator factory, signal columns, portfolio simulation, portfolio stats) on the same data pipelines and caches. A single run is capped at 1,000 combinations; above the cap it refuses with a message asking to narrow the grid. Rows come back sorted by the chosen metric （總報酬率 default, Sharpe, 獲利因子， 最大回撤 where the smallest drawdown ranks first, or the FinRL-style reward score), each with its full stat block and its reward score. With exactly one symbol and exactly two swept parameters it also returns a heatmap matrix of the sort metric. Layer 4: only the best-ranked combination is re-run once and recorded into the strategy order book / positions; all other combinations stay unrecorded. Paper research only, no trading advice.",
    request: z.object({
      symbols: z.array(z.string().min(1).max(10)).min(1).max(22),
      strategy: strategyEnum,
      params: gridParamsArg,
      ...strategyConfigArg,
      ...rewardWeightsArg,
      sortBy: gridSortBySchema.optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      initCash: z.number().min(1000).max(1000000000000).optional(),
      feePct: z.number().min(0).max(1).optional(),
    }),
    response: gridSearchResponse,
    async handler(ctx, args): Promise<GridSearchOut> {
      const startedAt = Date.now();
      const strategy = args.strategy as StrategyId;
      const config = configFromArgs(args);
      const sortBy = (args.sortBy ?? "totalReturn") as GridSortBy;
      const fail = (message: string, totalCombos = 0): GridSearchOut => ({
        ok: false,
        message,
        strategy,
        strategyLabel: STRATEGY_LABELS[strategy],
        sortBy,
        sortLabel: GRID_SORT_LABELS[sortBy],
        limit: GRID_LIMIT,
        totalCombos,
        combosRun: 0,
        elapsedMs: Date.now() - startedAt,
        rows: [],
        heatmap: null,
        skipped: [],
      });

      const symbols = [...new Set(args.symbols)];
      for (const s of symbols) {
        if (s !== "t00" && !NAME_BY_SYMBOL.has(s)) {
          return fail(
            `不支援的標的代號「${s}」，請選擇加權指數或 32 檔觀察名單。`,
          );
        }
      }
      if (args.from > args.to) {
        return fail("起始日期不可晚於結束日期。");
      }
      const isMulti = MULTI_STRATEGIES.has(strategy);
      if (isMulti) {
        if (symbols.includes("t00")) {
          return fail("組合策略的成分不可包含加權指數，請勾選個股／ETF。");
        }
        if (symbols.length < 2) {
          return fail("組合策略至少需要 2 檔成分標的。");
        }
        if (strategy === "rebalance") {
          config.weights = config.weights.filter((w) =>
            symbols.includes(w.symbol),
          );
          if (config.weights.length < 2) {
            return fail(
              "再平衡的權重設定需涵蓋至少 2 檔已勾選的成分標的，請在單一回測頁籤設定權重或調整勾選。",
            );
          }
        }
      }

      // Expand the parameter grid (the strategy's own parameters,
      // plus the stop overlay's when enabled; a parameter with no
      // spec stays at its template default).
      type Expansion = {
        key: keyof StrategyParams;
        label: string;
        values: number[];
        swept: boolean;
      };
      const expansions: Expansion[] = [];
      let paramCombos = 1;
      for (const p of paramLabelsFor(strategy, config.stopEnabled)) {
        const spec = args.params?.[p.key];
        const exp = expandGridParam(p.key, p.label, spec);
        if ("error" in exp) return fail(exp.error);
        expansions.push({
          key: p.key,
          label: p.label,
          values: exp.values,
          swept: spec?.mode === "sweep",
        });
        paramCombos *= exp.values.length;
      }
      const totalCombos = paramCombos * (isMulti ? 1 : symbols.length);
      if (totalCombos > GRID_LIMIT) {
        return fail(
          `本次組合共 ${totalCombos.toLocaleString("en-US")} 組（${isMulti ? "組合" : `標的 ${symbols.length} 個`} × 參數 ${paramCombos.toLocaleString("en-US")} 組），超過單次上限 ${GRID_LIMIT.toLocaleString("en-US")} 組，請縮小參數範圍、加大步進或減少標的後再試。`,
          totalCombos,
        );
      }

      // Cartesian product of the parameter values over the defaults.
      let combos: StrategyParams[] = [{ ...DEFAULT_STRATEGY_PARAMS }];
      for (const exp of expansions) {
        const next: StrategyParams[] = [];
        for (const c of combos) {
          for (const v of exp.values) next.push({ ...c, [exp.key]: v });
        }
        combos = next;
      }

      const initCash = args.initCash ?? 1000000;
      const feeRate = (args.feePct ?? 0) / 100;
      await ensureCorporateActions(ctx);

      // The OTC symbols share one slow per-day table scan; warm
      // their bar cache once, together, before the pool starts.
      await prewarmOtcGridBars(ctx, symbols);

      type RawRow = {
        symbol: string;
        name: string;
        isIndex: boolean;
        paramsUsed: Array<{ key: string; label: string; value: number }>;
        /** Layer 4: the full parameter set, kept so the best row
         *  can be re-run once for the order book. */
        params: StrategyParams;
        runFrom: string;
        runTo: string;
        sessions: number;
        stats: PerfStats;
        costs: CostSummary | null;
        /** Reward score in percentage points (null when the run
         *  is too short to annualize). */
        rewardScore: number | null;
        metric: number | null;
      };
      // Layer 4: per-symbol bar context for the best-row re-run.
      type GridSymbolCtx = {
        uptoBars: Bars;
        winBars: Bars;
        runStart: number;
        seriesKey: string;
        dividends?: DividendRecord[];
      };
      const gridSymbolCtx = new Map<string, GridSymbolCtx>();
      let gridBasketCtx: {
        basket: BasketLoad;
        opts: {
          initCash: number;
          lotSize: number;
          feeRate: number;
          realMode: RealModeOptions | null;
        };
      } | null = null;
      // Symbols are processed through a small pool (at most 4 at a
      // time): the per-symbol data loads are independent network
      // waits — the OTC history scan in particular is slow on a cold
      // cache — so broadcasting over many symbols must overlap them
      // instead of stacking them serially. Results are assembled
      // back in input order afterwards.
      type SymbolPart = {
        rows: RawRow[];
        skipped: GridSearchOut["skipped"][number] | null;
      };
      const parts: Array<SymbolPart | undefined> = symbols.map(() => undefined);

      const runSymbol = async (idx: number): Promise<void> => {
        const symbol = symbols[idx] ?? "";
        const part: SymbolPart = { rows: [], skipped: null };
        parts[idx] = part;
        const name =
          symbol === "t00"
            ? "加權指數"
            : (NAME_BY_SYMBOL.get(symbol) ?? symbol);
        let loaded: StrategyBarsResult;
        try {
          loaded = await loadStrategyBars(
            ctx,
            symbol,
            args.from,
            args.to,
            !config.useAdjusted
              ? "none"
              : strategy === "dividend"
                ? "splitOnly"
                : "full",
          );
        } catch {
          part.skipped = {
            symbol,
            name,
            message: "歷史資料暫時無法取得，本次略過。",
          };
          return;
        }
        const allRows = loaded.rows;
        let runStart = -1;
        let runEnd = -1;
        allRows.forEach((r, i) => {
          if (runStart < 0 && r.date >= args.from) runStart = i;
          if (r.date <= args.to) runEnd = i;
        });
        if (runStart < 0 || runEnd < runStart) {
          part.skipped = {
            symbol,
            name: loaded.name,
            message: `所選區間沒有可用交易日資料（資料範圍 ${allRows[0]?.date ?? "—"} 至 ${allRows[allRows.length - 1]?.date ?? "—"}），本次略過。`,
          };
          return;
        }
        const sessions = runEnd - runStart + 1;
        if (sessions < 20) {
          part.skipped = {
            symbol,
            name: loaded.name,
            message: `區間內僅 ${sessions} 個交易日，不足以計算指標與績效（至少需要 20 個），本次略過。`,
          };
          return;
        }
        const uptoRows = allRows.slice(0, runEnd + 1);
        const uptoBars: Bars = barsFromRows(uptoRows);
        const winBars: Bars = barsFromRows(allRows.slice(runStart, runEnd + 1));
        const seriesKey = `${symbol}|${uptoRows[0]?.date ?? ""}|${uptoRows[uptoRows.length - 1]?.date ?? ""}|${uptoRows.length}`;
        const opts = {
          initCash,
          lotSize: loaded.isIndex ? 0 : 1000,
          feeRate,
          allowOddLot: config.allowOddLot,
          tickKind: tickKindOf(symbol),
          realMode: realModeOf(config),
        };
        let dividends: DividendRecord[] | undefined;
        // The symbol's calendar dividend records also feed every
        // combination's reward cash-flow term (loaded once here).
        const rewardRecords = new Map<string, DividendRecord[]>();
        {
          const coverage = await loadDividendRecords(ctx, symbol);
          if (coverage.records.length > 0) {
            rewardRecords.set(symbol, coverage.records);
          }
          if (strategy === "dividend") {
            if (coverage.records.length === 0) {
              part.skipped = {
                symbol,
                name: loaded.name,
                message:
                  "行事曆中沒有附金額的除息紀錄，股息再投入不適用，本次略過。",
              };
              return;
            }
            dividends = coverage.records;
          }
        }
        gridSymbolCtx.set(symbol, {
          uptoBars,
          winBars,
          runStart,
          seriesKey,
          dividends,
        });
        const rewardWeights = rewardWeightsFromArgs(args);
        for (const params of combos) {
          const run = runWindowBacktest({
            factory: indicatorFactory,
            seriesKey,
            uptoBars,
            winBars,
            runStart,
            strategy,
            params,
            opts,
            config: {
              stopEnabled: config.stopEnabled,
              dcaFreq: config.dcaFreq,
            },
            dividends,
          });
          const { stats, costs } = run;
          const reward = rewardForRun({
            stats,
            equity: run.equity,
            initCash,
            realMode: config.realMode,
            costs,
            fills: rewardFillsFromSim(run.sim, symbol),
            recordsBySymbol: rewardRecords,
            from: winBars.dates[0] ?? "",
            to: winBars.dates[winBars.dates.length - 1] ?? "",
            weights: rewardWeights,
            simTotalDividends: simDividendsOf(run.sim),
          });
          const rewardScore =
            reward == null
              ? null
              : Math.round(reward.score * 10000) / 100;
          part.rows.push({
            symbol,
            name: loaded.name,
            isIndex: loaded.isIndex,
            paramsUsed: expansions.map((e) => ({
              key: e.key,
              label: e.label,
              value: params[e.key],
            })),
            params,
            runFrom: winBars.dates[0] ?? "",
            runTo: winBars.dates[winBars.dates.length - 1] ?? "",
            sessions,
            stats,
            costs,
            rewardScore,
            metric:
              sortBy === "reward"
                ? rewardScore
                : gridMetricValue(stats, sortBy),
          });
        }
      };

      // Portfolio strategies: the symbols form one basket and every
      // combination runs once over the whole basket.
      const basketRows: RawRow[] = [];
      const basketSkipped: GridSearchOut["skipped"] = [];
      if (isMulti) {
        try {
          const basket = await loadBasket(
            ctx,
            symbols,
            args.from,
            args.to,
            config.useAdjusted ? "full" : "none",
          );
          if (basket.axis.length < 20) {
            basketSkipped.push({
              symbol: "basket",
              name: "組合",
              message: `區間內僅 ${basket.axis.length} 個交易日，不足以計算績效（至少需要 20 個）。`,
            });
          } else {
            const opts = {
              initCash,
              lotSize: 1000,
              feeRate,
              realMode: realModeOf(config),
            };
            gridBasketCtx = { basket, opts };
            const basketName =
              strategy === "rotation"
                ? `ETF 輪動組合（${symbols.join("、")}）`
                : `再平衡組合（${config.weights.map((w) => `${w.symbol} ${w.weightPct}%`).join("、")}）`;
            const basketRewardRecords = new Map<string, DividendRecord[]>();
            for (const s of symbols) {
              const cov = await loadDividendRecords(ctx, s);
              if (cov.records.length > 0) {
                basketRewardRecords.set(s, cov.records);
              }
            }
            const rewardWeights = rewardWeightsFromArgs(args);
            for (const params of combos) {
              const { stats, sim } = runMultiWindow({
                basket,
                axisDates: basket.axis,
                strategy,
                params,
                config,
                opts,
              });
              const reward = rewardForRun({
                stats,
                equity: sim.equity,
                initCash,
                realMode: config.realMode,
                costs: sim.costs,
                fills: rewardFillsFromMulti(sim),
                recordsBySymbol: basketRewardRecords,
                from: basket.axis[0] ?? "",
                to: basket.axis[basket.axis.length - 1] ?? "",
                weights: rewardWeights,
              });
              const rewardScore =
                reward == null
                  ? null
                  : Math.round(reward.score * 10000) / 100;
              basketRows.push({
                symbol: "basket",
                name: basketName,
                isIndex: false,
                paramsUsed: expansions.map((e) => ({
                  key: e.key,
                  label: e.label,
                  value: params[e.key],
                })),
                params,
                runFrom: basket.axis[0] ?? "",
                runTo: basket.axis[basket.axis.length - 1] ?? "",
                sessions: basket.axis.length,
                stats,
                costs: sim.costs,
                rewardScore,
                metric:
                  sortBy === "reward"
                    ? rewardScore
                    : gridMetricValue(stats, sortBy),
              });
            }
          }
        } catch {
          basketSkipped.push({
            symbol: "basket",
            name: "組合",
            message: "歷史資料暫時無法取得，本次略過。",
          });
        }
      }

      let poolCursor = 0;
      const poolWorkers = isMulti
        ? []
        : Array.from({ length: Math.min(4, symbols.length) }, async () => {
            while (true) {
              const idx = poolCursor;
              poolCursor += 1;
              if (idx >= symbols.length) return;
              await runSymbol(idx);
            }
          });
      await Promise.all(poolWorkers);

      const rawRows: RawRow[] = [...basketRows];
      const skipped: GridSearchOut["skipped"] = [...basketSkipped];
      for (const part of parts) {
        if (!part) continue;
        rawRows.push(...part.rows);
        if (part.skipped) skipped.push(part.skipped);
      }

      if (rawRows.length === 0) {
        return {
          ...fail(
            "所有標的都無法取得足夠資料，本次沒有跑出任何組合。",
            totalCombos,
          ),
          skipped,
        };
      }

      // Rank by the chosen metric, best first; missing metrics last.
      rawRows.sort((a, b) => {
        if (a.metric == null && b.metric == null) return 0;
        if (a.metric == null) return 1;
        if (b.metric == null) return -1;
        return b.metric - a.metric;
      });

      // Layer 4: record ONLY the best combination's orders — the
      // winning row is re-run once through the same engine path so
      // its executions land in the order book (every other
      // combination stays unrecorded, keeping the book bounded).
      const bestRow = rawRows[0];
      if (bestRow) {
        try {
          if (isMulti && gridBasketCtx) {
            const { sim } = runMultiWindow({
              basket: gridBasketCtx.basket,
              axisDates: gridBasketCtx.basket.axis,
              strategy,
              params: bestRow.params,
              config,
              opts: gridBasketCtx.opts,
            });
            await recordStrategyRun(ctx, {
              strategy,
              source: "grid",
              runSymbol: "basket",
              runFrom: bestRow.runFrom,
              runTo: bestRow.runTo,
              paramsNote: bestRow.paramsUsed
                .map((p) => `${p.label} ${p.value}`)
                .join("、"),
              orders: config.realMode
                ? ordersFromRealOrders(sim.orders, "basket")
                : ordersFromLegs(sim.legs, feeRate),
            });
          } else if (!isMulti) {
            const sctx = gridSymbolCtx.get(bestRow.symbol);
            if (sctx) {
              const { sim } = runWindowBacktest({
                factory: indicatorFactory,
                seriesKey: sctx.seriesKey,
                uptoBars: sctx.uptoBars,
                winBars: sctx.winBars,
                runStart: sctx.runStart,
                strategy,
                params: bestRow.params,
                opts: {
                  initCash,
                  lotSize: bestRow.isIndex ? 0 : 1000,
                  feeRate,
                  allowOddLot: config.allowOddLot,
                  tickKind: tickKindOf(bestRow.symbol),
                  realMode: realModeOf(config),
                },
                config: {
                  stopEnabled: config.stopEnabled,
                  dcaFreq: config.dcaFreq,
                },
                dividends: sctx.dividends,
              });
              await recordStrategyRun(ctx, {
                strategy,
                source: "grid",
                runSymbol: bestRow.symbol,
                runFrom: bestRow.runFrom,
                runTo: bestRow.runTo,
                paramsNote: bestRow.paramsUsed
                  .map((p) => `${p.label} ${p.value}`)
                  .join("、"),
                orders: config.realMode
                  ? ordersFromRealOrders(sim.orders, bestRow.symbol)
                  : ordersFromTrades({
                      trades: sim.trades,
                      blocked: sim.blocked,
                      feeRate,
                      dates: sctx.winBars.dates,
                      defaultSymbol: bestRow.symbol,
                      scheduled:
                        strategy === "buyhold" ||
                        strategy === "dca" ||
                        strategy === "dividend",
                    }),
              });
            }
          }
        } catch {
          // The grid response itself is already computed; the
          // order-book recording must never change it.
        }
      }

      // Heatmap: one target (single symbol, or one basket) + exactly
      // two swept parameters.
      let heatmap: GridSearchOut["heatmap"] = null;
      const swept = expansions.filter((e) => e.swept);
      const yExp = swept[0];
      const xExp = swept[1];
      if ((isMulti || symbols.length === 1) && swept.length === 2 && yExp && xExp) {
        const cellOf = (row: RawRow): number | null => {
          if (sortBy === "reward") return row.rewardScore;
          const out = statsToOut(row.stats);
          const v =
            sortBy === "totalReturn"
              ? out.totalReturnPct
              : sortBy === "sharpe"
                ? out.sharpe
                : sortBy === "profitFactor"
                  ? out.profitFactor
                  : out.maxDrawdownPct;
          return v != null && Number.isFinite(v) ? v : null;
        };
        const cells = yExp.values.map((yv) =>
          xExp.values.map((xv) => {
            const row = rawRows.find((r) => {
              const pv = new Map(r.paramsUsed.map((p) => [p.key, p.value]));
              return pv.get(yExp.key) === yv && pv.get(xExp.key) === xv;
            });
            return row ? cellOf(row) : null;
          }),
        );
        heatmap = {
          xKey: xExp.key,
          xLabel: xExp.label,
          yKey: yExp.key,
          yLabel: yExp.label,
          xValues: xExp.values,
          yValues: yExp.values,
          cells,
        };
      }

      return {
        ok: true,
        message: "",
        strategy,
        strategyLabel: STRATEGY_LABELS[strategy],
        sortBy,
        sortLabel: GRID_SORT_LABELS[sortBy],
        limit: GRID_LIMIT,
        totalCombos,
        combosRun: rawRows.length,
        elapsedMs: Date.now() - startedAt,
        rows: rawRows.map((r) => ({
          symbol: r.symbol,
          name: r.name,
          isIndex: r.isIndex,
          params: r.paramsUsed,
          runFrom: r.runFrom,
          runTo: r.runTo,
          sessions: r.sessions,
          stats: statsToOut(r.stats),
          costs: costsToOut(r.costs),
          rewardScore: r.rewardScore,
        })),
        heatmap,
        skipped,
      };
    },
  }),

  runWalkForward: defineAction({
    description:
      "Runs a walk-forward validation for one strategy-library template over ONE symbol (TAIEX t00 or one of the 32 watchlist stocks) — or, for the two portfolio strategies （ETF 輪動 / 再平衡）, over the configured basket: the requested range is cut into consecutive windows of trainDays training sessions + testDays test sessions, rolling forward by stepDays. In each window the best parameter combination is picked on the TRAIN slice only (same parameter-grid format, 1,000-combination cap and sort metrics as runGridSearch; the stop overlay's parameters join the grid when enabled), then that combination is run untouched on the following TEST slice. At most 60 windows per run; above the cap it refuses with a message. Returns every window (dates, winning parameters, test-slice total return / Sharpe / max drawdown / closed trades), the out-of-sample summary (stitched test-period total return, mean per-window return, the mean FinRL-style reward score across test windows, profitable-window share, and parameter stability — the most frequent winning combination and its count) and the stitched out-of-sample equity curve. Same engine and data pipelines as runStrategyBacktest. Layer 4: only the most-stable (most frequent winning) parameter combination is re-run over the full range and recorded into the strategy order book / positions; per-window orders stay unrecorded. Paper research, no trading advice.",
    request: z.object({
      symbol: z.string().min(1).max(10),
      strategy: strategyEnum,
      params: gridParamsArg,
      ...strategyConfigArg,
      ...rewardWeightsArg,
      sortBy: gridSortBySchema.optional(),
      trainDays: z.number().int().min(60).max(1500).optional(),
      testDays: z.number().int().min(10).max(500).optional(),
      stepDays: z.number().int().min(10).max(500).optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      initCash: z.number().min(1000).max(1000000000000).optional(),
      feePct: z.number().min(0).max(1).optional(),
    }),
    response: walkForwardResponse,
    async handler(ctx, args): Promise<WalkForwardOut> {
      const startedAt = Date.now();
      const strategy = args.strategy as StrategyId;
      const sortBy = (args.sortBy ?? "totalReturn") as GridSortBy;
      const trainDays = args.trainDays ?? 252;
      const testDays = args.testDays ?? 63;
      const stepDays = args.stepDays ?? 63;
      const fail = (message: string, combosPerWindow = 0): WalkForwardOut => ({
        ok: false,
        message,
        symbol: args.symbol,
        name:
          args.symbol === "t00"
            ? "加權指數"
            : (NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol),
        isIndex: args.symbol === "t00",
        strategy,
        strategyLabel: STRATEGY_LABELS[strategy],
        sortBy,
        sortLabel: GRID_SORT_LABELS[sortBy],
        historyNote: "",
        dataFrom: null,
        dataTo: null,
        runFrom: null,
        runTo: null,
        trainDays,
        testDays,
        stepDays,
        windowLimit: WF_WINDOW_LIMIT,
        combosPerWindow,
        elapsedMs: Date.now() - startedAt,
        windows: [],
        summary: null,
        oosDates: [],
        oosEquity: [],
      });

      const config = configFromArgs(args);
      const isMulti = MULTI_STRATEGIES.has(strategy);
      if (!isMulti && args.symbol !== "t00" && !NAME_BY_SYMBOL.has(args.symbol)) {
        return fail("不支援的標的代號，請選擇加權指數或 32 檔觀察名單。");
      }
      if (args.from > args.to) {
        return fail("起始日期不可晚於結束日期。");
      }

      const grid = expandStrategyGrid(strategy, args.params, config.stopEnabled);
      if ("error" in grid) return fail(grid.error);
      const { expansions, combos } = grid;
      if (combos.length > GRID_LIMIT) {
        return fail(
          `每個窗口的參數組合共 ${combos.length.toLocaleString("en-US")} 組，超過單次上限 ${GRID_LIMIT.toLocaleString("en-US")} 組，請縮小參數範圍或加大步進後再試。`,
          combos.length,
        );
      }

      const initCash = args.initCash ?? 1000000;
      const feeRate = (args.feePct ?? 0) / 100;
      await ensureCorporateActions(ctx);

      // --- Portfolio strategies: windows roll over the basket axis.
      if (isMulti) {
        const basketSymbols =
          strategy === "rotation"
            ? [...new Set(config.basket)]
            : [...new Set(config.weights.map((w) => w.symbol))];
        for (const s of basketSymbols) {
          if (!NAME_BY_SYMBOL.has(s)) {
            return fail(
              `組合標的「${s}」不在 32 檔觀察名單內，請重新勾選成分標的。`,
              combos.length,
            );
          }
        }
        if (basketSymbols.length < 2) {
          return fail("組合策略至少需要 2 檔成分標的。", combos.length);
        }
        let basket: BasketLoad;
        try {
          basket = await loadBasket(
            ctx,
            basketSymbols,
            args.from,
            args.to,
            config.useAdjusted ? "full" : "none",
          );
        } catch {
          return fail("歷史資料暫時無法取得，請稍後再試。", combos.length);
        }
        const axis = basket.axis;
        const totalSessions = axis.length;
        const basketName =
          strategy === "rotation"
            ? `ETF 輪動組合（${basketSymbols.join("、")}）`
            : `再平衡組合（${config.weights.map((w) => `${w.symbol} ${w.weightPct}%`).join("、")}）`;
        const multiFail = (message: string): WalkForwardOut => ({
          ...fail(message, combos.length),
          name: basketName,
          isIndex: false,
          symbol: "basket",
          historyNote:
            "組合標的逐日 OHLC：上市個股為證交所 STOCK_DAY 月報（近 7 個月）、櫃買債券 ETF 為櫃買中心每日收盤行情（近 66 個交易日）",
          dataFrom: basket.dataFrom,
          dataTo: basket.dataTo,
          runFrom: axis[0] ?? null,
          runTo: axis[axis.length - 1] ?? null,
        });
        if (totalSessions < trainDays + testDays) {
          return multiFail(
            `區間內共 ${totalSessions} 個交易日，不足以容納一個完整窗口（訓練 ${trainDays} 日＋測試 ${testDays} 日＝${trainDays + testDays} 日）；組合標的的歷史較短（上市個股約 7 個月），請縮短訓練／測試期後再試。`,
          );
        }
        const starts: number[] = [];
        for (let s = 0; s + trainDays < totalSessions; s += stepDays) {
          const testLen = Math.min(testDays, totalSessions - (s + trainDays));
          if (testLen < 10) break;
          starts.push(s);
        }
        if (starts.length === 0) {
          return multiFail("依目前的訓練／測試／步進設定切不出任何窗口，請調整參數。");
        }
        if (starts.length > WF_WINDOW_LIMIT) {
          return fail(
            `依目前設定共切出 ${starts.length} 個窗口，超過單次上限 ${WF_WINDOW_LIMIT} 個；請加大滾動步進、拉長測試期或縮短日期範圍後再試。`,
            combos.length,
          );
        }
        const opts = {
          initCash,
          lotSize: 1000,
          feeRate,
          realMode: realModeOf(config),
        };
        const windows: WalkForwardOut["windows"] = [];
        const oosDates: string[] = [];
        const oosEquity: number[] = [];
        let chain = initCash;
        const winCounts = new Map<
          string,
          { count: number; params: StrategyParams }
        >();
        let returnSum = 0;
        let profitable = 0;
        // Reward layer: member dividend records (loaded once) and
        // the per-test-window reward scores for the OOS summary.
        const wfRewardWeights = rewardWeightsFromArgs(args);
        const wfBasketRecords = new Map<string, DividendRecord[]>();
        for (const s of basketSymbols) {
          const cov = await loadDividendRecords(ctx, s);
          if (cov.records.length > 0) wfBasketRecords.set(s, cov.records);
        }
        const rewardOfMulti = (
          run: { stats: PerfStats; equity: Float64Array; sim: MultiSimResult },
          dates: string[],
        ): number | null => {
          const r = rewardForRun({
            stats: run.stats,
            equity: run.equity,
            initCash,
            realMode: config.realMode,
            costs: run.sim.costs,
            fills: rewardFillsFromMulti(run.sim),
            recordsBySymbol: wfBasketRecords,
            from: dates[0] ?? "",
            to: dates[dates.length - 1] ?? "",
            weights: wfRewardWeights,
          });
          return r == null ? null : Math.round(r.score * 10000) / 100;
        };
        let rewardSum = 0;
        let rewardCount = 0;
        for (let w = 0; w < starts.length; w++) {
          const s = starts[w] ?? 0;
          const trainDates = axis.slice(s, s + trainDays);
          const testDates = axis.slice(
            s + trainDays,
            Math.min(s + trainDays + testDays, totalSessions),
          );
          let bestParams: StrategyParams = combos[0] ?? {
            ...DEFAULT_STRATEGY_PARAMS,
          };
          let bestMetric: number | null = null;
          let bestTrainReturn = 0;
          for (const params of combos) {
            const trainRun = runMultiWindow({
              basket,
              axisDates: trainDates,
              strategy,
              params,
              config,
              opts,
            });
            const stats = trainRun.stats;
            const metric =
              sortBy === "reward"
                ? rewardOfMulti(trainRun, trainDates)
                : gridMetricValue(stats, sortBy);
            if (bestMetric == null || (metric != null && metric > bestMetric)) {
              bestMetric = metric;
              bestParams = params;
              bestTrainReturn = stats.totalReturnPct;
            }
          }
          const test = runMultiWindow({
            basket,
            axisDates: testDates,
            strategy,
            params: bestParams,
            config,
            opts,
          });
          const ts = test.stats;
          const testReward = rewardOfMulti(test, testDates);
          if (testReward != null) {
            rewardSum += testReward;
            rewardCount += 1;
          }
          windows.push({
            index: w + 1,
            trainFrom: trainDates[0] ?? "",
            trainTo: trainDates[trainDates.length - 1] ?? "",
            testFrom: testDates[0] ?? "",
            testTo: testDates[testDates.length - 1] ?? "",
            bestParams: paramsUsedOf(expansions, bestParams),
            trainReturnPct: r2num(bestTrainReturn),
            testReturnPct: r2num(ts.totalReturnPct),
            testSharpe:
              ts.sharpe == null || !Number.isFinite(ts.sharpe)
                ? null
                : Math.round(ts.sharpe * 10000) / 10000,
            testMaxDrawdownPct: r2num(ts.maxDrawdownPct),
            testTrades: ts.totalTrades,
            costs: costsToOut(test.sim.costs),
          });
          returnSum += ts.totalReturnPct;
          if (ts.totalReturnPct > 0) profitable += 1;
          const key = paramsKeyOf(expansions, bestParams);
          const prev = winCounts.get(key);
          winCounts.set(key, {
            count: (prev?.count ?? 0) + 1,
            params: bestParams,
          });
          for (let i = 0; i < testDates.length; i++) {
            const v = test.equity[i] ?? initCash;
            oosDates.push(testDates[i] ?? "");
            oosEquity.push(Math.round(chain * (v / initCash) * 100) / 100);
          }
          chain = oosEquity[oosEquity.length - 1] ?? chain;
        }
        let stable: { count: number; params: StrategyParams } | null = null;
        for (const entry of winCounts.values()) {
          if (!stable || entry.count > stable.count) stable = entry;
        }
        const windowCount = windows.length;
        // Layer 4: record ONLY the most-stable combination's
        // orders, re-run over the full requested range.
        if (stable) {
          try {
            const { sim } = runMultiWindow({
              basket,
              axisDates: axis,
              strategy,
              params: stable.params,
              config,
              opts,
            });
            await recordStrategyRun(ctx, {
              strategy,
              source: "walk_forward",
              runSymbol: "basket",
              runFrom: axis[0] ?? null,
              runTo: axis[axis.length - 1] ?? null,
              paramsNote: `最常勝出組合（${stable.count}/${windowCount} 窗口）：${paramsUsedOf(expansions, stable.params)
                .map((p) => `${p.label} ${p.value}`)
                .join("、")}`,
              orders: config.realMode
                ? ordersFromRealOrders(sim.orders, "basket")
                : ordersFromLegs(sim.legs, feeRate),
            });
          } catch {
            // Recording must never change the WF response.
          }
        }
        return {
          ok: true,
          message: "",
          symbol: "basket",
          name: basketName,
          isIndex: false,
          strategy,
          strategyLabel: STRATEGY_LABELS[strategy],
          sortBy,
          sortLabel: GRID_SORT_LABELS[sortBy],
          historyNote:
            "組合標的逐日 OHLC：上市個股為證交所 STOCK_DAY 月報（近 7 個月）、櫃買債券 ETF 為櫃買中心每日收盤行情（近 66 個交易日）",
          dataFrom: basket.dataFrom,
          dataTo: basket.dataTo,
          runFrom: axis[0] ?? null,
          runTo: axis[axis.length - 1] ?? null,
          trainDays,
          testDays,
          stepDays,
          windowLimit: WF_WINDOW_LIMIT,
          combosPerWindow: combos.length,
          elapsedMs: Date.now() - startedAt,
          windows,
          summary:
            windowCount > 0 && stable
              ? {
                  windowCount,
                  oosTotalReturnPct: r2num((chain / initCash - 1) * 100),
                  avgWindowReturnPct: r2num(returnSum / windowCount),
                  avgRewardScore:
                    rewardCount > 0
                      ? r2num(rewardSum / rewardCount)
                      : null,
                  profitableWindowPct: r2num(
                    (profitable / windowCount) * 100,
                  ),
                  stableParams: paramsUsedOf(expansions, stable.params),
                  stableParamsLabel: paramsUsedOf(expansions, stable.params)
                    .map((p) => `${p.label} ${p.value}`)
                    .join("、"),
                  stableCount: stable.count,
                }
              : null,
          oosDates,
          oosEquity,
        };
      }

      let loaded: StrategyBarsResult;
      try {
        loaded = await loadStrategyBars(
          ctx,
          args.symbol,
          args.from,
          args.to,
          !config.useAdjusted
            ? "none"
            : strategy === "dividend"
              ? "splitOnly"
              : "full",
        );
      } catch {
        return fail("歷史資料暫時無法取得，請稍後再試。", combos.length);
      }
      const allRows = loaded.rows;
      const dataFrom = allRows[0]?.date ?? null;
      const dataTo = allRows[allRows.length - 1]?.date ?? null;
      let runStart = -1;
      let runEnd = -1;
      allRows.forEach((r, i) => {
        if (runStart < 0 && r.date >= args.from) runStart = i;
        if (r.date <= args.to) runEnd = i;
      });
      if (runStart < 0 || runEnd < runStart) {
        return {
          ...fail(
            `所選區間（${args.from} 至 ${args.to}）沒有可用交易日資料；此標的的資料範圍為 ${dataFrom ?? "—"} 至 ${dataTo ?? "—"}。`,
            combos.length,
          ),
          historyNote: loaded.historyNote,
          dataFrom,
          dataTo,
        };
      }
      const totalSessions = runEnd - runStart + 1;
      if (totalSessions < trainDays + testDays) {
        return {
          ...fail(
            `區間內共 ${totalSessions} 個交易日，不足以容納一個完整窗口（訓練 ${trainDays} 日＋測試 ${testDays} 日＝${trainDays + testDays} 日）；請拉長日期範圍或縮短訓練／測試期。`,
            combos.length,
          ),
          historyNote: loaded.historyNote,
          dataFrom,
          dataTo,
        };
      }
      // Window starts, in run-window coordinates: window w covers
      // train [s, s+trainDays) and test [s+trainDays, s+trainDays+
      // testDays), the last window's test slice clipped at the range
      // end. A window needs at least 10 test sessions to count.
      const starts: number[] = [];
      for (let s = 0; s + trainDays < totalSessions; s += stepDays) {
        const testLen = Math.min(testDays, totalSessions - (s + trainDays));
        if (testLen < 10) break;
        starts.push(s);
      }
      if (starts.length === 0) {
        return {
          ...fail("依目前的訓練／測試／步進設定切不出任何窗口，請調整參數。", combos.length),
          historyNote: loaded.historyNote,
          dataFrom,
          dataTo,
        };
      }
      if (starts.length > WF_WINDOW_LIMIT) {
        return fail(
          `依目前設定共切出 ${starts.length} 個窗口，超過單次上限 ${WF_WINDOW_LIMIT} 個；請加大滾動步進、拉長測試期或縮短日期範圍後再試。`,
          combos.length,
        );
      }

      const uptoRows = allRows.slice(0, runEnd + 1);
      const uptoBars: Bars = barsFromRows(uptoRows);
      const seriesKey = `${args.symbol}|${uptoRows[0]?.date ?? ""}|${uptoRows[uptoRows.length - 1]?.date ?? ""}|${uptoRows.length}`;
      const opts = {
        initCash,
        lotSize: loaded.isIndex ? 0 : 1000,
        feeRate,
        allowOddLot: config.allowOddLot,
        tickKind: tickKindOf(args.symbol),
        realMode: realModeOf(config),
      };
      let wfDividends: DividendRecord[] | undefined;
      if (strategy === "dividend") {
        const coverage = await loadDividendRecords(ctx, args.symbol);
        if (coverage.records.length === 0) {
          return {
            ...fail(
              `${loaded.name}（${args.symbol}）在行事曆中沒有任何附金額的除息紀錄，股息再投入不適用。`,
              combos.length,
            ),
            historyNote: loaded.historyNote,
            dataFrom,
            dataTo,
          };
        }
        wfDividends = coverage.records;
      }

      const windows: WalkForwardOut["windows"] = [];
      const oosDates: string[] = [];
      const oosEquity: number[] = [];
      let chain = initCash;
      const winCounts = new Map<
        string,
        { count: number; params: StrategyParams }
      >();
      let returnSum = 0;
      let profitable = 0;
      // Reward layer: the symbol's calendar dividend records
      // (loaded once; the index has none) and the per-test-window
      // reward scores for the OOS summary's average.
      const wfRewardWeights = rewardWeightsFromArgs(args);
      const wfRewardRecords = new Map<string, DividendRecord[]>();
      if (!loaded.isIndex) {
        const cov = await loadDividendRecords(ctx, args.symbol);
        if (cov.records.length > 0) {
          wfRewardRecords.set(args.symbol, cov.records);
        }
      }
      const rewardOfWindow = (
        run: {
          stats: PerfStats;
          equity: Float64Array;
          costs: CostSummary | null;
          sim: SimResult;
        },
        bars: Bars,
      ): number | null => {
        const r = rewardForRun({
          stats: run.stats,
          equity: run.equity,
          initCash,
          realMode: config.realMode,
          costs: run.costs,
          fills: rewardFillsFromSim(run.sim, args.symbol),
          recordsBySymbol: wfRewardRecords,
          from: bars.dates[0] ?? "",
          to: bars.dates[bars.dates.length - 1] ?? "",
          weights: wfRewardWeights,
          simTotalDividends: simDividendsOf(run.sim),
        });
        return r == null ? null : Math.round(r.score * 10000) / 100;
      };
      let rewardSum = 0;
      let rewardCount = 0;

      for (let w = 0; w < starts.length; w++) {
        const s = starts[w] ?? 0;
        const trainAbsStart = runStart + s;
        const trainAbsEnd = trainAbsStart + trainDays;
        const testAbsEnd = Math.min(trainAbsEnd + testDays, runEnd + 1);
        const trainBars = sliceBars(uptoBars, trainAbsStart, trainAbsEnd);
        const testBars = sliceBars(uptoBars, trainAbsEnd, testAbsEnd);

        // In-sample selection: best combination on the train slice.
        let bestParams: StrategyParams = combos[0] ?? {
          ...DEFAULT_STRATEGY_PARAMS,
        };
        let bestMetric: number | null = null;
        let bestTrainReturn = 0;
        for (const params of combos) {
          const trainRun = runWindowBacktest({
            factory: indicatorFactory,
            seriesKey,
            uptoBars,
            winBars: trainBars,
            runStart: trainAbsStart,
            strategy,
            params,
            opts,
            config: {
              stopEnabled: config.stopEnabled,
              dcaFreq: config.dcaFreq,
            },
            dividends: wfDividends,
          });
          const stats = trainRun.stats;
          const metric =
            sortBy === "reward"
              ? rewardOfWindow(trainRun, trainBars)
              : gridMetricValue(stats, sortBy);
          if (
            bestMetric == null ||
            (metric != null && metric > bestMetric)
          ) {
            bestMetric = metric;
            bestParams = params;
            bestTrainReturn = stats.totalReturnPct;
          }
        }

        // Out-of-sample: the winning combination on the test slice.
        const test = runWindowBacktest({
          factory: indicatorFactory,
          seriesKey,
          uptoBars,
          winBars: testBars,
          runStart: trainAbsEnd,
          strategy,
          params: bestParams,
          opts,
          config: {
            stopEnabled: config.stopEnabled,
            dcaFreq: config.dcaFreq,
          },
          dividends: wfDividends,
        });
        const ts = test.stats;
        const testReward = rewardOfWindow(test, testBars);
        if (testReward != null) {
          rewardSum += testReward;
          rewardCount += 1;
        }
        windows.push({
          index: w + 1,
          trainFrom: trainBars.dates[0] ?? "",
          trainTo: trainBars.dates[trainBars.dates.length - 1] ?? "",
          testFrom: testBars.dates[0] ?? "",
          testTo: testBars.dates[testBars.dates.length - 1] ?? "",
          bestParams: paramsUsedOf(expansions, bestParams),
          trainReturnPct: r2num(bestTrainReturn),
          testReturnPct: r2num(ts.totalReturnPct),
          testSharpe:
            ts.sharpe == null || !Number.isFinite(ts.sharpe)
              ? null
              : Math.round(ts.sharpe * 10000) / 10000,
          testMaxDrawdownPct: r2num(ts.maxDrawdownPct),
          testTrades: ts.totalTrades,
          costs: costsToOut(test.costs),
        });
        returnSum += ts.totalReturnPct;
        if (ts.totalReturnPct > 0) profitable += 1;
        const key = paramsKeyOf(expansions, bestParams);
        const prev = winCounts.get(key);
        winCounts.set(key, {
          count: (prev?.count ?? 0) + 1,
          params: bestParams,
        });
        // Stitch the test slice onto the out-of-sample curve.
        for (let i = 0; i < testBars.dates.length; i++) {
          const v = test.equity[i] ?? initCash;
          oosDates.push(testBars.dates[i] ?? "");
          oosEquity.push(Math.round(chain * (v / initCash) * 100) / 100);
        }
        chain = oosEquity[oosEquity.length - 1] ?? chain;
      }

      let stable: { count: number; params: StrategyParams } | null = null;
      for (const entry of winCounts.values()) {
        if (!stable || entry.count > stable.count) stable = entry;
      }
      const windowCount = windows.length;
      const summary: WalkForwardOut["summary"] =
        windowCount > 0 && stable
          ? {
              windowCount,
              oosTotalReturnPct: r2num((chain / initCash - 1) * 100),
              avgWindowReturnPct: r2num(returnSum / windowCount),
              avgRewardScore:
                rewardCount > 0 ? r2num(rewardSum / rewardCount) : null,
              profitableWindowPct: r2num((profitable / windowCount) * 100),
              stableParams: paramsUsedOf(expansions, stable.params),
              stableParamsLabel: paramsUsedOf(expansions, stable.params)
                .map((p) => `${p.label} ${p.value}`)
                .join("、"),
              stableCount: stable.count,
            }
          : null;

      // Layer 4: record ONLY the most-stable combination's orders,
      // re-run over the full requested range through the same
      // engine path (per-window orders stay unrecorded).
      if (stable) {
        try {
          const fullBars = sliceBars(uptoBars, runStart, runEnd + 1);
          const { sim } = runWindowBacktest({
            factory: indicatorFactory,
            seriesKey,
            uptoBars,
            winBars: fullBars,
            runStart,
            strategy,
            params: stable.params,
            opts,
            config: {
              stopEnabled: config.stopEnabled,
              dcaFreq: config.dcaFreq,
            },
            dividends: wfDividends,
          });
          await recordStrategyRun(ctx, {
            strategy,
            source: "walk_forward",
            runSymbol: args.symbol,
            runFrom: fullBars.dates[0] ?? null,
            runTo: fullBars.dates[fullBars.dates.length - 1] ?? null,
            paramsNote: `最常勝出組合（${stable.count}/${windowCount} 窗口）：${paramsUsedOf(expansions, stable.params)
              .map((p) => `${p.label} ${p.value}`)
              .join("、")}`,
            orders: config.realMode
              ? ordersFromRealOrders(sim.orders, args.symbol)
              : ordersFromTrades({
                  trades: sim.trades,
                  blocked: sim.blocked,
                  feeRate,
                  dates: fullBars.dates,
                  defaultSymbol: args.symbol,
                  scheduled:
                    strategy === "buyhold" ||
                    strategy === "dca" ||
                    strategy === "dividend",
                }),
          });
        } catch {
          // Recording must never change the WF response.
        }
      }

      return {
        ok: true,
        message: "",
        symbol: args.symbol,
        name: loaded.name,
        isIndex: loaded.isIndex,
        strategy,
        strategyLabel: STRATEGY_LABELS[strategy],
        sortBy,
        sortLabel: GRID_SORT_LABELS[sortBy],
        historyNote: loaded.historyNote,
        dataFrom,
        dataTo,
        runFrom: allRows[runStart]?.date ?? null,
        runTo: allRows[runEnd]?.date ?? null,
        trainDays,
        testDays,
        stepDays,
        windowLimit: WF_WINDOW_LIMIT,
        combosPerWindow: combos.length,
        elapsedMs: Date.now() - startedAt,
        windows,
        summary,
        oosDates,
        oosEquity,
      };
    },
  }),

  runRobustnessCheck: defineAction({
    description:
      "Runs a robustness (sensitivity) check for one single-symbol strategy template over one symbol: starting from the given parameter set, every parameter of the strategy (plus the stop overlay's two parameters when the overlay is enabled) is varied by ±1 and ±2 grid steps (steps default to the grid search's step definitions and may be overridden per parameter; values are clamped to the same allowed ranges as the single backtest), and the full cross product of neighbouring combinations is re-run through the same engine over the same range as a single backtest. Returns the base combination's stats, every neighbouring combination with its full stat row, the performance range (total return and Sharpe: best / worst / median), the share of neighbours with a positive return, the largest deviation from the base return, and a plain-language sensitivity conclusion. The portfolio strategies （ETF 輪動 / 再平衡） are not supported here — sweep their lookback in the grid search instead. Read-only paper research, no trading advice.",
    request: z.object({
      symbol: z.string().min(1).max(10),
      strategy: strategyEnum,
      ...flatParamsArg,
      stopEnabled: z.boolean().optional(),
      dcaFreq: z.enum(["monthly", "weekly"]).optional(),
      allowOddLot: z.boolean().optional(),
      useAdjusted: z.boolean().optional(),
      realMode: z.boolean().optional(),
      feeDiscount: z.number().min(0).max(1).optional(),
      slippageBps: z.number().min(0).max(1000).optional(),
      volumeLimitPct: z.number().min(0.01).max(100).optional(),
      settlementRule: z.enum(["loose", "strict"]).optional(),
      steps: z
        .object({
          fastPeriod: z.number().positive().max(100).optional(),
          slowPeriod: z.number().positive().max(100).optional(),
          rsiPeriod: z.number().positive().max(100).optional(),
          rsiEntry: z.number().positive().max(100).optional(),
          rsiExit: z.number().positive().max(100).optional(),
          macdFast: z.number().positive().max(100).optional(),
          macdSlow: z.number().positive().max(100).optional(),
          macdSignal: z.number().positive().max(100).optional(),
          bbPeriod: z.number().positive().max(100).optional(),
          bbMult: z.number().positive().max(4).optional(),
          dcaAmount: z.number().positive().max(1000000).optional(),
          momentumPeriod: z.number().positive().max(100).optional(),
          mrPeriod: z.number().positive().max(100).optional(),
          mrThreshold: z.number().positive().max(20).optional(),
          stopLossPct: z.number().positive().max(20).optional(),
          takeProfitPct: z.number().positive().max(50).optional(),
          rotationPeriod: z.number().positive().max(100).optional(),
          gpEntry: z.number().positive().max(100).optional(),
          gpExit: z.number().positive().max(100).optional(),
        })
        .optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      initCash: z.number().min(1000).max(1000000000000).optional(),
      feePct: z.number().min(0).max(1).optional(),
    }),
    response: robustnessResponse,
    async handler(ctx, args): Promise<RobustnessOut> {
      const startedAt = Date.now();
      const strategy = args.strategy as StrategyId;
      const baseParams: StrategyParams = paramsFromFlatArgs(args);
      const stopEnabled = args.stopEnabled ?? false;
      const fail = (message: string): RobustnessOut => ({
        ok: false,
        message,
        symbol: args.symbol,
        name:
          args.symbol === "t00"
            ? "加權指數"
            : (NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol),
        isIndex: args.symbol === "t00",
        strategy,
        strategyLabel: STRATEGY_LABELS[strategy],
        historyNote: "",
        dataFrom: null,
        dataTo: null,
        runFrom: null,
        runTo: null,
        sessions: 0,
        elapsedMs: Date.now() - startedAt,
        baseParams: paramLabelsFor(strategy, stopEnabled).map((p) => ({
          key: p.key,
          label: p.label,
          value: baseParams[p.key],
        })),
        base: null,
        rows: [],
        summary: null,
        conclusion: "",
      });

      if (MULTI_STRATEGIES.has(strategy)) {
        return fail(
          `${STRATEGY_LABELS[strategy]}是組合型策略，鄰近參數穩健性檢查不適用；請改用網格搜尋掃描回看期間，觀察績效隨參數變化的幅度。`,
        );
      }
      if (args.symbol !== "t00" && !NAME_BY_SYMBOL.has(args.symbol)) {
        return fail("不支援的標的代號，請選擇加權指數或 32 檔觀察名單。");
      }
      if (args.from > args.to) {
        return fail("起始日期不可晚於結束日期。");
      }
      const labels = paramLabelsFor(strategy, stopEnabled);
      if (labels.length === 0) {
        return fail(
          `${STRATEGY_LABELS[strategy]}沒有可調參數，無法做鄰近參數穩健性檢查。`,
        );
      }

      // Neighbour values per parameter: base ± 1 and ± 2 steps,
      // clamped to the parameter's allowed range, deduplicated.
      type NeighbourDim = {
        key: keyof StrategyParams;
        label: string;
        values: number[];
      };
      const dims: NeighbourDim[] = [];
      for (const p of labels) {
        const range = PARAM_RANGES[p.key];
        const step = args.steps?.[p.key] ?? PARAM_STEPS[p.key];
        const round = (v: number): number =>
          range.integer ? Math.round(v) : Math.round(v * 10000) / 10000;
        const base = baseParams[p.key];
        const seen = new Set<number>();
        const values: number[] = [];
        for (const k of [-2, -1, 0, 1, 2]) {
          const v = round(base + k * step);
          if (v < range.min || v > range.max || seen.has(v)) continue;
          seen.add(v);
          values.push(v);
        }
        if (!seen.has(round(base))) values.push(round(base));
        values.sort((a, b) => a - b);
        dims.push({ key: p.key, label: p.label, values });
      }
      let combos: StrategyParams[] = [{ ...baseParams }];
      for (const dim of dims) {
        const next: StrategyParams[] = [];
        for (const c of combos) {
          for (const v of dim.values) next.push({ ...c, [dim.key]: v });
        }
        combos = next;
      }
      if (combos.length > ROBUSTNESS_LIMIT) {
        return fail(
          `鄰近參數組合共 ${combos.length} 組，超過單次上限 ${ROBUSTNESS_LIMIT} 組，請縮小步進後再試。`,
        );
      }

      let loaded: StrategyBarsResult;
      try {
        await ensureCorporateActions(ctx);
        loaded = await loadStrategyBars(
          ctx,
          args.symbol,
          args.from,
          args.to,
          args.useAdjusted === false
            ? "none"
            : strategy === "dividend"
              ? "splitOnly"
              : "full",
        );
      } catch {
        return fail("歷史資料暫時無法取得，請稍後再試。");
      }
      const allRows = loaded.rows;
      const dataFrom = allRows[0]?.date ?? null;
      const dataTo = allRows[allRows.length - 1]?.date ?? null;
      let runStart = -1;
      let runEnd = -1;
      allRows.forEach((r, i) => {
        if (runStart < 0 && r.date >= args.from) runStart = i;
        if (r.date <= args.to) runEnd = i;
      });
      if (runStart < 0 || runEnd < runStart) {
        return {
          ...fail(
            `所選區間（${args.from} 至 ${args.to}）沒有可用交易日資料；此標的的資料範圍為 ${dataFrom ?? "—"} 至 ${dataTo ?? "—"}。`,
          ),
          historyNote: loaded.historyNote,
          dataFrom,
          dataTo,
        };
      }
      const sessions = runEnd - runStart + 1;
      if (sessions < 20) {
        return {
          ...fail(
            `區間內僅 ${sessions} 個交易日，不足以計算指標與績效（至少需要 20 個交易日）。`,
          ),
          historyNote: loaded.historyNote,
          dataFrom,
          dataTo,
        };
      }
      const uptoRows = allRows.slice(0, runEnd + 1);
      const uptoBars: Bars = barsFromRows(uptoRows);
      const winBars: Bars = barsFromRows(allRows.slice(runStart, runEnd + 1));
      const seriesKey = `${args.symbol}|${uptoRows[0]?.date ?? ""}|${uptoRows[uptoRows.length - 1]?.date ?? ""}|${uptoRows.length}`;
      const initCash = args.initCash ?? 1000000;
      const opts = {
        initCash,
        lotSize: loaded.isIndex ? 0 : 1000,
        feeRate: (args.feePct ?? 0) / 100,
        allowOddLot: args.allowOddLot ?? false,
        tickKind: tickKindOf(args.symbol),
        realMode: args.realMode
          ? {
              feeDiscount: args.feeDiscount ?? 0.6,
              slippageBps: args.slippageBps ?? 5,
              volumeLimitPct: args.volumeLimitPct ?? 2.5,
              settlementRule: args.settlementRule ?? "loose",
            }
          : null,
      };
      const expansions: GridExpansion[] = dims.map((d) => ({
        key: d.key,
        label: d.label,
        values: d.values,
        swept: true,
      }));
      const baseKey = paramsKeyOf(expansions, baseParams);

      const rows: RobustnessOut["rows"] = [];
      let baseStats: PerfStats | null = null;
      for (const params of combos) {
        const { stats } = runWindowBacktest({
          factory: indicatorFactory,
          seriesKey,
          uptoBars,
          winBars,
          runStart,
          strategy,
          params,
          opts,
          config: {
            stopEnabled,
            dcaFreq: args.dcaFreq ?? "monthly",
          },
        });
        const isBase = paramsKeyOf(expansions, params) === baseKey;
        if (isBase) baseStats = stats;
        const out = statsToOut(stats);
        rows.push({
          params: paramsUsedOf(expansions, params),
          isBase,
          totalReturnPct: out.totalReturnPct,
          sharpe: out.sharpe,
          maxDrawdownPct: out.maxDrawdownPct,
          profitFactor: out.profitFactor,
          winRatePct: out.winRatePct,
          totalTrades: out.totalTrades,
        });
      }
      // Neighbour table: base first, then by total return descending.
      rows.sort((a, b) =>
        a.isBase === b.isBase
          ? b.totalReturnPct - a.totalReturnPct
          : a.isBase
            ? -1
            : 1,
      );

      const median = (xs: number[]): number => {
        if (xs.length === 0) return 0;
        const mid = Math.floor(xs.length / 2);
        return xs.length % 2 === 1
          ? (xs[mid] ?? 0)
          : ((xs[mid - 1] ?? 0) + (xs[mid] ?? 0)) / 2;
      };
      const returns = rows.map((r) => r.totalReturnPct).sort((a, b) => a - b);
      const sharpes = rows
        .map((r) => r.sharpe)
        .filter((v): v is number => v != null)
        .sort((a, b) => a - b);
      const baseOut = baseStats ? statsToOut(baseStats) : null;
      const baseReturn = baseOut?.totalReturnPct ?? 0;
      const maxDeviationPp =
        rows.length > 0
          ? Math.max(
              ...rows.map((r) => Math.abs(r.totalReturnPct - baseReturn)),
            )
          : 0;
      const profitableShare =
        rows.length > 0
          ? (rows.filter((r) => r.totalReturnPct > 0).length / rows.length) *
            100
          : 0;
      const summary: RobustnessOut["summary"] = {
        combos: rows.length,
        returnBest: returns[returns.length - 1] ?? 0,
        returnWorst: returns[0] ?? 0,
        returnMedian: median(returns),
        sharpeBest:
          sharpes.length > 0 ? (sharpes[sharpes.length - 1] ?? null) : null,
        sharpeWorst: sharpes.length > 0 ? (sharpes[0] ?? null) : null,
        sharpeMedian: sharpes.length > 0 ? median(sharpes) : null,
        profitableSharePct: r2num(profitableShare),
        maxDeviationPp: r2num(maxDeviationPp),
      };
      const spread =
        (returns[returns.length - 1] ?? 0) - (returns[0] ?? 0);
      const verdict =
        rows.length <= 1
          ? "此參數組合沒有可比較的鄰近組合。"
          : maxDeviationPp <= 5
            ? "鄰近參數的績效與基準組合接近，參數小幅變動對結果影響有限。"
            : maxDeviationPp <= 15
              ? "鄰近參數的績效有一定幅度的變化，選參數時需留意敏感度。"
              : "鄰近參數的績效變化幅度大，此組參數對小幅變動敏感，歷史最佳值可能帶有過度擬合風險。";
      const conclusion =
        rows.length <= 1
          ? verdict
          : `基準參數總報酬率 ${baseReturn.toFixed(2)}%；鄰近 ${rows.length} 組參數的總報酬率介於 ${(returns[0] ?? 0).toFixed(2)}% 至 ${(returns[returns.length - 1] ?? 0).toFixed(2)}%（中位數 ${median(returns).toFixed(2)}%，全距 ${spread.toFixed(2)} 個百分點），與基準的最大偏離 ${maxDeviationPp.toFixed(2)} 個百分點，${profitableShare.toFixed(1)}% 的鄰近組合維持正報酬。${verdict}`;

      return {
        ok: true,
        message: "",
        symbol: args.symbol,
        name: loaded.name,
        isIndex: loaded.isIndex,
        strategy,
        strategyLabel: STRATEGY_LABELS[strategy],
        historyNote: loaded.historyNote,
        dataFrom,
        dataTo,
        runFrom: winBars.dates[0] ?? null,
        runTo: winBars.dates[winBars.dates.length - 1] ?? null,
        sessions,
        elapsedMs: Date.now() - startedAt,
        baseParams: paramsUsedOf(expansions, baseParams),
        base: baseOut
          ? {
              totalReturnPct: baseOut.totalReturnPct,
              sharpe: baseOut.sharpe,
              maxDrawdownPct: baseOut.maxDrawdownPct,
              profitFactor: baseOut.profitFactor,
              winRatePct: baseOut.winRatePct,
              totalTrades: baseOut.totalTrades,
            }
          : null,
        rows,
        summary,
        conclusion,
      };
    },
  }),

  runStrategyComparison: defineAction({
    description:
      "Runs the phase-4 strategy comparison: every strategy-library template (or a chosen subset) over one symbol (TAIEX t00 or one of the 32 watchlist stocks) and one period, each with its default parameters — signal strategies with the stop-loss/take-profit overlay at its defaults （停損 8% / 停利 15%), DCA monthly NT$10,000, ETF rotation over the default five-ETF basket, rebalancing at 0050 60% / 00679B 40% monthly, dividend reinvestment only when the symbol has calendar dividend records (its row reports inapplicability otherwise). Returns one row per strategy with total return, Sharpe, max drawdown, win rate, trade count, the same-period buy-and-hold benchmark return and the FinRL-style reward score, all computed live through the same core engine. Layer 4: each strategy that actually ran also records all of its orders into the strategy order book and replaces its strategy_positions rows with the run's end holdings. Paper research — no trading advice.",
    request: z.object({
      symbol: z.string().min(1).max(10),
      strategies: z.array(strategyEnum).min(1).max(11).optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      initCash: z.number().min(1000).max(1000000000000).optional(),
      feePct: z.number().min(0).max(1).optional(),
      realMode: z.boolean().optional(),
      feeDiscount: z.number().min(0).max(1).optional(),
      slippageBps: z.number().min(0).max(1000).optional(),
      volumeLimitPct: z.number().min(0.01).max(100).optional(),
      settlementRule: z.enum(["loose", "strict"]).optional(),
      ...rewardWeightsArg,
    }),
    response: comparisonResponse,
    async handler(ctx, args): Promise<ComparisonOut> {
      const startedAt = Date.now();
      const fail = (message: string): ComparisonOut => ({
        ok: false,
        message,
        symbol: args.symbol,
        name:
          args.symbol === "t00"
            ? "加權指數"
            : (NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol),
        isIndex: args.symbol === "t00",
        runFrom: null,
        runTo: null,
        sessions: 0,
        elapsedMs: Date.now() - startedAt,
        rows: [],
      });
      if (args.symbol !== "t00" && !NAME_BY_SYMBOL.has(args.symbol)) {
        return fail("不支援的標的代號，請選擇加權指數或 32 檔觀察名單。");
      }
      if (args.from > args.to) {
        return fail("起始日期不可晚於結束日期。");
      }
      const wanted = new Set(
        (args.strategies ?? LIBRARY_ORDER) as StrategyId[],
      );
      const order = LIBRARY_ORDER.filter((s) => wanted.has(s));
      const initCash = args.initCash ?? 1000000;
      const feeRate = (args.feePct ?? 0) / 100;
      const params: StrategyParams = { ...DEFAULT_STRATEGY_PARAMS };

      let loaded: StrategyBarsResult;
      try {
        await ensureCorporateActions(ctx);
        loaded = await loadStrategyBars(ctx, args.symbol, args.from, args.to);
      } catch {
        return fail("歷史資料暫時無法取得，請稍後再試。");
      }
      const allRows = loaded.rows;
      let runStart = -1;
      let runEnd = -1;
      allRows.forEach((r, i) => {
        if (runStart < 0 && r.date >= args.from) runStart = i;
        if (r.date <= args.to) runEnd = i;
      });
      if (runStart < 0 || runEnd < runStart) {
        return fail(
          `所選區間（${args.from} 至 ${args.to}）沒有可用交易日資料；此標的的資料範圍為 ${allRows[0]?.date ?? "—"} 至 ${allRows[allRows.length - 1]?.date ?? "—"}。`,
        );
      }
      const sessions = runEnd - runStart + 1;
      if (sessions < 20) {
        return fail(
          `區間內僅 ${sessions} 個交易日，不足以比較（至少需要 20 個交易日）。`,
        );
      }
      const uptoBars: Bars = barsFromRows(allRows.slice(0, runEnd + 1));
      const winBars: Bars = barsFromRows(allRows.slice(runStart, runEnd + 1));
      const seriesKey = `${args.symbol}|${allRows[0]?.date ?? ""}|${allRows[runEnd]?.date ?? ""}|${runEnd + 1}`;
      const cmpConfig = configFromArgs({
        realMode: args.realMode,
        feeDiscount: args.feeDiscount,
        slippageBps: args.slippageBps,
        volumeLimitPct: args.volumeLimitPct,
        settlementRule: args.settlementRule,
      });
      const opts = {
        initCash,
        lotSize: loaded.isIndex ? 0 : 1000,
        feeRate,
        tickKind: tickKindOf(args.symbol),
        realMode: realModeOf(cmpConfig),
      };
      const bench = simulateBuyHold(winBars, opts);

      // Reward layer: weights + the main symbol's calendar
      // dividend records (loaded once; basket members load lazily
      // through the cache below).
      const cmpRewardWeights = rewardWeightsFromArgs(args);
      const cmpSymbolRecords = new Map<string, DividendRecord[]>();
      if (!loaded.isIndex) {
        const cov = await loadDividendRecords(ctx, args.symbol);
        if (cov.records.length > 0) {
          cmpSymbolRecords.set(args.symbol, cov.records);
        }
      }
      const cmpBasketRecordsCache = new Map<
        string,
        Map<string, DividendRecord[]>
      >();
      const getBasketRecords = async (
        symbols: string[],
      ): Promise<Map<string, DividendRecord[]>> => {
        const key = symbols.join(",");
        const hit = cmpBasketRecordsCache.get(key);
        if (hit) return hit;
        const map = new Map<string, DividendRecord[]>();
        for (const s of symbols) {
          const cov = await loadDividendRecords(ctx, s);
          if (cov.records.length > 0) map.set(s, cov.records);
        }
        cmpBasketRecordsCache.set(key, map);
        return map;
      };
      const rewardScoreOf = (r: RewardCalc | null): number | null =>
        r == null ? null : Math.round(r.score * 10000) / 100;
      const winFrom = winBars.dates[0] ?? "";
      const winTo = winBars.dates[winBars.dates.length - 1] ?? "";

      const rows: ComparisonOut["rows"] = [];
      const rowFromStats = (
        strategy: StrategyId,
        stats: PerfStats,
        tradeCount: number,
        paramsNote: string,
        costs: CostSummary | null = null,
        rewardScore: number | null = null,
      ): ComparisonOut["rows"][number] => {
        const out = statsToOut(stats);
        return {
          strategy,
          label: STRATEGY_LABELS[strategy],
          group: STRATEGY_GROUPS[strategy],
          ok: true,
          message: "",
          paramsNote,
          totalReturnPct: out.totalReturnPct,
          sharpe: out.sharpe,
          maxDrawdownPct: out.maxDrawdownPct,
          winRatePct: out.winRatePct,
          tradeCount,
          benchmarkReturnPct: out.benchmarkReturnPct,
          costs: costsToOut(costs),
          rewardScore,
        };
      };
      const failedRow = (
        strategy: StrategyId,
        message: string,
        paramsNote = "",
      ): ComparisonOut["rows"][number] => ({
        strategy,
        label: STRATEGY_LABELS[strategy],
        group: STRATEGY_GROUPS[strategy],
        ok: false,
        message,
        paramsNote,
        totalReturnPct: null,
        sharpe: null,
        maxDrawdownPct: null,
        winRatePct: null,
        tradeCount: 0,
        benchmarkReturnPct: null,
        costs: null,
        rewardScore: null,
      });

      // Basket data for the portfolio strategies, loaded at most
      // once per distinct basket.
      const basketCache = new Map<string, BasketLoad | null>();
      const getBasket = async (
        symbols: string[],
      ): Promise<BasketLoad | null> => {
        const key = symbols.join(",");
        if (basketCache.has(key)) return basketCache.get(key) ?? null;
        let loadedBasket: BasketLoad | null = null;
        try {
          loadedBasket = await loadBasket(ctx, symbols, args.from, args.to);
        } catch {
          loadedBasket = null;
        }
        basketCache.set(key, loadedBasket);
        return loadedBasket;
      };
      const defaultConfig = cmpConfig;

      for (const strategy of order) {
        try {
          if (SIGNAL_STRATEGIES.has(strategy)) {
            const { stats, costs, sim, equity } = runWindowBacktest({
              factory: indicatorFactory,
              seriesKey,
              uptoBars,
              winBars,
              runStart,
              strategy,
              params,
              opts,
              config: { stopEnabled: true, dcaFreq: "monthly" },
            });
            rows.push(
              rowFromStats(
                strategy,
                stats,
                stats.totalTrades,
                `預設參數・停損 ${params.stopLossPct}%／停利 ${params.takeProfitPct}%`,
                costs,
                rewardScoreOf(
                  rewardForRun({
                    stats,
                    equity,
                    initCash,
                    realMode: cmpConfig.realMode,
                    costs,
                    fills: rewardFillsFromSim(sim, args.symbol),
                    recordsBySymbol: cmpSymbolRecords,
                    from: winFrom,
                    to: winTo,
                    weights: cmpRewardWeights,
                  }),
                ),
              ),
            );
            // Layer 4: record this strategy's orders + positions.
            await recordStrategyRun(ctx, {
              strategy,
              source: "compare",
              runSymbol: args.symbol,
              runFrom: winBars.dates[0] ?? null,
              runTo: winBars.dates[winBars.dates.length - 1] ?? null,
              paramsNote: `預設參數・停損 ${params.stopLossPct}%／停利 ${params.takeProfitPct}%`,
              orders: cmpConfig.realMode
                ? ordersFromRealOrders(sim.orders, args.symbol)
                : ordersFromTrades({
                    trades: sim.trades,
                    blocked: sim.blocked,
                    feeRate,
                    dates: winBars.dates,
                    defaultSymbol: args.symbol,
                    scheduled: false,
                  }),
            });
          } else if (strategy === "buyhold") {
            const benchTrade: SimTrade | null =
              bench.trades[0] != null
                ? {
                    ...bench.trades[0],
                    exitIndex: winBars.dates.length - 1,
                    exitDate: winBars.dates[winBars.dates.length - 1] ?? "",
                    exitPrice: winBars.close[winBars.close.length - 1] ?? 0,
                    open: false,
                  }
                : null;
            const stats = computeStats({
              dates: winBars.dates,
              equity: bench.equity,
              initCash,
              closedTrades: benchTrade ? [benchTrade] : [],
              benchmarkEquity: bench.equity,
            });
            rows.push(
              rowFromStats(
                strategy,
                stats,
                1,
                "期初買進持有到期末（對照基準本身）",
                bench.costs,
                rewardScoreOf(
                  rewardForRun({
                    stats,
                    equity: bench.equity,
                    initCash,
                    realMode: cmpConfig.realMode,
                    costs: bench.costs,
                    fills: rewardFillsFromSim(bench, args.symbol),
                    recordsBySymbol: cmpSymbolRecords,
                    from: winFrom,
                    to: winTo,
                    weights: cmpRewardWeights,
                  }),
                ),
              ),
            );
            // Layer 4: record the buy-and-hold run (bench itself).
            await recordStrategyRun(ctx, {
              strategy,
              source: "compare",
              runSymbol: args.symbol,
              runFrom: winBars.dates[0] ?? null,
              runTo: winBars.dates[winBars.dates.length - 1] ?? null,
              paramsNote: "期初買進持有到期末（對照基準本身）",
              orders: cmpConfig.realMode
                ? ordersFromRealOrders(bench.orders, args.symbol)
                : ordersFromTrades({
                    trades: bench.trades,
                    blocked: bench.blocked,
                    feeRate,
                    dates: winBars.dates,
                    defaultSymbol: args.symbol,
                    scheduled: true,
                  }),
            });
          } else if (strategy === "dca") {
            const sim = simulateDca(winBars, {
              ...opts,
              amount: params.dcaAmount,
              freq: "monthly",
            });
            const stats = computeStats({
              dates: winBars.dates,
              equity: sim.equity,
              initCash,
              closedTrades: [],
              benchmarkEquity: bench.equity,
            });
            rows.push(
              rowFromStats(
                strategy,
                stats,
                sim.purchaseCount,
                `每月第一個交易日買進 NT$${params.dcaAmount.toLocaleString("en-US")}`,
                sim.costs,
                rewardScoreOf(
                  rewardForRun({
                    stats,
                    equity: sim.equity,
                    initCash,
                    realMode: cmpConfig.realMode,
                    costs: sim.costs,
                    fills: rewardFillsFromSim(sim, args.symbol),
                    recordsBySymbol: cmpSymbolRecords,
                    from: winFrom,
                    to: winTo,
                    weights: cmpRewardWeights,
                  }),
                ),
              ),
            );
            // Layer 4: record the DCA run's scheduled purchases.
            await recordStrategyRun(ctx, {
              strategy,
              source: "compare",
              runSymbol: args.symbol,
              runFrom: winBars.dates[0] ?? null,
              runTo: winBars.dates[winBars.dates.length - 1] ?? null,
              paramsNote: `每月第一個交易日買進 NT$${params.dcaAmount.toLocaleString("en-US")}`,
              orders: cmpConfig.realMode
                ? ordersFromRealOrders(sim.orders, args.symbol)
                : ordersFromTrades({
                    trades: sim.trades,
                    blocked: sim.blocked,
                    feeRate,
                    dates: winBars.dates,
                    defaultSymbol: args.symbol,
                    scheduled: true,
                  }),
            });
          } else if (strategy === "dividend") {
            const coverage = await loadDividendRecords(ctx, args.symbol);
            if (coverage.records.length === 0) {
              rows.push(
                failedRow(
                  strategy,
                  "行事曆中沒有此標的附金額的除息紀錄，不適用。",
                ),
              );
            } else {
              const winFrom = winBars.dates[0] ?? "";
              const winTo = winBars.dates[winBars.dates.length - 1] ?? "";
              const inWindow = coverage.records.filter(
                (r) => r.date >= winFrom && r.date <= winTo,
              );
              // The dividend model needs split-only prices: the main
              // series is fully adjusted (cash dividends subtracted),
              // which would double-count the reinvested cash.
              const splitLoaded = await loadStrategyBars(
                ctx,
                args.symbol,
                args.from,
                args.to,
                "splitOnly",
              );
              const divWinBars = barsFromRows(
                splitLoaded.rows.slice(runStart, runEnd + 1),
              );
              const sim = simulateDividendReinvest(divWinBars, inWindow, opts);
              const stats = computeStats({
                dates: winBars.dates,
                equity: sim.equity,
                initCash,
                closedTrades: [],
                benchmarkEquity: bench.equity,
              });
              rows.push(
                rowFromStats(
                  strategy,
                  stats,
                  sim.trades.length,
                  inWindow.length === 0
                    ? `行事曆配息紀錄 ${coverage.records.length} 筆（${coverage.from} 至 ${coverage.to}），本次區間內 0 筆，結果同買進持有`
                    : `行事曆配息紀錄區間內 ${inWindow.length} 筆（涵蓋 ${coverage.from} 至 ${coverage.to}）`,
                  sim.costs,
                  rewardScoreOf(
                    rewardForRun({
                      stats,
                      equity: sim.equity,
                      initCash,
                      realMode: cmpConfig.realMode,
                      costs: sim.costs,
                      fills: rewardFillsFromSim(sim, args.symbol),
                      recordsBySymbol: cmpSymbolRecords,
                      from: winFrom,
                      to: winTo,
                      weights: cmpRewardWeights,
                      simTotalDividends: simDividendsOf(sim),
                    }),
                  ),
                ),
              );
              // Layer 4: record the dividend run.
              await recordStrategyRun(ctx, {
                strategy,
                source: "compare",
                runSymbol: args.symbol,
                runFrom: winBars.dates[0] ?? null,
                runTo: winBars.dates[winBars.dates.length - 1] ?? null,
                paramsNote:
                  inWindow.length === 0
                    ? `行事曆配息紀錄 ${coverage.records.length} 筆，區間內 0 筆`
                    : `行事曆配息紀錄區間內 ${inWindow.length} 筆`,
                orders: cmpConfig.realMode
                  ? ordersFromRealOrders(sim.orders, args.symbol)
                  : ordersFromTrades({
                      trades: sim.trades,
                      blocked: sim.blocked,
                      feeRate,
                      dates: divWinBars.dates,
                      defaultSymbol: args.symbol,
                      scheduled: true,
                    }),
              });
            }
          } else {
            // rotation / rebalance over their default baskets.
            const symbols =
              strategy === "rotation"
                ? DEFAULT_ROTATION_BASKET
                : defaultConfig.weights.map((w) => w.symbol);
            const basket = await getBasket(symbols);
            if (!basket || basket.axis.length < 20) {
              rows.push(
                failedRow(strategy, "組合標的的歷史資料不足，本次未跑出結果。"),
              );
            } else {
              const { stats, sim } = runMultiWindow({
                basket,
                axisDates: basket.axis,
                strategy,
                params,
                config: defaultConfig,
                opts: {
                  initCash,
                  lotSize: 1000,
                  feeRate,
                  realMode: realModeOf(cmpConfig),
                },
              });
              const basketRecords = await getBasketRecords(symbols);
              rows.push(
                rowFromStats(
                  strategy,
                  stats,
                  strategy === "rotation" ? sim.trades.length : sim.legs.length,
                  strategy === "rotation"
                    ? `預設組合 ${DEFAULT_ROTATION_BASKET.join("、")}・回看 ${params.rotationPeriod} 日`
                    : "預設權重 0050 60%／00679B 40%・每月再平衡",
                  sim.costs,
                  rewardScoreOf(
                    rewardForRun({
                      stats,
                      equity: sim.equity,
                      initCash,
                      realMode: cmpConfig.realMode,
                      costs: sim.costs,
                      fills: rewardFillsFromMulti(sim),
                      recordsBySymbol: basketRecords,
                      from: basket.axis[0] ?? "",
                      to: basket.axis[basket.axis.length - 1] ?? "",
                      weights: cmpRewardWeights,
                    }),
                  ),
                ),
              );
              // Layer 4: record the portfolio strategy's run.
              await recordStrategyRun(ctx, {
                strategy,
                source: "compare",
                runSymbol: "basket",
                runFrom: basket.axis[0] ?? null,
                runTo: basket.axis[basket.axis.length - 1] ?? null,
                paramsNote:
                  strategy === "rotation"
                    ? `預設組合 ${DEFAULT_ROTATION_BASKET.join("、")}・回看 ${params.rotationPeriod} 日`
                    : "預設權重 0050 60%／00679B 40%・每月再平衡",
                orders: cmpConfig.realMode
                  ? ordersFromRealOrders(sim.orders, "basket")
                  : ordersFromLegs(sim.legs, feeRate),
              });
            }
          }
        } catch {
          rows.push(failedRow(strategy, "計算時發生問題，本次未跑出結果。"));
        }
      }

      return {
        ok: true,
        message: "",
        symbol: args.symbol,
        name: loaded.name,
        isIndex: loaded.isIndex,
        runFrom: winBars.dates[0] ?? null,
        runTo: winBars.dates[winBars.dates.length - 1] ?? null,
        sessions,
        elapsedMs: Date.now() - startedAt,
        rows,
      };
    },
  }),

  getStrategyOrders: defineAction({
    description:
      "Returns the layer-4 strategy order book (strategy_orders): executions recorded by the four strategy research tools — single backtests and strategy comparisons record all orders, grid search records only the best combination's, walk-forward only the most-stable combination's re-run over the full range. The book keeps the newest 1,000 orders (older ones are deleted on write; the response reports the retention limit and both the book total and the filtered match count). Optional filters: strategy template, symbol, status (filled/partial/unfilled/pending) and an order-date range. Newest first. Paper-simulation records only — separate from the mantra paper ledger and from any real holdings.",
    request: z.object({
      strategy: z.string().min(1).max(20).optional(),
      symbol: z.string().min(1).max(10).optional(),
      status: z
        .enum(["filled", "partial", "unfilled", "pending"])
        .optional(),
      from: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      to: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    response: strategyOrdersResponse,
    async handler(ctx, args): Promise<z.infer<typeof strategyOrdersResponse>> {
      const db = ctx.db<typeof schema>();
      const totalRows = await db
        .select({ id: schema.strategyOrders.id })
        .from(schema.strategyOrders);
      const conds: SQL[] = [];
      if (args.strategy) {
        conds.push(eq(schema.strategyOrders.strategy, args.strategy));
      }
      if (args.symbol) {
        conds.push(eq(schema.strategyOrders.symbol, args.symbol));
      }
      if (args.status) {
        conds.push(eq(schema.strategyOrders.status, args.status));
      }
      if (args.from) {
        conds.push(gte(schema.strategyOrders.orderDate, args.from));
      }
      if (args.to) {
        conds.push(lte(schema.strategyOrders.orderDate, args.to));
      }
      const where = conds.length > 0 ? and(...conds) : undefined;
      const matchedRows = await db
        .select({ id: schema.strategyOrders.id })
        .from(schema.strategyOrders)
        .where(where);
      const rows = await db
        .select()
        .from(schema.strategyOrders)
        .where(where)
        .orderBy(desc(schema.strategyOrders.id))
        .limit(args.limit ?? 200);
      return {
        total: totalRows.length,
        matched: matchedRows.length,
        retentionLimit: STRATEGY_ORDER_RETENTION,
        orders: rows.map((r) => ({
          id: r.id,
          strategy: r.strategy,
          strategyLabel: r.strategyLabel,
          symbol: r.symbol,
          symbolName: r.symbolName,
          side: r.side,
          status: r.status,
          reason: r.reason,
          orderedShares: r.orderedShares,
          filledShares: r.filledShares,
          orderDate: r.orderDate,
          fillDate: r.fillDate,
          price: r.price,
          amount: r.amount,
          commission: r.commission,
          tax: r.tax,
          slippageCost: r.slippageCost,
          source: r.source,
          sourceLabel:
            ORDER_SOURCE_LABELS[r.source as OrderSource] ?? r.source,
          note: r.note,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  getStrategyPositions: defineAction({
    description:
      "Returns layer-4 paper positions: for every strategy template that has recorded a run (strategy_latest_runs header: source tool, target, range, parameter note, order count, update time), the holdings its latest recorded run ended with (strategy_positions: symbol, shares, average cost including buy fees — the backtest's own cost basis). Latest price, market value and unrealized P/L are computed at read time from the newest cached TWSE MIS quotes (quote_snapshots, t00 included); a symbol without a cached quote reports null price fields (shown as 待更新 on the page), never an invented price. These are paper-simulation positions only — never mixed with the user's real brokerage holdings or the mantra simulation ledger.",
    request: z.object({}),
    response: strategyPositionsResponse,
    async handler(
      ctx,
    ): Promise<z.infer<typeof strategyPositionsResponse>> {
      const db = ctx.db<typeof schema>();
      const runRows = await db
        .select()
        .from(schema.strategyLatestRuns)
        .orderBy(desc(schema.strategyLatestRuns.updatedAt));
      const posRows = await db
        .select()
        .from(schema.strategyPositions)
        .orderBy(
          asc(schema.strategyPositions.strategy),
          asc(schema.strategyPositions.symbol),
        );
      const quotes = await latestQuoteBySymbol(ctx);
      const r2 = (v: number): number => Math.round(v * 100) / 100;
      return {
        runs: runRows.map((r) => ({
          strategy: r.strategy,
          strategyLabel: r.strategyLabel,
          source: r.source,
          sourceLabel:
            ORDER_SOURCE_LABELS[r.source as OrderSource] ?? r.source,
          runSymbol: r.runSymbol,
          runFrom: r.runFrom,
          runTo: r.runTo,
          paramsNote: r.paramsNote,
          orderCount: r.orderCount,
          updatedAt: r.updatedAt.toISOString(),
        })),
        positions: posRows.map((p) => {
          const q = quotes.get(p.symbol);
          const latest = q?.latest ?? null;
          const mv = latest != null ? r2(latest * p.shares) : null;
          const cost = p.shares * p.avgCost;
          const pnl = mv != null ? r2(mv - cost) : null;
          return {
            strategy: p.strategy,
            strategyLabel: p.strategyLabel,
            symbol: p.symbol,
            symbolName: p.symbolName,
            shares: p.shares,
            avgCost: p.avgCost,
            latestPrice: latest,
            quoteDate: q?.tradeDate ?? null,
            marketValue: mv,
            unrealizedPnl: pnl,
            unrealizedPct:
              pnl != null && cost > 0
                ? Math.round((pnl / cost) * 10000) / 100
                : null,
            source: p.source,
            sourceLabel:
              ORDER_SOURCE_LABELS[p.source as OrderSource] ?? p.source,
          };
        }),
      };
    },
  }),

  getStrategySchedule: defineAction({
    description:
      "Returns the strategy engine's scheduled executions and their next run dates, computed from the trading calendar (the index_history table's actual TAIEX sessions): 定期定額 monthly purchases and ETF 輪動 monthly switches and 再平衡 monthly adjustments all execute at the first trading day of a month, and quarterly rebalancing at the first trading day of Jan/Apr/Jul/Oct. When the target month has no recorded sessions yet, the date is projected as that month's first weekday and flagged estimated (exchange holidays are not yet known for it). Read-only; the mantra simulation's 09:05/12:10/13:20 checkpoints are a separate track and are not part of this schedule.",
    request: z.object({}),
    response: strategyScheduleResponse,
    async handler(
      ctx,
    ): Promise<z.infer<typeof strategyScheduleResponse>> {
      const db = ctx.db<typeof schema>();
      const calRows = await db
        .select({ date: schema.indexHistory.date })
        .from(schema.indexHistory)
        .orderBy(asc(schema.indexHistory.date));
      const calendar = calRows.map((r) => r.date);
      const today = taipeiTodayIso();
      const firstTradingDayOf = (
        ym: string,
      ): { date: string; estimated: boolean } => {
        const actual = calendar.find((d) => d.startsWith(ym));
        if (actual) return { date: actual, estimated: false };
        const [y = 2026, m = 1] = ym.split("-").map(Number);
        for (let day = 1; day <= 7; day++) {
          // Jan 1 is a fixed exchange holiday every year — never
          // project it as a trading day.
          if (m === 1 && day === 1) continue;
          const d = new Date(Date.UTC(y, m - 1, day));
          const dow = d.getUTCDay();
          if (dow >= 1 && dow <= 5) {
            return {
              date: `${ym}-${String(day).padStart(2, "0")}`,
              estimated: true,
            };
          }
        }
        return { date: `${ym}-01`, estimated: true };
      };
      const nextMonthly = (): { date: string; estimated: boolean } => {
        const [ty = 2026, tm = 1] = today.split("-").map(Number);
        for (let k = 0; k < 14; k++) {
          const total = tm - 1 + k;
          const ym = `${ty + Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
          const fd = firstTradingDayOf(ym);
          if (fd.date >= today) return fd;
        }
        return firstTradingDayOf(today.slice(0, 7));
      };
      const nextQuarterly = (): { date: string; estimated: boolean } => {
        const [ty = 2026, tm = 1] = today.split("-").map(Number);
        for (let k = 0; k < 14; k++) {
          const total = tm - 1 + k;
          const month = (total % 12) + 1;
          if (![1, 4, 7, 10].includes(month)) continue;
          const ym = `${ty + Math.floor(total / 12)}-${String(month).padStart(2, "0")}`;
          const fd = firstTradingDayOf(ym);
          if (fd.date >= today) return fd;
        }
        return firstTradingDayOf(today.slice(0, 7));
      };
      const monthly = nextMonthly();
      const quarterly = nextQuarterly();
      return {
        today,
        lastSession: calendar[calendar.length - 1] ?? null,
        schedules: [
          {
            key: "dca_monthly",
            label: "定期定額（每月）",
            rule: "每月第一個交易日開盤，以固定金額買進（定期定額策略的排程買進）",
            nextDate: monthly.date,
            estimated: monthly.estimated,
          },
          {
            key: "rotation_monthly",
            label: "ETF 輪動（每月）",
            rule: "每月底評比成分 ETF 過去回看期間報酬，次一交易日（次月第一個交易日）開盤換股",
            nextDate: monthly.date,
            estimated: monthly.estimated,
          },
          {
            key: "rebalance_monthly",
            label: "再平衡（每月）",
            rule: "每月第一個交易日開盤，把各標的調回目標權重",
            nextDate: monthly.date,
            estimated: monthly.estimated,
          },
          {
            key: "rebalance_quarterly",
            label: "再平衡（每季）",
            rule: "每季第一個交易日（1／4／7／10 月）開盤，把各標的調回目標權重",
            nextDate: quarterly.date,
            estimated: quarterly.estimated,
          },
        ],
      };
    },
  }),

  seedInitialLedger: defineAction({
    description:
      "One-time import of the handed-over initial ledger for this rebuild: the 2026-11-26 opening holdings (16 stocks x 1,000 shares at opening prices, not deducted from cash), the 2026-11-26 and 2026-11-27 daily records with their matched/verdict text verbatim, and the per-mantra outcome rows for those two days; then refreshes quotes and whole-market data. Idempotent: if any positions, trades or daily records already exist it changes nothing and returns ok=false.",
    request: z.object({}),
    response: seedResponse,
    async handler(ctx): Promise<z.infer<typeof seedResponse>> {
      const db = ctx.db<typeof schema>();
      const existingPositions = await db
        .select()
        .from(schema.positions)
        .limit(1);
      const existingDays = await db.select().from(schema.days).limit(1);
      if (existingPositions.length > 0 || existingDays.length > 0) {
        return { ok: false, message: "初始帳本已存在，未重複匯入。" };
      }
      const state = await ensurePortfolioState(ctx);
      const now = new Date();
      for (const h of SEED_OPENING) {
        const name = NAME_BY_SYMBOL.get(h.symbol) ?? h.symbol;
        await db.insert(schema.positions).values({
          symbol: h.symbol,
          name,
          shares: 1000,
          avgCost: h.price,
          updatedAt: now,
        });
        await db.insert(schema.portfolioTrades).values({
          date: "2026-11-26",
          symbol: h.symbol,
          name,
          side: "buy",
          shares: 1000,
          price: h.price,
          amount: round2(1000 * h.price),
          mantra: "",
          note: "開局起始持有（不扣現金）",
          cashAfter: state.cash,
          realizedPnl: null,
        });
      }
      for (const d of SEED_DAYS) {
        await db.insert(schema.days).values({
          date: d.date,
          prevClose: d.prevClose,
          open: d.open,
          high: d.high,
          low: d.low,
          close: d.close,
          changePoints: d.changePoints,
          changePct: d.changePct,
          matched: d.matched,
          verdict: d.verdict,
          note: null,
        });
      }
      for (const s of SEED_MANTRA_STATS) {
        await db.insert(schema.mantraStats).values({
          date: s.date,
          mantra: s.mantra,
          outcome: s.outcome,
        });
      }
      await doRefreshQuote(ctx);
      await doRefreshMarket(ctx);
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `初始帳本已匯入：開局持有 ${SEED_OPENING.length} 筆、每日紀錄 ${SEED_DAYS.length} 筆、口訣判定 ${SEED_MANTRA_STATS.length} 筆。`,
      };
    },
  }),

  getDividendRecords: defineAction({
    description:
      "Returns the user's real dividend receipt records (股息入帳紀錄): every distribution transcribed from a 收益分配通知書 the user supplied — symbol, broker account (帳號一 / 帳號二; blank when the notice does not name one), ex-dividend date, payment date, units held, per-unit amount, gross, deductions, and the net amount actually received — newest payment date first, plus net/gross totals COMBINED across both broker accounts and per-account subtotals. Read-only; never estimates amounts from holdings or calendar forecasts.",
    request: z.object({}),
    response: dividendRecordsResponse,
    async handler(ctx): Promise<z.infer<typeof dividendRecordsResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.dividendRecords)
        .orderBy(desc(schema.dividendRecords.payDate), desc(schema.dividendRecords.id));
      const records = rows.map(dividendRowOut);
      const byAccountMap = new Map<
        string,
        { account: string; count: number; totalNet: number; totalGross: number }
      >();
      for (const r of records) {
        const g = byAccountMap.get(r.account) ?? {
          account: r.account,
          count: 0,
          totalNet: 0,
          totalGross: 0,
        };
        g.count += 1;
        g.totalNet += r.netAmount;
        g.totalGross += r.grossAmount;
        byAccountMap.set(r.account, g);
      }
      return {
        records,
        totalNet: round2(records.reduce((s, r) => s + r.netAmount, 0)),
        totalGross: round2(records.reduce((s, r) => s + r.grossAmount, 0)),
        byAccount: [...byAccountMap.values()].map((g) => ({
          ...g,
          totalNet: round2(g.totalNet),
          totalGross: round2(g.totalGross),
        })),
      };
    },
  }),

  addDividendRecord: defineAction({
    description:
      "Adds one real dividend receipt record from a distribution notice the user transcribes on the Today page: symbol, ex-dividend and payment dates, units held, per-unit amount, gross amount, the notice's deduction lines (withholding tax, NHI supplementary premium, unclaimed add-back, remittance fee), the net amount actually paid, payment method, receiving bank account (as printed, masked), and the income-category breakdown. Amounts are stored exactly as entered — the server does not recompute them from holdings.",
    request: z.object({
      symbol: z.string().trim().min(1).max(10),
      account: z.string().trim().max(20),
      name: z.string().trim().max(40),
      currency: z.string().trim().min(1).max(10),
      exDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      payDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      units: z.number().positive().max(1000000000000),
      perUnit: z.number().nonnegative().max(1000000),
      grossAmount: z.number().nonnegative().max(1000000000000),
      taxWithheld: z.number().nonnegative().max(1000000000000),
      nhiPremium: z.number().nonnegative().max(1000000000000),
      unclaimed: z.number().nonnegative().max(1000000000000),
      fee: z.number().nonnegative().max(1000000000000),
      netAmount: z.number().nonnegative().max(1000000000000),
      paymentMethod: z.string().trim().max(20),
      bankAccount: z.string().trim().max(60),
      breakdown: z
        .array(
          z.object({
            code: z.string().trim().max(10),
            label: z.string().trim().max(40),
            amount: z.number().max(1000000000000),
          }),
        )
        .max(20),
      source: z.string().trim().max(120),
      note: z.string().trim().max(300).nullable(),
    }),
    response: dividendWriteResponse,
    async handler(ctx, args): Promise<z.infer<typeof dividendWriteResponse>> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      // One record per (symbol, ex-date, pay-date, account): the
      // unique index + onConflictDoNothing turns a duplicate entry
      // into a no-op, and the empty RETURNING lets us say so
      // instead of pretending the row was added.
      const inserted = await db
        .insert(schema.dividendRecords)
        .values({
          symbol: args.symbol,
          account: brokerAccountLabel(args.account),
          name: args.name || (NAME_BY_SYMBOL.get(args.symbol) ?? ""),
          currency: args.currency,
          exDate: args.exDate,
          payDate: args.payDate,
          units: args.units,
          perUnit: args.perUnit,
          grossAmount: args.grossAmount,
          taxWithheld: args.taxWithheld,
          nhiPremium: args.nhiPremium,
          unclaimed: args.unclaimed,
          fee: args.fee,
          netAmount: args.netAmount,
          paymentMethod: args.paymentMethod,
          bankAccount: args.bankAccount,
          breakdown: JSON.stringify(args.breakdown),
          source: args.source,
          note: args.note && args.note.length > 0 ? args.note : null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: schema.dividendRecords.id });
      if (inserted.length === 0) {
        return {
          ok: false,
          message: `相同股息入帳紀錄已存在（${args.symbol}，除息日 ${args.exDate}、發放日 ${args.payDate}${args.account ? `、帳戶 ${args.account}` : ""}），未重複新增。`,
        };
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `股息入帳紀錄已新增：${args.symbol} 實收 NT$${args.netAmount}`,
      };
    },
  }),

  deleteDividendRecord: defineAction({
    description:
      "Deletes one dividend receipt record by id (used when a record was entered by mistake). Returns ok=false when no such record exists.",
    request: z.object({ id: z.number().int().positive() }),
    response: dividendWriteResponse,
    async handler(ctx, args): Promise<z.infer<typeof dividendWriteResponse>> {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.dividendRecords)
        .where(eq(schema.dividendRecords.id, args.id))
        .limit(1);
      if (existing.length === 0) {
        return { ok: false, message: "找不到這筆股息入帳紀錄，未刪除。" };
      }
      await db
        .delete(schema.dividendRecords)
        .where(eq(schema.dividendRecords.id, args.id));
      ctx.invalidateQueries();
      return { ok: true, message: "股息入帳紀錄已刪除。" };
    },
  }),

  getRealTrades: defineAction({
    description:
      "Returns the user's manually entered real buy/sell trades (newest first) from the 持股 page form. The holdings overview applies them on top of the opening portfolio positions per account.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      positions: z.array(z.object({
        account: z.string(), code: z.string(), name: z.string(), shares: z.number(),
        averageCost: z.number(), buyFeeCents: z.number(), revision: z.string(), checkpoint: z.boolean(),
      })),
      trades: z.array(
        z.object({
          id: z.number(),
          date: z.string(),
          account: z.string(),
          symbol: z.string(),
          name: z.string(),
          side: z.enum(["buy", "sell"]),
          shares: z.number(),
          price: z.number(),
          amount: z.number(),
          feeCents: z.number(),
          realizedPnl: z.number().nullable(),
          note: z.string().nullable(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.realTrades)
        .orderBy(desc(schema.realTrades.date), desc(schema.realTrades.id));
      return {
        ok: true,
        positions: ctx.personal.positionSnapshot(),
        trades: rows.map((r) => ({
          id: r.id,
          date: r.date,
          account: brokerAccountLabel(r.account),
          symbol: r.symbol,
          name: r.name,
          side: r.side,
          shares: r.shares,
          price: r.price,
          amount: r.amount,
          feeCents: r.feeCents,
          realizedPnl: r.realizedPnl,
          note: r.note,
        })),
      };
    },
  }),

  getHoldingsValueHistory: defineAction({
    description:
      "Returns the daily closing-price history behind the 持股 page's 總市值走勢 chart: for each trade date present in the stored TWSE MIS quote snapshots, the LAST snapshot price of that date for every requested symbol (the day's final recorded quote — the closest stored record to that day's close; for the current date it is the latest quote so far). Dates BEFORE a symbol's first snapshot date are filled with that symbol's Yahoo Finance historical daily closes (the shared 1-year bar-store), so the series reaches back as far as the historical closes go; snapshot-window dates are never filled — a symbol with no snapshot on an in-window date stays absent from that date's closes, and nothing is interpolated or carried forward, so the client totals a day's market value only when every held symbol has a real recorded price that day.",
    request: z.object({
      symbols: z.array(z.string().regex(/^[0-9A-Z]{4,6}$/)).min(1).max(40),
    }),
    response: z.object({
      ok: z.boolean(),
      days: z.array(
        z.object({
          date: z.string(),
          closes: z.record(z.string(), z.number()),
        }),
      ),
    }),
    handler: async (
      ctx,
      args,
    ): Promise<{
      ok: boolean;
      days: Array<{ date: string; closes: Record<string, number> }>;
    }> => {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({
          symbol: schema.quoteSnapshots.symbol,
          tradeDate: schema.quoteSnapshots.tradeDate,
          latest: schema.quoteSnapshots.latest,
        })
        .from(schema.quoteSnapshots)
        .where(
          and(
            inArray(schema.quoteSnapshots.symbol, args.symbols),
            isNotNull(schema.quoteSnapshots.latest),
          ),
        )
        .orderBy(asc(schema.quoteSnapshots.id));
      // Rows arrive in insertion order, so the last write per
      // (date, symbol) is that date's final recorded quote.
      const byDate = new Map<string, Map<string, number>>();
      const firstSnapshotDate = new Map<string, string>();
      for (const r of rows) {
        if (r.latest == null) continue;
        let day = byDate.get(r.tradeDate);
        if (!day) {
          day = new Map<string, number>();
          byDate.set(r.tradeDate, day);
        }
        day.set(r.symbol, r.latest);
        const first = firstSnapshotDate.get(r.symbol);
        if (first == null || r.tradeDate < first)
          firstSnapshotDate.set(r.symbol, r.tradeDate);
      }
      // Backfill BEFORE each symbol's snapshot window with its
      // Yahoo historical daily closes (shared 1-year bar-store),
      // so the chart can start at the earliest date the historical
      // closes reach. Only dates strictly before that symbol's
      // first snapshot date are filled: gaps INSIDE the snapshot
      // window stay missing (no interpolation, no carry-forward),
      // and a symbol whose fetch fails simply keeps its snapshot
      // window only.
      await ensureCorporateActions(ctx);
      await Promise.all(
        args.symbols.map(async (symbol) => {
          let bars: UsYearBar[] = [];
          try {
            bars = await fetchTwYearBars(symbol);
          } catch {
            bars = [];
          }
          if (bars.length === 0) return;
          // Yahoo's raw closes are NOT split-adjusted (00662 still
          // trades on its pre-split scale before the 2026-11 split)
          // while the recorded positions are post-split share
          // counts, so pre-split closes are restated by the split
          // ratio from corporate_actions — split-only, because the
          // snapshot segment likewise uses raw traded prices (no
          // cash-dividend subtraction). Yahoo's series switches
          // scale a few sessions BEFORE the recorded effective
          // date, so the restatement boundary is the seam in the
          // fetched series itself: the last session before the
          // effective date whose close sits ~ratio× the next
          // session's (a real Taiwan session can never move 3×, so
          // the seam test cannot misfire). No seam found → fall
          // back to the recorded effective date.
          const splits = (await getCorporateActions(ctx, symbol))
            .filter(
              (a) =>
                a.kind === "split" &&
                a.ratio != null &&
                a.ratio > 0 &&
                a.actionDate <= (bars[bars.length - 1]?.date ?? ""),
            )
            .sort((a, b) => b.actionDate.localeCompare(a.actionDate));
          const closes = bars.map((b) => b.close);
          for (const s of splits) {
            const ratio = s.ratio ?? 1;
            let seam = -1;
            for (let i = 0; i + 1 < bars.length; i++) {
              const cur = bars[i];
              const nxt = bars[i + 1];
              if (!cur || !nxt || cur.date >= s.actionDate) continue;
              const jump = (closes[i] ?? 0) / (closes[i + 1] ?? 1);
              if (jump > ratio * 0.6 && jump < ratio * 1.5) seam = i;
            }
            for (let i = 0; i < bars.length; i++) {
              const bar = bars[i];
              if (!bar) continue;
              const beforeBoundary =
                seam >= 0 ? i <= seam : bar.date < s.actionDate;
              if (beforeBoundary) closes[i] = (closes[i] ?? 0) / ratio;
            }
          }
          const cutoff = firstSnapshotDate.get(symbol);
          for (let i = 0; i < bars.length; i++) {
            const bar = bars[i];
            const close = closes[i];
            if (!bar || close == null) continue;
            if (cutoff != null && bar.date >= cutoff) continue;
            if (!(close > 0)) continue;
            let day = byDate.get(bar.date);
            if (!day) {
              day = new Map<string, number>();
              byDate.set(bar.date, day);
            }
            if (!day.has(symbol)) day.set(symbol, close);
          }
        }),
      );
      const days = [...byDate.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([date, closes]) => ({
          date,
          closes: Object.fromEntries(closes),
        }));
      return { ok: true, days };
    },
  }),

  addRealTrade: defineAction({
    description:
      "Records one real buy/sell trade the user enters on the 持股 page (account, symbol, side, shares, price, date). The holdings overview applies it on top of the opening portfolio position for that account: buys add shares and re-weight the average cost, sells remove shares at the running average. This is the user's real money record — separate from the mantra paper ledger and the sim accounts.",
    request: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      account: z.string().trim().refine(value => ["帳號一", "帳號二", "主要帳戶", "第二帳戶"].includes(value)),
      symbol: z.string().trim().toUpperCase().regex(/^[0-9][0-9A-Z]{3,9}$/),
      name: z.string().trim().max(40),
      side: z.enum(["buy", "sell"]),
      shares: z.number().int().positive().max(100000000),
      price: z.number().positive().max(1000000),
      feeCents: z.number().int().nonnegative().max(1e12).optional(),
      note: z.string().trim().max(300).nullable(),
    }),
    response: dividendWriteResponse,
    async handler(ctx, args): Promise<z.infer<typeof dividendWriteResponse>> {
      const db = ctx.db<typeof schema>();
      const account = brokerAccountLabel(args.account);
      const amount = round2(args.shares * args.price);
      const feeCents = args.feeCents ?? 0;
      const error = db.transaction((tx) => {
        const later = tx.select().from(schema.realTrades)
          .where(and(eq(schema.realTrades.symbol, args.symbol), gt(schema.realTrades.date, args.date)))
          .all().some(row => brokerAccountLabel(row.account) === account);
        if (later) return "這檔持股已有較晚的交易，請依成交日期順序記錄。";
        const holding = ctx.personal.positionSnapshot()
          .find(row => row.account === account && row.code === args.symbol);
        if (args.side === "sell" && (!holding || args.shares > holding.shares)) return "賣出股數超過目前持有股數。";
        if (args.side === "sell" && feeCents > Math.round(amount * 100)) return "賣出手續費超過成交金額。";
        const released = holding && args.side === "sell"
          ? holding.buyFeeCents - Math.round(holding.buyFeeCents * ((holding.shares - args.shares) / holding.shares)) : 0;
        tx.insert(schema.realTrades).values({
        date: args.date,
        account,
        symbol: args.symbol,
        name: args.name || (NAME_BY_SYMBOL.get(args.symbol) ?? ""),
        side: args.side,
        shares: args.shares,
        price: args.price,
        amount,
        feeCents,
        realizedPnl: args.side === "sell" && holding
          ? round2(amount - feeCents / 100 - args.shares * holding.averageCost - released / 100) : null,
        note: args.note && args.note.length > 0 ? args.note : null,
        }).run();
        return null;
      }, { behavior: "immediate" });
      if (error) return { ok: false, message: error };
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `交易已記錄：${args.account} ${args.side === "buy" ? "買進" : "賣出"} ${args.symbol} ${args.shares} 股 @ ${args.price}`,
      };
    },
  }),

  deleteRealTrade: defineAction({
    description:
      "Deletes one manually entered real trade by id (used when a trade was entered by mistake). Returns ok=false when no such record exists.",
    request: z.object({ id: z.number().int().positive() }),
    response: dividendWriteResponse,
    async handler(ctx, args): Promise<z.infer<typeof dividendWriteResponse>> {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.realTrades)
        .where(eq(schema.realTrades.id, args.id))
        .limit(1);
      const trade = existing[0];
      if (!trade) {
        return { ok: false, message: "找不到這筆交易紀錄，未刪除。" };
      }
      const account = brokerAccountLabel(trade.account);
      const later = db.select().from(schema.realTrades)
        .where(and(eq(schema.realTrades.symbol, trade.symbol), gt(schema.realTrades.id, trade.id)))
        .all().some(row => brokerAccountLabel(row.account) === account);
      if (trade.id <= ctx.personal.checkpointThrough(account, trade.symbol) || later) {
        return { ok: false, message: "這筆交易已計入持股結存，或已有後續交易。請先移除後續交易。" };
      }
      await db
        .delete(schema.realTrades)
        .where(eq(schema.realTrades.id, args.id));
      ctx.invalidateQueries();
      return { ok: true, message: "交易紀錄已刪除。" };
    },
  }),

  seedDividendRecords: defineAction({
    description:
      "Imports configured dividend seed records once per symbol, ex-date and payment date.",
    request: z.object({}),
    response: dividendWriteResponse,
    async handler(ctx): Promise<z.infer<typeof dividendWriteResponse>> {
      const db = ctx.db<typeof schema>();
      let inserted = 0;
      const now = new Date();
      for (const s of SEED_DIVIDEND_RECORDS) {
        // The duplicate check keys on the full unique key,
        // account included: the same fund paying on the same
        // dates into two broker accounts is two records, not one.
        const existing = await db
          .select()
          .from(schema.dividendRecords)
          .where(
            and(
              eq(schema.dividendRecords.symbol, s.symbol),
              eq(schema.dividendRecords.exDate, s.exDate),
              eq(schema.dividendRecords.payDate, s.payDate),
              eq(schema.dividendRecords.account, s.account ?? ""),
            ),
          )
          .limit(1);
        if (existing.length > 0) continue;
        const row = await db
          .insert(schema.dividendRecords)
          .values({
            symbol: s.symbol,
            account: s.account,
            name: s.name,
            currency: s.currency,
            exDate: s.exDate,
            payDate: s.payDate,
            units: s.units,
            perUnit: s.perUnit,
            grossAmount: s.grossAmount,
            taxWithheld: s.taxWithheld,
            nhiPremium: s.nhiPremium,
            unclaimed: s.unclaimed,
            fee: s.fee,
            netAmount: s.netAmount,
            paymentMethod: s.paymentMethod,
            bankAccount: s.bankAccount,
            breakdown: JSON.stringify(s.breakdown),
            source: s.source,
            note: s.note,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing()
          .returning({ id: schema.dividendRecords.id });
        if (row.length > 0) inserted += 1;
      }
      if (inserted === 0) {
        return { ok: false, message: "股息入帳紀錄已存在，未重複匯入。" };
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `股息入帳紀錄已匯入 ${inserted} 筆。`,
      };
    },
  }),

  seedSimAccounts: defineAction({
    description:
      "Open the strategy-comparison paper accounts of the 模擬交易 page (gp_model / DMAC / DCA / buy-and-hold opened 2026-12-02; weekly = 方法 6・週期望值， hht = 方法 7・HHT and bbands = 布林通道策略（方法8・布林帶均值回歸） opened on the day they are first seeded), each with NT$1,000,000 cash and zero shares, and record the mantra account's opening and 2026-12-01 baseline snapshots for its equity curve. Idempotent: existing accounts and snapshots are never overwritten.",
    request: z.object({}),
    response: simWriteResponse,
    async handler(ctx): Promise<z.infer<typeof simWriteResponse>> {
      const { created, problems } = await ensureSimSeed(ctx);
      if (created.length > 0) ctx.invalidateQueries();
      return {
        ok: problems.length === 0,
        message:
          created.length > 0
            ? `模擬交易帳本已建立：${created.join("、")}。${problems.join("、")}`
            : problems.length > 0
              ? problems.join("、")
              : "模擬交易帳本已存在，未重複建立。",
        actions: created,
      };
    },
  }),

  restartMantraAccount: defineAction({
    description: "Archives the original mantra simulation account and starts the comparison account after explicit confirmation.",
    request: z.object({ generation: z.number().int().positive(), confirmed: z.literal(true) }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const restarted = await withSimulationWrite(() => restartMantra(ctx, args.generation));
      ctx.invalidateQueries();
      return {
        ok: restarted,
        message: restarted ? "口訣帳戶已重新開局，舊帳與歷史交易已封存。" : "重新開局未完成：帳戶世代不符，請重新整理後確認帳戶狀態。",
      };
    },
  }),

  restartSimAccount: defineAction({
    description: "Archives one strategy comparison account and starts a new generation after confirmation.",
    request: z.object({
      accountKey: z.enum(["gp_model", "ma_cross", "dca", "buyhold", "weekly", "hht", "bbands"]),
      generation: z.number().int().positive(),
      confirmed: z.literal(true),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const ok = await withSimulationWrite(() => restartSimAccount(ctx, args.accountKey, args.generation));
      ctx.invalidateQueries();
      return { ok, message: ok ? "已重新開局，舊帳與交易已封存。" : "帳戶已更新，請重新整理後再確認。" };
    },
  }),

  getSimAccountArchives: defineAction({
    description: "Lists the archived generations and preserved trades of a simulation account.",
    request: z.object({ accountKey: z.enum(["mantra", "gp_model", "ma_cross", "dca", "buyhold", "weekly", "hht", "bbands"]) }),
    response: z.array(z.object({
      id: z.number(), generation: z.number(), startDate: z.string(), endDate: z.string(),
      openingTotal: z.number(), finalTotal: z.number(), trades: z.array(simTradeOut),
    })),
    handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (args.accountKey === "mantra") {
        return db.select().from(schema.mantraArchives).orderBy(desc(schema.mantraArchives.era)).all()
          .map((archive) => ({
            ...archive,
            generation: archive.era,
            finalTotal: archive.finalTotalAssets,
            trades: db.select().from(schema.portfolioTrades)
              .where(eq(schema.portfolioTrades.era, archive.era))
              .orderBy(desc(schema.portfolioTrades.id)).all()
              .map((trade) => ({ ...trade, checkpoint: "", commission: 0, tax: 0, signal: trade.mantra })),
          }));
      }
      const archives = db.select().from(schema.simAccountArchives)
        .where(eq(schema.simAccountArchives.accountKey, args.accountKey))
        .orderBy(desc(schema.simAccountArchives.generation)).all();
      return archives.map((archive) => ({
        ...archive,
        trades: db.select().from(schema.simTrades)
          .where(eq(schema.simTrades.accountKey, simArchiveKey(archive.id)))
          .orderBy(desc(schema.simTrades.id)).all(),
      }));
    },
  }),

  getSimAccounts: defineAction({
    description:
      "The 模擬交易 page's accounts in two zones: the seven strategy-comparison accounts (gp_model / DMAC / DCA / buy-and-hold — opened 2026-12-02 with NT$1,000,000 cash and zero shares; weekly = 方法 6・週期望值 and hht = 方法 7・HHT — opened with NT$1,000,000 cash on the day they were first seeded, trading only 0050 by their locked TAIEX calls; bbands = 布林通道策略（方法8・布林帶均值回歸） — the strategy library's Bollinger template account, opened the same way, trading only 0050; all seven share the same checkpoints and real-mode costs, and each carries its tunable parameter panel — definitions, active values and change log) and the mantra account （口訣策略， 實盤對照， using sample positions; ranked with the comparison accounts after a confirmed restart — before that it is shown separately and never ranked). Each entry carries live-valued positions, its own trades, its equity curve, return since its own opening, return since the 2026-12-02 common start where applicable, and max drawdown — accounts are never combined.",
    request: z.object({}),
    response: simAccountsResponse,
    async handler(ctx): Promise<z.infer<typeof simAccountsResponse>> {
      const db = ctx.db<typeof schema>();
      // Complete any sim-account restart torn mid-flight before
      // reading (no-op on healthy accounts).
      await repairInterruptedSimRestarts(ctx);
      const quotes = await latestQuoteBySymbol(ctx);
      const pctOf = (v: number, base: number): number | null =>
        base > 0 ? Math.round(((v - base) / base) * 10000) / 100 : null;
      const accounts: z.infer<typeof simAccountOut>[] = [];

      const pf = await loadPortfolio(ctx);
      const mantraSnaps = await db
        .select()
        .from(schema.simSnapshots)
        .where(
          and(
            eq(schema.simSnapshots.accountKey, "mantra"),
            eq(schema.simSnapshots.era, pf.era),
          ),
        )
        .orderBy(asc(schema.simSnapshots.date));
      const mantraCurve = mantraSnaps.map((s) => ({
        date: s.date,
        total: s.totalAssets,
      }));
      if (pf.era === 1) {
        // Era 1 (2026-11-26 opening): shown separately, never
        // ranked; the restart is announced in its rule note.
        accounts.push({
          key: "mantra",
          generation: pf.era,
          label: "方法 2・口訣策略",
          ruleNote:
            "每日 09:05／12:10／13:20 依口訣觀察決定買賣。確認重新開局後，舊帳封存，新帳以現金 NT$1,000,000、零持股加入策略比較。",
          startDate: MANTRA_ERA1_START,
          startingCash: STARTING_CASH,
          openingTotal: pf.openingTotal,
          commonBase: null,
          cash: pf.cash,
          positionsValue: pf.positionsValue,
          totalAssets: pf.totalAssets,
          returnSinceStartPct: pctOf(pf.totalAssets, pf.openingTotal),
          commonReturnPct: null,
          maxDrawdownPct: maxDrawdownPctOf(mantraCurve.map((c) => c.total)),
          tradeCount: pf.trades.filter((t) => t.mantra !== "").length,
          positions: pf.positions,
          trades: pf.trades.map((t) => ({
            id: t.id,
            date: t.date,
            checkpoint: (t.note ?? "").includes("開局") ? "開局" : "",
            symbol: t.symbol,
            name: t.name,
            side: t.side,
            shares: t.shares,
            price: t.price,
            amount: t.amount,
            commission: 0,
            tax: 0,
            cashAfter: t.cashAfter,
            realizedPnl: t.realizedPnl,
            signal: t.mantra
              ? `口訣 ${t.mantra}`
              : (t.note ?? "").includes("開局")
                ? "開局起始持有"
                : "",
            note: t.note,
          })),
          curve: mantraCurve,
          paramDefs: [],
          params: {},
          paramNote: "",
          paramLog: [],
          inComparison: false,
          restartDate: null,
        });
      } else {
        // Era 2 (restart, 2026-12-10): cash-only opening, ranked
        // with the seven comparison accounts on the same starting
        // line. Its curve starts at the restart date; the sealed
        // era-1 curve is not rewritten into it (the era-1 ledger is
        // readable in the archive instead).
        const era2Curve = mantraSnaps.map((s) => ({
          date: s.date,
          total: s.totalAssets,
        }));
        accounts.push({
          key: "mantra",
          generation: pf.era,
          label: "方法 2・口訣策略",
          ruleNote:
            "每日 09:05／12:10／13:20 依口訣觀察決定買賣。新帳由現金 NT$1,000,000、零持股起算，列入策略比較。自選股池子為觀察名單（16 檔核心以外任選最多 10 檔，ETF 在內；池子隨觀察名單增減自動變動）、換股須先全賣空出名額；16 檔核心建立部位後每檔至少保留 1 張。",
          startDate: pf.openDate,
          startingCash: STARTING_CASH,
          openingTotal: STARTING_CASH,
          commonBase: STARTING_CASH,
          cash: pf.cash,
          positionsValue: pf.positionsValue,
          totalAssets: pf.totalAssets,
          returnSinceStartPct: pctOf(pf.totalAssets, STARTING_CASH),
          commonReturnPct: pctOf(pf.totalAssets, STARTING_CASH),
          maxDrawdownPct: maxDrawdownPctOf(era2Curve.map((c) => c.total)),
          tradeCount: pf.trades.filter((t) => t.mantra !== "").length,
          positions: pf.positions,
          trades: pf.trades.map((t) => ({
            id: t.id,
            date: t.date,
            checkpoint: "",
            symbol: t.symbol,
            name: t.name,
            side: t.side,
            shares: t.shares,
            price: t.price,
            amount: t.amount,
            commission: 0,
            tax: 0,
            cashAfter: t.cashAfter,
            realizedPnl: t.realizedPnl,
            signal: t.mantra ? `口訣 ${t.mantra}` : "",
            note: t.note,
          })),
          curve: era2Curve,
          paramDefs: [],
          params: {},
          paramNote: "",
          paramLog: [],
          inComparison: true,
          restartDate: null,
        });
      }

      const accountRows = await db.select().from(schema.simAccounts);
      const simParams = await loadSimAccountParams(ctx);
      const simParamLogRows = await db
        .select()
        .from(schema.simAccountParamLog)
        .orderBy(desc(schema.simAccountParamLog.id))
        .limit(80);
      const simParamBases = {} as Record<
        SimAccountKey,
        Record<string, number>
      >;
      for (const key of SIM_ACCOUNT_KEYS) {
        simParamBases[key] = await simParamBase(ctx, key);
      }
      const watchOrder = new Map(
        ALL_STOCKS.map((s, i) => [s.symbol as string, i]),
      );
      for (const tpl of SIM_TEMPLATE_ACCOUNTS) {
        const acc = accountRows.find((r) => r.key === tpl.key);
        if (!acc) continue;
        const posRows = (await simAccountPositions(ctx, acc.key))
          .filter((p) => p.shares > 0)
          .sort(
            (a, b) =>
              (watchOrder.get(a.symbol) ?? 99) -
              (watchOrder.get(b.symbol) ?? 99),
          );
        const positions: z.infer<typeof simPositionOut>[] = posRows.map(
          (p) => {
            const price = quotes.get(p.symbol)?.latest ?? null;
            const mv =
              price != null
                ? round2(price * p.shares)
                : round2(p.avgCost * p.shares);
            const pnl = round2(mv - p.avgCost * p.shares);
            return {
              symbol: p.symbol,
              name: p.name,
              shares: p.shares,
              avgCost: p.avgCost,
              latestPrice: price,
              marketValue: mv,
              unrealizedPnl: pnl,
              unrealizedPct:
                p.avgCost > 0
                  ? Math.round((pnl / (p.avgCost * p.shares)) * 10000) / 100
                  : null,
            };
          },
        );
        const positionsValue = round2(
          positions.reduce((s, p) => s + p.marketValue, 0),
        );
        const totalAssets = round2(acc.cash + positionsValue);
        const tradeRows = await db
          .select()
          .from(schema.simTrades)
          .where(eq(schema.simTrades.accountKey, acc.key))
          .orderBy(desc(schema.simTrades.id));
        const snaps = await db
          .select()
          .from(schema.simSnapshots)
          .where(eq(schema.simSnapshots.accountKey, acc.key))
          .orderBy(asc(schema.simSnapshots.date));
        const curve = snaps.map((s) => ({
          date: s.date,
          total: s.totalAssets,
        }));
        accounts.push({
          key: acc.key,
          generation: acc.generation,
          label: simDisplayLabel(acc.key, acc.label),
          ruleNote: acc.ruleNote,
          startDate: acc.startDate,
          startingCash: acc.startingCash,
          openingTotal: acc.openingTotal,
          commonBase: acc.openingTotal,
          cash: acc.cash,
          positionsValue,
          totalAssets,
          returnSinceStartPct: pctOf(totalAssets, acc.openingTotal),
          commonReturnPct: pctOf(totalAssets, acc.openingTotal),
          maxDrawdownPct: maxDrawdownPctOf(curve.map((c) => c.total)),
          tradeCount: tradeRows.length,
          positions,
          trades: tradeRows.map((t) => ({
            id: t.id,
            date: t.date,
            checkpoint: t.checkpoint,
            symbol: t.symbol,
            name: t.name,
            side: t.side,
            shares: t.shares,
            price: t.price,
            amount: t.amount,
            commission: t.commission,
            tax: t.tax,
            cashAfter: t.cashAfter,
            realizedPnl: t.realizedPnl,
            signal: t.signal,
            note: t.note,
          })),
          curve,
          paramDefs:
            SIM_PARAM_DEFS[acc.key as SimAccountKey]?.defs ?? [],
          params: simParams[acc.key as SimAccountKey] ?? {},
          paramNote:
            SIM_PARAM_DEFS[acc.key as SimAccountKey]?.note ?? "",
          paramLog: simParamLogRows
            .filter((l) => l.accountKey === acc.key)
            .slice(0, 8)
            .map((l) => ({
              id: l.id,
              source: l.source,
              note: l.note,
              before: sanitizeSimParams(
                acc.key as SimAccountKey,
                parseParamsJson(l.before),
                simParamBases[acc.key as SimAccountKey] ?? {},
              ),
              after: sanitizeSimParams(
                acc.key as SimAccountKey,
                parseParamsJson(l.after),
                simParamBases[acc.key as SimAccountKey] ?? {},
              ),
              createdAt: l.createdAt.toISOString(),
            })),
          inComparison: true,
          restartDate: null,
        });
      }
      return {
        accounts,
        seeded: accountRows.length > 0,
        commonStart: SIM_OPEN_DATE,
      };
    },
  }),

  updateSimAccountParams: defineAction({
    description:
      "Manually sets one 模擬交易 strategy-comparison account's parameters from its panel on the 模擬交易 page: gp_model entry/exit probability thresholds, DMAC fast/slow SMA periods, DCA monthly amount, the weekly account's flat band, the hht account's follow thresholds, and the Bollinger period/multiplier (buy-and-hold has no tunable parameters and returns a no-change message). Values are validated against the account's declared ranges and snapped to its steps server-side; the change is appended to sim_account_param_log with before/after values. Only future checkpoints use the new values — executed trades, snapshots and history are never recomputed.",
    request: z.object({
      accountKey: z.enum([
        "gp_model",
        "ma_cross",
        "dca",
        "buyhold",
        "weekly",
        "hht",
        "bbands",
      ]),
      params: z.record(z.string(), z.number()),
    }),
    response: methodParamWriteResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof methodParamWriteResponse>> {
      const key = args.accountKey as SimAccountKey;
      const def = SIM_PARAM_DEFS[key];
      if (def.defs.length === 0) {
        return {
          ok: true,
          message:
            "買進持有沒有可調參數（開局全數買進 0050 後不再交易，這正是它的定義），本次未變更任何參數。",
        };
      }
      const db = ctx.db<typeof schema>();
      const before = (await loadSimAccountParams(ctx))[key];
      const base = await simParamBase(ctx, key);
      const next = sanitizeSimParams(key, args.params, base);
      const now = new Date();
      const existing = await db
        .select()
        .from(schema.simAccountParams)
        .where(eq(schema.simAccountParams.accountKey, key))
        .limit(1);
      if (existing[0]) {
        await db
          .update(schema.simAccountParams)
          .set({ params: JSON.stringify(next), updatedAt: now })
          .where(eq(schema.simAccountParams.accountKey, key));
      } else {
        await db.insert(schema.simAccountParams).values({
          accountKey: key,
          params: JSON.stringify(next),
          updatedAt: now,
        });
      }
      await db.insert(schema.simAccountParamLog).values({
        accountKey: key,
        source: "manual",
        before: JSON.stringify(before),
        after: JSON.stringify(next),
        note: "模擬交易頁手動調整參數",
      });
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `${def.label}參數已儲存，自下一個交易檢查點起生效（過去已執行的交易與歷史紀錄不重算）。`,
      };
    },
  }),

  runSimCheckpoint: defineAction({
    description:
      "Run one 模擬交易 checkpoint (09:05 / 12:10 / 13:20) for the strategy-comparison paper accounts: refresh quotes, evaluate each account's own strategy with its active panel parameters (gp_model all-in/all-out on 0050 by the technical sub-model probability against its entry/exit thresholds, DMAC per-stock fast/slow crosses to equal-weight targets, DCA its monthly amount into 0050 on the month's first session, buy-and-hold fully into 0050 at its first checkpoint then never, weekly all-in/all-out on 0050 by the Friday-locked 方法 6 weekly call — the mean of the two windows' expected changes against the account's flat band, hht all-in/all-out on 0050 by today's locked 方法 7 HHT call gated by the account's follow thresholds — final lock preferred, preliminary as fallback, data-quality-flagged locks ignored, bbands all-in/all-out on 0050 by the Bollinger mean-reversion rule — its period/multiplier bands on 0050 closes, buy on a cross below the lower band, sell on a cross above the upper band), execute integer-share trades at live prices under the backtest's real-mode costs, and upsert today's equity snapshot for every account including 口訣策略. The mantra account's own trades are NOT made here — they stay with the assistant's mantra checkpoints. No-ops outside a live trading session.",
    request: z.object({
      checkpoint: z.enum(["09:05", "12:10", "13:20"]).optional(),
    }),
    response: simWriteResponse,
    handler: (ctx, args) => withSimulationWrite(async () => {
      await ensureSimSeed(ctx);
      await repairInterruptedSimRestarts(ctx);
      try {
        await doRefreshQuote(ctx);
      } catch {
        // stale quotes are handled by the trade-date guard below
      }
      const db = ctx.db<typeof schema>();
      const quotes = await latestQuoteBySymbol(ctx);
      const idx = quotes.get("t00");
      const today = taipeiNowParts().today;
      if (!idx || idx.tradeDate !== today) {
        return {
          ok: false,
          message: `行情日期為 ${idx?.tradeDate ?? "—"}，非今日 ${today}（非交易日或行情尚未更新），本次檢查點未執行任何交易。`,
          actions: [],
        };
      }
      const nowMinutes = taipeiNowParts().minutes;
      const checkpoint =
        args.checkpoint ??
        (nowMinutes < 11 * 60
          ? "09:05"
          : nowMinutes < 12 * 60 + 45
            ? "12:10"
            : "13:20");
      const actions: string[] = [];
      const accountRows = await db.select().from(schema.simAccounts);
      // Each account's active panel parameters, read once per
      // checkpoint: a saved change steers this and later checkpoints
      // only — past trades are never recomputed.
      const simParams = await loadSimAccountParams(ctx);
      // Per-symbol freshness: a quote only counts as an execution
      // price when it is dated TODAY. A symbol whose newest quote is
      // older (suspension, missing feed) is skipped everywhere —
      // never traded at a stale price — and the skip is reported
      // once per symbol in the run's action lines.
      const priceOf = (symbol: string): number | null => {
        const q = quotes.get(symbol);
        return q && q.tradeDate === today ? q.latest : null;
      };
      const staleNoted = new Set<string>();
      const noteStale = (symbol: string) => {
        if (staleNoted.has(symbol)) return;
        staleNoted.add(symbol);
        const q = quotes.get(symbol);
        actions.push(
          `${symbol}：今日無新價（最新 ${q?.tradeDate || "無報價"}），本次跳過`,
        );
      };
      const staleSymbolsOf = (symbols: string[]): string[] =>
        symbols.filter((s) => {
          const q = quotes.get(s);
          return !q || q.tradeDate !== today || q.latest == null;
        });

      for (const tpl of SIM_TEMPLATE_ACCOUNTS) {
        const acc = accountRows.find((r) => r.key === tpl.key);
        if (!acc) continue;
        try {
          if (tpl.key === "buyhold") {
            // Opening move only: the first checkpoint on/after the
            // start date puts all cash into 0050; never trades again.
            // Only the CURRENT era's trades count — after a manual restart
            // the new era makes its own opening buy.
            const own = await db
              .select()
              .from(schema.simTrades)
              .where(
                and(
                  eq(schema.simTrades.accountKey, acc.key),
                  eq(schema.simTrades.era, acc.generation),
                ),
              )
              .limit(1);
            if (own.length > 0) continue;
            const price = priceOf("0050");
            if (price == null) {
              noteStale("0050");
              continue;
            }
            const line = await simBuy(ctx, acc, {
              date: today,
              checkpoint,
              symbol: "0050",
              price,
              shares: maxAffordableShares(acc.cash, price),
              signal: "買進持有開局：現金全數買進 0050，之後不再交易",
            });
            if (line) actions.push(line);
          } else if (tpl.key === "dca") {
            if (checkpoint !== "09:05") continue;
            const ym = today.slice(0, 7);
            const monthTrades = await db
              .select()
              .from(schema.simTrades)
              .where(
                and(
                  eq(schema.simTrades.accountKey, acc.key),
                  eq(schema.simTrades.era, acc.generation),
                ),
              );
            if (
              monthTrades.some(
                (t) => t.side === "buy" && t.date.startsWith(ym),
              )
            ) {
              continue;
            }
            const hist = await fetchIndexHistory();
            const lastSession = hist[hist.length - 1]?.date ?? null;
            const isFirstSession =
              lastSession == null || lastSession.slice(0, 7) !== ym;
            if (!isFirstSession) continue;
            const price = priceOf("0050");
            if (price == null) {
              noteStale("0050");
              continue;
            }
            const dcaAmount = simParams.dca.dcaAmount ?? 10000;
            const line = await simBuy(ctx, acc, {
              date: today,
              checkpoint,
              symbol: "0050",
              price,
              shares: Math.floor(dcaAmount / price),
              signal: `DCA 月投：每月第一個交易日固定 NT$${dcaAmount.toLocaleString("zh-TW")} 買進 0050`,
            });
            if (line) actions.push(line);
          } else if (tpl.key === "ma_cross") {
            // Equal-weight target across the 21-symbol pool, valued
            // once per checkpoint from live quotes.
            const dmacFast = simParams.ma_cross.fastPeriod ?? 10;
            const dmacSlow = simParams.ma_cross.slowPeriod ?? 50;
            const positions = await simAccountPositions(ctx, acc.key);
            let equity = acc.cash;
            for (const p of positions) {
              if (p.shares <= 0) continue;
              equity += (priceOf(p.symbol) ?? p.avgCost) * p.shares;
            }
            const targetValue = equity / ALL_STOCKS.length;
            for (const s of ALL_STOCKS) {
              const price = priceOf(s.symbol);
              if (price == null) {
                noteStale(s.symbol);
                continue;
              }
              const rows = (await yahooDailyCloses(s.symbol)).filter(
                (r) => r.date < today,
              );
              const closes = rows.map((r) => r.close);
              if (closes.length < dmacSlow + 1) continue;
              const fastPrev = smaOf(closes, dmacFast);
              const slowPrev = smaOf(closes, dmacSlow);
              const withNow = [...closes, price];
              const fastNow = smaOf(withNow, dmacFast);
              const slowNow = smaOf(withNow, dmacSlow);
              if (
                fastPrev == null ||
                slowPrev == null ||
                fastNow == null ||
                slowNow == null
              ) {
                continue;
              }
              if (fastPrev <= slowPrev && fastNow > slowNow) {
                const held =
                  positions.find((p) => p.symbol === s.symbol)?.shares ?? 0;
                const want = Math.floor(
                  (targetValue - held * price) / price,
                );
                if (want <= 0) continue;
                const line = await simBuy(ctx, acc, {
                  date: today,
                  checkpoint,
                  symbol: s.symbol,
                  price,
                  shares: want,
                  signal: `DMAC 黃金交叉（SMA${dmacFast} ${fastNow.toFixed(2)} 上穿 SMA${dmacSlow} ${slowNow.toFixed(2)}）：買進至等權重目標`,
                });
                if (line) actions.push(line);
              } else if (fastPrev >= slowPrev && fastNow < slowNow) {
                const line = await simSell(ctx, acc, {
                  date: today,
                  checkpoint,
                  symbol: s.symbol,
                  price,
                  shares: null,
                  signal: `DMAC 死亡交叉（SMA${dmacFast} ${fastNow.toFixed(2)} 下穿 SMA${dmacSlow} ${slowNow.toFixed(2)}）：全數賣出`,
                });
                if (line) actions.push(line);
              }
            }
          } else if (tpl.key === "gp_model") {
            const hist = await fetchIndexHistory();
            if (hist.length < 30) continue;
            const prob = techProbability(hist, hist.length - 1);
            const probTxt = `技術子模型上漲機率 ${prob.toFixed(1)}%`;
            const price = priceOf("0050");
            if (price == null) {
              noteStale("0050");
              continue;
            }
            const gpEntry = simParams.gp_model.gpEntry ?? 55;
            const gpExit = simParams.gp_model.gpExit ?? 45;
            if (prob >= gpEntry) {
              const line = await simBuy(ctx, acc, {
                date: today,
                checkpoint,
                symbol: "0050",
                price,
                shares: maxAffordableShares(acc.cash, price),
                signal: `${probTxt} ≥ ${gpEntry}%：現金全數買進 0050`,
              });
              if (line) actions.push(line);
            } else if (prob <= gpExit) {
              const line = await simSell(ctx, acc, {
                date: today,
                checkpoint,
                symbol: "0050",
                price,
                shares: null,
                signal: `${probTxt} ≤ ${gpExit}%：0050 全數賣出轉現金`,
              });
              if (line) actions.push(line);
            }
          } else if (tpl.key === "weekly") {
            // 方法 6・週期望值： this week's position follows the
            // weekly lock made last Friday for the week ending this
            // Friday (targetWeekEnd = this week's Friday). The
            // account's direction is the MEAN of the two windows'
            // expected weekly changes (3-month and 6-month),
            // classified with the account's flat band (panel
            // parameter, defaulting to 方法 6's ±0.3% band):
            // mean up → hold 0050, mean down → cash, flat or a
            // missing window keeps the current position. The two
            // windows themselves are still computed and scored
            // separately for 方法 6's own prediction record; only
            // this account averages them. Evaluated at every
            // checkpoint — after the first trade of the week the
            // account is already in the target state, so later
            // checkpoints no-op until next Friday's lock takes
            // effect.
            const weekEnd = fridayOfWeek(today);
            const lockRows = await db
              .select()
              .from(schema.weeklyPredictions)
              .where(eq(schema.weeklyPredictions.targetWeekEnd, weekEnd));
            if (lockRows.length > 0) {
              // The account's own flat band (panel parameter; until
              // the account stores one, loadSimAccountParams falls
              // back to 方法 6's active flat band).
              const band = simParams.weekly.flatBand ?? FLAT_BAND;
              const meanExpected =
                lockRows.reduce((s, r) => s + r.expectedPct, 0) /
                lockRows.length;
              const dir =
                meanExpected > band
                  ? "up"
                  : meanExpected < -band
                    ? "down"
                    : "flat";
              if (dir !== "flat") {
                const price = priceOf("0050");
                if (price == null) noteStale("0050");
                if (price != null) {
                  const detail = lockRows
                    .slice()
                    .sort((a, b) => a.windowDays - b.windowDays)
                    .map(
                      (r) =>
                        `${weeklyWindowLabel(r.windowDays)}期望 ${r.expectedPct >= 0 ? "+" : ""}${r.expectedPct.toFixed(2)}%`,
                    )
                    .join("；");
                  const avgTxt = `兩窗口平均 ${meanExpected >= 0 ? "+" : ""}${meanExpected.toFixed(2)}%（±${band}% 持平帶判${dir === "up" ? "偏漲" : "偏跌"}）`;
                  if (dir === "up") {
                    const line = await simBuy(ctx, acc, {
                      date: today,
                      checkpoint,
                      symbol: "0050",
                      price,
                      shares: maxAffordableShares(acc.cash, price),
                      signal: `方法 6週鎖定（目標週五 ${weekEnd}）：${detail}；${avgTxt} → 現金全數買進 0050`,
                    });
                    if (line) actions.push(line);
                  } else {
                    const line = await simSell(ctx, acc, {
                      date: today,
                      checkpoint,
                      symbol: "0050",
                      price,
                      shares: null,
                      signal: `方法 6週鎖定（目標週五 ${weekEnd}）：${detail}；${avgTxt} → 0050 全數賣出轉現金`,
                    });
                    if (line) actions.push(line);
                  }
                }
              }
            }
          } else if (tpl.key === "hht") {
            // 方法 7・HHT: today's position follows today's locked
            // HHT call — the 07:30 final lock when present, else
            // last night's 21:30 preliminary. Data-quality-flagged
            // locks are never traded on; no lock for today → no
            // trade. Flat keeps the current position. The account's
            // own follow thresholds (panel parameters) gate the
            // trade on top of the lock: an up lock whose probability
            // is below the buy threshold, or a down lock above the
            // sell threshold, leaves the position unchanged (a lock
            // without a recorded probability follows direction only).
            const lockRows = await db
              .select()
              .from(schema.methodPredictions)
              .where(
                and(
                  eq(schema.methodPredictions.method, "hht"),
                  eq(schema.methodPredictions.date, today),
                  isNull(schema.methodPredictions.dataQuality),
                ),
              );
            const lock =
              lockRows.find((r) => r.kind === "final") ??
              lockRows.find((r) => r.kind === "preliminary") ??
              null;
            const hhtBuyTh = simParams.hht.buyThreshold ?? 55;
            const hhtSellTh = simParams.hht.sellThreshold ?? 45;
            const gatedOut =
              lock != null &&
              lock.probability != null &&
              ((lock.direction === "up" && lock.probability < hhtBuyTh) ||
                (lock.direction === "down" &&
                  lock.probability > hhtSellTh));
            if (lock && lock.direction !== "flat" && !gatedOut) {
              const price = priceOf("0050");
              if (price == null) noteStale("0050");
              if (price != null) {
                const probTxt =
                  lock.probability != null
                    ? `上漲機率 ${lock.probability.toFixed(1)}%`
                    : "機率未記錄";
                const kindTxt =
                  lock.kind === "final" ? "定案" : "初估";
                if (lock.direction === "up") {
                  const line = await simBuy(ctx, acc, {
                    date: today,
                    checkpoint,
                    symbol: "0050",
                    price,
                    shares: maxAffordableShares(acc.cash, price),
                    signal: `方法 7 HHT ${today} ${kindTxt}偏漲（${probTxt}，跟進門檻 ≥${hhtBuyTh}%）：現金全數買進 0050`,
                  });
                  if (line) actions.push(line);
                } else if (lock.direction === "down") {
                  const line = await simSell(ctx, acc, {
                    date: today,
                    checkpoint,
                    symbol: "0050",
                    price,
                    shares: null,
                    signal: `方法 7 HHT ${today} ${kindTxt}偏跌（${probTxt}，跟進門檻 ≤${hhtSellTh}%）：0050 全數賣出轉現金`,
                  });
                  if (line) actions.push(line);
                }
              }
            }
          } else if (tpl.key === "bbands") {
            // 策略庫「布林通道策略（方法8・布林帶均值回歸）」範本 (bbandsSeries, population
            // sd — the same columns the backtest template trades):
            // entries = close crossed BELOW the lower band, exits =
            // close crossed ABOVE the upper band. Bands come from
            // 0050's own daily closes; the cross is judged with the
            // checkpoint's live price as the current bar, the same
            // prev/now pattern as DMAC above. All-in / all-out like
            // the other single-symbol accounts.
            const rows = (await yahooDailyCloses("0050")).filter(
              (r) => r.date < today,
            );
            const closes = rows.map((r) => r.close);
            const price = priceOf("0050");
            const bbPeriod = simParams.bbands.bbPeriod ?? 20;
            const bbMult = simParams.bbands.bbMult ?? 2;
            if (price == null) noteStale("0050");
            if (price != null && closes.length >= bbPeriod + 1) {
              const prevBb = bbandsSeries(closes, bbPeriod, bbMult);
              const nowBb = bbandsSeries(
                [...closes, price],
                bbPeriod,
                bbMult,
              );
              const lastClose = closes[closes.length - 1] ?? NaN;
              const prevLower =
                prevBb.lower[prevBb.lower.length - 1] ?? NaN;
              const prevUpper =
                prevBb.upper[prevBb.upper.length - 1] ?? NaN;
              const nowLower = nowBb.lower[nowBb.lower.length - 1] ?? NaN;
              const nowUpper = nowBb.upper[nowBb.upper.length - 1] ?? NaN;
              const nowMid = nowBb.mid[nowBb.mid.length - 1] ?? NaN;
              if (
                [prevLower, prevUpper, nowLower, nowUpper, nowMid].every(
                  Number.isFinite,
                )
              ) {
                const bandTxt = `${bbPeriod} 日・${bbMult}σ（上軌 ${nowUpper.toFixed(2)}／中軌 ${nowMid.toFixed(2)}／下軌 ${nowLower.toFixed(2)}）`;
                if (lastClose >= prevLower && price < nowLower) {
                  const line = await simBuy(ctx, acc, {
                    date: today,
                    checkpoint,
                    symbol: "0050",
                    price,
                    shares: maxAffordableShares(acc.cash, price),
                    signal: `布林通道策略（方法8・布林帶均值回歸）：價格 ${price} 下穿下軌（${bandTxt}）→ 現金全數買進 0050`,
                  });
                  if (line) actions.push(line);
                } else if (lastClose <= prevUpper && price > nowUpper) {
                  const line = await simSell(ctx, acc, {
                    date: today,
                    checkpoint,
                    symbol: "0050",
                    price,
                    shares: null,
                    signal: `布林通道策略（方法8・布林帶均值回歸）：價格 ${price} 上穿上軌（${bandTxt}）→ 0050 全數賣出轉現金`,
                  });
                  if (line) actions.push(line);
                }
              }
            }
          }
        } catch (e) {
          actions.push(
            `${tpl.label}：本檢查點評估失敗（${e instanceof Error ? e.message : String(e)}），未交易。`,
          );
        }
      }

      // Daily equity snapshots for every account (upserted per day;
      // the 13:20 run leaves the day's near-close values). A
      // snapshot valued with any stale (not-today) or missing quote
      // is flagged stale with the offending symbols listed, instead
      // of silently presenting old prices as today's totals.
      const pf = await loadPortfolio(ctx);
      const mantraStale = staleSymbolsOf(pf.positions.map((p) => p.symbol));
      await upsertSimSnapshot(
        ctx,
        "mantra",
        today,
        pf.cash,
        pf.positionsValue,
        pf.totalAssets,
        pf.era,
        mantraStale.length > 0,
        mantraStale,
      );
      const freshRows = await db.select().from(schema.simAccounts);
      for (const acc of freshRows) {
        const posRows = await simAccountPositions(ctx, acc.key);
        let positionsValue = 0;
        const heldSymbols: string[] = [];
        for (const p of posRows) {
          if (p.shares <= 0) continue;
          heldSymbols.push(p.symbol);
          const price = priceOf(p.symbol);
          positionsValue += (price ?? p.avgCost) * p.shares;
        }
        positionsValue = round2(positionsValue);
        const accStale = staleSymbolsOf(heldSymbols);
        await upsertSimSnapshot(
          ctx,
          acc.key,
          today,
          acc.cash,
          positionsValue,
          round2(acc.cash + positionsValue),
          acc.generation,
          accStale.length > 0,
          accStale,
        );
      }
      if (actions.length > 0) ctx.invalidateQueries();
      return {
        ok: true,
        message:
          actions.length > 0
            ? `${today} ${checkpoint} 檢查點完成：${actions.length} 筆交易。`
            : `${today} ${checkpoint} 檢查點完成：各帳本訊號未觸發交易，已更新總值快照。`,
        actions,
      };
    }),
  }),

  recordSimTrade: defineAction({
    description:
      "Assistant-only manual correction for the 模擬交易 strategy-comparison paper accounts (deliberately no form on the page): record one buy or sell of integer shares in one account (gp_model / ma_cross / dca / buyhold / weekly / hht / bbands) at a stated price on a stated date, under the sim accounts' real-mode costs (commission 0.1425% x 0.6, min NT$20, folded into the buy cost basis; sell tax 0.3% stocks / 0.1% ETFs; sells cannot exceed shares held before that date's buys), then refresh that date's equity snapshot for the account — positions valued at the trade price for the traded symbol and that date's closes for the rest. Exists to repair omissions such as a monthly DCA buy missed because the account opened after the month's first session. The mantra account is never writable here.",
    request: z.object({
      accountKey: z.enum(["gp_model", "ma_cross", "dca", "buyhold", "weekly", "hht", "bbands"]),
      symbol: z.string().min(1).max(10),
      side: z.enum(["buy", "sell"]),
      shares: z.number().int().positive().max(10000000),
      price: z.number().positive().max(1000000),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      checkpoint: z.string().max(10).optional(),
      signal: z.string().max(200).optional(),
      note: z.string().max(500).optional(),
    }),
    response: simWriteResponse,
    handler: (ctx, args) => withSimulationWrite(async () => {
      await ensureSimSeed(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.simAccounts)
        .where(eq(schema.simAccounts.key, args.accountKey))
        .limit(1);
      const account = rows[0];
      if (!account) {
        return {
          ok: false,
          message: `找不到模擬帳本「${args.accountKey}」，未記錄。`,
          actions: [],
        };
      }
      if (!TRADABLE_SYMBOLS.has(args.symbol)) {
        return {
          ok: false,
          message: `標的 ${args.symbol} 不在 21 檔標的池內，未記錄。`,
          actions: [],
        };
      }
      const checkpoint = args.checkpoint ?? "補登";
      const signal = args.signal ?? "手動補登";
      const note = args.note ?? null;
      const line =
        args.side === "buy"
          ? await simBuy(ctx, account, {
              date: args.date,
              checkpoint,
              symbol: args.symbol,
              price: args.price,
              shares: args.shares,
              signal,
              note,
            })
          : await simSell(ctx, account, {
              date: args.date,
              checkpoint,
              symbol: args.symbol,
              price: args.price,
              shares: args.shares,
              signal,
              note,
            });
      if (!line) {
        return {
          ok: false,
          message:
            args.side === "buy"
              ? "買進未執行：現金不足，或同日同時點同檔已有買進紀錄。"
              : "賣出未執行：無可賣持股（當日買進的股數不可當沖），或同日同時點同檔已有賣出紀錄。",
          actions: [],
        };
      }
      // Refresh the trade date's equity snapshot so the account's
      // curve reflects the correction: the traded symbol at the
      // trade price, other positions at that date's closes (average
      // cost when no close is available for the date).
      const positions = await simAccountPositions(ctx, account.key);
      let positionsValue = 0;
      for (const p of positions) {
        if (p.shares <= 0) continue;
        const px =
          p.symbol === args.symbol
            ? args.price
            : ((await closePriceOn(ctx, p.symbol, args.date)) ?? p.avgCost);
        positionsValue += px * p.shares;
      }
      positionsValue = round2(positionsValue);
      await upsertSimSnapshot(
        ctx,
        account.key,
        args.date,
        account.cash,
        positionsValue,
        round2(account.cash + positionsValue),
        account.generation,
      );
      ctx.invalidateQueries();
      return { ok: true, message: `補登完成：${line}`, actions: [line] };
    }),
  }),
} satisfies ActionsModule;
