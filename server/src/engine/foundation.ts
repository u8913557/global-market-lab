// engine/foundation — Bars 型別、有限值守門與共用格式化 helper（P2 自 engine.ts 拆出，數值語意不變）。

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
export function firstFiniteIndex(values: ArrayLike<number>): number {
  for (let i = 0; i < values.length; i++) {
    if (Number.isFinite(values[i])) return i;
  }
  return -1;
}

/** `v` when it is a finite number, else `fallback`. The NaN-safe
 *  replacement for `v ?? fallback`, which lets NaN straight through. */
export function finiteOr(
  v: number | null | undefined,
  fallback: number,
): number {
  return v != null && Number.isFinite(v) ? v : fallback;
}

export function finiteOrZero(v: number | null | undefined): number {
  return finiteOr(v, 0);
}

/**
 * Mark-to-market value of a position: shares × mark when the mark
 * is finite, else 0 — i.e. equity falls back to cash only when no
 * finite close has ever been seen. Callers pass a forward-filled
 * close, so a single bad bar marks at the previous finite close
 * instead of turning the whole equity curve NaN.
 */
export function positionValue(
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


// --- Shared formatting helpers (P2 split: used by signal-lights /
// patterns / sr-vol; kept in foundation to avoid import cycles) ---

export function fmtN(v: number, digits = 2): string {
  return Number.isFinite(v) ? v.toFixed(digits) : "—";
}

export function fmtPctN(v: number): string {
  return Number.isFinite(v)
    ? `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`
    : "—";
}

export function md(date: string): string {
  return date.slice(5).replace("-", "/");
}
