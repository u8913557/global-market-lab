// engine/sr-vol — 支撐壓力／波動掃描與 ATR 單一實作 atrColumn（P1 三語意，P2 自 engine.ts 拆出）。
import { type Bars, fmtN, fmtPctN, md } from "./foundation";
import { bbandsSeries, smaSeries } from "./indicators";
import { assessSeriesCapability, pivotIndices } from "./patterns";

// ---------------------------------------------------------------------------
// 1c. Support / resistance + volatility scan （支撐壓力與波動提醒，
// added 2026-12-11) — facts only, no direction calls, no advice.
//
// Support / resistance: swing highs and lows over the last
// SR_LOOKBACK sessions are found with the same 5-bar pivot rule
// the pattern scan uses, then clustered by price: pivots whose
// prices sit within CLUSTER_TOL_PCT of a cluster's median join
// that cluster; the cluster's level is the median pivot price.
// A level with >= MIN_TOUCHES pivots is a clustered level. The
// nearest support is the highest clustered level below the
// reference price, the nearest resistance the lowest clustered
// level above it; when no clustered level exists on a side, the
// nearest single-touch cluster is used as a fallback and its
// touch count says so. Breaks are judged WITHOUT look-ahead:
// levels are recomputed from the bars BEFORE the latest session,
// and a break is the latest close crossing such a level that the
// previous close had not crossed.
//
// Volatility facts (all on the latest completed session):
//   bias_extreme  |close − MA20| / MA20 >= BIAS_PCT.
//   bb_squeeze    Bollinger (20, 2σ) bandwidth (upper−lower)/mid
//                 at or below the 10th percentile of its own last
//                 BB_LOOKBACK values.
//   bb_expand     the same bandwidth at or above the 90th
//                 percentile.
//   atr_surge     ATR(14) (Wilder, true range) >= ATR_RATIO times
//                 the median ATR(14) over the last ATR_LOOKBACK
//                 sessions. Needs genuine OHLC; skipped otherwise.
//   drawdown_60   close vs the highest high (close when no OHLC)
//                 of the last DD_WINDOW sessions <= DD_PCT.
// Close-only series (no real intraday range, the OTC bond ETFs)
// are handled honestly: pivots, MA20 bias, Bollinger bandwidth
// and the 60-session drawdown all run on closes (they need no
// intraday range); only the ATR fact is skipped, because a true
// range cannot be proved from closes and none is reconstructed.
// ---------------------------------------------------------------------------

export const SR_VOL_THRESHOLDS = {
  /** Sessions of history the swing clustering reads. */
  lookback: 120,
  /** Pivot half-window (bars on each side), same as the pattern scan. */
  pivotWindow: 5,
  /** Cluster tolerance: pivots within this % of a cluster median join it. */
  clusterTolPct: 1.5,
  /** Pivots a price cluster needs to count as a clustered level. */
  minTouches: 2,
  /** |close vs MA20| at or above this % is 乖離過大. */
  biasPct: 8,
  /** Bollinger bandwidth lookback (sessions) for its percentiles. */
  bbLookback: 120,
  bbSqueezePctile: 10,
  bbExpandPctile: 90,
  bbPeriod: 20,
  bbMult: 2,
  atrPeriod: 14,
  /** ATR lookback (sessions) for the historical median. */
  atrLookback: 120,
  /** Current ATR at or above this multiple of its median is 波動放大. */
  atrRatio: 1.5,
  /** Drawdown window (sessions) and its threshold (%). */
  ddWindow: 60,
  ddPct: -10,
  /** Minimum bars for any SR / volatility fact. */
  minBars: 30,
} as const;

export type SrVolCategory = "sr" | "volatility";

export type SrVolKind =
  | "break_support"
  | "break_resistance"
  | "bias_extreme"
  | "bb_squeeze"
  | "bb_expand"
  | "atr_surge"
  | "drawdown_60";

export type SrLevel = {
  /** Cluster level price (median of its pivot prices). */
  price: number;
  /** How many swing pivots sit in this cluster. */
  touches: number;
  /** Most recent pivot date in the cluster, YYYY-MM-DD. */
  lastDate: string;
};

