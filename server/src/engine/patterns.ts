// engine/patterns — 型態／背離／量能掃描（P2 自 engine.ts 拆出）。
import { type Bars, fmtN, fmtPctN, md } from "./foundation";
import { macdSeries, rsiSeries } from "./indicators";
import { SIGNAL_LIGHT_THRESHOLDS } from "./signal-lights";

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
export function pivotIndices(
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

function fmtLotsRounded(v: number): string {
  return Math.round(v / 1000).toLocaleString("en-US");
}


/** Data capability of a bar series: whether it carries genuine OHLC
 *  ranges and traded volume, as opposed to a close-only series.
 *  hasOhlc: at least half of the last 60 bars (or all bars when
 *  fewer) have a finite high strictly above the low. hasVolume: at
 *  least half of the last 20 bars have finite, positive volume.
 *  Shared by scanPatterns and scanSrVol, which previously each
 *  recomputed the same thresholds inline. */
export function assessSeriesCapability(bars: Bars): {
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
          note: `成交量 ${fmtLotsRounded(vol)} 張，為 20 日均量 ${fmtLotsRounded(avg)} 張的 ${fmtN(vol / avg, 1)} 倍（≥2 倍）`,
          detail: { volume: vol, avgVolume: avg, ratio: vol / avg },
        });
      } else if (c > prevClose && vol < avg) {
        keep({
          kind: "up_shrink",
          category: "volume",
          date,
          note: `收盤上漲 ${fmtPctN(chg)}（${fmtN(prevClose)} → ${fmtN(c)}），成交量 ${fmtLotsRounded(vol)} 張，低於 20 日均量 ${fmtLotsRounded(avg)} 張`,
          detail: { volume: vol, avgVolume: avg, changePct: chg },
        });
      } else if (c < prevClose && vol > avg) {
        keep({
          kind: "down_expand",
          category: "volume",
          date,
          note: `收盤下跌 ${fmtPctN(chg)}（${fmtN(prevClose)} → ${fmtN(c)}），成交量 ${fmtLotsRounded(vol)} 張，高於 20 日均量 ${fmtLotsRounded(avg)} 張`,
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
