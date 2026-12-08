import { useEffect, useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { api, type ApiRequest, type ApiResponse } from "./api";
import { WATCHLIST } from "./data";
import { fmtInt, fmtPct } from "./shared";
import {
type StrategyKey,
type RangeKey,
STRATEGIES,
SIGNAL_STRATEGY_KEYS,
DEFAULT_BASKET,
DEFAULT_WEIGHTS,
isoOf,
yearsAgoIso,
rangeNote,
ratio,
rate,
chgText,
RealModeControls,
type SettlementRule,
type RewardWeightsState,
DEFAULT_REWARD_WEIGHTS,
rewardArgsOf,
RewardWeightsControls,
type AppliedParams,
FIELDS
} from "./strategy-shared";

// ---------------------------------------------------------------------------
// Strategy comparison tab （策略比較） — phase 4: every library
// template over one symbol / one period with default parameters,
// side by side, sortable by any metric; a row drills into the
// single-backtest tab with the same configuration.
// ---------------------------------------------------------------------------

type CompareResult = ApiResponse<typeof api, "runStrategyComparison">;
type CompareArgs = ApiRequest<typeof api, "runStrategyComparison">;
type CompareRow = CompareResult["rows"][number];
type CompareSortKey =
  | "totalReturn"
  | "sharpe"
  | "maxDrawdown"
  | "winRate"
  | "trades"
  | "benchmark"
  | "excess"
  | "reward";

function compareMetric(row: CompareRow, key: CompareSortKey): number | null {
  switch (key) {
    case "totalReturn":
      return row.totalReturnPct;
    case "reward":
      return row.rewardScore;
    case "sharpe":
      return row.sharpe;
    case "maxDrawdown":
      return row.maxDrawdownPct;
    case "winRate":
      return row.winRatePct;
    case "trades":
      return row.tradeCount;
    case "benchmark":
      return row.benchmarkReturnPct;
    case "excess":
      return row.totalReturnPct != null && row.benchmarkReturnPct != null
        ? row.totalReturnPct - row.benchmarkReturnPct
        : null;
  }
}

export function StrategyComparison({
  onDrill,
  lockedStrategy = null,
}: {
  onDrill: (a: Omit<AppliedParams, "nonce">) => void;
  lockedStrategy?: StrategyKey | null;
}) {
  const [cSymbol, setCSymbol] = useState("0050");
  const [cRange, setCRange] = useState<RangeKey>("1y");
  const [cFrom, setCFrom] = useState(yearsAgoIso(1));
  const [cTo, setCTo] = useState(isoOf(new Date()));
  const [cCash, setCCash] = useState("1000000");
  const [cFee, setCFee] = useState("0");
  const [cRealMode, setCRealMode] = useState(false);
  const [cFeeDisc, setCFeeDisc] = useState("0.6");
  const [cSlipBps, setCSlipBps] = useState("5");
  const [cVolPct, setCVolPct] = useState("2.5");
  const [cSettlementRule, setCSettlementRule] =
    useState<SettlementRule>("loose");
  const [cRewardW, setCRewardW] = useState<RewardWeightsState>(
    DEFAULT_REWARD_WEIGHTS,
  );
  const [cSelected, setCSelected] = useState<StrategyKey[]>(
    STRATEGIES.map((s) => s.key),
  );
  const [sortKey, setSortKey] = useState<CompareSortKey>("totalReturn");
  const [sortDesc, setSortDesc] = useState(true);
  // Page-level 範本 filter: a locked template narrows the comparison
  // to that one strategy (selection chips frozen); 全部範本 restores
  // the full library selection.
  useEffect(() => {
    if (lockedStrategy) setCSelected([lockedStrategy]);
    else setCSelected(STRATEGIES.map((s) => s.key));
  }, [lockedStrategy]);

  const cmpMut = useMutation({
    mutationFn: async (args: CompareArgs) =>
      await api.runStrategyComparison(args),
  });

  const buildArgs = (): CompareArgs => {
    const today = isoOf(new Date());
    const from =
      cRange === "custom"
        ? cFrom
        : cRange === "all"
          ? "1999-01-05"
          : cRange === "3y"
            ? yearsAgoIso(3)
            : cRange === "5y"
              ? yearsAgoIso(5)
              : yearsAgoIso(1);
    const to = cRange === "custom" ? cTo : today;
    const cash = Number(cCash);
    const fee = Number(cFee);
    const disc = Number(cFeeDisc);
    const slip = Number(cSlipBps);
    const vol = Number(cVolPct);
    return {
      symbol: cSymbol,
      strategies: cSelected,
      from,
      to,
      initCash: Number.isFinite(cash) && cash > 0 ? cash : undefined,
      feePct: Number.isFinite(fee) && fee >= 0 ? fee : undefined,
      realMode: cRealMode,
      feeDiscount:
        Number.isFinite(disc) && disc >= 0 && disc <= 1 ? disc : undefined,
      slippageBps: Number.isFinite(slip) && slip >= 0 ? slip : undefined,
      volumeLimitPct: Number.isFinite(vol) && vol > 0 ? vol : undefined,
      settlementRule: cSettlementRule,
      ...rewardArgsOf(cRewardW),
    };
  };

  const result = cmpMut.data;
  const sortedRows = useMemo(() => {
    if (!result?.ok) return [];
    // A result computed before the page filter changed may hold
    // other strategies' rows — hide everything but the locked one.
    const rows = lockedStrategy
      ? result.rows.filter((r) => r.strategy === lockedStrategy)
      : [...result.rows];
    rows.sort((a, b) => {
      if (a.ok !== b.ok) return a.ok ? -1 : 1;
      const va = compareMetric(a, sortKey);
      const vb = compareMetric(b, sortKey);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      return sortDesc ? vb - va : va - vb;
    });
    return rows;
  }, [result, sortKey, sortDesc, lockedStrategy]);

  const toggleSort = (key: CompareSortKey) => {
    if (key === sortKey) {
      setSortDesc((d) => !d);
    } else {
      setSortKey(key);
      setSortDesc(true);
    }
  };

  const drill = (row: CompareRow) => {
    const key = row.strategy as StrategyKey;
    onDrill({
      symbol: cSymbol,
      strategy: key,
      params: {},
      stopEnabled: SIGNAL_STRATEGY_KEYS.has(key) ? true : false,
      dcaFreq: "monthly",
      basket: key === "rotation" ? [...DEFAULT_BASKET] : undefined,
      weights:
        key === "rebalance"
          ? DEFAULT_WEIGHTS.map((w) => ({ ...w }))
          : undefined,
      rebalanceFreq: "monthly",
      allowOddLot: false,
      useAdjusted: true,
      realMode: cRealMode,
      feeDiscount: cFeeDisc,
      slippageBps: cSlipBps,
      volumeLimitPct: cVolPct,
      settlementRule: cSettlementRule,
      reward: cRewardW,
    });
  };

  const sortHeader = (key: CompareSortKey, label: string) => (
    <th className="r">
      <button
        type="button"
        onClick={() => toggleSort(key)}
        aria-label={`依${label}排序`}
        style={{
          background: "none",
          border: "none",
          cursor: "pointer",
          font: "inherit",
          color: "inherit",
          padding: 0,
          minHeight: 0,
          fontWeight: sortKey === key ? 900 : undefined,
        }}
      >
        {label}
        {sortKey === key ? (sortDesc ? " ↓" : " ↑") : ""}
      </button>
    </th>
  );

  return (
    <div>
      <section className="card" aria-label="策略比較設定">
        <h2>策略比較</h2>
        <p className="sub">
          同一標的、同一期間，一次跑完策略庫的全部策略（或勾選的子集），全部使用各策略的預設參數並排比較。
          訊號策略套用預設停損 8%／停利 15%；ETF 輪動用預設組合（0050、0056、00878、00919、006208）、
          再平衡用預設權重（0050 60%／00679B 40%、每月）；股息再投入只在標的有行事曆配息紀錄時計算。
          點任一列可到單一回測看該策略的完整結果（同組設定）。
        </p>
        <div className="strat-grid">
          <label className="strat-field">
            <span>標的</span>
            <select
              className="strat-select"
              value={cSymbol}
              onChange={(e) => setCSymbol(e.target.value)}
              aria-label="比較標的"
            >
              <option value="t00">加權指數（TAIEX）</option>
              {WATCHLIST.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.code} {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="strat-field">
            <span>起始資金（元）</span>
            <input
              {...FIELDS.runStrategyComparison.initCash}
              className="wide"
              type="number"
              value={cCash}
              onChange={(e) => setCCash(e.target.value)}
              aria-label="比較起始資金"
            />
          </label>
          <label className="strat-field">
            <span>手續費率（%）</span>
            <input
              {...FIELDS.runStrategyComparison.feePct}
              type="number"
              value={cFee}
              onChange={(e) => setCFee(e.target.value)}
              aria-label="比較手續費率（%）"
            />
          </label>
        </div>
        <RealModeControls
          realMode={cRealMode}
          onRealMode={setCRealMode}
          feeDiscount={cFeeDisc}
          onFeeDiscount={setCFeeDisc}
          slippageBps={cSlipBps}
          onSlippageBps={setCSlipBps}
          volumeLimitPct={cVolPct}
          onVolumeLimitPct={setCVolPct}
          settlementRule={cSettlementRule}
          onSettlementRule={setCSettlementRule}
          prefix="比較"
          fields={FIELDS.runStrategyComparison as unknown as Record<string, object>}
        />
        <RewardWeightsControls
          value={cRewardW}
          onChange={setCRewardW}
          prefix="比較"
          fields={FIELDS.runStrategyComparison as unknown as Record<string, object>}
        />
        <div className="strat-field" style={{ marginTop: 6 }}>
          <span>
            納入比較的策略（已選 {cSelected.length} 種）
            {lockedStrategy
              ? "・已依上方範本選單鎖定為單一範本，選「全部範本」可解除"
              : ""}
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {STRATEGIES.map((s) => {
              const on = cSelected.includes(s.key);
              return (
                <button
                  key={s.key}
                  type="button"
                  className={`date-chip${on ? " on" : ""}`}
                  aria-pressed={on}
                  disabled={lockedStrategy != null}
                  onClick={() =>
                    setCSelected((prev) =>
                      prev.includes(s.key)
                        ? prev.filter((k) => k !== s.key)
                        : [...prev, s.key],
                    )
                  }
                >
                  {s.label}
                </button>
              );
            })}
          </div>
        </div>
        <div className="strat-grid">
          <div className="strat-field">
            <span>日期範圍</span>
            <div className="seg segwrap" role="group" aria-label="比較日期範圍">
              {(
                [
                  ["1y", "近 1 年"],
                  ["3y", "近 3 年"],
                  ["5y", "近 5 年"],
                  ["all", "完整歷史"],
                  ["custom", "自訂"],
                ] as Array<[RangeKey, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={cRange === key ? "on" : ""}
                  aria-pressed={cRange === key}
                  onClick={() => setCRange(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {cRange === "custom" && (
            <>
              <label className="strat-field">
                <span>起始日期</span>
                <input
                  type="date"
                  value={cFrom}
                  onChange={(e) => setCFrom(e.target.value)}
                  aria-label="比較起始日期"
                />
              </label>
              <label className="strat-field">
                <span>結束日期</span>
                <input
                  type="date"
                  value={cTo}
                  onChange={(e) => setCTo(e.target.value)}
                  aria-label="比較結束日期"
                />
              </label>
            </>
          )}
          <button
            type="button"
            className="refresh-btn"
            style={{ padding: "8px 22px", fontSize: 14 }}
            disabled={cmpMut.isPending || cSelected.length === 0}
            onClick={() => cmpMut.mutate(buildArgs())}
          >
            {cmpMut.isPending ? "計算中…" : "執行策略比較"}
          </button>
        </div>
        <p className="sub" style={{ marginTop: 8, marginBottom: 0 }}>
          {rangeNote(cSymbol)}
          {cSymbol !== "t00" &&
            "。個股資料範圍較短，區間會收斂到實際資料範圍；ETF 輪動與再平衡用各自的預設組合，期間以成分資料為準。"}
        </p>
      </section>

      {cmpMut.isPending && !result && (
        <section className="card" aria-label="策略比較計算中">
          <p style={{ fontSize: 14 }}>
            策略比較計算中…（逐一策略以預設參數即時計算，組合策略還需載入成分資料）
          </p>
        </section>
      )}

      {result && !result.ok && (
        <section className="card" aria-label="策略比較無法執行">
          <h3>尚無法完成策略比較</h3>
          <p style={{ fontSize: 14 }}>{result.message || "資料待更新。"}</p>
        </section>
      )}

      {result?.ok && (
        <>
          <section className="card" aria-label="策略比較結果">
            <h3>
              {result.name}
              {result.isIndex ? "" : `（${result.symbol}）`}・策略比較
            </h3>
            <p className="sub">
              實際區間 {result.runFrom} 至 {result.runTo}（{result.sessions}{" "}
              個交易日）・耗時 {(result.elapsedMs / 1000).toFixed(1)} 秒・
              點欄位標題可依該指標排序・點任一列到單一回測看完整結果
            </p>
            {lockedStrategy != null && sortedRows.length === 0 && (
              <p style={{ fontSize: 14 }}>
                先前這次比較沒有納入目前鎖定的範本，其他範本的列已依鎖定隱藏；重新執行策略比較即可產生它的結果。
              </p>
            )}
            <div style={{ overflowX: "auto" }}>
              <table className="hold">
                <thead>
                  <tr>
                    <th>策略</th>
                    {sortHeader("totalReturn", "總報酬率")}
                    {sortHeader("sharpe", "Sharpe")}
                    {sortHeader("maxDrawdown", "最大回撤")}
                    {sortHeader("winRate", "勝率")}
                    {sortHeader("trades", "交易次數")}
                    {sortHeader("benchmark", "基準報酬")}
                    {sortHeader("excess", "超額報酬")}
                    {sortHeader("reward", "獎勵分數")}
                    {sortedRows.some((r) => r.costs) && (
                      <th className="r">總成本（元）</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {sortedRows.map((row) => {
                    const excess = compareMetric(row, "excess");
                    return (
                      <tr
                        key={row.strategy}
                        onClick={() => drill(row)}
                        style={{ cursor: "pointer" }}
                        title="到單一回測看這個策略"
                      >
                        <td>
                          <span className="stk-name">{row.label}</span>
                          <span className="div-note">
                            {row.group}・{row.paramsNote}
                          </span>
                          {!row.ok && (
                            <span className="div-note">{row.message}</span>
                          )}
                        </td>
                        <td className={`r num ${chgText(row.totalReturnPct)}`}>
                          {row.totalReturnPct != null
                            ? fmtPct(row.totalReturnPct)
                            : "—"}
                        </td>
                        <td className="r num">{ratio(row.sharpe)}</td>
                        <td className="r num">
                          {row.maxDrawdownPct != null
                            ? fmtPct(row.maxDrawdownPct)
                            : "—"}
                        </td>
                        <td className="r num">{rate(row.winRatePct)}</td>
                        <td className="r num">{row.ok ? row.tradeCount : "—"}</td>
                        <td className={`r num ${chgText(row.benchmarkReturnPct)}`}>
                          {row.benchmarkReturnPct != null
                            ? fmtPct(row.benchmarkReturnPct)
                            : "—"}
                        </td>
                        <td className={`r num ${chgText(excess)}`}>
                          {excess != null ? fmtPct(excess) : "—"}
                        </td>
                        <td className={`r num ${chgText(row.rewardScore)}`}>
                          {row.rewardScore != null
                            ? row.rewardScore.toFixed(2)
                            : "—"}
                        </td>
                        {sortedRows.some((r) => r.costs) && (
                          <td className="r num">
                            {row.costs ? fmtInt(row.costs.totalCosts) : "—"}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="sub" style={{ marginTop: 8, marginBottom: 0 }}>
              基準報酬＝同標的同期間的買進持有（組合策略為同組合買進持有）；
              超額報酬＝策略總報酬率 − 基準報酬。
              獎勵分數＝年化報酬 − 回撤／波動／換手懲罰 − 交易成本 ＋
              股息現金流獎勵（權重見設定區），與總報酬的排序可能不同；
              點任一列到單一回測可看該策略的獎勵拆解。
              {sortedRows.some((r) => r.costs) &&
                "真實模式：總報酬率為已計成本的淨報酬，總成本＝手續費＋證交稅＋滑價成本（基準同樣套用成本模型）。"}
              交易次數：訊號策略計已平倉交易、
              定期定額計買進次數、股息再投入計買進（含再投入）次數、ETF 輪動計持有區間數、
              再平衡計調整筆數。勝率只計已平倉交易，沒有平倉交易的策略顯示 —。
            </p>
          </section>

          <div className="disclaimer">
            本頁為紙上模擬研究：全部策略以預設參數在歷史資料上計算，
            並排比較只描述歷史結果，不代表未來績效，不構成任何買賣建議。
          </div>
        </>
      )}
    </div>
  );
}
