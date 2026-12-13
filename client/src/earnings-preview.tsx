// 財報前瞻 (added 2026-12-13): pre-earnings preview shown in two
// places from one loader (getEarningsPreview) so both always
// carry the same preview — inside the 行事曆 event card of a
// 台股 財報/法說會 event, and in the 觀察名單深入區 between the
// 基本面三圖 and the 財報短評 card (ordinary shares only; ETFs
// have no 季報 and never mount it, US tickers have no 深入區 or
// 基本面三圖）. Before the event: 上次財報數字 （單季毛利率、
// 單季 EPS、月營收與年增率，沿用基本面三圖同一份資料，查不到
// 明說、累計僅供對照）、近期月營收走勢（已存月份）、這次要看
// 的重點指標（寫要觀察什麼，不預測結果）；法人預期本站沒有就
// 明說沒有。After the event date passes the section flips to
// 已公布 and prompts to the 深入區 財報短評 card, writing no
// conclusion before a commentary exists. With no calendar event
// for the symbol the 深入區 card frames the preview by the next
// statutory 財報申報期限 and says so. No buy/sell advice, buy
// points, target prices, or price predictions — 模擬交易建議只
// 出現在論點卡的模擬交易建議區。

import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";

type Preview = ApiResponse<typeof api, "getEarningsPreview">;

