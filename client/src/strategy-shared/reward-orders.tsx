// strategy-shared/reward-orders — P3 自 strategy-shared.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import type { ApiResponse } from "../api";
import { WATCHLIST } from "../data";
import { fmtInt, fmtPct, fmtPrice } from "../shared";
import { STALE, qk } from "../query-keys";
import type { Backtest } from "./catalog";
import { ORDER_REASON_LABEL, ORDER_STATUS_LABEL, chgText } from "./controls";
import type { StratOrder } from "./controls";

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
        預設權重未經回測驗證；調整後重跑即以新權重計分。公式見頁首「獎勵函數」。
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
      <div className="tbl-scroll">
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
    </div>
  );
}

/** The reward-function explainer card at the top of the strategy
 *  page: formula, weights, data basis and honest limits. */
export function RewardExplainerCard({ embedded = false }: { embedded?: boolean }) {
  const body = (
    <>
      {!embedded && <h2>獎勵函數（FinRL 風格・多目標評分）</h2>}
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
          1.0——只是起點，未經回測驗證；可在上方共用設定調整後重跑。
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
          Walk-Forward（樣本外摘要的平均獎勵分數）、回測結果比較（可排序的獎勵分數欄，
          點列進單一回測看拆解）。
        </li>
      </ul>
    </>
  );
  return embedded ? (
    body
  ) : (
    <section className="card" aria-label="獎勵函數說明">
      {body}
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
    <div className="tbl-scroll">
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

export function TradingRulesCard({ embedded = false }: { embedded?: boolean }) {
  const [symbol, setSymbol] = useState("00662");
  const rulesQ = useQuery({
    queryKey: qk.tradingRules(symbol),
    queryFn: async () => await api.getTradingRules({ symbol }),
    staleTime: STALE.intraday,
  });
  const r = rulesQ.data;
  const body = (
    <>
      {!embedded && <h2>交易規則</h2>}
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
            <div className="tbl-scroll">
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
            </div>
          )}
          <p className="sub" style={{ marginBottom: 0 }}>
            還原方式：分割按比例回調除息／分割日之前的價格，除息按每股金額回調；
            回測預設使用還原後價格，可在各工具關閉改用原始價格。
            006208 的 1 拆 7 尚未生效（受益人會議 2026-12-18），不列入調整。
            股息再投入策略只還原分割、配息另以現金模型計算，避免重複計算。
          </p>
        </>
      )}
    </>
  );
  return embedded ? (
    body
  ) : (
    <section className="card" aria-label="交易規則">
      {body}
    </section>
  );
}
