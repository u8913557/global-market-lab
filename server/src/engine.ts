// ---------------------------------------------------------------------------
// 策略研究引擎・核心 (strategy research core engine)
//
// Design adopted from vectorbt (polakowo/vectorbt): a strategy instance
// is one column of a multi-dimensional array — indicators are computed
// for a whole column at once, entry/exit signals are boolean arrays,
// and the portfolio is simulated from the signal arrays in one pass
// (Portfolio.from_signals). This environment has no NumPy / Numba /
// Rust, so the same whole-column structure is built on typed arrays
// (Float64Array for value columns with NaN warmup, Uint8Array for
// boolean signal columns) plus precomputed, cached indicator columns.
//
// Four parts:
//   1. Indicator factory — an indicator is defined once (inputs,
//      params, outputs) and can then be computed for any symbol and
//      any parameter combination; results are cached per
//      (series, indicator, params). SMA / EMA / RSI / MACD /
//      Bollinger Bands / KD (stochastic). The method-3 tech votes and
//      the focus page run on these same implementations (actions.ts
//      delegates to this module) — there is no second copy.
//   2. Signal generation — crossed_above / crossed_below over value
//      columns or scalar thresholds, producing boolean arrays.
//   3. Portfolio simulation — Portfolio.from_signals equivalent:
//      price series + entry/exit boolean arrays -> trade list,
//      position changes and the equity curve. Long only, all-in /
//      all-out, whole lots for listed/OTC stocks (1 lot = 1,000
//      shares), fractional units for the index. Signals are computed
//      on the close and executed at the NEXT session's open — no
//      look-ahead. Fees default to 0 (paper simulation).
//   4. Performance metrics — portfolio.stats() equivalent: total
//      return vs the buy-and-hold benchmark on the same symbol /
//      period / starting cash, max drawdown and its duration, trade
//      statistics over closed trades, profit factor, expectancy, and
//      Sharpe / Sortino / Calmar / Omega ratios (Sharpe and Sortino
//      annualized with sqrt(252)).
//
// This module is deliberately storage- and transport-free: callers
// hand it bar series and get plain results back, so the later phases
// (parameter grid search, walk-forward, robustness) reuse it as-is.
// ---------------------------------------------------------------------------

export type Bars = {
  dates: string[];
  open: Float64Array;
  high: Float64Array;
  low: Float64Array;
  close: Float64Array;
  /** Per-bar traded volume in shares (NaN where the source carries
   *  no volume — the TAIEX index history has none). Used only by the
   *  layer-2 real-mode slippage / volume-cap models. */
  volume?: Float64Array;
};

/**
 * Forward-fill non-finite values (NaN / ±Infinity) with the most
 * recent finite value, so one bad bar cannot poison a recursive or
 * sliding-window computation forever (a nullish default to 0 never
 * catches NaN — a Float64Array element is a number or NaN, never
 * null/undefined).
 * Leading non-finite values have no predecessor, so they stay NaN
 * until the first finite value appears — backfilling them with that
 * first finite value would inject a future price into bars (and
 * equity marks / indicator inputs) that precede it (look-ahead).
 * Callers treat a still-NaN mark as "no price yet" (equity counts
 * cash only; indicators stay in warmup). A series with no finite
 * value at all stays all-NaN.
 */
export function forwardFillFinite(
  values: ArrayLike<number>,
): Float64Array {
  const n = values.length;
  const out = new Float64Array(n).fill(NaN);
  let last = NaN;
  for (let i = 0; i < n; i++) {
    const v = values[i] ?? NaN;
    if (Number.isFinite(v)) last = v;
    out[i] = last;
  }
  return out;
}

/** Index of the first finite value, or -1 when there is none.
 *  Indicator warmups start here: a leading run of non-finite values
 *  (kept NaN by forwardFillFinite) must neither seed an indicator
 *  with a future price nor poison it forever. */
function firstFiniteIndex(values: ArrayLike<number>): number {
  for (let i = 0; i < values.length; i++) {
    if (Number.isFinite(values[i])) return i;
  }
  return -1;
}

/** `v` when it is a finite number, else `fallback`. The NaN-safe
 *  replacement for `v ?? fallback`, which lets NaN straight through. */
function finiteOr(
  v: number | null | undefined,
  fallback: number,
): number {
  return v != null && Number.isFinite(v) ? v : fallback;
}

function finiteOrZero(v: number | null | undefined): number {
  return finiteOr(v, 0);
}

/**
 * Mark-to-market value of a position: shares × mark when the mark
 * is finite, else 0 — i.e. equity falls back to cash only when no
 * finite close has ever been seen. Callers pass a forward-filled
 * close, so a single bad bar marks at the previous finite close
 * instead of turning the whole equity curve NaN.
 */
function positionValue(
  shares: number,
  mark: number | null | undefined,
): number {
  return mark != null && Number.isFinite(mark)
    ? finiteOrZero(shares) * mark
    : 0;
}

export function barsFromRows(
  rows: Array<{
    date: string;
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number | null;
  }>,
): Bars {
  const n = rows.length;
  const rawOpen = new Float64Array(n);
  const rawHigh = new Float64Array(n);
  const rawLow = new Float64Array(n);
  const rawClose = new Float64Array(n);
  const volume = new Float64Array(n).fill(NaN);
  const dates: string[] = new Array(n);
  rows.forEach((r, i) => {
    dates[i] = r.date;
    rawOpen[i] = r.open;
    rawHigh[i] = r.high;
    rawLow[i] = r.low;
    rawClose[i] = r.close;
    if (r.volume != null && Number.isFinite(r.volume)) volume[i] = r.volume;
  });
  // A non-finite OHLC print is a data hole, not a price: forward-fill
  // each column from its previous finite value so it cannot poison
  // indicators or the equity curve downstream. A leading hole has no
  // predecessor and stays NaN (never backfilled with a future price).
  // Volume keeps its NaN
  // ("no volume carried") semantics.
  return {
    dates,
    open: forwardFillFinite(rawOpen),
    high: forwardFillFinite(rawHigh),
    low: forwardFillFinite(rawLow),
    close: forwardFillFinite(rawClose),
    volume,
  };
}

// ---------------------------------------------------------------------------
// 1. Indicator factory
// ---------------------------------------------------------------------------

/** Simple moving average column; NaN until the first full window. */
export function smaSeries(
  values: ArrayLike<number>,
  period: number,
): Float64Array {
  const n = values.length;
  const out = new Float64Array(n).fill(NaN);
  if (period < 1 || n < period) return out;
  // Forward-fill first: one NaN in the sliding sum would otherwise
  // make every later SMA NaN.
  const filled = forwardFillFinite(values);
  // Warmup counts finite bars only: leading NaNs (before the first
  // finite value) stay NaN and must not enter the sliding sum.
  const start = firstFiniteIndex(filled);
  if (start < 0 || n - start < period) return out;
  let sum = 0;
  for (let i = start; i < n; i++) {
    sum += filled[i] ?? NaN;
    if (i >= start + period) sum -= filled[i - period] ?? NaN;
    if (i >= start + period - 1) out[i] = sum / period;
  }
  return out;
}