export type SrLevelWithDistance = SrLevel & {
  /** (level − reference) / reference × 100, signed. */
  distancePct: number;
};

export type SrVolHit = {
  kind: SrVolKind;
  category: SrVolCategory;
  /** Session the fact is dated to (the latest completed session). */
  date: string;
  /** One-line factual description with value + threshold. */
  note: string;
  detail: Record<string, number | string>;
};

export type SrVolResult = {
  hasOhlc: boolean;
  /** Latest completed close and its session date. */
  close: number | null;
  basisDate: string | null;
  /** Nearest clustered levels vs the latest close. */
  support: SrLevelWithDistance | null;
  resistance: SrLevelWithDistance | null;
  /** Every price cluster in the lookback, ascending by price. */
  levels: SrLevel[];
  ma20: number | null;
  biasPct: number | null;
  bbWidthPct: number | null;
  /** Rank of the current bandwidth within its lookback, 0–100. */
  bbPercentile: number | null;
  atr14: number | null;
  atrMedian: number | null;
  atrRatio: number | null;
  high60: number | null;
  drawdownPct: number | null;
  hits: SrVolHit[];
};

type PivotPoint = { idx: number; price: number; date: string };

function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? NaN;
  return ((sorted[mid - 1] ?? NaN) + (sorted[mid] ?? NaN)) / 2;
}

