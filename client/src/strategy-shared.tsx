// Shared strategy-page building blocks: the template library, the
// parameter fields, the shared parameter row / real-mode switch /
// reward-weights row / result cards used by all four strategy tools
// (single backtest, grid search, walk-forward, comparison), the
// charts, and the trading-rules card. Split out of strategy.tsx so
// each tool lives in its own module and imports these once.
import { useMemo, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiRequest, type ApiResponse } from "./api";
import { WATCHLIST } from "./data";
import { fmtInt, fmtPct, fmtPrice } from "./shared";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

export const FIELDS = actionFields<typeof Actions>();

export type Backtest = ApiResponse<typeof api, "runStrategyBacktest">;
export type RunArgs = ApiRequest<typeof api, "runStrategyBacktest">;
export type RobResult = ApiResponse<typeof api, "runRobustnessCheck">;
export type RobArgs = ApiRequest<typeof api, "runRobustnessCheck">;
export type Stats = NonNullable<Backtest["stats"]>;
export type StrategyKey = RunArgs["strategy"];
export type RangeKey = "1y" | "3y" | "5y" | "all" | "custom";

export const STRATEGIES: Array<{
  key: StrategyKey;
  label: string;
  desc: string;
  group: string;
}> = [
  {
    key: "ma_cross",
    label: "雙均線交叉",
    desc: "快速 SMA 上穿慢速 SMA 進場、下穿出場",
    group: "趨勢類",
  },
  {
    key: "macd",
    label: "MACD 趨勢",
    desc: "MACD 線上穿訊號線進場、下穿出場",
    group: "趨勢類",
  },
  {
    key: "momentum",
    label: "動能",
    desc: "N 日報酬率由負轉正進場、由正轉負出場",
    group: "趨勢類",
  },
  {
    key: "gp_model",
    label: "方法一・大盤預測模型技術子模型（交易版）",
    desc: "與成績頁方法一是同一個模型的交易化版本：把技術子模型逐日回放成買賣規則——上漲機率（近 100 日上漲比例＋5 日動能＋月線乖離）≥ 進場門檻持有、≤ 出場門檻空手，中間維持原狀態。只含可回放的技術面部分；完整模型的籌碼／融資／選擇權／夜盤／國際訊號沒有歷史日序列，不在回測內（與成績頁方法一回測同一界線）。套用到個股時，是用該股自己的價格序列算同一個模型，不是大盤訊號。模擬交易頁另有 gp_model 策略帳本，用同一個技術子模型訊號即時操作。",
    group: "趨勢類",
  },
  {
    key: "rsi",
    label: "RSI 超買超賣",
    desc: "RSI 下穿進場門檻買進、上穿出場門檻賣出",
    group: "震盪類",
  },
  {
    key: "bbands",
    label: "布林帶均值回歸",
    desc: "收盤價下穿下軌進場、上穿上軌出場",
    group: "震盪類",
  },
  {
    key: "mean_rev",
    label: "均值回歸",
    desc: "收盤價低於 N 日均線 X% 進場、回到均線出場",
    group: "震盪類",
  },
  {
    key: "dca",
    label: "定期定額",
    desc: "每月（或每週）第一個交易日固定金額買進、持有不賣出；以零股整數股數買進（金額除以股價向下取整，餘額留現金）",
    group: "資產配置類",
  },
  {
    key: "rotation",
    label: "ETF 輪動",
    desc: "每月底評比成分 ETF 過去 N 日報酬率，持有最強的一檔，下個月底再換股",
    group: "資產配置類",
  },
  {
    key: "rebalance",
    label: "再平衡",
    desc: "固定權重組合，每月或每季把各標的調回目標權重",
    group: "資產配置類",
  },
  {
    key: "dividend",
    label: "股息再投入",
    desc: "買進持有＋配息再投入；配息只用行事曆既有的除息紀錄，覆蓋範圍如實標示",
    group: "資產配置類",
  },
  {
    key: "buyhold",
    label: "買進持有",
    desc: "期初買進持有到期末（同時是所有策略的對照基準）",
    group: "基準類",
  },
];

export const STRATEGY_GROUPS = ["趨勢類", "震盪類", "資產配置類", "基準類"];

/** Signal strategies accept the stop-loss / take-profit overlay. */
export const SIGNAL_STRATEGY_KEYS = new Set<StrategyKey>([
  "ma_cross",
  "rsi",
  "macd",
  "bbands",
  "momentum",
  "mean_rev",
  "gp_model",
]);

/** Portfolio strategies run over a basket, not a single symbol. */
export const MULTI_STRATEGY_KEYS = new Set<StrategyKey>(["rotation", "rebalance"]);

export const STOP_FIELDS: Array<{ key: string; label: string; step?: string }> = [
  { key: "stopLossPct", label: "停損幅度（%）", step: "0.5" },
  { key: "takeProfitPct", label: "停利幅度（%）", step: "0.5" },
];

export const PARAM_FIELDS: Record<
  StrategyKey,
  Array<{ key: string; label: string; step?: string }>
> = {
  ma_cross: [
    { key: "fastPeriod", label: "快速均線期間（SMA）" },
    { key: "slowPeriod", label: "慢速均線期間（SMA）" },
  ],
  rsi: [
    { key: "rsiPeriod", label: "RSI 期間" },
    { key: "rsiEntry", label: "進場門檻（RSI 下穿）" },
    { key: "rsiExit", label: "出場門檻（RSI 上穿）" },
  ],
  macd: [
    { key: "macdFast", label: "快線期間（EMA）" },
    { key: "macdSlow", label: "慢線期間（EMA）" },
    { key: "macdSignal", label: "訊號線期間" },
  ],
  bbands: [
    { key: "bbPeriod", label: "布林帶期間" },
    { key: "bbMult", label: "標準差倍數", step: "0.1" },
  ],
  buyhold: [],
  dca: [{ key: "dcaAmount", label: "每次買進金額（元）" }],
  momentum: [{ key: "momentumPeriod", label: "動能回看期間（日）" }],
  mean_rev: [
    { key: "mrPeriod", label: "均線期間（SMA）" },
    { key: "mrThreshold", label: "進場偏離門檻（%）", step: "0.5" },
  ],
  rotation: [{ key: "rotationPeriod", label: "輪動回看期間（日）" }],
  rebalance: [],
  dividend: [],
  gp_model: [
    { key: "gpEntry", label: "進場門檻（上漲機率 ≥）" },
    { key: "gpExit", label: "出場門檻（上漲機率 ≤）" },
  ],
};

