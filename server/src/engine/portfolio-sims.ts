// engine/portfolio-sims — DCA／股息再投資／多資產輪動與再平衡模擬（P2 自 engine.ts 拆出）。
import { type Bars, finiteOr, finiteOrZero, forwardFillFinite, positionValue } from "./foundation";
import { type TickKind, roundToTickPrice } from "./market-rules";
import { AvgCostBook, type CostSummary, EXECUTION_THRESHOLDS, OrderBook, type RealModeOptions, type SimOptions, type SimOrder, type SimResult, type SimTrade, computeFill, execBuyOrder, execSellOrder, fillNote, markOpenTrade, settlementRuleOf, simulateBuyHold, tradePnl } from "./simulation";

// ---------------------------------------------------------------------------
// Phase-4 simulators: scheduled purchases (DCA), dividend reinvestment,
// and multi-asset portfolios (ETF rotation / fixed-weight rebalancing).
// These are Portfolio.from_orders equivalents: instead of signal
// columns they execute a schedule of dated orders. Buys that model
// real-world scheduled investing （定期定額 / 配息再投入） use odd
// lots in WHOLE shares (Taiwan has no fractional shares; the
// unspent remainder stays in cash) — only the index uses fractional
// units — while rotation / rebalance keep the whole-lot rule.
// ---------------------------------------------------------------------------

export type DcaResult = SimResult & {
  /** Total cash actually spent on scheduled purchases. */
  totalInvested: number;
  purchaseCount: number;
};

function isoWeekKey(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (!Number.isFinite(d.getTime())) return iso.slice(0, 7);
  // Thursday-based ISO week number.
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const fday = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - fday + 3);
  const week =
    1 + Math.round((d.getTime() - firstThursday.getTime()) / (7 * 86_400_000));
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/**
 * Dollar-cost averaging: a fixed NT$ amount is invested at the open
 * of the first session of every month (or ISO week), drawn from the
 * starting cash; purchases are never sold. Each purchase is recorded
 * as an open trade, marked at the final close like the other
 * simulators' open trades.
 */
export function simulateDca(
  bars: Bars,
  opts: SimOptions & { amount: number; freq: "monthly" | "weekly" },
): DcaResult {
  const n = bars.dates.length;
  const equity = new Float64Array(n);
  // Forward-filled closes for marking to market: a bad bar marks
  // at the previous finite close; before the first finite close the
  // mark stays NaN and positionValue counts cash only (no future
  // price is ever backfilled into those bars).
  const closeFill = forwardFillFinite(bars.close);
  const trades: SimTrade[] = [];
  const tradeCommissions: number[] = [];
  const cfg = opts.realMode ?? null;
  const book = cfg
    ? new OrderBook(opts.initCash, settlementRuleOf(cfg))
    : null;
  const tickKind = opts.tickKind ?? null;
  let cash = opts.initCash;
  let shares = 0;
  let totalInvested = 0;
  let lastKey = "";
  for (let i = 0; i < n; i++) {
    const date = bars.dates[i] ?? "";
    const key =
      opts.freq === "weekly" ? isoWeekKey(date) : date.slice(0, 7);
    if (key !== lastKey) {
      const price = bars.open[i] ?? NaN;
      // Only consume the period once the open is usable: an invalid
      // open leaves lastKey untouched so the scheduled purchase
      // retries on the next session instead of vanishing for the
      // whole month/week (same retry rule as dividend reinvestment).
      if (Number.isFinite(price) && price > 0) lastKey = key;
      if (Number.isFinite(price) && price > 0 && cash > 0) {
        const spend = Math.min(opts.amount, cash);
        if (cfg && book) {
          // Real mode: the scheduled purchase is an order — integer
          // shares for stocks/ETFs (odd-lot program), commission
          // model, slippage and the volume cap apply.
          book.syncSettled(cash);
          const ref =
            tickKind != null ? roundToTickPrice(price, tickKind) : price;
          const desired =
            opts.lotSize > 0 ? Math.floor(spend / ref) : spend / ref;
          const dayVolume = bars.volume?.[i];
          const fill = computeFill({
            side: "buy",
            rawPrice: price,
            desired,
            dayVolume,
            settledCash: book.settled,
            lotSize: opts.lotSize,
            allowOddLot: true,
            tickKind,
            cfg,
          });
          const { reason, note } = fillNote({
            side: "buy",
            desired,
            fill,
            dayVolume,
            cfg,
          });
          book.record({
            signalDate: date,
            date,
            symbol: null,
            side: "buy",
            status:
              fill.filled <= 0
                ? "unfilled"
                : fill.filled < desired
                  ? "partial"
                  : "filled",
            orderedShares: desired,
            filledShares: fill.filled,
            refPrice: fill.refPrice,
            price: fill.filled > 0 ? fill.price : null,
            amount: fill.amount,
            commission: fill.commission,
            tax: 0,
            slippageCost: fill.slippageCost,
            reason,
            note: note || "定期定額排程買進",
          });
          if (fill.filled > 0) {
            cash -= fill.amount + fill.commission;
            if (Math.abs(cash) < EXECUTION_THRESHOLDS.cashZeroEpsilon) cash = 0;
            book.syncSettled(cash);
            shares += fill.filled;
            totalInvested += fill.amount + fill.commission;
            tradeCommissions.push(fill.commission);
            trades.push({
              entryIndex: i,
              entryDate: date,
              entryPrice: fill.price,
              exitIndex: null,
              exitDate: null,
              exitPrice: null,
              shares: fill.filled,
              pnl: null,
              returnPct: null,
              open: true,
            });
          }
        } else {
          // Stocks/ETFs buy whole shares only (odd-lot program):
          // floor to an integer share count; the unspent remainder
          // stays in cash. Only the index uses fractional units.
          const costPerShare = price * (1 + opts.feeRate);
          const qty =
            opts.lotSize > 0
              ? Math.floor(spend / costPerShare)
              : spend / costPerShare;
          if (qty > 0) {
            const actualSpend = qty * costPerShare;
            cash -= actualSpend;
            if (Math.abs(cash) < EXECUTION_THRESHOLDS.cashZeroEpsilon) cash = 0;
            shares += qty;
            totalInvested += actualSpend;
            trades.push({
              entryIndex: i,
              entryDate: date,
              entryPrice: price,
              exitIndex: null,
              exitDate: null,
              exitPrice: null,
              shares: qty,
              pnl: null,
              returnPct: null,
              open: true,
            });
          }
        }
      }
    }
    equity[i] = cash + positionValue(shares, closeFill[i]);
  }
  const lastClose = finiteOrZero(closeFill[n - 1]);
  for (const t of trades) {
    // Real mode: the entry price already carries slippage and the
    // commission is folded in below, so the basis is the bare
    // shares × entryPrice; layer 1 carries the buy fee in the basis.
    const cost = cfg
      ? t.shares * t.entryPrice
      : t.shares * t.entryPrice * (1 + opts.feeRate);
    markOpenTrade(t, lastClose, cost);
  }
  if (cfg) {
    // Fold each purchase's commission into its trade P/L so the
    // trade list and the cost card tell the same story.
    for (let k = 0; k < trades.length; k++) {
      const commission = finiteOrZero(tradeCommissions[k]);
      const t = trades[k];
      if (t && commission > 0) {
        t.pnl = finiteOrZero(t.pnl) - commission;
        const cost = t.shares * t.entryPrice + commission;
        t.returnPct =
          cost > 0 ? (finiteOrZero(t.pnl) / cost) * 100 : t.returnPct;
      }
    }
  }
  const endValue =
    n > 0 ? finiteOr(equity[n - 1], opts.initCash) : opts.initCash;
  return {
    trades,
    equity,
    endCash: cash,
    endShares: shares,
    blocked: [],
    orders: book?.orders ?? [],
    costs: book ? book.costs(opts.initCash, endValue) : null,
    totalInvested,
    purchaseCount: trades.length,
  };
}

