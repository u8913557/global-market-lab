import { useMemo, useState } from "react";
import { fmtInt, fmtPrice } from "./shared";

// Broker-style technical chart shared by the Today page's 大盤走勢
// (TAIEX) and the focus page's 個股走勢: candlesticks (or a close
// line where the source has no OHLC), MA5/10/20/60 overlays with
// toggleable legend chips showing the latest values, a volume panel,
// and one switchable KD / MACD / RSI sub-panel. All series arrive
// precomputed from the server (full history), so slicing a display
// range here never loses moving-average / indicator warmup.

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

export function TechChart({
  bars,
  ohlc,
  volumeLabel,
  defaultRange = "3M",
}: {
  bars: TechBar[];
  ohlc: boolean;
  /** Volume panel caption, e.g. "成交量（張）" or "成交金額（億元）". */
  volumeLabel: string;
  defaultRange?: RangeKey;
}) {
  const [range, setRange] = useState<RangeKey>(defaultRange);
  const [indicator, setIndicator] = useState<IndicatorKey>("MACD");
  const [hiddenMas, setHiddenMas] = useState<ReadonlySet<MaKey>>(new Set());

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

  const { pMin, pMax, maxVol, macdAbs } = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    let mv = 0;
    let ma = 0;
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
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      lo = 0;
      hi = 1;
    }
    if (hi <= lo) hi = lo + 1;
    const pad = (hi - lo) * 0.06;
    return { pMin: lo - pad, pMax: hi + pad, maxVol: mv, macdAbs: Math.max(ma, 1e-9) };
  }, [shown, ohlc, hiddenMas]);

  if (shown.length === 0 || !last || !first) return null;

  const n = shown.length;
  const step = (W - PAD * 2) / n;
  const x = (i: number) => PAD + step * (i + 0.5);
  const bodyW = Math.max(1, Math.min(9, step * 0.62));
  const yPrice = (v: number) =>
    priceTop + (1 - (v - pMin) / (pMax - pMin)) * (PRICE_H - 10);
  const yVol = (v: number) => volTop + VOL_H - (v / (maxVol || 1)) * (VOL_H - 6);
  const yPct = (v: number) => indTop + (1 - v / 100) * IND_H;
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

  const gridVals = [
    pMax - (pMax - pMin) * 0.05,
    (pMin + pMax) / 2,
    pMin + (pMax - pMin) * 0.05,
  ];
  const midIdx = Math.floor((n - 1) / 2);
  const mid = shown[midIdx];

  const indLatest =
    indicator === "KD"
      ? `K ${last.k != null ? last.k.toFixed(1) : "—"}／D ${last.d != null ? last.d.toFixed(1) : "—"}`
      : indicator === "RSI"
        ? `RSI ${last.rsi != null ? last.rsi.toFixed(1) : "—"}`
        : `DIF ${last.dif != null ? fmtPrice(last.dif) : "—"}／DEA ${last.dea != null ? fmtPrice(last.dea) : "—"}／柱 ${last.hist != null ? `${last.hist >= 0 ? "+" : "−"}${fmtPrice(Math.abs(last.hist))}` : "—"}`;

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
      </div>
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
        <span>
          {indicator}：{indLatest}
        </span>
        {hasVolume && <span>{volumeLabel}</span>}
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
                <line x1={PAD} x2={W - PAD} y1={yPct(g)} y2={yPct(g)} stroke={GRID} strokeWidth="1" strokeDasharray="3 4" />
                <text x={W - PAD} y={yPct(g) - 3} fontSize="10" fill={DIM} textAnchor="end">
                  {g}
                </text>
              </g>
            ))}
            <path d={line((b) => b.k, yPct)} fill="none" stroke="#e8b13c" strokeWidth="1.2" />
            <path d={line((b) => b.d, yPct)} fill="none" stroke="#ab47bc" strokeWidth="1.2" />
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
        {/* x axis */}
        <text x={PAD} y={H - 5} fontSize="10" fill={DIM}>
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
        <span>
          區間高 {fmtPrice(Math.max(...shown.map((b) => (ohlc && b.high != null ? b.high : b.close))))}／低{" "}
          {fmtPrice(Math.min(...shown.map((b) => (ohlc && b.low != null ? b.low : b.close))))}
        </span>
        <span>共 {n} 個交易日</span>
      </div>
    </div>
  );
}