function fmtGm(v: number): string {
  return `${v.toFixed(1)}%`;
}
function fmtEps(v: number): string {
  return `${v.toFixed(2)} 元`;
}
function fmtYi(v: number): string {
  return `${v.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} 億元`;
}
function fmtYoy(v: number): string {
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}%`;
}

function SubHead({ children }: { children: string }) {
  return (
    <p
      style={{
        fontSize: 13,
        fontWeight: 700,
        color: "var(--accent)",
        margin: "10px 0 2px",
      }}
    >
      {children}
    </p>
  );
}

function Line({ children }: { children: ReactNode }) {
  return (
    <p style={{ fontSize: 13.5, lineHeight: 1.65, margin: "2px 0" }}>
      {children}
    </p>
  );
}

function PreviewBody({
  d,
  variant,
  onGoDetail,
}: {
  d: Preview;
  variant: "calendar" | "focus";
  onGoDetail?: () => void;
}) {
  const ev = d.event;
  const q = d.lastQuarter;
  const rev = d.revenue;

  if (d.status === "published") {
    return (
      <div>
        <Line>{d.publishedNote}</Line>
        {variant === "focus" ? (
          <button
            type="button"
            className="refresh-btn"
            style={{ marginTop: 6 }}
            onClick={() => {
              document
                .getElementById(`earnings-commentary-card-${d.symbol}`)
                ?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
          >
            前往財報短評卡
          </button>
        ) : onGoDetail ? (
          <button
            type="button"
            className="refresh-btn"
            style={{ marginTop: 6 }}
            onClick={onGoDetail}
          >
            前往深入區財報短評卡
          </button>
        ) : (
          <p className="sub" style={{ marginTop: 4 }}>
            財報短評在觀察名單深入區；這檔不在觀察名單，沒有短評卡。
          </p>
        )}
      </div>
    );
  }

  return (
    <div>
      {ev && (
        <Line>
          {ev.isStatutory ? (
            <>
              行事曆目前沒有這檔的法說會／財報事件，以下依下一個法定申報期限整理：
              {ev.date} {ev.title}
              {d.daysUntil != null
                ? d.daysUntil === 0
                  ? "（就是今天）"
                  : `（還有 ${d.daysUntil} 天）`
                : ""}
              。實際公告日以公司公告為準。
            </>
          ) : (
            <>
              {ev.date} {ev.title}
              {ev.timeLabel ? `・${ev.timeLabel}` : ""}
              {d.daysUntil != null
                ? d.daysUntil === 0
                  ? "（就是今天）"
                  : d.daysUntil > 0
                    ? `（還有 ${d.daysUntil} 天）`
                    : ""
                : ""}
              {ev.source ? `・來源：${ev.source}` : ""}
              {ev.kindLabel === "法說會"
                ? "。法說會不必然同日公布新一季財報，以下上次數字為最新已公布季別。"
                : ""}
            </>
          )}
        </Line>
      )}

      <SubHead>上次財報數字</SubHead>
      {q ? (
        <>
          <Line>
            最新一季 {q.label}（{q.year} 年第 {q.quarter} 季）
            {q.reportDate ? `，出表日期 ${q.reportDate}` : ""}
            {q.industryLabel ? `，${q.industryLabel}` : ""}。
          </Line>
          <Line>
            單季毛利率：
            {q.grossMarginPct != null ? (
              <>
                {fmtGm(q.grossMarginPct)}
                {q.prevGrossMarginPct != null && q.prevLabel
                  ? `（上季 ${q.prevLabel} ${fmtGm(q.prevGrossMarginPct)}）`
                  : ""}
                {q.yoyGrossMarginPct != null && q.yoyLabel
                  ? `（去年同期 ${q.yoyLabel} ${fmtGm(q.yoyGrossMarginPct)}）`
                  : ""}
              </>
            ) : (
              <>
                查不到
                {q.grossMarginNote ? `（${q.grossMarginNote}）` : ""}
                {q.cumGrossMarginPct != null
                  ? `累計毛利率（年初至該季底）${fmtGm(q.cumGrossMarginPct)}，僅供對照、不是單季毛利率。`
                  : ""}
              </>
            )}
          </Line>
          <Line>
            單季 EPS：
            {q.epsSingle != null ? (
              <>
                {fmtEps(q.epsSingle)}
                {q.prevEpsSingle != null && q.prevLabel
                  ? `（上季 ${q.prevLabel} ${fmtEps(q.prevEpsSingle)}）`
                  : ""}
                {q.yoyEpsSingle != null && q.yoyLabel
                  ? `（去年同期 ${q.yoyLabel} ${fmtEps(q.yoyEpsSingle)}）`
                  : ""}
                {q.epsCum != null
                  ? `；累計 EPS（年初至該季底）${fmtEps(q.epsCum)}`
                  : ""}
              </>
            ) : (
              <>
                查不到
                {q.epsNote ? `（${q.epsNote}）` : ""}
                {q.epsCum != null
                  ? `累計 EPS（年初至該季底）${fmtEps(q.epsCum)}，僅供對照、不是單季 EPS。`
                  : ""}
              </>
            )}
          </Line>
        </>
      ) : (
        <Line>
          上次財報查不到：
          {d.incomeMissingNote || "庫裡尚無此檔財報資料，缺資料。"}
        </Line>
      )}
      <Line>
        月營收：
        {rev.latestYearMonth ? (
          <>
            {rev.latestYearMonth}{" "}
            {rev.latestYi != null ? fmtYi(rev.latestYi) : "查不到"}，年增率{" "}
            {rev.latestYoyPct != null ? fmtYoy(rev.latestYoyPct) : "查不到"}
            {rev.reportDate ? `（出表日期 ${rev.reportDate}）` : ""}
          </>
        ) : (
          <>{rev.missingNote || "查不到，缺資料。"}</>
        )}
      </Line>

      <SubHead>近期月營收走勢</SubHead>
      {rev.trend.length > 0 ? (
        <>
          <table className="mini" style={{ marginTop: 4 }}>
            <thead>
              <tr>
                <th>資料年月</th>
                <th className="r">營收</th>
                <th className="r">年增率</th>
              </tr>
            </thead>
            <tbody>
              {[...rev.trend].reverse().map((p) => (
                <tr key={p.yearMonth}>
                  <td className="num">{p.yearMonth}</td>
                  <td className="r num">
                    {p.revenueYi != null ? fmtYi(p.revenueYi) : "查不到"}
                  </td>
                  <td className="r num">
                    {p.yoyPct != null ? fmtYoy(p.yoyPct) : "查不到"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="sub" style={{ marginTop: 4 }}>
            本站已存 {rev.storedMonths} 個月
            {rev.trend.length < 6
              ? "，歷史逐月累積中，走勢待累積後才看得出方向"
              : "，上表為最近六個月"}
            ；只列已存月份，未存入的月份查不到。
          </p>
        </>
      ) : (
        <Line>{rev.missingNote || "月營收查不到，缺資料。"}</Line>
      )}

      <SubHead>這次要看的重點指標</SubHead>
      <ul style={{ margin: "2px 0 0", paddingLeft: 18 }}>
        {d.watchItems.map((item, i) => (
          <li
            key={i}
            style={{ fontSize: 13.5, lineHeight: 1.65, margin: "2px 0" }}
          >
            {item}
          </li>
        ))}
      </ul>

      <Line>{d.analystExpectationNote}</Line>
      <p className="sub" style={{ marginTop: 6 }}>
        {[d.incomeSourceNote, rev.sourceNote].filter(Boolean).join("；")}
        {d.incomeSourceNote || rev.sourceNote ? "。" : ""}
        數字與基本面三圖同一份資料。前瞻只整理觀察重點，不寫買賣建議、買點、目標價，不預測股價。
      </p>
    </div>
  );
}

export function EarningsPreviewSection({
  symbol,
  displayName,
  variant,
  onGoDetail,
}: {
  symbol: string;
  displayName?: string;
  variant: "calendar" | "focus";
  // Calendar variant only: jump to this symbol's 深入區 (watchlist
  // names only — the calendar page passes it only for those).
  onGoDetail?: () => void;
}) {
  const isEtf = symbol.startsWith("00");
  const query = useQuery({
    queryKey: ["earnings-preview", symbol],
    queryFn: () => api.getEarningsPreview({ symbol }),
    staleTime: 5 * 60 * 1000,
    enabled: !isEtf,
  });

  if (isEtf) return null;
  const d = query.data;
  const heading = (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: "4px 10px",
        alignItems: "baseline",
      }}
    >
      {variant === "focus" ? (
        <h3 style={{ margin: 0 }}>財報前瞻</h3>
      ) : (
        <span style={{ fontWeight: 700, fontSize: 14 }}>
          財報前瞻
          {displayName ? `・${displayName}（${symbol}）` : ""}
        </span>
      )}
      {d?.status === "published" ? (
        <span className="tag mid">
          {d.event?.kindLabel === "法說會" ? "法說會已舉行" : "已公布"}
        </span>
      ) : d?.status === "upcoming" ? (
        <span className="tag ok">公布前</span>
      ) : null}
      {d?.event && variant === "focus" ? (
        <span style={{ fontSize: 12, color: "var(--dim)" }}>
          {d.event.date} {d.event.title}
        </span>
      ) : null}
    </div>
  );

  const body = query.isPending ? (
    <p style={{ fontSize: 13.5, margin: "6px 0 0" }}>
      財報前瞻載入中…（讀本站資料庫）
    </p>
  ) : !d ? (
    <p style={{ fontSize: 13.5, margin: "6px 0 0" }}>
      財報前瞻暫時無法取得，請稍後重新整理。
      <button
        type="button"
        className="refresh-btn"
        style={{ marginLeft: 8 }}
        onClick={() => void query.refetch()}
      >
        重新載入
      </button>
    </p>
  ) : d.status === "none" ? null : (
    <PreviewBody d={d} variant={variant} onGoDetail={onGoDetail} />
  );

  if (variant === "focus") {
    if (d?.status === "none") return null;
    return (
      <section className="card" aria-label="財報前瞻">
        {heading}
        {body}
      </section>
    );
  }
  return (
    <div
      aria-label={`財報前瞻 ${displayName ?? symbol}`}
      style={{
        background: "var(--soft)",
        borderRadius: 8,
        padding: "10px 12px",
        marginTop: 8,
      }}
    >
      {heading}
      {body}
    </div>
  );
}
