// pages-boards/facts-twse — P3 自 pages-boards.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "../api";
import type { ApiResponse } from "../api";
import { FavStar, XRow, chgCls, fmtInt, fmtPct, fmtSigned } from "../shared";
import { STALE, qk } from "../query-keys";
import type { FavProps } from "./guide";

// ---------------------------------------------------------------------------
// 證交所官方資料榜 (added 2026-12-12): 估值榜（低本益比／高殖利率，
// BWIBBU 上市普通股，不含 ETF）、融資增減排行（MI_MARGN 增加／減少
// 各前 10 名）、月營收年增排行（t187ap05_L）。資料讀本站資料庫
// （getTwseBoards；最新快照自動同步、歷史背景回補），每榜註明
// 資料來源（證交所）與資料日期；回補進度一併顯示。上市限定，
// 上櫃／美股不提供（櫃買中心待驗證雲端連線）。
// ---------------------------------------------------------------------------

type TwseBoardsData = ApiResponse<typeof api, "getTwseBoards">;

function TwseProgressBlock({ progress }: { progress: TwseBoardsData["progress"] }) {
  const line = (
    d: TwseBoardsData["progress"]["valuation"],
    unit: string,
  ): string => {
    if (d.sessions === 0) return `${d.label}：庫裡尚無資料，背景回補中`;
    const range =
      d.earliest && d.latest && d.earliest !== d.latest
        ? `${d.earliest} ～ ${d.latest}`
        : (d.latest ?? "");
    return `${d.label}：已存 ${d.sessions} ${unit}（${range}，最新一期 ${d.latestCodes} 檔）`;
  };
  return (
    <div
      style={{
        border: "1px solid var(--border)",
        borderRadius: 6,
        padding: "8px 10px",
        marginTop: 12,
      }}
      aria-label="證交所歷史資料回補進度"
    >
      <h3 style={{ fontSize: 15, margin: "2px 0 6px" }}>歷史資料回補進度</h3>
      <ul className="plain" style={{ fontSize: 13.5, margin: 0 }}>
        <li>{line(progress.valuation, "個交易日")}</li>
        <li>{line(progress.margin, "個交易日")}</li>
        <li>{line(progress.bars, "個交易日")}</li>
        <li>{line(progress.revenue, "個月")}</li>
      </ul>
      <p className="sub" style={{ margin: "6px 0 0" }}>
        {progress.watchlistBarsNote}
        背景排程每 15 分鐘慢慢回補（先觀察名單日線，再全市場估值／融資融券／日線，目標回補至{" "}
        {progress.targetFrom}；分批節流、已存交易日不重抓），存進資料庫後頁面直接讀庫、離線可用；庫裡沒存到的顯示缺資料，不補造。月營收最新一月為證交所 OpenAPI、近三年歷史為公開資訊觀測站彙總表回補存庫（已存期別不重抓）。
      </p>
    </div>
  );
}

