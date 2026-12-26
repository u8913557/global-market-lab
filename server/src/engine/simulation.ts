// engine/simulation — Portfolio.from_signals 等價模擬與 real-mode 成本/執行模型（P2 自 engine.ts 拆出）。
import { type Bars, finiteOr, finiteOrZero, forwardFillFinite, positionValue } from "./foundation";
import { type BlockedSignal, type TickKind, limitBlock, roundToTickPrice } from "./market-rules";

// ---------------------------------------------------------------------------
// 3. Portfolio simulation (Portfolio.from_signals equivalent)
// ---------------------------------------------------------------------------

export type SimOptions = {
  /** Starting cash, NT$. */
  initCash: number;
  /** Shares per lot for stocks (1,000); 0 = fractional units (index). */
  lotSize: number;
  /** Fee rate applied to both sides (0.001425 = 0.1425%); 0 = paper. */
  feeRate: number;
  /** Phase-4 stop-loss: exit when a bar's low reaches entry price ×
   *  (1 − stopLossPct/100). 0 / undefined = disabled. */
  stopLossPct?: number;
  /** Phase-4 take-profit: exit when a bar's high reaches entry price
   *  × (1 + takeProfitPct/100). 0 / undefined = disabled. */
  takeProfitPct?: number;
  /** Trading rules: allow odd-lot buys (any whole number of shares,
   *  floored — Taiwan has no fractional shares) instead of whole
   *  lots. Default false — whole lots, as before. Only affects buys
   *  when lotSize > 0 (the index already trades fractionally). */
  allowOddLot?: boolean;
  /** Trading rules: when set ("stock" / "etf"), execution prices are
   *  taken to the legal tick grid and the ±10% daily price limit is
   *  enforced on signal execution — a buy signal whose signal-day
   *  close is at the limit-up price cannot fill the next session,
   *  and a sell signal at the limit-down price cannot fill either;
   *  both are recorded in SimResult.blocked instead of trading.
   *  Null / undefined = no tick or limit rules (the index). */
  tickKind?: TickKind | null;
  /** Close of the bar immediately before bars[0], used only for the
   *  price-limit check on a signal set at bar 0. */
  firstPrevClose?: number;
  /** Layer 2 (real mode): commission / slippage / partial-fill /
   *  T+2 settlement models, zipline-style. Null / undefined = off,
   *  and every simulator then behaves exactly as before (feeRate
   *  path, no orders recorded). When set, feeRate is ignored — the
   *  commission model replaces it. */
  realMode?: RealModeOptions | null;
};

// ---------------------------------------------------------------------------
// 3b. Layer 2 — real-mode cost & execution models (zipline-style:
// Commission Model, VolumeShareSlippage, Order Management with
// partial fills, cash settlement rules — loose by default, strict
// T+2 optional). Everything in this section is inert unless
// SimOptions.realMode is set.
// ---------------------------------------------------------------------------

export type RealModeOptions = {
  /** Commission discount multiplier: 0.6 = 六折 (0.1425% × 0.6). */
  feeDiscount: number;
  /** Fixed slippage component, basis points (5 = 0.05%). */
  slippageBps: number;
  /** Volume-share cap: one order may fill at most this % of the
   *  execution session's traded volume (2.5 = 2.5%). */
  volumeLimitPct: number;
  /** Settlement rule for sale proceeds. "loose" （寬鬆， the
   *  default): proceeds are usable for buys immediately, matching
   *  common Taiwan broker practice (the buy also settles T+2, so
   *  the money arrives in time). "strict" （嚴格 T+2): proceeds
   *  become usable only two sessions after the sale — the original
   *  conservative rule, kept for comparison. Undefined = loose. */
  settlementRule?: "loose" | "strict";
};

/** The effective settlement rule of a real-mode run (default loose). */
export function settlementRuleOf(
  cfg: RealModeOptions,
): "loose" | "strict" {
  return cfg.settlementRule === "strict" ? "strict" : "loose";
}

/** One order's lifecycle record (the real-mode order table). */
export type SimOrder = {
  /** Date of the bar whose close produced the signal (or the
   *  scheduled purchase date for DCA / dividend reinvestment). */
  signalDate: string;
  /** Execution session; "" while the order is still pending (a
   *  signal set on the window's last bar has no next session). */
  date: string;
  /** Basket strategies only: the member symbol. */
  symbol: string | null;
  side: "buy" | "sell";
  status: "filled" | "partial" | "unfilled" | "pending";
  orderedShares: number;
  filledShares: number;
  /** Reference price: the session open (or stop price), tick-aligned
   *  — the layer-1 execution price before slippage. */
  refPrice: number | null;
  /** Actual execution price after slippage, tick-aligned. */
  price: number | null;
  /** filledShares × price. */
  amount: number;
  commission: number;
  /** Sells only; 0 for buys. */
  tax: number;
  /** |price − refPrice| × filledShares, the slippage cost. */
  slippageCost: number;
  /** "" when filled; otherwise "limit_up" | "limit_down" |
   *  "volume" | "cash_settlement" | "cash". */
  reason: string;
  /** Human-readable note (partial-fill / T+2 shrink explanations). */
  note: string;
};

export type CostSummary = {
  totalCommission: number;
  totalTax: number;
  totalSlippage: number;
  totalCosts: number;
  /** netProfit + totalCosts (the brief's identity: 淨報酬 =
   *  毛報酬 − 全部成本）. */
  grossProfit: number;
  netProfit: number;
  grossReturnPct: number;
  netReturnPct: number;
  /** totalCosts / grossProfit × 100; null when grossProfit ≤ 0. */
  costSharePct: number | null;
  /** Cash split at the window's end (under the loose settlement
   *  rule everything is settled, so unsettledCashEnd is 0). */
  settledCashEnd: number;
  unsettledCashEnd: number;
};

function roundMoney(v: number): number {
  return Math.round(v * 100) / 100;
}

/** Transaction tax rate on sells, by the dashboard's own ETF/stock
 *  classification: stocks 0.3%, ETFs (incl. bond ETFs) 0.1%, the
 *  index itself is not a traded security → 0. */
export function taxRateForKind(kind: TickKind | null): number {
  return kind === "stock" ? 0.003 : kind === "etf" ? 0.001 : 0;
}

export const EXECUTION_THRESHOLDS = {
  /** Cash balances with absolute value below this (NT$) snap to 0,
   *  clearing floating-point residue after fills. */
  cashZeroEpsilon: 0.01,
  /** Volume-share slippage impact (bps) at a fill share equal to the
   *  volume cap; grows with the square of share/cap. */
  slippageImpactBpsAtCap: 25,
  /** Cap on the volume-share slippage impact, bps. */
  slippageImpactCapBps: 500,
} as const;

