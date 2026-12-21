import { useMemo, useState } from "react";
import { SCAN_KINDS } from "./scan-kinds";
import { fmtInt, fmtMd, fmtPrice } from "./shared";

// Broker-style technical chart shared by the Today page's 大盤走勢
// (TAIEX) and the focus page's 個股走勢: candlesticks (or a close
// line where the source has no OHLC), MA5/10/20/60 overlays with
// toggleable legend chips showing the latest values, a volume panel,
// and one switchable KD / MACD / RSI sub-panel. All series arrive
// precomputed from the server (full history), so slicing a display
// range here never loses moving-average / indicator warmup.
//
// Focus page only, opt-in via props: a Fibonacci retracement
// overlay (60/120/240-session swing window, seven levels with
// price labels, toggleable) and the KD J line (J = 3K − 2D) in
// the KD sub-panel. Both are descriptive only — the fib levels
// carry no strength-zone labels and the KD zone text only states
// where K sits relative to D and the 20/80 lines; neither makes a
// buy/sell judgment. Anchor caliber is spelled out under the
// chart (intraday high/low where OHLC exists, close high/low
// where it does not — OTC names have no per-stock OHLC source —
// and repaint while the latest bar is still forming).
//
// Optional chart annotations (focus page only — the Today index
// chart passes none): the daily scans' already-computed facts
// drawn onto the candles — nearest support / resistance as dashed
// horizontal lines with price labels, pattern / volume markers and
// divergence arrows on their occurrence bars, and the latest
// session's volatility / break alerts. Every annotation group can
// be toggled; a legend under the chart explains each code. The
// annotations only restate scan output — no new judgment is made
// here and nothing in this component computes a signal.

export type TechBar = {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  changePct: number | null;
  volume: number | null;
  ma5: number | null;
  ma10: number | null;
  ma20: number | null;
  ma60: number | null;
  k: number | null;
  d: number | null;
  rsi: number | null;
  dif: number | null;
  dea: number | null;
  hist: number | null;
};

const UP = "#c62828";
const DOWN = "#1e7d32";
const GRID = "var(--line-soft)";
const DIM = "var(--dim)";

// --- Chart annotations ------------------------------------------------

export type ChartAnnotationGroup = "pattern" | "divergence" | "alert";

export type ChartAnnotation = {
  /** Scan kind key (engine PatternKind / SrVolKind). */
  kind: string;
  group: ChartAnnotationGroup;
  /** Occurrence session date, YYYY-MM-DD. */
  date: string;
  /** The scan's one-line factual note, shown in the legend list. */
  note: string;
  /** First swing-point date for divergences / double bottoms. */
  anchorDate?: string | null;
};

export type ChartLevels = {
  support: number | null;
  resistance: number | null;
};

/** Short on-chart code + full label + which side of the candle the
 *  marker sits on, per scan kind. The codes are what the legend
 *  under the chart explains. Derived from the shared scan-kind
 *  table (scan-kinds.ts), the single source for every scan kind's
 *  label / def / chart code / side. */
const ANNO_META: Record<
  string,
  { code: string; label: string; side: "above" | "below" }
> = {};
for (const [kind, info] of Object.entries(SCAN_KINDS)) {
  if (info.code && info.side) {
    ANNO_META[kind] = { code: info.code, label: info.label, side: info.side };
  }
}

const ANNO_GROUP_COLOR: Record<ChartAnnotationGroup, string> = {
  pattern: "#7e57c2",
  divergence: "#e65100",
  alert: "#00838f",
};

const ANNO_TOGGLES = [
  { key: "levels", label: "支撐壓力線" },
  { key: "pattern", label: "型態" },
  { key: "divergence", label: "背離" },
  { key: "alert", label: "波動提醒" },
] as const;
type AnnoToggleKey = (typeof ANNO_TOGGLES)[number]["key"];

const MA_DEFS = [
  { key: "ma5", label: "MA5", color: "#e8b13c" },
  { key: "ma10", label: "MA10", color: "#ef5350" },
  { key: "ma20", label: "MA20", color: "#42a5f5" },
  { key: "ma60", label: "MA60", color: "#26a69a" },
] as const;
type MaKey = (typeof MA_DEFS)[number]["key"];

const RANGES = [
  { key: "1M", label: "1M", count: 22 },
  { key: "3M", label: "3M", count: 66 },
  { key: "6M", label: "6M", count: 132 },
  { key: "1Y", label: "1Y", count: 250 },
] as const;
type RangeKey = (typeof RANGES)[number]["key"];

const INDICATORS = [
  { key: "KD", label: "KD" },
  { key: "MACD", label: "MACD" },
  { key: "RSI", label: "RSI" },
] as const;
type IndicatorKey = (typeof INDICATORS)[number]["key"];

