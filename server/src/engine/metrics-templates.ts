// engine/metrics-templates — 績效指標、回撤分析、策略範本、統一估值 valuePositions、五 k 投票與昨收交叉校驗（P2 自 engine.ts 拆出）。
import { type Bars, finiteOr, finiteOrZero, forwardFillFinite } from "./foundation";
import { IndicatorFactory } from "./indicators";
import { crossedAbove, crossedBelow } from "./market-rules";
import { type SimTrade } from "./simulation";
import {
  CHANNEL_TARGET_BEARISH,
  CHANNEL_TARGET_BULLISH,
  DIRECTION_DOWN_THRESHOLD,
  DIRECTION_UP_THRESHOLD,
} from "../shared/constants";
import { round2, valuePosition } from "../shared/math";

// ---------------------------------------------------------------------------
// 4. Performance metrics (portfolio.stats() equivalent)
// ---------------------------------------------------------------------------

export type PerfStats = {
  startDate: string;
  endDate: string;
  /** Calendar days between the first and last session. */
  periodDays: number;
  tradingDays: number;
  startValue: number;
  endValue: number;
  totalReturnPct: number;
  /** CAGR-style annualized return %, 252-trading-day convention
   *  (same annualization as Sharpe / Calmar / the reward score);
   *  null when the window has fewer than 30 sessions (too short to
   *  annualize — the figure would explode and read as a CAGR it is
   *  not). -100 when wiped out over a window of 30+ sessions. */
  annualReturnPct: number | null;
  /** Buy-and-hold return over the same window, when supplied. */
  benchmarkReturnPct: number | null;
  maxDrawdownPct: number;
  /** Longest underwater span, in calendar days. */
  maxDrawdownDays: number;
  /** Closed trades only. */
  totalTrades: number;
  winRatePct: number | null;
  bestTradePct: number | null;
  worstTradePct: number | null;
  avgWinPct: number | null;
  avgLossPct: number | null;
  profitFactor: number | null;
  /** Mean P/L per closed trade, NT$. */
  expectancy: number | null;
  sharpe: number | null;
  sortino: number | null;
  calmar: number | null;
  omega: number | null;
};

function isoDayDiff(a: string, b: string): number {
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return 0;
  return Math.round((tb - ta) / 86_400_000);
}

