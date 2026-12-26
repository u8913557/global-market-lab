import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { chgCls, fmtInt, fmtPct, fmtPp, fmtPrice, fmtSigned, fmtYiMax1, footnote } from "./shared";
import { STALE, qk } from "./query-keys";

// ETF 專屬區塊 (added 2026-12-14, user request: ETF 深入區不放
// 月營收／基本面空卡，改放 ETF 才有的七個區塊 — 成分股明細、
// 配息紀錄、淨值與折溢價、績效表現、費用率、追蹤誤差、基金
// 規模變化；只在 ETF 深入區顯示，個股不顯示）。資料由
// getFocusEtfDetail 一次回傳：證交所優先（MIS 淨值揭露、e添富
// 淨值走勢／月規模、t187ap47_L 追蹤指數）、其次 Yahoo Finance
// （配息事件、還原收盤績效、對照指數），成分股讀本站每月更新
// 的投信官網快照。抓不到的區塊明示缺資料與原因（費用率無彙總
// 來源、上櫃 ETF 無 e添富歷史、債券 ETF 無對照指數序列），
// 不硬塞假資料。

type EtfDetail = ApiResponse<typeof api, "getFocusEtfDetail">;

/** Simple line chart for the daily NAV history (downsampled to
 *  at most ~240 points so the polyline stays light). */
function NavChart({ d }: { d: EtfDetail["nav"] }) {
  const points = d.history;
  if (points.length < 2) return null;
  const step = Math.max(1, Math.floor(points.length / 240));
  const sampled = points.filter((_, i) => i % step === 0 || i === points.length - 1);
  const values = sampled.map((p) => p.nav);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = Math.max((hi - lo) * 0.08, hi * 0.005);
  const W = 640;
  const H = 200;
  const PAD_L = 52;
  const PAD_R = 14;
  const PAD_T = 14;
  const PAD_B = 26;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const x = (i: number) =>
    PAD_L + (sampled.length <= 1 ? plotW / 2 : (i / (sampled.length - 1)) * plotW);
  const y = (v: number) =>
    PAD_T + plotH - ((v - (lo - pad)) / (hi - lo + pad * 2)) * plotH;
  const first = sampled[0];
  const last = sampled[sampled.length - 1];
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: "100%", height: "auto", display: "block", marginTop: 6 }}
      role="img"
      aria-label={`淨值走勢圖，${first?.date ?? ""} 淨值 ${first ? fmtPrice(first.nav) : "—"}，${last?.date ?? ""} 淨值 ${last ? fmtPrice(last.nav) : "—"}`}
    >
      <text x={PAD_L - 6} y={y(hi) + 4} textAnchor="end" fontSize={11} fill="var(--dim)">
        {fmtPrice(hi)}
      </text>
      <text x={PAD_L - 6} y={y(lo) + 4} textAnchor="end" fontSize={11} fill="var(--dim)">
        {fmtPrice(lo)}
      </text>
      <polyline
        points={sampled.map((p, i) => `${x(i)},${y(p.nav)}`).join(" ")}
        fill="none"
        stroke="#1565c0"
        strokeWidth={2.2}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <text x={PAD_L} y={H - 8} fontSize={11} fill="var(--dim)">
        {first?.date ?? ""}
      </text>
      <text x={W - PAD_R} y={H - 8} textAnchor="end" fontSize={11} fill="var(--dim)">
        {last?.date ?? ""}
      </text>
    </svg>
  );
}