/** Commission model: 0.1425% × discount, minimum NT$20 per order. */
export function realCommission(amount: number, discount: number): number {
  if (!(amount > 0)) return 0;
  return Math.max(20, roundMoney(amount * 0.001425 * discount));
}

/** Transaction tax on a sell fill (buys are never taxed). */
export function realTax(amount: number, kind: TickKind | null): number {
  const rate = taxRateForKind(kind);
  if (!(amount > 0) || rate <= 0) return 0;
  return roundMoney(amount * rate);
}

/**
 * Slippage fraction for a fill (VolumeShareSlippage concept): the
 * fixed basis points plus a volume-share impact that grows with the
 * square of the fill's share of the session's volume — at a share
 * equal to the volume cap the impact is +25 bps, capped at +500 bps.
 * Without volume data (the index) only the fixed part applies.
 */
export function slippageFraction(
  filledShares: number,
  dayVolume: number | null | undefined,
  cfg: RealModeOptions,
): number {
  let frac = Math.max(0, cfg.slippageBps) / 10000;
  if (
    dayVolume != null &&
    Number.isFinite(dayVolume) &&
    dayVolume > 0 &&
    filledShares > 0
  ) {
    const share = filledShares / dayVolume;
    const cap = Math.max(cfg.volumeLimitPct, 0.0001) / 100;
    const impactBps = Math.min(
      EXECUTION_THRESHOLDS.slippageImpactCapBps,
      EXECUTION_THRESHOLDS.slippageImpactBpsAtCap *
        (share / cap) *
        (share / cap),
    );
    frac += impactBps / 10000;
  }
  return frac;
}

export type FillResult = {
  filled: number;
  /** Execution price (slippage + tick applied). */
  price: number;
  /** Tick-aligned reference price before slippage. */
  refPrice: number;
  amount: number;
  commission: number;
  tax: number;
  slippageCost: number;
  volumeCapped: boolean;
  cashCapped: boolean;
  /** The volume cap in shares (Infinity when no volume data). */
  volumeCapQty: number;
};

/**
 * Computes one order's fill under the layer-2 models: volume-share
 * cap (partial fill), slippage price, commission / tax, and — for
 * buys — the available-cash cap. Pure arithmetic; the caller owns
 * the cash book and records the order.
 */
export function computeFill(args: {
  side: "buy" | "sell";
  rawPrice: number;
  desired: number;
  dayVolume: number | null | undefined;
  /** Buys only: cash available for buys — the settled bucket
   *  (under the loose settlement rule that is all cash, since sale
   *  proceeds settle immediately; under strict T+2 it excludes
   *  proceeds still waiting to settle). */
  settledCash: number;
  lotSize: number;
  allowOddLot: boolean;
  tickKind: TickKind | null;
  cfg: RealModeOptions;
}): FillResult {
  const { cfg, tickKind } = args;
  const refPrice =
    tickKind != null && Number.isFinite(args.rawPrice)
      ? roundToTickPrice(args.rawPrice, tickKind)
      : args.rawPrice;
  const step =
    args.lotSize > 0 && !args.allowOddLot
      ? args.lotSize
      : args.lotSize > 0
        ? 1
        : 0;
  const quantize = (q: number): number =>
    step > 0 ? Math.floor(q / step) * step : q;
  const empty: FillResult = {
    filled: 0,
    price: refPrice,
    refPrice,
    amount: 0,
    commission: 0,
    tax: 0,
    slippageCost: 0,
    volumeCapped: false,
    cashCapped: false,
    volumeCapQty: Infinity,
  };
  if (
    !Number.isFinite(args.rawPrice) ||
    args.rawPrice <= 0 ||
    !(args.desired > 0)
  ) {
    return empty;
  }
  let filled = quantize(args.desired);
  let volumeCapQty = Infinity;
  let volumeCapped = false;
  const vol = args.dayVolume;
  if (vol != null && Number.isFinite(vol) && vol > 0) {
    volumeCapQty = quantize((vol * cfg.volumeLimitPct) / 100);
    if (filled > volumeCapQty) {
      filled = volumeCapQty;
      volumeCapped = true;
    }
  }
  const frac = slippageFraction(filled, vol, cfg);
  const rawExec =
    args.side === "buy"
      ? args.rawPrice * (1 + frac)
      : args.rawPrice * (1 - frac);
  const price =
    tickKind != null ? roundToTickPrice(rawExec, tickKind) : rawExec;
  if (!(price > 0)) return { ...empty, price, refPrice };
  let cashCapped = false;
  if (args.side === "buy" && filled > 0) {
    const afford = (q: number): boolean =>
      q * price + realCommission(q * price, cfg.feeDiscount) <=
      args.settledCash + 1e-9;
    if (!afford(filled)) {
      cashCapped = true;
      const rate = 0.001425 * cfg.feeDiscount;
      // Largest affordable quantity by direct floor division.
      // Commission is max(20, amount × rate) (rounded to cents), so
      // q must satisfy both q×price×(1+rate) ≤ settledCash (the
      // rate regime) and q×price + 20 ≤ settledCash (the minimum-
      // commission regime); the tighter bound, floored to whole
      // lots, is the maximum affordable quantity. Computing it
      // directly — instead of stepping down from `filled` a bounded
      // number of times and zeroing the fill when that ran out —
      // means an affordable smaller quantity always fills.
      const capQty = Math.min(
        args.settledCash / (price * (1 + rate)),
        (args.settledCash - 20) / price,
      );
      let q: number;
      if (!Number.isFinite(capQty) || capQty <= 0) {
        q = 0;
      } else if (step > 0) {
        q = Math.min(filled, Math.floor(capQty / step) * step);
      } else {
        q = Math.min(filled, capQty);
      }
      // One afford verification: commission cent-rounding can push
      // the floored quantity a hair (≤ half a cent) over the cash
      // on hand. Drop step(s) covering that deficit — one step at
      // any tick price — rather than discarding the fill.
      if (q > 0 && !afford(q)) {
        if (step > 0) {
          const deficit =
            q * price +
            realCommission(q * price, cfg.feeDiscount) -
            args.settledCash;
          const stepsDown = Math.max(
            1,
            Math.ceil(deficit / (step * price)),
          );
          q = Math.max(0, q - stepsDown * step);
        } else {
          // Fractional shares: shrink to exactly what remains after
          // the (non-increasing) commission at the capped quantity.
          q = Math.max(
            0,
            (args.settledCash -
              realCommission(q * price, cfg.feeDiscount)) /
              price,
          );
        }
      }
      filled = q;
    }
  }
  const amount = filled * price;
  const commission =
    filled > 0 ? realCommission(amount, cfg.feeDiscount) : 0;
  const tax =
    args.side === "sell" && filled > 0 ? realTax(amount, tickKind) : 0;
  const slippageCost =
    filled > 0
      ? Math.max(
          0,
          (args.side === "buy" ? price - refPrice : refPrice - price) *
            filled,
        )
      : 0;
  return {
    filled,
    price,
    refPrice,
    amount,
    commission,
    tax,
    slippageCost: roundMoney(slippageCost),
    volumeCapped,
    cashCapped,
    volumeCapQty,
  };
}

