import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type ApiRequest, type ApiResponse } from "./api";
import { fmtInt, fmtPct } from "./shared";
import {
type StrategyKey,
type RangeKey,
STRATEGIES,
STRATEGY_GROUPS,
SIGNAL_STRATEGY_KEYS,
DEFAULT_BASKET,
DEFAULT_WEIGHTS,
isoOf,
yearsAgoIso,
rangeNote,
ratio,
rate,
chgText,
pts,
DateRangeControls,
rangeDates,
sharedArgsOf,
type SharedBacktestSettings,
type AppliedParams,
ResultStateCards,
} from "./strategy-shared";
import { qk } from "./query-keys";

// ---------------------------------------------------------------------------
// Strategy comparison tab （回測結果比較） — phase 4: every library
// template over one symbol / one period with default parameters,
// side by side, sortable by any metric; a row drills into the
// single-backtest tab with the same configuration.
// ---------------------------------------------------------------------------

type CompareResult = ApiResponse<typeof api, "runStrategyComparison">;
type CompareArgs = ApiRequest<typeof api, "runStrategyComparison">;
type CompareRow = CompareResult["rows"][number];
type CompareSortKey =
  | "totalReturn"
  | "annualReturn"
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
    case "annualReturn":
      return row.annualReturnPct;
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
  shared,
}: {
  onDrill: (a: Omit<AppliedParams, "nonce">) => void;
  lockedStrategy?: StrategyKey | null;
  shared: SharedBacktestSettings;
}) {
  const queryClient = useQueryClient();
  const cSymbol = shared.symbol;
  const [cRange, setCRange] = useState<RangeKey>("1y");
  const [cFrom, setCFrom] = useState(yearsAgoIso(1));
  const [cTo, setCTo] = useState(isoOf(new Date()));
  const [cSelected, setCSelected] = useState<StrategyKey[]>(
    STRATEGIES.map((s) => s.key),
  );
  const [sortKey, setSortKey] = useState<CompareSortKey>("totalReturn");
  const [sortDesc, setSortDesc] = useState(true);
  const [cmpError, setCmpError] = useState("");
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
    onMutate: () => setCmpError(""),
    onSuccess: (data) => {
      setCmpError("");
      if (data.archivedCount > 0) {
        void queryClient.invalidateQueries({ queryKey: qk.backtestArchive() });
      }
    },
    onError: (e) =>
      setCmpError(e instanceof Error ? e.message : "請稍後再試。"),
  });

  const buildArgs = (): CompareArgs => {
    const { from, to } = rangeDates(cRange, cFrom, cTo);
    const sharedArgs = sharedArgsOf(shared);
    return {
      symbol: cSymbol,
      strategies: cSelected,
      from,
      to,
      initCash: sharedArgs.initCash,
      feePct: sharedArgs.feePct,
      realMode: sharedArgs.realMode,
      feeDiscount: sharedArgs.feeDiscount,
      slippageBps: sharedArgs.slippageBps,
      volumeLimitPct: sharedArgs.volumeLimitPct,
      settlementRule: sharedArgs.settlementRule,
      rewardDrawdownWeight: sharedArgs.rewardDrawdownWeight,
      rewardVolatilityWeight: sharedArgs.rewardVolatilityWeight,
      rewardCostWeight: sharedArgs.rewardCostWeight,
      rewardTurnoverWeight: sharedArgs.rewardTurnoverWeight,
      rewardCashflowWeight: sharedArgs.rewardCashflowWeight,
      rangeKey: cRange,
      archive: true,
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
      realMode: shared.realMode,
      feeDiscount: shared.feeDiscount,
      slippageBps: shared.slippageBps,
      volumeLimitPct: shared.volumeLimitPct,
      settlementRule: shared.settlementRule,
      reward: shared.reward,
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
      <section className="card" aria-label="回測結果比較設定">
        <h2>回測結果比較</h2>
        <p className="sub">
          同一標的、同一期間，一次跑完全部範本（或勾選的子集），全部使用各範本的預設參數並排比較。
          訊號策略套用預設停損 8%／停利 15%；ETF 輪動用預設組合（0050、0056、00878、00919、006208）、
          再平衡用預設權重（0050 60%／00679B 40%、每月）；股息再投入只在標的有行事曆配息紀錄時計算。
          點任一列可到單一回測看該策略的完整結果（同組設定）。
          可選近 1／3／5／10／20 年或完整歷史期間；執行後每個範本的結果都會自動存檔到「回測比較」。
        </p>
        <div className="strat-field" style={{ marginTop: 6 }}>
          <span>
            納入比較的範本（已選 {cSelected.length} 種）
            {lockedStrategy
              ? "・已依上方範本選單鎖定為單一範本，選「全部範本」可解除"
              : ""}
          </span>
          {STRATEGY_GROUPS.map((g) => (
            <div
              key={g}
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 6,
                alignItems: "center",
                marginTop: 6,
              }}
            >
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: "var(--dim)",
                  minWidth: 72,
                }}
              >
                {g}
              </span>
              {STRATEGIES.filter((s) => s.group === g).map((s) => {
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
          ))}
        </div>
        <div className="strat-grid">
          <DateRangeControls
            range={cRange}
            onRange={setCRange}
            fromDate={cFrom}
            onFromDate={setCFrom}
            toDate={cTo}
            onToDate={setCTo}
            label="比較"
          />
          <button
            type="button"
            className="refresh-btn"
            style={{ padding: "8px 22px", fontSize: 14 }}
            disabled={cmpMut.isPending || cSelected.length === 0}
            onClick={() => cmpMut.mutate(buildArgs())}
          >
            {cmpMut.isPending ? "計算中…" : "執行回測結果比較"}
          </button>
        </div>
        <p className="sub" style={{ marginTop: 8, marginBottom: 0 }}>
          {rangeNote(cSymbol)}
          {cSymbol !== "t00" &&
            "。個股資料範圍較短，區間會收斂到實際資料範圍；ETF 輪動與再平衡用各自的預設組合，期間以成分資料為準。"}
        </p>
      </section>

      <ResultStateCards
        isPending={cmpMut.isPending}
        result={result}
        pendingLabel="回測結果比較計算中"
        pendingDetail="回測結果比較計算中…（逐一策略以預設參數即時計算，組合策略還需載入成分資料）"
        failLabel="回測結果比較無法執行"
        failTitle="尚無法完成回測結果比較"
        errorCard={
          cmpError ? (
            <section className="card" role="alert" aria-label="回測結果比較執行失敗">
              <h3>回測結果比較執行失敗</h3>
              <p style={{ fontSize: 14, color: "var(--up)" }}>
                {cmpError}
                {result?.ok && "下方為上一次成功計算的結果，並非本次執行結果。"}
              </p>
            </section>
          ) : undefined
        }
      />

      {result?.ok && (
        <>
          <section className="card" aria-label="回測結果比較結果">
            <h3>
              {result.name}
              {result.isIndex ? "" : `（${result.symbol}）`}・回測結果比較
            </h3>
            <p className="sub">
              實際區間 {result.runFrom} 至 {result.runTo}（{result.sessions}{" "}
              個交易日）・耗時 {(result.elapsedMs / 1000).toFixed(1)} 秒・
              點欄位標題可依該指標排序・點任一列到單一回測看完整結果
              {result.archivedCount > 0 &&
                `・已自動存檔 ${result.archivedCount} 筆到回測比較`}
            </p>
            {lockedStrategy != null && sortedRows.length === 0 && (
              <p style={{ fontSize: 14 }}>
                先前這次比較沒有納入目前鎖定的範本，其他範本的列已依鎖定隱藏；重新執行回測結果比較即可產生它的結果。
              </p>
            )}
            <div className="tbl-scroll">
              <table className="hold">
                <thead>
                  <tr>
                    <th>策略</th>
                    {sortHeader("totalReturn", "總報酬率")}
                    {sortHeader("annualReturn", "年化報酬")}
                    {sortHeader("sharpe", "Sharpe")}
                    {sortHeader("maxDrawdown", "最大回撤")}
                    {sortHeader("winRate", "命中率")}
                    {sortHeader("trades", "交易次數")}
                    {sortHeader("benchmark", "基準報酬")}
                    {sortHeader("excess", "超額報酬")}
                    {sortHeader("reward", "獎勵分數（百分點）")}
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
                        <td className={`r num ${chgText(row.annualReturnPct)}`}>
                          {row.annualReturnPct != null
                            ? fmtPct(row.annualReturnPct)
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
                            ? pts(row.rewardScore)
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
              獎勵分數（百分點）與總報酬的排序可能不同，公式見頁首「獎勵函數」；
              點任一列到單一回測可看該策略的獎勵拆解。
              {sortedRows.some((r) => r.costs) &&
                "真實模式：總報酬率為已計成本的淨報酬（基準同樣套用成本模型）。"}
              交易次數：訊號策略計已平倉交易、
              定期定額計買進次數、股息再投入計買進（含再投入）次數、ETF 輪動計持有區間數、
              再平衡計調整筆數。命中率只計已平倉交易，沒有平倉交易的策略顯示 —。
            </p>
          </section>

          <div className="disclaimer">
            本頁為紙上模擬研究：全部範本以預設參數在歷史資料上計算，
            並排比較只描述歷史結果，不代表未來績效，不構成任何買賣建議。
          </div>
        </>
      )}
    </div>
  );
}