/** Monthly fund-scale bars (last 12 complete months). */
function ScaleChart({ d }: { d: EtfDetail["scale"] }) {
  const monthly = d.monthly;
  if (monthly.length < 2) return null;
  const max = Math.max(...monthly.map((m) => m.scaleYi));
  const W = 640;
  const H = 200;
  const PAD_L = 52;
  const PAD_R = 14;
  const PAD_T = 16;
  const PAD_B = 30;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const step = plotW / monthly.length;
  const barW = Math.min(38, step * 0.62);
  const y = (v: number) => PAD_T + plotH - (v / (max * 1.12)) * plotH;
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: "100%", height: "auto", display: "block", marginTop: 6 }}
      role="img"
      aria-label={`月規模走勢，${monthly[0]?.label ?? ""} ${fmtYiMax1(monthly[0]?.scaleYi ?? null)}，${monthly[monthly.length - 1]?.label ?? ""} ${fmtYiMax1(monthly[monthly.length - 1]?.scaleYi ?? null)}`}
    >
      <text x={PAD_L - 6} y={y(max) + 4} textAnchor="end" fontSize={11} fill="var(--dim)">
        {fmtYiMax1(max)}
      </text>
      {monthly.map((m, i) => (
        <g key={m.label}>
          <rect
            x={PAD_L + step * i + (step - barW) / 2}
            y={y(m.scaleYi)}
            width={barW}
            height={Math.max(1, y(0) - y(m.scaleYi))}
            fill={i === monthly.length - 1 ? "#1565c0" : "#8fc1ee"}
            rx={2}
          />
          <text
            x={PAD_L + step * i + step / 2}
            y={H - 16}
            textAnchor="middle"
            fontSize={10}
            fill="var(--dim)"
          >
            {m.label.slice(2)}
          </text>
        </g>
      ))}
      <line
        x1={PAD_L}
        x2={PAD_L + plotW}
        y1={y(0)}
        y2={y(0)}
        stroke="var(--dim)"
        strokeWidth={1}
      />
    </svg>
  );
}

/* 成分比例圓餅圖 (2026-12-25, user request): donut pies for both
   the constituent weights and the industry distribution, shown
   side by side in their own sections (no toggle hiding either).
   Tapping a slice or its legend row highlights it and the centre
   shows that slice's share; tapping again clears. The exact
   numbers stay in the tables below — the pies are for proportions. */
const PIE_COLORS = [
  "#1e5a8a", "#b3541e", "#2e7d5b", "#8a2f4b", "#5b4b9e",
  "#a67c00", "#0f7a7a", "#7a4a21", "#4a6b2f", "#96506e",
];
const PIE_OTHER_COLOR = "#9a8f74";

export type PieSlice = { label: string; sub?: string; weight: number; other?: boolean };