/**
 * The real-mode cash book: settled vs unsettled cash, the order
 * log, and running cost totals. Under the strict T+2 rule sale
 * proceeds land in the unsettled queue and become available two
 * sessions later; under the loose rule (default) they are settled
 * — and therefore usable for buys — immediately, so the queue
 * stays empty and settled == total throughout.
 */
export class OrderBook {
  settled: number;
  readonly settlementRule: "loose" | "strict";
  private queue: Array<{ bar: number; amount: number }> = [];
  orders: SimOrder[] = [];
  totalCommission = 0;
  totalTax = 0;
  totalSlippage = 0;

  constructor(
    initCash: number,
    settlementRule: "loose" | "strict" = "loose",
  ) {
    this.settled = initCash;
    this.settlementRule = settlementRule;
  }

  /** Moves matured sale proceeds into settled cash at bar `bar`. */
  settle(bar: number): void {
    if (this.queue.length === 0) return;
    const keep: Array<{ bar: number; amount: number }> = [];
    for (const q of this.queue) {
      if (q.bar <= bar) this.settled += q.amount;
      else keep.push(q);
    }
    this.queue = keep;
  }

  unsettled(): number {
    return this.queue.reduce((s, q) => s + q.amount, 0);
  }

  total(): number {
    return this.settled + this.unsettled();
  }

  /** Syncs an externally tracked cash balance into the book: the
   *  caller owns the cash ledger (DCA keeps its own cash variable
   *  and never sells, so its queue stays empty) and the book only
   *  records orders. `totalCash` is the whole balance, so settled
   *  becomes totalCash minus whatever is still unsettled, keeping
   *  total() === totalCash instead of overwriting settled directly
   *  and silently breaking the settled/unsettled split. */
  syncSettled(totalCash: number): void {
    this.settled = totalCash - this.unsettled();
  }

  /** Sale proceeds: under the loose rule they are usable for buys
   *  immediately (settled at once); under strict T+2 they settle
   *  two sessions after the sale bar. */
  creditSale(bar: number, amount: number): void {
    if (!(amount > 0)) return;
    if (this.settlementRule === "loose") this.settled += amount;
    else this.queue.push({ bar: bar + 2, amount });
  }

  record(order: SimOrder): void {
    this.orders.push(order);
    this.totalCommission += order.commission;
    this.totalTax += order.tax;
    this.totalSlippage += order.slippageCost;
  }

  costs(initCash: number, endValue: number): CostSummary {
    const totalCosts =
      this.totalCommission + this.totalTax + this.totalSlippage;
    const netProfit = endValue - initCash;
    const grossProfit = netProfit + totalCosts;
    return {
      totalCommission: roundMoney(this.totalCommission),
      totalTax: roundMoney(this.totalTax),
      totalSlippage: roundMoney(this.totalSlippage),
      totalCosts: roundMoney(totalCosts),
      grossProfit: roundMoney(grossProfit),
      netProfit: roundMoney(netProfit),
      grossReturnPct: initCash > 0 ? (grossProfit / initCash) * 100 : 0,
      netReturnPct: initCash > 0 ? (netProfit / initCash) * 100 : 0,
      costSharePct:
        grossProfit > 0 ? (totalCosts / grossProfit) * 100 : null,
      settledCashEnd: roundMoney(this.settled),
      unsettledCashEnd: roundMoney(this.unsettled()),
    };
  }
}

/** Chinese explanation for a partial / unfilled order, composed from
 *  the fill outcome. */
export function fillNote(args: {
  side: "buy" | "sell";
  desired: number;
  fill: FillResult;
  dayVolume: number | null | undefined;
  cfg: RealModeOptions;
}): { reason: string; note: string } {
  const { fill, cfg } = args;
  const volText =
    args.dayVolume != null && Number.isFinite(args.dayVolume)
      ? `當日成交量 ${Math.round(args.dayVolume).toLocaleString("en-US")} 股`
      : "當日成交量待更新";
  const strict = settlementRuleOf(cfg) === "strict";
  if (fill.filled <= 0) {
    if (fill.volumeCapped || fill.volumeCapQty <= 0) {
      return {
        reason: "volume",
        note: `成交量佔比上限 ${cfg.volumeLimitPct}%：${volText}，上限內可成交股數為 0，本筆未成交`,
      };
    }
    if (args.side === "buy") {
      // The cash_settlement reason exists only under strict T+2;
      // under the loose rule a cash-short buy is plain cash.
      return strict
        ? {
            reason: "cash_settlement",
            note: "已交割現金不足（賣出款項 T+2 尚未交割或現金不足），本筆未成交",
          }
        : { reason: "cash", note: "可用現金不足，本筆未成交" };
    }
    // A sell has no cash constraint: the remaining causes (invalid
    // price, quantity below one lot) carry no cash reason code.
    return { reason: "", note: "本筆未成交" };
  }
  if (fill.filled < args.desired) {
    const parts: string[] = [];
    if (fill.volumeCapped) {
      parts.push(
        `成交量佔比上限 ${cfg.volumeLimitPct}%（${volText}），只成交上限內股數，其餘未成交部分於當日收盤後取消`,
      );
    }
    if (fill.cashCapped && args.side === "buy") {
      parts.push(
        strict
          ? "已交割現金不足（賣出款項 T+2 尚未交割），依可用資金縮小買進股數"
          : "可用現金不足，依可用資金縮小買進股數",
      );
    }
    if (args.side === "sell" && parts.length === 0) {
      parts.push("部分成交，其餘未成交");
    }
    return {
      reason: fill.volumeCapped
        ? "volume"
        : args.side === "sell"
          ? ""
          : strict
            ? "cash_settlement"
            : "cash",
      note: parts.join("；"),
    };
  }
  return { reason: "", note: "" };
}