/** Exponential moving average column, SMA-seeded at index period-1. */
export function emaSeries(
  values: ArrayLike<number>,
  period: number,
): Float64Array {
  const n = values.length;
  const out = new Float64Array(n).fill(NaN);
  if (period < 1 || n < period) return out;
  // Forward-fill first: one NaN would poison the recursion forever.
  const filled = forwardFillFinite(values);
  // Seed over the first `period` finite bars; leading NaNs stay NaN.
  const start = firstFiniteIndex(filled);
  if (start < 0 || n - start < period) return out;
  let seed = 0;
  for (let i = start; i < start + period; i++) seed += filled[i] ?? NaN;
  seed /= period;
  out[start + period - 1] = seed;
  const k = 2 / (period + 1);
  let prev = seed;
  for (let i = start + period; i < n; i++) {
    prev = (filled[i] ?? NaN) * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** RSI column, Wilder smoothing; first value at index `period`. */
export function rsiSeries(
  values: ArrayLike<number>,
  period: number,
): Float64Array {
  const n = values.length;
  const out = new Float64Array(n).fill(NaN);
  if (period < 1 || n <= period) return out;
  // Forward-fill first: a NaN diff would poison Wilder's recursion
  // (avgGain/avgLoss) for the rest of the series.
  const filled = forwardFillFinite(values);
  // Seed over the first `period` diffs between finite bars; leading
  // NaNs stay NaN and produce no diff.
  const start = firstFiniteIndex(filled);
  if (start < 0 || n - start <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = start + 1; i <= start + period; i++) {
    const diff = (filled[i] ?? NaN) - (filled[i - 1] ?? NaN);
    if (diff > 0) gain += diff;
    else loss -= diff;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[start + period] =
    avgLoss === 0 && avgGain === 0
      ? 50
      : avgLoss === 0
        ? 100
        : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = start + period + 1; i < n; i++) {
    const diff = (filled[i] ?? NaN) - (filled[i - 1] ?? NaN);
    avgGain = (avgGain * (period - 1) + Math.max(diff, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-diff, 0)) / period;
    out[i] =
      avgLoss === 0 && avgGain === 0
        ? 50
        : avgLoss === 0
          ? 100
          : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

/** Trailing N-bar return column, in %; NaN until index `period`. */
export function returnsSeries(
  values: ArrayLike<number>,
  period: number,
): Float64Array {
  const n = values.length;
  const out = new Float64Array(n).fill(NaN);
  if (period < 1 || n <= period) return out;
  for (let i = period; i < n; i++) {
    const base = values[i - period] ?? NaN;
    const cur = values[i] ?? NaN;
    if (Number.isFinite(base) && Number.isFinite(cur) && base !== 0) {
      out[i] = (cur / base - 1) * 100;
    }
  }
  return out;
}

export type MacdSeries = {
  dif: Float64Array;
  dea: Float64Array;
  hist: Float64Array;
};

/**
 * MACD columns: DIF = EMA(fast) − EMA(slow); DEA = EMA(signal) of DIF
 * (SMA-seeded over the first `signal` defined DIF values, matching the
 * seeding the dashboard's method-3 track has always used); HIST =
 * DIF − DEA.
 */
export function macdSeries(
  values: ArrayLike<number>,
  fast: number,
  slow: number,
  signal: number,
): MacdSeries {
  const n = values.length;
  const emaFast = emaSeries(values, fast);
  const emaSlow = emaSeries(values, slow);
  const dif = new Float64Array(n).fill(NaN);
  const dea = new Float64Array(n).fill(NaN);
  const hist = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const a = emaFast[i] ?? NaN;
    const b = emaSlow[i] ?? NaN;
    if (Number.isFinite(a) && Number.isFinite(b)) dif[i] = a - b;
  }
  const difIdx: number[] = [];
  const difVals: number[] = [];
  for (let i = 0; i < n; i++) {
    const v = dif[i] ?? NaN;
    if (Number.isFinite(v)) {
      difIdx.push(i);
      difVals.push(v);
    }
  }
  if (signal >= 1 && difVals.length >= signal) {
    let seed = 0;
    for (let j = 0; j < signal; j++) seed += finiteOrZero(difVals[j]);
    seed /= signal;
    let prev = seed;
    const seedIdx = difIdx[signal - 1];
    if (seedIdx != null) dea[seedIdx] = seed;
    const k = 2 / (signal + 1);
    for (let j = signal; j < difVals.length; j++) {
      prev = finiteOrZero(difVals[j]) * k + prev * (1 - k);
      const idx = difIdx[j];
      if (idx != null) dea[idx] = prev;
    }
    for (let i = 0; i < n; i++) {
      const d1 = dif[i] ?? NaN;
      const d2 = dea[i] ?? NaN;
      if (Number.isFinite(d1) && Number.isFinite(d2)) hist[i] = d1 - d2;
    }
  }
  return { dif, dea, hist };
}

export type BbandsSeries = {
  upper: Float64Array;
  mid: Float64Array;
  lower: Float64Array;
  pctB: Float64Array;
};

/**
 * Bollinger Bands columns (population standard deviation).
 *
 * O(n) amortized: the window variance comes from sliding sums of
 * deviations from a shift, not a per-bar O(period) rescan. The shift
 * is the midline at each rebase, so deviations stay small and the
 * variance identity below does not suffer the catastrophic
 * cancellation a raw sliding sum of squares would (large price,
 * small variance). Rebasing every `period` bars costs O(period)
 * each — O(n) total — and bounds both floating-point drift in the
 * sliding sums and how long a non-finite sum (overflow-scale
 * values) can poison later bars. Between rebases each bar is O(1):
 * add the entering deviation, subtract the leaving one.
 */
export function bbandsSeries(
  values: ArrayLike<number>,
  period: number,
  mult: number,
): BbandsSeries {
  const n = values.length;
  // Same forward-filled input the SMA midline uses, so the variance
  // window and pctB never see a raw NaN either.
  const filled = forwardFillFinite(values);
  const mid = smaSeries(filled, period);
  const upper = new Float64Array(n).fill(NaN);
  const lower = new Float64Array(n).fill(NaN);
  const pctB = new Float64Array(n).fill(NaN);
  // A non-integer or non-positive period has no window; the midline
  // is already all-NaN then, and the bands stay NaN with it.
  if (!Number.isInteger(period) || period < 1) {
    return { upper, mid, lower, pctB };
  }
  // Warmup counts finite bars only, matching smaSeries: leading
  // NaNs (before the first finite value) never enter the window.
  const start = firstFiniteIndex(filled);
  if (start < 0 || n - start < period) {
    return { upper, mid, lower, pctB };
  }
  const first = start + period - 1;
  // Adjacent-value breaks inside the current window; zero means the
  // window is exactly flat. Maintained in O(1) per bar.
  let breaks = 0;
  for (let j = start + 1; j <= first; j++) {
    if (filled[j] !== filled[j - 1]) breaks++;
  }
  let shift = NaN;
  let sumDev = NaN;
  let sumDevSq = NaN;
  let nextRebase = first;
  for (let i = first; i < n; i++) {
    const m = mid[i] ?? NaN;
    if (i >= nextRebase) {
      // Rebase: shift to this bar's midline (a finite filled value
      // when the midline itself overflowed) and rebuild the sums
      // over the window. With shift === m the variance below is
      // exactly the old per-bar sum of (x − m)² / period.
      shift = Number.isFinite(m) ? m : (filled[i] ?? NaN);
      sumDev = 0;
      sumDevSq = 0;
      for (let j = i - period + 1; j <= i; j++) {
        const dev = (filled[j] ?? NaN) - shift;
        sumDev += dev;
        sumDevSq += dev * dev;
      }
      nextRebase = i + period;
    } else {
      const devNew = (filled[i] ?? NaN) - shift;
      const devOld = (filled[i - period] ?? NaN) - shift;
      sumDev += devNew - devOld;
      sumDevSq += devNew * devNew - devOld * devOld;
    }
    if (i > first) {
      if (filled[i] !== filled[i - 1]) breaks++;
      const leaving = i - period + 1;
      if (filled[leaving] !== filled[leaving - 1]) breaks--;
    }
    if (!Number.isFinite(m)) continue;
    let sd: number;
    if (breaks === 0) {
      // Exactly flat window: every deviation from the midline is
      // the same, so sd is that deviation's magnitude — computed
      // directly because the sliding-sum identity would cancel it
      // to 0 (or below) and lose the midline's own rounding, which
      // is what places pctB at 0.25 / 0.5 / 0.75 for a flat decimal
      // series. sqrt(dev²), not |dev|, so an overflow-scale flat
      // window still yields a non-finite sd like the old rescan.
      const dev = (filled[i] ?? NaN) - m;
      sd = Math.sqrt(dev * dev);
    } else {
      // Σ(x − m)² / period expanded around the shift:
      // (Σ(x − shift)² − 2(m − shift)Σ(x − shift)) / period
      //   + (m − shift)².
      const d = m - shift;
      const rawVariance =
        (sumDevSq - 2 * d * sumDev) / period + d * d;
      // A finite negative variance is rounding residue from the
      // identity (the true value is ≥ 0); clamp it. A non-finite
      // one is not residue and must stay non-finite below.
      const variance =
        rawVariance < 0 && Number.isFinite(rawVariance)
          ? 0
          : rawVariance;
      sd = Math.sqrt(variance);
    }
    // A non-finite sd leaves upper/lower/pctB NaN — never a fake
    // midline 0.5. (sd === 0, a genuinely flat window, keeps 0.5.)
    if (!Number.isFinite(sd)) continue;
    const up = m + mult * sd;
    const lo = m - mult * sd;
    upper[i] = up;
    lower[i] = lo;
    const c = filled[i] ?? NaN;
    pctB[i] =
      sd > 0 && Number.isFinite(c) && up > lo
        ? (c - lo) / (up - lo)
        : sd === 0
          ? 0.5
          : NaN;
  }
  return { upper, mid, lower, pctB };
}

export type StochSeries = { k: Float64Array; d: Float64Array };

/**
 * KD (stochastic) columns. RSV over the trailing `period` high/low
 * range; K and D smoothed (smooth−1)/smooth + 1/smooth from a 50 seed.
 * Passing highs = lows = closes reproduces the close-range
 * approximation used where only closes exist (the index FMTQIK track).
 */
export function stochSeries(
  highs: ArrayLike<number>,
  lows: ArrayLike<number>,
  closes: ArrayLike<number>,
  period: number,
  kSmooth = 3,
  dSmooth = 3,
): StochSeries {
  const n = closes.length;
  const k = new Float64Array(n).fill(NaN);
  const d = new Float64Array(n).fill(NaN);
  let kPrev = 50;
  let dPrev = 50;
  for (let i = 0; i < n; i++) {
    if (i < period - 1) continue;
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      const h = highs[j] ?? NaN;
      const l = lows[j] ?? NaN;
      if (Number.isFinite(h) && h > hh) hh = h;
      if (Number.isFinite(l) && l < ll) ll = l;
    }
    const c = closes[i] ?? NaN;
    // A non-finite close (or a window with no finite high/low) has
    // no RSV: leave K/D NaN for this bar and keep the smoothed
    // state untouched, instead of letting NaN into the recursion
    // (where it would stick forever) or faking a midline 50.
    if (!Number.isFinite(c) || !Number.isFinite(hh) || !Number.isFinite(ll)) {
      continue;
    }
    const rsv = hh > ll ? ((c - ll) / (hh - ll)) * 100 : 50;
    kPrev = ((kSmooth - 1) * kPrev + rsv) / kSmooth;
    dPrev = ((dSmooth - 1) * dPrev + kPrev) / dSmooth;
    k[i] = kPrev;
    d[i] = dPrev;
  }
  return { k, d };
}

/**
 * Content fingerprint of one input series: its length plus a 64-bit
 * (two 32-bit lanes) hash over the exact IEEE-754 bit pattern of
 * every value. The factory receives bare value arrays — no dates —
 * so length + content hash is what stops two different ranges (or
 * revised data) under one seriesKey from silently colliding: any
 * length or value change yields a different key and a recompute.
 * O(n) with a few integer ops per value, far cheaper than the
 * indicator itself for everything except a plain SMA, and even
 * there it is the same order as the sliding sum.
 */
const fingerprintScratch = new ArrayBuffer(8);
const fingerprintF64 = new Float64Array(fingerprintScratch);
const fingerprintU32 = new Uint32Array(fingerprintScratch);

function seriesFingerprint(values: ArrayLike<number>): string {
  const n = values.length;
  let h1 = (0x811c9dc5 ^ n) | 0;
  let h2 = (0x9e3779b9 ^ Math.imul(n, 0x85ebca6b)) | 0;
  for (let i = 0; i < n; i++) {
    fingerprintF64[0] = values[i] ?? NaN;
    const lo = fingerprintU32[0] ?? 0;
    const hi = fingerprintU32[1] ?? 0;
    h1 = Math.imul(h1 ^ lo, 0x01000193);
    h1 = Math.imul(h1 ^ hi, 0x01000193);
    h2 = Math.imul(h2 ^ hi, 0x85ebca6b);
    h2 ^= h2 >>> 13;
    h2 = Math.imul(h2 ^ lo, 0xc2b2ae35);
    h2 ^= h2 >>> 16;
  }
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h2 ^= h2 >>> 16;
  h2 = Math.imul(h2, 0x85ebca6b);
  h2 ^= h2 >>> 13;
  return `${n}:${(h1 >>> 0).toString(16)}.${(h2 >>> 0).toString(16)}`;
}

/**
 * Copy an indicator result (a Float64Array, or a flat record of
 * them) so callers never hold the cached array itself: writing into
 * a returned column must not pollute later cache hits.
 */
function cloneIndicator<T>(value: T): T {
  if (value instanceof Float64Array) return value.slice() as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = v instanceof Float64Array ? v.slice() : v;
    }
    return out as T;
  }
  return value;
}