/** Param fields for a strategy plus the stop overlay's fields when
 *  the overlay is enabled (grid / walk-forward sweep lists). */
export function paramFieldsFor(
  strategy: StrategyKey,
  stopEnabled: boolean,
): Array<{ key: string; label: string; step?: string }> {
  const base = PARAM_FIELDS[strategy];
  return stopEnabled && SIGNAL_STRATEGY_KEYS.has(strategy)
    ? [...base, ...STOP_FIELDS]
    : base;
}

export const DEFAULT_PARAMS: Record<string, string> = {
  fastPeriod: "10",
  slowPeriod: "50",
  rsiPeriod: "14",
  rsiEntry: "30",
  rsiExit: "70",
  macdFast: "12",
  macdSlow: "26",
  macdSignal: "9",
  bbPeriod: "20",
  bbMult: "2",
  dcaAmount: "10000",
  momentumPeriod: "20",
  mrPeriod: "20",
  mrThreshold: "5",
  stopLossPct: "8",
  takeProfitPct: "15",
  rotationPeriod: "60",
  gpEntry: "55",
  gpExit: "45",
};

export const DEFAULT_BASKET = ["0050", "0056", "00878", "00919", "006208"];

export type WeightRow = { symbol: string; pct: string };

export const DEFAULT_WEIGHTS: WeightRow[] = [
  { symbol: "0050", pct: "60" },
  { symbol: "00679B", pct: "40" },
];

/** Grouped strategy <select> used by every tab. When the page-level
 *  範本 filter locks a tab to one template, `disabled` freezes this
 *  select on that template. */
export function StrategySelect({
  value,
  onChange,
  label,
  disabled,
}: {
  value: StrategyKey;
  onChange: (v: StrategyKey) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <select
      className="strat-select"
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as StrategyKey)}
      aria-label={label}
    >
      {STRATEGY_GROUPS.map((g) => (
        <optgroup key={g} label={g}>
          {STRATEGIES.filter((s) => s.group === g).map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

/** Basket multi-select (rotation members) over the 21 watchlist. */
export function BasketPicker({
  selected,
  onToggle,
  label,
}: {
  selected: string[];
  onToggle: (code: string) => void;
  label: string;
}) {
  return (
    <div className="focus-grid" role="group" aria-label={label}>
      {WATCHLIST.map((s) => {
        const on = selected.includes(s.code);
        return (
          <button
            key={s.code}
            type="button"
            className={`focus-chip${on ? " on" : ""}`}
            aria-pressed={on}
            onClick={() => onToggle(s.code)}
          >
            <div className="fc-name">{s.name}</div>
            <div className="fc-code">{s.code}</div>
          </button>
        );
      })}
    </div>
  );
}

/** Fixed-weight editor (rebalance): 2–5 rows of symbol + weight %. */
export function WeightsEditor({
  weights,
  onChange,
  labelPrefix,
}: {
  weights: WeightRow[];
  onChange: (w: WeightRow[]) => void;
  labelPrefix: string;
}) {
  const total = weights.reduce((s, w) => s + (Number(w.pct) || 0), 0);
  const setRow = (i: number, patch: Partial<WeightRow>) =>
    onChange(weights.map((w, j) => (j === i ? { ...w, ...patch } : w)));
  return (
    <div>
      {weights.map((w, i) => (
        <div
          key={i}
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
            alignItems: "flex-end",
            marginBottom: 6,
          }}
        >
          <label className="strat-field">
            <span>標的 {i + 1}</span>
            <select
              className="strat-select"
              value={w.symbol}
              onChange={(e) => setRow(i, { symbol: e.target.value })}
              aria-label={`${labelPrefix}標的 ${i + 1}`}
            >
              {WATCHLIST.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.code} {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="strat-field">
            <span>權重（%）</span>
            <input
              type="number"
              min={1}
              max={99}
              value={w.pct}
              onChange={(e) => setRow(i, { pct: e.target.value })}
              aria-label={`${labelPrefix}權重 ${i + 1}`}
              style={{ width: 96 }}
            />
          </label>
          {weights.length > 2 && (
            <button
              type="button"
              className="date-chip"
              onClick={() => onChange(weights.filter((_, j) => j !== i))}
              aria-label={`移除標的 ${i + 1}`}
            >
              移除
            </button>
          )}
        </div>
      ))}
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        {weights.length < 5 && (
          <button
            type="button"
            className="date-chip"
            onClick={() => {
              const unused = WATCHLIST.find(
                (s) => !weights.some((w) => w.symbol === s.code),
              );
              onChange([
                ...weights,
                { symbol: unused?.code ?? "0050", pct: "20" },
              ]);
            }}
          >
            ＋ 新增標的
          </button>
        )}
        <span
          style={{
            fontSize: 12.5,
            color: total === 100 ? "var(--dim)" : "var(--up)",
          }}
        >
          權重合計 {total}%{total === 100 ? "" : "（需等於 100%，伺服器會依比例正規化）"}
        </span>
      </div>
    </div>
  );
}

export const OTC_CODES = new Set(["00679B", "00687B", "00937B"]);

export function isoOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function yearsAgoIso(years: number): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years);
  return isoOf(d);
}

export function rangeNote(symbol: string): string {
  if (symbol === "t00")
    return "歷史資料：加權指數 1999 年起完整日線（證交所 MI_5MINS_HIST）";
  if (OTC_CODES.has(symbol))
    return "歷史資料：櫃買個股近 66 個交易日（櫃買中心每日收盤行情）";
  return "歷史資料：上市個股近 7 個月（證交所 STOCK_DAY）";
}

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

export function PriceChart({ result }: { result: Backtest }) {
  const W = 720;
  const H = 264;
  const PAD = 6;
  const n = result.dates.length;
  const priceOverlays = result.overlays.filter((o) => o.panel === "price");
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
          <span style={{ color: NAVY }}>——</span> 收盤價
        </span>
        {priceOverlays.map((o) => (
          <span key={o.key}>
            <span style={{ color: OVERLAY_COLORS[o.key] ?? GREY }}>——</span> {o.label}
          </span>
        ))}
        <span>
          <span style={{ color: UP }}>▲</span> 進場（次日開盤執行）
        </span>
        <span>
          <span style={{ color: DOWN }}>▼</span> 出場（次日開盤執行）
        </span>
      </div>
    </div>
  );
}