export type SimTrade = {
  entryIndex: number;
  entryDate: string;
  entryPrice: number;
  exitIndex: number | null;
  exitDate: string | null;
  exitPrice: number | null;
  shares: number;
  /** Realized P/L for closed trades; marked at the final close for
   *  a still-open trade (flagged by `open`). */
  pnl: number | null;
  returnPct: number | null;
  open: boolean;
  /** Basket strategies only: the symbol this trade belongs to. */
  symbol?: string;
  /** "stop_loss" / "take_profit" when a phase-4 stop rule closed
   *  the trade; null for ordinary signal exits. */
  exitReason?: "stop_loss" | "take_profit" | null;
};

export type SimResult = {
  trades: SimTrade[];
  /** End-of-day equity (cash + shares × close) per bar. */
  equity: Float64Array;
  endCash: number;
  endShares: number;
  /** Signals the price-limit rule kept from executing (empty unless
   *  SimOptions.tickKind was set). */
  blocked: BlockedSignal[];
  /** Layer 2: the order log (empty unless real mode was on). */
  orders: SimOrder[];
  /** Layer 2: the cost summary (null unless real mode was on). */
  costs: CostSummary | null;
};

/**
 * P/L of a trade against its cost basis: pnl = value − cost, where
 * `value` is the net sale proceeds for a closed trade or the plain
 * market value (shares × last close) for a still-open one.
 * returnPct is pnl / cost × 100, null when the cost basis is not
 * positive. This is the one place the formula lives: every
 * simulator's open-trade mark goes through markOpenTrade below,
 * the rebalance average-cost sells through AvgCostBook, and the
 * closed-trade records (signals real/layer 1, rotation real/layer
 * 1) call it directly — so the convention cannot drift between
 * copies. (DCA's after-the-fact commission fold keeps its own
 * arithmetic: its returnPct guard falls back to the pre-fold
 * value instead of null.)
 */
export function tradePnl(
  value: number,
  cost: number,
): { pnl: number; returnPct: number | null } {
  const pnl = value - cost;
  return { pnl, returnPct: cost > 0 ? (pnl / cost) * 100 : null };
}

/**
 * Mark a still-open trade at the final close (unrealized; the
 * stats layer excludes open trades from win-rate etc.).
 *
 * B10 convention — 市價不折 (mark at market, no sell-fee discount):
 * the mark value is shares × lastClose exactly, the same value the
 * equity curve carries (cash + shares × close), so equity
 * reconciles with cash plus the open trades' pnl. The buy fee /
 * commission stays in the cost basis; the sell fee and tax are
 * charged only when the trade actually closes, never discounted
 * from an unrealized mark. The caller supplies the cost basis in
 * its own convention: layer 1 passes shares × entryPrice ×
 * (1 + feeRate), real mode the entry fills' amount + commission
 * (posTotalCost / entryCost / totalCost), DCA and dividend
 * reinvestment their per-purchase cost (real mode folds each
 * purchase's commission in afterwards / into the basis).
 */
export function markOpenTrade(
  trade: SimTrade,
  lastClose: number,
  cost: number,
): void {
  const { pnl, returnPct } = tradePnl(trade.shares * lastClose, cost);
  trade.pnl = pnl;
  trade.returnPct = returnPct;
}

/**
 * Average-cost bookkeeping shared by the two rebalance simulators
 * (real mode and layer 1), built on tradePnl like the open-trade
 * marks above. recordBuy folds a purchase's spend (real mode:
 * amount + commission; layer 1: qty × price × (1 + feeRate)) into
 * the symbol's per-share average cost; sellPnl values a sell leg
 * against that average. The caller keeps its own sharesBy ledger
 * and passes the pre-buy share count in.
 */
export class AvgCostBook {
  private avgCostBy = new Map<string, number>();

  /** The symbol's per-share average cost (0 when never bought). */
  avgCost(symbol: string): number {
    return finiteOrZero(this.avgCostBy.get(symbol));
  }

  recordBuy(
    symbol: string,
    prevShares: number,
    addedShares: number,
    spend: number,
  ): void {
    const prevCost = this.avgCost(symbol);
    this.avgCostBy.set(
      symbol,
      prevShares + addedShares > 0
        ? (prevShares * prevCost + spend) / (prevShares + addedShares)
        : 0,
    );
  }

  sellPnl(
    symbol: string,
    qty: number,
    proceeds: number,
  ): { avgCost: number; pnl: number; returnPct: number | null } {
    const avgCost = this.avgCost(symbol);
    const cost = qty * avgCost;
    const { pnl } = tradePnl(proceeds, cost);
    // The returnPct guard is avgCost > 0, not cost > 0, exactly as
    // the two inline copies had it.
    return {
      avgCost,
      pnl,
      returnPct: avgCost > 0 ? (pnl / cost) * 100 : null,
    };
  }
}

/**
 * Shared real-mode buy execution for the three real-mode simulators
 * (signals, rotation, rebalance): computeFill -> fillNote ->
 * book.record (filled / partial / unfilled) -> debit settled cash.
 * The caller sizes `desired` itself (signals and rotation go all-in
 * by book.total(), rebalance passes its target delta) and passes its
 * own allowOddLot (signals: opts.allowOddLot; the baskets: false)
 * and symbol (signals: null; the baskets: the member symbol).
 * Position bookkeeping stays with the caller, applied to the
 * returned fill — signals track posEntryIndex / posTotalCost /
 * posShares (with posEntryPrice kept at the bare fill.price, the
 * stop-loss / take-profit basis), rotation its holdBox, rebalance
 * sharesBy / AvgCostBook. Returns null when there is nothing to
 * bookkeep: a limit-up block (recorded unfilled and pushed to
 * `blocked`; signals only — the basket simulators deliberately have
 * no price-limit check) or an invalid raw price (nothing recorded).
 * Basket callers pass fallbackNote (their leg reason), used when the
 * fill itself carries no note; signals pass none and keep the fill
 * note as-is.
 */
