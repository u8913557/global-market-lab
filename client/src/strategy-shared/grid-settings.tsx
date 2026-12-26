// strategy-shared/grid-settings — P3 自 strategy-shared.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import type { ReactNode } from "react";
import { api } from "../api";
import type { ApiRequest, ApiResponse } from "../api";
import { WATCHLIST } from "../data";
import { DEFAULT_FEE_DISCOUNT, DEFAULT_SLIPPAGE_BPS, DIRECTION_DOWN_THRESHOLD, DIRECTION_UP_THRESHOLD } from "../../../server/src/shared/constants";
import { FIELDS, isoOf, yearsAgoIso } from "./catalog";
import type { RangeKey, StrategyKey, WeightRow } from "./catalog";
import { RealModeControls, RulesToggles } from "./controls";
import type { SettlementRule } from "./controls";
import { DEFAULT_REWARD_WEIGHTS, RewardWeightsControls, rewardArgsOf } from "./reward-orders";
import type { RewardWeightsState } from "./reward-orders";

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
  // 回測比較 matrix drill-in: run this template over this period
  // preset and archive the result (archive:true). Grid / comparison
  // drill-ins leave both unset — viewing a run never archives it.
  rangeKey?: RangeKey;
  archive?: boolean;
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
  gpEntry: {
    mode: "sweep",
    value: String(DIRECTION_UP_THRESHOLD),
    min: "50",
    max: "70",
    step: "5",
  },
  gpExit: {
    mode: "sweep",
    value: String(DIRECTION_DOWN_THRESHOLD),
    min: "30",
    max: "50",
    step: "5",
  },
};

export const ALL_SYMBOLS: Array<{ code: string; name: string }> = [
  { code: "t00", name: "加權指數" },
  ...WATCHLIST.map((s) => ({ code: s.code, name: s.name })),
];

// ---------------------------------------------------------------------------
// Page-shell shared settings （共用設定，2026-12-11 回測頁收斂）: the
// symbol / cash / fee / trading-rules / real-mode / reward-weights
// controls used to be copied into each of the four tools, so changing
// one meant re-entering it in the next tab. They now live once in the
// page shell; each tool keeps only its own controls （策略／參數／
// 日期範圍／執行）. The grid tab's symbol multi-select and the
// comparison tab (which does not take the odd-lot / adjusted toggles)
// hide the fields that do not apply to them.
// ---------------------------------------------------------------------------

export type SharedBacktestSettings = {
  symbol: string;
  initCash: string;
  feePct: string;
  allowOddLot: boolean;
  useAdjusted: boolean;
  realMode: boolean;
  feeDiscount: string;
  slippageBps: string;
  volumeLimitPct: string;
  settlementRule: SettlementRule;
  reward: RewardWeightsState;
};

export const DEFAULT_SHARED_SETTINGS: SharedBacktestSettings = {
  symbol: "t00",
  initCash: "1000000",
  feePct: "0",
  allowOddLot: false,
  useAdjusted: true,
  realMode: false,
  feeDiscount: String(DEFAULT_FEE_DISCOUNT),
  slippageBps: String(DEFAULT_SLIPPAGE_BPS),
  volumeLimitPct: "2.5",
  settlementRule: "loose",
  reward: DEFAULT_REWARD_WEIGHTS,
};

/** Numeric request fields derived from the shared settings (invalid
 *  entries fall back to the server defaults, as before). */
export function sharedArgsOf(s: SharedBacktestSettings): {
  initCash?: number;
  feePct?: number;
  allowOddLot: boolean;
  useAdjusted: boolean;
  realMode: boolean;
  feeDiscount?: number;
  slippageBps?: number;
  volumeLimitPct?: number;
  settlementRule: SettlementRule;
  rewardDrawdownWeight?: number;
  rewardVolatilityWeight?: number;
  rewardCostWeight?: number;
  rewardTurnoverWeight?: number;
  rewardCashflowWeight?: number;
} {
  const cash = Number(s.initCash);
  const fee = Number(s.feePct);
  const disc = Number(s.feeDiscount);
  const slip = Number(s.slippageBps);
  const vol = Number(s.volumeLimitPct);
  return {
    initCash: Number.isFinite(cash) && cash > 0 ? cash : undefined,
    feePct: Number.isFinite(fee) && fee >= 0 ? fee : undefined,
    allowOddLot: s.allowOddLot,
    useAdjusted: s.useAdjusted,
    realMode: s.realMode,
    feeDiscount:
      Number.isFinite(disc) && disc >= 0 && disc <= 1 ? disc : undefined,
    slippageBps: Number.isFinite(slip) && slip >= 0 ? slip : undefined,
    volumeLimitPct: Number.isFinite(vol) && vol > 0 ? vol : undefined,
    settlementRule: s.settlementRule,
    ...rewardArgsOf(s.reward),
  };
}

