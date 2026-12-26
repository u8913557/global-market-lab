// Seasonality tab — per-calendar-month return statistics and the
// exhaustive "hold only in these months" combination search, served
// by getSeasonality. All figures are historical statistics over
// complete calendar years; the best combinations are in-sample
// optima and the page says so.
import { useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { chgCls, fmtPct, InfoTip } from "./shared";
import { ALL_SYMBOLS } from "./strategy-shared";
import { STALE, qk } from "./query-keys";

type Seasonality = ApiResponse<typeof api, "getSeasonality">;

const YEAR_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: "全部完整年度" },
  { value: 25, label: "近 25 年" },
  { value: 20, label: "近 20 年" },
  { value: 15, label: "近 15 年" },
  { value: 10, label: "近 10 年" },
  { value: 5, label: "近 5 年" },
];

function heatStyle(v: number | null): CSSProperties {
  if (v == null) return {};
  const intensity = Math.min(1, Math.abs(v) / 12);
  const color = v >= 0 ? "198,40,40" : "30,125,50";
  return {
    background: `rgba(${color},${(intensity * 0.28).toFixed(2)})`,
  };
}

export function SeasonalityTab() {
  const [symbol, setSymbol] = useState("t00");
  const [yearsBack, setYearsBack] = useState(0);
  const q = useQuery({
    queryKey: qk.seasonality(symbol, yearsBack),
    queryFn: () => api.getSeasonality({ symbol, yearsBack }),
    staleTime: STALE.static,
  });
  const d: Seasonality | undefined = q.data;

  return (
    <>
      <section className="card" aria-label="季節性分析設定">
        <h2>
          季節性分析
          <span className="tag mid nature-tag">歷史統計・不是策略回測</span>
          <InfoTip text="以完整年度的月報酬計算：每月統計（平均／中位數／命中率）＋窮舉搜尋「每年只持有某幾個月、其餘時間空手」總報酬最高的月份組合，依每年來回操作次數（連續持有段數，跨年連續只算一段）分組。組合外月份報酬以 0% 計，不含交易成本。" />
        </h2>
        <p className="sub">
          按標的（預設加權指數）、完整年度算的月份報酬統計，沒有策略範本參數；不產生訂單或部位，也不寫入「回測比較」存檔。
        </p>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
            alignItems: "flex-end",
          }}
        >
          <label className="strat-field">
            <span>標的</span>
            <select
              className="strat-select"
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              aria-label="季節性分析標的"
            >
              {ALL_SYMBOLS.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.code === "t00" ? "加權指數" : `${s.code} ${s.name}`}
                </option>
              ))}
            </select>
          </label>
          <label className="strat-field">
            <span>統計範圍</span>
            <select
              className="strat-select"
              value={yearsBack}
              onChange={(e) => setYearsBack(Number(e.target.value))}
              aria-label="季節性統計範圍"
            >
              {YEAR_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {q.isLoading ? (
          <p className="sub">
            計算中…（大盤首次計算需補齊 1999 年起的歷史月線，可能需要一至兩分鐘，之後會快取）
          </p>
        ) : q.isError ? (
          <p className="sub">季節性資料待更新 — 來源暫時無法取得，請稍後再試。</p>
        ) : d && !d.ok ? (
          <p className="sub">{d.message}</p>
        ) : d ? (
          <p className="sub">
            {d.name}・資料 {d.dataFrom ?? "—"} ～ {d.dataTo ?? "—"}（不含當月未結束月份）・
            完整年度 {d.completeYears.length} 年
            {d.completeYears.length > 0
              ? `（${d.completeYears[0]}～${d.completeYears[d.completeYears.length - 1]}）`
              : ""}
            <br />
            {d.sourceNote}
          </p>
        ) : null}
        <p className="sub">
          注意：最佳組合是從同一段歷史裡挑出來的樣本內最優結果，帶有過度配適風險——挑出的月份在未來不保證重現。請同時看勝過買進持有的年份比例與最差年度，樣本年數越少越不可靠。
        </p>
      </section>

      {d?.ok && d.buyHold ? (
        <section className="card" aria-label="最佳月份組合">
          <h2>
            每年只持有這幾個月 — 最佳組合
            <span className="tag mid nature-tag">樣本內最優・不是策略績效</span>
          </h2>
          <p className="sub">
            同期買進持有：總報酬{" "}
            <span className={chgCls(d.buyHold.totalPct)}>
              {fmtPct(d.buyHold.totalPct)}
            </span>
            ・年化{" "}
            <span className={chgCls(d.buyHold.annualPct)}>
              {fmtPct(d.buyHold.annualPct)}
            </span>
            。以下為各操作次數下總報酬最高的組合（組合外月份空手、報酬 0%、不含交易成本）：
          </p>
          {d.message ? <p className="sub">{d.message}</p> : null}
          {d.combos.length > 0 ? (
            <div className="tbl-scroll">
            <table className="mini">
              <thead>
                <tr>
                  <th>每年操作</th>
                  <th>持有月份</th>
                  <th className="r">總報酬</th>
                  <th className="r">年化</th>
                  <th className="r hide-m">勝過買進持有</th>
                  <th className="r hide-m">正報酬年度</th>
                  <th className="r">最差年度</th>
                </tr>
              </thead>
              <tbody>
                {d.combos.map((c) => (
                  <tr key={c.blocks}>
                    <td>
                      <b>{c.blocks} 次來回</b>
                      <br />
                      <span className="sub">{c.tradesPerYear} 筆交易</span>
                    </td>
                    <td>
                      {c.months.map((m) => (
                        <span key={m} className="tag" style={{ marginRight: 4 }}>
                          {m} 月
                        </span>
                      ))}
                    </td>
                    <td className={`r ${chgCls(c.totalPct)}`}>
                      {fmtPct(c.totalPct)}
                    </td>
                    <td className={`r ${chgCls(c.annualPct)}`}>
                      {fmtPct(c.annualPct)}
                    </td>
                    <td className="r hide-m">{fmtPct(c.yearsBeatPct, 0)}</td>
                    <td className="r hide-m">
                      {fmtPct(c.positiveYearsPct, 0)}
                    </td>
                    <td className={`r ${chgCls(c.worstYearPct)}`}>
                      {fmtPct(c.worstYearPct)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          ) : null}
        </section>
      ) : null}

      {d?.ok ? (
        <section className="card" aria-label="每月報酬統計">
          <h2>每月報酬統計（完整年度）</h2>
          <div className="tbl-scroll">
          <table className="mini">
            <thead>
              <tr>
                <th>月份</th>
                <th className="r">平均</th>
                <th className="r">中位數</th>
                <th className="r">上漲命中率</th>
                <th className="r hide-m">每月都持有累積</th>
                <th className="r hide-m">最好</th>
                <th className="r hide-m">最差</th>
                <th className="r">年數</th>
              </tr>
            </thead>
            <tbody>
              {d.monthStats.map((s) => (
                <tr key={s.month}>
                  <td>
                    <b>{s.month} 月</b>
                  </td>
                  <td className={`r ${chgCls(s.avgPct)}`}>
                    {fmtPct(s.avgPct)}
                  </td>
                  <td className={`r ${chgCls(s.medianPct)}`}>
                    {fmtPct(s.medianPct)}
                  </td>
                  <td className="r">{fmtPct(s.winRatePct, 0)}</td>
                  <td className={`r hide-m ${chgCls(s.compoundPct)}`}>
                    {fmtPct(s.compoundPct)}
                  </td>
                  <td className={`r hide-m ${chgCls(s.bestPct)}`}>
                    {fmtPct(s.bestPct)}
                  </td>
                  <td className={`r hide-m ${chgCls(s.worstPct)}`}>
                    {fmtPct(s.worstPct)}
                  </td>
                  <td className="r">{s.samples}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </section>
      ) : null}

      {d?.ok && d.yearRows.length > 0 ? (
        <section className="card" aria-label="逐年月報酬">
          <h2>逐年月報酬（%）</h2>
          <div className="heatmap-wrap">
            <div className="tbl-scroll">
            <table className="heatmap">
              <thead>
                <tr>
                  <th>年</th>
                  {Array.from({ length: 12 }, (_, i) => (
                    <th key={i}>{i + 1}月</th>
                  ))}
                  <th>全年</th>
                </tr>
              </thead>
              <tbody>
                {[...d.yearRows].reverse().map((row) => (
                  <tr key={row.year}>
                    <th>{row.year}</th>
                    {row.months.map((v, i) => (
                      <td key={i} style={heatStyle(v)}>
                        {v == null ? "—" : v.toFixed(1)}
                      </td>
                    ))}
                    <td
                      className={chgCls(row.yearPct)}
                      style={{ fontWeight: 700 }}
                    >
                      {row.yearPct == null ? "—" : row.yearPct.toFixed(1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        </section>
      ) : null}
    </>
  );
}