export function computeStats(args: {
  dates: string[];
  equity: Float64Array;
  initCash: number;
  closedTrades: SimTrade[];
  benchmarkEquity?: Float64Array;
}): PerfStats {
  const { dates, equity, initCash, closedTrades } = args;
  const n = equity.length;
  // Forward-fill any non-finite equity point from the previous
  // finite one so a single bad bar cannot turn total return, max
  // drawdown and Sharpe/Sortino NaN. (Producers already mark this
  // way; this keeps the stats layer safe for any caller.)
  const equityFilled = forwardFillFinite(equity);
  const startDate = dates[0] ?? "";
  const endDate = dates[n - 1] ?? "";
  const startValue = initCash;
  const endValue =
    n > 0 ? finiteOr(equityFilled[n - 1], initCash) : initCash;
  const totalReturnPct =
    startValue > 0 ? (endValue / startValue - 1) * 100 : 0;
  // Short-window guard: under 30 trading days the (end/start)^(252/n)
  // annualization explodes (a few good days read as a huge CAGR), so
  // report null instead of a number that is not a CAGR. The formula
  // itself is unchanged for windows of 30+ sessions.
  const annualReturnPct: number | null =
    n >= 30 && startValue > 0
      ? endValue > 0
        ? (Math.pow(endValue / startValue, 252 / n) - 1) * 100
        : -100
      : null;

  let benchmarkReturnPct: number | null = null;
  if (args.benchmarkEquity && args.benchmarkEquity.length > 0) {
    const bFilled = forwardFillFinite(args.benchmarkEquity);
    const bEnd = bFilled[bFilled.length - 1] ?? NaN;
    benchmarkReturnPct =
      startValue > 0 && Number.isFinite(bEnd)
        ? (bEnd / startValue - 1) * 100
        : null;
  }

  // Daily returns, with day 0 measured against the starting cash.
  const rets: number[] = [];
  for (let i = 0; i < n; i++) {
    const prev =
      i === 0 ? initCash : finiteOr(equityFilled[i - 1], initCash);
    const cur = finiteOr(equityFilled[i], initCash);
    rets.push(prev > 0 ? cur / prev - 1 : 0);
  }

  // Max drawdown + longest underwater duration (calendar days). The
  // running peak starts at the starting cash, dated at the first bar.
  let peak = initCash;
  let peakDate = startDate;
  let maxDd = 0;
  let maxDdDays = 0;
  let underwaterFrom: string | null = null;
  for (let i = 0; i < n; i++) {
    const v = finiteOr(equityFilled[i], initCash);
    const date = dates[i] ?? endDate;
    if (v >= peak) {
      if (underwaterFrom != null) {
        maxDdDays = Math.max(maxDdDays, isoDayDiff(underwaterFrom, date));
        underwaterFrom = null;
      }
      peak = v;
      peakDate = date;
    } else {
      if (underwaterFrom == null) underwaterFrom = peakDate;
      const dd = peak > 0 ? (v / peak - 1) * 100 : 0;
      if (dd < maxDd) maxDd = dd;
    }
  }
  if (underwaterFrom != null) {
    maxDdDays = Math.max(maxDdDays, isoDayDiff(underwaterFrom, endDate));
  }

  // Trade statistics over closed trades only.
  const pnls = closedTrades
    .map((t) => t.pnl)
    .filter((v): v is number => v != null && Number.isFinite(v));
  const retPcts = closedTrades
    .map((t) => t.returnPct)
    .filter((v): v is number => v != null && Number.isFinite(v));
  const wins = closedTrades.filter(
    (t) => t.pnl != null && Number.isFinite(t.pnl) && t.pnl > 0,
  );
  const losses = closedTrades.filter(
    (t) => t.pnl != null && Number.isFinite(t.pnl) && t.pnl < 0,
  );
  const grossWin = wins.reduce((s, t) => s + finiteOrZero(t.pnl), 0);
  const grossLoss = Math.abs(
    losses.reduce((s, t) => s + finiteOrZero(t.pnl), 0),
  );
  const meanOf = (xs: number[]): number | null =>
    xs.length > 0 ? xs.reduce((s, x) => s + x, 0) / xs.length : null;

  // Ratio statistics on the daily return column. Sharpe and Sortino
  // share one convention: population denominators (/n, not the sample
  // /(n-1)) for both the variance and the downside deviation, and a
  // zero risk-free rate (rf = 0), so the numerator is the plain mean
  // daily return.
  let sharpe: number | null = null;
  let sortino: number | null = null;
  let omega: number | null = null;
  if (rets.length >= 2) {
    const mean = rets.reduce((s, r) => s + r, 0) / rets.length;
    const variance =
      rets.reduce((s, r) => s + (r - mean) * (r - mean), 0) /
      rets.length;
    const sd = Math.sqrt(variance);
    if (sd > 0) sharpe = (mean / sd) * Math.sqrt(252);
    const downsideSq =
      rets.reduce((s, r) => s + Math.min(r, 0) * Math.min(r, 0), 0) /
      rets.length;
    const downside = Math.sqrt(downsideSq);
    if (downside > 0) sortino = (mean / downside) * Math.sqrt(252);
    const gainSum = rets.reduce((s, r) => s + Math.max(r, 0), 0);
    const lossSum = rets.reduce((s, r) => s + Math.max(-r, 0), 0);
    if (lossSum > 0) omega = gainSum / lossSum;
  }
  let calmar: number | null = null;
  // Same short-window guard as annualReturnPct: Calmar annualizes the
  // return, so under 30 trading days it is null rather than an
  // exploded figure.
  if (maxDd < 0 && rets.length >= 30 && startValue > 0 && endValue > 0) {
    const annReturn =
      Math.pow(endValue / startValue, 252 / rets.length) - 1;
    calmar = annReturn / Math.abs(maxDd / 100);
  }

  return {
    startDate,
    endDate,
    periodDays: isoDayDiff(startDate, endDate),
    tradingDays: n,
    startValue,
    endValue,
    totalReturnPct,
    annualReturnPct,
    benchmarkReturnPct,
    maxDrawdownPct: maxDd,
    maxDrawdownDays: maxDdDays,
    totalTrades: closedTrades.length,
    winRatePct:
      closedTrades.length > 0
        ? (wins.length / closedTrades.length) * 100
        : null,
    bestTradePct:
      retPcts.length > 0
        ? retPcts.reduce((m, x) => (x > m ? x : m))
        : null,
    worstTradePct:
      retPcts.length > 0
        ? retPcts.reduce((m, x) => (x < m ? x : m))
        : null,
    avgWinPct: meanOf(
      wins
        .map((t) => t.returnPct)
        .filter((v): v is number => v != null && Number.isFinite(v)),
    ),
    avgLossPct: meanOf(
      losses
        .map((t) => t.returnPct)
        .filter((v): v is number => v != null && Number.isFinite(v)),
    ),
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    expectancy: pnls.length > 0 ? meanOf(pnls) : null,
    sharpe,
    sortino,
    calmar,
    omega,
  };
}