export function execBuyOrder(
  book: OrderBook,
  args: {
    signalDate: string;
    date: string;
    symbol: string | null;
    rawPrice: number;
    desired: number;
    dayVolume: number | undefined;
    lotSize: number;
    allowOddLot: boolean;
    tickKind: TickKind | null;
    cfg: RealModeOptions;
    fallbackNote?: string;
    block?: BlockedSignal | null;
    blocked?: BlockedSignal[];
  },
): FillResult | null {
  const { cfg, tickKind, desired } = args;
  if (args.block) {
    const refGuess =
      tickKind != null && Number.isFinite(args.rawPrice)
        ? roundToTickPrice(args.rawPrice, tickKind)
        : args.rawPrice;
    args.blocked?.push(args.block);
    book.record({
      signalDate: args.signalDate,
      date: args.date,
      symbol: args.symbol,
      side: "buy",
      status: "unfilled",
      orderedShares: desired,
      filledShares: 0,
      refPrice: Number.isFinite(refGuess) ? refGuess : null,
      price: null,
      amount: 0,
      commission: 0,
      tax: 0,
      slippageCost: 0,
      reason: "limit_up",
      note: `訊號日收盤達漲停價 ${args.block.limitPrice}，次一交易日買進未成交`,
    });
    return null;
  }
  if (!Number.isFinite(args.rawPrice) || args.rawPrice <= 0) return null;
  const fill = computeFill({
    side: "buy",
    rawPrice: args.rawPrice,
    desired,
    dayVolume: args.dayVolume,
    settledCash: book.settled,
    lotSize: args.lotSize,
    allowOddLot: args.allowOddLot,
    tickKind,
    cfg,
  });
  const { reason, note } = fillNote({
    side: "buy",
    desired,
    fill,
    dayVolume: args.dayVolume,
    cfg,
  });
  book.record({
    signalDate: args.signalDate,
    date: args.date,
    symbol: args.symbol,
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
    note: args.fallbackNote != null ? note || args.fallbackNote : note,
  });
  if (fill.filled > 0) book.settled -= fill.amount + fill.commission;
  return fill;
}

/**
 * Shared real-mode sell execution for the three real-mode simulators
 * (signals, rotation, rebalance): computeFill -> fillNote ->
 * book.record (filled / partial / unfilled) -> credit the net
 * proceeds (amount − commission − tax) to the book at `barIndex`
 * under the settlement rule. The caller sizes `desired` itself
 * (signals and rotation sell the whole holding, rebalance passes
 * its target delta) and passes its own allowOddLot (signals:
 * opts.allowOddLot; the baskets: false) and symbol (signals: null;
 * the baskets: the member symbol). Position bookkeeping stays with
 * the caller, applied to the returned fill — signals track
 * posEntryIndex / posTotalCost / posShares, rotation its holdBox,
 * rebalance sharesBy / AvgCostBook; each recomputes the same net for
 * its P/L record. Returns null when there is nothing to bookkeep:
 * a limit-down block (recorded unfilled and pushed to `blocked`;
 * signals only — the basket simulators deliberately have no
 * price-limit check, and a stop/take exit never passes a block) or
 * an invalid raw price (nothing recorded). Basket callers pass
 * fallbackNote (their leg reason), used when the fill itself
 * carries no note; signals pass notePrefix instead （停損觸發 /
 * 停利觸發）, always prepended to the fill note.
 */
export function execSellOrder(
  book: OrderBook,
  args: {
    barIndex: number;
    signalDate: string;
    date: string;
    symbol: string | null;
    rawPrice: number;
    desired: number;
    dayVolume: number | undefined;
    lotSize: number;
    allowOddLot: boolean;
    tickKind: TickKind | null;
    cfg: RealModeOptions;
    fallbackNote?: string;
    notePrefix?: string;
    block?: BlockedSignal | null;
    blocked?: BlockedSignal[];
  },
): FillResult | null {
  const { cfg, tickKind, desired } = args;
  if (args.block) {
    const refGuess =
      tickKind != null && Number.isFinite(args.rawPrice)
        ? roundToTickPrice(args.rawPrice, tickKind)
        : args.rawPrice;
    args.blocked?.push(args.block);
    book.record({
      signalDate: args.signalDate,
      date: args.date,
      symbol: args.symbol,
      side: "sell",
      status: "unfilled",
      orderedShares: desired,
      filledShares: 0,
      refPrice: Number.isFinite(refGuess) ? refGuess : null,
      price: null,
      amount: 0,
      commission: 0,
      tax: 0,
      slippageCost: 0,
      reason: "limit_down",
      note: `訊號日收盤達跌停價 ${args.block.limitPrice}，次一交易日賣出未成交`,
    });
    return null;
  }
  if (!Number.isFinite(args.rawPrice) || args.rawPrice <= 0) return null;
  const fill = computeFill({
    side: "sell",
    rawPrice: args.rawPrice,
    desired,
    dayVolume: args.dayVolume,
    settledCash: book.settled,
    lotSize: args.lotSize,
    allowOddLot: args.allowOddLot,
    tickKind,
    cfg,
  });
  const { reason, note: fillNoteText } = fillNote({
    side: "sell",
    desired,
    fill,
    dayVolume: args.dayVolume,
    cfg,
  });
  const note =
    args.notePrefix != null
      ? `${args.notePrefix}${fillNoteText ? `；${fillNoteText}` : ""}`
      : args.fallbackNote != null
        ? fillNoteText || args.fallbackNote
        : fillNoteText;
  book.record({
    signalDate: args.signalDate,
    date: args.date,
    symbol: args.symbol,
    side: "sell",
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
    tax: fill.tax,
    slippageCost: fill.slippageCost,
    reason,
    note,
  });
  if (fill.filled > 0) {
    book.creditSale(args.barIndex, fill.amount - fill.commission - fill.tax);
  }
  return fill;
}

/**
 * Real-mode twin of simulateFromSignals: same signals, same layer-1
 * rules (next-open execution, tick grid, ±10% limits, lot sizing),
 * but every execution goes through the layer-2 order machinery —
 * commission model, volume-share slippage, partial fills, and the
 * settlement rule (loose: sale proceeds fund buys immediately;
 * strict T+2: buys are sized by settled cash only and proceeds
 * settle two sessions later). Trades are recorded per sell fill, so
 * a partially sold position produces one closed record per fill
 * plus a residual open record.
 */
