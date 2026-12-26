import { quoteCodes } from "./services/universe";
import {
  ALL_STOCKS,
  HOLDING_SYMBOLS,
  NAME_BY_SYMBOL,
  SIM_ONLY_STOCKS,
  WATCHLIST_STOCKS,
  ensurePortfolioState,
  latestQuoteBySymbol,
  loadMantraStats,
  loadMarket,
  loadQuoteHealth,
  mantraStatOut,
  marketOut,
  portfolioOut,
  portfolioTradeOut,
  quoteHealthOut,
  quoteOut,
  quoteTimestampMs,
  round2,
  taipeiNowParts,
  toPortfolioTradeOut,
} from "./shared-market-runtime";
import {
  type Ctx,
  z,
} from "./runtime";
import * as schema from "./schema";
import {
  and,
  desc,
  eq,
} from "drizzle-orm";
import { loadPortfolio } from "./market-portfolio-archive";

// Simulation-write serialization (self-hosted): restart / checkpoint
// / manual sim-trade entry points run one at a time so two writers
// can never interleave a ledger flip with a checkpoint's trades.
// Applied once, in wrapActionsWithStoreCtx, to SIM_WRITE_ACTIONS —
// handlers must not wrap themselves again (the inner call would
// queue behind the outer one and deadlock).
let simulationWrites: Promise<unknown> = Promise.resolve();

export function withSimulationWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = simulationWrites.then(operation);
  simulationWrites = result.catch(() => {});
  return result;
}

export const SIM_WRITE_ACTIONS = new Set([
  "restartMantraAccount",
  "restartSimAccount",
  "runSimCheckpoint",
  "recordSimTrade",
]);

// Legacy self-hosted archive storage moved a closed generation's
// sim trades/positions/snapshots under this account key; current
// rows keep the account key and split by era. Archive reads accept
// both so pre-migration generations stay readable.
export function simArchiveKey(id: number): string {
  return `archive:${id}`;
}
const MIN_HOLDING_SHARES = 1_000;
// Mantra free-pick slots held at once: 10, with the pick pool
// widened (2026-12-10, user decision) to every non-core name on
// the watchlist (MANTRA_PICK_SYMBOLS below).
const MAX_PICK_SLOTS = 10;
type StockSymbol = (typeof ALL_STOCKS)[number]["symbol"];
export const STOCK_SYMBOLS = ALL_STOCKS.map((s) => s.symbol) as [
  StockSymbol,
  ...StockSymbol[],
];
const TRADABLE_SYMBOLS = new Set<string>(STOCK_SYMBOLS);
// The mantra ledger's free-pick pool, DERIVED from the watchlist
// (user clarification 2026-12-10): the watchlist is variable, so
// the pool is computed as WATCHLIST_STOCKS minus the 16 core
// holdings — never a fixed candidate list or a fixed-size
// universe. Adding or removing a watchlist name changes this pool
// automatically. Core holdings never consume pick slots; they
// keep their own min-1-lot rule.
const MANTRA_PICK_SYMBOLS = new Set<string>(
  WATCHLIST_STOCKS.filter((s) => !HOLDING_SYMBOLS.has(s.symbol)).map(
    (s) => s.symbol,
  ),
);
export const SIM_TRADABLE_SYMBOLS = new Set<string>([
  ...TRADABLE_SYMBOLS,
  ...SIM_ONLY_STOCKS.map((s) => s.symbol),
]);
const DEFAULT_BUY_SHARES = 1_000;

