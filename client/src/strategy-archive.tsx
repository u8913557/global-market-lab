import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { fmtInt, fmtPct } from "./shared";
import {
DEFAULT_BASKET,
DEFAULT_PARAMS,
DEFAULT_WEIGHTS,
STRATEGIES,
STRATEGY_GROUPS,
chgText,
rangeDates,
ratio,
rate,
sharedArgsOf,
type RangeKey,
type RunArgs,
type SharedBacktestSettings,
type StrategyKey,
} from "./strategy-shared";

// ---------------------------------------------------------------------------
// 回測比較 (backtest archive, 2026-12-14): every explicitly-run
// template backtest — 單一回測 one template at a time and each
// 回測結果比較 row — is archived automatically; this tab lists the
// archive and compares runs side by side across templates and
// periods. The progress matrix tracks which of the 12 templates
// have a genuine run （實際區間接近所選期間） for each of the six
// date-range presets the backtest tools offer （近 1 / 3 / 5 / 10 /
// 20 年 and 完整歷史自 1999-01-05 起； 自訂期間 stays list-only).
// A cell's one-tap run executes right here — TAIEX, the shell's
// current shared settings and the template's default parameters,
// archived on finish — without jumping to the tools; a completed
// cell offers 重測 to re-run the same way, and the newest archive
// then takes over the cell. The two portfolio templates carry a
// data-coverage limit from the server (basketCoverage: ETF 輪動
// members' backfilled daily bars start 2023-01-03, ~3.9 years at
// most; 再平衡 members 0050 / 00679B are backfilled to 2017, so
// 近 1 / 3 / 5 年 run in full while 近 10 / 20 年 — whose start
// predates 00679B's 2017-01-17 listing — stay 資料不足）: a period
// whose requested start predates the basket's earliest member
// data is labeled with that date / longest reachable span and its
// one-tap run is disabled, since no run could ever complete it —
// a converged archive never counts as completing such a period.
// Exact-duplicate archives
// (same template, period, window and metrics) merge into one list
// row naming the duplicates; nothing is deleted automatically.
// The shell hides its page-level template selector in this group:
// the matrix and side-by-side comparison always show all 12
// templates, while the list's own 存檔範本 filter only narrows the
// archive rows below.
// ---------------------------------------------------------------------------

type ArchiveRow = ApiResponse<typeof api, "getBacktestArchive">["rows"][number];
type BasketCoverage =
  ApiResponse<typeof api, "getBacktestArchive">["basketCoverage"][number];

const MAX_COMPARE = 12;

/** The six preset periods of the progress matrix — the same
 *  date-range options as the backtest tools, minus 自訂. */
export type ArchiveRangeKey = Exclude<RangeKey, "custom">;

const PERIODS: Array<{
  key: ArchiveRangeKey;
  label: string;
  /** One-tap run button text. */
  runLabel: string;
  /** An archive only counts as completing the period when the
   *  actual window really spans (nearly) that long — individual
   *  stocks and baskets converge to their short history. */
  minDays: number;
}> = [
  { key: "1y", label: "近 1 年", runLabel: "跑 1 年", minDays: 330 },
  { key: "3y", label: "近 3 年", runLabel: "跑 3 年", minDays: 1000 },
  { key: "5y", label: "近 5 年", runLabel: "跑 5 年", minDays: 1700 },
  { key: "10y", label: "近 10 年", runLabel: "跑 10 年", minDays: 3500 },
  { key: "20y", label: "近 20 年", runLabel: "跑 20 年", minDays: 6900 },
  {
    key: "all",
    label: "完整歷史",
    runLabel: "跑完整歷史",
    minDays: 9000,
  },
];

const PERIOD_MIN_DAYS = new Map(PERIODS.map((p) => [p.key, p.minDays]));

function fmtArchivedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

function actualYears(row: ArchiveRow): string {
  return `${(row.periodDays / 365.25).toFixed(1)} 年`;
}

function isShortForRange(row: ArchiveRow): boolean {
  const min = PERIOD_MIN_DAYS.get(row.rangeKey as ArchiveRangeKey);
  return min != null && row.periodDays < min;
}