function simulateFromSignalsReal(
  bars: Bars,
  entries: Uint8Array,
  exits: Uint8Array,
  opts: SimOptions,
): SimResult {
  const cfg = opts.realMode as RealModeOptions;
  const n = bars.dates.length;
  const equity = new Float64Array(n);
  // Forward-filled closes for marking to market: a bad bar marks
  // at the previous finite close; before the first finite close the
  // mark stays NaN and positionValue counts cash only (no future
  // price is ever backfilled into those bars).
  const closeFill = forwardFillFinite(bars.close);
  const trades: SimTrade[] = [];
  const blocked: BlockedSignal[] = [];
  const book = new OrderBook(opts.initCash, settlementRuleOf(cfg));
  const tickKind = opts.tickKind ?? null;
  let shares = 0;
  // Open-position cost basis (entry fills incl. commission).
  let posEntryIndex = -1;
  let posEntryDate = "";
  // Bare fill price (excl. commission): the stop-loss / take-profit
  // basis, unified with layer 1. Fees enter P/L only, via
  // posTotalCost below.
  let posEntryPrice = 0;
  let posTotalCost = 0;
  let posShares = 0;

  const desiredBuyQty = (refPrice: number): number => {
    const total = book.total();
    if (!(refPrice > 0) || total <= 0) return 0;
    return opts.lotSize > 0 && !opts.allowOddLot
      ? Math.floor(total / refPrice / opts.lotSize) * opts.lotSize
      : opts.lotSize > 0
        ? Math.floor(total / refPrice)
        : total / refPrice;
  };

  const execBuy = (i: number, signalIdx: number): void => {
    const rawOpen = bars.open[i] ?? NaN;
    const date = bars.dates[i] ?? "";
    const block = limitBlock(
      bars,
      signalIdx,
      "buy",
      tickKind,
      opts.firstPrevClose,
    );
    const refGuess =
      tickKind != null && Number.isFinite(rawOpen)
        ? roundToTickPrice(rawOpen, tickKind)
        : rawOpen;
    const fill = execBuyOrder(book, {
      signalDate: bars.dates[signalIdx] ?? "",
      date,
      symbol: null,
      rawPrice: rawOpen,
      desired: desiredBuyQty(refGuess),
      dayVolume: bars.volume?.[i],
      lotSize: opts.lotSize,
      allowOddLot: opts.allowOddLot ?? false,
      tickKind,
      cfg,
      block,
      blocked,
    });
    if (!fill || fill.filled <= 0) return;
    shares = fill.filled;
    posEntryIndex = i;
    posEntryDate = date;
    posTotalCost = fill.amount + fill.commission;
    posShares = fill.filled;
    // Stop/take basis is the bare fill price, same as layer 1's
    // entry price; commission stays in posTotalCost and reaches
    // P/L through the cost portion, not the trigger levels.
    posEntryPrice = fill.price;
  };

  const execSell = (
    i: number,
    signalIdx: number,
    rawPrice: number,
    stopReason: "stop_loss" | "take_profit" | null,
  ): void => {
    if (shares <= 0) return;
    const signalDate =
      stopReason != null
        ? (bars.dates[i] ?? "")
        : (bars.dates[signalIdx] ?? "");
    const date = bars.dates[i] ?? "";
    const fill = execSellOrder(book, {
      barIndex: i,
      signalDate,
      date,
      symbol: null,
      rawPrice,
      desired: shares,
      dayVolume: bars.volume?.[i],
      lotSize: opts.lotSize,
      allowOddLot: opts.allowOddLot ?? false,
      tickKind,
      cfg,
      notePrefix:
        stopReason != null
          ? `${stopReason === "stop_loss" ? "停損" : "停利"}觸發`
          : undefined,
      block:
        stopReason == null
          ? limitBlock(bars, signalIdx, "sell", tickKind, opts.firstPrevClose)
          : null,
      blocked,
    });
    if (!fill || fill.filled <= 0) return;
    const net = fill.amount - fill.commission - fill.tax;
    const costPortion =
      posShares > 0 ? posTotalCost * (fill.filled / posShares) : 0;
    const { pnl, returnPct } = tradePnl(net, costPortion);
    trades.push({
      entryIndex: posEntryIndex,
      entryDate: posEntryDate,
      entryPrice: posEntryPrice,
      exitIndex: i,
      exitDate: date,
      exitPrice: fill.price,
      shares: fill.filled,
      pnl,
      returnPct,
      open: false,
      exitReason: stopReason,
    });
    shares -= fill.filled;
    posTotalCost -= costPortion;
    posShares -= fill.filled;
    if (shares <= 0) {
      shares = 0;
      posShares = 0;
      posTotalCost = 0;
    }
  };

  const stopLossPct = finiteOrZero(opts.stopLossPct);
  const takeProfitPct = finiteOrZero(opts.takeProfitPct);

  for (let i = 0; i < n; i++) {
    book.settle(i);
    if (i > 0) {
      if (shares > 0 && exits[i - 1] === 1) {
        execSell(i, i - 1, bars.open[i] ?? NaN, null);
      } else if (shares === 0 && entries[i - 1] === 1) {
        execBuy(i, i - 1);
      }
    }
    // Stop-loss / take-profit overlay, same intraday rule as the
    // base simulator; the exit goes through the order machinery.
    // Checks start the bar AFTER entry: the entry bar's own range
    // (whose open is the entry price) never triggers a same-day exit.
    if (
      shares > 0 &&
      i > posEntryIndex &&
      (stopLossPct > 0 || takeProfitPct > 0)
    ) {
      const entry = posEntryPrice;
      const op = bars.open[i] ?? NaN;
      const hi = bars.high[i] ?? NaN;
      const lo = bars.low[i] ?? NaN;
      let exitPrice: number | null = null;
      let reason: "stop_loss" | "take_profit" | null = null;
      if (stopLossPct > 0 && Number.isFinite(lo)) {
        const stopPrice = entry * (1 - stopLossPct / 100);
        if (lo <= stopPrice) {
          exitPrice = Number.isFinite(op) ? Math.min(op, stopPrice) : stopPrice;
          reason = "stop_loss";
        }
      }
      if (exitPrice == null && takeProfitPct > 0 && Number.isFinite(hi)) {
        const takePrice = entry * (1 + takeProfitPct / 100);
        if (hi >= takePrice) {
          exitPrice = Number.isFinite(op) ? Math.max(op, takePrice) : takePrice;
          reason = "take_profit";
        }
      }
      if (exitPrice != null && reason != null) {
        execSell(i, i, exitPrice, reason);
      }
    }
    equity[i] = book.total() + positionValue(shares, closeFill[i]);
  }

  // A signal set on the last bar never gets a next session: the
  // order stays pending.
  if (n > 0) {
    const j = n - 1;
    if (shares === 0 && entries[j] === 1) {
      const lastClose = bars.close[j] ?? NaN;
      const ref =
        tickKind != null && Number.isFinite(lastClose)
          ? roundToTickPrice(lastClose, tickKind)
          : lastClose;
      book.record({
        signalDate: bars.dates[j] ?? "",
        date: "",
        symbol: null,
        side: "buy",
        status: "pending",
        orderedShares: desiredBuyQty(ref),
        filledShares: 0,
        refPrice: Number.isFinite(ref) ? ref : null,
        price: null,
        amount: 0,
        commission: 0,
        tax: 0,
        slippageCost: 0,
        reason: "",
        note: "訊號於區間最後一個交易日收盤產生，尚待次一交易日執行",
      });
    } else if (shares > 0 && exits[j] === 1) {
      book.record({
        signalDate: bars.dates[j] ?? "",
        date: "",
        symbol: null,
        side: "sell",
        status: "pending",
        orderedShares: shares,
        filledShares: 0,
        refPrice: null,
        price: null,
        amount: 0,
        commission: 0,
        tax: 0,
        slippageCost: 0,
        reason: "",
        note: "訊號於區間最後一個交易日收盤產生，尚待次一交易日執行",
      });
    }
  }

  if (shares > 0 && posShares > 0) {
    const openTrade: SimTrade = {
      entryIndex: posEntryIndex,
      entryDate: posEntryDate,
      entryPrice: posEntryPrice,
      exitIndex: null,
      exitDate: null,
      exitPrice: null,
      shares,
      pnl: null,
      returnPct: null,
      open: true,
    };
    // 市價不折： mark at shares × lastClose against posTotalCost
    // (entry fills incl. commission), no sell-fee discount.
    markOpenTrade(openTrade, finiteOrZero(closeFill[n - 1]), posTotalCost);
    trades.push(openTrade);
  }

  const endValue =
    n > 0 ? finiteOr(equity[n - 1], opts.initCash) : opts.initCash;
  return {
    trades,
    equity,
    endCash: book.total(),
    endShares: shares,
    blocked,
    orders: book.orders,
    costs: book.costs(opts.initCash, endValue),
  };
}