// ---------------------------------------------------------------------------
// Drawdown analysis (phase 3) — the full drawdown record behind the
// headline max-drawdown figure: the per-bar drawdown series, every
// drawdown episode (peak date, trough date, recovery date, depth,
// calendar duration, trading days underwater), the longest underwater
// span and the share of time spent underwater. Uses the same peak
// convention as computeStats (the running peak starts at the
// starting cash, dated at the first bar), so the deepest episode's
// depth always equals PerfStats.maxDrawdownPct and the longest
// episode's duration always equals PerfStats.maxDrawdownDays.
// ---------------------------------------------------------------------------

export type DrawdownEvent = {
  /** Date the running peak was set (the episode's start). */
  startDate: string;
  /** Date of the episode's lowest equity. */
  troughDate: string;
  /** Date equity first reached the peak again; null = still open. */
  recoveryDate: string | null;
  /** Trough depth vs the peak, % (negative). */
  depthPct: number;
  /** Calendar days from the peak date to recovery (or to the last
   *  bar when the episode never recovered). */
  durationDays: number;
  /** Trading days spent below the peak inside the episode. */
  underwaterDays: number;
};

export type DrawdownAnalysis = {
  /** Per-bar drawdown vs the running peak, % (0 at a new peak). */
  series: Float64Array;
  /** Every episode, in chronological order. */
  events: DrawdownEvent[];
  maxDrawdownPct: number;
  /** Longest episode duration, calendar days. */
  longestUnderwaterDays: number;
  /** Share of bars spent below the running peak, %. */
  underwaterPct: number;
};

export function computeDrawdowns(args: {
  dates: string[];
  equity: Float64Array;
  initCash: number;
}): DrawdownAnalysis {
  const { dates, equity, initCash } = args;
  const n = equity.length;
  const equityFilled = forwardFillFinite(equity);
  const series = new Float64Array(n);
  const events: DrawdownEvent[] = [];
  let peak = initCash;
  let peakDate = dates[0] ?? "";
  let open: {
    startDate: string;
    peakValue: number;
    troughValue: number;
    troughDate: string;
    underwaterDays: number;
  } | null = null;
  let underwaterBars = 0;
  for (let i = 0; i < n; i++) {
    const v = finiteOr(equityFilled[i], initCash);
    const date = dates[i] ?? "";
    if (v >= peak) {
      if (open) {
        events.push({
          startDate: open.startDate,
          troughDate: open.troughDate,
          recoveryDate: date,
          depthPct:
            open.peakValue > 0
              ? (open.troughValue / open.peakValue - 1) * 100
              : 0,
          durationDays: isoDayDiff(open.startDate, date),
          underwaterDays: open.underwaterDays,
        });
        open = null;
      }
      peak = v;
      peakDate = date;
      series[i] = 0;
    } else {
      if (!open) {
        open = {
          startDate: peakDate,
          peakValue: peak,
          troughValue: v,
          troughDate: date,
          underwaterDays: 0,
        };
      }
      if (v < open.troughValue) {
        open.troughValue = v;
        open.troughDate = date;
      }
      open.underwaterDays += 1;
      underwaterBars += 1;
      series[i] = peak > 0 ? (v / peak - 1) * 100 : 0;
    }
  }
  if (open) {
    const lastDate = dates[n - 1] ?? "";
    events.push({
      startDate: open.startDate,
      troughDate: open.troughDate,
      recoveryDate: null,
      depthPct:
        open.peakValue > 0 ? (open.troughValue / open.peakValue - 1) * 100 : 0,
      durationDays: isoDayDiff(open.startDate, lastDate),
      underwaterDays: open.underwaterDays,
    });
  }
  let maxDd = 0;
  let longest = 0;
  for (const e of events) {
    if (e.depthPct < maxDd) maxDd = e.depthPct;
    if (e.durationDays > longest) longest = e.durationDays;
  }
  return {
    series,
    events,
    maxDrawdownPct: maxDd,
    longestUnderwaterDays: longest,
    underwaterPct: n > 0 ? (underwaterBars / n) * 100 : 0,
  };
}

