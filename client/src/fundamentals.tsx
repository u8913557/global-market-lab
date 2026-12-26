import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { chgCls, fmtPct, fmtYiTiered, footnote } from "./shared";
import { STALE, qk } from "./query-keys";

// 基本面三圖 (added 2026-12-12, user request: 「三張基本面圖都做」
// — 近三年月營收走勢圖、近三年毛利率走勢圖、近三年 EPS 走勢圖，
// 放在深入區「估值・融資融券・月營收」卡下方，上市與上櫃都要能
// 看；ETF 為受益憑證、沒有公司財報與月營收，整組不顯示、不放
// 缺資料空卡，2026-12-14 使用者要求）。資料讀本站資料庫
// (getFocusFundamentals): 月營收上市證交所 t187ap05_L／上櫃櫃買
// 中心 mopsfin_t187ap05_O；財報綜合損益表 t187ap06_L_*／
// mopsfin_t187ap06_O_*（最新一月／一季）。近三年歷史由公開資訊
// 觀測站彙總表逐期回補存本站資料庫（2026-12-24 接入，已存期別
// 不重抓）— 圖上只畫已存期間，不補造。金融業（金控等）月營收為
// 淨收益口徑、無毛利欄位，卡上明示。毛利率與 EPS 為
// 單季口徑（累計相減，伺服器推導），累計數值另行標示不冒充單季。

type Fundamentals = ApiResponse<typeof api, "getFocusFundamentals">;
type RevenueData = Fundamentals["revenue"];
type IncomeData = Fundamentals["income"];

const W = 640;
const H = 250;
const PAD_L = 46;
const PAD_R = 16;
const PAD_T = 18;
const PAD_B = 32;
const PLOT_W = W - PAD_L - PAD_R;
const PLOT_H = H - PAD_T - PAD_B;

const YEAR_COLORS = ["#8493a1", "#dd7e0f", "#1565c0"];
const MARGIN_COLOR = "#0e7c6b";
const EPS_COLOR = "#1565c0";
const EPS_BAR = "#8fc1ee";

function quarterEnd(year: number, quarter: number): string {
  const month = quarter * 3;
  const day = month === 3 || month === 12 ? 31 : 30;
  return `${year}-${String(month).padStart(2, "0")}-${day}`;
}

// Split a point series into polyline segments, breaking wherever a
// value is missing or the periods are not adjacent — gaps in the
// stored history stay gaps on the chart, never bridged.
function segments<T>(
  items: T[],
  value: (item: T) => number | null,
  adjacent: (a: T, b: T) => boolean,
): T[][] {
  const out: T[][] = [];
  let current: T[] = [];
  for (const item of items) {
    if (value(item) == null) {
      if (current.length > 0) out.push(current);
      current = [];
      continue;
    }
    const prev = current[current.length - 1];
    if (prev && !adjacent(prev, item)) {
      out.push(current);
      current = [];
    }
    current.push(item);
  }
  if (current.length > 0) out.push(current);
  return out;
}

function gridLines(y: (v: number) => number, values: number[]) {
  return values.map((v) => (
    <line
      key={v}
      x1={PAD_L}
      x2={PAD_L + PLOT_W}
      y1={y(v)}
      y2={y(v)}
      stroke="var(--border)"
      strokeWidth={1}
      strokeDasharray="4 4"
    />
  ));
}

