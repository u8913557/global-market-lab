// strategy-shared/charts — P3 自 strategy-shared.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useMemo } from "react";
import { fmtInt, fmtPct, fmtPrice } from "../shared";
import { fmtWan } from "./catalog";
import type { Backtest } from "./catalog";

// ---------------------------------------------------------------------------
// Charts
// ---------------------------------------------------------------------------

export const NAVY = "var(--accent)";
export const GOLD = "#e8b13c";
export const ACCENT = "#1565c0";
export const GREY = "var(--grey-2)";
export const GRID = "var(--line-soft)";
export const DIM = "var(--dim)";
export const UP = "#c62828";
export const DOWN = "#1e7d32";

export function linePath(
  values: Array<number | null>,
  x: (i: number) => number,
  y: (v: number) => number,
): string {
  let d = "";
  let started = false;
  values.forEach((v, i) => {
    if (v == null || !Number.isFinite(v)) {
      started = false;
      return;
    }
    d += `${started ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
    started = true;
  });
  return d.trim();
}

export const OVERLAY_COLORS: Record<string, string> = {
  fast: GOLD,
  slow: ACCENT,
  upper: GREY,
  mid: ACCENT,
  lower: GREY,
  dif: NAVY,
  dea: GOLD,
  rsi: NAVY,
  gpProb: NAVY,
};

/** Price + overlay lines + entry/exit markers. Takes only the four
 *  series it draws so non-backtest surfaces （轉折通道即時追蹤： index
 *  close, channel bounds/S, switch markers) reuse the same chart;
 *  legend labels default to the backtest wording. */
export function PriceChart({
  result,
  closeLabel = "收盤價",
  entryLabel = "進場（次日開盤執行）",
  exitLabel = "出場（次日開盤執行）",
}: {
  result: Pick<Backtest, "dates" | "closes" | "overlays" | "trades">;
  closeLabel?: string;
  entryLabel?: string;
  exitLabel?: string;
}) {
  const W = 720;
  const H = 264;
  const PAD = 6;
  const n = result.dates.length;
  // Memoized so the min/max memo below (which depends on it)
  // only recomputes when the backtest result actually changes,
  // not on every render's fresh filter array.
  const priceOverlays = useMemo(
    () => result.overlays.filter((o) => o.panel === "price"),
    [result],
  );
  const { min, max } = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    const scan = (v: number | null) => {
      if (v != null && Number.isFinite(v)) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    };
    result.closes.forEach(scan);
    priceOverlays.forEach((o) => o.values.forEach(scan));
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      lo = 0;
      hi = 1;
    }
    if (hi <= lo) hi = lo + 1;
    const pad = (hi - lo) * 0.07;
    return { min: lo - pad, max: hi + pad };
  }, [result, priceOverlays]);

  if (n === 0) return null;
  const x = (i: number) => PAD + ((W - PAD * 2) / Math.max(1, n - 1)) * i;
  const y = (v: number) => 10 + (1 - (v - min) / (max - min)) * (H - 44);
  const gridVals = [max - (max - min) * 0.05, (min + max) / 2, min + (max - min) * 0.05];
  const first = result.dates[0] ?? "";
  const last = result.dates[n - 1] ?? "";

  return (
    <div className="kline-wrap">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`價格走勢圖：${first} 至 ${last}，含指標線與進出場標記`}
      >
        {gridVals.map((v, i) => (
          <g key={i}>
            <line x1={PAD} x2={W - PAD} y1={y(v)} y2={y(v)} stroke={GRID} strokeWidth="1" strokeDasharray="3 4" />
            <text x={W - PAD} y={y(v) - 3} fontSize="10" fill={DIM} textAnchor="end">
              {fmtPrice(v)}
            </text>
          </g>
        ))}
        <path d={linePath(result.closes, x, y)} fill="none" stroke={NAVY} strokeWidth="1.5" />
        {priceOverlays.map((o) => (
          <path
            key={o.key}
            d={linePath(o.values, x, y)}
            fill="none"
            stroke={OVERLAY_COLORS[o.key] ?? GREY}
            strokeWidth="1.1"
            strokeDasharray={o.key === "upper" || o.key === "lower" ? "4 3" : undefined}
          />
        ))}
        {result.trades.map((t, i) => (
          <g key={`e-${i}`}>
            <path
              d={`M${x(t.entryIndex) - 5},${y(t.entryPrice) + 13} L${x(t.entryIndex) + 5},${y(t.entryPrice) + 13} L${x(t.entryIndex)},${y(t.entryPrice) + 4} Z`}
              fill={UP}
            />
            {t.exitIndex != null && t.exitPrice != null && (
              <path
                d={`M${x(t.exitIndex) - 5},${y(t.exitPrice) - 13} L${x(t.exitIndex) + 5},${y(t.exitPrice) - 13} L${x(t.exitIndex)},${y(t.exitPrice) - 4} Z`}
                fill={DOWN}
              />
            )}
          </g>
        ))}
        <text x={PAD} y={H - 6} fontSize="10" fill={DIM}>
          {first}
        </text>
        <text x={W - PAD} y={H - 6} fontSize="10" fill={DIM} textAnchor="end">
          {last}
        </text>
      </svg>
      <div className="legend" style={{ marginTop: 2 }}>
        <span>
          <span style={{ color: NAVY }}>——</span> {closeLabel}
        </span>
        {priceOverlays.map((o) => (
          <span key={o.key}>
            <span style={{ color: OVERLAY_COLORS[o.key] ?? GREY }}>——</span> {o.label}
          </span>
        ))}
        <span>
          <span style={{ color: UP }}>▲</span> {entryLabel}
        </span>
        <span>
          <span style={{ color: DOWN }}>▼</span> {exitLabel}
        </span>
      </div>
    </div>
  );
}

export function OscChart({ result }: { result: Backtest }) {
  // Memoized (keyed on result) so the min/max memo below only
  // recomputes when the backtest result actually changes, not
  // on every render's fresh filter array.
  const oscOverlays = useMemo(
    () => result.overlays.filter((o) => o.panel === "osc"),
    [result],
  );
  const isRsi = result.strategy === "rsi";
  // RSI and the gp_model probability both live on a fixed 0-100
  // scale with entry/exit threshold guides.
  const isPctScale = isRsi || result.strategy === "gp_model";
  const W = 720;
  const H = 150;
  const PAD = 6;
  const n = result.dates.length;
  const { min, max } = useMemo(() => {
    if (isPctScale) return { min: 0, max: 100 };
    let lo = Infinity;
    let hi = -Infinity;
    oscOverlays.forEach((o) =>
      o.values.forEach((v) => {
        if (v != null && Number.isFinite(v)) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }),
    );
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      lo = -1;
      hi = 1;
    }
    if (hi <= lo) hi = lo + 1;
    const pad = (hi - lo) * 0.1;
    return { min: lo - pad, max: hi + pad };
  }, [oscOverlays, isPctScale]);

  if (n === 0 || oscOverlays.length === 0) return null;
  const x = (i: number) => PAD + ((W - PAD * 2) / Math.max(1, n - 1)) * i;
  const y = (v: number) => 8 + (1 - (v - min) / (max - min)) * (H - 30);
  const entryLevel = result.paramsUsed.find(
    (p) => p.key === "rsiEntry" || p.key === "gpEntry",
  )?.value;
  const exitLevel = result.paramsUsed.find(
    (p) => p.key === "rsiExit" || p.key === "gpExit",
  )?.value;
  const guides: Array<{ v: number; label: string }> = isPctScale
    ? [
        ...(exitLevel != null ? [{ v: exitLevel, label: `出場 ${exitLevel}` }] : []),
        ...(entryLevel != null ? [{ v: entryLevel, label: `進場 ${entryLevel}` }] : []),
      ]
    : [{ v: 0, label: "0" }];

  return (
    <div className="kline-wrap" style={{ marginTop: 10 }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`指標圖：${oscOverlays.map((o) => o.label).join("、")}`}
      >
        {guides.map((g) => (
          <g key={g.label}>
            <line x1={PAD} x2={W - PAD} y1={y(g.v)} y2={y(g.v)} stroke={GRID} strokeWidth="1" strokeDasharray="3 4" />
            <text x={W - PAD} y={y(g.v) - 3} fontSize="10" fill={DIM} textAnchor="end">
              {g.label}
            </text>
          </g>
        ))}
        {oscOverlays.map((o) => (
          <path
            key={o.key}
            d={linePath(o.values, x, y)}
            fill="none"
            stroke={OVERLAY_COLORS[o.key] ?? NAVY}
            strokeWidth="1.2"
          />
        ))}
        <text x={PAD} y={H - 4} fontSize="10" fill={DIM}>
          {result.dates[0] ?? ""}
        </text>
        <text x={W - PAD} y={H - 4} fontSize="10" fill={DIM} textAnchor="end">
          {result.dates[n - 1] ?? ""}
        </text>
      </svg>
      <div className="legend" style={{ marginTop: 2 }}>
        {oscOverlays.map((o) => (
          <span key={o.key}>
            <span style={{ color: OVERLAY_COLORS[o.key] ?? NAVY }}>——</span> {o.label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function EquityChart({ result }: { result: Backtest }) {
  const W = 720;
  const H = 220;
  const PAD = 6;
  const n = result.dates.length;
  const { min, max } = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    const scan = (v: number) => {
      if (Number.isFinite(v)) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    };
    result.equity.forEach(scan);
    result.benchmarkEquity.forEach(scan);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      lo = 0;
      hi = 1;
    }
    if (hi <= lo) hi = lo + 1;
    const pad = (hi - lo) * 0.07;
    return { min: lo - pad, max: hi + pad };
  }, [result]);

  if (n === 0) return null;
  const x = (i: number) => PAD + ((W - PAD * 2) / Math.max(1, n - 1)) * i;
  const y = (v: number) => 10 + (1 - (v - min) / (max - min)) * (H - 40);
  const gridVals = [max - (max - min) * 0.05, (min + max) / 2, min + (max - min) * 0.05];

  return (
    <div className="kline-wrap">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`權益曲線：策略期末 ${fmtInt(result.stats?.endValue ?? 0)} 元，買進持有期末 ${fmtInt(result.benchmarkStats?.endValue ?? 0)} 元`}
      >
        {gridVals.map((v, i) => (
          <g key={i}>
            <line x1={PAD} x2={W - PAD} y1={y(v)} y2={y(v)} stroke={GRID} strokeWidth="1" strokeDasharray="3 4" />
            <text x={W - PAD} y={y(v) - 3} fontSize="10" fill={DIM} textAnchor="end">
              {fmtWan(v)}
            </text>
          </g>
        ))}
        <path d={linePath(result.benchmarkEquity, x, y)} fill="none" stroke={GREY} strokeWidth="1.3" />
        <path d={linePath(result.equity, x, y)} fill="none" stroke={NAVY} strokeWidth="1.7" />
        <text x={PAD} y={H - 6} fontSize="10" fill={DIM}>
          {result.dates[0] ?? ""}
        </text>
        <text x={W - PAD} y={H - 6} fontSize="10" fill={DIM} textAnchor="end">
          {result.dates[n - 1] ?? ""}
        </text>
      </svg>
      <div className="legend" style={{ marginTop: 2 }}>
        <span>
          <span style={{ color: NAVY }}>——</span> 策略權益
        </span>
        <span>
          <span style={{ color: GREY }}>——</span> 買進持有權益（基準）
        </span>
      </div>
    </div>
  );
}

export function DrawdownChart({ result }: { result: Backtest }) {
  const W = 720;
  const H = 190;
  const PAD = 6;
  const n = result.dates.length;
  const min = useMemo(() => {
    let lo = 0;
    result.drawdown.forEach((v) => {
      if (Number.isFinite(v) && v < lo) lo = v;
    });
    return lo === 0 ? -1 : lo * 1.08;
  }, [result]);

  if (n === 0 || result.drawdown.length === 0) return null;
  const x = (i: number) => PAD + ((W - PAD * 2) / Math.max(1, n - 1)) * i;
  const y = (v: number) => 10 + (1 - (v - min) / (0 - min)) * (H - 40);
  const line = linePath(result.drawdown, x, y);
  const area = `${line} L${x(n - 1).toFixed(1)},${y(0).toFixed(1)} L${x(0).toFixed(1)},${y(0).toFixed(1)} Z`;
  const gridVals = [0, min / 2, min / 1.08];

  return (
    <div className="kline-wrap">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`回撤曲線：最大回撤 ${fmtPct(result.drawdownSummary?.maxDrawdownPct ?? null)}，時間水下比例 ${result.drawdownSummary?.underwaterPct ?? 0}%`}
      >
        {gridVals.map((v, i) => (
          <g key={i}>
            <line x1={PAD} x2={W - PAD} y1={y(v)} y2={y(v)} stroke={GRID} strokeWidth="1" strokeDasharray="3 4" />
            <text x={W - PAD} y={y(v) - 3} fontSize="10" fill={DIM} textAnchor="end">
              {fmtPct(v)}
            </text>
          </g>
        ))}
        <path d={area} fill="rgba(198, 40, 40, 0.13)" stroke="none" />
        <path d={line} fill="none" stroke={UP} strokeWidth="1.4" />
        <text x={PAD} y={H - 6} fontSize="10" fill={DIM}>
          {result.dates[0] ?? ""}
        </text>
        <text x={W - PAD} y={H - 6} fontSize="10" fill={DIM} textAnchor="end">
          {result.dates[n - 1] ?? ""}
        </text>
      </svg>
      <div className="legend" style={{ marginTop: 2 }}>
        <span>
          <span style={{ color: UP }}>——</span> 回撤（距當時前高 %）
        </span>
      </div>
    </div>
  );
}