export function OscChart({ result }: { result: Backtest }) {
  const oscOverlays = result.overlays.filter((o) => o.panel === "osc");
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

export function fmtWan(v: number): string {
  return `${(v / 10000).toLocaleString("en-US", { maximumFractionDigits: 0 })} 萬`;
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

// ---------------------------------------------------------------------------
// Stats + trades
// ---------------------------------------------------------------------------

export function ratio(v: number | null): string {
  return v == null ? "—" : v.toFixed(2);
}

export function rate(v: number | null): string {
  return v == null ? "—" : `${v.toFixed(1)}%`;
}

export function StatsTable({ stats, bench }: { stats: Stats; bench: Stats }) {
  const rows: Array<{
    label: string;
    a: string;
    b: string;
    cls?: (s: Stats) => string;
  }> = [
    { label: "起始日期", a: stats.startDate, b: bench.startDate },
    { label: "結束日期", a: stats.endDate, b: bench.endDate },
    {
      label: "期間",
      a: `${stats.periodDays} 天（${stats.tradingDays} 個交易日）`,
      b: `${bench.periodDays} 天（${bench.tradingDays} 個交易日）`,
    },
    { label: "起始價值", a: `${fmtInt(stats.startValue)} 元`, b: `${fmtInt(bench.startValue)} 元` },
    { label: "結束價值", a: `${fmtInt(stats.endValue)} 元`, b: `${fmtInt(bench.endValue)} 元` },
    {
      label: "總報酬率",
      a: fmtPct(stats.totalReturnPct),
      b: fmtPct(bench.totalReturnPct),
      cls: (s) => chgText(s.totalReturnPct),
    },
    {
      label: "最大回撤",
      a: fmtPct(stats.maxDrawdownPct),
      b: fmtPct(bench.maxDrawdownPct),
    },
    { label: "最大回撤持續天數", a: `${stats.maxDrawdownDays} 天`, b: `${bench.maxDrawdownDays} 天` },
    { label: "總交易次數（已平倉）", a: `${stats.totalTrades}`, b: `${bench.totalTrades}` },
    { label: "勝率（已平倉）", a: rate(stats.winRatePct), b: rate(bench.winRatePct) },
    { label: "最佳交易", a: fmtPct(stats.bestTradePct), b: fmtPct(bench.bestTradePct) },
    { label: "最差交易", a: fmtPct(stats.worstTradePct), b: fmtPct(bench.worstTradePct) },
    { label: "平均獲利交易", a: fmtPct(stats.avgWinPct), b: fmtPct(bench.avgWinPct) },
    { label: "平均虧損交易", a: fmtPct(stats.avgLossPct), b: fmtPct(bench.avgLossPct) },
    { label: "獲利因子", a: ratio(stats.profitFactor), b: ratio(bench.profitFactor) },
    {
      label: "期望值（每筆已平倉交易）",
      a: stats.expectancy == null ? "—" : `${fmtInt(stats.expectancy)} 元`,
      b: bench.expectancy == null ? "—" : `${fmtInt(bench.expectancy)} 元`,
    },
    { label: "Sharpe Ratio（年化）", a: ratio(stats.sharpe), b: ratio(bench.sharpe) },
    { label: "Sortino Ratio（年化）", a: ratio(stats.sortino), b: ratio(bench.sortino) },
    { label: "Calmar Ratio", a: ratio(stats.calmar), b: ratio(bench.calmar) },
    { label: "Omega Ratio", a: ratio(stats.omega), b: ratio(bench.omega) },
  ];
  return (
    <table className="hold">
      <thead>
        <tr>
          <th>績效指標</th>
          <th className="r">策略</th>
          <th className="r">買進持有（基準）</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label}>
            <td>{r.label}</td>
            <td className={`r num ${r.cls ? r.cls(stats) : ""}`}>{r.a}</td>
            <td className={`r num ${r.cls ? r.cls(bench) : ""}`}>{r.b}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function chgText(v: number | null): string {
  if (v == null || v === 0) return "flat";
  return v > 0 ? "up" : "down";
}

// ---------------------------------------------------------------------------
// Trading rules （交易規則） — the market-rules layer shared by every
// research tab: odd-lot toggle, adjusted-price toggle, and the rules
// card at the top of the page.
// ---------------------------------------------------------------------------

/** Odd-lot + price-adjustment toggles, shared by the single /
 *  grid / walk-forward settings cards. */
export function RulesToggles({
  allowOddLot,
  onOddLot,
  useAdjusted,
  onAdjusted,
  prefix,
}: {
  allowOddLot: boolean;
  onOddLot: (v: boolean) => void;
  useAdjusted: boolean;
  onAdjusted: (v: boolean) => void;
  prefix: string;
}) {
  const labelStyle: CSSProperties = {
    display: "flex",
    gap: 8,
    alignItems: "center",
    fontSize: 14,
    minHeight: 36,
    cursor: "pointer",
  };
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: "2px 26px",
        marginTop: 10,
        borderTop: "1px solid var(--line-soft)",
        paddingTop: 8,
      }}
    >
      <label style={labelStyle}>
        <input
          type="checkbox"
          checked={allowOddLot}
          onChange={(e) => onOddLot(e.target.checked)}
          aria-label={`${prefix}允許零股買進`}
          style={{ width: 18, height: 18 }}
        />
        允許零股買進（目前：{allowOddLot ? "零股模式" : "整股模式"}；整股 1 張＝1,000 股）
      </label>
      <label style={labelStyle}>
        <input
          type="checkbox"
          checked={useAdjusted}
          onChange={(e) => onAdjusted(e.target.checked)}
          aria-label={`${prefix}使用還原價`}
          style={{ width: 18, height: 18 }}
        />
        使用還原價（依公司行動調整分割／除息前價格；關閉＝原始價格）
      </label>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Real mode （真實模式） — layer 2 cost & execution simulation, shared
// by all four research tabs: the toggle + parameter inputs, the cost
// summary boxes and the order table. Off by default; when off the
// engine's numbers are exactly the pre-layer-2 ones.
// ---------------------------------------------------------------------------

export type StratCosts = NonNullable<ApiResponse<typeof api, "runStrategyBacktest">["costs"]>;
export type StratOrder = ApiResponse<typeof api, "runStrategyBacktest">["orders"][number];

export const ORDER_STATUS_LABEL: Record<StratOrder["status"], string> = {
  filled: "已成交",
  partial: "部分成交",
  unfilled: "未成交",
  pending: "待成交",
};

export const ORDER_REASON_LABEL: Record<string, string> = {
  limit_up: "漲停",
  limit_down: "跌停",
  volume: "成交量不足",
  cash_settlement: "已交割現金不足（T+2）",
  cash: "可用現金不足",
  no_next_bar: "區間結束，待次一交易日",
};

export type SettlementRule = "loose" | "strict";

export function RealModeControls({
  realMode,
  onRealMode,
  feeDiscount,
  onFeeDiscount,
  slippageBps,
  onSlippageBps,
  volumeLimitPct,
  onVolumeLimitPct,
  settlementRule,
  onSettlementRule,
  prefix,
  fields,
}: {
  realMode: boolean;
  onRealMode: (v: boolean) => void;
  feeDiscount: string;
  onFeeDiscount: (v: string) => void;
  slippageBps: string;
  onSlippageBps: (v: string) => void;
  volumeLimitPct: string;
  onVolumeLimitPct: (v: string) => void;
  settlementRule: SettlementRule;
  onSettlementRule: (v: SettlementRule) => void;
  prefix: string;
  fields: Record<string, object>;
}) {
  return (
    <div
      style={{
        marginTop: 10,
        borderTop: "1px solid var(--line-soft)",
        paddingTop: 8,
      }}
    >
      <label
        style={{
          display: "flex",
          gap: 8,
          alignItems: "center",
          fontSize: 14,
          minHeight: 36,
          cursor: "pointer",
        }}
      >
        <input
          type="checkbox"
          checked={realMode}
          onChange={(e) => onRealMode(e.target.checked)}
          aria-label={`${prefix}真實模式`}
          style={{ width: 18, height: 18 }}
        />
        真實模式（第二層：手續費／證交稅／滑價／部分成交／交割規則；預設關閉，關閉時數字與先前完全相同）
      </label>
      {realMode && (
        <>
          <div className="strat-grid">
            <label className="strat-field">
              <span>手續費折扣（倍率，0.6＝6 折）</span>
              <input
                {...(fields.feeDiscount ?? {})}
                type="number"
                step="0.05"
                value={feeDiscount}
                onChange={(e) => onFeeDiscount(e.target.value)}
                aria-label={`${prefix}手續費折扣`}
              />
            </label>
            <label className="strat-field">
              <span>滑價固定基點（bps）</span>
              <input
                {...(fields.slippageBps ?? {})}
                type="number"
                step="1"
                value={slippageBps}
                onChange={(e) => onSlippageBps(e.target.value)}
                aria-label={`${prefix}滑價基點`}
              />
            </label>
            <label className="strat-field">
              <span>成交量佔比上限（%）</span>
              <input
                {...(fields.volumeLimitPct ?? {})}
                type="number"
                step="0.1"
                value={volumeLimitPct}
                onChange={(e) => onVolumeLimitPct(e.target.value)}
                aria-label={`${prefix}成交量佔比上限`}
              />
            </label>
            <label className="strat-field">
              <span>交割規則</span>
              <select
                className="strat-select"
                value={settlementRule}
                onChange={(e) =>
                  onSettlementRule(e.target.value as SettlementRule)
                }
                aria-label={`${prefix}交割規則`}
              >
                <option value="loose">寬鬆（預設）</option>
                <option value="strict">嚴格 T+2</option>
              </select>
            </label>
          </div>
          <p className="sub" style={{ margin: "6px 0 0" }}>
            開啟時上方「手續費率」欄位由手續費模型取代：手續費＝成交金額 ×
            0.1425% × 折扣（每筆最低 20 元）；證交稅只在賣出收（股票 0.3%、ETF
            0.1%）；執行價＝次一交易日開盤價 ± 滑價（固定基點＋成交量佔比影響，
            佔比越高滑價越大）；單筆超過成交量佔比上限只成交上限內股數，其餘當日收盤後取消。
            加權指數沒有成交量資料，只計固定基點滑價，不做部分成交。
          </p>
          <p className="sub" style={{ margin: "6px 0 0" }}>
            {settlementRule === "loose"
              ? "交割規則・寬鬆（預設）：賣出款項可立即用於買進，貼近多數券商實務——買進同樣是 T+2 交割，賣出款項來得及入帳；只有帳上現金真的不足時，買進才會依可用現金縮小或不成交。"
              : "交割規則・嚴格 T+2：賣出款項需 2 個交易日後交割才可用於買進，期間買進只能用已交割現金，現金不足時買進依已交割現金縮小或不成交（訂單原因會標示「已交割現金不足（T+2）」）。"}
          </p>
        </>
      )}
    </div>
  );
}

export function CostSummaryBoxes({
  costs,
  settlementRule = "loose",
}: {
  costs: StratCosts;
  settlementRule?: SettlementRule;
}) {
  return (
    <div className="pf-summary">
      <div className="pf-box">
        <div className="lab">總手續費</div>
        <div className="val num">{fmtInt(costs.totalCommission)} 元</div>
        <div className="note">0.1425% × 折扣，每筆最低 20 元</div>
      </div>
      <div className="pf-box">
        <div className="lab">總證交稅</div>
        <div className="val num">{fmtInt(costs.totalTax)} 元</div>
        <div className="note">賣出時收：股票 0.3%、ETF 0.1%</div>
      </div>
      <div className="pf-box">
        <div className="lab">總滑價成本</div>
        <div className="val num">{fmtInt(costs.totalSlippage)} 元</div>
        <div className="note">執行價與開盤參考價的差額合計</div>
      </div>
      <div className="pf-box">
        <div className="lab">總成本</div>
        <div className="val num">{fmtInt(costs.totalCosts)} 元</div>
        <div className="note">手續費＋證交稅＋滑價成本</div>
      </div>
      <div className="pf-box">
        <div className="lab">毛報酬（未計成本）</div>
        <div className={`val num ${chgText(costs.grossProfit)}`}>
          {fmtInt(costs.grossProfit)} 元
        </div>
        <div className="note">毛報酬率 {fmtPct(costs.grossReturnPct)}</div>
      </div>
      <div className="pf-box">
        <div className="lab">淨報酬（已計成本）</div>
        <div className={`val num ${chgText(costs.netProfit)}`}>
          {fmtInt(costs.netProfit)} 元
        </div>
        <div className="note">淨報酬率 {fmtPct(costs.netReturnPct)}（與上方策略總報酬率一致）</div>
      </div>
      <div className="pf-box">
        <div className="lab">成本占毛報酬比例</div>
        <div className="val num">
          {costs.costSharePct != null ? `${costs.costSharePct.toFixed(2)}%` : "—"}
        </div>
        <div className="note">
          {costs.costSharePct != null
            ? "總成本 ÷ 毛報酬"
            : "毛報酬非正，不計算比例"}
        </div>
      </div>
      <div className="pf-box">
        <div className="lab">期末現金（交割）</div>
        <div className="val num" style={{ fontSize: 16, whiteSpace: "normal" }}>
          已交割 {fmtInt(costs.settledCashEnd)} 元
        </div>
        <div className="note">
          {settlementRule === "strict"
            ? `未交割 ${fmtInt(costs.unsettledCashEnd)} 元（嚴格 T+2：賣出款項 2 個交易日後才可用）`
            : `未交割 ${fmtInt(costs.unsettledCashEnd)} 元（寬鬆交割：賣出款項可立即用於買進）`}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Reward function （獎勵函數） — the FinRL-style multi-objective score:
// an evaluation layer over the engine's existing outputs, shared by
// all four research tabs (weight inputs in each settings card, the
// breakdown table in the single-backtest result). It changes no
// existing performance figure.
// ---------------------------------------------------------------------------

export type Reward = NonNullable<Backtest["reward"]>;

export type RewardWeightsState = {
  drawdown: string;
  volatility: string;
  cost: string;
  turnover: string;
  cashflow: string;
};

export const DEFAULT_REWARD_WEIGHTS: RewardWeightsState = {
  drawdown: "1",
  volatility: "0.5",
  cost: "1",
  turnover: "0.5",
  cashflow: "1",
};

export const REWARD_WEIGHT_FIELDS: Array<{
  key: keyof RewardWeightsState;
  arg: string;
  label: string;
}> = [
  { key: "drawdown", arg: "rewardDrawdownWeight", label: "回撤懲罰權重" },
  { key: "volatility", arg: "rewardVolatilityWeight", label: "波動懲罰權重" },
  { key: "cost", arg: "rewardCostWeight", label: "交易成本權重" },
  { key: "turnover", arg: "rewardTurnoverWeight", label: "換手率懲罰權重" },
  { key: "cashflow", arg: "rewardCashflowWeight", label: "現金流獎勵權重" },
];

/** Form state → request fields (invalid / out-of-range entries fall
 *  back to the server defaults). */
export function rewardArgsOf(state: RewardWeightsState): {
  rewardDrawdownWeight?: number;
  rewardVolatilityWeight?: number;
  rewardCostWeight?: number;
  rewardTurnoverWeight?: number;
  rewardCashflowWeight?: number;
} {
  const num = (v: string): number | undefined => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 10 ? n : undefined;
  };
  return {
    rewardDrawdownWeight: num(state.drawdown),
    rewardVolatilityWeight: num(state.volatility),
    rewardCostWeight: num(state.cost),
    rewardTurnoverWeight: num(state.turnover),
    rewardCashflowWeight: num(state.cashflow),
  };
}

export function RewardWeightsControls({
  value,
  onChange,
  prefix,
  fields,
}: {
  value: RewardWeightsState;
  onChange: (v: RewardWeightsState) => void;
  prefix: string;
  fields: Record<string, object>;
}) {
  return (
    <div
      style={{
        marginTop: 10,
        borderTop: "1px solid var(--line-soft)",
        paddingTop: 8,
      }}
    >
      <div className="strat-field" style={{ marginBottom: 6 }}>
        <span>獎勵函數權重（多目標評分；不影響既有績效指標）</span>
      </div>
      <div className="strat-grid">
        {REWARD_WEIGHT_FIELDS.map((f) => (
          <label className="strat-field" key={f.key}>
            <span>{f.label}</span>
            <input
              {...(fields[f.arg] ?? {})}
              type="number"
              step="0.1"
              value={value[f.key]}
              onChange={(e) =>
                onChange({ ...value, [f.key]: e.target.value })
              }
              aria-label={`${prefix}${f.label}`}
            />
          </label>
        ))}
      </div>
      <p className="sub" style={{ margin: "6px 0 0" }}>
        預設權重（回撤 1.0、波動 0.5、交易成本 1.0、換手率 0.5、現金流
        1.0）只是起點，未經回測驗證；調整後重跑即以新權重重新計分。
      </p>
    </div>
  );
}

/** Signed percentage-points display for reward contributions. */
export function pts(v: number): string {
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(2)}`;
}

export function RewardBreakdown({ reward }: { reward: Reward }) {
  const rows: Array<{
    label: string;
    value: string;
    contrib: number;
  }> = [
    {
      label: "年化報酬",
      value: fmtPct(reward.annReturnPct),
      contrib: reward.annReturnPct,
    },
    {
      label: `最大回撤懲罰（權重 ${reward.weights.drawdown}）`,
      value: `最大回撤 ${fmtPct(-reward.drawdownPct)}`,
      contrib: -reward.drawdownPenalty,
    },
    {
      label: `波動懲罰（權重 ${reward.weights.volatility}）`,
      value: `年化波動率 ${reward.volatilityPct.toFixed(2)}%`,
      contrib: -reward.volatilityPenalty,
    },
    {
      label: `交易成本（權重 ${reward.weights.cost}）`,
      value: reward.costApplied
        ? `實際成本占初始資金 ${reward.costPct.toFixed(2)}%（真實模式）`
        : "真實模式關閉，此項為 0",
      contrib: -reward.costPenalty,
    },
    {
      label: `換手率懲罰（權重 ${reward.weights.turnover}）`,
      value: `年化換手率 ${reward.turnoverPct.toFixed(2)}%（期間總成交 ${fmtInt(reward.tradedAmount)} 元）`,
      contrib: -reward.turnoverPenalty,
    },
    {
      label: `股息現金流獎勵（權重 ${reward.weights.cashflow}）`,
      value: `年化股息現金流占比 ${reward.cashflowPct.toFixed(2)}%（期間實收股息 ${fmtInt(reward.dividendCash)} 元）`,
      contrib: reward.cashflowBonus,
    },
  ];
  return (
    <div>
      <div className="pf-summary">
        <div className="pf-box">
          <div className="lab">獎勵分數</div>
          <div className={`val num ${chgText(reward.score)}`}>
            {pts(reward.score)}
          </div>
          <div className="note">單位：百分點（年化報酬同口徑）</div>
        </div>
        <div className="pf-box">
          <div className="lab">年化報酬</div>
          <div className={`val num ${chgText(reward.annReturnPct)}`}>
            {fmtPct(reward.annReturnPct)}
          </div>
          <div className="note">期末價值對起始資金、依交易日數年化</div>
        </div>
      </div>
      <table className="hold" style={{ marginTop: 10 }}>
        <thead>
          <tr>
            <th>項目</th>
            <th>數值</th>
            <th className="r">貢獻（百分點）</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <td>{r.label}</td>
              <td>{r.value}</td>
              <td className={`r num ${chgText(r.contrib)}`}>
                {pts(r.contrib)}
              </td>
            </tr>
          ))}
          <tr>
            <td>
              <b>獎勵分數</b>
            </td>
            <td>以上各項加總</td>
            <td className={`r num ${chgText(reward.score)}`}>
              <b>{pts(reward.score)}</b>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** The reward-function explainer card at the top of the strategy
 *  page: formula, weights, data basis and honest limits. */
export function RewardExplainerCard() {
  return (
    <section className="card" aria-label="獎勵函數說明">
      <h2>獎勵函數（FinRL 風格・多目標評分）</h2>
      <p className="sub">
        參考 FinRL 的獎勵設計，把報酬、風險、交易成本與現金流合成一個分數，
        作為排序與比較的額外標準。這是評估層的評分，不是訓練出來的模型：
        本站沒有本地神經網路訓練，也沒有強化學習智能體；
        既有的報酬與績效指標計算完全不變，獎勵分數只是新增的評分。
      </p>
      <div className="note-box">
        獎勵分數 ＝ 年化報酬 − 回撤權重 × 最大回撤幅度 − 波動權重 × 年化波動率
        − 成本權重 × 交易成本占比 − 換手權重 × 年化換手率 ＋ 現金流權重 ×
        年化股息現金流占比
      </div>
      <ul className="plain" style={{ marginBottom: 0 }}>
        <li>
          預設權重：回撤 1.0、波動 0.5、交易成本 1.0、換手率 0.5、現金流
          1.0——只是起點，未經回測驗證；可在各工具的設定區調整後重跑。
        </li>
        <li>
          交易成本占比：真實模式下的實際成本（手續費＋證交稅＋滑價）÷
          初始資金；真實模式關閉時此項為 0，拆解表會標示。
        </li>
        <li>
          換手率：期間總成交金額 ÷ 平均投資組合價值，再依交易日數年化。
        </li>
        <li>
          股息現金流：以行事曆除息紀錄計算持有期間實際收到的股息現金 ÷
          初始資金，再年化；無除息紀錄的標的不計入、不估算；加權指數無股息，此項為
          0。
        </li>
        <li>
          顯示位置：單一回測（分數＋逐項拆解）、網格搜尋（「獎勵分數」排序選項）、
          Walk-Forward（樣本外摘要的平均獎勵分數）、策略比較（可排序的獎勵分數欄，
          點列進單一回測看拆解）。
        </li>
      </ul>
    </section>
  );
}

export function OrdersTable({
  orders,
  isIndex,
}: {
  orders: StratOrder[];
  isIndex: boolean;
}) {
  const fmtShares = (v: number): string =>
    isIndex
      ? v.toLocaleString("en-US", { maximumFractionDigits: 2 })
      : fmtInt(v);
  if (orders.length === 0) {
    return <p style={{ fontSize: 14 }}>本區間沒有產生任何訂單。</p>;
  }
  const showSymbol = orders.some((o) => o.symbol);
  return (
    <div style={{ overflowX: "auto" }}>
      <table className="hold">
        <thead>
          <tr>
            <th className="hide-m">訊號日</th>
            <th>執行日</th>
            {showSymbol && <th>標的</th>}
            <th>買／賣</th>
            <th>狀態</th>
            <th className="r hide-m">訂單股數</th>
            <th className="r">成交股數</th>
            <th className="r hide-m">執行價</th>
            <th className="r hide-m">金額（元）</th>
            <th className="r">手續費</th>
            <th className="r hide-m">證交稅</th>
            <th className="r hide-m">滑價成本</th>
            <th>備註</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((o, i) => (
            <tr key={i}>
              <td className="hide-m">{o.signalDate}</td>
              <td>{o.date}</td>
              {showSymbol && <td>{o.symbol ?? "—"}</td>}
              <td className={o.side === "buy" ? "up" : "down"}>
                {o.side === "buy" ? "買進" : "賣出"}
              </td>
              <td>
                <span
                  className={`tag ${
                    o.status === "filled"
                      ? "ok"
                      : o.status === "partial"
                        ? "mid"
                        : o.status === "unfilled"
                          ? "bad"
                          : ""
                  }`}
                >
                  {ORDER_STATUS_LABEL[o.status]}
                </span>
                {o.reason && (
                  <span className="div-note">
                    {ORDER_REASON_LABEL[o.reason] ?? o.reason}
                  </span>
                )}
              </td>
              <td className="r num hide-m">{fmtShares(o.orderedShares)}</td>
              <td className="r num">{fmtShares(o.filledShares)}</td>
              <td className="r num hide-m">
                {o.price != null ? fmtPrice(o.price) : "—"}
              </td>
              <td className="r num hide-m">{fmtInt(o.amount)}</td>
              <td className="r num">{fmtInt(o.commission)}</td>
              <td className="r num hide-m">{fmtInt(o.tax)}</td>
              <td className="r num hide-m">{fmtInt(o.slippageCost)}</td>
              <td style={{ fontSize: 12.5 }}>{o.note || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export type TradingRules = ApiResponse<typeof api, "getTradingRules">;

export function TickTable({
  title,
  bands,
}: {
  title: string;
  bands: TradingRules["tickStock"];
}) {
  return (
    <div style={{ minWidth: 230, flex: "1 1 230px" }}>
      <h3 style={{ marginTop: 0 }}>{title}</h3>
      <table className="mini">
        <thead>
          <tr>
            <th>每股市價</th>
            <th className="r">升降單位</th>
          </tr>
        </thead>
        <tbody>
          {bands.map((b) => (
            <tr key={b.label}>
              <td>{b.label}</td>
              <td className="r num">
                {b.tick.toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                })}{" "}
                元
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TradingRulesCard() {
  const [symbol, setSymbol] = useState("00662");
  const rulesQ = useQuery({
    queryKey: ["trading-rules", symbol],
    queryFn: async () => await api.getTradingRules({ symbol }),
    staleTime: 5 * 60 * 1000,
  });
  const r = rulesQ.data;
  return (
    <section className="card" aria-label="交易規則">
      <h2>交易規則</h2>
      <p className="sub">
        回測引擎依台股市場規則模擬（參考事件驅動回測系統的市場規則分層）：
        交易日曆、漲跌停、升降單位、整股／零股、除權息與分割還原。
        規則套用到本頁全部回測工具；加權指數本身不是可交易商品，不套漲跌停與升降單位。
      </p>
      {rulesQ.isPending && (
        <p style={{ fontSize: 14 }}>交易規則載入中…</p>
      )}
      {rulesQ.isError && (
        <p style={{ fontSize: 14 }}>交易規則待更新，請稍後重新整理。</p>
      )}
      {r && (
        <>
          <div className="sim-grid">
            <div className="pf-box">
              <div className="lab">漲跌停</div>
              <div className="note" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
                上市櫃股票與 ETF 每日漲跌幅上限 ±{r.priceLimitPct}%：漲停價＝前日收盤
                ×1.1 取到升降單位（向下取齊）、跌停價＝×0.9（向上取齊）。
                訊號日收盤達漲停，次一交易日買進不成交；達跌停，賣出不成交——
                未成交訊號會列在單一回測的交易清單，不列為交易。
              </div>
            </div>
            <div className="pf-box">
              <div className="lab">整股／零股</div>
              <div className="note" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
                整股 1 張＝{r.lotSize.toLocaleString("en-US")} 股（預設模式，
                資金不足一張時不買進）。各回測工具可開啟「允許零股買進」，
                改以任意股數買進；目前模式標示在各工具的設定區。
              </div>
            </div>
            <div className="pf-box">
              <div className="lab">交易日曆</div>
              <div className="note" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
                {r.calendar ? (
                  <>
                    由加權指數歷史的交易日建立：{r.calendar.firstDate} 至{" "}
                    {r.calendar.lastDate}，共{" "}
                    {r.calendar.totalSessions.toLocaleString("en-US")}{" "}
                    個交易日。最近交易日 {r.calendar.lastDate}
                    {r.calendar.prevDate &&
                      `，前一交易日 ${r.calendar.prevDate}`}
                    {r.calendar.nextAfterPrev &&
                      `，${r.calendar.prevDate} 的下一個交易日為 ${r.calendar.nextAfterPrev}`}
                    。訊號一律於下一個交易日開盤執行。
                  </>
                ) : (
                  "待更新"
                )}
              </div>
            </div>
          </div>
          <div className="note-box">
            第二層・真實模式（各回測工具的設定區可開啟，預設關閉）：手續費
            0.1425% × 折扣（每筆最低 20 元）、證交稅（賣出時：股票 0.3%、ETF
            0.1%）、滑價（執行價＝次一交易日開盤價 ± 固定基點 ＋
            成交量佔比影響）、部分成交（單筆不超過當日成交量佔比上限，其餘當日收盤後取消）、
            交割規則（預設寬鬆：賣出款項可立即用於買進，貼近多數券商實務；可切換嚴格
            T+2：賣出款項 2 個交易日後才可用於買進，留作對照）。開啟後結果附成本彙總與逐筆訂單表；
            關閉時行為與數字和先前完全相同。
          </div>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "6px 28px",
              marginTop: 6,
            }}
          >
            <TickTable title="升降單位・股票" bands={r.tickStock} />
            <TickTable title="升降單位・ETF（受益憑證）" bands={r.tickEtf} />
          </div>
          <p className="sub" style={{ marginTop: 8 }}>
            升降單位來源：臺灣證券交易所營業細則第 62 條（股票六級距；1,000
            元以上現行 5 元，修訂後 1 元自 2027-07-05 生效）與集中市場交易制度介紹（受益憑證兩級距）。
            {r.tickCheck ? (
              <>
                即時驗證：{r.tickCheck.symbol} {r.tickCheck.name} 最新收盤{" "}
                {fmtPrice(r.tickCheck.price)} 元（{r.tickCheck.tradeDate}），
                適用 ETF 升降單位 {r.tickCheck.tick} 元 →{" "}
                {r.tickCheck.valid ? "合法升降單位" : "不在合法升降單位上"}。
              </>
            ) : (
              "即時驗證待更新。"
            )}
          </p>
          <div className="strat-grid" style={{ alignItems: "flex-end" }}>
            <label className="strat-field">
              <span>公司行動清單・標的</span>
              <select
                className="strat-select"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                aria-label="公司行動標的"
              >
                <option value="t00">加權指數（TAIEX）</option>
                {WATCHLIST.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.code} {s.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {symbol === "t00" ? (
            <p style={{ fontSize: 14 }}>
              加權指數沒有公司行動，不做價格還原。
            </p>
          ) : r.actions.length === 0 ? (
            <p style={{ fontSize: 14 }}>
              {r.symbolName}（{r.symbol}）目前沒有公司行動紀錄（分割／附金額除息皆無），
              價格不需還原。
            </p>
          ) : (
            <table className="hold" style={{ marginTop: 6 }}>
              <thead>
                <tr>
                  <th>日期</th>
                  <th>公司行動</th>
                  <th className="hide-m">內容</th>
                  <th className="hide-m">來源</th>
                </tr>
              </thead>
              <tbody>
                {r.actions.map((a, i) => (
                  <tr key={i}>
                    <td>{a.date}</td>
                    <td>{a.label}</td>
                    <td className="hide-m">{a.detail}</td>
                    <td className="hide-m">{a.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="sub" style={{ marginBottom: 0 }}>
            還原方式：分割按比例回調除息／分割日之前的價格，除息按每股金額回調；
            回測預設使用還原後價格，可在各工具關閉改用原始價格。
            006208 的 1 拆 7 尚未生效（受益人會議 2026-12-18），不列入調整。
            股息再投入策略只還原分割、配息另以現金模型計算，避免重複計算。
          </p>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export type AppliedParams = {
  symbol: string;
  strategy: StrategyKey;
  params: Record<string, string>;
  nonce: number;
  // Phase-4 extras (comparison / grid drill-ins): stop overlay and
  // basket configuration, applied when present.
  stopEnabled?: boolean;
  dcaFreq?: "monthly" | "weekly";
  basket?: string[];
  weights?: WeightRow[];
  rebalanceFreq?: "monthly" | "quarterly";
  // Trading-rules extras: odd-lot mode and price adjustment.
  allowOddLot?: boolean;
  useAdjusted?: boolean;
  // Layer-2 extras: real mode and its parameters (strings,
  // matching the form state of the single-backtest tab).
  realMode?: boolean;
  feeDiscount?: string;
  slippageBps?: string;
  volumeLimitPct?: string;
  settlementRule?: SettlementRule;
  // Reward-layer extra: the source tab's reward weights, so the
  // drilled-in run is scored with the same weights.
  reward?: RewardWeightsState;
};

// ---------------------------------------------------------------------------
// Grid-spec state shared by the grid-search and walk-forward tabs
// (moved here from the grid section so both tools — and the single
// backtest's drill-in defaults — read one definition).
// ---------------------------------------------------------------------------

export type GridResult = ApiResponse<typeof api, "runGridSearch">;
export type GridArgs = ApiRequest<typeof api, "runGridSearch">;
export type GridRow = GridResult["rows"][number];
export type SortKey =
  | "totalReturn"
  | "sharpe"
  | "profitFactor"
  | "maxDrawdown"
  | "reward";

export const SORT_OPTIONS: Array<{ key: SortKey; label: string }> = [
  { key: "totalReturn", label: "總報酬率" },
  { key: "sharpe", label: "Sharpe Ratio" },
  { key: "profitFactor", label: "獲利因子" },
  { key: "maxDrawdown", label: "最大回撤（越小越好）" },
  { key: "reward", label: "獎勵分數" },
];

export const PARAM_SHORT: Record<string, string> = {
  fastPeriod: "快線",
  slowPeriod: "慢線",
  rsiPeriod: "RSI 期間",
  rsiEntry: "進場",
  rsiExit: "出場",
  macdFast: "快線",
  macdSlow: "慢線",
  macdSignal: "訊號線",
  bbPeriod: "期間",
  bbMult: "倍數",
  dcaAmount: "金額",
  momentumPeriod: "動能期間",
  mrPeriod: "均線期間",
  mrThreshold: "偏離門檻",
  stopLossPct: "停損",
  takeProfitPct: "停利",
  rotationPeriod: "回看期間",
  gpEntry: "進場門檻",
  gpExit: "出場門檻",
};

export type SpecState = {
  mode: "fixed" | "sweep";
  value: string;
  min: string;
  max: string;
  step: string;
};

export const GRID_DEFAULT_SPECS: Record<string, SpecState> = {
  fastPeriod: { mode: "sweep", value: "10", min: "5", max: "30", step: "5" },
  slowPeriod: { mode: "sweep", value: "50", min: "20", max: "120", step: "10" },
  rsiPeriod: { mode: "fixed", value: "14", min: "7", max: "28", step: "7" },
  rsiEntry: { mode: "sweep", value: "30", min: "20", max: "40", step: "5" },
  rsiExit: { mode: "sweep", value: "70", min: "60", max: "80", step: "5" },
  macdFast: { mode: "sweep", value: "12", min: "8", max: "16", step: "4" },
  macdSlow: { mode: "fixed", value: "26", min: "20", max: "40", step: "5" },
  macdSignal: { mode: "fixed", value: "9", min: "5", max: "15", step: "2" },
  bbPeriod: { mode: "sweep", value: "20", min: "10", max: "30", step: "5" },
  bbMult: { mode: "sweep", value: "2", min: "1.5", max: "2.5", step: "0.5" },
  dcaAmount: { mode: "fixed", value: "10000", min: "5000", max: "50000", step: "5000" },
  momentumPeriod: { mode: "sweep", value: "20", min: "5", max: "60", step: "5" },
  mrPeriod: { mode: "sweep", value: "20", min: "10", max: "60", step: "5" },
  mrThreshold: { mode: "sweep", value: "5", min: "2", max: "10", step: "1" },
  stopLossPct: { mode: "sweep", value: "8", min: "4", max: "16", step: "2" },
  takeProfitPct: { mode: "sweep", value: "15", min: "5", max: "30", step: "5" },
  rotationPeriod: { mode: "sweep", value: "60", min: "20", max: "120", step: "10" },
  gpEntry: { mode: "sweep", value: "55", min: "50", max: "70", step: "5" },
  gpExit: { mode: "sweep", value: "45", min: "30", max: "50", step: "5" },
};

export const ALL_SYMBOLS: Array<{ code: string; name: string }> = [
  { code: "t00", name: "加權指數" },
  ...WATCHLIST.map((s) => ({ code: s.code, name: s.name })),
];