/**
 * Simulates a long-only, all-in/all-out portfolio from entry/exit
 * signal columns. A signal set at the close of bar i executes at the
 * open of bar i+1 — signals never trade on their own bar's prices.
 */
export function simulateFromSignals(
  bars: Bars,
  entries: Uint8Array,
  exits: Uint8Array,
  opts: SimOptions,
): SimResult {
  if (opts.realMode) return simulateFromSignalsReal(bars, entries, exits, opts);
  const n = bars.dates.length;
  const equity = new Float64Array(n);
  // Forward-filled closes for marking to market: a bad bar marks
  // at the previous finite close; before the first finite close the
  // mark stays NaN and positionValue counts cash only (no future
  // price is ever backfilled into those bars).
  const closeFill = forwardFillFinite(bars.close);
  const trades: SimTrade[] = [];
  const blocked: BlockedSignal[] = [];
  let cash = opts.initCash;
  let shares = 0;
  let openTrade: SimTrade | null = null;

  const tickKind = opts.tickKind ?? null;
  const execPrice = (raw: number): number =>
    tickKind != null && Number.isFinite(raw)
      ? roundToTickPrice(raw, tickKind)
      : raw;

  const buyAll = (i: number): void => {
    const price = execPrice(bars.open[i] ?? NaN);
    if (!Number.isFinite(price) || price <= 0 || cash <= 0) return;
    const costPerShare = price * (1 + opts.feeRate);
    const qty =
      opts.lotSize > 0 && !opts.allowOddLot
        ? Math.floor(cash / costPerShare / opts.lotSize) * opts.lotSize
        : opts.lotSize > 0
          ? Math.floor(cash / costPerShare)
          : cash / costPerShare;
    if (qty <= 0) return;
    cash -= qty * costPerShare;
    if (Math.abs(cash) < EXECUTION_THRESHOLDS.cashZeroEpsilon) cash = 0;
    shares = qty;
    openTrade = {
      entryIndex: i,
      entryDate: bars.dates[i] ?? "",
      entryPrice: price,
      exitIndex: null,
      exitDate: null,
      exitPrice: null,
      shares: qty,
      pnl: null,
      returnPct: null,
      open: true,
    };
    trades.push(openTrade);
  };

  const sellAll = (i: number): void => {
    const price = execPrice(bars.open[i] ?? NaN);
    if (!Number.isFinite(price) || price <= 0 || shares <= 0 || !openTrade) {
      return;
    }
    closeAt(i, price, null);
  };

  const closeAt = (
    i: number,
    price: number,
    reason: "stop_loss" | "take_profit" | null,
  ): void => {
    if (!openTrade) return;
    const proceeds = shares * price * (1 - opts.feeRate);
    const cost = openTrade.shares * openTrade.entryPrice * (1 + opts.feeRate);
    openTrade.exitIndex = i;
    openTrade.exitDate = bars.dates[i] ?? "";
    openTrade.exitPrice = price;
    const { pnl, returnPct } = tradePnl(proceeds, cost);
    openTrade.pnl = pnl;
    openTrade.returnPct = returnPct;
    openTrade.open = false;
    openTrade.exitReason = reason;
    cash += proceeds;
    shares = 0;
    openTrade = null;
  };

  const stopLossPct = finiteOrZero(opts.stopLossPct);
  const takeProfitPct = finiteOrZero(opts.takeProfitPct);

  for (let i = 0; i < n; i++) {
    if (i > 0) {
      if (shares > 0 && exits[i - 1] === 1) {
        const block = limitBlock(
          bars,
          i - 1,
          "sell",
          tickKind,
          opts.firstPrevClose,
        );
        if (block) blocked.push(block);
        else sellAll(i);
      } else if (shares === 0 && entries[i - 1] === 1) {
        const block = limitBlock(
          bars,
          i - 1,
          "buy",
          tickKind,
          opts.firstPrevClose,
        );
        if (block) blocked.push(block);
        else buyAll(i);
      }
    }
    // Stop-loss / take-profit (phase 4): evaluated on bar i's own
    // range against the bare entry price (fees enter P/L only, the
    // same basis as real mode), executed at the stop / take
    // price — or at the open when the bar gaps straight past it.
    // When both levels are inside one bar's range the stop-loss
    // wins (the conservative reading). This is the one deliberate
    // exception to next-open execution: a stop is an intraday rule.
    // Checks start the bar AFTER entry: the entry bar's own range
    // (whose open is the entry price) never triggers a same-day exit.
    // (The open trade is read back through the trades array, like
    // the mark-to-market below: `openTrade` is mutated inside the
    // buy/sell closures, which TS cannot track.)
    const openNow = trades[trades.length - 1];
    if (
      shares > 0 &&
      openNow &&
      openNow.open &&
      i > openNow.entryIndex &&
      (stopLossPct > 0 || takeProfitPct > 0)
    ) {
      const entry = openNow.entryPrice;
      const op = bars.open[i] ?? NaN;
      const hi = bars.high[i] ?? NaN;
      const lo = bars.low[i] ?? NaN;
      let exitPrice: number | null = null;
      let reason: "stop_loss" | "take_profit" | null = null;
      if (stopLossPct > 0 && Number.isFinite(lo)) {
        const stopPrice = entry * (1 - stopLossPct / 100);
        if (lo <= stopPrice) {
          exitPrice = Number.isFinite(op) ? Math.min(op, stopPrice) : stopPrice;
          reason = "stop_loss";
        }
      }
      if (exitPrice == null && takeProfitPct > 0 && Number.isFinite(hi)) {
        const takePrice = entry * (1 + takeProfitPct / 100);
        if (hi >= takePrice) {
          exitPrice = Number.isFinite(op) ? Math.max(op, takePrice) : takePrice;
          reason = "take_profit";
        }
      }
      if (exitPrice != null && reason != null) closeAt(i, exitPrice, reason);
    }
    equity[i] = cash + positionValue(shares, closeFill[i]);
  }

  // Mark a still-open trade at the final close. Read it back
  // through the trades array: `openTrade` itself is mutated inside
  // the buy/sell closures, which TS cannot track. markOpenTrade
  // applies the 市價不折 convention (no sell-fee discount; the buy
  // fee stays in the cost basis passed here).
  const lastTrade = trades[trades.length - 1];
  if (lastTrade && lastTrade.open) {
    const cost = lastTrade.shares * lastTrade.entryPrice * (1 + opts.feeRate);
    markOpenTrade(lastTrade, finiteOrZero(closeFill[n - 1]), cost);
  }

  return {
    trades,
    equity,
    endCash: cash,
    endShares: shares,
    blocked,
    orders: [],
    costs: null,
  };
}