// ---------------------------------------------------------------------------
// Strategy templates (phases 1 + 4: twelve templates on the engine —
// five signal templates from phase 1, momentum + mean reversion added
// in phase 4, plus buy & hold; gp_model （方法1's technical sub-model
// as a trading rule) added 2026-12-01. DCA / dividend / rotation /
// rebalance are order-schedule strategies served by their own
// simulators above and never reach buildStrategySignals. Stop-loss /
// take-profit is not a template: it is an exit overlay inside
// simulateFromSignals.)
// ---------------------------------------------------------------------------

export type StrategyId =
  | "ma_cross"
  | "rsi"
  | "macd"
  | "bbands"
  | "buyhold"
  | "dca"
  | "momentum"
  | "mean_rev"
  | "rotation"
  | "rebalance"
  | "dividend"
  | "gp_model";

export type StrategyParams = {
  fastPeriod: number;
  slowPeriod: number;
  rsiPeriod: number;
  rsiEntry: number;
  rsiExit: number;
  macdFast: number;
  macdSlow: number;
  macdSignal: number;
  bbPeriod: number;
  bbMult: number;
  /** DCA: NT$ invested per scheduled purchase. */
  dcaAmount: number;
  /** Momentum: trailing return window, sessions. */
  momentumPeriod: number;
  /** Mean reversion: moving-average window, sessions. */
  mrPeriod: number;
  /** Mean reversion: entry threshold, % below the moving average. */
  mrThreshold: number;
  /** Stop overlay: stop-loss distance from entry, %. */
  stopLossPct: number;
  /** Stop overlay: take-profit distance from entry, %. */
  takeProfitPct: number;
  /** ETF rotation: trailing return lookback, sessions. */
  rotationPeriod: number;
  /** gp_model: enter (hold) when the model's up-probability reaches
   *  this level, %. Mirrors 方法1's 偏漲 call threshold. */
  gpEntry: number;
  /** gp_model: exit to cash when the up-probability falls to this
   *  level, %. Mirrors 方法1's 偏跌 call threshold. */
  gpExit: number;
};

// ---------------------------------------------------------------------------
// 統一估值語意 (P1 口徑收斂， 2026-12-26): a position with NO
// quote has NO market value and NO unrealized P&L — null, stated
// as 不可得 — never its cost dressed up as market value with a
// zero P&L （口訣帳舊口徑）, and never a partial sum of the quoted
// subset presented as the account total （真實持股舊口徑）.
// Totals are null while any held position is unquoted; the quoted
// subset's sum travels separately as quotedValue so callers can
// disclose "已報價部分 NT$X（n/m 檔）" without calling it the
// total. Persisted snapshots that must store a number store
// quotedValue and flag the row stale with missingSymbols.
// ---------------------------------------------------------------------------

export type ValuedPosition<T> = T & {
  latestPrice: number | null;
  marketValue: number | null;
  unrealizedPnl: number | null;
  unrealizedPct: number | null;
};