export function TwseBoardsContent({
  tab,
  favs,
  toggleFav,
}: { tab: string } & FavProps) {
  const query = useQuery({
    queryKey: qk.twseBoards(),
    queryFn: () => api.getTwseBoards({}),
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  if (query.isPending) {
    return (
      <p style={{ fontSize: 14 }}>
        證交所資料載入中…（讀本站資料庫，最新快照同步中）
      </p>
    );
  }
  if (!data?.ok) {
    return (
      <>
        <p style={{ fontSize: 14 }}>
          {data?.message ?? "證交所資料暫時無法取得，請稍後重新整理。"}
        </p>
        {data ? <TwseProgressBlock progress={data.progress} /> : null}
      </>
    );
  }
  const syncNote =
    data.syncNotes.length > 0 ? (
      <p className="sub">{data.syncNotes.join("；")}</p>
    ) : null;

  if (tab === "lowpe" || tab === "yield") {
    const rows = tab === "lowpe" ? data.lowPe : data.highYield;
    return (
      <>
        {syncNote}
        <p className="sub">
          {tab === "lowpe" ? "低本益比前 10 名" : "高殖利率前 10 名"}・資料日期：
          {data.valuationDate ?? "—"}・資料來源：證交所 BWIBBU
          個股日本益比、殖利率及股價淨值比・僅上市普通股（共{" "}
          {data.valuationUniverse} 檔，ETF 不在 BWIBBU 內，不入榜）
          {tab === "lowpe"
            ? "・本益比為正才入榜（虧損股證交所不公布本益比）"
            : ""}
        </p>
        {rows.length === 0 ? (
          <p style={{ fontSize: 14 }}>庫裡尚無估值資料，背景同步中，缺資料。</p>
        ) : (
          rows.map((r, i) => (
            <XRow
              key={r.code}
              head={
                <>
                  <span className="rank-no hot">{i + 1}</span>
                  <span>
                    <span className="stk-name">{r.name}</span>{" "}
                    <span className="stk-code">{r.code}・上市</span>
                  </span>
                  <span className="stk-right">
                    <span className="p num">
                      {tab === "lowpe"
                        ? `本益比 ${r.pe != null ? r.pe.toFixed(2) : "—"}`
                        : `殖利率 ${r.dividendYield != null ? `${r.dividendYield.toFixed(2)}%` : "—"}`}
                    </span>
                    <br />
                    <span className="c num">
                      {tab === "lowpe"
                        ? `殖利率 ${r.dividendYield != null ? `${r.dividendYield.toFixed(2)}%` : "—"}`
                        : `本益比 ${r.pe != null ? r.pe.toFixed(2) : "—"}`}
                    </span>
                  </span>
                  <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                </>
              }
            >
              <table className="mini">
                <tbody>
                  <tr>
                    <th>本益比</th>
                    <td className="r num">
                      {r.pe != null ? r.pe.toFixed(2) : "—（證交所未公布）"}
                    </td>
                    <th>殖利率</th>
                    <td className="r num">
                      {r.dividendYield != null
                        ? `${r.dividendYield.toFixed(2)}%`
                        : "—"}
                    </td>
                  </tr>
                  <tr>
                    <th>股價淨值比</th>
                    <td className="r num">
                      {r.pb != null ? r.pb.toFixed(2) : "—"}
                    </td>
                    <th>資料日期</th>
                    <td className="r num">{data.valuationDate ?? "—"}</td>
                  </tr>
                </tbody>
              </table>
            </XRow>
          ))
        )}
        <p className="sub" style={{ marginTop: 8 }}>
          低本益比／高殖利率是事實排行，不是買進訊號；殖利率為證交所公布值（依股利年度計算），不代表未來配息。
        </p>
        <TwseProgressBlock progress={data.progress} />
      </>
    );
  }

  if (tab === "margin") {
    const section = (
      title: string,
      rows: TwseBoardsData["marginUp"],
      emptyText: string,
    ) => (
      <>
        <h3 style={{ fontSize: 15, margin: "12px 0 6px" }}>{title}</h3>
        {rows.length === 0 ? (
          <p style={{ fontSize: 14 }}>{emptyText}</p>
        ) : (
          rows.map((r, i) => (
            <XRow
              key={`${title}-${r.code}`}
              head={
                <>
                  <span
                    className={`rank-no ${(r.marginDelta ?? 0) > 0 ? "hot" : "cold"}`}
                  >
                    {i + 1}
                  </span>
                  <span>
                    <span className="stk-name">{r.name}</span>{" "}
                    <span className="stk-code">{r.code}・上市</span>
                  </span>
                  <span className="stk-right">
                    <span className={`p num ${chgCls(r.marginDelta)}`}>
                      {r.marginDelta != null
                        ? `${fmtSigned(r.marginDelta)} 張`
                        : "—"}
                    </span>
                    <br />
                    <span className="c num">
                      融資餘額{" "}
                      {r.marginBalance != null
                        ? `${fmtInt(r.marginBalance)} 張`
                        : "—"}
                    </span>
                  </span>
                  <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                </>
              }
            >
              <table className="mini">
                <tbody>
                  <tr>
                    <th>融資餘額</th>
                    <td className="r num">
                      {r.marginBalance != null
                        ? `${fmtInt(r.marginBalance)} 張`
                        : "—"}
                    </td>
                    <th>較前日增減</th>
                    <td className={`r num ${chgCls(r.marginDelta)}`}>
                      {r.marginDelta != null
                        ? `${fmtSigned(r.marginDelta)} 張`
                        : "—"}
                    </td>
                  </tr>
                  <tr>
                    <th>融券餘額</th>
                    <td className="r num">
                      {r.shortBalance != null
                        ? `${fmtInt(r.shortBalance)} 張`
                        : "—"}
                    </td>
                    <th>券資比</th>
                    <td className="r num">
                      {r.shortMarginRatioPct != null
                        ? `${r.shortMarginRatioPct.toFixed(2)}%`
                        : "—"}
                    </td>
                  </tr>
                </tbody>
              </table>
            </XRow>
          ))
        )}
      </>
    );
    return (
      <>
        {syncNote}
        <p className="sub">
          融資增減排行・資料日期：{data.marginDate ?? "—"}・資料來源：證交所
          MI_MARGN 信用交易統計（上市共 {data.marginUniverse}{" "}
          檔，含 ETF）・增減＝今日餘額 − 前日餘額（張）
        </p>
        {section(
          "融資增加最多前 10 名",
          data.marginUp,
          "本日沒有融資餘額增加的上市個股，或庫裡尚無融資資料（缺資料）。",
        )}
        {section(
          "融資減少最多前 10 名",
          data.marginDown,
          "本日沒有融資餘額減少的上市個股，或庫裡尚無融資資料（缺資料）。",
        )}
        <p className="sub" style={{ marginTop: 8 }}>
          融資增加代表散戶槓桿部位上升、減少代表去槓桿，是事實統計，不是買賣訊號。券資比＝融券餘額 ÷
          融資餘額。
        </p>
        <TwseProgressBlock progress={data.progress} />
      </>
    );
  }

  // tab === "revenue"
  return (
    <>
      {syncNote}
      <p className="sub">
        月營收年增排行・資料年月：{data.revenueYearMonth ?? "—"}
        {data.revenueReportDate ? `（出表日期 ${data.revenueReportDate}）` : ""}
        ・資料來源：證交所 t187ap05_L 上市公司月營收（共 {data.revenueUniverse}{" "}
        檔；每月 10 日前公告）・年增率最高前 10 名
      </p>
      {data.revenueTop.length === 0 ? (
        <p style={{ fontSize: 14 }}>庫裡尚無月營收資料，背景同步中，缺資料。</p>
      ) : (
        data.revenueTop.map((r, i) => (
          <XRow
            key={r.code}
            head={
              <>
                <span className="rank-no hot">{i + 1}</span>
                <span>
                  <span className="stk-name">{r.name}</span>{" "}
                  <span className="stk-code">
                    {r.code}・上市{r.industry ? `・${r.industry}` : ""}
                  </span>
                </span>
                <span className="stk-right">
                  <span className={`p num ${chgCls(r.yoyPct)}`}>
                    年增 {fmtPct(r.yoyPct, 1)}
                  </span>
                  <br />
                  <span className="c num">
                    月營收{" "}
                    {r.revenueYi != null
                      ? `${r.revenueYi.toLocaleString("en-US", { maximumFractionDigits: 2 })} 億`
                      : "—"}
                  </span>
                </span>
                <FavStar code={r.code} favs={favs} toggle={toggleFav} />
              </>
            }
          >
            <table className="mini">
              <tbody>
                <tr>
                  <th>當月營收</th>
                  <td className="r num">
                    {r.revenueYi != null
                      ? `${r.revenueYi.toLocaleString("en-US", { maximumFractionDigits: 2 })} 億元`
                      : "—"}
                  </td>
                  <th>年增率</th>
                  <td className={`r num ${chgCls(r.yoyPct)}`}>
                    {fmtPct(r.yoyPct, 1)}
                  </td>
                </tr>
                <tr>
                  <th>月增率</th>
                  <td className={`r num ${chgCls(r.momPct)}`}>
                    {fmtPct(r.momPct, 1)}
                  </td>
                  <th>累計年增</th>
                  <td className={`r num ${chgCls(r.cumYoyPct)}`}>
                    {fmtPct(r.cumYoyPct, 1)}
                  </td>
                </tr>
                <tr>
                  <th>累計營收</th>
                  <td className="r num" colSpan={3}>
                    {r.cumRevenueYi != null
                      ? `${r.cumRevenueYi.toLocaleString("en-US", { maximumFractionDigits: 2 })} 億元`
                      : "—"}
                    （資料年月 {data.revenueYearMonth ?? "—"}）
                  </td>
                </tr>
              </tbody>
            </table>
          </XRow>
        ))
      )}
      <p className="sub" style={{ marginTop: 8 }}>
        年增率受去年同月基期影響（建案入帳、一次性收入等會讓年增率特別高），請併看月增率與累計年增；是事實排行，不是買進訊號。
      </p>
      <TwseProgressBlock progress={data.progress} />
    </>
  );
}
