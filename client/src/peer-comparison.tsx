import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { chgCls, fmtPct } from "./shared";

// 同業比較卡 (added 2026-12-13): 觀察名單深入區、基本面三圖
// 下方，只在選取台股普通股時載入（ETF 不掛載、美股沒有深入
// 區）。同業 3–6 家、同市場不混比、業務模式相近為先（伺服器
// getFocusPeerComparison 選取並逐檔標示證交所產業別），目標
// 公司第一列並標示。欄位：本益比／股價淨值比／現金殖利率
// （BWIBBU，上櫃無此表留空寫原因）、最新月營收與年增率、
// 市值（股數×收盤價），以及近三年單季毛利率／單季 EPS 兩張
// 季別表（累計相減推導，與基本面三圖同一口徑，缺上季留空
// 寫原因、不拿累計冒充單季）。可比指標下方五列統計（最高／
// 四分之三位數／中位數／四分之一位數／最低，含目標與同業、
// 缺值不計）；營收與市值只列數字不算統計。每個數字標來源與
// 資料日期（格內小字＋卡下註腳），抓不到留空並寫原因。

type PeerData = ApiResponse<typeof api, "getFocusPeerComparison">;
type PeerRow = PeerData["rows"][number];
type PeerStat = PeerData["stats"]["pe"];

const STAT_ROWS: Array<{ key: keyof PeerStat; label: string }> = [
  { key: "max", label: "最高" },
  { key: "q3", label: "四分之三位數" },
  { key: "median", label: "中位數" },
  { key: "q1", label: "四分之一位數" },
  { key: "min", label: "最低" },
];

/** Cell-level date stamp as MM-DD (the card footnote carries the
 *  full date and source per dataset, so the year stays traceable
 *  without wrapping every cell on a phone). */
function shortDate(iso: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.slice(5) : iso;
}

function fmtYi(v: number | null): string {
  if (v == null) return "—";
  if (Math.abs(v) >= 10000)
    return `${v.toLocaleString("en-US", { maximumFractionDigits: 0 })} 億`;
  return `${v.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })} 億`;
}

function Cell({
  value,
  sub,
  className,
}: {
  value: string;
  sub?: string;
  className?: string;
}) {
  return (
    <td className={`r num ${className ?? ""}`}>
      {value}
      {sub ? (
        <span
          style={{
            display: "block",
            fontSize: 10,
            color: "var(--dim)",
            lineHeight: 1.45,
            whiteSpace: "nowrap",
          }}
        >
          {sub}
        </span>
      ) : null}
    </td>
  );
}

function CompanyCell({ row, marketLabel }: { row: PeerRow; marketLabel: string }) {
  return (
    <td style={{ minWidth: 104 }}>
      <b>
        {row.name} <span className="stk-code">{row.code}</span>
      </b>
      {row.isTarget ? (
        <span className="tag ok" style={{ marginLeft: 6 }}>
          目標公司
        </span>
      ) : null}
      <span
        style={{
          display: "block",
          fontSize: 10,
          color: "var(--dim)",
          lineHeight: 1.45,
        }}
      >
        {marketLabel}・{row.industryName}（產業別 {row.industryCode}）
      </span>
    </td>
  );
}

function statValue(stat: PeerStat, key: keyof PeerStat): number | null {
  const v = stat[key];
  return typeof v === "number" ? v : null;
}