export function valuePositions<
  T extends { symbol: string; shares: number; avgCost: number },
>(
  positions: T[],
  priceOf: (symbol: string) => number | null,
): {
  valued: Array<ValuedPosition<T>>;
  /** Sum over quoted positions only — a partial sum, never a total. */
  quotedValue: number;
  /** Account positions value; null while any position is unquoted. */
  positionsValue: number | null;
  /** Account unrealized P&L; null while any position is unquoted. */
  unrealizedPnl: number | null;
  missingSymbols: string[];
  quotedCount: number;
  totalAssets: (cash: number) => number | null;
} {
  const valued = positions
    .filter((p) => p.shares > 0)
    .map((p) => {
      const latestPrice = priceOf(p.symbol);
      const marketValue = valuePosition(p.shares, latestPrice);
      const unrealizedPnl =
        marketValue != null
          ? round2(marketValue - p.avgCost * p.shares)
          : null;
      return {
        ...p,
        latestPrice,
        marketValue,
        unrealizedPnl,
        unrealizedPct:
          unrealizedPnl != null && p.avgCost > 0
            ? Math.round((unrealizedPnl / (p.avgCost * p.shares)) * 10000) /
              100
            : null,
      };
    });
  const missingSymbols = valued
    .filter((p) => p.marketValue == null)
    .map((p) => p.symbol);
  const quotedValue = round2(
    valued.reduce((sum, p) => sum + (p.marketValue ?? 0), 0),
  );
  const complete = missingSymbols.length === 0;
  const positionsValue = complete ? quotedValue : null;
  const unrealizedPnl = complete
    ? round2(valued.reduce((sum, p) => sum + (p.unrealizedPnl ?? 0), 0))
    : null;
  return {
    valued,
    quotedValue,
    positionsValue,
    unrealizedPnl,
    missingSymbols,
    quotedCount: valued.length - missingSymbols.length,
    totalAssets: (cash: number): number | null =>
      positionsValue != null ? round2(cash + positionsValue) : null,
  };
}

/** 轉折通道 five-k vote: >=3 of 5 machines bullish (target >= 1)
 *  => 1.5x, else 0.5x. Until all five machines have a channel
 *  (warmup) the vote is not formed and the k=3 reference target
 *  stands. Pure; computeChannelSignal delegates here. */
export function channelVoteTarget(
  voterTargets: number[],
  referenceTarget: number,
  voterCount = 5,
): { votes: number; voteTarget: number } {
  const votes = voterTargets.filter((t) => t >= 1).length;
  const voteTarget =
    voterTargets.length === voterCount
      ? votes >= 3
        ? CHANNEL_TARGET_BULLISH
        : CHANNEL_TARGET_BEARISH
      : referenceTarget;
  return { votes, voteTarget };
}

/** 昨收/結算基準交叉校驗 (P1, 比照 ^TWII previousClose 校驗）:
 *  a candidate base price from a non-official source (Yahoo
 *  previousClose) is checked against the official previous
 *  session close/settlement when that official value exists.
 *  "unavailable" = no official value to check against yet (the
 *  candidate stands, disclosed as uncross-checked); "mismatch" =
 *  the two disagree beyond tolerance and the change must not be
 *  judged （不判讀） until they agree. */
export function crossCheckBasePrice(
  candidate: number | null,
  official: number | null,
  tolerance = 0.5,
): {
  status: "match" | "mismatch" | "unavailable" | "no-candidate";
  candidate: number | null;
  official: number | null;
  diff: number | null;
} {
  if (candidate == null || !(candidate > 0)) {
    return { status: "no-candidate", candidate, official, diff: null };
  }
  if (official == null || !(official > 0)) {
    return { status: "unavailable", candidate, official, diff: null };
  }
  const diff = candidate - official;
  return {
    status: Math.abs(diff) <= tolerance ? "match" : "mismatch",
    candidate,
    official,
    diff,
  };
}