/** Total Float64 elements held by an indicator result. */
function indicatorElements(value: unknown): number {
  if (value instanceof Float64Array) return value.length;
  if (value !== null && typeof value === "object") {
    let total = 0;
    for (const v of Object.values(value)) {
      if (v instanceof Float64Array) total += v.length;
    }
    return total;
  }
  return 0;
}

/**
 * The indicator factory: define once, compute for any series and any
 * parameter combination; every computed column is cached under
 * (indicator, seriesKey, content fingerprint, params) so repeated
 * runs — and later the parameter grid search — reuse columns
 * instead of recomputing them.
 *
 * `seriesKey` MUST identify the input series including its range —
 * symbol + first date + last date + bar count (e.g.
 * `2330|2020-01-02|2026-12-12|1450`). The content fingerprint in
 * the key is a safety net against range/data collisions under one
 * seriesKey, not a substitute for a well-formed seriesKey: distinct
 * series must still carry distinct keys.
 *
 * The cache is LRU-bounded (entry count and total cached elements)
 * because the factory is a module-level singleton that lives for
 * the whole process; without a bound it would grow without limit
 * across symbols, ranges and parameter combinations. Returned
 * columns are copies, so caller writes cannot pollute the cache.
 */
export class IndicatorFactory {
  private static readonly MAX_ENTRIES = 512;
  /** 4M Float64 elements ≈ 32 MiB of cached columns. */
  private static readonly MAX_ELEMENTS = 4_000_000;

  private cache = new Map<string, { value: unknown; elements: number }>();
  private cachedElements = 0;

  private get<T>(key: string, make: () => T): T {
    const hit = this.cache.get(key);
    if (hit !== undefined) {
      // Refresh LRU position: re-inserting moves it to the newest end.
      this.cache.delete(key);
      this.cache.set(key, hit);
      return cloneIndicator(hit.value as T);
    }
    const value = make();
    const elements = indicatorElements(value);
    this.cache.set(key, { value, elements });
    this.cachedElements += elements;
    // Evict least-recently-used entries until within both bounds.
    // Never evict the entry just inserted (a single result larger
    // than the element budget is kept alone rather than thrashing).
    while (
      this.cache.size > 1 &&
      (this.cache.size > IndicatorFactory.MAX_ENTRIES ||
        this.cachedElements > IndicatorFactory.MAX_ELEMENTS)
    ) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      const evicted = this.cache.get(oldest);
      this.cache.delete(oldest);
      if (evicted) this.cachedElements -= evicted.elements;
    }
    return cloneIndicator(value);
  }

  sma(seriesKey: string, values: ArrayLike<number>, period: number) {
    return this.get(
      `sma|${seriesKey}|${seriesFingerprint(values)}|${period}`,
      () => smaSeries(values, period),
    );
  }

  ema(seriesKey: string, values: ArrayLike<number>, period: number) {
    return this.get(
      `ema|${seriesKey}|${seriesFingerprint(values)}|${period}`,
      () => emaSeries(values, period),
    );
  }

  rsi(seriesKey: string, values: ArrayLike<number>, period: number) {
    return this.get(
      `rsi|${seriesKey}|${seriesFingerprint(values)}|${period}`,
      () => rsiSeries(values, period),
    );
  }

  returns(seriesKey: string, values: ArrayLike<number>, period: number) {
    return this.get(
      `ret|${seriesKey}|${seriesFingerprint(values)}|${period}`,
      () => returnsSeries(values, period),
    );
  }

  macd(
    seriesKey: string,
    values: ArrayLike<number>,
    fast: number,
    slow: number,
    signal: number,
  ) {
    return this.get(
      `macd|${seriesKey}|${seriesFingerprint(values)}|${fast},${slow},${signal}`,
      () => macdSeries(values, fast, slow, signal),
    );
  }

  bbands(
    seriesKey: string,
    values: ArrayLike<number>,
    period: number,
    mult: number,
  ) {
    return this.get(
      `bbands|${seriesKey}|${seriesFingerprint(values)}|${period},${mult}`,
      () => bbandsSeries(values, period, mult),
    );
  }

  stoch(
    seriesKey: string,
    highs: ArrayLike<number>,
    lows: ArrayLike<number>,
    closes: ArrayLike<number>,
    period: number,
    kSmooth = 3,
    dSmooth = 3,
  ) {
    return this.get(
      `stoch|${seriesKey}|${seriesFingerprint(highs)}/${seriesFingerprint(lows)}/${seriesFingerprint(closes)}|${period},${kSmooth},${dSmooth}`,
      () => stochSeries(highs, lows, closes, period, kSmooth, dSmooth),
    );
  }

  clear(): void {
    this.cache.clear();
    this.cachedElements = 0;
  }
}

// ---------------------------------------------------------------------------
// 1b. Signal lights （燈號引擎 v1, added 2026-12-09, Phase 1)
//
// Market-agnostic: eats daily OHLCV bars only and reuses the
// indicator factory above (SMA / RSI / MACD / Bollinger / KD) — no
// new indicator math. Rules per the research report
// (us-signal-lights-research.md §3.2/§3.3/§5.3/§7, appendix 10.2):
// checks run IN ORDER, first match wins —
//   1. bottom_watch （抄底觀察）: oversold (%b < 0.15 or RSI < 30 or
//      K < 20) AND deep pullback (60-session high drawdown <= -15%
//      or 20-session return <= -10%) AND NOT in an uptrend. This is
//      an observation flag only, never a buy signal.
//   2. avoid （避開）: close < MA20 < MA60 AND (MACD bearish or
//      RSI < 45) AND 20-session return < 0.
//   3. buy （買進）: all six — close > MA20 and > MA60; MA20 > MA60
//      or (MA20 5-session slope >= +2% and close > MA60); MACD
//      DIF > 0 and DIF > DEA; RSI in [50, 75); %b in [0.5, 1.05];
//      20-session return > 0.
//   4. watch （觀望）: everything else.
// Fewer than 60 bars (MA60 undefined) -> "insufficient" （資料不足）.
//
// v2 candidate structures (added 2026-12-13, user: 「修規則 +
// 計分方式 燈號也只是參考 不要太離譜即可」): the v1 replay showed
// the buy leg is fine but avoid is a counter-indicator (it fires
// after a fall that then rebounds) and bottom_watch's rebound
// test is too strict, and tuning %b/RSI caps in-sample never won
// out-of-sample — so the fix is structural, not parametric.
// SIGNAL_LIGHT_THRESHOLDS values are NOT changed. Three
// pre-declared candidates, each adding a 跌勢延續確認 (downtrend-
// continuation confirmation) to the avoid leg and relaxing the
// bottom_watch rebound SCORING (window / downside barrier; the
// bottom light itself is unchanged):
//   v2a 避開加「近 5 日報酬 < 0」；抄底反彈窗口 10 → 15 日
//       （+5% 先到、未先破 −5%）。
//   v2b 避開加「收盤跌破前 20 日收盤低點」；抄底窗口維持 10 日、
//       容忍中途小幅破底（先破 −7.5% 才算錯）。
//   v2c 避開加「近 5 日報酬 < 0 且 MA20 五日斜率 < 0」（動能＋趨勢
//       雙確認；不用「或／且新低」——跌破前 20 日低點必然近 5 日
//       報酬為負，與 v2a/v2b 巢狀等同，測不到不同結構）；
//       抄底窗口 15 日且容忍破 −7.5%。
// Candidates are selected on the replay's in-sample segment and
// must beat v1 on the out-of-sample segment before the daily
// writer switches a market to v2 (see actions.ts); until then
// computeSignalLight defaults to v1 exactly as shipped.
// ---------------------------------------------------------------------------

export type SignalRuleCandidateKey = "v2a" | "v2b" | "v2c";
/** "v1" = shipped rules; a candidate key = that v2 structure. */
export type SignalRuleKey = "v1" | SignalRuleCandidateKey;

export type SignalRuleCandidate = {
  key: SignalRuleCandidateKey;
  label: string;
  /** Extra condition the avoid leg must also satisfy. */
  avoidConfirm: "ret5" | "newLow20" | "ret5AndMa20Slope";
  avoidRule: string;
  /** bottom_watch rebound scoring: sessions allowed to reach +5%. */
  bottomWindow: number;
  /** bottom_watch downside barrier (%): breaking it first = wrong. */
  bottomDownPct: number;
  bottomRule: string;
};

export const SIGNAL_RULE_CANDIDATES: SignalRuleCandidate[] = [
  {
    key: "v2a",
    label: "候選 A（近 5 日仍跌＋反彈窗口 15 日）",
    avoidConfirm: "ret5",
    avoidRule: "避開另加跌勢延續確認：近 5 日報酬 < 0（近一週仍在跌）。",
    bottomWindow: 15,
    bottomDownPct: -5,
    bottomRule: "抄底反彈判定放寬窗口：15 個交易日內先反彈 +5%（中途未先破 −5%）算對。",
  },
  {
    key: "v2b",
    label: "候選 B（跌破前 20 日低點＋容忍小幅破底）",
    avoidConfirm: "newLow20",
    avoidRule: "避開另加跌勢延續確認：收盤跌破前 20 日收盤低點（創 20 日新低）。",
    bottomWindow: 10,
    bottomDownPct: -7.5,
    bottomRule: "抄底反彈判定容忍小幅破底：10 個交易日內先反彈 +5%（中途未先破 −7.5%）算對。",
  },
  {
    key: "v2c",
    label: "候選 C（動能＋趨勢雙確認＋窗口與破底雙放寬）",
    avoidConfirm: "ret5AndMa20Slope",
    avoidRule:
      "避開另加跌勢延續雙確認：近 5 日報酬 < 0 且 MA20 五日斜率 < 0（近一週仍跌、且月線本身還在下彎）。",
    bottomWindow: 15,
    bottomDownPct: -7.5,
    bottomRule:
      "抄底反彈判定雙放寬：15 個交易日內先反彈 +5%（中途未先破 −7.5%）算對。",
  },
];