function percentileOf(sortedAsc: number[], pct: number): number {
  if (sortedAsc.length === 0) return NaN;
  const rank = (pct / 100) * (sortedAsc.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  const a = sortedAsc[lo] ?? NaN;
  const b = sortedAsc[hi] ?? NaN;
  if (lo === hi) return a;
  return a + (b - a) * (rank - lo);
}

/** Cluster swing pivots into horizontal price levels. Pivots are
 *  sorted by price and greedily grouped: a pivot joins the open
 *  cluster while it sits within clusterTolPct of that cluster's
 *  running median, otherwise it opens a new cluster. */
function clusterLevels(
  pivots: PivotPoint[],
  tolPct: number,
): SrLevel[] {
  const sorted = [...pivots].sort((a, b) => a.price - b.price);
  const clusters: Array<{ prices: number[]; dates: string[] }> = [];
  for (const p of sorted) {
    const open = clusters[clusters.length - 1];
    if (open) {
      const med = medianOf(open.prices);
      if (med > 0 && Math.abs(p.price - med) / med * 100 <= tolPct) {
        open.prices.push(p.price);
        open.dates.push(p.date);
        continue;
      }
    }
    clusters.push({ prices: [p.price], dates: [p.date] });
  }
  return clusters
    .map((c) => ({
      price: Math.round(medianOf(c.prices) * 100) / 100,
      touches: c.prices.length,
      lastDate: c.dates.reduce((a, b) => (b > a ? b : a), c.dates[0] ?? ""),
    }))
    .filter((l) => Number.isFinite(l.price) && l.price > 0)
    .sort((a, b) => a.price - b.price);
}

/** Swing pivots + clustered levels over bars[0 .. endExclusive). */
function levelsUpTo(bars: Bars, endExclusive: number, hasOhlc: boolean): SrLevel[] {
  const T = SR_VOL_THRESHOLDS;
  const from = Math.max(0, endExclusive - T.lookback);
  const slice = (arr: Float64Array) => arr.slice(from, endExclusive);
  const lowSeries = hasOhlc ? slice(bars.low) : slice(bars.close);
  const highSeries = hasOhlc ? slice(bars.high) : slice(bars.close);
  const dates = bars.dates.slice(from, endExclusive);
  const pivots: PivotPoint[] = [];
  for (const idx of pivotIndices(lowSeries, T.pivotWindow, "low")) {
    const price = lowSeries[idx] ?? NaN;
    if (Number.isFinite(price)) pivots.push({ idx, price, date: dates[idx] ?? "" });
  }
  for (const idx of pivotIndices(highSeries, T.pivotWindow, "high")) {
    const price = highSeries[idx] ?? NaN;
    if (Number.isFinite(price)) pivots.push({ idx, price, date: dates[idx] ?? "" });
  }
  return clusterLevels(pivots, T.clusterTolPct);
}

function nearestLevels(
  levels: SrLevel[],
  reference: number,
): { support: SrLevelWithDistance | null; resistance: SrLevelWithDistance | null } {
  const T = SR_VOL_THRESHOLDS;
  const withDist = (l: SrLevel): SrLevelWithDistance => ({
    ...l,
    distancePct: Math.round(((l.price - reference) / reference) * 10000) / 100,
  });
  const below = levels.filter((l) => l.price < reference);
  const above = levels.filter((l) => l.price > reference);
  const pick = (side: SrLevel[], wantMax: boolean): SrLevelWithDistance | null => {
    if (side.length === 0) return null;
    const clustered = side.filter((l) => l.touches >= T.minTouches);
    const pool = clustered.length > 0 ? clustered : side;
    const chosen = wantMax
      ? pool.reduce((a, b) => (b.price > a.price ? b : a))
      : pool.reduce((a, b) => (b.price < a.price ? b : a));
    return withDist(chosen);
  };
  return { support: pick(below, true), resistance: pick(above, false) };
}

// ---------------------------------------------------------------------------
// ATR — ONE implementation, three explicitly named semantics (P1
// 收斂， 2026-12-26). Historically three same-named ATRs coexisted
// and could disagree on the same bars:
//   1. scanSrVol （支撐壓力/波動掃描）: Wilder smoothing, price units,
//      true range INCLUDES the first bar (high-low) in the seed.
//   2. atr14Of （因子篩選， services/us-sectors-factors): Wilder
//      smoothing, price units, true ranges start at the SECOND bar
//      (needs a previous close), so its seed window is shifted one
//      bar later than (1) and the values differ slightly.
//   3. 轉折通道 (services/channel-signal computeChannelSignal): simple
//      14-day MEAN of LOG true ranges (a ratio, e.g. 0.0344 =
//      3.44%/day), first bar log(high/low) included. This is the
//      live 判讀 input — its numeric semantics must not change.
// atrColumn below is the single implementation; each caller picks
// its historical semantics by name so no displayed/judged value
// changes, and the difference is stated at the call site instead
// of hiding in three copies of the loop.
// ---------------------------------------------------------------------------

export type AtrSemantics =
  /** Wilder, price units, first bar's high-low counts as a true range. */
  | "wilder-price-incl-first"
  /** Wilder, price units, true ranges need a previous close (bar 2+). */
  | "wilder-price"
  /** Simple mean of log true ranges (ratio), first bar included. */
  | "sma-log-incl-first";

/** ATR column over OHLC columns; NaN until the first full window
 *  (and at bars whose true range is not finite). Needs genuine
 *  OHLC — callers gate on data capability. Non-finite high/low (or
 *  a non-finite previous close) skips that bar's true range: the
 *  Wilder seed is the first `period` finite true ranges, so
 *  leading gaps delay warmup instead of aborting the column. */
export function atrColumn(
  high: ArrayLike<number>,
  low: ArrayLike<number>,
  close: ArrayLike<number>,
  period: number,
  semantics: AtrSemantics,
): Float64Array {
  const n = close.length;
  const out = new Float64Array(n).fill(NaN);
  if (period <= 0 || n === 0) return out;
  // Legacy scanSrVol warmup: exactly `period` bars never produced
  // a value (the seed needs a bar after the window to be read).
  if (semantics === "wilder-price-incl-first" && n <= period) return out;
  const logScale = semantics === "sma-log-incl-first";
  const includeFirst = semantics !== "wilder-price";
  const tr = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const h = high[i] ?? NaN;
    const l = low[i] ?? NaN;
    if (!Number.isFinite(h) || !Number.isFinite(l)) continue;
    if (logScale && (h <= 0 || l <= 0)) continue;
    if (i === 0) {
      if (includeFirst) tr[i] = logScale ? Math.log(h / l) : h - l;
      continue;
    }
    const pc = close[i - 1] ?? NaN;
    if (!Number.isFinite(pc) || (logScale && pc <= 0)) continue;
    tr[i] = logScale
      ? Math.max(
          Math.log(h / l),
          Math.abs(Math.log(h / pc)),
          Math.abs(Math.log(l / pc)),
        )
      : Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }
  if (logScale) {
    // Simple trailing mean; a window containing a non-finite true
    // range stays NaN (never averaged over fewer bars silently).
    let sum = 0;
    let finite = 0;
    for (let i = 0; i < n; i++) {
      const v = tr[i] ?? NaN;
      if (Number.isFinite(v)) {
        sum += v;
        finite += 1;
      }
      if (i >= period) {
        const old = tr[i - period] ?? NaN;
        if (Number.isFinite(old)) {
          sum -= old;
          finite -= 1;
        }
      }
      if (i >= period - 1 && finite === period) out[i] = sum / period;
    }
    return out;
  }
  // Wilder: seed = mean of the first `period` finite true ranges,
  // then atr = (atr*(period-1) + tr) / period per finite true range.
  let sum = 0;
  let count = 0;
  let seedIdx = -1;
  for (let i = 0; i < n && count < period; i++) {
    const v = tr[i] ?? NaN;
    if (!Number.isFinite(v)) continue;
    sum += v;
    count += 1;
    seedIdx = i;
  }
  if (count < period || seedIdx < 0) return out;
  let atr = sum / period;
  out[seedIdx] = atr;
  for (let i = seedIdx + 1; i < n; i++) {
    const v = tr[i] ?? NaN;
    if (!Number.isFinite(v)) continue;
    atr = (atr * (period - 1) + v) / period;
    out[i] = atr;
  }
  return out;
}

