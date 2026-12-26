// pages-boards/facts-us — P3 自 pages-boards.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import type { ApiResponse } from "../api";
import { UsLightTag, WeeklyForecastCell, XRow, arrow, chgCls, fmtInt, fmtPct, fmtPrice, fmtUsdValue } from "../shared";
import { qk } from "../query-keys";
import type { UsFactRowData } from "./strength";

// ---------------------------------------------------------------------------
// 排行（純事實榜）
// ---------------------------------------------------------------------------

export const FACT_TABS = [
  { key: "up", label: "漲幅" },
  { key: "down", label: "跌幅" },
  { key: "volume", label: "成交量" },
  { key: "value", label: "成交金額" },
  { key: "netbuy", label: "連買" },
  { key: "netsell", label: "連賣" },
  { key: "buyamt", label: "法人買超金額" },
  { key: "margin", label: "融資增減" },
  { key: "lowpe", label: "低本益比" },
  { key: "yield", label: "高殖利率" },
  { key: "revenue", label: "月營收年增" },
  { key: "high52", label: "創一年新高" },
  { key: "low52", label: "創一年新低" },
] as const;

export type InstRowData = ApiResponse<typeof api, "getInstBoards">["netBuy"][number];
export type InstBuyRowData = ApiResponse<typeof api, "getInstBoards">["topBuy"][number];
export type MarginRowData = ApiResponse<typeof api, "getInstBoards">["marginUp"][number];

export type YearRowData = ApiResponse<typeof api, "getYearBoards">["highs"][number];

function UsFactRow({
  r,
  rank,
  tab,
}: {
  r: UsFactRowData;
  rank: number;
  tab: string;
}) {
  const headMetric =
    tab === "volume"
      ? r.volume != null
        ? `${fmtInt(r.volume)} 股`
        : "—"
      : tab === "value"
        ? fmtUsdValue(r.valueUsd)
        : fmtPrice(r.close);
  const rankCls =
    tab === "down" || tab === "low52"
      ? "cold"
      : tab === "volume" || tab === "value"
        ? ""
        : "hot";
  return (
    <XRow
      head={
        <>
          <span className={`rank-no ${rankCls}`}>{rank}</span>
          <span>
            <span className="stk-name">{r.name}</span>{" "}
            <span className="stk-code">{r.symbol}・美股</span>
          </span>
          <span className="stk-right">
            <span className="p num">{headMetric}</span>
            <br />
            <span className={`c num ${chgCls(r.changePct)}`}>
              {arrow(r.changePct)}
              {fmtPct(r.changePct)}
            </span>
          </span>
        </>
      }
    >
      <table className="mini">
        <tbody>
          <tr>
            <th>一年最高／最低</th>
            <td className="r num" colSpan={3}>
              {r.yearHigh != null ? fmtPrice(r.yearHigh) : "—"}／
              {r.yearLow != null ? fmtPrice(r.yearLow) : "—"}
              {r.isYearHigh ? (
                <span className="tag bad" style={{ marginLeft: 6 }}>
                  收盤創一年新高
                </span>
              ) : null}
              {r.isYearLow ? (
                <span className="tag good" style={{ marginLeft: 6 }}>
                  收盤創一年新低
                </span>
              ) : null}
            </td>
          </tr>
          <tr>
            <th>訊號燈</th>
            <td className="r">
              <UsLightTag light={r.light} date={r.lightDate} />
            </td>
            <th>下週預測（方法6）</th>
            <td className="r">
              <WeeklyForecastCell entry={r.weekly} small />
            </td>
          </tr>
        </tbody>
      </table>
    </XRow>
  );
}

export function UsFactsContent({ tab }: { tab: string }) {
  const query = useQuery({
    queryKey: qk.usBoards(),
    queryFn: () => api.getUsBoards({}),
  });
  const data = query.data;
  if (query.isPending) {
    return (
      <p style={{ fontSize: 14 }}>
        美股排行計算中…（抓取 14 檔美股近一年日線，首次計算較久）
      </p>
    );
  }
  if (!data?.ok) {
    return (
      <p style={{ fontSize: 14 }}>
        {data?.message ?? "美股排行暫時無法取得，請稍後重新整理。"}
      </p>
    );
  }
  const facts = data.facts;
  const rows =
    tab === "up"
      ? [...facts].sort((a, b) => b.changePct - a.changePct)
      : tab === "down"
        ? [...facts].sort((a, b) => a.changePct - b.changePct)
        : tab === "volume"
          ? [...facts].sort((a, b) => (b.volume ?? -1) - (a.volume ?? -1))
          : tab === "value"
            ? [...facts].sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1))
            : tab === "high52"
              ? facts.filter((f) => f.isYearHigh)
              : facts.filter((f) => f.isYearLow);
  const isYearTab = tab === "high52" || tab === "low52";
  return (
    <>
      <p className="sub">
        資料日期：{data.tradeDate}（美東）・美股 14 檔（Yahoo Finance
        日線，美元）・共 {rows.length} 檔
        {isYearTab
          ? `・逐檔比對近一年（約 ${facts[0]?.sessions ?? 0} 個交易日）每日最高／最低價`
          : ""}
        ・連買／連賣與融資沒有美股法人與融資資料，不提供
      </p>
      {rows.length === 0 ? (
        <p style={{ fontSize: 14 }}>
          14 檔美股中，目前沒有收盤
          {tab === "high52" ? "創一年新高" : "創一年新低"}
          的個股（這是比對結果，不是資料缺漏）。
        </p>
      ) : (
        <>
          {rows.map((r, i) => (
            <UsFactRow key={r.symbol} r={r} rank={i + 1} tab={tab} />
          ))}
          <p className="sub" style={{ marginTop: 8 }}>
            成交金額＝成交量 × 收盤價（美元）；燈號逐條條件見觀察名單頁。
          </p>
        </>
      )}
    </>
  );
}
