// engine/indicators — 指標工廠（SMA/EMA/RSI/MACD/BBands/KD + IndicatorFactory 快取）（P2 自 engine.ts 拆出）。
import { finiteOrZero, firstFiniteIndex, forwardFillFinite } from "./foundation";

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
