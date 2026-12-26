// engine/market-rules — 訊號交叉、台股 tick/漲跌停/交易日曆與 limitBlock（P2 自 engine.ts 拆出）。
import { type Bars, finiteOr } from "./foundation";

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
export function limitBlock(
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
