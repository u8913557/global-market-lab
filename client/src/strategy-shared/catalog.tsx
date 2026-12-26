// strategy-shared/catalog — P3 自 strategy-shared.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { labels as methodNames } from "../../../server/src/strategy-registry";
import { api } from "../api";
import type { ApiRequest, ApiResponse } from "../api";
import { WATCHLIST } from "../data";
import { fmtInt, fmtSigned } from "../shared";
import { actionFields } from "../action-fields";
import type { Actions } from "../../../server/src/actions";
import { DIRECTION_DOWN_THRESHOLD, DIRECTION_UP_THRESHOLD } from "../../../server/src/shared/constants";

/** NT$ 萬 amount for chart axis labels. Two legacy roundings exist
 *  and differ exactly at negative half-萬 (e.g. −125000): the
 *  default Intl form rounds ties away from zero ("-13 萬", the
 *  strategy equity charts), while rounding: "math" keeps
 *  Math.round's ties-toward-+∞ ("-12 萬", the 持股走勢圖高／低
 *  labels). The parameter exists so neither surface's displayed
 *  numbers move; new callers should take the default. */
export function fmtWan(
  v: number,
  opts?: { rounding?: "intl" | "math" },
): string {
  return opts?.rounding === "math"
    ? `${fmtInt(Math.round(v / 10000))} 萬`
    : `${(v / 10000).toLocaleString("en-US", { maximumFractionDigits: 0 })} 萬`;
}

/** Signed NT$ 萬 ("+13 萬" / "−12 萬"), Math.round ties as in
 *  fmtWan's "math" form — its only legacy caller is the 持股走勢圖
 *  損益高／低 labels. */
export function fmtWanSigned(v: number): string {
  return `${fmtSigned(Math.round(v / 10000))} 萬`;
}

export const FIELDS = actionFields<typeof Actions>();

export type Backtest = ApiResponse<typeof api, "runStrategyBacktest">;
export type RunArgs = ApiRequest<typeof api, "runStrategyBacktest">;
export type RobResult = ApiResponse<typeof api, "runRobustnessCheck">;
export type RobArgs = ApiRequest<typeof api, "runRobustnessCheck">;
export type Stats = NonNullable<Backtest["stats"]>;
export type StrategyKey = RunArgs["strategy"];
export type RangeKey = "1y" | "3y" | "5y" | "10y" | "20y" | "all" | "custom";

export const STRATEGIES: Array<{
  key: StrategyKey;
  label: string;
  desc: string;
  group: string;
}> = [
  {
    key: "ma_cross",
    label: "雙均線交叉",
    desc: "快速 SMA 上穿慢速 SMA 進場；下穿出場",
    group: "趨勢類",
  },
  {
    key: "macd",
    label: "MACD 趨勢",
    desc: "MACD 線上穿訊號線進場；下穿出場",
    group: "趨勢類",
  },
  {
    key: "momentum",
    label: "動能",
    desc: "N 日報酬率由負轉正進場；由正轉負出場",
    group: "趨勢類",
  },
  {
    key: "gp_model",
    label: methodNames.gp + "（交易版）",
    desc: "上漲機率 ≥ 進場門檻持有；≤ 出場門檻空手（只含技術子模型，籌碼／夜盤／國際訊號不在回測內）",
    group: "趨勢類",
  },
  {
    key: "rsi",
    label: "RSI 超買超賣",
    desc: "RSI 下穿進場門檻進場；上穿出場門檻出場",
    group: "震盪類",
  },
  {
    key: "bbands",
    label: methodNames.bbands,
    desc: "收盤價下穿下軌進場；上穿上軌出場",
    group: "震盪類",
  },
  {
    key: "mean_rev",
    label: "均值回歸",
    desc: "收盤價低於 N 日均線 X% 進場；回到均線出場",
    group: "震盪類",
  },
  {
    key: "dca",
    label: "定期定額",
    desc: "每月（或每週）第一個交易日固定金額買進；持有不賣出（零股整數股，餘額留現金）",
    group: "資產配置類",
  },
  {
    key: "rotation",
    label: "ETF 輪動",
    desc: "每月底持有過去 N 日報酬最強的一檔成分 ETF；下個月底再評比換股",
    group: "資產配置類",
  },
  {
    key: "rebalance",
    label: "再平衡",
    desc: "固定權重組合；每月或每季把各標的調回目標權重",
    group: "資產配置類",
  },
  {
    key: "dividend",
    label: "股息再投入",
    desc: "買進持有；配息再投入（只用行事曆既有除息紀錄，覆蓋範圍如實標示）",
    group: "資產配置類",
  },
  {
    key: "buyhold",
    label: "買進持有",
    desc: "期初買進；持有到期末（所有策略的對照基準）",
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
    { key: "fastPeriod", label: "快速均線期間（SMA・日）" },
    { key: "slowPeriod", label: "慢速均線期間（SMA・日）" },
  ],
  rsi: [
    { key: "rsiPeriod", label: "RSI 期間（日）" },
    { key: "rsiEntry", label: "進場門檻（RSI 下穿）" },
    { key: "rsiExit", label: "出場門檻（RSI 上穿）" },
  ],
  macd: [
    { key: "macdFast", label: "快線期間（EMA・日）" },
    { key: "macdSlow", label: "慢線期間（EMA・日）" },
    { key: "macdSignal", label: "訊號線期間（EMA・日）" },
  ],
  bbands: [
    { key: "bbPeriod", label: "布林帶期間（SMA・日）" },
    { key: "bbMult", label: "標準差倍數（σ）", step: "0.1" },
  ],
  buyhold: [],
  dca: [{ key: "dcaAmount", label: "每次買進金額（元）" }],
  momentum: [{ key: "momentumPeriod", label: "動能回看期間（日）" }],
  mean_rev: [
    { key: "mrPeriod", label: "均線期間（SMA・日）" },
    { key: "mrThreshold", label: "進場偏離門檻（%）", step: "0.5" },
  ],
  rotation: [{ key: "rotationPeriod", label: "輪動回看期間（日）" }],
  rebalance: [],
  dividend: [],
  gp_model: [
    { key: "gpEntry", label: "進場門檻（上漲機率 ≥ %）" },
    { key: "gpExit", label: "出場門檻（上漲機率 ≤ %）" },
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
  gpEntry: String(DIRECTION_UP_THRESHOLD),
  gpExit: String(DIRECTION_DOWN_THRESHOLD),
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
  if (symbol === "00679B")
    return "歷史資料：00679B 已回補日線自 2017-01-17（掛牌日）起（Yahoo Finance，近期以櫃買中心每日收盤行情補齊）";
  if (OTC_CODES.has(symbol))
    return "歷史資料：櫃買個股近 66 個交易日（櫃買中心每日收盤行情）";
  if (symbol === "0050")
    return "歷史資料：0050 已回補日線自 2017 年起（證交所 STOCK_DAY，近 14 個月即時補齊）";
  return "歷史資料：上市個股已回補日線自 2023 年起（證交所 STOCK_DAY，近 14 個月即時補齊）";
}
