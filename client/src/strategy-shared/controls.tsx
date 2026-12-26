// strategy-shared/controls — P3 自 strategy-shared.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import type { CSSProperties } from "react";
import { api } from "../api";
import type { ApiResponse } from "../api";
import { fmtInt, fmtPct } from "../shared";
import type { Stats } from "./catalog";

// ---------------------------------------------------------------------------
// Stats + trades
// ---------------------------------------------------------------------------

export function ratio(v: number | null): string {
  return v == null ? "—" : v.toFixed(2);
}

export function rate(v: number | null): string {
  return v == null ? "—" : `${v.toFixed(1)}%`;
}

/** Detailed stats vs benchmark. The four headline figures （總報酬率／
 *  最大回撤／交易次數／命中率， strategy and benchmark alike) live in
 *  the summary boxes above this table, so they are not repeated here. */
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
      label: "年化報酬率（252 交易日換算）",
      a: fmtPct(stats.annualReturnPct),
      b: fmtPct(bench.annualReturnPct),
    },
    { label: "最大回撤持續天數", a: `${stats.maxDrawdownDays} 天`, b: `${bench.maxDrawdownDays} 天` },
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
    <div className="tbl-scroll">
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
    </div>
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
    minHeight: 44,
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
          minHeight: 44,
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
        真實模式（手續費／證交稅／滑價／部分成交／交割規則；預設關閉）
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
            開啟後「手續費率」欄位由成本模型取代，報酬改為已計成本的淨報酬；
            交割{settlementRule === "loose" ? "寬鬆：賣出款項可立即用於買進" : "嚴格 T+2：賣出款項 2 個交易日後才可用"}。
            費率與規則細節見頁首「交易規則」。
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
        <div className="note">買進與賣出皆收</div>
      </div>
      <div className="pf-box">
        <div className="lab">總證交稅</div>
        <div className="val num">{fmtInt(costs.totalTax)} 元</div>
        <div className="note">只在賣出時收</div>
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
        <div className="note">淨報酬率 {fmtPct(costs.netReturnPct)}</div>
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