const dayOut = z.object({
  id: z.number(),
  date: z.string(),
  // Mantra account generation the day belongs to (era 1 from
  // 2026-12-09); rows from the cleared original era are marked
  // era 0, and history rows keep their own era.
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

const improvedMantraOut = z.object({
  id: z.number(),
  text: z.string(),
  note: z.string().nullable(),
  createdAt: z.string(),
});

export const predictionOut = z.object({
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

export const ledgerResponse = z.object({
  days: z.array(dayOut),
  quoteHealth: quoteHealthOut,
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

export type Ledger = z.infer<typeof ledgerResponse>;

export async function loadMarketPredictions(ctx: Ctx): Promise<Ledger["predictions"]> {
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

export async function loadLedger(ctx: Ctx): Promise<Ledger> {
  const db = ctx.db<typeof schema>();
  const dayRows = await db
    .select()
    .from(schema.days)
    .orderBy(desc(schema.days.date));

  const quotesBySymbol = await latestQuoteBySymbol(ctx);
  const quotes = quoteCodes(ctx).map((symbol) =>
    quotesBySymbol.get(symbol),
  ).filter((q): q is z.infer<typeof quoteOut> => q != null);
  const portfolio = await loadPortfolio(ctx, quotesBySymbol);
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
  const predictionRows = await db
    .select()
    .from(schema.marketPredictions)
    .orderBy(desc(schema.marketPredictions.date));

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
    quoteHealth: await loadQuoteHealth(ctx, quotesBySymbol),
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
    predictions: predictionRows.map((p) => ({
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
    })),
  };
}

// Shared freshness gate for every prediction lock: when the stored
// index history ends more than 14 days before Taipei today, the
// data feed is presumed stalled and locking is refused (the caller
// retries after the next refresh). Returns the refusal message, or
// null when the history is fresh enough.
export function historyFreshnessError(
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

/** Server-side freshness gate for simulated trades. Returns the
 *  refusal reason, or null when the trade may proceed:
 *  - date < today: a historical record — always allowed, never
 *    rewritten by the gate.
 *  - date > today: refused (no future-dated paper trades).
 *  - date = today: refused while the anchor quote is stale, the
 *    traded symbol has no quote dated today, the session has not
 *    opened, or the symbol's stored row was not refreshed within
 *    15 minutes intraday (its batch died while others landed).
 *  00631L has no watchlist quote (sim-only, STOCK_DAY closes), so
 *  only the anchor verdict applies to it. */
export async function quoteTradeGateError(
  ctx: Ctx,
  args: { date: string; symbol?: string },
): Promise<string | null> {
  const now = taipeiNowParts();
  if (args.date < now.today) return null;
  if (args.date > now.today) {
    return `交易日期 ${args.date} 晚於今日 ${now.today}，未執行模擬交易。`;
  }
  const quotes = await latestQuoteBySymbol(ctx);
  const health = await loadQuoteHealth(ctx, quotes);
  const stamp =
    health.tradeDate != null
      ? `${health.tradeDate} ${health.tradeTime ?? ""}`.trim()
      : "無報價";
  if (health.stale) {
    return `報價過期，未執行模擬交易：${health.staleReason ?? "報價未更新"}（目前來源 ${health.sourceLabel}，報價 ${stamp}；連續刷新失敗 ${health.consecutiveFailures} 次${health.lastFailureReason ? `，原因：${health.lastFailureReason}` : ""}）。待新報價取得後再判讀交易。`;
  }
  if (health.sessionState === "pre_open") {
    return `尚未開盤（盤前報價為上一交易日收盤 ${stamp}，來源 ${health.sourceLabel}），今日模擬交易未執行，待開盤取得今日報價後再判讀。`;
  }
  if (health.sessionState === "non_trading_day") {
    return `今日為非交易日（報價為上一交易日收盤 ${stamp}），模擬交易未執行。`;
  }
  if (args.symbol && args.symbol !== "00631L") {
    const q = quotes.get(args.symbol);
    if (!q || q.tradeDate !== now.today || q.latest == null) {
      return `${args.symbol} 今日報價尚未取得（最新 ${q ? `${q.tradeDate} ${q.tradeTime}` : "無報價"}，來源 ${q?.sourceLabel ?? health.sourceLabel}），未執行模擬交易，不以舊價成交。`;
    }
    if (health.sessionState === "intraday") {
      const fetchedAgeMinutes =
        (now.nowMs - Date.parse(q.fetchedAt)) / 60000;
      if (fetchedAgeMinutes > 15) {
        return `${args.symbol} 報價未在近 15 分鐘內更新（報價 ${q.tradeDate} ${q.tradeTime}，來源 ${q.sourceLabel}，該檔刷新批次可能失敗），未執行模擬交易。`;
      }
      // A Yahoo-filled row is freshly fetched but its quote time
      // is the delayed feed's (~20 minutes behind): freshly
      // fetched is not fresh. MIS rows keep the fetchedAt test
      // only, since an illiquid symbol's last trade may lag while
      // its channel is live.
      const tradeMs = quoteTimestampMs(q.tradeDate, q.tradeTime);
      if (
        q.source === "yahoo" &&
        tradeMs != null &&
        (now.nowMs - tradeMs) / 60000 > 5
      ) {
        return `${args.symbol} 目前只有 Yahoo Finance 延遲報價（${q.tradeDate} ${q.tradeTime}，落後約 ${Math.round((now.nowMs - tradeMs) / 60000)} 分鐘），未執行模擬交易，不以延遲價成交。`;
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Trade execution (ported rules)
// ---------------------------------------------------------------------------

type ExecResult = {
  ok: boolean;
  message: string;
  trade: z.infer<typeof portfolioTradeOut> | null;
};

export async function executeBuy(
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
  // executing twice. This pre-check is only the fast path: it is
  // TOCTOU under concurrency, so the real guard is the trade-row
  // insert below, which runs BEFORE any position / cash write
  // (there is no db.transaction to wrap the three writes). The
  // unique index on that key plus onConflictDoNothing makes the
  // insert the claim: an empty RETURNING means a concurrent
  // duplicate already recorded this trade, and this call fails
  // without moving position or cash.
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

  // Claim first: insert the trade row before touching position or
  // cash. Empty RETURNING = a concurrent duplicate won the unique
  // key; fail here so money never moves twice for one recorded
  // trade. Only the claim winner moves position and cash below; a
  // crash between the claim and those writes is rebuilt from the
  // trade rows by repairMantraLedgerIfTorn on the next read.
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
      era: state.era,
    })
    .onConflictDoNothing()
    .returning();
  const row = inserted[0];
  if (!row) {
    return {
      ok: false,
      message: `${args.date} 買入 ${args.symbol}（口訣 ${args.mantra || "—"}）已由並行請求記錄，本次未重複買入、未再次扣款。`,
      trade: null,
    };
  }
  const foldIntoPosition = async (
    pos: typeof schema.positions.$inferSelect,
  ): Promise<void> => {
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
  };
  const existing = await db
    .select()
    .from(schema.positions)
    .where(eq(schema.positions.symbol, args.symbol))
    .limit(1);
  const pos = existing[0];
  if (pos) {
    await foldIntoPosition(pos);
  } else {
    try {
      await db.insert(schema.positions).values({
        symbol: args.symbol,
        name,
        shares,
        avgCost: args.price,
        updatedAt: now,
      });
    } catch {
      // A concurrent buy of the same new symbol created the row
      // first (unique symbol): fold into it instead of failing
      // after the trade claim.
      const fresh = await db
        .select()
        .from(schema.positions)
        .where(eq(schema.positions.symbol, args.symbol))
        .limit(1);
      const appeared = fresh[0];
      if (!appeared) throw new Error("executeBuy: position insert failed");
      await foldIntoPosition(appeared);
    }
  }
  await db
    .update(schema.portfolioState)
    .set({ cash: cashAfter, updatedAt: now })
    .where(eq(schema.portfolioState.id, 1));
  return {
    ok: true,
    message: `買入 ${args.symbol} ${shares.toLocaleString("zh-TW")} 股 @ ${args.price}，金額 NT$${amount.toLocaleString("zh-TW")}，現金餘額 NT$${cashAfter.toLocaleString("zh-TW")}。`,
    trade: toPortfolioTradeOut(row),
  };
}

export async function executeSell(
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
  // instead of selling twice. Pre-check only — the trade-row
  // insert below is the actual claim and runs before any
  // position / cash write.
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
  const isCoreHolding = HOLDING_SYMBOLS.has(args.symbol);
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

  // Claim first, mirroring executeBuy: insert the trade row
  // before touching position or cash. Empty RETURNING = a
  // concurrent duplicate won the unique key; fail here so the
  // sale is never credited twice. Only the claim winner moves
  // position and cash below; a crash between the claim and those
  // writes is rebuilt from the trade rows by
  // repairMantraLedgerIfTorn on the next read.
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
      era: state.era,
    })
    .onConflictDoNothing()
    .returning();
  const row = inserted[0];
  if (!row) {
    return {
      ok: false,
      message: `${args.date} 賣出 ${args.symbol}（口訣 ${args.mantra || "—"}）已由並行請求記錄，本次未重複賣出、未再次入帳。`,
      trade: null,
    };
  }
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
  const lockNote =
    boughtToday > 0
      ? `（今日買進的 ${boughtToday.toLocaleString("zh-TW")} 股不當沖，今天不賣，最快次一交易日可賣）`
      : "";
  return {
    ok: true,
    message: `賣出 ${args.symbol} ${shares.toLocaleString("zh-TW")} 股 @ ${args.price}，金額 NT$${amount.toLocaleString("zh-TW")}，已實現損益 NT$${realizedPnl.toLocaleString("zh-TW")}，現金餘額 NT$${cashAfter.toLocaleString("zh-TW")}。${lockNote}`,
    trade: toPortfolioTradeOut(row),
  };
}