export function signalRuleCandidate(
  key: SignalRuleKey,
): SignalRuleCandidate | null {
  return SIGNAL_RULE_CANDIDATES.find((c) => c.key === key) ?? null;
}

/** Whether one day's snapshot passes a candidate's avoid-leg
 *  downtrend-continuation confirmation. */
export function avoidConfirmationPassed(
  candidate: SignalRuleCandidate,
  ret5: number,
  isNew20Low: boolean,
  ma20Slope5: number,
): boolean {
  if (candidate.avoidConfirm === "ret5") return ret5 < 0;
  if (candidate.avoidConfirm === "newLow20") return isNew20Low;
  return ret5 < 0 && ma20Slope5 < 0;
}

export const SIGNAL_LIGHT_THRESHOLDS = {
  maFast: 20,
  maSlow: 60,
  /** MA20 slope window (sessions) and its fast-reclaim threshold (%). */
  maSlopeWindow: 5,
  maSlopeMinPct: 2,
  rsiPeriod: 14,
  rsiBuyMin: 50,
  rsiBuyMax: 75,
  rsiOversold: 30,
  rsiWeak: 45,
  macdFast: 12,
  macdSlow: 26,
  macdSignal: 9,
  bbPeriod: 20,
  bbMult: 2,
  pctBBuyMin: 0.5,
  pctBBuyMax: 1.05,
  pctBBottomMax: 0.15,
  kdPeriod: 9,
  kdKSmooth: 3,
  kdDSmooth: 3,
  kOversold: 20,
  retWindow: 20,
  ddWindow: 60,
  ddBottomPct: -15,
  retBottomPct: -10,
  minBars: 60,
} as const;

export type SignalLightKind =
  | "buy"
  | "watch"
  | "avoid"
  | "bottom_watch"
  | "insufficient";

export type SignalCondition = {
  key: string;
  label: string;
  passed: boolean;
  detail: string;
};

export type SignalConditionGroup = {
  light: Exclude<SignalLightKind, "insufficient">;
  label: string;
  /** How the group's conditions combine (the rule's own wording). */
  rule: string;
  matched: boolean;
  conditions: SignalCondition[];
};

export type SignalIndicators = {
  close: number;
  ma20: number;
  ma60: number;
  ma20Slope5: number;
  rsi: number;
  dif: number;
  dea: number;
  hist: number;
  pctB: number;
  k: number;
  d: number;
  ret20: number;
  dd60: number;
  /** 5-session return % (v2 avoid confirmation input). */
  ret5: number;
  /** Lowest close of the 20 sessions before today. */
  prior20LowClose: number;
  /** Today's close is below that prior-20-session low. */
  isNew20Low: boolean;
  trendUp: boolean;
  trendDown: boolean;
  macdBull: boolean;
  macdBear: boolean;
};

export type SignalLightResult = {
  light: SignalLightKind;
  /** Rule version this light was computed under (v1 / v2). */
  ruleVersion: "v1" | "v2";
  /** v2 candidate key when ruleVersion is "v2", else null. */
  candidateKey: SignalRuleCandidateKey | null;
  /** Session date of the last bar (the light's basis date). */
  date: string | null;
  barsUsed: number;
  indicators: SignalIndicators | null;
  /** One group per candidate light, in evaluation order. */
  groups: SignalConditionGroup[];
};

function fmtN(v: number, digits = 2): string {
  return Number.isFinite(v) ? v.toFixed(digits) : "—";
}

function fmtPctN(v: number): string {
  return Number.isFinite(v)
    ? `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`
    : "—";
}

/**
 * Full-series indicator columns for the signal light, computed ONCE
 * per bar series. Every underlying series function is causal (the
 * value at index i depends only on bars <= i: forwardFillFinite,
 * SMA/EMA/RSI/MACD/KD seeding and recursion, and the Bollinger
 * sliding sums with their fixed rebase schedule all run strictly
 * forward), so reading index i of the full series is bit-identical
 * to recomputing on the prefix bars[0..i] — which is what the
 * replay used to do for every signal day (O(n^2) per ticker).
 * Deliberately NOT routed through IndicatorFactory: its content
 * fingerprint is O(n) per call and every distinct prefix would
 * miss the cache anyway; computing each column once over the full
 * series is the actual fix.
 */
export type SignalIndicatorSeries = {
  dates: string[];
  close: Float64Array;
  ma20: Float64Array;
  ma60: Float64Array;
  rsi: Float64Array;
  dif: Float64Array;
  dea: Float64Array;
  hist: Float64Array;
  pctB: Float64Array;
  k: Float64Array;
  d: Float64Array;
};

export function computeSignalIndicators(bars: Bars): SignalIndicatorSeries {
  const T = SIGNAL_LIGHT_THRESHOLDS;
  const macd = macdSeries(bars.close, T.macdFast, T.macdSlow, T.macdSignal);
  const stoch = stochSeries(
    bars.high,
    bars.low,
    bars.close,
    T.kdPeriod,
    T.kdKSmooth,
    T.kdDSmooth,
  );
  return {
    dates: bars.dates,
    close: bars.close,
    ma20: smaSeries(bars.close, T.maFast),
    ma60: smaSeries(bars.close, T.maSlow),
    rsi: rsiSeries(bars.close, T.rsiPeriod),
    dif: macd.dif,
    dea: macd.dea,
    hist: macd.hist,
    pctB: bbandsSeries(bars.close, T.bbPeriod, T.bbMult).pctB,
    k: stoch.k,
    d: stoch.d,
  };
}

/** Trailing `period`-bar return % at index i, O(1): exactly the
 *  value returnsSeries(close, period)[i] would carry (same finite /
 *  zero-base guards), without allocating the whole column. */
function trailingReturnAt(
  close: Float64Array,
  i: number,
  period: number,
): number {
  if (i < period) return NaN;
  const base = close[i - period] ?? NaN;
  const cur = close[i] ?? NaN;
  return Number.isFinite(base) && Number.isFinite(cur) && base !== 0
    ? (cur / base - 1) * 100
    : NaN;
}

export function computeSignalLight(
  bars: Bars,
  rule: SignalRuleKey = "v1",
): SignalLightResult {
  return signalLightAt(
    computeSignalIndicators(bars),
    bars.close.length - 1,
    rule,
  );
}

/**
 * The signal light as of bar index `i` of a precomputed indicator
 * series — identical to computeSignalLight on the prefix ending at
 * i (see computeSignalIndicators for why), so a day-by-day replay
 * computes the columns once and reads each day off them.
 */