export const DEFAULT_STRATEGY_PARAMS: StrategyParams = {
  fastPeriod: 10,
  slowPeriod: 50,
  rsiPeriod: 14,
  rsiEntry: 30,
  rsiExit: 70,
  macdFast: 12,
  macdSlow: 26,
  macdSignal: 9,
  bbPeriod: 20,
  bbMult: 2,
  dcaAmount: 10000,
  momentumPeriod: 20,
  mrPeriod: 20,
  mrThreshold: 5,
  stopLossPct: 8,
  takeProfitPct: 15,
  rotationPeriod: 60,
  gpEntry: DIRECTION_UP_THRESHOLD,
  gpExit: DIRECTION_DOWN_THRESHOLD,
};

export type OverlaySeries = {
  key: string;
  label: string;
  panel: "price" | "osc";
  values: Float64Array;
};

export type StrategySignals = {
  entries: Uint8Array;
  exits: Uint8Array;
  overlays: OverlaySeries[];
};

/**
 * Builds the entry/exit boolean columns and chart overlays for one
 * strategy over one bar series, through the indicator factory — the
 * single entry point the backtest action (and later the grid search)
 * calls per (symbol, strategy, params) combination.
 */
export function buildStrategySignals(
  factory: IndicatorFactory,
  seriesKey: string,
  bars: Bars,
  strategy: StrategyId,
  params: StrategyParams,
): StrategySignals {
  const n = bars.dates.length;
  const empty = {
    entries: new Uint8Array(n),
    exits: new Uint8Array(n),
    overlays: [] as OverlaySeries[],
  };
  switch (strategy) {
    case "ma_cross": {
      const fast = factory.sma(seriesKey, bars.close, params.fastPeriod);
      const slow = factory.sma(seriesKey, bars.close, params.slowPeriod);
      return {
        entries: crossedAbove(fast, slow),
        exits: crossedBelow(fast, slow),
        overlays: [
          {
            key: "fast",
            label: `SMA ${params.fastPeriod}`,
            panel: "price",
            values: fast,
          },
          {
            key: "slow",
            label: `SMA ${params.slowPeriod}`,
            panel: "price",
            values: slow,
          },
        ],
      };
    }
    case "rsi": {
      const rsi = factory.rsi(seriesKey, bars.close, params.rsiPeriod);
      return {
        entries: crossedBelow(rsi, params.rsiEntry),
        exits: crossedAbove(rsi, params.rsiExit),
        overlays: [
          {
            key: "rsi",
            label: `RSI ${params.rsiPeriod}`,
            panel: "osc",
            values: rsi,
          },
        ],
      };
    }
    case "macd": {
      const { dif, dea } = factory.macd(
        seriesKey,
        bars.close,
        params.macdFast,
        params.macdSlow,
        params.macdSignal,
      );
      return {
        entries: crossedAbove(dif, dea),
        exits: crossedBelow(dif, dea),
        overlays: [
          { key: "dif", label: "MACD 線（DIF）", panel: "osc", values: dif },
          { key: "dea", label: "訊號線（DEA）", panel: "osc", values: dea },
        ],
      };
    }
    case "bbands": {
      const bb = factory.bbands(
        seriesKey,
        bars.close,
        params.bbPeriod,
        params.bbMult,
      );
      return {
        entries: crossedBelow(bars.close, bb.lower),
        exits: crossedAbove(bars.close, bb.upper),
        overlays: [
          { key: "upper", label: "上軌", panel: "price", values: bb.upper },
          { key: "mid", label: "中軌", panel: "price", values: bb.mid },
          { key: "lower", label: "下軌", panel: "price", values: bb.lower },
        ],
      };
    }
    case "momentum": {
      const ret = factory.returns(seriesKey, bars.close, params.momentumPeriod);
      return {
        entries: crossedAbove(ret, 0),
        exits: crossedBelow(ret, 0),
        overlays: [
          {
            key: "momentum",
            label: `${params.momentumPeriod} 日報酬率（%）`,
            panel: "osc",
            values: ret,
          },
        ],
      };
    }
    case "mean_rev": {
      const ma = factory.sma(seriesKey, bars.close, params.mrPeriod);
      const dev = new Float64Array(n).fill(NaN);
      for (let i = 0; i < n; i++) {
        const m = ma[i] ?? NaN;
        const c = bars.close[i] ?? NaN;
        if (Number.isFinite(m) && Number.isFinite(c) && m !== 0) {
          dev[i] = (c / m - 1) * 100;
        }
      }
      return {
        entries: crossedBelow(dev, -params.mrThreshold),
        exits: crossedAbove(dev, 0),
        overlays: [
          {
            key: "mrMa",
            label: `SMA ${params.mrPeriod}`,
            panel: "price",
            values: ma,
          },
          {
            key: "mrDev",
            label: `收盤價偏離均線（%）`,
            panel: "osc",
            values: dev,
          },
        ],
      };
    }
    case "gp_model": {
      // 方法1 (the gp-style index prediction model) as a trading
      // rule. Only the model's TECHNICAL sub-model is replayed here —
      // the exact computation the scores page's 60-session backtest
      // replays (techProbability in actions.ts): base = up-share of
      // the last 100 sessions, + 5-session momentum x1.5 (cap +/-6),
      // + MA20 deviation x1.0 (cap +/-5), clamped to [5, 95]. The
      // live model's other signals （籌碼 / 融資 / 選擇權 P/C / 台指期
      // 夜盤 / 國際指數） have no historical daily series to replay,
      // so they are NOT part of this backtest — the same boundary
      // the scores page discloses for its own backtest. Rule: hold
      // while the probability is at/above gpEntry, exit to cash at/
      // below gpExit, keep the prior state in between (the model's
      // own 偏漲 / 偏跌 / 持平 call rule turned into positions).
      const prob = new Float64Array(n).fill(NaN);
      const ma20 = factory.sma(seriesKey, bars.close, 20);
      const entries = new Uint8Array(n);
      const exits = new Uint8Array(n);
      let winUp = 0;
      let winN = 0;
      let holding = false;
      for (let i = 0; i < n; i++) {
        const c = bars.close[i] ?? NaN;
        const prev = i >= 1 ? (bars.close[i - 1] ?? NaN) : NaN;
        if (
          Number.isFinite(c) &&
          Number.isFinite(prev) &&
          prev !== 0
        ) {
          winN++;
          if (c > prev) winUp++;
        }
        const drop = i - 100;
        if (drop >= 1) {
          const dc = bars.close[drop] ?? NaN;
          const dp = bars.close[drop - 1] ?? NaN;
          if (Number.isFinite(dc) && Number.isFinite(dp) && dp !== 0) {
            winN--;
            if (dc > dp) winUp--;
          }
        }
        const base = winN > 0 ? (winUp / winN) * 100 : 50;
        let adj = 0;
        if (i >= 5) {
          const ref = bars.close[i - 5] ?? NaN;
          if (Number.isFinite(c) && Number.isFinite(ref) && ref !== 0) {
            const mom5 = (c / ref - 1) * 100;
            adj += Math.min(6, Math.max(-6, mom5 * 1.5));
          }
        }
        const m = ma20[i] ?? NaN;
        if (Number.isFinite(c) && Number.isFinite(m) && m !== 0) {
          const dev = (c / m - 1) * 100;
          adj += Math.min(5, Math.max(-5, dev * 1.0));
        }
        const p = Math.min(95, Math.max(5, base + adj));
        prob[i] = p;
        if (!holding && p >= params.gpEntry) {
          entries[i] = 1;
          holding = true;
        } else if (holding && p <= params.gpExit) {
          exits[i] = 1;
          holding = false;
        }
      }
      return {
        entries,
        exits,
        overlays: [
          {
            key: "gpProb",
            label: "模型上漲機率（%）",
            panel: "osc",
            values: prob,
          },
        ],
      };
    }
    case "buyhold":
    case "dca":
    case "rotation":
    case "rebalance":
    case "dividend":
      // Not signal-driven: served by the dedicated simulators.
      return empty;
    default:
      // Runtime guard: StrategyId is exhaustive at compile time, but
      // an unknown string arriving at runtime must fail here with
      // its cause, not fall through to an implicit undefined return
      // that crashes callers later on `.entries`.
      throw new Error(`unknown strategy: ${strategy}`);
  }
}