export function BacktestArchiveTab({
  shared,
  onGoSingle,
}: {
  /** The shell's current 共用設定 — matrix runs use it as-is. */
  shared: SharedBacktestSettings;
  onGoSingle: () => void;
}) {
  const queryClient = useQueryClient();
  const q = useQuery({
    queryKey: ["backtestArchive"],
    queryFn: () => api.getBacktestArchive({ limit: 500 }),
  });
  const rows = useMemo(() => q.data?.rows ?? [], [q.data]);
  const total = q.data?.total ?? 0;
  const coverageByStrategy = useMemo(() => {
    const m = new Map<string, BasketCoverage>();
    for (const c of q.data?.basketCoverage ?? []) m.set(c.strategy, c);
    return m;
  }, [q.data]);

  const [strategyFilter, setStrategyFilter] = useState("");
  const [rangeFilter, setRangeFilter] = useState("");
  const [latestOnly, setLatestOnly] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [confirmDelete, setConfirmDelete] = useState<number | "selected" | null>(
    null,
  );
  const [notice, setNotice] = useState("");
  const [runNotice, setRunNotice] = useState("");
  const [runningKey, setRunningKey] = useState("");

  const deleteMut = useMutation({
    mutationFn: async (ids: number[]) => await api.deleteBacktestArchive({ ids }),
    onSuccess: (data, ids) => {
      setNotice(data.message);
      setSelected((prev) => prev.filter((id) => !ids.includes(id)));
      setConfirmDelete(null);
      void queryClient.invalidateQueries({ queryKey: ["backtestArchive"] });
    },
    onError: (e) =>
      setNotice(e instanceof Error ? e.message : "刪除失敗，請稍後再試。"),
  });

  /** One-tap matrix run / 重測： execute in place with the current
   *  shared settings + template default parameters on the TAIEX
   *  (the same arguments the old jump-to-single run used) and
   *  archive the result; the cell then shows the newest archive. */
  const runMut = useMutation({
    mutationFn: async (vars: {
      strategy: StrategyKey;
      strategyLabel: string;
      period: (typeof PERIODS)[number];
      prevId?: number;
    }) => {
      const num = (key: string): number | undefined => {
        const v = Number(DEFAULT_PARAMS[key]);
        return Number.isFinite(v) ? v : undefined;
      };
      const { from, to } = rangeDates(vars.period.key, "", "");
      const args: RunArgs = {
        symbol: "t00",
        strategy: vars.strategy,
        fastPeriod: num("fastPeriod"),
        slowPeriod: num("slowPeriod"),
        rsiPeriod: num("rsiPeriod"),
        rsiEntry: num("rsiEntry"),
        rsiExit: num("rsiExit"),
        macdFast: num("macdFast"),
        macdSlow: num("macdSlow"),
        macdSignal: num("macdSignal"),
        bbPeriod: num("bbPeriod"),
        bbMult: num("bbMult"),
        dcaAmount: num("dcaAmount"),
        momentumPeriod: num("momentumPeriod"),
        mrPeriod: num("mrPeriod"),
        mrThreshold: num("mrThreshold"),
        stopLossPct: num("stopLossPct"),
        takeProfitPct: num("takeProfitPct"),
        rotationPeriod: num("rotationPeriod"),
        gpEntry: num("gpEntry"),
        gpExit: num("gpExit"),
        stopEnabled: false,
        dcaFreq: "monthly",
        basket: DEFAULT_BASKET,
        weights: DEFAULT_WEIGHTS.map((w) => ({
          symbol: w.symbol,
          weightPct: Number(w.pct) || 0,
        })),
        rebalanceFreq: "monthly",
        ...sharedArgsOf({ ...shared, symbol: "t00" }),
        from,
        to,
        rangeKey: vars.period.key,
        archive: true,
      };
      return await api.runStrategyBacktest(args);
    },
    onMutate: (vars) => {
      setRunningKey(`${vars.strategy}|${vars.period.key}`);
      setRunNotice(
        `執行中：${vars.strategyLabel}・${vars.period.label}（加權指數、目前共用設定與範本預設參數），跑完自動存檔…`,
      );
    },
    onSuccess: (data, vars) => {
      if (!data.ok) {
        setRunNotice(
          `${vars.strategyLabel}・${vars.period.label}未完成：${data.message || "資料待更新。"}`,
        );
        return;
      }
      if (data.archiveId != null) {
        const newId = data.archiveId;
        // A re-tested cell that was in the comparison selection
        // swaps the old archive for the fresh one.
        if (vars.prevId != null) {
          setSelected((prev) =>
            prev.map((id) => (id === vars.prevId ? newId : id)),
          );
        }
        setRunNotice(
          `已完成${vars.strategyLabel}・${vars.period.label}，存檔 #${newId}，矩陣已更新。${data.ledgerWarning ?? ""}`,
        );
      } else {
        setRunNotice((data.archiveNote || "執行完成，但存檔未寫入。") + (data.ledgerWarning ?? ""));
      }
      void queryClient.invalidateQueries({ queryKey: ["backtestArchive"] });
    },
    onError: (e, vars) =>
      setRunNotice(
        `${vars.strategyLabel}・${vars.period.label}執行失敗：${e instanceof Error ? e.message : "請稍後再試。"}`,
      ),
    onSettled: () => setRunningKey(""),
  });

  /** Whether a template's data can genuinely span a preset
   *  period. Only the portfolio templates have a coverage limit;
   *  everything else runs on the TAIEX (1999→) and reaches all
   *  six periods. Unknown coverage never disables a cell. When
   *  the basket's earliest member date is known, the period is
   *  reachable only if its requested start is covered by that
   *  data (7 days of slack for holiday alignment at the window
   *  edge) — e.g. 再平衡 data starts 2017-01-17 (00679B's
   *  listing), so 近 5 年 runs in full but 近 10 年， starting in
   *  2016, stays 資料不足 even though the stored span is ~9.9
   *  years. The completion thresholds (minDays) are unchanged. */
  const isReachable = (
    strategy: string,
    period: (typeof PERIODS)[number],
  ): boolean => {
    const cov = coverageByStrategy.get(strategy);
    if (!cov) return true;
    if (cov.limitingFrom) {
      const { from } = rangeDates(period.key, "", "");
      const start = new Date(`${from}T00:00:00`);
      start.setDate(start.getDate() + 7);
      const coveredFrom = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(start.getDate()).padStart(2, "0")}`;
      return cov.limitingFrom <= coveredFrom;
    }
    return cov.maxPeriodDays == null || period.minDays <= cov.maxPeriodDays;
  };

  /** Newest genuine run of a template for a preset period. A
   *  period beyond the basket's data coverage can never count as
   *  complete, however long a converged archive's axis ran. */
  const latestFull = (
    strategy: string,
    range: ArchiveRangeKey,
  ): ArchiveRow | undefined => {
    const period = PERIODS.find((p) => p.key === range);
    if (period && !isReachable(strategy, period)) return undefined;
    return rows.find(
      (r) =>
        r.strategy === strategy &&
        r.rangeKey === range &&
        r.periodDays >= (PERIOD_MIN_DAYS.get(range) ?? 0),
    );
  };
  /** Newest run of a template for a period, long or converged. */
  const latestAny = (
    strategy: string,
    range: string,
  ): ArchiveRow | undefined =>
    rows.find((r) => r.strategy === strategy && r.rangeKey === range);

  const doneCount = STRATEGIES.reduce(
    (n, s) =>
      n + PERIODS.filter((p) => latestFull(s.key, p.key)).length,
    0,
  );

  const visibleRows = useMemo(() => {
    let out = rows.filter(
      (r) =>
        (!strategyFilter || r.strategy === strategyFilter) &&
        (!rangeFilter || r.rangeKey === rangeFilter),
    );
    if (latestOnly) {
      const seen = new Set<string>();
      out = out.filter((r) => {
        const key = `${r.strategy}|${r.rangeKey}|${r.symbol}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    return out;
  }, [rows, strategyFilter, rangeFilter, latestOnly]);

  /** Exact-duplicate archives (same template, period, symbol,
   *  actual window, sessions, headline metrics and notes — e.g.
   *  the two identical ETF 輪動近 3 年 archives the truncated
   *  loader produced) merge into the newest row, which names the
   *  duplicates it stands for. Display only: every archive stays
   *  stored, and deleting the merged row asks about the whole
   *  group explicitly. */
  const groupedRows = useMemo(() => {
    const groups: Array<{ row: ArchiveRow; dupIds: number[] }> = [];
    const byKey = new Map<string, { row: ArchiveRow; dupIds: number[] }>();
    for (const r of visibleRows) {
      const key = [
        r.strategy,
        r.rangeKey,
        r.symbol,
        r.runFrom,
        r.runTo,
        r.sessions,
        r.totalReturnPct,
        r.annualReturnPct ?? "",
        r.paramsNote,
        r.configNote,
        r.initCash,
      ].join("|");
      const existing = byKey.get(key);
      if (existing) {
        existing.dupIds.push(r.id);
      } else {
        const group = { row: r, dupIds: [] as number[] };
        byKey.set(key, group);
        groups.push(group);
      }
    }
    return groups;
  }, [visibleRows]);

  const selectedRows = selected
    .map((id) => rows.find((r) => r.id === id))
    .filter((r): r is ArchiveRow => r != null);

  const toggleSelect = (id: number) => {
    setNotice("");
    setSelected((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= MAX_COMPARE) {
        setNotice(`一次最多並排比較 ${MAX_COMPARE} 筆，請先取消一些選取。`);
        return prev;
      }
      return [...prev, id];
    });
  };

  const quickSelect = (period: (typeof PERIODS)[number]) => {
    const ids: number[] = [];
    for (const s of STRATEGIES) {
      const row = latestFull(s.key, period.key) ?? latestAny(s.key, period.key);
      if (row) ids.push(row.id);
    }
    setSelected(ids.slice(0, MAX_COMPARE));
    setNotice(
      ids.length === 0
        ? `尚無${period.label}存檔可選取。`
        : `已選取 ${Math.min(ids.length, MAX_COMPARE)} 個範本最新的${period.label}存檔。`,
    );
  };

  return (
    <div>
      <section className="card" aria-label="回測比較">
        <h2>
          回測比較
          <span className="tag ok nature-tag">回測結果存檔</span>
        </h2>
        <p className="sub">
          單一回測按「執行回測」、回測結果比較按「執行回測結果比較」後，每個範本的結果都會自動存檔在這裡，
          可並排比較不同範本、不同期間（近 1／3／5／10／20 年、完整歷史等）的年化報酬、總報酬、最大回撤等關鍵指標。
          網格搜尋、Walk-Forward 與鄰近參數檢查是參數搜尋，不存檔。
          目前共 {fmtInt(total)} 筆存檔
          {total > rows.length ? `（顯示最新 ${fmtInt(rows.length)} 筆）` : ""}。
        </p>
        <p className="sub" style={{ marginBottom: 0 }}>
          期間進度：12 個範本 × 6 種期間（近 1／3／5／10／20 年、完整歷史自 1999-01-05 起）共 72 格，已完成 {doneCount} 格
          （實際區間真的接近所選期間才算完成；個股與組合標的歷史較短，區間會收斂，不計入）。
          下方矩陣每一格可直接點「跑 1 年」到「跑完整歷史」，以加權指數、目前共用設定與範本預設參數在本頁直接執行，跑完自動存檔，不跳頁；
          已完成的格子可加入比較，也可按「重測」重新執行一次，跑完以最新存檔更新該格。想改參數或標的，請到單一回測手動執行。
          組合範本受成分資料範圍限制：達不到完整期間的格子會標明原因並停用一鍵執行（單一回測仍可手動跑，實際區間會收斂並標明，不計該期間完成）。
        </p>
      </section>

      <section className="card" aria-label="範本期間回測進度">
        <h3>範本 × 期間進度（每格最新完整區間存檔）</h3>
        {[...coverageByStrategy.values()].map((c) => (
          <p key={c.strategy} className="sub">
            {c.label}：{c.note}
          </p>
        ))}
        {runNotice && (
          <p className="sub" role="status">
            {runNotice}
          </p>
        )}
        <div className="tbl-scroll">
          <table className="hold archive-matrix">
            <thead>
              <tr>
                <th>範本</th>
                {PERIODS.map((p) => (
                  <th key={p.key}>
                    {p.label}
                    {p.key === "all" && (
                      <span className="div-note">自 1999-01-05 起</span>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {STRATEGIES.map((s) => (
                <tr key={s.key}>
                  <td>
                    <span className="stk-name">{s.label}</span>
                    <span className="div-note">{s.group}</span>
                    {(() => {
                      const cov = coverageByStrategy.get(s.key);
                      if (!cov || cov.maxPeriodDays == null) return null;
                      const years = (cov.maxPeriodDays / 365.25).toFixed(1);
                      return (
                        <span className="div-note">
                          {cov.limitingFrom
                            ? `成分資料最早 ${cov.limitingFrom}・最長約 ${years} 年`
                            : cov.limitingSymbol
                              ? `成分 ${cov.limitingSymbol} 僅近 66 個交易日・最長約 ${years} 年`
                              : `成分資料最長約 ${years} 年`}
                        </span>
                      );
                    })()}
                  </td>
                  {PERIODS.map((period) => {
                    const range = period.key;
                    const row = latestFull(s.key, range);
                    const any = latestAny(s.key, range);
                    const reachable = isReachable(s.key, period);
                    const cov = coverageByStrategy.get(s.key);
                    return (
                      <td key={range}>
                        <span className="archive-period-label">
                          {period.label}
                          {range === "all" ? "（自 1999-01-05 起）" : ""}
                        </span>
                        {row ? (
                          <>
                            <span className={`num ${chgText(row.annualReturnPct)}`}>
                              年化 {fmtPct(row.annualReturnPct)}
                            </span>
                            <span className="div-note">
                              總報酬 {fmtPct(row.totalReturnPct)}・最大回撤{" "}
                              {fmtPct(row.maxDrawdownPct)}
                            </span>
                            <span className="div-note">
                              {row.runFrom} → {row.runTo}・存檔 #
                              {row.id}
                            </span>
                            <button
                              type="button"
                              className={`date-chip${selected.includes(row.id) ? " on" : ""}`}
                              aria-pressed={selected.includes(row.id)}
                              aria-label={`選取${s.label}${period.label}存檔加入比較`}
                              onClick={() => toggleSelect(row.id)}
                              style={{ marginTop: 4 }}
                            >
                              {selected.includes(row.id) ? "已選取" : "加入比較"}
                            </button>{" "}
                            <button
                              type="button"
                              className="date-chip"
                              aria-label={`重測${s.label}${period.label}並更新存檔`}
                              disabled={runningKey !== ""}
                              onClick={() =>
                                runMut.mutate({
                                  strategy: s.key,
                                  strategyLabel: s.label,
                                  period,
                                  prevId: row.id,
                                })
                              }
                              style={{ marginTop: 4 }}
                            >
                              {runningKey === `${s.key}|${range}`
                                ? "執行中…"
                                : "重測"}
                            </button>
                          </>
                        ) : (
                          <>
                            <span className="tag mid">未跑</span>
                            {any && (
                              <span className="div-note">
                                有存檔但實際區間僅 {actualYears(any)}（
                                {any.symbolName}），不算該期間完成
                              </span>
                            )}
                            {!reachable && cov && (
                              <span className="div-note">
                                {cov.limitingFrom
                                  ? `成分資料最早 ${cov.limitingFrom}，最長約 ${((cov.maxPeriodDays ?? 0) / 365.25).toFixed(1)} 年，達不到${period.label}完整期間`
                                  : `成分 ${cov.limitingSymbol ?? ""} 僅近 66 個交易日，最長約 ${((cov.maxPeriodDays ?? 0) / 365.25).toFixed(1)} 年，達不到${period.label}完整期間`}
                              </span>
                            )}
                            <div>
                              <button
                                type="button"
                                className="date-chip"
                                aria-label={
                                  reachable
                                    ? `執行${s.label}${period.label}回測並存檔`
                                    : `${s.label}${period.label}成分資料不足，無法執行完整期間回測`
                                }
                                disabled={runningKey !== "" || !reachable}
                                onClick={() =>
                                  runMut.mutate({
                                    strategy: s.key,
                                    strategyLabel: s.label,
                                    period,
                                  })
                                }
                                style={{ marginTop: 4 }}
                              >
                                {runningKey === `${s.key}|${range}`
                                  ? "執行中…"
                                  : reachable
                                    ? period.runLabel
                                    : "資料不足"}
                              </button>
                            </div>
                          </>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {selectedRows.length >= 2 && (
        <section className="card" aria-label="並排比較">
          <h3>並排比較（已選 {selectedRows.length} 筆）</h3>
          <p className="sub">
            粗體為該指標在已選存檔中最佳（最大回撤以最接近 0 為最佳）。
            年化報酬以 252 個交易日換算；比較前請確認標的、參數與設定口徑一致。
          </p>
          <CompareTable rows={selectedRows} />
        </section>
      )}
      {selectedRows.length === 1 && (
        <section className="card" aria-label="並排比較提示">
          <p className="sub" style={{ marginBottom: 0 }}>
            已選 1 筆存檔，再選至少 1 筆即可並排比較。
          </p>
        </section>
      )}

      <section className="card" aria-label="回測存檔列表">
        <h3>全部存檔</h3>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
            alignItems: "center",
            marginBottom: 10,
          }}
        >
          {PERIODS.map((p) => (
            <button
              key={p.key}
              type="button"
              className="date-chip"
              onClick={() => quickSelect(p)}
            >
              選每範本最新{p.label}
            </button>
          ))}
          <button
            type="button"
            className="date-chip"
            onClick={() => setSelected([])}
            disabled={selected.length === 0}
          >
            清除選取（{selected.length}）
          </button>
          {selected.length > 0 &&
            (confirmDelete === "selected" ? (
              <>
                <button
                  type="button"
                  className="date-chip"
                  disabled={deleteMut.isPending}
                  onClick={() => deleteMut.mutate(selected)}
                >
                  確認刪除已選 {selected.length} 筆
                </button>
                <button
                  type="button"
                  className="date-chip"
                  onClick={() => setConfirmDelete(null)}
                >
                  取消刪除
                </button>
              </>
            ) : (
              <button
                type="button"
                className="date-chip"
                onClick={() => setConfirmDelete("selected")}
              >
                刪除已選取
              </button>
            ))}
        </div>
        <div className="strat-grid" style={{ marginBottom: 10 }}>
          <label className="strat-field">
            <span>存檔範本（僅篩選列表）</span>
            <select
              className="strat-select"
              value={strategyFilter}
              onChange={(e) => setStrategyFilter(e.target.value)}
              aria-label="依範本篩選存檔列表"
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
            <span>期間</span>
            <select
              className="strat-select"
              value={rangeFilter}
              onChange={(e) => setRangeFilter(e.target.value)}
              aria-label="依期間篩選存檔"
            >
              <option value="">全部期間</option>
              <option value="1y">近 1 年</option>
              <option value="3y">近 3 年</option>
              <option value="5y">近 5 年</option>
              <option value="10y">近 10 年</option>
              <option value="20y">近 20 年</option>
              <option value="all">完整歷史（自 1999-01-05 起）</option>
              <option value="custom">自訂期間</option>
            </select>
          </label>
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
              checked={latestOnly}
              onChange={(e) => setLatestOnly(e.target.checked)}
              aria-label="只看每組最新存檔"
              style={{ width: 18, height: 18 }}
            />
            只看每組（範本＋期間＋標的）最新一筆
          </label>
        </div>
        {notice && (
          <p className="sub" role="status">
            {notice}
          </p>
        )}
        {q.isLoading ? (
          <p className="sub">存檔載入中…</p>
        ) : q.isError ? (
          <p className="sub">存檔讀取失敗，請稍後再試。</p>
        ) : rows.length === 0 ? (
          <div>
            <p style={{ fontSize: 14 }}>
              尚無回測存檔。作法：直接點上方矩陣任一格的「跑 1 年」到「跑完整歷史」，
              以加權指數、目前共用設定與範本預設參數在本頁執行並自動存檔；或到單一回測選範本與期間，
              按「執行回測」。逐一跑完各範本後，勾選存檔即可並排比較。
            </p>
            <button type="button" className="refresh-btn" onClick={onGoSingle}>
              到單一回測執行
            </button>
          </div>
        ) : visibleRows.length === 0 ? (
          <p className="sub">目前篩選下沒有存檔，換個範本或期間看看。</p>
        ) : (
          <div className="tbl-scroll">
            <table className="hold">
              <thead>
                <tr>
                  <th>比較</th>
                  <th>範本</th>
                  <th>期間</th>
                  <th>標的</th>
                  <th className="hide-m">實際起訖</th>
                  <th className="r">年化報酬</th>
                  <th className="r">總報酬</th>
                  <th className="r hide-m">基準年化</th>
                  <th className="r">最大回撤</th>
                  <th className="r hide-m">Sharpe</th>
                  <th className="r hide-m">命中率</th>
                  <th className="r hide-m">交易</th>
                  <th className="hide-m">存檔時間</th>
                  <th>刪除</th>
                </tr>
              </thead>
              <tbody>
                {groupedRows.map(({ row: r, dupIds }) => (
                  <tr key={r.id}>
                    <td>
                      <input
                        type="checkbox"
                        checked={selected.includes(r.id)}
                        onChange={() => toggleSelect(r.id)}
                        aria-label={`選取存檔 ${r.id} ${r.strategyLabel} ${r.rangeLabel}加入比較`}
                        style={{ width: 18, height: 18 }}
                      />
                    </td>
                    <td>
                      <span className="stk-name">{r.strategyLabel}</span>
                      <span className="div-note">
                        #{r.id}・{r.sourceLabel}
                        {r.paramsNote ? `・${r.paramsNote}` : ""}
                      </span>
                      {dupIds.length > 0 && (
                        <span className="div-note">
                          另有相同存檔{" "}
                          {dupIds.map((id) => `#${id}`).join("、")}
                          （區間與指標相同，合併顯示）
                        </span>
                      )}
                    </td>
                    <td>
                      {r.rangeLabel}
                      {isShortForRange(r) && (
                        <span className="div-note">
                          實際僅 {actualYears(r)}
                        </span>
                      )}
                    </td>
                    <td>
                      <span className="stk-name">{r.symbolName}</span>
                      {r.symbol !== "t00" && r.symbol !== "basket" && (
                        <span className="stk-code"> {r.symbol}</span>
                      )}
                    </td>
                    <td className="hide-m">
                      {r.runFrom} → {r.runTo}
                      <span className="div-note">
                        {fmtInt(r.sessions)} 個交易日
                      </span>
                    </td>
                    <td className={`r num ${chgText(r.annualReturnPct)}`}>
                      {fmtPct(r.annualReturnPct)}
                    </td>
                    <td className={`r num ${chgText(r.totalReturnPct)}`}>
                      {fmtPct(r.totalReturnPct)}
                    </td>
                    <td
                      className={`r num hide-m ${chgText(r.benchmarkAnnualReturnPct)}`}
                    >
                      {fmtPct(r.benchmarkAnnualReturnPct)}
                    </td>
                    <td className="r num">{fmtPct(r.maxDrawdownPct)}</td>
                    <td className="r num hide-m">{ratio(r.sharpe)}</td>
                    <td className="r num hide-m">{rate(r.winRatePct)}</td>
                    <td className="r num hide-m">{fmtInt(r.tradeCount)}</td>
                    <td className="hide-m">{fmtArchivedAt(r.createdAt)}</td>
                    <td>
                      {confirmDelete === r.id ? (
                        <>
                          <button
                            type="button"
                            className="date-chip"
                            disabled={deleteMut.isPending}
                            aria-label={
                              dupIds.length > 0
                                ? `確認刪除存檔 ${r.id} 及相同存檔 ${dupIds.join("、")}`
                                : `確認刪除存檔 ${r.id}`
                            }
                            onClick={() =>
                              deleteMut.mutate([r.id, ...dupIds])
                            }
                          >
                            {dupIds.length > 0
                              ? `確認刪除（含相同存檔共 ${dupIds.length + 1} 筆）`
                              : "確認刪除"}
                          </button>{" "}
                          <button
                            type="button"
                            className="date-chip"
                            onClick={() => setConfirmDelete(null)}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="date-chip"
                          aria-label={`刪除存檔 ${r.id} ${r.strategyLabel} ${r.rangeLabel}`}
                          onClick={() => setConfirmDelete(r.id)}
                        >
                          刪除
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="sub" style={{ marginTop: 8, marginBottom: 0 }}>
          勾選 2–{MAX_COMPARE} 筆即可在上方並排比較。存檔只記關鍵指標與參數／設定註記，
          完整走勢與交易清單請到單一回測以相同設定重跑查看（重跑查看不會新增存檔）。
          區間與指標完全相同的重複存檔合併顯示為一列並標明編號，不會自動刪除。
        </p>
      </section>

      <div className="disclaimer">
        本頁為紙上模擬回測的存檔與比較：歷史結果不代表未來績效，不構成任何買賣建議。
        不同期間、標的或參數的存檔並排時，請先確認口徑一致再解讀。
      </div>
    </div>
  );
}

type MetricDef = {
  label: string;
  text: (r: ArchiveRow) => string;
  /** Numeric value for best-highlight; higher is better. */
  value?: (r: ArchiveRow) => number | null;
  cls?: (r: ArchiveRow) => string;
};

const METRICS: MetricDef[] = [
  { label: "範本", text: (r) => r.strategyLabel },
  {
    label: "期間",
    text: (r) =>
      isShortForRange(r)
        ? `${r.rangeLabel}（實際僅 ${actualYears(r)}）`
        : r.rangeLabel,
  },
  {
    label: "標的",
    text: (r) =>
      r.symbol === "t00" || r.symbol === "basket"
        ? r.symbolName
        : `${r.symbol} ${r.symbolName}`,
  },
  { label: "實際起訖", text: (r) => `${r.runFrom} → ${r.runTo}` },
  { label: "交易日", text: (r) => `${fmtInt(r.sessions)} 日` },
  { label: "來源", text: (r) => r.sourceLabel },
  { label: "存檔時間", text: (r) => fmtArchivedAt(r.createdAt) },
  { label: "參數", text: (r) => r.paramsNote || "無參數" },
  { label: "設定", text: (r) => r.configNote },
  {
    label: "年化報酬",
    text: (r) => fmtPct(r.annualReturnPct),
    value: (r) => r.annualReturnPct,
    cls: (r) => chgText(r.annualReturnPct),
  },
  {
    label: "總報酬",
    text: (r) => fmtPct(r.totalReturnPct),
    value: (r) => r.totalReturnPct,
    cls: (r) => chgText(r.totalReturnPct),
  },
  {
    label: "基準年化（買進持有）",
    text: (r) => fmtPct(r.benchmarkAnnualReturnPct),
    cls: (r) => chgText(r.benchmarkAnnualReturnPct),
  },
  {
    label: "基準總報酬",
    text: (r) => fmtPct(r.benchmarkTotalReturnPct),
    cls: (r) => chgText(r.benchmarkTotalReturnPct),
  },
  {
    label: "超額年化（策略 − 基準）",
    text: (r) =>
      r.annualReturnPct != null && r.benchmarkAnnualReturnPct != null
        ? fmtPct(r.annualReturnPct - r.benchmarkAnnualReturnPct)
        : "—",
    value: (r) =>
      r.annualReturnPct != null && r.benchmarkAnnualReturnPct != null
        ? r.annualReturnPct - r.benchmarkAnnualReturnPct
        : null,
    cls: (r) =>
      chgText(
        r.annualReturnPct != null && r.benchmarkAnnualReturnPct != null
          ? r.annualReturnPct - r.benchmarkAnnualReturnPct
          : null,
      ),
  },
  {
    label: "最大回撤",
    text: (r) => fmtPct(r.maxDrawdownPct),
    value: (r) => r.maxDrawdownPct,
  },
  {
    label: "最長水下",
    text: (r) => `${fmtInt(r.maxDrawdownDays)} 天`,
  },
  {
    label: "Sharpe",
    text: (r) => ratio(r.sharpe),
    value: (r) => r.sharpe,
  },
  {
    label: "Sortino",
    text: (r) => ratio(r.sortino),
    value: (r) => r.sortino,
  },
  {
    label: "Calmar",
    text: (r) => ratio(r.calmar),
    value: (r) => r.calmar,
  },
  {
    label: "命中率",
    text: (r) => rate(r.winRatePct),
    value: (r) => r.winRatePct,
  },
  { label: "交易次數", text: (r) => `${fmtInt(r.tradeCount)} 次` },
  {
    label: "獲利因子",
    text: (r) => ratio(r.profitFactor),
    value: (r) => r.profitFactor,
  },
  {
    label: "最佳交易",
    text: (r) => fmtPct(r.bestTradePct),
    cls: (r) => chgText(r.bestTradePct),
  },
  {
    label: "最差交易",
    text: (r) => fmtPct(r.worstTradePct),
    cls: (r) => chgText(r.worstTradePct),
  },
  {
    label: "期末價值",
    text: (r) => `${fmtInt(r.endValue)} 元`,
  },
  {
    label: "獎勵分數（百分點）",
    text: (r) =>
      r.rewardScore == null
        ? "—"
        : `${r.rewardScore > 0 ? "+" : r.rewardScore < 0 ? "−" : ""}${Math.abs(r.rewardScore).toFixed(2)}`,
    value: (r) => r.rewardScore,
    cls: (r) => chgText(r.rewardScore),
  },
];

function CompareTable({ rows }: { rows: ArchiveRow[] }) {
  return (
    <div className="tbl-scroll">
      <table className="hold archive-compare">
        <thead>
          <tr>
            <th>指標</th>
            {rows.map((r) => (
              <th key={r.id} className="r">
                {r.strategyLabel}
                <span className="div-note">
                  {r.rangeLabel}・#{r.id}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {METRICS.map((m) => {
            const values = m.value
              ? rows.map((r) => m.value?.(r) ?? null)
              : [];
            const best =
              values.length > 0
                ? Math.max(
                    ...values.filter((v): v is number => v != null),
                    Number.NEGATIVE_INFINITY,
                  )
                : null;
            return (
              <tr key={m.label}>
                <td>{m.label}</td>
                {rows.map((r, i) => {
                  const v = values[i] ?? null;
                  const isBest =
                    m.value != null && v != null && best != null && v === best;
                  return (
                    <td
                      key={r.id}
                      className={`r num ${m.cls ? m.cls(r) : ""}`}
                      style={
                        isBest ? { fontWeight: 900 } : undefined
                      }
                    >
                      {m.text(r)}
                      {isBest ? " ★" : ""}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