export function SharedSettingsCard({
  value,
  onChange,
  showSymbol,
  showRules,
}: {
  value: SharedBacktestSettings;
  onChange: (v: SharedBacktestSettings) => void;
  /** Grid search picks symbols by multi-select in its own card. */
  showSymbol: boolean;
  /** Strategy comparison does not take the odd-lot / adjusted toggles. */
  showRules: boolean;
}) {
  const set = (patch: Partial<SharedBacktestSettings>) =>
    onChange({ ...value, ...patch });
  const fields = FIELDS.runStrategyBacktest as unknown as Record<
    string,
    object
  >;
  const w = value.reward;
  return (
    <section className="card" aria-label="回測共用設定">
      <h2>共用設定</h2>
      <p className="sub">
        單一回測、網格搜尋、Walk-Forward、回測結果比較共用，改一次全部套用；
        策略、參數與日期範圍在下方各工具設定。組合策略（ETF 輪動／再平衡）以成分標的為準。
      </p>
      <div className="strat-grid">
        {showSymbol ? (
          <label className="strat-field">
            <span>標的</span>
            <select
              className="strat-select"
              value={value.symbol}
              onChange={(e) => set({ symbol: e.target.value })}
              aria-label="共用標的"
            >
              <option value="t00">加權指數（TAIEX）</option>
              {WATCHLIST.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.code} {s.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <div className="strat-field">
            <span>標的</span>
            <span style={{ fontSize: 13.5, color: "var(--text)", padding: "8px 0" }}>
              網格搜尋在下方多選
            </span>
          </div>
        )}
        <label className="strat-field">
          <span>起始資金（元）</span>
          <input
            {...FIELDS.runStrategyBacktest.initCash}
            className="wide"
            type="number"
            value={value.initCash}
            onChange={(e) => set({ initCash: e.target.value })}
            aria-label="共用起始資金"
          />
        </label>
        <label className="strat-field">
          <span>手續費率（%）</span>
          <input
            {...FIELDS.runStrategyBacktest.feePct}
            type="number"
            value={value.feePct}
            onChange={(e) => set({ feePct: e.target.value })}
            aria-label="共用手續費率（%）"
          />
        </label>
      </div>
      {showRules && (
        <RulesToggles
          allowOddLot={value.allowOddLot}
          onOddLot={(v) => set({ allowOddLot: v })}
          useAdjusted={value.useAdjusted}
          onAdjusted={(v) => set({ useAdjusted: v })}
          prefix="共用"
        />
      )}
      <details className="bt-fold">
        <summary>
          真實模式：{value.realMode ? "開啟" : "關閉"}
          {value.realMode &&
            `・折扣 ${value.feeDiscount}・滑價 ${value.slippageBps} bps・交割${value.settlementRule === "loose" ? "寬鬆" : "嚴格 T+2"}`}
        </summary>
        <RealModeControls
          realMode={value.realMode}
          onRealMode={(v) => set({ realMode: v })}
          feeDiscount={value.feeDiscount}
          onFeeDiscount={(v) => set({ feeDiscount: v })}
          slippageBps={value.slippageBps}
          onSlippageBps={(v) => set({ slippageBps: v })}
          volumeLimitPct={value.volumeLimitPct}
          onVolumeLimitPct={(v) => set({ volumeLimitPct: v })}
          settlementRule={value.settlementRule}
          onSettlementRule={(v) => set({ settlementRule: v })}
          prefix="共用"
          fields={fields}
        />
      </details>
      <details className="bt-fold">
        <summary>
          獎勵函數權重：回撤 {w.drawdown}・波動 {w.volatility}・成本 {w.cost}
          ・換手 {w.turnover}・現金流 {w.cashflow}
        </summary>
        <RewardWeightsControls
          value={value.reward}
          onChange={(v) => set({ reward: v })}
          prefix="共用"
          fields={fields}
        />
      </details>
    </section>
  );
}

/** Date-range preset buttons + custom dates, one definition for the
 *  four tools (each keeps its own range state: Walk-Forward defaults
 *  to 近 5 年 because its train+test windows need the longer history,
 *  the others to 近 1 年）. */
export function DateRangeControls({
  range,
  onRange,
  fromDate,
  onFromDate,
  toDate,
  onToDate,
  label,
}: {
  range: RangeKey;
  onRange: (v: RangeKey) => void;
  fromDate: string;
  onFromDate: (v: string) => void;
  toDate: string;
  onToDate: (v: string) => void;
  label: string;
}) {
  return (
    <>
      <div className="strat-field">
        <span>日期範圍</span>
        <div className="seg segwrap" role="group" aria-label={`${label}日期範圍`}>
          {(
            [
              ["1y", "近 1 年"],
              ["3y", "近 3 年"],
              ["5y", "近 5 年"],
              ["10y", "近 10 年"],
              ["20y", "近 20 年"],
              ["all", "完整歷史"],
              ["custom", "自訂"],
            ] as Array<[RangeKey, string]>
          ).map(([key, text]) => (
            <button
              key={key}
              type="button"
              className={range === key ? "on" : ""}
              aria-pressed={range === key}
              onClick={() => onRange(key)}
            >
              {text}
            </button>
          ))}
        </div>
      </div>
      {range === "custom" && (
        <>
          <label className="strat-field">
            <span>起始日期</span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => onFromDate(e.target.value)}
              aria-label={`${label}起始日期`}
            />
          </label>
          <label className="strat-field">
            <span>結束日期</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => onToDate(e.target.value)}
              aria-label={`${label}結束日期`}
            />
          </label>
        </>
      )}
    </>
  );
}