function pieArcPath(cx: number, cy: number, rOuter: number, rInner: number, a0: number, a1: number) {
  const p = (r: number, a: number) =>
    `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return [
    `M${p(rOuter, a0)}`,
    `A${rOuter},${rOuter} 0 ${large} 1 ${p(rOuter, a1)}`,
    `L${p(rInner, a1)}`,
    `A${rInner},${rInner} 0 ${large} 0 ${p(rInner, a0)}`,
    "Z",
  ].join(" ");
}

export function WeightPie({
  slices,
  centerLabel,
  centerValue,
  ariaLabel,
}: {
  slices: PieSlice[];
  centerLabel: string;
  centerValue: string;
  ariaLabel: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const total = slices.reduce((s, x) => s + Math.max(0, x.weight), 0);
  if (total <= 0 || slices.length === 0) return null;
  const colorOf = (s: PieSlice, i: number) =>
    s.other ? PIE_OTHER_COLOR : (PIE_COLORS[i % PIE_COLORS.length] ?? PIE_OTHER_COLOR);
  const C = 100;
  const R_OUT = 92;
  const R_IN = 54;
  let acc = -Math.PI / 2;
  const arcs = slices.map((s) => {
    const sweep = (Math.max(0, s.weight) / total) * Math.PI * 2;
    // Small gap between slices so neighbours stay distinguishable.
    // A (near-)full circle keeps a hairline gap: identical arc
    // endpoints would make SVG drop the slice entirely.
    const gap = Math.min(0.012, sweep * 0.2);
    const a0 = acc + gap / 2;
    const a1 = acc + Math.max(gap, sweep - gap / 2);
    acc += sweep;
    return { a0, a1 };
  });
  const shown = active != null ? slices[active] : undefined;
  const toggle = (i: number) => setActive((cur) => (cur === i ? null : i));
  return (
    <div className="etf-pie-wrap">
      <svg
        className="etf-pie"
        viewBox="0 0 200 200"
        role="img"
        aria-label={`${ariaLabel}：${slices.map((s) => `${s.label} ${s.weight.toFixed(2)}%`).join("、")}`}
      >
        {slices.map((s, i) => {
          const arc = arcs[i];
          if (!arc) return null;
          const dimmed = active != null && active !== i;
          return (
            <path
              key={`${s.label}-${i}`}
              d={pieArcPath(C, C, active === i ? R_OUT + 4 : R_OUT, R_IN, arc.a0, arc.a1)}
              fill={colorOf(s, i)}
              opacity={dimmed ? 0.28 : 1}
              stroke="var(--surface)"
              strokeWidth={1}
              style={{ cursor: "pointer", transition: "opacity .15s ease" }}
              onClick={() => toggle(i)}
            >
              <title>{`${s.label} ${s.weight.toFixed(2)}%`}</title>
            </path>
          );
        })}
        <text x={C} y={C - 6} textAnchor="middle" fontSize={13} fontWeight={700} fill="var(--text)">
          {shown ? (shown.label.length > 9 ? `${shown.label.slice(0, 9)}…` : shown.label) : centerLabel}
        </text>
        <text x={C} y={C + 16} textAnchor="middle" fontSize={16} fontWeight={800} fill="var(--text)" className="num">
          {shown ? `${shown.weight.toFixed(2)}%` : centerValue}
        </text>
      </svg>
      <ul className="etf-pie-legend">
        {slices.map((s, i) => (
          <li key={`${s.label}-${i}`}>
            <button
              type="button"
              className={`etf-pie-legend-btn${active === i ? " on" : ""}`}
              aria-pressed={active === i}
              aria-label={`${s.label} 權重 ${s.weight.toFixed(2)}%`}
              onClick={() => toggle(i)}
            >
              <span className="etf-pie-dot" style={{ background: colorOf(s, i) }} aria-hidden="true" />
              <span className="etf-pie-legend-name">
                {s.label}
                {s.sub ? <span className="stk-code"> {s.sub}</span> : null}
              </span>
              <span className="num etf-pie-legend-val">{s.weight.toFixed(2)}%</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Group the long tail into one 其他 slice so the pie stays readable. */
export function groupedSlices(rows: PieSlice[], maxSlices: number, otherLabel: string): PieSlice[] {
  const sorted = [...rows].filter((r) => r.weight > 0).sort((a, b) => b.weight - a.weight);
  if (sorted.length <= maxSlices) return sorted;
  const head = sorted.slice(0, maxSlices - 1);
  const restWeight = sorted.slice(maxSlices - 1).reduce((s, r) => s + r.weight, 0);
  return [...head, { label: otherLabel, weight: restWeight, other: true }];
}

export function EtfDetailCards({ symbol }: { symbol: string }) {
  const isEtf = symbol.startsWith("00");
  const query = useQuery({
    queryKey: qk.focusEtfDetail(symbol),
    queryFn: () => api.getFocusEtfDetail({ symbol }),
    staleTime: STALE.intraday,
    enabled: isEtf,
  });
  const d = query.data;

  // ETF 專屬區塊只在 ETF 深入區顯示（focus.tsx 亦只對 ETF 掛載）。
  if (!isEtf) return null;
  if (query.isPending) {
    return (
      <section className="card" aria-label="ETF 專屬區塊">
        <h3>ETF 明細（成分股・配息・淨值・績效）</h3>
        <p style={{ fontSize: 14 }}>ETF 資料載入中…（證交所與 Yahoo Finance）</p>
      </section>
    );
  }
  if (!d) {
    return (
      <section className="card" aria-label="ETF 專屬區塊">
        <h3>ETF 明細（成分股・配息・淨值・績效）</h3>
        <p style={{ fontSize: 14 }}>
          ETF 資料暫時無法取得，請稍後重新整理。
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

  const c = d.constituents;
  const div = d.dividends;
  const nav = d.nav;
  const perf = d.performance;
  const scale = d.scale;

  // 圓餅圖資料：成分股（前 N 大＋其他）與產業分布各一張。
  const topWeight = c.top.reduce((s, r) => s + r.weight, 0);
  const restWeight = 100 - topWeight;
  const stockSlices: PieSlice[] = [
    ...c.top.map((r) => ({ label: r.name, sub: r.code, weight: r.weight })),
    ...(restWeight > 0.05
      ? [{
          label: c.count > c.top.length ? `其他 ${c.count - c.top.length} 檔` : "其他（含現金等）",
          weight: restWeight,
          other: true,
        }]
      : []),
  ];
  const industrySlices = groupedSlices(
    c.industries.map((r) => ({ label: r.name, weight: r.weight })),
    10,
    "其他產業",
  );
  const industryTotal = industrySlices.reduce((s, r) => s + r.weight, 0);

  return (
    <>
      {/* ======= 1. 成分股明細 ======= */}
      <section className="card" aria-label="ETF 成分股明細">
        <h3>成分股明細（前 10 大）</h3>
        {d.basics.indexName && (
          <p className="kv" style={{ margin: "2px 0 8px" }}>
            追蹤指數：<b>{d.basics.indexName}</b>
            {d.basics.listingDate ? `・上市 ${d.basics.listingDate}` : ""}
          </p>
        )}
        {c.top.length === 0 ? (
          <p style={{ fontSize: 14 }}>{c.note}</p>
        ) : (
          <>
            <p className="sub" style={{ margin: "2px 0 6px" }}>
              共 {c.count} 檔成分・前 10 大合計{" "}
              {c.top10Weight != null ? `${c.top10Weight.toFixed(2)}%` : "—"}
              {c.dataDate ? `・資料日期 ${c.dataDate}` : ""}
              {c.source ? `・${c.source}` : ""}
            </p>
            <h4 className="sim-h" style={{ marginTop: 8 }}>
              前 {c.top.length} 大成分股權重
            </h4>
            <WeightPie
              slices={stockSlices}
              centerLabel={`前 ${c.top.length} 大合計`}
              centerValue={`${topWeight.toFixed(1)}%`}
              ariaLabel="ETF 成分股權重圓餅圖"
            />
            <p className="sub" style={{ margin: "2px 0 10px" }}>
              點扇形或圖例看單一比例，再點一次取消。
              {restWeight > 0.05 && c.count > c.top.length
                ? `「其他」為前 ${c.top.length} 大以外成分與現金等合計（100% 減前 ${c.top.length} 大權重）。`
                : ""}
            </p>
            <table className="mini">
              <thead>
                <tr>
                  <th>成分股</th>
                  <th>產業</th>
                  <th className="r">權重</th>
                </tr>
              </thead>
              <tbody>
                {c.top.map((r) => (
                  <tr key={r.code}>
                    <td>
                      {r.name} <span className="stk-code">{r.code}</span>
                    </td>
                    <td>{r.industry}</td>
                    <td className="r num">{r.weight.toFixed(2)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {c.industries.length > 0 && (
              <>
                <h4 className="sim-h">產業分布（全部成分）</h4>
                <WeightPie
                  slices={industrySlices}
                  centerLabel="產業合計"
                  centerValue={`${industryTotal.toFixed(1)}%`}
                  ariaLabel="ETF 產業分布圓餅圖"
                />
                <p className="sub" style={{ margin: "2px 0 10px" }}>
                  點扇形或圖例看單一產業比例，再點一次取消。
                  {c.industries.length > industrySlices.length
                    ? `圓餅只列前 ${industrySlices.length - 1} 大產業，其餘併入「其他產業」；下表為全部 ${c.industries.length} 個產業。`
                    : ""}
                </p>
                <table className="mini">
                  <tbody>
                    {c.industries.map((r) => (
                      <tr key={r.name}>
                        <td>{r.name}</td>
                        <td className="r num">{r.weight.toFixed(2)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            {footnote(c.note)}
          </>
        )}
      </section>

      {/* ======= 2. 配息紀錄 ======= */}
      <section className="card" aria-label="ETF 配息紀錄">
        <h3>配息紀錄</h3>
        <div className="tiles">
          <div className="tile">
            <div className="lab">配息頻率</div>
            <div className="val" style={{ fontSize: 17 }}>
              {div.frequencyLabel.replace(/（.*）$/, "")}
            </div>
            <div className="note">近 12 個月除息 {div.trailing12mCount} 次</div>
          </div>
          <div className="tile">
            <div className="lab">近 12 個月配息合計</div>
            <div className="val num" style={{ fontSize: 17 }}>
              {div.trailing12mCash != null
                ? `${div.trailing12mCash.toFixed(2)} 元`
                : "—"}
            </div>
            <div className="note">每受益權單位</div>
          </div>
          <div className="tile">
            <div className="lab">推算殖利率</div>
            <div className="val num" style={{ fontSize: 17 }}>
              {div.trailingYieldPct != null
                ? `${div.trailingYieldPct.toFixed(2)}%`
                : "—"}
            </div>
            <div className="note">近 12 個月配息 ÷ 最新價</div>
          </div>
        </div>
        {div.rows.length === 0 ? (
          <p style={{ fontSize: 14, marginTop: 10 }}>{div.note}</p>
        ) : (
          <>
            <table className="mini" style={{ marginTop: 10 }}>
              <thead>
                <tr>
                  <th>除息日</th>
                  <th className="r">每單位配息（元）</th>
                </tr>
              </thead>
              <tbody>
                {div.rows.map((r) => (
                  <tr key={r.date}>
                    <td className="num">
                      {r.date}
                      {r.upcoming ? "（預告）" : ""}
                    </td>
                    <td className="r num">
                      {r.amountPerShare != null
                        ? r.amountPerShare.toFixed(3).replace(/0+$/, "").replace(/\.$/, ".0")
                        : "金額未公告"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="sub" style={{ margin: "6px 0 0" }}>
              歷次共 {div.totalCount} 次，上表列最近 {div.rows.length} 次。
            </p>
            {footnote(`${div.frequencyLabel}。${div.note}`)}
          </>
        )}
      </section>

      {/* ======= 3. 淨值與折溢價 ======= */}
      <section className="card" aria-label="ETF 淨值與折溢價">
        <h3>淨值與折溢價</h3>
        {nav.current ? (
          <div className="tiles">
            <div className="tile">
              <div className="lab">預估淨值</div>
              <div className="val num" style={{ fontSize: 17 }}>
                {nav.current.estNav != null ? fmtPrice(nav.current.estNav) : "—"}
              </div>
              <div className="note">
                {nav.current.date} {nav.current.time}・投信盤中估算
              </div>
            </div>
            <div className="tile">
              <div className="lab">市價相對淨值</div>
              <div
                className={`val num ${chgCls(nav.current.premiumPct)}`}
                style={{ fontSize: 17 }}
              >
                {nav.current.premiumPct != null
                  ? `${fmtPct(nav.current.premiumPct)}${nav.current.premiumPct > 0 ? " 溢價" : nav.current.premiumPct < 0 ? " 折價" : ""}`
                  : "—"}
              </div>
              <div className="note">
                市價 {nav.current.price != null ? fmtPrice(nav.current.price) : "—"}
              </div>
            </div>
            <div className="tile">
              <div className="lab">前日淨值</div>
              <div className="val num" style={{ fontSize: 17 }}>
                {nav.current.prevNav != null ? fmtPrice(nav.current.prevNav) : "—"}
              </div>
              <div className="note">前一營業日正式淨值</div>
            </div>
          </div>
        ) : (
          <p style={{ fontSize: 14 }}>證交所 MIS 淨值揭露暫時無法取得，即時淨值缺資料。</p>
        )}
        <NavChart d={nav} />
        {nav.history.some(
          (h, i) =>
            i > 0 && h.nav < (nav.history[i - 1]?.nav ?? Infinity) * 0.6,
        ) && (
          <p className="sub" style={{ margin: "4px 0 0" }}>
            圖中陡降為受益權分割（分割前淨值未還原），不是淨值暴跌。
          </p>
        )}
        {nav.premiumAvg1y != null && (
          <p className="kv" style={{ margin: "6px 0 0" }}>
            近一年折溢價：平均{" "}
            <b className={`num ${chgCls(nav.premiumAvg1y)}`}>
              {fmtPct(nav.premiumAvg1y)}
            </b>
            ・最高溢價{" "}
            <span className="num">{fmtPct(nav.premiumMax1y)}</span>
            ・最低（折價）{" "}
            <span className="num">{fmtPct(nav.premiumMin1y)}</span>
          </p>
        )}
        {footnote(nav.note)}
      </section>

      {/* ======= 4. 績效表現 ======= */}
      <section className="card" aria-label="ETF 績效表現">
        <h3>績效表現（近 1／3／5 年）</h3>
        {perf.indexName && (
          <p className="sub" style={{ margin: "2px 0 6px" }}>
            追蹤指數：{perf.indexName}
            {perf.benchmarkLabel
              ? perf.isTrackingIndex
                ? `・對照 ${perf.benchmarkLabel}`
                : `・對照基準 ${perf.benchmarkLabel}（非追蹤指數）`
              : ""}
          </p>
        )}
        <table className="mini">
          <thead>
            <tr>
              <th>期間</th>
              <th className="r">ETF 含息報酬</th>
              <th className="r">年化</th>
              <th className="r">
                {perf.isTrackingIndex ? "追蹤指數" : "對照基準"}
              </th>
              <th className="r">差距</th>
            </tr>
          </thead>
          <tbody>
            {perf.periods.map((p) => (
              <tr key={p.label}>
                <td style={{ whiteSpace: "nowrap" }}>
                  {p.label}
                  {p.actualYears > 0 && p.actualYears < p.years - 0.1 ? (
                    <span className="sub">（實際 {p.actualYears} 年）</span>
                  ) : null}
                </td>
                <td className={`r num ${chgCls(p.etfReturnPct)}`}>
                  {fmtPct(p.etfReturnPct, 1)}
                </td>
                <td className={`r num ${chgCls(p.annualizedPct)}`}>
                  {fmtPct(p.annualizedPct, 1)}
                </td>
                <td className={`r num ${chgCls(p.benchmarkReturnPct)}`}>
                  {fmtPct(p.benchmarkReturnPct, 1)}
                </td>
                <td className={`r num ${chgCls(p.diffPct)}`}>
                  {p.diffPct != null ? fmtPp(p.diffPct) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {footnote(perf.note)}
      </section>

      {/* ======= 5. 費用率 ======= */}
      <section className="card" aria-label="ETF 費用率">
        <h3>費用率（經理費・保管費・總費用率）</h3>
        <div className="tiles">
          <div className="tile">
            <div className="lab">經理費</div>
            <div className="val" style={{ fontSize: 17 }}>
              {d.fees.managementFeePct != null
                ? `${d.fees.managementFeePct.toFixed(3)}%`
                : "缺資料"}
            </div>
            <div className="note">約定費率見公開說明書</div>
          </div>
          <div className="tile">
            <div className="lab">保管費</div>
            <div className="val" style={{ fontSize: 17 }}>
              {d.fees.custodyFeePct != null
                ? `${d.fees.custodyFeePct.toFixed(3)}%`
                : "缺資料"}
            </div>
            <div className="note">約定費率見公開說明書</div>
          </div>
          <div className="tile">
            <div className="lab">總費用率</div>
            <div className="val" style={{ fontSize: 17 }}>
              {d.fees.totalExpensePct != null
                ? `${d.fees.totalExpensePct.toFixed(3)}%`
                : "缺資料"}
            </div>
            <div className="note">實際費用率見投信投顧公會</div>
          </div>
        </div>
        {footnote(d.fees.note)}
      </section>

      {/* ======= 6. 追蹤誤差 ======= */}
      <section className="card" aria-label="ETF 追蹤誤差">
        <h3>追蹤誤差</h3>
        <div className="tiles">
          <div className="tile">
            <div className="lab">追蹤誤差（近似・年化）</div>
            <div className="val num" style={{ fontSize: 17 }}>
              {d.tracking.errorAnnualizedPct != null
                ? `${d.tracking.errorAnnualizedPct.toFixed(2)}%`
                : "缺資料"}
            </div>
            <div className="note">
              近一年日報酬差異標準差
              {d.tracking.windowDays > 0
                ? `（${d.tracking.windowDays} 個交易日）`
                : ""}
            </div>
          </div>
          <div className="tile">
            <div className="lab">近一年報酬差距</div>
            <div
              className={`val num ${chgCls(d.tracking.difference1yPct)}`}
              style={{ fontSize: 17 }}
            >
              {d.tracking.difference1yPct != null
                ? fmtPp(d.tracking.difference1yPct)
                : "—"}
            </div>
            <div className="note">
              {d.tracking.benchmarkLabel
                ? `ETF 含息報酬 − ${d.tracking.benchmarkLabel}`
                : "無對照指數序列"}
            </div>
          </div>
        </div>
        {footnote(d.tracking.note)}
      </section>

      {/* ======= 7. 基金規模變化 ======= */}
      <section className="card" aria-label="ETF 基金規模變化">
        <h3>基金規模變化</h3>
        <div className="tiles">
          <div className="tile">
            <div className="lab">目前規模</div>
            <div className="val num" style={{ fontSize: 17 }}>
              {fmtYiMax1(scale.currentYi)}
            </div>
            <div className="note">基金淨資產規模</div>
          </div>
          <div className="tile">
            <div className="lab">已發行單位數</div>
            <div className="val num" style={{ fontSize: 17 }}>
              {scale.units != null ? fmtInt(scale.units) : "—"}
            </div>
            <div className="note">
              {scale.unitsDelta != null
                ? `較前日 ${fmtSigned(scale.unitsDelta)} 單位${scale.unitsDeltaPct != null ? `（${fmtPct(scale.unitsDeltaPct)}）` : ""}`
                : "單位數增減缺資料"}
            </div>
          </div>
          <div className="tile">
            <div className="lab">近 12 個月規模變化</div>
            <div
              className={`val num ${chgCls(scale.monthlyChangePct)}`}
              style={{ fontSize: 17 }}
            >
              {scale.monthlyChangePct != null
                ? fmtPct(scale.monthlyChangePct, 1)
                : "缺資料"}
            </div>
            <div className="note">
              {scale.monthly.length >= 2
                ? `${scale.monthly[0]?.label} ${fmtYiMax1(scale.monthly[0]?.scaleYi ?? null)} → ${scale.monthly[scale.monthly.length - 1]?.label} ${fmtYiMax1(scale.monthly[scale.monthly.length - 1]?.scaleYi ?? null)}`
                : "月規模歷史缺資料"}
            </div>
          </div>
        </div>
        <ScaleChart d={scale} />
        {footnote(scale.note)}
      </section>
    </>
  );
}