function RevenueCard({ d }: { d: RevenueData }) {
  const values = d.points
    .map((p) => p.revenueYi)
    .filter((v): v is number => v != null);
  const max = values.length ? Math.max(...values) : 0;
  const min = values.length ? Math.min(0, ...values) : 0;
  const yMax = max > 0 ? max * 1.15 : 1;
  const yMin = min < 0 ? min * 1.15 : 0;
  const x = (month: number) => PAD_L + ((month - 1) / 11) * PLOT_W;
  const y = (v: number) =>
    PAD_T + PLOT_H - ((v - yMin) / (yMax - yMin)) * PLOT_H;
  const compareMonth = d.compareMonth;

  return (
    <section className="card" aria-label="近三年月營收走勢圖">
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "2px 14px",
          alignItems: "baseline",
          justifyContent: "space-between",
        }}
      >
        <h3 style={{ margin: 0 }}>近三年月營收走勢圖（1~12月）</h3>
        <span style={{ fontSize: 12, color: "var(--dim)" }}>
          {d.years.map((yr, i) => (
            <span key={yr} style={{ marginLeft: i === 0 ? 0 : 12 }}>
              <span
                aria-hidden
                style={{
                  display: "inline-block",
                  width: 9,
                  height: 9,
                  borderRadius: "50%",
                  background: YEAR_COLORS[i % YEAR_COLORS.length],
                  marginRight: 4,
                }}
              />
              {yr}
            </span>
          ))}
        </span>
      </div>

      {d.financialNote && (
        <p style={{ fontSize: 13.5, marginTop: 10, lineHeight: 1.6 }}>
          {d.financialNote}
        </p>
      )}

      {d.points.length === 0 ? (
        <p style={{ fontSize: 14, marginTop: 10 }}>{d.missingNote}</p>
      ) : (
        <>
          {compareMonth != null && (
            <div
              style={{
                background: "var(--soft)",
                borderRadius: 8,
                padding: "10px 12px",
                marginTop: 10,
              }}
            >
              <div
                style={{ fontSize: 13, fontWeight: 700, color: "var(--accent)" }}
              >
                {compareMonth}月營收比較
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(3, 1fr)",
                  gap: 8,
                  marginTop: 4,
                }}
              >
                {d.compare.map((c, i) => (
                  <div key={c.year}>
                    <div style={{ fontSize: 12, color: "var(--dim)" }}>
                      <span
                        aria-hidden
                        style={{
                          display: "inline-block",
                          width: 8,
                          height: 8,
                          borderRadius: "50%",
                          background: YEAR_COLORS[i % YEAR_COLORS.length],
                          marginRight: 4,
                        }}
                      />
                      {c.year}年
                    </div>
                    <div className="num" style={{ fontSize: 18 }}>
                      {fmtYiTiered(c.revenueYi)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <svg
            viewBox={`0 0 ${W} ${H}`}
            style={{ width: "100%", height: "auto", display: "block", marginTop: 6 }}
            role="img"
            aria-label={`近三年月營收走勢圖，最新資料年月 ${d.latestYearMonth ?? "—"}，${compareMonth ?? ""}月營收 ${d.compare.map((c) => `${c.year}年 ${fmtYiTiered(c.revenueYi)}`).join("、")}`}
          >
            {gridLines(y, [yMax / 1.15, yMax / 2.3])}
            <line
              x1={PAD_L}
              x2={PAD_L + PLOT_W}
              y1={y(0)}
              y2={y(0)}
              stroke="var(--border)"
              strokeWidth={1}
            />
            <text x={PAD_L - 6} y={y(max) + 4} textAnchor="end" fontSize={11} fill="var(--dim)">
              {fmtYiTiered(max)}
            </text>
            <text x={PAD_L - 6} y={y(max / 2) + 4} textAnchor="end" fontSize={11} fill="var(--dim)">
              {fmtYiTiered(max / 2)}
            </text>
            {min < 0 && (
              <text x={PAD_L - 6} y={y(min) + 4} textAnchor="end" fontSize={11} fill="var(--dim)">
                {fmtYiTiered(min)}
              </text>
            )}
            {compareMonth != null && (
              <line
                x1={x(compareMonth)}
                x2={x(compareMonth)}
                y1={PAD_T}
                y2={y(0)}
                stroke="var(--dim)"
                strokeWidth={1}
                strokeDasharray="3 4"
                opacity={0.6}
              />
            )}
            {d.years.map((yr, i) => {
              const pts = d.points
                .filter((p) => p.year === yr)
                .sort((a, b) => a.month - b.month);
              const segs = segments(
                pts,
                (p) => p.revenueYi,
                (a, b) => b.month - a.month === 1,
              );
              return (
                <g key={yr}>
                  {segs
                    .filter((s) => s.length > 1)
                    .map((s, si) => (
                      <polyline
                        key={si}
                        points={s
                          .map((p) => `${x(p.month)},${y(p.revenueYi ?? 0)}`)
                          .join(" ")}
                        fill="none"
                        stroke={YEAR_COLORS[i % YEAR_COLORS.length]}
                        strokeWidth={2.5}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                    ))}
                  {pts.map((p) =>
                    p.revenueYi != null ? (
                      <circle
                        key={p.month}
                        cx={x(p.month)}
                        cy={y(p.revenueYi)}
                        r={p.month === compareMonth ? 5.5 : 4}
                        fill={YEAR_COLORS[i % YEAR_COLORS.length]}
                        stroke="var(--surface)"
                        strokeWidth={1.5}
                      />
                    ) : null,
                  )}
                </g>
              );
            })}
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
              <text
                key={m}
                x={x(m)}
                y={H - 10}
                textAnchor="middle"
                fontSize={11}
                fontWeight={m === compareMonth ? 800 : 400}
                fill={m === compareMonth ? "var(--text)" : "var(--dim)"}
              >
                {m}
              </text>
            ))}
          </svg>

          <details>
            <summary style={{ fontSize: 12.5, color: "var(--dim)", cursor: "pointer" }}>
              看數據表（已存月份）
            </summary>
            <table className="mini" style={{ marginTop: 8 }}>
              <thead>
                <tr>
                  <th>資料年月</th>
                  <th className="r">營收</th>
                  <th className="r">年增</th>
                </tr>
              </thead>
              <tbody>
                {[...d.points]
                  .sort((a, b) => b.year - a.year || b.month - a.month)
                  .map((p) => (
                    <tr key={`${p.year}-${p.month}`}>
                      <td className="num">
                        {p.year}-{String(p.month).padStart(2, "0")}
                      </td>
                      <td className="r num">{fmtYiTiered(p.revenueYi)}</td>
                      <td className={`r num ${chgCls(p.yoyPct)}`}>
                        {fmtPct(p.yoyPct, 1)}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </details>
        </>
      )}

      {footnote(
        `${d.sourceNote}・資料年月 ${d.latestYearMonth ?? "—"}${d.reportDate ? `・出表日期 ${d.reportDate}` : ""}・本站已存 ${d.storedMonths} 個月${d.earliestYearMonth ? `（${d.earliestYearMonth} 起）` : ""}；最新一月為官方 OpenAPI、歷史為公開資訊觀測站彙總表回補，圖上只畫已存月份。`,
      )}
    </section>
  );
}

function LatestBox({
  label,
  value,
  color,
}: {
  label: string;
  value: string;
  color: string;
}) {
  return (
    <div
      style={{
        background: "var(--soft)",
        borderRadius: 8,
        padding: "10px 12px",
        marginTop: 10,
        display: "flex",
        flexWrap: "wrap",
        gap: "2px 14px",
        alignItems: "baseline",
        justifyContent: "space-between",
      }}
    >
      <span style={{ fontSize: 13.5 }}>{label}</span>
      <span className="num" style={{ fontSize: 20, color }}>
        {value}
      </span>
    </div>
  );
}

function quarterXLabels(
  quarters: IncomeData["quarters"],
  x: (i: number) => number,
) {
  const n = quarters.length;
  return quarters.map((q, i) => {
    const show = n <= 6 || i === 0 || i === n - 1 || i % 3 === 0;
    if (!show) return null;
    return (
      <text
        key={q.label}
        x={x(i)}
        y={H - 10}
        textAnchor="middle"
        fontSize={11}
        fontWeight={i === n - 1 ? 800 : 400}
        fill={i === n - 1 ? "var(--text)" : "var(--dim)"}
      >
        {q.label}
      </text>
    );
  });
}

function GrossMarginCard({ d }: { d: IncomeData }) {
  const values = d.quarters
    .map((q) => q.grossMarginPct)
    .filter((v): v is number => v != null);
  const hasChart = values.length > 0;
  const lo = hasChart ? Math.min(...values) : 0;
  const hi = hasChart ? Math.max(...values) : 0;
  const pad = Math.max(2, (hi - lo) * 0.25);
  const yMin = lo - pad;
  const yMax = hi + pad;
  const n = d.quarters.length;
  const x = (i: number) =>
    n <= 1 ? PAD_L + PLOT_W / 2 : PAD_L + (i / (n - 1)) * PLOT_W;
  const y = (v: number) =>
    PAD_T + PLOT_H - ((v - yMin) / (yMax - yMin)) * PLOT_H;
  const segs = segments(
    d.quarters.map((q, i) => ({ ...q, i })),
    (q) => q.grossMarginPct,
    (a, b) =>
      (b.year - a.year) * 4 + (b.quarter - a.quarter) === 1,
  );

  return (
    <section className="card" aria-label="近三年毛利率走勢圖">
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "2px 14px",
          alignItems: "baseline",
          justifyContent: "space-between",
        }}
      >
        <h3 style={{ margin: 0 }}>近三年毛利率走勢圖（%）</h3>
        <span style={{ fontSize: 12, color: "var(--dim)" }}>逐季單季毛利率</span>
      </div>

      {d.latestLabel && (
        <LatestBox
          label={`${d.latestLabel}（${d.latestYear != null && d.latestQuarter != null ? quarterEnd(d.latestYear, d.latestQuarter) : ""}）單季毛利率`}
          value={
            d.latestGrossMarginPct != null
              ? `${d.latestGrossMarginPct.toFixed(1)}%`
              : d.industryType && d.industryType !== "ci"
                ? "無毛利欄位"
                : "單季待回補"
          }
          color={MARGIN_COLOR}
        />
      )}
      {d.grossMarginNote && (
        <p style={{ fontSize: 13.5, marginTop: 10, lineHeight: 1.6 }}>
          {d.grossMarginNote}
          {d.latestCumGrossMarginPct != null && d.latestGrossMarginPct == null
            ? `最新一季累計毛利率（年初至該季底）為 ${d.latestCumGrossMarginPct.toFixed(1)}%，僅供對照、不是單季毛利率。`
            : ""}
        </p>
      )}

      {hasChart && (
        <>
          <p
            className="sub"
            style={{ margin: "8px 0 0", textAlign: "right", fontSize: 12 }}
          >
            近三年高 {d.grossMarginHigh?.toFixed(1)}%／低{" "}
            {d.grossMarginLow?.toFixed(1)}%
          </p>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            style={{ width: "100%", height: "auto", display: "block" }}
            role="img"
            aria-label={`近三年單季毛利率走勢圖，最新 ${d.latestLabel ?? "—"} ${d.latestGrossMarginPct != null ? `${d.latestGrossMarginPct.toFixed(1)}%` : "單季待回補"}，近三年高 ${d.grossMarginHigh?.toFixed(1)}%、低 ${d.grossMarginLow?.toFixed(1)}%`}
          >
            {gridLines(y, [hi, (hi + lo) / 2, lo])}
            <text x={PAD_L - 6} y={y(hi) + 4} textAnchor="end" fontSize={11} fill="var(--dim)">
              {hi.toFixed(1)}
            </text>
            <text x={PAD_L - 6} y={y(lo) + 4} textAnchor="end" fontSize={11} fill="var(--dim)">
              {lo.toFixed(1)}
            </text>
            {segs
              .filter((s) => s.length > 1)
              .map((s, si) => (
                <polyline
                  key={si}
                  points={s
                    .map((q) => `${x(q.i)},${y(q.grossMarginPct ?? 0)}`)
                    .join(" ")}
                  fill="none"
                  stroke={MARGIN_COLOR}
                  strokeWidth={2.5}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ))}
            {d.quarters.map((q, i) =>
              q.grossMarginPct != null ? (
                <circle
                  key={q.label}
                  cx={x(i)}
                  cy={y(q.grossMarginPct)}
                  r={i === n - 1 ? 5.5 : 4}
                  fill={MARGIN_COLOR}
                  stroke="var(--surface)"
                  strokeWidth={1.5}
                />
              ) : null,
            )}
            {quarterXLabels(d.quarters, x)}
          </svg>
          <details>
            <summary style={{ fontSize: 12.5, color: "var(--dim)", cursor: "pointer" }}>
              看數據表（已存季別）
            </summary>
            <table className="mini" style={{ marginTop: 8 }}>
              <thead>
                <tr>
                  <th>季別</th>
                  <th className="r">單季毛利率</th>
                </tr>
              </thead>
              <tbody>
                {[...d.quarters].reverse().map((q) => (
                  <tr key={q.label}>
                    <td className="num">
                      {q.label}（{quarterEnd(q.year, q.quarter)}）
                    </td>
                    <td className="r num">
                      {q.grossMarginPct != null
                        ? `${q.grossMarginPct.toFixed(2)}%`
                        : d.industryType && d.industryType !== "ci"
                          ? "無毛利欄位"
                          : "單季待回補"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}

      {footnote(
        `${d.sourceNote}・毛利率＝營業毛利（毛損）淨額÷營業收入，單季口徑（本季累計減上季累計）・最新季別 ${d.latestLabel ?? "—"}${d.reportDate ? `・出表日期 ${d.reportDate}` : ""}・本站已存 ${d.storedQuarters} 季${d.earliestLabel ? `（${d.earliestLabel} 起）` : ""}；最新一季為官方 OpenAPI、歷史為公開資訊觀測站彙總表回補，圖上只畫已存季別。`,
      )}
    </section>
  );
}

function EpsCard({ d }: { d: IncomeData }) {
  const values = d.quarters
    .map((q) => q.epsSingle)
    .filter((v): v is number => v != null);
  const hasChart = values.length > 0;
  const lo = hasChart ? Math.min(0, ...values) : 0;
  const hi = hasChart ? Math.max(0, ...values) : 0;
  const pad = Math.max(0.1, (hi - lo) * 0.18);
  const yMin = lo - (lo < 0 ? pad : 0);
  const yMax = hi + pad;
  const n = d.quarters.length;
  const step = n > 0 ? PLOT_W / n : PLOT_W;
  const x = (i: number) => PAD_L + step * (i + 0.5);
  const y = (v: number) =>
    PAD_T + PLOT_H - ((v - yMin) / (yMax - yMin)) * PLOT_H;
  const barW = Math.min(34, step * 0.55);
  const segs = segments(
    d.quarters.map((q, i) => ({ ...q, i })),
    (q) => q.epsSingle,
    (a, b) => (b.year - a.year) * 4 + (b.quarter - a.quarter) === 1,
  );

  return (
    <section className="card" aria-label="近三年 EPS 走勢圖">
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "2px 14px",
          alignItems: "baseline",
          justifyContent: "space-between",
        }}
      >
        <h3 style={{ margin: 0 }}>近三年 EPS 走勢圖</h3>
        <span style={{ fontSize: 12, color: "var(--dim)" }}>
          單季 EPS・單位：TWD／股
        </span>
      </div>

      {d.latestLabel && (
        <LatestBox
          label={`${d.latestLabel}（${d.latestYear != null && d.latestQuarter != null ? quarterEnd(d.latestYear, d.latestQuarter) : ""}）單季 EPS`}
          value={
            d.latestEpsSingle != null
              ? d.latestEpsSingle.toFixed(2)
              : "單季待回補"
          }
          color={EPS_COLOR}
        />
      )}
      {d.epsNote && (
        <p style={{ fontSize: 13.5, marginTop: 10, lineHeight: 1.6 }}>
          {d.epsNote}
          {d.latestEpsCum != null && d.latestEpsSingle == null
            ? `最新一季累計 EPS（年初至該季底）為 ${d.latestEpsCum.toFixed(2)} 元，僅供對照、不是單季 EPS。`
            : ""}
        </p>
      )}

      {hasChart && (
        <>
          <p
            className="sub"
            style={{ margin: "8px 0 0", textAlign: "right", fontSize: 12 }}
          >
            近三年高 {d.epsHigh?.toFixed(2)}／低 {d.epsLow?.toFixed(2)}
          </p>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            style={{ width: "100%", height: "auto", display: "block" }}
            role="img"
            aria-label={`近三年單季 EPS 走勢圖，最新 ${d.latestLabel ?? "—"} ${d.latestEpsSingle != null ? d.latestEpsSingle.toFixed(2) : "單季待回補"} 元，近三年高 ${d.epsHigh?.toFixed(2)}、低 ${d.epsLow?.toFixed(2)}`}
          >
            {gridLines(y, [hi])}
            <text x={PAD_L - 6} y={y(hi) + 4} textAnchor="end" fontSize={11} fill="var(--dim)">
              {hi.toFixed(2)}
            </text>
            {lo < 0 && (
              <text x={PAD_L - 6} y={y(lo) + 4} textAnchor="end" fontSize={11} fill="var(--dim)">
                {lo.toFixed(2)}
              </text>
            )}
            {d.quarters.map((q, i) =>
              q.epsSingle != null ? (
                <rect
                  key={q.label}
                  x={x(i) - barW / 2}
                  y={Math.min(y(q.epsSingle), y(0))}
                  width={barW}
                  height={Math.max(1, Math.abs(y(q.epsSingle) - y(0)))}
                  fill={i === n - 1 ? EPS_COLOR : EPS_BAR}
                  rx={2}
                />
              ) : null,
            )}
            <line
              x1={PAD_L}
              x2={PAD_L + PLOT_W}
              y1={y(0)}
              y2={y(0)}
              stroke="var(--dim)"
              strokeWidth={1}
            />
            {segs
              .filter((s) => s.length > 1)
              .map((s, si) => (
                <polyline
                  key={si}
                  points={s
                    .map((q) => `${x(q.i)},${y(q.epsSingle ?? 0)}`)
                    .join(" ")}
                  fill="none"
                  stroke={EPS_COLOR}
                  strokeWidth={2.5}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ))}
            {d.quarters.map((q, i) =>
              q.epsSingle != null ? (
                <circle
                  key={q.label}
                  cx={x(i)}
                  cy={y(q.epsSingle)}
                  r={i === n - 1 ? 5.5 : 4}
                  fill={EPS_COLOR}
                  stroke="var(--surface)"
                  strokeWidth={1.5}
                />
              ) : null,
            )}
            {quarterXLabels(d.quarters, x)}
          </svg>
          <details>
            <summary style={{ fontSize: 12.5, color: "var(--dim)", cursor: "pointer" }}>
              看數據表（已存季別）
            </summary>
            <table className="mini" style={{ marginTop: 8 }}>
              <thead>
                <tr>
                  <th>季別</th>
                  <th className="r">單季 EPS（元）</th>
                  <th className="r">累計 EPS（元）</th>
                </tr>
              </thead>
              <tbody>
                {[...d.quarters].reverse().map((q) => (
                  <tr key={q.label}>
                    <td className="num">
                      {q.label}（{quarterEnd(q.year, q.quarter)}）
                    </td>
                    <td className="r num">
                      {q.epsSingle != null ? q.epsSingle.toFixed(2) : "單季待回補"}
                    </td>
                    <td className="r num">
                      {q.epsCum != null ? q.epsCum.toFixed(2) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}

      {footnote(
        `${d.sourceNote}・基本每股盈餘（元），單季口徑（本季累計減上季累計；表上公布值為年初至該季底累計）・最新季別 ${d.latestLabel ?? "—"}${d.reportDate ? `・出表日期 ${d.reportDate}` : ""}・本站已存 ${d.storedQuarters} 季${d.earliestLabel ? `（${d.earliestLabel} 起）` : ""}；最新一季為官方 OpenAPI、歷史為公開資訊觀測站彙總表回補，圖上只畫已存季別。`,
      )}
    </section>
  );
}

export function FundamentalsCards({ symbol }: { symbol: string }) {
  const isEtf = symbol.startsWith("00");
  const query = useQuery({
    queryKey: qk.focusFundamentals(symbol),
    queryFn: () => api.getFocusFundamentals({ symbol }),
    staleTime: STALE.intraday,
    enabled: !isEtf,
  });
  const d = query.data;

  // ETF（0050、0056、00878、00919 等）為受益憑證，沒有公司財報
  // 與月營收：三張圖整組不顯示（深入區亦不掛載，這裡再擋一次）。
  if (isEtf) return null;

  if (query.isPending) {
    return (
      <section className="card" aria-label="基本面三圖">
        <h3>基本面（月營收・毛利率・EPS）</h3>
        <p style={{ fontSize: 14 }}>基本面資料載入中…（讀本站資料庫）</p>
      </section>
    );
  }
  if (!d) {
    return (
      <section className="card" aria-label="基本面三圖">
        <h3>基本面（月營收・毛利率・EPS）</h3>
        <p style={{ fontSize: 14 }}>
          基本面資料暫時無法取得，請稍後重新整理。
          <button
            type="button"
            className="refresh-btn"
            style={{ marginLeft: 8 }}
            onClick={() => void query.refetch()}
          >
            重新載入
          </button>
        </p>
      </section>
    );
  }
  return (
    <>
      {!d.history.complete && d.history.note && (
        <section className="card" aria-label="基本面歷史回補進度">
          <p style={{ fontSize: 13.5, margin: 0, lineHeight: 1.6 }}>
            {d.history.note}
          </p>
        </section>
      )}
      <RevenueCard d={d.revenue} />
      <GrossMarginCard d={d.income} />
      <EpsCard d={d.income} />
    </>
  );
}