/** Last finite ATR value of a column, or null when the column
 *  never warmed up. */
export function atrLast(column: ArrayLike<number>): number | null {
  for (let i = column.length - 1; i >= 0; i--) {
    const v = column[i] ?? NaN;
    if (Number.isFinite(v)) return v;
  }
  return null;
}

/** scanSrVol's historical ATR: Wilder, price units, first bar
 *  included (semantics 1 above). */
function atrSeries(bars: Bars, period: number): Float64Array {
  return atrColumn(
    bars.high,
    bars.low,
    bars.close,
    period,
    "wilder-price-incl-first",
  );
}

export function scanSrVol(bars: Bars, referencePrice?: number): SrVolResult {
  const T = SR_VOL_THRESHOLDS;
  const n = bars.dates.length;
  const { high, close } = bars;

  const { hasOhlc } = assessSeriesCapability(bars);

  const empty: SrVolResult = {
    hasOhlc,
    close: null,
    basisDate: null,
    support: null,
    resistance: null,
    levels: [],
    ma20: null,
    biasPct: null,
    bbWidthPct: null,
    bbPercentile: null,
    atr14: null,
    atrMedian: null,
    atrRatio: null,
    high60: null,
    drawdownPct: null,
    hits: [],
  };
  if (n < T.minBars) return empty;
  const L = n - 1;
  const lastClose = close[L] ?? NaN;
  if (!Number.isFinite(lastClose) || lastClose <= 0) return empty;
  const basisDate = bars.dates[L] ?? null;
  const reference =
    referencePrice != null && Number.isFinite(referencePrice) && referencePrice > 0
      ? referencePrice
      : lastClose;

  const levels = levelsUpTo(bars, n, hasOhlc);
  const { support, resistance } = nearestLevels(levels, reference);

  // --- Indicators on the latest session -------------------------------
  const ma20s = smaSeries(close, 20);
  const ma20v = ma20s[L] ?? NaN;
  const ma20 = Number.isFinite(ma20v) ? Math.round(ma20v * 100) / 100 : null;
  const biasPct =
    Number.isFinite(ma20v) && ma20v > 0
      ? Math.round(((lastClose - ma20v) / ma20v) * 10000) / 100
      : null;

  const bb = bbandsSeries(close, T.bbPeriod, T.bbMult);
  const bwAt = (i: number): number => {
    const up = bb.upper[i] ?? NaN;
    const lo = bb.lower[i] ?? NaN;
    const mid = bb.mid[i] ?? NaN;
    return Number.isFinite(up) && Number.isFinite(lo) && Number.isFinite(mid) && mid > 0
      ? ((up - lo) / mid) * 100
      : NaN;
  };
  const bwValues: number[] = [];
  for (let i = Math.max(0, n - T.bbLookback); i < n; i++) {
    const v = bwAt(i);
    if (Number.isFinite(v)) bwValues.push(v);
  }
  const bwCurrent = bwAt(L);
  const bbWidthPct = Number.isFinite(bwCurrent)
    ? Math.round(bwCurrent * 100) / 100
    : null;
  let bbPercentile: number | null = null;
  let bbP10: number | null = null;
  let bbP90: number | null = null;
  if (Number.isFinite(bwCurrent) && bwValues.length >= 60) {
    const sorted = [...bwValues].sort((a, b) => a - b);
    const belowOrEq = bwValues.filter((v) => v <= bwCurrent).length;
    bbPercentile = Math.round((belowOrEq / bwValues.length) * 1000) / 10;
    bbP10 = percentileOf(sorted, T.bbSqueezePctile);
    bbP90 = percentileOf(sorted, T.bbExpandPctile);
  }

  let atr14: number | null = null;
  let atrMedian: number | null = null;
  let atrRatio: number | null = null;
  if (hasOhlc) {
    const atr = atrSeries(bars, T.atrPeriod);
    const cur = atr[L] ?? NaN;
    const hist: number[] = [];
    for (let i = Math.max(0, n - T.atrLookback); i < n; i++) {
      const v = atr[i] ?? NaN;
      if (Number.isFinite(v)) hist.push(v);
    }
    if (Number.isFinite(cur) && hist.length >= 60) {
      const med = medianOf(hist);
      if (med > 0) {
        atr14 = Math.round(cur * 1000) / 1000;
        atrMedian = Math.round(med * 1000) / 1000;
        atrRatio = Math.round((cur / med) * 100) / 100;
      }
    }
  }

  const highSeries = hasOhlc ? high : close;
  let high60v = NaN;
  let high60Date = "";
  for (let i = Math.max(0, n - T.ddWindow); i < n; i++) {
    const v = highSeries[i] ?? NaN;
    if (Number.isFinite(v) && (!Number.isFinite(high60v) || v > high60v)) {
      high60v = v;
      high60Date = bars.dates[i] ?? "";
    }
  }
  const high60 = Number.isFinite(high60v) ? Math.round(high60v * 100) / 100 : null;
  const drawdownPct =
    Number.isFinite(high60v) && high60v > 0
      ? Math.round(((lastClose - high60v) / high60v) * 10000) / 100
      : null;

  // --- Hits -------------------------------------------------------------
  const hits: SrVolHit[] = [];
  const date = basisDate ?? "";

  // Breaks: levels from the bars BEFORE the latest session only.
  if (n >= 2) {
    const prevClose = close[L - 1] ?? NaN;
    if (Number.isFinite(prevClose) && prevClose > 0) {
      const prevLevels = levelsUpTo(bars, n - 1, hasOhlc).filter(
        (l) => l.touches >= T.minTouches,
      );
      let brokenSupport: SrLevel | null = null;
      let brokenResistance: SrLevel | null = null;
      for (const l of prevLevels) {
        if (prevClose >= l.price && lastClose < l.price) {
          if (!brokenSupport || l.price > brokenSupport.price) brokenSupport = l;
        }
        if (prevClose <= l.price && lastClose > l.price) {
          if (!brokenResistance || l.price < brokenResistance.price) brokenResistance = l;
        }
      }
      if (brokenSupport) {
        hits.push({
          kind: "break_support",
          category: "sr",
          date,
          note: `收盤 ${fmtN(lastClose)} 跌破支撐 ${fmtN(brokenSupport.price)}（前日收盤 ${fmtN(prevClose)} 仍在支撐之上；該價位近 ${T.lookback} 日有 ${brokenSupport.touches} 個波段低／高點群聚，最近一次 ${md(brokenSupport.lastDate)}）`,
          detail: { close: lastClose, prevClose, level: brokenSupport.price, touches: brokenSupport.touches },
        });
      }
      if (brokenResistance) {
        hits.push({
          kind: "break_resistance",
          category: "sr",
          date,
          note: `收盤 ${fmtN(lastClose)} 突破壓力 ${fmtN(brokenResistance.price)}（前日收盤 ${fmtN(prevClose)} 仍在壓力之下；該價位近 ${T.lookback} 日有 ${brokenResistance.touches} 個波段低／高點群聚，最近一次 ${md(brokenResistance.lastDate)}）`,
          detail: { close: lastClose, prevClose, level: brokenResistance.price, touches: brokenResistance.touches },
        });
      }
    }
  }

  if (biasPct != null && ma20 != null && Math.abs(biasPct) >= T.biasPct) {
    hits.push({
      kind: "bias_extreme",
      category: "volatility",
      date,
      note: `收盤 ${fmtN(lastClose)} 與 20 日均線 ${fmtN(ma20)} 的乖離為 ${fmtPctN(biasPct)}，絕對值達到門檻 ${T.biasPct}%（${biasPct >= 0 ? "收盤在均線之上" : "收盤在均線之下"}）`,
      detail: { close: lastClose, ma20, biasPct, threshold: T.biasPct },
    });
  }

  if (bbWidthPct != null && bbPercentile != null && bbP10 != null && bbP90 != null) {
    if (bbPercentile <= T.bbSqueezePctile) {
      hits.push({
        kind: "bb_squeeze",
        category: "volatility",
        date,
        note: `布林帶寬 ${fmtN(bbWidthPct, 1)}% 處於近 ${T.bbLookback} 日第 ${fmtN(bbPercentile, 1)} 百分位，低於壓縮門檻（第 ${T.bbSqueezePctile} 百分位＝帶寬 ${fmtN(bbP10, 1)}%）`,
        detail: { bbWidthPct, percentile: bbPercentile, thresholdPctile: T.bbSqueezePctile, thresholdWidth: Math.round(bbP10 * 100) / 100 },
      });
    } else if (bbPercentile >= T.bbExpandPctile) {
      hits.push({
        kind: "bb_expand",
        category: "volatility",
        date,
        note: `布林帶寬 ${fmtN(bbWidthPct, 1)}% 處於近 ${T.bbLookback} 日第 ${fmtN(bbPercentile, 1)} 百分位，高於擴張門檻（第 ${T.bbExpandPctile} 百分位＝帶寬 ${fmtN(bbP90, 1)}%）`,
        detail: { bbWidthPct, percentile: bbPercentile, thresholdPctile: T.bbExpandPctile, thresholdWidth: Math.round(bbP90 * 100) / 100 },
      });
    }
  }

  if (atr14 != null && atrMedian != null && atrRatio != null && atrRatio >= T.atrRatio) {
    hits.push({
      kind: "atr_surge",
      category: "volatility",
      date,
      note: `14 日 ATR 為 ${fmtN(atr14)}，是近 ${T.atrLookback} 日 ATR 中位數 ${fmtN(atrMedian)} 的 ${fmtN(atrRatio, 1)} 倍，達到放大門檻 ${fmtN(T.atrRatio, 1)} 倍`,
      detail: { atr14, atrMedian, atrRatio, threshold: T.atrRatio },
    });
  }

  if (drawdownPct != null && high60 != null && drawdownPct <= T.ddPct) {
    hits.push({
      kind: "drawdown_60",
      category: "volatility",
      date,
      note: `收盤 ${fmtN(lastClose)} 自近 ${T.ddWindow} 日高點 ${fmtN(high60)}（${md(high60Date)}）回檔 ${fmtPctN(drawdownPct)}，達到門檻 ${T.ddPct}%`,
      detail: { close: lastClose, high60, drawdownPct, threshold: T.ddPct, highDate: high60Date },
    });
  }

  return {
    hasOhlc,
    close: Math.round(lastClose * 100) / 100,
    basisDate,
    support,
    resistance,
    levels,
    ma20,
    biasPct,
    bbWidthPct,
    bbPercentile,
    atr14,
    atrMedian,
    atrRatio,
    high60,
    drawdownPct,
    hits,
  };
}