// Fibonacci retracement overlay (focus page): swing window in
// sessions and the seven standard ratios. 0 sits at the window
// high, 1.000 at the window low (level price = high − ratio ×
// (high − low)), regardless of which extreme came first.
const FIB_WINDOWS = [60, 120, 240] as const;
type FibWindow = (typeof FIB_WINDOWS)[number];
const FIB_LEVELS = [
  { ratio: 0, color: "#c62828" },
  { ratio: 0.236, color: "#e65100" },
  { ratio: 0.382, color: "#c49002" },
  { ratio: 0.5, color: "#00838f" },
  { ratio: 0.618, color: "#1565c0" },
  { ratio: 0.786, color: "#7e57c2" },
  { ratio: 1, color: "#1e7d32" },
] as const;
const KD_K_COLOR = "#e8b13c";
const KD_D_COLOR = "#ab47bc";
const KD_J_COLOR = "#26a69a";

export function TechChart({
  bars,
  ohlc,
  volumeLabel,
  defaultRange = "3M",
  annotations,
  levels,
  fibOverlay = false,
  kdJ = false,
}: {
  bars: TechBar[];
  ohlc: boolean;
  /** Volume panel caption, e.g. "成交量（張）" or "成交金額（億元）". */
  volumeLabel: string;
  defaultRange?: RangeKey;
  /** Scan facts to draw on the candles (focus page). Omit for a
   *  plain chart with no annotation toggles or legend. */
  annotations?: ChartAnnotation[];
  /** Nearest support / resistance prices drawn as dashed lines. */
  levels?: ChartLevels | null;
  /** Show the Fibonacci retracement overlay controls + lines
   *  (focus page). Anchors come from the full bar history, not
   *  the displayed range. */
  fibOverlay?: boolean;
  /** Add the J line (J = 3K − 2D) and descriptive K/D position
   *  text to the KD sub-panel (focus page). */
  kdJ?: boolean;
}) {
  const [range, setRange] = useState<RangeKey>(defaultRange);
  const [indicator, setIndicator] = useState<IndicatorKey>("MACD");
  const [hiddenMas, setHiddenMas] = useState<ReadonlySet<MaKey>>(new Set());
  const [annoOff, setAnnoOff] = useState<ReadonlySet<AnnoToggleKey>>(new Set());
  const [fibOn, setFibOn] = useState(true);
  const [fibWindow, setFibWindow] = useState<FibWindow>(60);
  const annoEnabled = annotations !== undefined || levels != null;
  const showLevels =
    levels != null &&
    !annoOff.has("levels") &&
    (levels.support != null || levels.resistance != null);

  const count = RANGES.find((r) => r.key === range)?.count ?? 66;
  const shown = useMemo(
    () => (bars.length > count ? bars.slice(-count) : bars),
    [bars, count],
  );

  const hasVolume = shown.some((b) => b.volume != null && b.volume > 0);
  const last = shown[shown.length - 1];
  const first = shown[0];

  const W = 720;
  const PAD = 6;
  const PRICE_H = 206;
  const VOL_H = hasVolume ? 42 : 0;
  const IND_H = 88;
  const GAP = 12;
  const AXIS_H = 20;
  const priceTop = 6;
  const volTop = priceTop + PRICE_H + GAP;
  const indTop = volTop + VOL_H + (hasVolume ? GAP : 0);
  const H = indTop + IND_H + AXIS_H;

  // Fibonacci anchors over the last `fibWindow` sessions of the
  // FULL history (not the displayed range): window high / low,
  // from intraday high/low where OHLC exists and from closes
  // where it does not (OTC names, or a listed name whose OHLC
  // source is temporarily missing — nothing is reconstructed).
  // Null when the history is shorter than the window: the page
  // says so instead of drawing a shorter window under the same
  // label.
  const fib = useMemo(() => {
    if (!fibOverlay || bars.length < fibWindow) return null;
    const win = bars.slice(-fibWindow);
    let high = -Infinity;
    let low = Infinity;
    let highDate = "";
    let lowDate = "";
    for (const b of win) {
      const h = ohlc && b.high != null ? b.high : b.close;
      const l = ohlc && b.low != null ? b.low : b.close;
      if (h > high) {
        high = h;
        highDate = b.date;
      }
      if (l < low) {
        low = l;
        lowDate = b.date;
      }
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || high <= low) {
      return null;
    }
    return {
      from: win[0]?.date ?? "",
      to: win[win.length - 1]?.date ?? "",
      high,
      low,
      highDate,
      lowDate,
      levels: FIB_LEVELS.map((lv) => ({
        ratio: lv.ratio,
        color: lv.color,
        price: high - lv.ratio * (high - low),
      })),
    };
  }, [fibOverlay, bars, fibWindow, ohlc]);
  const showFib = fibOverlay && fibOn && fib != null;

  const { pMin, pMax, maxVol, macdAbs, kdMin, kdMax } = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    let mv = 0;
    let ma = 0;
    // KD panel scale: 0–100 normally; with the J line shown it
    // expands to fit J (which can leave 0–100) instead of
    // clipping it.
    let kdLo = 0;
    let kdHi = 100;
    for (const b of shown) {
      const l = ohlc && b.low != null ? b.low : b.close;
      const h = ohlc && b.high != null ? b.high : b.close;
      if (l < lo) lo = l;
      if (h > hi) hi = h;
      for (const def of MA_DEFS) {
        if (hiddenMas.has(def.key)) continue;
        const v = b[def.key];
        if (v != null) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      if (b.volume != null && b.volume > mv) mv = b.volume;
      for (const v of [b.dif, b.dea, b.hist]) {
        if (v != null && Math.abs(v) > ma) ma = Math.abs(v);
      }
      if (kdJ && b.k != null && b.d != null) {
        const j = 3 * b.k - 2 * b.d;
        if (j < kdLo) kdLo = j;
        if (j > kdHi) kdHi = j;
      }
    }
    if (showLevels && levels) {
      for (const v of [levels.support, levels.resistance]) {
        if (v != null) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
    }
    // The fib window can reach beyond the displayed range; widen
    // the price scale so all seven levels (and their labels) stay
    // inside the plot instead of drawing off-canvas.
    if (showFib && fib) {
      if (fib.low < lo) lo = fib.low;
      if (fib.high > hi) hi = fib.high;
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      lo = 0;
      hi = 1;
    }
    if (hi <= lo) hi = lo + 1;
    const pad = (hi - lo) * 0.06;
    const kdPad = (kdHi - kdLo) * 0.04;
    return {
      pMin: lo - pad,
      pMax: hi + pad,
      maxVol: mv,
      macdAbs: Math.max(ma, 1e-9),
      kdMin: kdLo - kdPad,
      kdMax: kdHi + kdPad,
    };
  }, [shown, ohlc, hiddenMas, showLevels, levels, kdJ, showFib, fib]);

  if (shown.length === 0 || !last || !first) return null;

  const n = shown.length;
  const step = (W - PAD * 2) / n;
  const x = (i: number) => PAD + step * (i + 0.5);
  const bodyW = Math.max(1, Math.min(9, step * 0.62));
  const yPrice = (v: number) =>
    priceTop + (1 - (v - pMin) / (pMax - pMin)) * (PRICE_H - 10);
  const yVol = (v: number) => volTop + VOL_H - (v / (maxVol || 1)) * (VOL_H - 6);
  const yPct = (v: number) => indTop + (1 - v / 100) * IND_H;
  const yKd = (v: number) =>
    indTop + (1 - (v - kdMin) / (kdMax - kdMin)) * IND_H;
  const yMacd = (v: number) =>
    indTop + IND_H / 2 - (v / macdAbs) * (IND_H / 2 - 4);

  const line = (pick: (b: TechBar) => number | null, y: (v: number) => number) => {
    let d = "";
    let started = false;
    shown.forEach((b, i) => {
      const v = pick(b);
      if (v == null) {
        started = false;
        return;
      }
      d += `${started ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
      started = true;
    });
    return d.trim();
  };

  const upDay = (b: TechBar) =>
    b.changePct != null ? b.changePct >= 0 : b.close >= (b.open ?? b.close);

  // --- annotation layout (only when the caller passes scan facts) --
  const idxByDate = new Map<string, number>();
  shown.forEach((b, i) => idxByDate.set(b.date, i));
  const inRangeAnnos = annoEnabled
    ? (annotations ?? []).filter((a) => idxByDate.has(a.date))
    : [];
  const visibleAnnos = inRangeAnnos.filter((a) => !annoOff.has(a.group));
  const annoCount = (key: AnnoToggleKey): number =>
    key === "levels"
      ? (levels?.support != null ? 1 : 0) + (levels?.resistance != null ? 1 : 0)
      : inRangeAnnos.filter((a) => a.group === key).length;

  type PlacedAnno = {
    a: ChartAnnotation;
    meta: { code: string; label: string; side: "above" | "below" };
    idx: number;
    /** Pill geometry (top-left corner + width); height is fixed. */
    pillX: number;
    pillY: number;
    pillW: number;
    anchorIdx: number | null;
  };
  const PILL_H = 13;
  const placedAnnos: PlacedAnno[] = [];
  {
    const stackCount = new Map<string, number>();
    const sorted = [...visibleAnnos].sort((p, q) =>
      p.date.localeCompare(q.date),
    );
    for (const a of sorted) {
      const idx = idxByDate.get(a.date);
      const bar = idx != null ? shown[idx] : undefined;
      if (idx == null || !bar) continue;
      const meta = ANNO_META[a.kind] ?? {
        code: a.kind,
        label: a.kind,
        side: "above" as const,
      };
      const key = `${idx}:${meta.side}`;
      const stack = stackCount.get(key) ?? 0;
      stackCount.set(key, stack + 1);
      // Beyond three stacked codes on one bar/side the pill would
      // crowd the candles; the legend list below still carries it.
      if (stack >= 3) continue;
      const pillW = meta.code.length * 10 + 12;
      const cx = Math.min(
        Math.max(x(idx), PAD + pillW / 2 + 1),
        W - PAD - pillW / 2 - 1,
      );
      const hiY = yPrice(ohlc && bar.high != null ? bar.high : bar.close);
      const loY = yPrice(ohlc && bar.low != null ? bar.low : bar.close);
      const pillY =
        meta.side === "above"
          ? Math.max(priceTop + 1, hiY - 7 - PILL_H - stack * (PILL_H + 3))
          : Math.min(
              priceTop + PRICE_H - PILL_H - 1,
              loY + 7 + stack * (PILL_H + 3),
            );
      placedAnnos.push({
        a,
        meta,
        idx,
        pillX: cx - pillW / 2,
        pillY,
        pillW,
        anchorIdx:
          a.anchorDate != null ? (idxByDate.get(a.anchorDate) ?? null) : null,
      });
    }
  }

  const toggleAnno = (key: AnnoToggleKey) =>
    setAnnoOff((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const gridVals = [
    pMax - (pMax - pMin) * 0.05,
    (pMin + pMax) / 2,
    pMin + (pMax - pMin) * 0.05,
  ];
  const midIdx = Math.floor((n - 1) / 2);
  const mid = shown[midIdx];

  const lastJ =
    last.k != null && last.d != null ? 3 * last.k - 2 * last.d : null;
  // Descriptive KD position text only: where K sits relative to D
  // and to the 20/80 lines. No strength label, no buy/sell hint.
  const kdRelation =
    last.k == null || last.d == null
      ? null
      : `${last.k > last.d + 0.05 ? "K 在 D 之上" : last.k < last.d - 0.05 ? "K 在 D 之下" : "K 與 D 相等"}・${
          last.k > 80 ? "K 在 80 以上" : last.k < 20 ? "K 在 20 以下" : "K 在 20–80 之間"
        }`;
  // Where the latest close sits between two fib levels — a
  // position statement only, no zone name attached.
  const fibCloseNote = (() => {
    if (!showFib || !fib) return null;
    const c = last.close;
    const lv = fib.levels;
    for (let i = 0; i < lv.length - 1; i++) {
      const a = lv[i];
      const b = lv[i + 1];
      if (!a || !b) continue;
      if (c <= a.price && c >= b.price) {
        return `最新收盤 ${fmtPrice(c)}（${last.date}）位於 ${a.ratio.toFixed(3)}（${fmtPrice(a.price)}）與 ${b.ratio.toFixed(3)}（${fmtPrice(b.price)}）之間`;
      }
    }
    return `最新收盤 ${fmtPrice(c)}（${last.date}）`;
  })();
  const indLatest =
    indicator === "KD"
      ? `K ${last.k != null ? last.k.toFixed(1) : "—"}／D ${last.d != null ? last.d.toFixed(1) : "—"}`
      : indicator === "RSI"
        ? `RSI ${last.rsi != null ? last.rsi.toFixed(1) : "—"}`
        : `DIF ${last.dif != null ? last.dif.toFixed(3) : "—"}／DEA ${last.dea != null ? last.dea.toFixed(3) : "—"}／柱 ${last.hist != null ? `${last.hist >= 0 ? "+" : "−"}${Math.abs(last.hist).toFixed(3)}` : "—"}`;

  const toggleMa = (key: MaKey) =>
    setHiddenMas((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="kline-wrap">
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "8px 16px",
          alignItems: "center",
          marginBottom: 8,
        }}
      >
        <div className="seg" style={{ marginBottom: 0 }} role="group" aria-label="時間範圍">
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              className={range === r.key ? "on" : ""}
              onClick={() => setRange(r.key)}
            >
              {r.label}
            </button>
          ))}
        </div>
        <div className="seg" style={{ marginBottom: 0 }} role="group" aria-label="副圖指標">
          {INDICATORS.map((t) => (
            <button
              key={t.key}
              type="button"
              className={indicator === t.key ? "on" : ""}
              onClick={() => setIndicator(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
        {annoEnabled && (
          <div
            style={{ display: "flex", flexWrap: "wrap", gap: "2px 10px", alignItems: "center" }}
            role="group"
            aria-label="圖表開關"
          >
            {ANNO_TOGGLES.map((t) => {
              const off = annoOff.has(t.key);
              const count = annoCount(t.key);
              const color =
                t.key === "levels"
                  ? "var(--text)"
                  : ANNO_GROUP_COLOR[t.key as ChartAnnotationGroup];
              return (
                <button
                  key={t.key}
                  type="button"
                  aria-pressed={!off}
                  aria-label={`${t.label}${off ? "已隱藏，點擊顯示" : "顯示中，點擊隱藏"}`}
                  onClick={() => toggleAnno(t.key)}
                  style={{
                    border: "none",
                    background: "none",
                    padding: 0,
                    cursor: "pointer",
                    font: "inherit",
                    fontSize: 12.5,
                    color,
                    opacity: off ? 0.55 : 1,
                    textDecoration: off ? "line-through" : "none",
                  }}
                >
                  {t.label}
                  {count > 0 ? ` ${count}` : ""}
                </button>
              );
            })}
          </div>
        )}
      </div>
      {fibOverlay && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "8px 16px",
            alignItems: "center",
            marginBottom: 8,
          }}
        >
          <div className="seg" style={{ marginBottom: 0 }}>
            <button
              type="button"
              className={fibOn ? "on" : ""}
              aria-pressed={fibOn}
              aria-label={`黃金分割線${fibOn ? "顯示中，點擊隱藏" : "已隱藏，點擊顯示"}`}
              onClick={() => setFibOn((v) => !v)}
            >
              黃金分割線 {fibOn ? "顯示中" : "已隱藏"}
            </button>
          </div>
          <span style={{ fontSize: 13, color: DIM }}>波段</span>
          <div
            className="seg"
            style={{ marginBottom: 0 }}
            role="group"
            aria-label="黃金分割波段"
          >
            {FIB_WINDOWS.map((w) => (
              <button
                key={w}
                type="button"
                className={fibWindow === w ? "on" : ""}
                disabled={!fibOn}
                aria-pressed={fibWindow === w}
                onClick={() => setFibWindow(w)}
              >
                {w}日
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="legend" style={{ marginBottom: 6 }}>
        {MA_DEFS.map((def) => {
          const v = last[def.key];
          const off = hiddenMas.has(def.key);
          return (
            <button
              key={def.key}
              type="button"
              aria-pressed={!off}
              aria-label={`${def.label} 均線${off ? "已隱藏，點擊顯示" : "顯示中，點擊隱藏"}`}
              onClick={() => toggleMa(def.key)}
              style={{
                border: "none",
                background: "none",
                padding: 0,
                cursor: "pointer",
                font: "inherit",
                color: off ? DIM : def.color,
                opacity: off ? 0.55 : 1,
                textDecoration: off ? "line-through" : "none",
              }}
            >
              {def.label}
              {v != null ? ` ${fmtPrice(v)}` : " —"}
            </button>
          );
        })}
      </div>
      <div className="legend" style={{ marginBottom: 6 }}>
        {indicator === "KD" && kdJ ? (
          <span>
            KD：
            <span style={{ color: KD_K_COLOR, fontWeight: 700 }}>
              K {last.k != null ? last.k.toFixed(1) : "—"}
            </span>{" "}
            <span style={{ color: KD_D_COLOR, fontWeight: 700 }}>
              D {last.d != null ? last.d.toFixed(1) : "—"}
            </span>{" "}
            <span style={{ color: KD_J_COLOR, fontWeight: 700 }}>
              J {lastJ != null ? lastJ.toFixed(1) : "—"}
            </span>
            {kdRelation ? <span>・{kdRelation}</span> : null}
            <span style={{ color: DIM }}>
              （{last.date}・J＝3K−2D，可超出 0–100，副圖縱軸隨之擴展；區間文字只描述位置，不暗示買賣）
            </span>
          </span>
        ) : (
          <span>
            {indicator}：{indLatest}
          </span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`技術走勢圖：${first.date} 至 ${last.date}，最新收盤 ${fmtPrice(last.close)}，副圖 ${indicator}`}
      >
        {/* price grid */}
        {gridVals.map((v, i) => (
          <g key={i}>
            <line
              x1={PAD}
              x2={W - PAD}
              y1={yPrice(v)}
              y2={yPrice(v)}
              stroke={GRID}
              strokeWidth="1"
              strokeDasharray="3 4"
            />
            <text x={W - PAD} y={yPrice(v) - 3} fontSize="10" fill={DIM} textAnchor="end">
              {fmtPrice(v)}
            </text>
          </g>
        ))}
        {/* candles / close line */}
        {ohlc
          ? shown.map((b, i) => {
              const color = upDay(b) ? UP : DOWN;
              const o = b.open ?? b.close;
              const h = b.high ?? b.close;
              const l = b.low ?? b.close;
              const top = yPrice(Math.max(o, b.close));
              const bottom = yPrice(Math.min(o, b.close));
              return (
                <g key={b.date}>
                  <line x1={x(i)} x2={x(i)} y1={yPrice(h)} y2={yPrice(l)} stroke={color} strokeWidth="1" />
                  <rect
                    x={x(i) - bodyW / 2}
                    y={top}
                    width={bodyW}
                    height={Math.max(1, bottom - top)}
                    fill={color}
                  />
                </g>
              );
            })
          : null}
        {!ohlc && (
          <path d={line((b) => b.close, yPrice)} fill="none" stroke="var(--accent)" strokeWidth="1.6" />
        )}
        {MA_DEFS.filter((def) => !hiddenMas.has(def.key)).map((def) => (
          <path
            key={def.key}
            d={line((b) => b[def.key], yPrice)}
            fill="none"
            stroke={def.color}
            strokeWidth="1.1"
          />
        ))}
        {/* Fibonacci retracement levels with right-side price
            labels (descriptive only — no zone bands or strength
            labels between the lines) */}
        {showFib &&
          fib &&
          fib.levels.map((lv) => {
            const label = `${lv.ratio.toFixed(3)} ${fmtPrice(lv.price)}`;
            const pillW = label.length * 6.4 + 10;
            const pillY = Math.min(
              Math.max(yPrice(lv.price) - 7, priceTop + 1),
              priceTop + PRICE_H - 15,
            );
            return (
              <g key={`fib-${lv.ratio}`}>
                <line
                  x1={PAD}
                  x2={W - PAD}
                  y1={yPrice(lv.price)}
                  y2={yPrice(lv.price)}
                  stroke={lv.color}
                  strokeWidth={lv.ratio === 0 || lv.ratio === 0.5 || lv.ratio === 1 ? 1.2 : 1}
                  strokeDasharray={
                    lv.ratio === 0 || lv.ratio === 0.5 || lv.ratio === 1
                      ? undefined
                      : "6 4"
                  }
                  opacity="0.8"
                />
                <rect
                  x={W - PAD - pillW}
                  y={pillY}
                  width={pillW}
                  height={14}
                  rx={3}
                  fill="var(--surface)"
                  opacity="0.9"
                />
                <text
                  x={W - PAD - 5}
                  y={pillY + 10.5}
                  fontSize="10"
                  fontWeight="700"
                  fill={lv.color}
                  textAnchor="end"
                >
                  {label}
                </text>
                <title>{`黃金分割 ${lv.ratio.toFixed(3)}：${fmtPrice(lv.price)}（${fibWindow} 日波段）`}</title>
              </g>
            );
          })}
        {/* support / resistance dashed lines with price labels */}
        {showLevels &&
          levels &&
          (
            [
              { v: levels.resistance, label: "壓力", color: UP },
              { v: levels.support, label: "支撐", color: DOWN },
            ] as const
          ).map((lv) =>
            lv.v != null ? (
              <g key={lv.label}>
                <line
                  x1={PAD}
                  x2={W - PAD}
                  y1={yPrice(lv.v)}
                  y2={yPrice(lv.v)}
                  stroke={lv.color}
                  strokeWidth="1.2"
                  strokeDasharray="7 4"
                  opacity="0.85"
                />
                <rect
                  x={PAD + 2}
                  y={yPrice(lv.v) - 15}
                  width={`${lv.label} ${fmtPrice(lv.v)}`.length * 6.4 + 8}
                  height={13}
                  rx={3}
                  fill="var(--surface)"
                  opacity="0.88"
                />
                <text
                  x={PAD + 6}
                  y={yPrice(lv.v) - 4.5}
                  fontSize="10"
                  fontWeight="700"
                  fill={lv.color}
                >
                  {lv.label} {fmtPrice(lv.v)}
                </text>
              </g>
            ) : null,
          )}
        {/* divergence connectors between the two swing points */}
        {placedAnnos
          .filter(
            (p) =>
              p.a.group === "divergence" &&
              p.anchorIdx != null &&
              p.anchorIdx !== p.idx,
          )
          .map((p) => {
            const aBar = shown[p.anchorIdx as number];
            const bBar = shown[p.idx];
            if (!aBar || !bBar) return null;
            const pick = (b: TechBar) =>
              p.meta.side === "below"
                ? ohlc && b.low != null
                  ? b.low
                  : b.close
                : ohlc && b.high != null
                  ? b.high
                  : b.close;
            return (
              <line
                key={`conn-${p.a.kind}-${p.a.date}`}
                x1={x(p.anchorIdx as number)}
                x2={x(p.idx)}
                y1={yPrice(pick(aBar))}
                y2={yPrice(pick(bBar))}
                stroke={ANNO_GROUP_COLOR.divergence}
                strokeWidth="1.1"
                strokeDasharray="4 3"
                opacity="0.8"
              />
            );
          })}
        {/* annotation markers: divergence triangle at the swing
            point + a code pill beside the candle for every group */}
        {placedAnnos.map((p) => {
          const bar = shown[p.idx];
          if (!bar) return null;
          const color = ANNO_GROUP_COLOR[p.a.group];
          const cxRaw = x(p.idx);
          const loY = yPrice(ohlc && bar.low != null ? bar.low : bar.close);
          const hiY = yPrice(ohlc && bar.high != null ? bar.high : bar.close);
          return (
            <g key={`anno-${p.a.kind}-${p.a.date}`}>
              {p.a.group === "divergence" &&
                (p.meta.side === "below" ? (
                  <path
                    d={`M${cxRaw - 4.5},${loY + 9} L${cxRaw + 4.5},${loY + 9} L${cxRaw},${loY + 1.5} Z`}
                    fill={color}
                  />
                ) : (
                  <path
                    d={`M${cxRaw - 4.5},${hiY - 9} L${cxRaw + 4.5},${hiY - 9} L${cxRaw},${hiY - 1.5} Z`}
                    fill={color}
                  />
                ))}
              <rect
                x={p.pillX}
                y={p.pillY}
                width={p.pillW}
                height={PILL_H}
                rx={6.5}
                fill={color}
                opacity="0.92"
              />
              <text
                x={p.pillX + p.pillW / 2}
                y={p.pillY + 10}
                fontSize="9.5"
                fontWeight="700"
                fill="#fff"
                textAnchor="middle"
              >
                {p.meta.code}
              </text>
              <title>{`${p.meta.label}・${p.a.date}：${p.a.note}`}</title>
            </g>
          );
        })}
        {/* volume panel */}
        {hasVolume &&
          shown.map((b, i) =>
            b.volume != null ? (
              <rect
                key={`v-${b.date}`}
                x={x(i) - bodyW / 2}
                y={yVol(b.volume)}
                width={bodyW}
                height={Math.max(1, volTop + VOL_H - yVol(b.volume))}
                fill={upDay(b) ? "rgba(198,40,40,0.55)" : "rgba(30,125,50,0.55)"}
              />
            ) : null,
          )}
        {hasVolume && (
          <text x={W - PAD} y={volTop + 9} fontSize="10" fill={DIM} textAnchor="end">
            {fmtInt(Math.round(maxVol))}
          </text>
        )}
        {/* indicator panel frame */}
        <line x1={PAD} x2={W - PAD} y1={indTop} y2={indTop} stroke={GRID} strokeWidth="1" />
        {indicator === "KD" && (
          <>
            {[20, 80].map((g) => (
              <g key={g}>
                <line x1={PAD} x2={W - PAD} y1={yKd(g)} y2={yKd(g)} stroke={GRID} strokeWidth="1" strokeDasharray="3 4" />
                <text x={W - PAD} y={yKd(g) - 3} fontSize="10" fill={DIM} textAnchor="end">
                  {g}
                </text>
              </g>
            ))}
            {kdJ && kdMax > 100 && (
              <text x={W - PAD} y={indTop + 10} fontSize="10" fill={DIM} textAnchor="end">
                {Math.floor(kdMax)}
              </text>
            )}
            {kdJ && kdMin < 0 && (
              <text x={W - PAD} y={indTop + IND_H - 2} fontSize="10" fill={DIM} textAnchor="end">
                {Math.ceil(kdMin)}
              </text>
            )}
            <path d={line((b) => b.k, yKd)} fill="none" stroke={KD_K_COLOR} strokeWidth="1.2" />
            <path d={line((b) => b.d, yKd)} fill="none" stroke={KD_D_COLOR} strokeWidth="1.2" />
            {kdJ && (
              <path
                d={line(
                  (b) => (b.k != null && b.d != null ? 3 * b.k - 2 * b.d : null),
                  yKd,
                )}
                fill="none"
                stroke={KD_J_COLOR}
                strokeWidth="1.2"
              />
            )}
          </>
        )}
        {indicator === "RSI" && (
          <>
            {[30, 70].map((g) => (
              <g key={g}>
                <line x1={PAD} x2={W - PAD} y1={yPct(g)} y2={yPct(g)} stroke={GRID} strokeWidth="1" strokeDasharray="3 4" />
                <text x={W - PAD} y={yPct(g) - 3} fontSize="10" fill={DIM} textAnchor="end">
                  {g}
                </text>
              </g>
            ))}
            <path d={line((b) => b.rsi, yPct)} fill="none" stroke="#7e57c2" strokeWidth="1.3" />
          </>
        )}
        {indicator === "MACD" && (
          <>
            <line x1={PAD} x2={W - PAD} y1={yMacd(0)} y2={yMacd(0)} stroke={GRID} strokeWidth="1" />
            {shown.map((b, i) =>
              b.hist != null ? (
                <rect
                  key={`h-${b.date}`}
                  x={x(i) - bodyW / 2}
                  y={Math.min(yMacd(b.hist), yMacd(0))}
                  width={bodyW}
                  height={Math.max(1, Math.abs(yMacd(b.hist) - yMacd(0)))}
                  fill={b.hist >= 0 ? "rgba(198,40,40,0.55)" : "rgba(30,125,50,0.55)"}
                />
              ) : null,
            )}
            <path d={line((b) => b.dif, yMacd)} fill="none" stroke="#e8b13c" strokeWidth="1.2" />
            <path d={line((b) => b.dea, yMacd)} fill="none" stroke="#42a5f5" strokeWidth="1.2" />
            <text x={W - PAD} y={indTop + 10} fontSize="10" fill={DIM} textAnchor="end">
              {fmtPrice(macdAbs)}
            </text>
          </>
        )}
        {/* x axis — the first label is centered on the first bar
            and clamped inside the plot so it never clips at the
            left edge; the last label is end-anchored. */}
        <text
          x={Math.max(x(0), 48)}
          y={H - 5}
          fontSize="10"
          fill={DIM}
          textAnchor="middle"
        >
          {first.date}
        </text>
        {mid && midIdx > 0 && midIdx < n - 1 && (
          <text x={x(midIdx)} y={H - 5} fontSize="10" fill={DIM} textAnchor="middle">
            {mid.date}
          </text>
        )}
        <text x={W - PAD} y={H - 5} fontSize="10" fill={DIM} textAnchor="end">
          {last.date}
        </text>
      </svg>
      <div className="legend" style={{ marginTop: 2 }}>
        {hasVolume && <span>{volumeLabel}</span>}
        <span>
          區間高 {fmtPrice(Math.max(...shown.map((b) => (ohlc && b.high != null ? b.high : b.close))))}／低{" "}
          {fmtPrice(Math.min(...shown.map((b) => (ohlc && b.low != null ? b.low : b.close))))}
        </span>
        <span>共 {n} 個交易日</span>
      </div>
      {fibOverlay && (
        <p
          style={{
            fontSize: 12,
            color: DIM,
            margin: "6px 0 0",
            lineHeight: 1.6,
          }}
        >
          {!fibOn
            ? "黃金分割線已隱藏，用上方開關顯示；波段可切換 60／120／240 日。"
            : fib == null
              ? `黃金分割線未繪製：目前日線僅 ${bars.length} 個交易日（至 ${last.date}），不足 ${fibWindow} 日波段，不以較短區間冒充；可切換較短波段。`
              : `黃金分割回撤（${fibWindow} 日波段，描述層）：錨點取最近 ${fibWindow} 個交易日（${fib.from} 至 ${fib.to}）的區間最高 ${fmtPrice(fib.high)}（${fib.highDate}）與區間最低 ${fmtPrice(fib.low)}（${fib.lowDate}），0.000 在最高、1.000 在最低，不分高低出現先後；價位＝最高 − 比例×（最高−最低）。${
                  ohlc
                    ? "錨點用盤中最高／最低價（個別缺高低值的那根以收盤計）。"
                    : "這檔沒有逐日 OHLC 來源（上櫃，或上市來源暫缺），錨點改用收盤價的最高／最低，不補造盤中高低。"
                }錨點含最新一根 K，盤中若創區間新高或新低，七條線會即時重算（repaint），收盤後固定。${fibCloseNote ?? ""}。只標價位位置，不作強弱勢判斷、不給買賣建議。`}
        </p>
      )}
      {annoEnabled && (
        <div style={{ marginTop: 8 }}>
          <p style={{ fontSize: 12, color: DIM, margin: "0 0 4px", lineHeight: 1.6 }}>
            圖例：紅／綠色水平虛線＝最近壓力／支撐（左側附價位）；紫色代號＝K
            線型態與量價、橘色代號＝背離（三角箭頭標在第二波段點，虛線連接兩個波段點）、藍綠色代號＝支撐壓力突破與波動提醒；代號標在發生那根
            K
            線的上方或下方，同根同側最多疊三個，其餘見下方清單。只顯示每日掃描已算出的事實，不新增判斷、不給買賣建議；切換時間範圍時只顯示區間內的。
          </p>
          {showLevels && levels && (
            <div className="legend" style={{ marginBottom: 4 }}>
              {levels.resistance != null && (
                <span>
                  <span style={{ color: UP, fontWeight: 700 }}>┄ 壓力</span>{" "}
                  {fmtPrice(levels.resistance)}
                </span>
              )}
              {levels.support != null && (
                <span>
                  <span style={{ color: DOWN, fontWeight: 700 }}>┄ 支撐</span>{" "}
                  {fmtPrice(levels.support)}
                </span>
              )}
            </div>
          )}
          {visibleAnnos.length > 0 ? (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, fontSize: 12.5, lineHeight: 1.65 }}>
              {[...visibleAnnos]
                .sort((a, b) => b.date.localeCompare(a.date))
                .map((a) => {
                  const meta = ANNO_META[a.kind] ?? {
                    code: a.kind,
                    label: a.kind,
                    side: "above" as const,
                  };
                  return (
                    <li key={`leg-${a.kind}-${a.date}`}>
                      <span
                        style={{
                          display: "inline-block",
                          minWidth: 52,
                          textAlign: "center",
                          borderRadius: 7,
                          padding: "0 5px",
                          marginRight: 6,
                          fontSize: 11,
                          fontWeight: 700,
                          color: "#fff",
                          background: ANNO_GROUP_COLOR[a.group],
                        }}
                      >
                        {meta.code}
                      </span>
                      <b>{meta.label}</b>
                      <span className="num" style={{ color: DIM }}>
                        {" "}
                        {fmtMd(a.date)}
                      </span>
                      <span style={{ color: DIM }}>：{a.note}</span>
                    </li>
                  );
                })}
            </ul>
          ) : (
            <p style={{ fontSize: 12.5, color: DIM, margin: 0 }}>
              目前顯示區間內沒有開啟中的標注（掃描基準日較舊或已用上方開關關閉）。
            </p>
          )}
        </div>
      )}
    </div>
  );
}