export type DividendRecord = { date: string; amountPerShare: number };

export type DividendEvent = {
  /** Ex-dividend date (the first session on/after the record date
   *  inside the window). */
  date: string;
  amountPerShare: number;
  sharesHeld: number;
  cashAmount: number;
  /** Session whose open reinvested the cash; null when the window
   *  ended first (the cash then simply stays in the account). */
  reinvestDate: string | null;
  reinvestPrice: number | null;
  reinvestShares: number;
};

export type DividendResult = SimResult & {
  events: DividendEvent[];
  totalDividends: number;
};

/**
 * Buy-and-hold with dividend reinvestment: the initial purchase
 * follows simulateBuyHold's rules; each dividend record inside the
 * window credits eligible-shares × amount-per-share in cash on the
 * ex-date session (eligible = held at the previous session's close,
 * so shares bought at the ex-date's open earn nothing that day) and
 * reinvests that cash at the NEXT session's open
 * in whole odd-lot shares (as with DCA; fractional only for the
 * index). Only records the caller supplies are used — the caller
 * owns the coverage disclosure.
 */
export function simulateDividendReinvest(
  bars: Bars,
  dividends: DividendRecord[],
  opts: SimOptions,
): DividendResult {
  const base = simulateBuyHold(bars, opts);
  const n = bars.dates.length;
  const events: DividendEvent[] = [];
  let totalDividends = 0;
  const firstTrade = base.trades[0];
  if (!firstTrade || n === 0) {
    return { ...base, events, totalDividends };
  }
  const cfg = opts.realMode ?? null;
  const tickKind = opts.tickKind ?? null;
  const reinvestOrders: SimOrder[] = [];
  const tradeCommissions: number[] = [
    finiteOrZero(base.costs?.totalCommission),
  ];
  let shares = firstTrade.shares;
  let cash = base.endCash;
  let divCash = 0;
  const trades: SimTrade[] = [firstTrade];
  const pending = [...dividends]
    .filter((d) => d.amountPerShare > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  let di = 0;
  // Reinvestments scheduled for a session: cash amounts credited on
  // earlier ex-dates, executed at that session's open.
  let reinvestDue = 0;
  // Shares eligible for a dividend are those held at the close of
  // the session before the ex-date: shares bought at this session's
  // open (a reinvestment, or the initial buy on the window's first
  // session) earn no dividend for today.
  let eligibleShares = 0;
  const equity = new Float64Array(n);
  // Forward-filled closes for marking to market: a bad bar marks
  // at the previous finite close; before the first finite close the
  // mark stays NaN and positionValue counts cash only (no future
  // price is ever backfilled into those bars).
  const closeFill = forwardFillFinite(bars.close);
  for (let i = 0; i < n; i++) {
    const date = bars.dates[i] ?? "";
    if (reinvestDue > 0) {
      const price = bars.open[i] ?? NaN;
      if (Number.isFinite(price) && price > 0) {
        // Stocks/ETFs reinvest in whole shares only: floor the
        // share count and leave the unspent remainder in cash (it
        // is NOT carried into the next reinvestment). Only the
        // index uses fractional units. When the floored count is 0
        // the cash stays due and retries at the next session. In
        // real mode a PARTIAL fill likewise keeps the unfilled
        // remainder due (dueTotal − spent) and retries it next
        // session; only a complete fill clears the amount due.
        const dueTotal = reinvestDue;
        let qty = 0;
        let execPrice = price;
        let spent = 0;
        let commission = 0;
        let partialFill = false;
        if (cfg) {
          const ref =
            tickKind != null ? roundToTickPrice(price, tickKind) : price;
          const desired =
            opts.lotSize > 0 ? Math.floor(divCash / ref) : divCash / ref;
          const dayVolume = bars.volume?.[i];
          const fill = computeFill({
            side: "buy",
            rawPrice: price,
            desired,
            dayVolume,
            settledCash: divCash,
            lotSize: opts.lotSize,
            allowOddLot: true,
            tickKind,
            cfg,
          });
          if (fill.filled > 0) {
            qty = fill.filled;
            execPrice = fill.price;
            commission = fill.commission;
            spent = fill.amount + fill.commission;
            partialFill = fill.filled < desired;
            const { reason, note } = fillNote({
              side: "buy",
              desired,
              fill,
              dayVolume,
              cfg,
            });
            reinvestOrders.push({
              signalDate: date,
              date,
              symbol: null,
              side: "buy",
              status: fill.filled < desired ? "partial" : "filled",
              orderedShares: desired,
              filledShares: fill.filled,
              refPrice: fill.refPrice,
              price: fill.price,
              amount: fill.amount,
              commission: fill.commission,
              tax: 0,
              slippageCost: fill.slippageCost,
              reason,
              note: note || "配息再投入買進",
            });
          }
        } else {
          const costPerShare = price * (1 + opts.feeRate);
          qty =
            opts.lotSize > 0
              ? Math.floor(dueTotal / costPerShare)
              : dueTotal / costPerShare;
          spent = qty * costPerShare;
        }
        if (qty > 0) {
          shares += qty;
          // Attribute the filled shares to the pending dividend
          // events in order (whole shares; the last event takes
          // the remainder so the parts sum to the fill exactly).
          const pendingEvs = events.filter(
            (ev) => ev.reinvestDate == null && ev.cashAmount > 0,
          );
          let allocated = 0;
          pendingEvs.forEach((ev, idx) => {
            ev.reinvestDate = date;
            ev.reinvestPrice = execPrice;
            if (idx === pendingEvs.length - 1) {
              ev.reinvestShares = qty - allocated;
            } else {
              ev.reinvestShares =
                opts.lotSize > 0
                  ? Math.floor((qty * ev.cashAmount) / dueTotal)
                  : (qty * ev.cashAmount) / dueTotal;
              allocated += ev.reinvestShares;
            }
          });
          tradeCommissions.push(commission);
          trades.push({
            entryIndex: i,
            entryDate: date,
            entryPrice: execPrice,
            exitIndex: null,
            exitDate: null,
            exitPrice: null,
            shares: qty,
            pnl: null,
            returnPct: null,
            open: true,
          });
          divCash -= spent;
          // Partial fill: the unfilled remainder stays due and
          // retries next session; a complete fill clears it.
          reinvestDue = partialFill
            ? Math.max(0, dueTotal - spent)
            : 0;
        }
      }
    }
    while (di < pending.length && (pending[di]?.date ?? "") <= date) {
      const rec = pending[di];
      di += 1;
      if (!rec || rec.date < (bars.dates[0] ?? "")) continue;
      const cashAmount = eligibleShares * rec.amountPerShare;
      if (cashAmount <= 0) continue;
      divCash += cashAmount;
      reinvestDue += cashAmount;
      totalDividends += cashAmount;
      events.push({
        date,
        amountPerShare: rec.amountPerShare,
        sharesHeld: eligibleShares,
        cashAmount,
        reinvestDate: null,
        reinvestPrice: null,
        reinvestShares: 0,
      });
    }
    // Holdings at this session's close are what the next session's
    // ex-date will pay on.
    eligibleShares = shares;
    equity[i] = cash + divCash + positionValue(shares, closeFill[i]);
  }
  const lastClose = finiteOrZero(closeFill[n - 1]);
  trades.forEach((t, k) => {
    // Real mode: each purchase's commission joins its cost basis;
    // layer 1 carries the buy fee in the basis instead.
    const cost = cfg
      ? t.shares * t.entryPrice + finiteOrZero(tradeCommissions[k])
      : t.shares * t.entryPrice * (1 + opts.feeRate);
    markOpenTrade(t, lastClose, cost);
  });
  let orders: SimOrder[] = [];
  let costs: CostSummary | null = null;
  if (cfg) {
    orders = [...base.orders, ...reinvestOrders];
    const merged = new OrderBook(opts.initCash, settlementRuleOf(cfg));
    merged.totalCommission =
      finiteOrZero(base.costs?.totalCommission) +
      reinvestOrders.reduce((s, o) => s + o.commission, 0);
    merged.totalTax = finiteOrZero(base.costs?.totalTax);
    merged.totalSlippage =
      finiteOrZero(base.costs?.totalSlippage) +
      reinvestOrders.reduce((s, o) => s + o.slippageCost, 0);
    merged.syncSettled(cash + divCash);
    costs = merged.costs(
      opts.initCash,
      finiteOr(equity[n - 1], opts.initCash),
    );
  }
  return {
    trades,
    equity,
    endCash: cash + divCash,
    endShares: shares,
    events,
    totalDividends,
    blocked: base.blocked,
    orders,
    costs,
  };
}

// --- Multi-asset portfolios (rotation / rebalancing) ----------------------

export type BasketSeries = {
  symbol: string;
  bars: Bars;
  /** Layer 1/2: the member's tick table kind (drives tick rounding
   *  and the transaction-tax rate in real mode). */
  tickKind?: TickKind | null;
};

export type PortfolioLeg = {
  /** Index into the axis (window dates). */
  dateIndex: number;
  date: string;
  symbol: string;
  side: "buy" | "sell";
  shares: number;
  price: number;
  amount: number;
  reason: string;
};

export type MultiSimResult = {
  /** Holding-period trades (rotation stints; empty for rebalancing,
   *  whose record is the leg list). */
  trades: SimTrade[];
  legs: PortfolioLeg[];
  /** Closed sell records for stats (rebalancing sell legs valued
   *  against the position's average cost). */
  closedTrades: SimTrade[];
  equity: Float64Array;
  endCash: number;
  /** Layer 2: the order log (empty unless real mode was on). */
  orders: SimOrder[];
  /** Layer 2: the cost summary (null unless real mode was on). */
  costs: CostSummary | null;
};

type AlignedSeries = {
  symbol: string;
  bars: Bars;
  /** Per axis index: this symbol's close, forward-filled (NaN
   *  before its first bar). */
  closeFill: Float64Array;
  /** Per axis index: this symbol's open that day, NaN when it has
   *  no bar on that axis date. */
  openAt: Float64Array;
  /** Per axis index: this symbol's traded volume (shares) that
   *  day, NaN when it has no bar on that axis date or the source
   *  carries no volume. */
  volAt: Float64Array;
  /** Per axis index: index of this symbol's last bar on/before the
   *  axis date, −1 when none. */
  barIdxAt: Int32Array;
};

function alignSeries(series: BasketSeries[], axis: string[]): AlignedSeries[] {
  return series.map((s) => {
    const m = axis.length;
    const closeFill = new Float64Array(m).fill(NaN);
    const openAt = new Float64Array(m).fill(NaN);
    const volAt = new Float64Array(m).fill(NaN);
    const barIdxAt = new Int32Array(m).fill(-1);
    let b = -1;
    for (let j = 0; j < m; j++) {
      const date = axis[j] ?? "";
      while (
        b + 1 < s.bars.dates.length &&
        (s.bars.dates[b + 1] ?? "") <= date
      ) {
        b += 1;
      }
      barIdxAt[j] = b;
      if (b >= 0) {
        // Forward-fill finite closes only: a NaN close print marks
        // at the previous finite close instead of valuing the
        // position at 0 (or NaN) for that session. Before the
        // member's first finite close it stays NaN (cash only).
        const c = s.bars.close[b] ?? NaN;
        if (Number.isFinite(c)) closeFill[j] = c;
        else if (j > 0) closeFill[j] = closeFill[j - 1] ?? NaN;
        if ((s.bars.dates[b] ?? "") === date) {
          openAt[j] = s.bars.open[b] ?? NaN;
          volAt[j] = s.bars.volume?.[b] ?? NaN;
        }
      }
    }
    return { symbol: s.symbol, bars: s.bars, closeFill, openAt, volAt, barIdxAt };
  });
}

/** Buy-and-hold of a fixed-weight basket over the axis (no trades
 *  after the first session's open) — the benchmark for rotation
 *  (equal weights) and rebalancing (target weights, never adjusted). */
export function simulateBasketBuyHold(
  series: BasketSeries[],
  axis: string[],
  weights: Map<string, number> | null,
  opts: SimOptions,
): { equity: Float64Array } {
  const aligned = alignSeries(series, axis);
  const m = axis.length;
  const equity = new Float64Array(m).fill(opts.initCash);
  if (m === 0 || aligned.length === 0) return { equity };
  let totalWeight = 0;
  for (const a of aligned) {
    totalWeight += finiteOr(weights?.get(a.symbol), 1 / aligned.length);
  }
  let cash = opts.initCash;
  const sharesBy = new Map<string, number>();
  const cfg = opts.realMode ?? null;
  for (const a of aligned) {
    const w =
      totalWeight > 0
        ? finiteOr(weights?.get(a.symbol), 1 / aligned.length) / totalWeight
        : 0;
    const price = a.openAt[0] ?? NaN;
    if (!Number.isFinite(price) || price <= 0 || w <= 0) continue;
    const budget = opts.initCash * w;
    if (cfg) {
      // Real mode: the benchmark's opening buys pay the same
      // commission / slippage as the strategy's (each member capped
      // at its own budget slice of the starting cash).
      const member = series.find((s) => s.symbol === a.symbol);
      const kind = member?.tickKind ?? null;
      const ref = kind != null ? roundToTickPrice(price, kind) : price;
      const desired =
        opts.lotSize > 0
          ? Math.floor(budget / ref / opts.lotSize) * opts.lotSize
          : budget / ref;
      const fill = computeFill({
        side: "buy",
        rawPrice: price,
        desired,
        dayVolume: a.volAt[0],
        settledCash: budget,
        lotSize: opts.lotSize,
        allowOddLot: false,
        tickKind: kind,
        cfg,
      });
      if (fill.filled <= 0) continue;
      cash -= fill.amount + fill.commission;
      sharesBy.set(a.symbol, fill.filled);
      continue;
    }
    const costPerShare = price * (1 + opts.feeRate);
    const qty =
      opts.lotSize > 0
        ? Math.floor(budget / costPerShare / opts.lotSize) * opts.lotSize
        : budget / costPerShare;
    if (qty <= 0) continue;
    cash -= qty * costPerShare;
    sharesBy.set(a.symbol, qty);
  }
  if (Math.abs(cash) < EXECUTION_THRESHOLDS.cashZeroEpsilon) cash = 0;
  for (let j = 0; j < m; j++) {
    let v = cash;
    for (const a of aligned) {
      const q = finiteOrZero(sharesBy.get(a.symbol));
      const c = a.closeFill[j] ?? NaN;
      if (q > 0 && Number.isFinite(c)) v += q * c;
    }
    equity[j] = v;
  }
  return { equity };
}

/** Real-mode ETF rotation: same selection rule as simulateRotation,
 *  but every switch goes through the order machinery — per-member
 *  tick / tax kind, commission, slippage, volume cap, and the
 *  settlement rule (under strict T+2 a switch's buy can only use
 *  cash already settled, so it typically shrinks to the leftover
 *  settled cash and the rest waits in unsettled cash until it
 *  settles; under the loose rule the sale proceeds fund the switch
 *  buy immediately). */
function simulateRotationReal(
  series: BasketSeries[],
  axis: string[],
  opts: SimOptions & { lookback: number },
): MultiSimResult {
  const cfg = opts.realMode as RealModeOptions;
  const aligned = alignSeries(series, axis);
  const m = axis.length;
  const equity = new Float64Array(m).fill(opts.initCash);
  const trades: SimTrade[] = [];
  const legs: PortfolioLeg[] = [];
  const book = new OrderBook(opts.initCash, settlementRuleOf(cfg));
  const holdBox: {
    current: {
      symbol: string;
      shares: number;
      trade: SimTrade;
      totalCost: number;
    } | null;
  } = { current: null };

  const kindOf = (symbol: string): TickKind | null =>
    series.find((s) => s.symbol === symbol)?.tickKind ?? null;
  const alignedOf = (symbol: string): AlignedSeries | undefined =>
    aligned.find((a) => a.symbol === symbol);

  // Trailing return over the last `lookback` axis sessions ending
  // at axis index j — the same calendar window for every member.
  // (Counting back `lookback` of each symbol's own bars instead
  // would stretch the window for symbols with suspensions or
  // missing bars, comparing returns over different periods.)
  // barIdxAt locates each symbol's last bar on/before an axis
  // date; a member with no bar at either end (−1) or an invalid
  // close there is skipped.
  const bestByReturn = (j: number): string | null => {
    if (j < opts.lookback) return null;
    let best: string | null = null;
    let bestRet = -Infinity;
    for (const a of aligned) {
      const bCur = a.barIdxAt[j] ?? -1;
      const bBase = a.barIdxAt[j - opts.lookback] ?? -1;
      if (bCur < 0 || bBase < 0) continue;
      const cur = a.bars.close[bCur] ?? NaN;
      const base = a.bars.close[bBase] ?? NaN;
      if (!Number.isFinite(cur) || !Number.isFinite(base) || base <= 0) {
        continue;
      }
      const ret = cur / base - 1;
      if (ret > bestRet) {
        bestRet = ret;
        best = a.symbol;
      }
    }
    return best;
  };

  const buyWinner = (j: number, symbol: string, reason: string): void => {
    const a = alignedOf(symbol);
    if (!a) return;
    const rawPrice = a.openAt[j] ?? NaN;
    if (!Number.isFinite(rawPrice) || rawPrice <= 0) return;
    const kind = kindOf(symbol);
    const ref = kind != null ? roundToTickPrice(rawPrice, kind) : rawPrice;
    const total = book.total();
    const desired =
      opts.lotSize > 0
        ? Math.floor(total / ref / opts.lotSize) * opts.lotSize
        : total / ref;
    const fill = execBuyOrder(book, {
      signalDate: axis[j] ?? "",
      date: axis[j] ?? "",
      symbol,
      rawPrice,
      desired,
      dayVolume: a.volAt[j],
      lotSize: opts.lotSize,
      allowOddLot: false,
      tickKind: kind,
      cfg,
      fallbackNote: reason,
    });
    if (!fill || fill.filled <= 0) return;
    const trade: SimTrade = {
      entryIndex: j,
      entryDate: axis[j] ?? "",
      entryPrice: fill.price,
      exitIndex: null,
      exitDate: null,
      exitPrice: null,
      shares: fill.filled,
      pnl: null,
      returnPct: null,
      open: true,
      symbol,
    };
    trades.push(trade);
    legs.push({
      dateIndex: j,
      date: axis[j] ?? "",
      symbol,
      side: "buy",
      shares: fill.filled,
      price: fill.price,
      amount: fill.amount,
      reason,
    });
    holdBox.current = {
      symbol,
      shares: fill.filled,
      trade,
      totalCost: fill.amount + fill.commission,
    };
  };

  const sellHolding = (j: number, reason: string): boolean => {
    const holding = holdBox.current;
    if (!holding) return true;
    const a = alignedOf(holding.symbol);
    if (!a) return false;
    const fill = execSellOrder(book, {
      barIndex: j,
      signalDate: axis[j] ?? "",
      date: axis[j] ?? "",
      symbol: holding.symbol,
      rawPrice: a.openAt[j] ?? NaN,
      desired: holding.shares,
      dayVolume: a.volAt[j],
      lotSize: opts.lotSize,
      allowOddLot: false,
      tickKind: kindOf(holding.symbol),
      cfg,
      fallbackNote: reason,
    });
    if (!fill || fill.filled <= 0) return false;
    const net = fill.amount - fill.commission - fill.tax;
    const costPortion =
      holding.shares > 0
        ? holding.totalCost * (fill.filled / holding.shares)
        : 0;
    // Capture before the partial branch shrinks holding.shares.
    const fullySold = fill.filled >= holding.shares;
    const { pnl, returnPct } = tradePnl(net, costPortion);
    if (fullySold) {
      holding.trade.exitIndex = j;
      holding.trade.exitDate = axis[j] ?? "";
      holding.trade.exitPrice = fill.price;
      holding.trade.pnl = pnl;
      holding.trade.returnPct = returnPct;
      holding.trade.open = false;
      holdBox.current = null;
    } else {
      trades.push({
        entryIndex: holding.trade.entryIndex,
        entryDate: holding.trade.entryDate,
        entryPrice: holding.trade.entryPrice,
        exitIndex: j,
        exitDate: axis[j] ?? "",
        exitPrice: fill.price,
        shares: fill.filled,
        pnl,
        returnPct,
        open: false,
        symbol: holding.symbol,
      });
      holding.shares -= fill.filled;
      holding.totalCost -= costPortion;
      holding.trade.shares = holding.shares;
    }
    legs.push({
      dateIndex: j,
      date: axis[j] ?? "",
      symbol: holding.symbol,
      side: "sell",
      shares: fill.filled,
      price: fill.price,
      amount: fill.amount,
      reason,
    });
    // Partial fill: report failure so the caller does not buy the
    // winner and overwrite holdBox.current — the residual shares
    // stay in the holding (still marked to market, cost basis
    // intact) and are offered again at the next month-end switch.
    // Only a full exit (or no holding, handled above) allows the buy.
    return fullySold;
  };

  if (m > 0) {
    const firstDate = axis[0] ?? "";
    let winner: string | null = null;
    let bestRet = -Infinity;
    for (const a of aligned) {
      let b = -1;
      for (let i = 0; i < a.bars.dates.length; i++) {
        if ((a.bars.dates[i] ?? "") < firstDate) b = i;
        else break;
      }
      if (b < opts.lookback) continue;
      const cur = a.bars.close[b] ?? NaN;
      const base = a.bars.close[b - opts.lookback] ?? NaN;
      if (!Number.isFinite(cur) || !Number.isFinite(base) || base <= 0) {
        continue;
      }
      const ret = cur / base - 1;
      if (ret > bestRet) {
        bestRet = ret;
        winner = a.symbol;
      }
    }
    if (winner) buyWinner(0, winner, "首次買進（期初評比）");
  }

  for (let j = 0; j < m; j++) {
    book.settle(j);
    // Mark to market at session j's close with the position held
    // through j. The month-end switch is decided at this close but
    // executes at session j+1's open, so it must not change cash or
    // holdings before equity[j] is recorded — otherwise the new
    // position would be valued at j's close on every switch month.
    let v = book.total();
    const heldNow = holdBox.current;
    if (heldNow) {
      const a = alignedOf(heldNow.symbol);
      const c = a?.closeFill[j] ?? NaN;
      if (Number.isFinite(c)) v += heldNow.shares * c;
    }
    equity[j] = v;
    const date = axis[j] ?? "";
    const next = axis[j + 1];
    const isMonthEnd =
      next != null && next.slice(0, 7) !== date.slice(0, 7);
    if (isMonthEnd) {
      const winner = bestByReturn(j);
      const current = holdBox.current;
      if (winner && (!current || current.symbol !== winner)) {
        // The switch executes at the next session's open: settle
        // proceeds due by that session before sizing its buy.
        book.settle(j + 1);
        if (sellHolding(j + 1, "輪動換股")) {
          buyWinner(j + 1, winner, "輪動換股");
        }
      }
    }
  }

  const heldFinal = holdBox.current;
  if (heldFinal) {
    const a = alignedOf(heldFinal.symbol);
    // trade.shares tracks the holding's shares (a partial sell
    // shrinks both), so the mark values the residual position.
    markOpenTrade(
      heldFinal.trade,
      finiteOrZero(a?.closeFill[m - 1]),
      heldFinal.totalCost,
    );
  }
  const endValue =
    m > 0 ? finiteOr(equity[m - 1], opts.initCash) : opts.initCash;
  return {
    trades,
    legs,
    closedTrades: trades.filter((t) => !t.open),
    equity,
    endCash: book.total(),
    orders: book.orders,
    costs: book.costs(opts.initCash, endValue),
  };
}

/**
 * ETF rotation: at the close of every month-end session (and once
 * before the window opens, from warmup bars) the basket member with
 * the highest trailing `lookback`-session return is selected; the
 * switch executes at the next session's open — sell the whole
 * current holding, buy the winner with all cash (whole lots).
 */
export function simulateRotation(
  series: BasketSeries[],
  axis: string[],
  opts: SimOptions & { lookback: number },
): MultiSimResult {
  if (opts.realMode) return simulateRotationReal(series, axis, opts);
  const aligned = alignSeries(series, axis);
  const m = axis.length;
  const equity = new Float64Array(m).fill(opts.initCash);
  const trades: SimTrade[] = [];
  const legs: PortfolioLeg[] = [];
  let cash = opts.initCash;
  // The current holding lives in a box: it is assigned inside the
  // buy/sell closures below, which TS narrowing cannot track.
  const holdBox: {
    current: { symbol: string; shares: number; trade: SimTrade } | null;
  } = { current: null };

  // Trailing return over the last `lookback` axis sessions ending
  // at axis index j — the same calendar window for every member.
  // (Counting back `lookback` of each symbol's own bars instead
  // would stretch the window for symbols with suspensions or
  // missing bars, comparing returns over different periods.)
  // barIdxAt locates each symbol's last bar on/before an axis
  // date; a member with no bar at either end (−1) or an invalid
  // close there is skipped. The decision is made at session j's
  // close and executed at the next session's open.
  const bestByReturn = (j: number): string | null => {
    if (j < opts.lookback) return null;
    let best: string | null = null;
    let bestRet = -Infinity;
    for (const a of aligned) {
      const bCur = a.barIdxAt[j] ?? -1;
      const bBase = a.barIdxAt[j - opts.lookback] ?? -1;
      if (bCur < 0 || bBase < 0) continue;
      const cur = a.bars.close[bCur] ?? NaN;
      const base = a.bars.close[bBase] ?? NaN;
      if (!Number.isFinite(cur) || !Number.isFinite(base) || base <= 0) {
        continue;
      }
      const ret = cur / base - 1;
      if (ret > bestRet) {
        bestRet = ret;
        best = a.symbol;
      }
    }
    return best;
  };

  const alignedOf = (symbol: string): AlignedSeries | undefined =>
    aligned.find((a) => a.symbol === symbol);

  const buyWinner = (j: number, symbol: string, reason: string): void => {
    const a = alignedOf(symbol);
    if (!a) return;
    const price = a.openAt[j] ?? NaN;
    if (!Number.isFinite(price) || price <= 0 || cash <= 0) return;
    const costPerShare = price * (1 + opts.feeRate);
    const qty =
      opts.lotSize > 0
        ? Math.floor(cash / costPerShare / opts.lotSize) * opts.lotSize
        : cash / costPerShare;
    if (qty <= 0) return;
    cash -= qty * costPerShare;
    if (Math.abs(cash) < EXECUTION_THRESHOLDS.cashZeroEpsilon) cash = 0;
    const trade: SimTrade = {
      entryIndex: j,
      entryDate: axis[j] ?? "",
      entryPrice: price,
      exitIndex: null,
      exitDate: null,
      exitPrice: null,
      shares: qty,
      pnl: null,
      returnPct: null,
      open: true,
      symbol,
    };
    trades.push(trade);
    legs.push({
      dateIndex: j,
      date: axis[j] ?? "",
      symbol,
      side: "buy",
      shares: qty,
      price,
      amount: qty * price,
      reason,
    });
    holdBox.current = { symbol, shares: qty, trade };
  };

  const sellHolding = (j: number, reason: string): boolean => {
    const holding = holdBox.current;
    if (!holding) return true;
    const a = alignedOf(holding.symbol);
    if (!a) return false;
    const price = a.openAt[j] ?? NaN;
    if (!Number.isFinite(price) || price <= 0) return false;
    const proceeds = holding.shares * price * (1 - opts.feeRate);
    const cost =
      holding.trade.shares * holding.trade.entryPrice * (1 + opts.feeRate);
    holding.trade.exitIndex = j;
    holding.trade.exitDate = axis[j] ?? "";
    holding.trade.exitPrice = price;
    const { pnl, returnPct } = tradePnl(proceeds, cost);
    holding.trade.pnl = pnl;
    holding.trade.returnPct = returnPct;
    holding.trade.open = false;
    legs.push({
      dateIndex: j,
      date: axis[j] ?? "",
      symbol: holding.symbol,
      side: "sell",
      shares: holding.shares,
      price,
      amount: holding.shares * price,
      reason,
    });
    cash += proceeds;
    holdBox.current = null;
    return true;
  };

  // Initial pick from warmup data (bars before the window), executed
  // at the first axis session's open.
  if (m > 0) {
    const firstDate = axis[0] ?? "";
    let winner: string | null = null;
    let bestRet = -Infinity;
    for (const a of aligned) {
      let b = -1;
      for (let i = 0; i < a.bars.dates.length; i++) {
        if ((a.bars.dates[i] ?? "") < firstDate) b = i;
        else break;
      }
      if (b < opts.lookback) continue;
      const cur = a.bars.close[b] ?? NaN;
      const base = a.bars.close[b - opts.lookback] ?? NaN;
      if (!Number.isFinite(cur) || !Number.isFinite(base) || base <= 0) {
        continue;
      }
      const ret = cur / base - 1;
      if (ret > bestRet) {
        bestRet = ret;
        winner = a.symbol;
      }
    }
    if (winner) buyWinner(0, winner, "首次買進（期初評比）");
  }

  for (let j = 0; j < m; j++) {
    // Mark to market at session j's close with the position held
    // through j. The month-end switch is decided at this close but
    // executes at session j+1's open, so it must not change cash or
    // holdings before equity[j] is recorded — otherwise the new
    // position would be valued at j's close on every switch month.
    let v = cash;
    const heldNow = holdBox.current;
    if (heldNow) {
      const a = alignedOf(heldNow.symbol);
      const c = a?.closeFill[j] ?? NaN;
      if (Number.isFinite(c)) v += heldNow.shares * c;
    }
    equity[j] = v;
    const date = axis[j] ?? "";
    const next = axis[j + 1];
    const isMonthEnd =
      next != null && next.slice(0, 7) !== date.slice(0, 7);
    if (isMonthEnd) {
      const winner = bestByReturn(j);
      const current = holdBox.current;
      if (winner && (!current || current.symbol !== winner)) {
        if (sellHolding(j + 1, "輪動換股")) {
          buyWinner(j + 1, winner, "輪動換股");
        }
      }
    }
  }

  const lastTrade = trades[trades.length - 1];
  const heldFinal = holdBox.current;
  if (lastTrade && lastTrade.open && heldFinal) {
    const a = alignedOf(heldFinal.symbol);
    const cost = lastTrade.shares * lastTrade.entryPrice * (1 + opts.feeRate);
    markOpenTrade(lastTrade, finiteOrZero(a?.closeFill[m - 1]), cost);
  }
  return {
    trades,
    legs,
    closedTrades: trades.filter((t) => !t.open),
    equity,
    endCash: cash,
    orders: [],
    costs: null,
  };
}

/** Real-mode fixed-weight rebalancing: same target-weight rule as
 *  simulateRebalance, but every adjustment goes through the order
 *  machinery — per-member tick / tax kind, commission, slippage,
 *  volume cap, and the settlement rule (under strict T+2 rebalance
 *  buys can only use cash already settled, so a same-day sell does
 *  not fund them; under the loose rule it does). */
function simulateRebalanceReal(
  series: BasketSeries[],
  axis: string[],
  weights: Map<string, number>,
  freq: "monthly" | "quarterly",
  opts: SimOptions,
): MultiSimResult {
  const cfg = opts.realMode as RealModeOptions;
  const aligned = alignSeries(series, axis);
  const m = axis.length;
  const equity = new Float64Array(m).fill(opts.initCash);
  const legs: PortfolioLeg[] = [];
  const closedTrades: SimTrade[] = [];
  const book = new OrderBook(opts.initCash, settlementRuleOf(cfg));
  let totalWeight = 0;
  for (const a of aligned) totalWeight += finiteOrZero(weights.get(a.symbol));
  const weightOf = (symbol: string): number =>
    totalWeight > 0 ? finiteOrZero(weights.get(symbol)) / totalWeight : 0;
  const sharesBy = new Map<string, number>();
  const avgCosts = new AvgCostBook();

  const kindOf = (symbol: string): TickKind | null =>
    series.find((s) => s.symbol === symbol)?.tickKind ?? null;
  const alignedOf = (symbol: string): AlignedSeries | undefined =>
    aligned.find((a) => a.symbol === symbol);

  const buyQty = (
    j: number,
    symbol: string,
    qty: number,
    reason: string,
  ): void => {
    const a = alignedOf(symbol);
    if (!a || qty <= 0) return;
    const rawPrice = a.openAt[j] ?? NaN;
    if (!Number.isFinite(rawPrice) || rawPrice <= 0) return;
    const fill = execBuyOrder(book, {
      signalDate: axis[j] ?? "",
      date: axis[j] ?? "",
      symbol,
      rawPrice,
      desired: qty,
      dayVolume: a.volAt[j],
      lotSize: opts.lotSize,
      allowOddLot: false,
      tickKind: kindOf(symbol),
      cfg,
      fallbackNote: reason,
    });
    if (!fill || fill.filled <= 0) return;
    const spend = fill.amount + fill.commission;
    const prevShares = finiteOrZero(sharesBy.get(symbol));
    avgCosts.recordBuy(symbol, prevShares, fill.filled, spend);
    sharesBy.set(symbol, prevShares + fill.filled);
    legs.push({
      dateIndex: j,
      date: axis[j] ?? "",
      symbol,
      side: "buy",
      shares: fill.filled,
      price: fill.price,
      amount: fill.amount,
      reason,
    });
  };

  const sellQty = (
    j: number,
    symbol: string,
    qty: number,
    reason: string,
  ): void => {
    const a = alignedOf(symbol);
    if (!a || qty <= 0) return;
    const fill = execSellOrder(book, {
      barIndex: j,
      signalDate: axis[j] ?? "",
      date: axis[j] ?? "",
      symbol,
      rawPrice: a.openAt[j] ?? NaN,
      desired: qty,
      dayVolume: a.volAt[j],
      lotSize: opts.lotSize,
      allowOddLot: false,
      tickKind: kindOf(symbol),
      cfg,
      fallbackNote: reason,
    });
    if (!fill || fill.filled <= 0) return;
    const net = fill.amount - fill.commission - fill.tax;
    const { avgCost, pnl, returnPct } = avgCosts.sellPnl(
      symbol,
      fill.filled,
      net,
    );
    closedTrades.push({
      entryIndex: j,
      entryDate: axis[j] ?? "",
      entryPrice: avgCost,
      exitIndex: j,
      exitDate: axis[j] ?? "",
      exitPrice: fill.price,
      shares: fill.filled,
      pnl,
      returnPct,
      open: false,
      symbol,
    });
    sharesBy.set(symbol, finiteOrZero(sharesBy.get(symbol)) - fill.filled);
    legs.push({
      dateIndex: j,
      date: axis[j] ?? "",
      symbol,
      side: "sell",
      shares: fill.filled,
      price: fill.price,
      amount: fill.amount,
      reason,
    });
  };

  const desiredShares = (
    j: number,
    symbol: string,
    equityRef: number,
  ): number | null => {
    const a = alignedOf(symbol);
    if (!a) return null;
    const price = a.openAt[j] ?? NaN;
    if (!Number.isFinite(price) || price <= 0) return null;
    const target = weightOf(symbol) * equityRef;
    return opts.lotSize > 0
      ? Math.floor(target / price / opts.lotSize) * opts.lotSize
      : target / price;
  };

  if (m > 0) {
    for (const a of aligned) {
      const want = desiredShares(0, a.symbol, opts.initCash);
      if (want != null && want > 0) buyQty(0, a.symbol, want, "建立部位");
    }
  }

  for (let j = 0; j < m; j++) {
    book.settle(j);
    const date = axis[j] ?? "";
    const prev = axis[j - 1];
    const isRebalanceDay =
      j > 0 &&
      prev != null &&
      date.slice(0, 7) !== prev.slice(0, 7) &&
      (freq === "monthly" || ["01", "04", "07", "10"].includes(date.slice(5, 7)));
    if (isRebalanceDay) {
      let equityRef = book.total();
      for (const a of aligned) {
        const q = finiteOrZero(sharesBy.get(a.symbol));
        const c = a.closeFill[j - 1] ?? NaN;
        if (q > 0 && Number.isFinite(c)) equityRef += q * c;
      }
      const wants = new Map<string, number>();
      for (const a of aligned) {
        const want = desiredShares(j, a.symbol, equityRef);
        if (want != null) wants.set(a.symbol, want);
      }
      for (const a of aligned) {
        const want = wants.get(a.symbol);
        if (want == null) continue;
        const cur = finiteOrZero(sharesBy.get(a.symbol));
        if (cur > want) sellQty(j, a.symbol, cur - want, "再平衡");
      }
      for (const a of aligned) {
        const want = wants.get(a.symbol);
        if (want == null) continue;
        const cur = finiteOrZero(sharesBy.get(a.symbol));
        if (want > cur) buyQty(j, a.symbol, want - cur, "再平衡");
      }
    }
    let v = book.total();
    for (const a of aligned) {
      const q = finiteOrZero(sharesBy.get(a.symbol));
      const c = a.closeFill[j] ?? NaN;
      if (q > 0 && Number.isFinite(c)) v += q * c;
    }
    equity[j] = v;
  }
  const endValue =
    m > 0 ? finiteOr(equity[m - 1], opts.initCash) : opts.initCash;
  return {
    trades: [],
    legs,
    closedTrades,
    equity,
    endCash: book.total(),
    orders: book.orders,
    costs: book.costs(opts.initCash, endValue),
  };
}

/**
 * Fixed-weight rebalancing: the basket is bought at target weights
 * on the first session, then adjusted back to target at the open of
 * the first session of every month (or quarter). Adjustments are
 * whole lots; sells execute before buys so the proceeds fund them.
 * Every adjustment is a leg; sell legs also produce a closed-trade
 * record valued against the position's average cost, for stats.
 */
export function simulateRebalance(
  series: BasketSeries[],
  axis: string[],
  weights: Map<string, number>,
  freq: "monthly" | "quarterly",
  opts: SimOptions,
): MultiSimResult {
  if (opts.realMode) {
    return simulateRebalanceReal(series, axis, weights, freq, opts);
  }
  const aligned = alignSeries(series, axis);
  const m = axis.length;
  const equity = new Float64Array(m).fill(opts.initCash);
  const legs: PortfolioLeg[] = [];
  const closedTrades: SimTrade[] = [];
  let totalWeight = 0;
  for (const a of aligned) totalWeight += finiteOrZero(weights.get(a.symbol));
  const weightOf = (symbol: string): number =>
    totalWeight > 0 ? finiteOrZero(weights.get(symbol)) / totalWeight : 0;
  let cash = opts.initCash;
  const sharesBy = new Map<string, number>();
  const avgCosts = new AvgCostBook();

  const alignedOf = (symbol: string): AlignedSeries | undefined =>
    aligned.find((a) => a.symbol === symbol);

  const buyQty = (
    j: number,
    symbol: string,
    qty: number,
    reason: string,
  ): void => {
    const a = alignedOf(symbol);
    if (!a || qty <= 0) return;
    const price = a.openAt[j] ?? NaN;
    if (!Number.isFinite(price) || price <= 0) return;
    const cost = qty * price * (1 + opts.feeRate);
    if (cost > cash) {
      qty =
        opts.lotSize > 0
          ? Math.floor(cash / (price * (1 + opts.feeRate)) / opts.lotSize) *
            opts.lotSize
          : cash / (price * (1 + opts.feeRate));
      if (qty <= 0) return;
    }
    const spend = qty * price * (1 + opts.feeRate);
    const prevShares = finiteOrZero(sharesBy.get(symbol));
    avgCosts.recordBuy(symbol, prevShares, qty, spend);
    sharesBy.set(symbol, prevShares + qty);
    cash -= spend;
    if (Math.abs(cash) < EXECUTION_THRESHOLDS.cashZeroEpsilon) cash = 0;
    legs.push({
      dateIndex: j,
      date: axis[j] ?? "",
      symbol,
      side: "buy",
      shares: qty,
      price,
      amount: qty * price,
      reason,
    });
  };

  const sellQty = (
    j: number,
    symbol: string,
    qty: number,
    reason: string,
  ): void => {
    const a = alignedOf(symbol);
    if (!a || qty <= 0) return;
    const price = a.openAt[j] ?? NaN;
    if (!Number.isFinite(price) || price <= 0) return;
    const proceeds = qty * price * (1 - opts.feeRate);
    const { avgCost, pnl, returnPct } = avgCosts.sellPnl(
      symbol,
      qty,
      proceeds,
    );
    closedTrades.push({
      entryIndex: j,
      entryDate: axis[j] ?? "",
      entryPrice: avgCost,
      exitIndex: j,
      exitDate: axis[j] ?? "",
      exitPrice: price,
      shares: qty,
      pnl,
      returnPct,
      open: false,
      symbol,
    });
    sharesBy.set(symbol, finiteOrZero(sharesBy.get(symbol)) - qty);
    cash += proceeds;
    legs.push({
      dateIndex: j,
      date: axis[j] ?? "",
      symbol,
      side: "sell",
      shares: qty,
      price,
      amount: qty * price,
      reason,
    });
  };

  const desiredShares = (
    j: number,
    symbol: string,
    equityRef: number,
  ): number | null => {
    const a = alignedOf(symbol);
    if (!a) return null;
    const price = a.openAt[j] ?? NaN;
    if (!Number.isFinite(price) || price <= 0) return null;
    const target = weightOf(symbol) * equityRef;
    return opts.lotSize > 0
      ? Math.floor(target / (price * (1 + opts.feeRate)) / opts.lotSize) *
          opts.lotSize
      : target / (price * (1 + opts.feeRate));
  };

  // Initial allocation at the first session's open.
  if (m > 0) {
    for (const a of aligned) {
      const want = desiredShares(0, a.symbol, opts.initCash);
      if (want != null && want > 0) buyQty(0, a.symbol, want, "建立部位");
    }
  }

  for (let j = 0; j < m; j++) {
    const date = axis[j] ?? "";
    const prev = axis[j - 1];
    const isRebalanceDay =
      j > 0 &&
      prev != null &&
      date.slice(0, 7) !== prev.slice(0, 7) &&
      (freq === "monthly" || ["01", "04", "07", "10"].includes(date.slice(5, 7)));
    if (isRebalanceDay) {
      // Reference equity: previous session's closing marks.
      let equityRef = cash;
      for (const a of aligned) {
        const q = finiteOrZero(sharesBy.get(a.symbol));
        const c = a.closeFill[j - 1] ?? NaN;
        if (q > 0 && Number.isFinite(c)) equityRef += q * c;
      }
      const wants = new Map<string, number>();
      for (const a of aligned) {
        const want = desiredShares(j, a.symbol, equityRef);
        if (want != null) wants.set(a.symbol, want);
      }
      for (const a of aligned) {
        const want = wants.get(a.symbol);
        if (want == null) continue;
        const cur = finiteOrZero(sharesBy.get(a.symbol));
        if (cur > want) sellQty(j, a.symbol, cur - want, "再平衡");
      }
      for (const a of aligned) {
        const want = wants.get(a.symbol);
        if (want == null) continue;
        const cur = finiteOrZero(sharesBy.get(a.symbol));
        if (want > cur) buyQty(j, a.symbol, want - cur, "再平衡");
      }
    }
    let v = cash;
    for (const a of aligned) {
      const q = finiteOrZero(sharesBy.get(a.symbol));
      const c = a.closeFill[j] ?? NaN;
      if (q > 0 && Number.isFinite(c)) v += q * c;
    }
    equity[j] = v;
  }
  return {
    trades: [],
    legs,
    closedTrades,
    equity,
    endCash: cash,
    orders: [],
    costs: null,
  };
}
