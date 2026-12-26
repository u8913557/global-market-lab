import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { WATCHLIST } from "./data";
import { fmtInt, fmtPct, fmtPrice, InfoTip } from "./shared";
import {
STRATEGIES,
STRATEGY_GROUPS,
ORDER_STATUS_LABEL,
ORDER_REASON_LABEL
} from "./strategy-shared";
import { STALE, qk } from "./query-keys";

// ---------------------------------------------------------------------------
// Page shell — 單一回測 / 網格搜尋 / Walk-Forward tabs. All tabs stay
// mounted so switching never loses a computed result.
// ---------------------------------------------------------------------------

/* ---------------- Layer 4: schedule card （定時執行排程） ---------------- */

export function StrategyScheduleCard({ embedded = false }: { embedded?: boolean }) {
  const q = useQuery({
    queryKey: qk.strategySchedule(),
    queryFn: () => api.getStrategySchedule({}),
    staleTime: STALE.intraday,
  });
  const d = q.data;
  const body = (
    <>
      {!embedded && (
        <h2>
          定時執行排程
          <InfoTip text="策略引擎內的定期執行排程，下一次執行日期以交易日曆（加權指數歷史交易日）即時推算；目標月份尚無日曆紀錄時以該月第一個週一至週五推估並標示「預估」。" />
        </h2>
      )}
      {q.isLoading ? (
        <p className="sub">載入中…</p>
      ) : q.isError || !d ? (
        <p className="sub">排程資料待更新 — 無法取得交易日曆。</p>
      ) : (
        <>
          <p className="sub">
            今天 {d.today}・最近一個交易日 {d.lastSession ?? "—"}
          </p>
          <div className="tbl-scroll">
          <table className="mini">
            <thead>
              <tr>
                <th>排程</th>
                <th>執行規則</th>
                <th className="r">下一次執行</th>
              </tr>
            </thead>
            <tbody>
              {d.schedules.map((s) => (
                <tr key={s.key}>
                  <td>
                    <b>{s.label}</b>
                  </td>
                  <td>{s.rule}</td>
                  <td className="r">
                    <span className="num">{s.nextDate ?? "—"}</span>
                    {s.nextDate && s.estimated ? (
                      <>
                        {" "}
                        <span className="tag mid">預估</span>
                      </>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          <p className="sub" style={{ marginTop: 8 }}>
            標示「預估」的日期：該月份尚無交易日曆紀錄，先以第一個週一至週五推估（1
            月 1 日元旦除外），其他國定假日未排除，待日曆更新後自動改為實際交易日。
          </p>
          <p className="sub">
            備註：模擬交易頁各策略帳本的三個檢查點（09:05／12:10／13:20）屬模擬交易的排程，不納入回測引擎排程；回測只在你按下執行時跑歷史，不自己排程交易。
          </p>
        </>
      )}
    </>
  );
  return embedded ? (
    body
  ) : (
    <section className="card" aria-label="定時執行排程">
      {body}
    </section>
  );
}

/* ---------------- Layer 4: order book tab （訂單簿） ---------------- */

type OrdersData = ApiResponse<typeof api, "getStrategyOrders">;

const ORDER_STATUS_FILTERS: { value: string; label: string }[] = [
  { value: "", label: "全部狀態" },
  { value: "filled", label: "已成交" },
  { value: "partial", label: "部分成交" },
  { value: "unfilled", label: "未成交" },
  { value: "pending", label: "待成交" },
];

function orderStatusTag(o: OrdersData["orders"][number]) {
  const label = ORDER_STATUS_LABEL[o.status] ?? o.status;
  if (o.status === "filled")
    return <span className="tag good">{label}</span>;
  if (o.status === "partial") return <span className="tag mid">{label}</span>;
  if (o.status === "pending") return <span className="tag ok">{label}</span>;
  const reason = o.reason ? (ORDER_REASON_LABEL[o.reason] ?? o.reason) : "";
  return (
    <span className="tag bad">
      {label}
      {reason ? `（${reason}）` : ""}
    </span>
  );
}

export function OrderBookTab({
  lockedStrategy = null,
}: {
  lockedStrategy?: string | null;
}) {
  type OrderStatus = "filled" | "partial" | "unfilled" | "pending";
  const [strategy, setStrategy] = useState("");
  const [symbol, setSymbol] = useState("");
  const [status, setStatus] = useState<"" | OrderStatus>("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  // Page-level 範本 filter overrides this tab's own strategy filter.
  const effectiveStrategy = lockedStrategy ?? strategy;
  const args: {
    strategy?: string;
    symbol?: string;
    status?: OrderStatus;
    from?: string;
    to?: string;
  } = {};
  if (effectiveStrategy) args.strategy = effectiveStrategy;
  if (symbol) args.symbol = symbol;
  if (status) args.status = status;
  if (from) args.from = from;
  if (to) args.to = to;
  const q = useQuery({
    queryKey: qk.strategyOrders(effectiveStrategy, symbol, status, from, to),
    queryFn: () => api.getStrategyOrders(args),
  });
  const d = q.data;
  const orders = d?.orders ?? [];
  return (
    <section className="card" aria-label="訂單簿">
      <h2>
        訂單簿
        <span className="tag ok nature-tag">回測結果・紙上訂單</span>
        <InfoTip text="四個回測工具執行時自動記錄的紙上模擬訂單：單一回測與回測結果比較全部記錄；網格搜尋只記錄排名第一的最佳組合、Walk-Forward 只記錄最常勝出組合，避免資料爆炸。真實模式開啟時，訂單狀態、手續費、證交稅與滑價成本直接採用引擎的訂單紀錄。" />
      </h2>
      <p className="sub">
        四個回測工具執行時自動記錄的紙上模擬訂單：單一回測與回測結果比較全部記錄；網格搜尋只記排名第一的最佳組合、Walk-Forward
        只記最常勝出組合。
      </p>
      <p className="sub">
        訂單簿保留最近 {fmtInt(d?.retentionLimit ?? 1000)}
        筆，超過時自動刪除最舊的。目前共 {fmtInt(d?.total ?? 0)} 筆
        {d && (effectiveStrategy || symbol || status || from || to)
          ? `，篩選命中 ${fmtInt(d.matched)} 筆`
          : ""}
        。
        {lockedStrategy
          ? "目前依上方範本選單只顯示該範本的訂單，選「全部範本」可看全部。"
          : ""}
      </p>
      <div className="strat-grid" style={{ marginBottom: 10 }}>
        <label className="strat-field">
          <span>範本</span>
          <select
            className="strat-select"
            value={effectiveStrategy}
            disabled={lockedStrategy != null}
            onChange={(e) => setStrategy(e.target.value)}
            aria-label="依範本篩選訂單"
          >
            <option value="">全部範本</option>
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
        </label>
        <label className="strat-field">
          <span>標的</span>
          <select
            className="strat-select"
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
            aria-label="依標的篩選訂單"
          >
            <option value="">全部標的</option>
            <option value="t00">加權指數</option>
            {WATCHLIST.map((s) => (
              <option key={s.code} value={s.code}>
                {s.code} {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="strat-field">
          <span>狀態</span>
          <select
            className="strat-select"
            value={status}
            onChange={(e) => setStatus(e.target.value as "" | OrderStatus)}
            aria-label="依狀態篩選訂單"
          >
            {ORDER_STATUS_FILTERS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="strat-field">
          <span>下單日起</span>
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            aria-label="下單日起"
          />
        </label>
        <label className="strat-field">
          <span>下單日迄</span>
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            aria-label="下單日迄"
          />
        </label>
      </div>
      {q.isLoading ? (
        <p className="sub">載入中…</p>
      ) : q.isError ? (
        <p className="sub">訂單資料讀取失敗，請稍後再試。</p>
      ) : orders.length === 0 ? (
        <p className="sub">
          尚無訂單紀錄 — 先到「單一回測」「網格搜尋」「Walk-Forward」或「回測結果比較」執行一次，訂單會自動記錄在這裡。
        </p>
      ) : (
        <div className="tbl-scroll">
          <table className="hold">
            <thead>
              <tr>
                <th className="r">編號</th>
                <th>策略</th>
                <th>標的</th>
                <th>買／賣</th>
                <th>狀態</th>
                <th className="r">訂單股數</th>
                <th className="r">成交股數</th>
                <th>下單日</th>
                <th>成交日</th>
                <th className="r">成交價</th>
                <th className="r hide-m">手續費</th>
                <th className="r hide-m">證交稅</th>
                <th className="r hide-m">滑價成本</th>
                <th className="hide-m">來源</th>
                <th className="hide-m">備註</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id}>
                  <td className="r num">#{o.id}</td>
                  <td>{o.strategyLabel}</td>
                  <td>
                    <span className="stk-name">{o.symbolName}</span>{" "}
                    <span className="stk-code">
                      {o.symbol === "t00" ? "加權指數" : o.symbol}
                    </span>
                  </td>
                  <td>
                    <span className={o.side === "buy" ? "up" : "down"}>
                      <b>{o.side === "buy" ? "買進" : "賣出"}</b>
                    </span>
                  </td>
                  <td>{orderStatusTag(o)}</td>
                  <td className="r num">{fmtInt(o.orderedShares)}</td>
                  <td className="r num">{fmtInt(o.filledShares)}</td>
                  <td>{o.orderDate}</td>
                  <td>{o.fillDate ?? "—"}</td>
                  <td className="r num">
                    {o.price != null ? fmtPrice(o.price) : "—"}
                  </td>
                  <td className="r num hide-m">{fmtInt(o.commission)}</td>
                  <td className="r num hide-m">{fmtInt(o.tax)}</td>
                  <td className="r num hide-m">{fmtInt(o.slippageCost)}</td>
                  <td className="hide-m">{o.sourceLabel}</td>
                  <td className="hide-m">{o.note || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="sub" style={{ marginTop: 8 }}>
        顯示最新 {fmtInt(orders.length)}
        筆（單次最多 500 筆）。股數欄：加權指數為分數單位，其餘為整數股。
      </p>
    </section>
  );
}

/* ---------------- Layer 4: positions tab （部位） ---------------- */

export function PositionsTab({
  lockedStrategy = null,
}: {
  lockedStrategy?: string | null;
}) {
  const q = useQuery({
    queryKey: qk.strategyPositions(),
    queryFn: () => api.getStrategyPositions({}),
  });
  const d = q.data;
  const allRuns = d?.runs ?? [];
  // Page-level 範本 filter: only the locked template's latest-run
  // positions are shown; 全部範本 shows every template's runs.
  const runs = lockedStrategy
    ? allRuns.filter((r) => r.strategy === lockedStrategy)
    : allRuns;
  const positions = d?.positions ?? [];
  return (
    <div>
      <div className="disclaimer" role="note">
        <b>回測結果・期末快照：</b>以下為策略回測的<b>紙上模擬部位</b>（每個範本最新一次回測的期末持股快照；回測跑完就結束，不延續、不寫入任何帳戶），與今日頁的持有、模擬交易頁的各策略帳本完全分開計算，<b>不可混算</b>。股數與平均成本是回測期末的快照；最新價為即時報價，市值與未實現損益於開啟頁面時以即時報價重算，不是回測結束當天的凍結值。
      </div>
      {q.isLoading ? (
        <section className="card">
          <p className="sub">載入中…</p>
        </section>
      ) : q.isError ? (
        <section className="card">
          <p className="sub">部位資料讀取失敗，請稍後再試。</p>
        </section>
      ) : runs.length === 0 ? (
        <section className="card" aria-label="範本部位">
          <h2>範本部位</h2>
          <p className="sub">
            {lockedStrategy
              ? "上方範本選單選定的範本尚無部位紀錄 — 先以該範本執行一次回測，這裡會顯示它最新一次回測的持股部位；選「全部範本」可看其他範本的部位。"
              : "尚無部位紀錄 — 先執行任一回測工具，這裡會顯示各範本最新一次回測的持股部位。"}
          </p>
        </section>
      ) : (
        runs.map((run) => {
          const rows = positions.filter((p) => p.strategy === run.strategy);
          return (
            <section
              className="card"
              key={run.strategy}
              aria-label={`${run.strategyLabel}部位`}
            >
              <h2>{run.strategyLabel}</h2>
              <p className="sub">
                最新一次回測：{run.sourceLabel}・標的{" "}
                {run.runSymbol === "basket"
                  ? "組合（多檔）"
                  : run.runSymbol === "t00"
                    ? "加權指數"
                    : run.runSymbol}
                {run.runFrom && run.runTo
                  ? `・區間 ${run.runFrom} → ${run.runTo}`
                  : ""}
                {run.paramsNote ? `・${run.paramsNote}` : ""}・訂單{" "}
                {fmtInt(run.orderCount)} 筆・更新{" "}
                {run.updatedAt.slice(0, 10)}
              </p>
              {rows.length === 0 ? (
                <p className="sub">目前無持股（最新一次回測期末未持有）。</p>
              ) : (
                <div className="tbl-scroll">
                  <table className="hold">
                    <thead>
                      <tr>
                        <th>標的</th>
                        <th className="r">股數</th>
                        <th className="r">平均成本</th>
                        <th className="r">最新價</th>
                        <th className="r">市值</th>
                        <th className="r">未實現損益</th>
                        <th className="r">損益率</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((p) => (
                        <tr key={`${p.strategy}-${p.symbol}`}>
                          <td>
                            <span className="stk-name">{p.symbolName}</span>{" "}
                            <span className="stk-code">
                              {p.symbol === "t00" ? "加權指數" : p.symbol}
                            </span>
                          </td>
                          <td className="r num">{fmtInt(p.shares)}</td>
                          <td className="r num">{fmtPrice(p.avgCost)}</td>
                          <td className="r num">
                            {p.latestPrice != null ? (
                              <>
                                {fmtPrice(p.latestPrice)}
                                {p.quoteDate ? (
                                  <span className="stk-code">
                                    {" "}
                                    （{p.quoteDate}）
                                  </span>
                                ) : null}
                              </>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="r num">
                            {p.marketValue != null
                              ? fmtInt(p.marketValue)
                              : "—"}
                          </td>
                          <td
                            className={`r num ${
                              p.unrealizedPnl == null
                                ? ""
                                : p.unrealizedPnl > 0
                                  ? "up"
                                  : p.unrealizedPnl < 0
                                    ? "down"
                                    : ""
                            }`}
                          >
                            {p.unrealizedPnl != null
                              ? fmtInt(p.unrealizedPnl)
                              : "—"}
                          </td>
                          <td
                            className={`r num ${
                              p.unrealizedPct == null
                                ? ""
                                : p.unrealizedPct > 0
                                  ? "up"
                                  : p.unrealizedPct < 0
                                    ? "down"
                                    : ""
                            }`}
                          >
                            {p.unrealizedPct != null
                              ? fmtPct(p.unrealizedPct)
                              : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          );
        })
      )}
    </div>
  );
}