/** Resolve a range preset to concrete from/to dates. */
export function rangeDates(
  range: RangeKey,
  fromDate: string,
  toDate: string,
): { from: string; to: string } {
  const from =
    range === "custom"
      ? fromDate
      : range === "all"
        ? "1999-01-05"
        : range === "3y"
          ? yearsAgoIso(3)
          : range === "5y"
            ? yearsAgoIso(5)
            : range === "10y"
              ? yearsAgoIso(10)
              : range === "20y"
                ? yearsAgoIso(20)
                : yearsAgoIso(1);
  return { from, to: range === "custom" ? toDate : isoOf(new Date()) };
}

/** Anchor chips over a tool's result sections (same pattern as the
 *  成績 / 日報 pages): one tap scrolls to the section. */
export function AnchorChips({
  items,
  label,
}: {
  items: Array<{ id: string; label: string }>;
  label: string;
}) {
  if (items.length < 2) return null;
  return (
    <nav className="bt-anchors" aria-label={label}>
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          className="anchor-chip"
          onClick={() =>
            document
              .getElementById(it.id)
              ?.scrollIntoView({ behavior: "smooth", block: "start" })
          }
        >
          {it.label}
        </button>
      ))}
    </nav>
  );
}

/** The "previous result hidden by the template lock" card, one
 *  definition for the single / grid / walk-forward tools. */
export function StaleResultCard({
  toolLabel,
  runLabel,
  resultLabel,
  lockedLabel,
}: {
  toolLabel: string;
  runLabel: string;
  resultLabel: string;
  lockedLabel: string;
}) {
  return (
    <section className="card" aria-label={`${toolLabel}結果已依範本鎖定隱藏`}>
      <h3>先前的{toolLabel}結果已隱藏</h3>
      <p style={{ fontSize: 14, marginBottom: 0 }}>
        上一筆結果是「{resultLabel}」範本跑出來的；目前鎖定的範本是「
        {lockedLabel}」，不屬於它的結果已先隱藏。按上方「{runLabel}
        」即可產生這個範本的結果。
      </p>
    </section>
  );
}

/** Page-level 範本 lock guard shared by the single / grid /
 *  walk-forward tools: a result computed for another template
 *  before the lock changed is hidden (result undefined) rather
 *  than shown under the locked template. The comparison tab has
 *  no single .strategy on its result and filters rows instead,
 *  so it does not use this. */
export function useLockedResult<
  T extends {
    strategy?: string;
    strategyLabel?: string;
    ok: boolean;
    message?: string;
  },
>({
  lockedStrategy,
  rawResult,
}: {
  lockedStrategy: StrategyKey | null;
  rawResult: T | undefined;
}): { result: T | undefined; resultStale: boolean } {
  const resultStale =
    lockedStrategy != null &&
    rawResult != null &&
    rawResult.strategy !== lockedStrategy;
  return { result: resultStale ? undefined : rawResult, resultStale };
}

/** The pending / cannot-run state cards shared by all four
 *  strategy tools, in their original order: the stale-result
 *  card (single / grid / walk-forward, passed in as `stale`),
 *  the 計算中 card while a run is pending with no result on
 *  screen (a stale-hidden result counts as no result, so the
 *  card shows during the re-run), an optional error card
 *  (comparison's cmpError), then the 尚無法… card for a
 *  not-ok result, with grid's skipped list / single's data
 *  range note kept inside it via `skipped` / `failDetail`. */
export function ResultStateCards({
  isPending,
  result,
  stale,
  pendingLabel,
  pendingDetail,
  failLabel,
  failTitle,
  skipped,
  errorCard,
  failDetail,
}: {
  isPending: boolean;
  result: { ok: boolean; message?: string } | undefined;
  stale?: ReactNode;
  pendingLabel: string;
  pendingDetail: string;
  failLabel: string;
  failTitle: string;
  skipped?: Array<{ symbol: string; name: string; message: string }>;
  errorCard?: ReactNode;
  failDetail?: ReactNode;
}) {
  return (
    <>
      {stale}
      {isPending && !result && (
        <section className="card" aria-label={pendingLabel}>
          <p style={{ fontSize: 14 }}>{pendingDetail}</p>
        </section>
      )}
      {errorCard}
      {result && !result.ok && (
        <section className="card" aria-label={failLabel}>
          <h3>{failTitle}</h3>
          <p style={{ fontSize: 14 }}>{result.message || "資料待更新。"}</p>
          {skipped && skipped.length > 0 && (
            <ul className="plain">
              {skipped.map((s) => (
                <li key={s.symbol}>
                  {s.name}（{s.symbol}）：{s.message}
                </li>
              ))}
            </ul>
          )}
          {failDetail}
        </section>
      )}
    </>
  );
}