/** Real-mode buy-and-hold: the single opening purchase goes
 *  through the order machinery (commission, slippage, volume cap,
 *  settled-cash sizing); the position is then held to the end. */
function simulateBuyHoldReal(bars: Bars, opts: SimOptions): SimResult {
  const cfg = opts.realMode as RealModeOptions;
  const n = bars.dates.length;
  const equity = new Float64Array(n).fill(opts.initCash);
  // Forward-filled closes for marking to market: a bad bar marks
  // at the previous finite close; before the first finite close the
  // mark stays NaN and positionValue counts cash only (no future
  // price is ever backfilled into those bars).
  const closeFill = forwardFillFinite(bars.close);
  const book = new OrderBook(opts.initCash, settlementRuleOf(cfg));
  const tickKind = opts.tickKind ?? null;
  if (n === 0) {
    return {
      trades: [],
      equity,
      endCash: opts.initCash,
      endShares: 0,
      blocked: [],
      orders: [],
      costs: book.costs(opts.initCash, opts.initCash),
    };
  }
  const rawOpen = bars.open[0] ?? NaN;
  let shares = 0;
  let entryCost = 0;
  let trade: SimTrade | null = null;
  if (Number.isFinite(rawOpen) && rawOpen > 0) {
    const ref =
      tickKind != null ? roundToTickPrice(rawOpen, tickKind) : rawOpen;
    const desired =
      opts.lotSize > 0 && !opts.allowOddLot
        ? Math.floor(opts.initCash / ref / opts.lotSize) * opts.lotSize
        : opts.lotSize > 0
          ? Math.floor(opts.initCash / ref)
          : opts.initCash / ref;
    const dayVolume = bars.volume?.[0];
    const fill = computeFill({
      side: "buy",
      rawPrice: rawOpen,
      desired,
      dayVolume,
      settledCash: book.settled,
      lotSize: opts.lotSize,
      allowOddLot: opts.allowOddLot ?? false,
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
      signalDate: bars.dates[0] ?? "",
      date: bars.dates[0] ?? "",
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
      note,
    });
    if (fill.filled > 0) {
      book.settled -= fill.amount + fill.commission;
      shares = fill.filled;
      entryCost = fill.amount + fill.commission;
      trade = {
        entryIndex: 0,
        entryDate: bars.dates[0] ?? "",
        entryPrice: fill.price,
        exitIndex: null,
        exitDate: null,
        exitPrice: null,
        shares,
        pnl: null,
        returnPct: null,
        open: true,
      };
    }
  }
  for (let i = 0; i < n; i++) {
    equity[i] = book.total() + positionValue(shares, closeFill[i]);
  }
  if (trade) {
    markOpenTrade(trade, finiteOrZero(closeFill[n - 1]), entryCost);
  }
  const endValue = finiteOr(equity[n - 1], opts.initCash);
  return {
    trades: trade ? [trade] : [],
    equity,
    endCash: book.total(),
    endShares: shares,
    blocked: [],
    orders: book.orders,
    costs: book.costs(opts.initCash, endValue),
  };
}

/** Buy at the first bar's open with all cash and hold to the end. */
export function simulateBuyHold(bars: Bars, opts: SimOptions): SimResult {
  if (opts.realMode) return simulateBuyHoldReal(bars, opts);
  const n = bars.dates.length;
  const flat: SimResult = {
    trades: [],
    equity: new Float64Array(n).fill(opts.initCash),
    endCash: opts.initCash,
    endShares: 0,
    blocked: [],
    orders: [],
    costs: null,
  };
  // simulateFromSignals cannot execute on bar 0 (there is no prior
  // close inside the window), so the buy-and-hold purchase at the
  // first bar's open is done directly here.
  const rawPrice = bars.open[0] ?? NaN;
  const price =
    opts.tickKind != null && Number.isFinite(rawPrice)
      ? roundToTickPrice(rawPrice, opts.tickKind)
      : rawPrice;
  if (n === 0 || !Number.isFinite(price) || price <= 0) return flat;
  const costPerShare = price * (1 + opts.feeRate);
  const qty =
    opts.lotSize > 0 && !opts.allowOddLot
      ? Math.floor(opts.initCash / costPerShare / opts.lotSize) *
        opts.lotSize
      : opts.lotSize > 0
        ? Math.floor(opts.initCash / costPerShare)
        : opts.initCash / costPerShare;
  if (qty <= 0) return flat;
  let cash = opts.initCash - qty * costPerShare;
  if (Math.abs(cash) < EXECUTION_THRESHOLDS.cashZeroEpsilon) cash = 0;
  const equity = new Float64Array(n);
  // Forward-filled closes for marking to market: a bad bar marks
  // at the previous finite close; before the first finite close the
  // mark stays NaN and positionValue counts cash only (no future
  // price is ever backfilled into those bars).
  const closeFill = forwardFillFinite(bars.close);
  for (let i = 0; i < n; i++)
    equity[i] = cash + positionValue(qty, closeFill[i]);
  const trade: SimTrade = {
    entryIndex: 0,
    entryDate: bars.dates[0] ?? "",
    entryPrice: price,
    exitIndex: null,
    exitDate: null,
    exitPrice: null,
    shares: qty,
    pnl: null,
    returnPct: null,
    open: true,
  };
  // 市價不折 (markOpenTrade): the buy fee stays in qty ×
  // costPerShare; no sell-fee discount on the unrealized mark.
  markOpenTrade(trade, finiteOrZero(closeFill[n - 1]), qty * costPerShare);
  return {
    trades: [trade],
    equity,
    endCash: cash,
    endShares: qty,
    blocked: [],
    orders: [],
    costs: null,
  };
}