export function signalLightAt(
  series: SignalIndicatorSeries,
  i: number,
  rule: SignalRuleKey = "v1",
): SignalLightResult {
  const T = SIGNAL_LIGHT_THRESHOLDS;
  const candidate = signalRuleCandidate(rule);
  const barsUsed = i + 1;
  const date = i >= 0 ? (series.dates[i] ?? null) : null;
  const insufficient: SignalLightResult = {
    light: "insufficient",
    ruleVersion: candidate ? "v2" : "v1",
    candidateKey: candidate?.key ?? null,
    date,
    barsUsed,
    indicators: null,
    groups: [],
  };
  if (barsUsed < T.minBars) return insufficient;
  const close = series.close[i] ?? NaN;
  const ma20 = series.ma20[i] ?? NaN;
  const ma60 = series.ma60[i] ?? NaN;
  const ma20Prev = series.ma20[i - T.maSlopeWindow] ?? NaN;
  const rsi = series.rsi[i] ?? NaN;
  const dif = series.dif[i] ?? NaN;
  const dea = series.dea[i] ?? NaN;
  const hist = series.hist[i] ?? NaN;
  const pctB = series.pctB[i] ?? NaN;
  const k = series.k[i] ?? NaN;
  const d = series.d[i] ?? NaN;
  const ret20 = trailingReturnAt(series.close, i, T.retWindow);
  const ma20Slope5 =
    Number.isFinite(ma20) && Number.isFinite(ma20Prev) && ma20Prev !== 0
      ? (ma20 / ma20Prev - 1) * 100
      : NaN;
  let high60 = NaN;
  for (let j = Math.max(0, i - T.ddWindow + 1); j <= i; j++) {
    const c = series.close[j] ?? NaN;
    if (Number.isFinite(c) && (!Number.isFinite(high60) || c > high60)) {
      high60 = c;
    }
  }
  const dd60 =
    Number.isFinite(close) && Number.isFinite(high60) && high60 > 0
      ? (close / high60 - 1) * 100
      : NaN;
  const ret5 = trailingReturnAt(series.close, i, 5);
  let prior20LowClose = NaN;
  for (let j = Math.max(0, i - 20); j < i; j++) {
    const c = series.close[j] ?? NaN;
    if (
      Number.isFinite(c) &&
      (!Number.isFinite(prior20LowClose) || c < prior20LowClose)
    ) {
      prior20LowClose = c;
    }
  }
  const isNew20Low =
    Number.isFinite(close) &&
    Number.isFinite(prior20LowClose) &&
    close < prior20LowClose;
  const all = [
    close,
    ma20,
    ma60,
    ma20Slope5,
    rsi,
    dif,
    dea,
    pctB,
    k,
    ret20,
    dd60,
    ret5,
    prior20LowClose,
  ];
  if (!all.every((v) => Number.isFinite(v))) return insufficient;

  const trendUp = close > ma20 && ma20 > ma60;
  const trendDown = close < ma20 && ma20 < ma60;
  const macdBull = dif > 0 && dif > dea;
  const macdBear = dif < 0 && dif < dea;
  const indicators: SignalIndicators = {
    close,
    ma20,
    ma60,
    ma20Slope5,
    rsi,
    dif,
    dea,
    hist: Number.isFinite(hist) ? hist : dif - dea,
    pctB,
    k,
    d,
    ret20,
    dd60,
    ret5,
    prior20LowClose,
    isNew20Low,
    trendUp,
    trendDown,
    macdBull,
    macdBear,
  };

  const oversold =
    pctB < T.pctBBottomMax || rsi < T.rsiOversold || k < T.kOversold;
  const deepPullback = dd60 <= T.ddBottomPct || ret20 <= T.retBottomPct;
  const bottomMatched = oversold && deepPullback && !trendUp;
  const avoidBaseMatched =
    trendDown && (macdBear || rsi < T.rsiWeak) && ret20 < 0;
  // v2: the avoid leg additionally needs downtrend continuation —
  // not merely "already fell a lot" (the v1 counter-indicator).
  const avoidConfirmPassed = candidate
    ? avoidConfirmationPassed(candidate, ret5, isNew20Low, ma20Slope5)
    : true;
  const avoidMatched = avoidBaseMatched && avoidConfirmPassed;
  const buyTrendLeg =
    ma20 > ma60 || (ma20Slope5 >= T.maSlopeMinPct && close > ma60);
  const buyConditions: SignalCondition[] = [
    {
      key: "buy_above_ma",
      label: "收盤價站上 MA20 與 MA60",
      passed: close > ma20 && close > ma60,
      detail: `收盤 ${fmtN(close)}／MA20 ${fmtN(ma20)}／MA60 ${fmtN(ma60)}`,
    },
    {
      key: "buy_trend_leg",
      label: "MA20 > MA60，或 MA20 5 日斜率 ≥ +2% 且收盤價 > MA60（快速收復）",
      passed: buyTrendLeg,
      detail: `MA20 ${fmtN(ma20)} vs MA60 ${fmtN(ma60)}；MA20 5 日斜率 ${fmtPctN(ma20Slope5)}`,
    },
    {
      key: "buy_macd",
      label: "MACD 多頭（DIF > 0 且 DIF > DEA）",
      passed: macdBull,
      detail: `DIF ${fmtN(dif)}／DEA ${fmtN(dea)}`,
    },
    {
      key: "buy_rsi",
      label: `RSI 在 ${T.rsiBuyMin}–${T.rsiBuyMax} 區間`,
      passed: rsi >= T.rsiBuyMin && rsi < T.rsiBuyMax,
      detail: `RSI ${fmtN(rsi, 1)}`,
    },
    {
      key: "buy_pctb",
      label: `布林 %b 在 ${T.pctBBuyMin}–${T.pctBBuyMax} 區間`,
      passed: pctB >= T.pctBBuyMin && pctB <= T.pctBBuyMax,
      detail: `%b ${fmtN(pctB)}`,
    },
    {
      key: "buy_ret20",
      label: "20 日報酬為正",
      passed: ret20 > 0,
      detail: `20 日報酬 ${fmtPctN(ret20)}`,
    },
  ];
  const buyMatched = buyConditions.every((c) => c.passed);

  const groups: SignalConditionGroup[] = [
    {
      light: "bottom_watch",
      label: "抄底觀察",
      rule: "（%b < 0.15 或 RSI < 30 或 K < 20）且（60 日高點回落 ≤ −15% 或 20 日報酬 ≤ −10%），且非上升趨勢。觀察旗標，不是買進訊號。",
      matched: bottomMatched,
      conditions: [
        {
          key: "bottom_pctb",
          label: "布林 %b < 0.15（超賣・三選一）",
          passed: pctB < T.pctBBottomMax,
          detail: `%b ${fmtN(pctB)}`,
        },
        {
          key: "bottom_rsi",
          label: "RSI < 30（超賣・三選一）",
          passed: rsi < T.rsiOversold,
          detail: `RSI ${fmtN(rsi, 1)}`,
        },
        {
          key: "bottom_k",
          label: "KD 的 K < 20（超賣・三選一）",
          passed: k < T.kOversold,
          detail: `K ${fmtN(k, 1)}／D ${fmtN(d, 1)}`,
        },
        {
          key: "bottom_dd60",
          label: "60 日高點回落 ≤ −15%（深跌・二選一）",
          passed: dd60 <= T.ddBottomPct,
          detail: `回落 ${fmtPctN(dd60)}`,
        },
        {
          key: "bottom_ret20",
          label: "20 日報酬 ≤ −10%（深跌・二選一）",
          passed: ret20 <= T.retBottomPct,
          detail: `20 日報酬 ${fmtPctN(ret20)}`,
        },
        {
          key: "bottom_not_up",
          label: "非上升趨勢（收盤價 > MA20 且 MA20 > MA60 不成立）",
          passed: !trendUp,
          detail: trendUp ? "目前為上升趨勢" : "目前非上升趨勢",
        },
      ],
    },
    {
      light: "avoid",
      label: "避開",
      rule: candidate
        ? `收盤價 < MA20 < MA60，且（MACD 空頭或 RSI < 45），且 20 日報酬 < 0；${candidate.avoidRule}（規則 v2・${candidate.label}）`
        : "收盤價 < MA20 < MA60，且（MACD 空頭或 RSI < 45），且 20 日報酬 < 0。（規則 v1）",
      matched: avoidMatched,
      conditions: [
        {
          key: "avoid_close_below_ma20",
          label: "收盤價 < MA20",
          passed: close < ma20,
          detail: `收盤 ${fmtN(close)}／MA20 ${fmtN(ma20)}`,
        },
        {
          key: "avoid_ma20_below_ma60",
          label: "MA20 < MA60",
          passed: ma20 < ma60,
          detail: `MA20 ${fmtN(ma20)}／MA60 ${fmtN(ma60)}`,
        },
        {
          key: "avoid_macd_bear",
          label: "MACD 空頭（DIF < 0 且 DIF < DEA・二選一）",
          passed: macdBear,
          detail: `DIF ${fmtN(dif)}／DEA ${fmtN(dea)}`,
        },
        {
          key: "avoid_rsi_weak",
          label: "RSI < 45（動能弱・二選一）",
          passed: rsi < T.rsiWeak,
          detail: `RSI ${fmtN(rsi, 1)}`,
        },
        {
          key: "avoid_ret20",
          label: "20 日報酬 < 0",
          passed: ret20 < 0,
          detail: `20 日報酬 ${fmtPctN(ret20)}`,
        },
        ...(candidate
          ? [
              {
                key: "avoid_continuation",
                label: `跌勢延續確認（v2）：${
                  candidate.avoidConfirm === "ret5"
                    ? "近 5 日報酬 < 0"
                    : candidate.avoidConfirm === "newLow20"
                      ? "收盤跌破前 20 日收盤低點"
                      : "近 5 日報酬 < 0 且 MA20 五日斜率 < 0"
                }`,
                passed: avoidConfirmPassed,
                detail: `近 5 日報酬 ${fmtPctN(ret5)}；前 20 日收盤低點 ${fmtN(prior20LowClose)}（收盤 ${fmtN(close)}${isNew20Low ? "，已跌破" : "，未跌破"}）`,
              },
            ]
          : []),
      ],
    },
    {
      light: "buy",
      label: "買進",
      rule: "六條全要成立。",
      matched: buyMatched,
      conditions: buyConditions,
    },
    {
      light: "watch",
      label: "觀望",
      rule: "以上三組皆不符合時的預設燈號。",
      matched: !bottomMatched && !avoidMatched && !buyMatched,
      conditions: [],
    },
  ];

  const light: SignalLightKind = bottomMatched
    ? "bottom_watch"
    : avoidMatched
      ? "avoid"
      : buyMatched
        ? "buy"
        : "watch";
  return {
    light,
    ruleVersion: candidate ? "v2" : "v1",
    candidateKey: candidate?.key ?? null,
    date,
    barsUsed,
    indicators,
    groups,
  };
}

// ---------------------------------------------------------------------------
// 1b. Pattern / divergence / volume scan （型態與背離掃描， added
// 2026-12-11) — a FACT scanner over one stock's completed daily
// bars, used by the 觀察名單 page's 型態與背離 section for the 32
// Taiwan watchlist stocks. It marks three families of observable
// events and nothing else — no direction calls, no advice:
//   pattern    K線型態： engulfing （多頭／空頭吞噬）, doji （十字）,
//              hammer / hanging man （錘子／上吊）, double bottom
//              （雙底）, head & shoulders top / bottom （頭肩頂／底）,
//              gaps （向上／向下跳空缺口）.
//   divergence price vs RSI(14) and price vs MACD DIF(12,26,9):
//              bottom divergence = price prints a lower swing low
//              while the indicator's swing low is higher; top
//              divergence mirrors it. The two swing points sit
//              10–20 sessions apart (the brief's 約10–20日 window)
//              and the second one must be recent.
//   volume     量價異常 against the prior 20 sessions' mean
//              volume: 爆量 (volume >= 2x the mean), 價漲量縮
//              (close up, volume below the mean), 價跌量增 (close
//              down, volume above the mean).
// Recency windows (sessions, counting back from the last bar):
// candle patterns and gaps are marked when they occur in the last
// 10 sessions, volume anomalies in the last 5, a double bottom's
// second low / a head-&-shoulders neckline break in the last 20,
// a divergence's second swing point in the last 12. Per kind only
// the most recent occurrence is kept.
// Data honesty: a series whose bars carry no real intraday range
// (high == low on at least half of the last 60 bars — the OTC bond
// ETFs whose feed is effectively close-only) is scanned ONLY for
// what closes can prove: double bottom / head & shoulders on close
// pivots, divergences, and volume anomalies. Candle patterns and
// gaps need genuine OHLC and are skipped for such series; nothing
// is reconstructed. A series without usable volume skips the
// volume family. Every hit carries a one-line factual note with
// the numbers that made it qualify.
// ---------------------------------------------------------------------------

export type PatternCategory = "pattern" | "divergence" | "volume";

export type PatternKind =
  | "bullish_engulfing"
  | "bearish_engulfing"
  | "doji"
  | "hammer"
  | "hanging_man"
  | "double_bottom"
  | "head_shoulders_top"
  | "head_shoulders_bottom"
  | "gap_up"
  | "gap_down"
  | "rsi_bullish_divergence"
  | "rsi_bearish_divergence"
  | "macd_bullish_divergence"
  | "macd_bearish_divergence"
  | "volume_surge"
  | "up_shrink"
  | "down_expand";

export type PatternHit = {
  kind: PatternKind;
  category: PatternCategory;
  /** Occurrence date: the session the event is dated to. */
  date: string;
  /** One-line factual description with the qualifying numbers. */
  note: string;
  detail: Record<string, number | string>;
};