function QuarterTable({
  title,
  unit,
  d,
  pick,
  reason,
  stats,
  format,
}: {
  title: string;
  unit: string;
  d: PeerData;
  pick: (row: PeerRow, qi: number) => number | null;
  reason: (row: PeerRow, qi: number) => string;
  stats: PeerData["stats"]["grossMarginByQuarter"];
  format: (v: number) => string;
}) {
  const marketLabel = d.market === "otc" ? "上櫃" : "上市";
  return (
    <>
      <h4 className="sim-h">
        {title}（{unit}）
      </h4>
      {d.quarters.length === 0 ? (
        <p style={{ fontSize: 13 }}>
          本站尚無已存財報季別，{title}缺資料（背景同步逐季累積中）。
        </p>
      ) : (
        <div className="tbl-scroll">
          <table
            className="mini"
            style={{
              fontSize: 12.5,
              minWidth: Math.max(360, 170 + d.quarters.length * 110),
            }}
          >
            <thead>
              <tr>
                <th>公司</th>
                {d.quarters.map((q) => (
                  <th key={q.label} className="r">
                    {q.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {d.rows.map((row) => (
                <tr
                    key={row.code}
                    style={row.isTarget ? { background: "var(--hl-bg)" } : undefined}
                  >
                  <CompanyCell row={row} marketLabel={marketLabel} />
                  {d.quarters.map((q, qi) => {
                    const v = pick(row, qi);
                    return (
                      <Cell
                        key={q.label}
                        value={v != null ? format(v) : "—"}
                        sub={
                          v != null
                            ? row.quarters[qi]?.reportDate
                              ? `出表 ${shortDate(row.quarters[qi]?.reportDate ?? "")}`
                              : undefined
                            : reason(row, qi)
                        }
                      />
                    );
                  })}
                </tr>
              ))}
              {STAT_ROWS.map(({ key, label }) => (
                <tr key={key}>
                  <th style={{ whiteSpace: "nowrap" }}>{label}</th>
                  {stats.map((s) => {
                    const v = statValue(s.stat, key);
                    return (
                      <Cell
                        key={s.label}
                        value={v != null ? format(v) : "—"}
                        sub={
                          key === "median" && s.stat.count > 0
                            ? `n=${s.stat.count}`
                            : v == null
                              ? "無有值資料"
                              : undefined
                        }
                      />
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function PeerComparisonCard({ symbol }: { symbol: string }) {
  const isEtf = symbol.startsWith("00");
  const query = useQuery({
    queryKey: ["focus-peer-comparison", symbol],
    queryFn: () => api.getFocusPeerComparison({ symbol }),
    staleTime: 5 * 60 * 1000,
    enabled: !isEtf,
  });
  // ETF（0050、0056、00878、00919 等）沒有營運數據、本益比
  // 不適用：整張卡不顯示（伺服器端亦回 isEtf 擋下）。
  if (isEtf) return null;
  const d = query.data;
  const marketLabel = d?.market === "otc" ? "上櫃" : "上市";

  return (
    <section className="card" aria-label="同業比較">
      <h3>
        同業比較{d?.peerGroupLabel ? `（${d.peerGroupLabel}）` : ""}
      </h3>
      {query.isPending ? (
        <p style={{ fontSize: 14 }}>同業比較資料載入中…（讀本站資料庫）</p>
      ) : !d ? (
        <p style={{ fontSize: 14 }}>
          同業比較資料暫時無法取得，請稍後重新整理。
          <button
            type="button"
            className="refresh-btn"
            style={{ marginLeft: 8 }}
            onClick={() => void query.refetch()}
          >
            重新載入
          </button>
        </p>
      ) : !d.ok || d.rows.length === 0 ? (
        <p style={{ fontSize: 14 }}>{d.selectionNote || d.message}</p>
      ) : (
        <>
          <p className="sub" style={{ marginBottom: 8 }}>
            {d.selectionNote}
            目標公司列於第一列；統計含目標公司與同業、缺值不計，四分位數以線性內插計算，用中位數不用平均數；月營收與市值只列數字、不算統計。
          </p>
          <div className="tbl-scroll">
            <table className="mini" style={{ fontSize: 12.5, minWidth: 640 }}>
              <thead>
                <tr>
                  <th>公司</th>
                  <th className="r">本益比</th>
                  <th className="r">股價淨值比</th>
                  <th className="r">現金殖利率</th>
                  <th className="r">最新月營收</th>
                  <th className="r">月營收年增率</th>
                  <th className="r">市值</th>
                </tr>
              </thead>
              <tbody>
                {d.rows.map((row) => (
                  <tr
                    key={row.code}
                    style={row.isTarget ? { background: "var(--hl-bg)" } : undefined}
                  >
                    <CompanyCell row={row} marketLabel={marketLabel} />
                    <Cell
                      value={row.pe != null ? row.pe.toFixed(2) : "—"}
                      sub={
                        row.pe != null
                          ? shortDate(row.valuationDate)
                          : row.peMissingReason
                      }
                    />
                    <Cell
                      value={row.pb != null ? row.pb.toFixed(2) : "—"}
                      sub={
                        row.pb != null
                          ? shortDate(row.valuationDate)
                          : row.pbMissingReason
                      }
                    />
                    <Cell
                      value={
                        row.dividendYield != null
                          ? `${row.dividendYield.toFixed(2)}%`
                          : "—"
                      }
                      sub={
                        row.dividendYield != null
                          ? shortDate(row.valuationDate)
                          : row.dividendYieldMissingReason
                      }
                    />
                    <Cell
                      value={fmtYi(row.revenueYi)}
                      sub={
                        row.revenueYi != null
                          ? `${row.revenueYearMonth}${row.revenueReportDate ? `・出表 ${shortDate(row.revenueReportDate)}` : ""}`
                          : row.revenueMissingReason
                      }
                    />
                    <Cell
                      value={fmtPct(row.revenueYoyPct, 1)}
                      className={chgCls(row.revenueYoyPct)}
                      sub={
                        row.revenueYoyPct != null
                          ? row.revenueYearMonth
                          : row.revenueMissingReason
                      }
                    />
                    <Cell
                      value={fmtYi(row.marketCapYi)}
                      sub={
                        row.marketCapYi != null
                          ? `${shortDate(row.closeDate)} 收盤 ${row.close != null ? row.close.toLocaleString("en-US", { maximumFractionDigits: 2 }) : "—"}・${row.closeSource.replace("證交所 STOCK_DAY_ALL 每日收盤行情", "證交所收盤行情")}`
                          : row.marketCapMissingReason
                      }
                    />
                  </tr>
                ))}
                {STAT_ROWS.map(({ key, label }) => {
                  const pe = statValue(d.stats.pe, key);
                  const pb = statValue(d.stats.pb, key);
                  const y = statValue(d.stats.dividendYield, key);
                  const yoy = statValue(d.stats.revenueYoyPct, key);
                  const medianSub = (stat: PeerStat) =>
                    key === "median" && stat.count > 0
                      ? `n=${stat.count}`
                      : undefined;
                  return (
                    <tr key={key}>
                      <th style={{ whiteSpace: "nowrap" }}>{label}</th>
                      <Cell
                        value={pe != null ? pe.toFixed(2) : "—"}
                        sub={pe != null ? medianSub(d.stats.pe) : "無有值資料"}
                      />
                      <Cell
                        value={pb != null ? pb.toFixed(2) : "—"}
                        sub={pb != null ? medianSub(d.stats.pb) : "無有值資料"}
                      />
                      <Cell
                        value={y != null ? `${y.toFixed(2)}%` : "—"}
                        sub={
                          y != null
                            ? medianSub(d.stats.dividendYield)
                            : "無有值資料"
                        }
                      />
                      <Cell value="—" sub="不算統計" />
                      <Cell
                        value={fmtPct(yoy, 1)}
                        className={chgCls(yoy)}
                        sub={
                          yoy != null
                            ? medianSub(d.stats.revenueYoyPct)
                            : "無有值資料"
                        }
                      />
                      <Cell value="—" sub="不算統計" />
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <QuarterTable
            title="近三年單季毛利率"
            unit="%"
            d={d}
            pick={(row, qi) => row.quarters[qi]?.grossMarginPct ?? null}
            reason={(row, qi) =>
              row.quarters[qi]?.grossMarginMissingReason ?? "缺資料"
            }
            stats={d.stats.grossMarginByQuarter}
            format={(v) => `${v.toFixed(1)}%`}
          />
          <QuarterTable
            title="近三年單季 EPS"
            unit="元"
            d={d}
            pick={(row, qi) => row.quarters[qi]?.epsSingle ?? null}
            reason={(row, qi) =>
              row.quarters[qi]?.epsMissingReason ?? "缺資料"
            }
            stats={d.stats.epsByQuarter}
            format={(v) => v.toFixed(2)}
          />

          <p
            className="sub"
            style={{ margin: "10px 0 0", fontSize: 11, lineHeight: 1.6 }}
          >
            {d.sources.valuation}
            <br />
            {d.sources.revenue}
            <br />
            {d.sources.income}
            單季數值以本季累計減上季累計推導，缺上季時留空，不以累計數冒充單季。
            <br />
            {d.sources.marketCap}
            <br />
            {d.sources.industry}
            同業比較只呈現事實數字，不提供買賣建議。
          </p>
        </>
      )}
    </section>
  );
}