export type PatternScanResult = {
  /** False when the series is effectively close-only (see header). */
  hasOhlc: boolean;
  hasVolume: boolean;
  hits: PatternHit[];
};

/** Indices of swing extremes: bar i is a pivot when its value is
 *  the strict-or-equal extreme of the `window` bars on both sides.
 *  A contiguous run of equal extremes (a flat top/bottom) yields
 *  only its first qualifying index, so one plateau is not counted
 *  as several adjacent pivots; equal extremes separated by other
 *  bars (a double top/bottom) still each count. */
function pivotIndices(
  series: Float64Array,
  window: number,
  kind: "low" | "high",
): number[] {
  const out: number[] = [];
  const n = series.length;
  // Index of the previous bar that passed the window check, whether
  // or not it was emitted. Comparing against this (not the last
  // emitted pivot) keeps a plateau of 3+ equal extremes to a single
  // pivot: every later bar in the run still sees an equal,
  // qualifying predecessor.
  let prevQualified = -1;
  for (let i = window; i < n - window; i++) {
    const v = series[i] ?? NaN;
    if (!Number.isFinite(v)) continue;
    let ok = true;
    for (let j = i - window; j <= i + window; j++) {
      if (j === i) continue;
      const u = series[j] ?? NaN;
      if (!Number.isFinite(u) || (kind === "low" ? u < v : u > v)) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    const prev = prevQualified;
    prevQualified = i;
    if (prev === i - 1 && series[prev] === v) continue;
    out.push(i);
  }
  return out;
}

function fmtLots(v: number): string {
  return Math.round(v / 1000).toLocaleString("en-US");
}

function md(date: string): string {
  return date.slice(5).replace("-", "/");
}

/** Data capability of a bar series: whether it carries genuine OHLC
 *  ranges and traded volume, as opposed to a close-only series.
 *  hasOhlc: at least half of the last 60 bars (or all bars when
 *  fewer) have a finite high strictly above the low. hasVolume: at
 *  least half of the last 20 bars have finite, positive volume.
 *  Shared by scanPatterns and scanSrVol, which previously each
 *  recomputed the same thresholds inline. */
function assessSeriesCapability(bars: Bars): {
  hasOhlc: boolean;
  hasVolume: boolean;
} {
  const n = bars.dates.length;
  const { high, low } = bars;
  const volume = bars.volume;

  let rangeBars = 0;
  const rangeWindow = Math.min(60, n);
  for (let i = n - rangeWindow; i < n; i++) {
    const h = high[i] ?? NaN;
    const l = low[i] ?? NaN;
    if (Number.isFinite(h) && Number.isFinite(l) && h > l) rangeBars += 1;
  }
  const hasOhlc = rangeWindow > 0 && rangeBars * 2 >= rangeWindow;
  let volBars = 0;
  const volWindow = Math.min(20, n);
  for (let i = n - volWindow; i < n; i++) {
    const v = volume?.[i] ?? NaN;
    if (Number.isFinite(v) && v > 0) volBars += 1;
  }
  const hasVolume = volWindow > 0 && volBars * 2 >= volWindow;

  return { hasOhlc, hasVolume };
}

export function scanPatterns(bars: Bars): PatternScanResult {
  const n = bars.dates.length;
  const { open, high, low, close } = bars;
  const volume = bars.volume;

  // --- data capability -------------------------------------------------
  const { hasOhlc, hasVolume } = assessSeriesCapability(bars);

  const hits = new Map<PatternKind, PatternHit>();
  const keep = (hit: PatternHit) => {
    const prev = hits.get(hit.kind);
    if (!prev || hit.date >= prev.date) hits.set(hit.kind, hit);
  };
  if (n < 30) return { hasOhlc, hasVolume, hits: [] };
  const L = n - 1;

  // --- K線型態 (need genuine OHLC) -------------------------------------
  if (hasOhlc) {
    for (let i = Math.max(11, n - 10); i <= L; i++) {
      const o = open[i] ?? NaN;
      const h = high[i] ?? NaN;
      const l = low[i] ?? NaN;
      const c = close[i] ?? NaN;
      const po = open[i - 1] ?? NaN;
      const pc = close[i - 1] ?? NaN;
      const ph = high[i - 1] ?? NaN;
      const pl = low[i - 1] ?? NaN;
      if (![o, h, l, c, po, pc, ph, pl].every(Number.isFinite)) continue;
      const date = bars.dates[i] ?? "";
      const range = h - l;
      const body = Math.abs(c - o);

      // 跳空缺口： the whole bar clears the previous bar's range.
      if (l > ph) {
        keep({
          kind: "gap_up",
          category: "pattern",
          date,
          note: `當日最低 ${fmtN(l)} 高於前日最高 ${fmtN(ph)}，留下 ${fmtPctN((l / ph - 1) * 100)} 的向上跳空缺口，當日未回補`,
          detail: { low: l, prevHigh: ph },
        });
      } else if (h < pl) {
        keep({
          kind: "gap_down",
          category: "pattern",
          date,
          note: `當日最高 ${fmtN(h)} 低於前日最低 ${fmtN(pl)}，留下 ${fmtPctN((h / pl - 1) * 100)} 的向下跳空缺口，當日未回補`,
          detail: { high: h, prevLow: pl },
        });
      }

      // 吞噬： today's body fully covers yesterday's body, opposite
      // colours, at least one side strict.
      if (pc < po && c > o && o <= pc && c >= po && (o < pc || c > po)) {
        keep({
          kind: "bullish_engulfing",
          category: "pattern",
          date,
          note: `當日陽線實體（開 ${fmtN(o)}、收 ${fmtN(c)}）完全包覆前日陰線實體（開 ${fmtN(po)}、收 ${fmtN(pc)}）`,
          detail: { open: o, close: c, prevOpen: po, prevClose: pc },
        });
      } else if (pc > po && c < o && o >= pc && c <= po && (o > pc || c < po)) {
        keep({
          kind: "bearish_engulfing",
          category: "pattern",
          date,
          note: `當日陰線實體（開 ${fmtN(o)}、收 ${fmtN(c)}）完全包覆前日陽線實體（開 ${fmtN(po)}、收 ${fmtN(pc)}）`,
          detail: { open: o, close: c, prevOpen: po, prevClose: pc },
        });
      }

      // 十字： body within 10% of the day's range.
      const isDoji = range > 0 && body <= range * 0.1;
      if (isDoji) {
        keep({
          kind: "doji",
          category: "pattern",
          date,
          note: `開 ${fmtN(o)}、收 ${fmtN(c)}，實體僅占當日振幅 ${fmtN((body / range) * 100, 1)}%（≤10%），呈十字線`,
          detail: { open: o, close: c, bodyPct: (body / range) * 100 },
        });
      } else if (body > 0 && range > 0) {
        // 錘子／上吊： long lower shadow (>= 2x body), short upper
        // shadow (<= body); the prior 10 sessions' drift decides
        // which name the same shape carries.
        const lowerShadow = Math.min(o, c) - l;
        const upperShadow = h - Math.max(o, c);
        if (lowerShadow >= 2 * body && upperShadow <= body) {
          const base = close[i - 11] ?? NaN;
          const prevClose = close[i - 1] ?? NaN;
          if (Number.isFinite(base) && Number.isFinite(prevClose) && base > 0) {
            const drift = (prevClose / base - 1) * 100;
            const shape = `下影線 ${fmtN(lowerShadow)} 為實體 ${fmtN(body)} 的 ${fmtN(lowerShadow / body, 1)} 倍，上影線 ${fmtN(upperShadow)} 短`;
            if (drift < 0) {
              keep({
                kind: "hammer",
                category: "pattern",
                date,
                note: `${shape}；此前 10 個交易日收盤由 ${fmtN(base)} 降至 ${fmtN(prevClose)}（${fmtPctN(drift)}）`,
                detail: { lowerShadow, body, drift },
              });
            } else if (drift > 0) {
              keep({
                kind: "hanging_man",
                category: "pattern",
                date,
                note: `${shape}；此前 10 個交易日收盤由 ${fmtN(base)} 升至 ${fmtN(prevClose)}（${fmtPctN(drift)}）`,
                detail: { lowerShadow, body, drift },
              });
            }
          }
        }
      }
    }
  }

  // --- 量價異常 (need volume) -------------------------------------------
  if (hasVolume && volume) {
    for (let i = Math.max(20, n - 5); i <= L; i++) {
      let sum = 0;
      let ok = true;
      for (let j = i - 20; j < i; j++) {
        const v = volume[j] ?? NaN;
        if (!Number.isFinite(v) || v <= 0) {
          ok = false;
          break;
        }
        sum += v;
      }
      const vol = volume[i] ?? NaN;
      const prevClose = close[i - 1] ?? NaN;
      const c = close[i] ?? NaN;
      if (!ok || !Number.isFinite(vol) || vol <= 0) continue;
      if (!Number.isFinite(prevClose) || !Number.isFinite(c) || prevClose <= 0) continue;
      const avg = sum / 20;
      if (avg <= 0) continue;
      const date = bars.dates[i] ?? "";
      const chg = (c / prevClose - 1) * 100;
      if (vol >= 2 * avg) {
        keep({
          kind: "volume_surge",
          category: "volume",
          date,
          note: `成交量 ${fmtLots(vol)} 張，為 20 日均量 ${fmtLots(avg)} 張的 ${fmtN(vol / avg, 1)} 倍（≥2 倍）`,
          detail: { volume: vol, avgVolume: avg, ratio: vol / avg },
        });
      } else if (c > prevClose && vol < avg) {
        keep({
          kind: "up_shrink",
          category: "volume",
          date,
          note: `收盤上漲 ${fmtPctN(chg)}（${fmtN(prevClose)} → ${fmtN(c)}），成交量 ${fmtLots(vol)} 張，低於 20 日均量 ${fmtLots(avg)} 張`,
          detail: { volume: vol, avgVolume: avg, changePct: chg },
        });
      } else if (c < prevClose && vol > avg) {
        keep({
          kind: "down_expand",
          category: "volume",
          date,
          note: `收盤下跌 ${fmtPctN(chg)}（${fmtN(prevClose)} → ${fmtN(c)}），成交量 ${fmtLots(vol)} 張，高於 20 日均量 ${fmtLots(avg)} 張`,
          detail: { volume: vol, avgVolume: avg, changePct: chg },
        });
      }
    }
  }

  // --- 結構型態 (close pivots suffice; OHLC pivots when real) -----------
  const lowSeries = hasOhlc ? low : close;
  const highSeries = hasOhlc ? high : close;
  const pivotLows = pivotIndices(lowSeries, 5, "low");
  const pivotHighs = pivotIndices(highSeries, 5, "high");

  // 雙底： two pivot lows within 3% of each other, >= 10 sessions
  // apart, with an intervening peak at least 5% above the higher
  // low; the second low must be recent.
  for (let k = pivotLows.length - 1; k >= 1; k--) {
    const p2 = pivotLows[k] ?? -1;
    const p1 = pivotLows[k - 1] ?? -1;
    if (p2 < L - 20) break;
    if (p2 - p1 < 10) continue;
    const v1 = lowSeries[p1] ?? NaN;
    const v2 = lowSeries[p2] ?? NaN;
    if (!Number.isFinite(v1) || !Number.isFinite(v2) || v1 <= 0) continue;
    if (Math.abs(v2 - v1) / v1 > 0.03) continue;
    let peak = -Infinity;
    for (let j = p1; j <= p2; j++) peak = Math.max(peak, highSeries[j] ?? -Infinity);
    if (!Number.isFinite(peak) || peak < Math.max(v1, v2) * 1.05) continue;
    const d1 = bars.dates[p1] ?? "";
    const d2 = bars.dates[p2] ?? "";
    keep({
      kind: "double_bottom",
      category: "pattern",
      date: d2,
      note: `${md(d1)} 低點 ${fmtN(v1)} 與 ${md(d2)} 低點 ${fmtN(v2)} 相差 ${fmtN((Math.abs(v2 - v1) / v1) * 100, 1)}%（≤3%），其間最高反彈至 ${fmtN(peak)}（高出低點 ${fmtPctN((peak / Math.max(v1, v2) - 1) * 100)}）`,
      detail: { low1: v1, low2: v2, peak, date1: d1 },
    });
    break;
  }

  // 頭肩頂／底： three consecutive pivots, the middle the extreme
  // by >= 2%, the shoulders within 5% of each other; the pattern
  // counts only once price closes through the neckline (the
  // intervening counter-pivots' extreme) after the right shoulder,
  // and that break must be recent.
  const hsLookback = Math.max(0, n - 130);
  for (let k = pivotHighs.length - 1; k >= 2; k--) {
    const h1 = pivotHighs[k - 2] ?? -1;
    const h2 = pivotHighs[k - 1] ?? -1;
    const h3 = pivotHighs[k] ?? -1;
    if (h1 < hsLookback) break;
    const v1 = highSeries[h1] ?? NaN;
    const v2 = highSeries[h2] ?? NaN;
    const v3 = highSeries[h3] ?? NaN;
    if (![v1, v2, v3].every(Number.isFinite) || v2 <= 0) continue;
    if (!(v2 > v1 && v2 > v3)) continue;
    if (v2 < Math.max(v1, v3) * 1.02) continue;
    if (Math.abs(v1 - v3) / v2 > 0.05) continue;
    // Neckline from the two intervening pullback lows, excluding
    // the head bar h2 itself: its own low usually undercuts both
    // pullbacks and would drag the neckline (and the break) down.
    let neck = Infinity;
    for (let j = h1; j <= h2 - 1; j++) neck = Math.min(neck, lowSeries[j] ?? Infinity);
    for (let j = h2 + 1; j <= h3; j++) neck = Math.min(neck, lowSeries[j] ?? Infinity);
    if (!Number.isFinite(neck)) continue;
    let done = -1;
    for (let j = h3 + 1; j <= Math.min(L, h3 + 20); j++) {
      if ((close[j] ?? Infinity) < neck) {
        done = j;
        break;
      }
    }
    if (done < 0 || done < L - 20) continue;
    const dc = bars.dates[done] ?? "";
    keep({
      kind: "head_shoulders_top",
      category: "pattern",
      date: dc,
      note: `左肩 ${fmtN(v1)}（${md(bars.dates[h1] ?? "")}）、頭部 ${fmtN(v2)}（${md(bars.dates[h2] ?? "")}）、右肩 ${fmtN(v3)}（${md(bars.dates[h3] ?? "")}），${md(dc)} 收盤 ${fmtN(close[done] ?? NaN)} 跌破頸線 ${fmtN(neck)}`,
      detail: { shoulder1: v1, head: v2, shoulder2: v3, neckline: neck },
    });
    break;
  }
  for (let k = pivotLows.length - 1; k >= 2; k--) {
    const b1 = pivotLows[k - 2] ?? -1;
    const b2 = pivotLows[k - 1] ?? -1;
    const b3 = pivotLows[k] ?? -1;
    if (b1 < hsLookback) break;
    const v1 = lowSeries[b1] ?? NaN;
    const v2 = lowSeries[b2] ?? NaN;
    const v3 = lowSeries[b3] ?? NaN;
    if (![v1, v2, v3].every(Number.isFinite) || v2 <= 0) continue;
    if (!(v2 < v1 && v2 < v3)) continue;
    if (v2 > Math.min(v1, v3) * 0.98) continue;
    if (Math.abs(v1 - v3) / v2 > 0.05) continue;
    // Neckline from the two intervening rebound highs, excluding
    // the head bar b2 itself (mirror of the top pattern above).
    let neck = -Infinity;
    for (let j = b1; j <= b2 - 1; j++) neck = Math.max(neck, highSeries[j] ?? -Infinity);
    for (let j = b2 + 1; j <= b3; j++) neck = Math.max(neck, highSeries[j] ?? -Infinity);
    if (!Number.isFinite(neck)) continue;
    let done = -1;
    for (let j = b3 + 1; j <= Math.min(L, b3 + 20); j++) {
      if ((close[j] ?? -Infinity) > neck) {
        done = j;
        break;
      }
    }
    if (done < 0 || done < L - 20) continue;
    const dc = bars.dates[done] ?? "";
    keep({
      kind: "head_shoulders_bottom",
      category: "pattern",
      date: dc,
      note: `左肩 ${fmtN(v1)}（${md(bars.dates[b1] ?? "")}）、頭部 ${fmtN(v2)}（${md(bars.dates[b2] ?? "")}）、右肩 ${fmtN(v3)}（${md(bars.dates[b3] ?? "")}），${md(dc)} 收盤 ${fmtN(close[done] ?? NaN)} 突破頸線 ${fmtN(neck)}`,
      detail: { shoulder1: v1, head: v2, shoulder2: v3, neckline: neck },
    });
    break;
  }

  // --- 背離 (closes + indicator values at the two swing points) ---------
  const rsi = rsiSeries(close, SIGNAL_LIGHT_THRESHOLDS.rsiPeriod);
  const macd = macdSeries(
    close,
    SIGNAL_LIGHT_THRESHOLDS.macdFast,
    SIGNAL_LIGHT_THRESHOLDS.macdSlow,
    SIGNAL_LIGHT_THRESHOLDS.macdSignal,
  );
  const checkDivergence = (
    pivots: number[],
    priceSeries: Float64Array,
    side: "low" | "high",
  ) => {
    for (let k = pivots.length - 1; k >= 1; k--) {
      const p2 = pivots[k] ?? -1;
      const p1 = pivots[k - 1] ?? -1;
      if (p2 < L - 12) break;
      const gapSessions = p2 - p1;
      if (gapSessions < 10 || gapSessions > 20) continue;
      const pv1 = priceSeries[p1] ?? NaN;
      const pv2 = priceSeries[p2] ?? NaN;
      if (!Number.isFinite(pv1) || !Number.isFinite(pv2)) continue;
      const priceExtreme =
        side === "low" ? pv2 < pv1 : pv2 > pv1;
      if (!priceExtreme) continue;
      const d1 = bars.dates[p1] ?? "";
      const d2 = bars.dates[p2] ?? "";
      const r1 = rsi[p1] ?? NaN;
      const r2 = rsi[p2] ?? NaN;
      if (Number.isFinite(r1) && Number.isFinite(r2)) {
        const indExtreme = side === "low" ? r2 > r1 : r2 < r1;
        if (indExtreme) {
          keep({
            kind:
              side === "low"
                ? "rsi_bullish_divergence"
                : "rsi_bearish_divergence",
            category: "divergence",
            date: d2,
            note:
              side === "low"
                ? `價格低點由 ${fmtN(pv1)}（${md(d1)}）降至 ${fmtN(pv2)}（${md(d2)}）再創新低，RSI(14) 卻由 ${fmtN(r1, 1)} 升至 ${fmtN(r2, 1)}，未跟著創新低`
                : `價格高點由 ${fmtN(pv1)}（${md(d1)}）升至 ${fmtN(pv2)}（${md(d2)}）再創新高，RSI(14) 卻由 ${fmtN(r1, 1)} 降至 ${fmtN(r2, 1)}，未跟著創新高`,
            detail: { price1: pv1, price2: pv2, rsi1: r1, rsi2: r2, date1: d1 },
          });
        }
      }
      const m1 = macd.dif[p1] ?? NaN;
      const m2 = macd.dif[p2] ?? NaN;
      if (Number.isFinite(m1) && Number.isFinite(m2)) {
        const indExtreme = side === "low" ? m2 > m1 : m2 < m1;
        if (indExtreme) {
          keep({
            kind:
              side === "low"
                ? "macd_bullish_divergence"
                : "macd_bearish_divergence",
            category: "divergence",
            date: d2,
            note:
              side === "low"
                ? `價格低點由 ${fmtN(pv1)}（${md(d1)}）降至 ${fmtN(pv2)}（${md(d2)}）再創新低，MACD DIF 卻由 ${fmtN(m1)} 升至 ${fmtN(m2)}，未跟著創新低`
                : `價格高點由 ${fmtN(pv1)}（${md(d1)}）升至 ${fmtN(pv2)}（${md(d2)}）再創新高，MACD DIF 卻由 ${fmtN(m1)} 降至 ${fmtN(m2)}，未跟著創新高`,
            detail: { price1: pv1, price2: pv2, dif1: m1, dif2: m2, date1: d1 },
          });
        }
      }
      // Only the most recent qualifying swing pair is evaluated
      // per side; older pairs are history, not a fresh scan hit.
      break;
    }
  };
  checkDivergence(pivotLows, lowSeries, "low");
  checkDivergence(pivotHighs, highSeries, "high");

  return {
    hasOhlc,
    hasVolume,
    hits: [...hits.values()].sort((a, b) => b.date.localeCompare(a.date)),
  };
}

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
//   3. 轉折通道 (services/sim-trading computeChannelSignal): simple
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

// ---------------------------------------------------------------------------
// 2. Signal generation — boolean columns (Uint8Array of 0/1)
// ---------------------------------------------------------------------------

function cross(
  a: Float64Array,
  b: Float64Array | number,
  above: boolean,
): Uint8Array {
  const n = a.length;
  const out = new Uint8Array(n);
  for (let i = 1; i < n; i++) {
    const av = a[i] ?? NaN;
    const ap = a[i - 1] ?? NaN;
    const bv = typeof b === "number" ? b : (b[i] ?? NaN);
    const bp = typeof b === "number" ? b : (b[i - 1] ?? NaN);
    if (
      !Number.isFinite(av) ||
      !Number.isFinite(ap) ||
      !Number.isFinite(bv) ||
      !Number.isFinite(bp)
    ) {
      continue;
    }
    if (above ? ap <= bp && av > bv : ap >= bp && av < bv) out[i] = 1;
  }
  return out;
}

/** 1 where column `a` crosses above column/scalar `b` at that bar. */
export function crossedAbove(
  a: Float64Array,
  b: Float64Array | number,
): Uint8Array {
  return cross(a, b, true);
}

/** 1 where column `a` crosses below column/scalar `b` at that bar. */
export function crossedBelow(
  a: Float64Array,
  b: Float64Array | number,
): Uint8Array {
  return cross(a, b, false);
}

// ---------------------------------------------------------------------------
// 2b. Taiwan market rules — tick sizes, price limits, trading calendar
// (zipline-style market-rules layer, kept storage-free like the rest
// of this module: the caller supplies the calendar's date list.)
//
// Tick sizes follow the TWSE Operating Rules （營業細則） Article 62
// for stocks — the currently effective six bands (the NT$1,000+ band
// stays at NT$5 until the amended NT$1 band takes effect on
// 2027-07-05) — and the TWSE trading-system guide's two bands for
// beneficiary certificates (ETFs). Validated against real closes:
// 006208 (an ETF) closed at 217.35, which is a multiple of the ETF
// band's 0.05 but NOT of the stock band's 0.5; 00878 closed at
// 29.84, a multiple of the ETF 0.01 but not of the stock 0.05.
// ---------------------------------------------------------------------------

export type TickKind = "stock" | "etf";

export type TickBand = {
  /** Band label, e.g. "10 元至未滿 50 元". */
  label: string;
  /** First price (inclusive) of the band. */
  min: number;
  /** First price (exclusive) of the next band; Infinity for the top. */
  maxExclusive: number;
  tick: number;
};

export const TICK_TABLE_STOCK: TickBand[] = [
  { label: "未滿 10 元", min: 0, maxExclusive: 10, tick: 0.01 },
  { label: "10 元至未滿 50 元", min: 10, maxExclusive: 50, tick: 0.05 },
  { label: "50 元至未滿 100 元", min: 50, maxExclusive: 100, tick: 0.1 },
  { label: "100 元至未滿 500 元", min: 100, maxExclusive: 500, tick: 0.5 },
  { label: "500 元至未滿 1,000 元", min: 500, maxExclusive: 1000, tick: 1 },
  { label: "1,000 元以上", min: 1000, maxExclusive: Infinity, tick: 5 },
];

export const TICK_TABLE_ETF: TickBand[] = [
  { label: "未滿 50 元", min: 0, maxExclusive: 50, tick: 0.01 },
  { label: "50 元以上", min: 50, maxExclusive: Infinity, tick: 0.05 },
];

/** The legal tick size for a price under the stock or ETF table. */
export function tickSizeFor(price: number, kind: TickKind): number {
  const table = kind === "etf" ? TICK_TABLE_ETF : TICK_TABLE_STOCK;
  for (const band of table) {
    if (price >= band.min && price < band.maxExclusive) return band.tick;
  }
  return finiteOr(table[table.length - 1]?.tick, 0.01);
}

/** True when `price` sits exactly on the tick grid for its band. */
export function isValidTickPrice(price: number, kind: TickKind): boolean {
  if (!Number.isFinite(price) || price <= 0) return false;
  const tickCents = Math.round(tickSizeFor(price, kind) * 100);
  const cents = Math.round(price * 100);
  if (Math.abs(price * 100 - cents) > 1e-6) return false;
  return tickCents > 0 && cents % tickCents === 0;
}

/** Nearest legal tick price (ties round up). */
export function roundToTickPrice(price: number, kind: TickKind): number {
  const tick = tickSizeFor(price, kind);
  const units = Math.round(price / tick + 1e-9);
  return Math.round(units * tick * 100000) / 100000;
}

/**
 * Daily limit-up price: previous close × 1.10, taken DOWN to the
 * tick grid (the exchange's convention — the limit price never
 * exceeds the computed 10% bound). Computed in cents to avoid
 * binary float drift.
 */
export function limitUpPrice(prevClose: number, kind: TickKind): number {
  const raw = prevClose * 1.1;
  const tickCents = Math.round(tickSizeFor(raw, kind) * 100);
  const cents = Math.floor((raw * 100) / tickCents + 1e-9) * tickCents;
  return cents / 100;
}

/** Daily limit-down price: previous close × 0.90, taken UP to the
 *  tick grid (never below the computed −10% bound). */
export function limitDownPrice(prevClose: number, kind: TickKind): number {
  const raw = prevClose * 0.9;
  const tickCents = Math.round(tickSizeFor(raw, kind) * 100);
  const cents = Math.ceil((raw * 100) / tickCents - 1e-9) * tickCents;
  return cents / 100;
}

/**
 * Price-limit check for a signal set at bar `j` (executing at bar
 * j+1), shared by simulateFromSignals and its real-mode twin: the
 * signal day's close is compared with that day's limit price,
 * computed from the previous session's close (for bar 0, the
 * caller-supplied `firstPrevClose`, the close of the bar before
 * the window). Returns the BlockedSignal when a buy signal's
 * close sits at the limit-up price or a sell signal's at the
 * limit-down price; null when the signal may execute — including
 * whenever `tickKind` is null (no tick/limit rules, e.g. the
 * index). Note the rotation / rebalance simulators deliberately
 * have no such check and do not call this.
 */
function limitBlock(
  bars: Bars,
  j: number,
  side: "buy" | "sell",
  tickKind: TickKind | null,
  firstPrevClose: number | undefined,
): BlockedSignal | null {
  if (tickKind == null) return null;
  const prevClose =
    j > 0 ? (bars.close[j - 1] ?? NaN) : (firstPrevClose ?? NaN);
  const sigClose = bars.close[j] ?? NaN;
  if (
    !Number.isFinite(prevClose) ||
    prevClose <= 0 ||
    !Number.isFinite(sigClose)
  ) {
    return null;
  }
  if (side === "buy") {
    const limit = limitUpPrice(prevClose, tickKind);
    if (sigClose >= limit - 1e-9) {
      return {
        signalDate: bars.dates[j] ?? "",
        executeDate: bars.dates[j + 1] ?? "",
        side,
        reason: "limit_up",
        limitPrice: limit,
        signalClose: sigClose,
      };
    }
  } else {
    const limit = limitDownPrice(prevClose, tickKind);
    if (sigClose <= limit + 1e-9) {
      return {
        signalDate: bars.dates[j] ?? "",
        executeDate: bars.dates[j + 1] ?? "",
        side,
        reason: "limit_down",
        limitPrice: limit,
        signalClose: sigClose,
      };
    }
  }
  return null;
}

// --- Trading calendar over a sorted session-date list ---------------

/** True when `date` is one of the calendar's sessions. */
export function isTradingDay(calendar: string[], date: string): boolean {
  let lo = 0;
  let hi = calendar.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = calendar[mid] ?? "";
    if (v === date) return true;
    if (v < date) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

/** First session strictly after `date`, or null past the end. */
export function nextTradingDay(calendar: string[], date: string): string | null {
  let lo = 0;
  let hi = calendar.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((calendar[mid] ?? "") <= date) lo = mid + 1;
    else hi = mid;
  }
  return lo < calendar.length ? (calendar[lo] ?? null) : null;
}

/** Last session strictly before `date`, or null before the start. */
export function prevTradingDay(calendar: string[], date: string): string | null {
  let lo = 0;
  let hi = calendar.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((calendar[mid] ?? "") < date) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? (calendar[lo - 1] ?? null) : null;
}

/** Number of sessions inside [from, to] (inclusive). */
export function countTradingDays(
  calendar: string[],
  from: string,
  to: string,
): number {
  let n = 0;
  for (const d of calendar) {
    if (d >= from && d <= to) n += 1;
  }
  return n;
}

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

/** A signal that the price-limit rule kept from executing. */
export type BlockedSignal = {
  /** Date of the bar whose close produced the signal. */
  signalDate: string;
  /** Session the order would have executed at (the next session). */
  executeDate: string;
  side: "buy" | "sell";
  /** "limit_up" for an unfilled buy, "limit_down" for a sell. */
  reason: "limit_up" | "limit_down";
  /** The signal day's limit price (tick-aligned). */
  limitPrice: number;
  /** The signal day's close (equal to the limit price). */
  signalClose: number;
};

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
function tradePnl(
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
function markOpenTrade(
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
class AvgCostBook {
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
function execBuyOrder(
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
function execSellOrder(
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
  const round2 = (v: number) => Math.round(v * 100) / 100;
  const valued = positions
    .filter((p) => p.shares > 0)
    .map((p) => {
      const latestPrice = priceOf(p.symbol);
      const marketValue =
        latestPrice != null ? round2(latestPrice * p.shares) : null;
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
        ? 1.5
        : 0.5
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
  gpEntry: 55,
  gpExit: 45,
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
