// pages-boards/facts — P3 自 pages-boards.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { FavStar, MoverRow, PageLink, XRow, arrow, chgCls, fmtInt, fmtPct, fmtPrice, fmtSigned, fmtYiSigned2 } from "../shared";
import type { Mover } from "../shared";
import { STALE, qk } from "../query-keys";
import { TwseBoardsContent } from "./facts-twse";
import { FACT_TABS, UsFactsContent } from "./facts-us";
import type { InstBuyRowData, InstRowData, MarginRowData, YearRowData } from "./facts-us";
import { LabeledSeg } from "./guide";
import type { FavProps, Ledger } from "./guide";

export function FactsContent({
  ledger,
  favs,
  toggleFav,
}: { ledger: Ledger | undefined } & FavProps) {
  const [tab, setTab] = useState<string>("up");
  const [mkt, setMkt] = useState<"listed" | "otc" | "us">("listed");
  const market = ledger?.market ?? null;
  const side = market && mkt !== "us" ? market[mkt] : null;
  // 證交所官方資料榜（估值／融資增減／月營收）: listed only in this
  // batch — OTC shows a note, US hides the tabs. The OTC 融資 tab
  // keeps the existing TPEx margin board via getInstBoards.
  const isTwseOnlyTab =
    tab === "lowpe" || tab === "yield" || tab === "revenue";
  const isTwseBoardTab = isTwseOnlyTab || (tab === "margin" && mkt === "listed");
  const isInstTab =
    tab === "netbuy" ||
    tab === "netsell" ||
    tab === "buyamt" ||
    (tab === "margin" && mkt === "otc");
  const isYearTab = tab === "high52" || tab === "low52";
  const isUsHiddenTab =
    isInstTab || tab === "margin" || isTwseOnlyTab;
  // The US market has no 連買/連賣/融資/估值/月營收 boards (no
  // institutional, margin, BWIBBU or MOPS revenue source): those
  // tabs are hidden in US mode, and a tab left over from a Taiwan
  // market falls back to 漲幅.
  useEffect(() => {
    if (mkt === "us" && isUsHiddenTab) setTab("up");
  }, [mkt, isUsHiddenTab]);
  const visibleTabs =
    mkt === "us"
      ? FACT_TABS.filter(
          (t) =>
            t.key !== "netbuy" &&
            t.key !== "netsell" &&
            t.key !== "buyamt" &&
            t.key !== "margin" &&
            t.key !== "lowpe" &&
            t.key !== "yield" &&
            t.key !== "revenue",
        )
      : FACT_TABS;
  const inst = useQuery({
    queryKey: qk.instBoards(),
    queryFn: () => api.getInstBoards({}),
    enabled: isInstTab,
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
  });
  const year = useQuery({
    queryKey: qk.yearBoards(),
    queryFn: () => api.getYearBoards({}),
    enabled: isYearTab,
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
  });
  const rows: Mover[] =
    side == null
      ? []
      : tab === "up"
        ? side.up
        : tab === "down"
          ? side.down
          : tab === "volume"
            ? side.volumeTop
            : tab === "value"
              ? side.valueTop
              : [];
  const instRows: InstRowData[] = inst.data?.ok
    ? (tab === "netbuy" ? inst.data.netBuy : inst.data.netSell).filter(
        (r) => r.market === mkt,
      )
    : [];
  const marginRows: MarginRowData[] = inst.data?.ok
    ? inst.data.marginUp.filter((r) => r.market === mkt)
    : [];
  // 今日法人買超金額排行 is a whole-market (listed + OTC combined)
  // ranking — it does not follow the listed/OTC market switch.
  const buyAmtRows: InstBuyRowData[] = inst.data?.ok ? inst.data.topBuy : [];
  const yearRows: YearRowData[] = year.data?.ok
    ? tab === "high52"
      ? year.data.highs
      : year.data.lows
    : [];

  return (
    <>
      <p className="sub">純事實排行，不做預測・點個股可展開明細</p>
        <LabeledSeg label="市場">
          <div className="seg" role="group" aria-label="市場切換">
            <button
              type="button"
              className={mkt === "listed" ? "on" : ""}
              disabled={tab === "buyamt"}
              title={tab === "buyamt" ? "法人買超金額榜為上市＋上櫃合併排名，不分市場" : undefined}
              onClick={() => setMkt("listed")}
            >
              上市
            </button>
            <button
              type="button"
              className={mkt === "otc" ? "on" : ""}
              disabled={tab === "buyamt"}
              title={tab === "buyamt" ? "法人買超金額榜為上市＋上櫃合併排名，不分市場" : undefined}
              onClick={() => setMkt("otc")}
            >
              上櫃
            </button>
            <button
              type="button"
              className={mkt === "us" ? "on" : ""}
              onClick={() => setMkt("us")}
            >
              美股
            </button>
          </div>
        </LabeledSeg>
        <LabeledSeg label="榜單">
          <div className="seg segwrap" role="group" aria-label="排行分頁">
            {visibleTabs.map((t) => (
              <button
                key={t.key}
                type="button"
                className={tab === t.key ? "on" : ""}
                onClick={() => setTab(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
        </LabeledSeg>
        {tab === "buyamt" && mkt !== "us" && (
          <p className="sub" style={{ marginTop: 0 }}>
            法人買超金額榜為上市＋上櫃合併排名，市場切換不適用於本榜。
          </p>
        )}
        {mkt === "us" ? (
          <UsFactsContent tab={tab} />
        ) : isTwseBoardTab ? (
          mkt === "otc" ? (
            <p style={{ fontSize: 14 }}>
              估值／月營收榜本批先做上市（證交所 BWIBBU／t187ap05_L）；上櫃（櫃買中心）等驗證過雲端連線再做，先不提供。{" "}
              <PageLink
                label="切換到上市查看 →"
                onClick={() => setMkt("listed")}
              />
            </p>
          ) : (
            <TwseBoardsContent tab={tab} favs={favs} toggleFav={toggleFav} />
          )
        ) : isInstTab ? (
          inst.isPending ? (
            <p style={{ fontSize: 14 }}>
              法人與融資資料計算中…（彙整近 8 個交易日法人日報與融資餘額）
            </p>
          ) : !inst.data?.ok ? (
            <p style={{ fontSize: 14 }}>
              {inst.data?.message ?? "資料暫時無法取得，請稍後重新整理。"}
            </p>
          ) : tab === "buyamt" ? (
            <>
              <p className="sub">
                今日法人買超金額排行・資料日期：{inst.data.instDate || "—"}
                （盤後公布，未公布時為最近一個已公布交易日）・顯示前{" "}
                {buyAmtRows.length} 名（上限 10）・口徑與來源見下方「榜單與篩選說明」
              </p>
              {buyAmtRows.length === 0 ? (
                <p style={{ fontSize: 14 }}>
                  此交易日沒有外資＋投信合計買超金額為正的個股，或法人資料尚未公布。
                </p>
              ) : (
                <>
                {buyAmtRows.map((r, i) => (
                  <XRow
                    key={`${r.market}-${r.code}`}
                    head={
                      <>
                        <span className="rank-no hot">{i + 1}</span>
                        <span>
                          <span className="stk-name">{r.name}</span>{" "}
                          <span className="stk-code">
                            {r.code}・{r.market === "listed" ? "上市" : "上櫃"}
                          </span>
                        </span>
                        <span className="stk-right">
                          <span className="p num up">{fmtYiSigned2(r.totalYi)} 億</span>
                          <br />
                          <span className={`c num ${chgCls(r.changePct)}`}>
                            {arrow(r.changePct)}
                            {fmtPct(r.changePct)}
                          </span>
                        </span>
                        <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                      </>
                    }
                  >
                    <table className="mini">
                      <tbody>
                        <tr>
                          <th>外資買超</th>
                          <td className={`r num ${chgCls(r.foreignYi)}`}>
                            {fmtYiSigned2(r.foreignYi)} 億
                          </td>
                          <th>投信買超</th>
                          <td className={`r num ${chgCls(r.trustYi)}`}>
                            {fmtYiSigned2(r.trustYi)} 億
                          </td>
                        </tr>
                        <tr>
                          <th>合計買超</th>
                          <td className="r num">
                            <b>{fmtYiSigned2(r.totalYi)} 億</b>
                          </td>
                          <th>今日漲跌幅</th>
                          <td className={`r num ${chgCls(r.changePct)}`}>
                            {fmtPct(r.changePct)}
                          </td>
                        </tr>
                        <tr>
                          <th>收盤價</th>
                          <td className="r num">{fmtPrice(r.close)}</td>
                          <th>資料日期</th>
                          <td className="r num">{inst.data.instDate}</td>
                        </tr>
                      </tbody>
                    </table>
                  </XRow>
                ))}
                <p className="sub" style={{ marginTop: 8 }}>
                  金額為買賣超股數 × 當日收盤價的換算值（交易所日報公布的是股數）；
                  外資或投信單方為負數代表該方當日賣超，合計仍為買超才入榜。
                </p>
                </>
              )}
            </>
          ) : tab === "margin" ? (
            <>
              <p className="sub">
                資料日期：{inst.data.tradeDate}・{mkt === "listed" ? "上市" : "櫃買"}
                融資餘額單日增加最多（張）・來源：
                {mkt === "listed" ? "證交所 MI_MARGN 信用交易統計" : "櫃買中心融資融券餘額表"}
                ・顯示 {Math.min(12, marginRows.length)} 檔（上限 12）
              </p>
              {marginRows.length === 0 ? (
                <p style={{ fontSize: 14 }}>本日此市場沒有融資餘額增加的個股。</p>
              ) : (
                <>
                {marginRows.slice(0, 12).map((r, i) => (
                  <XRow
                    key={r.code}
                    head={
                      <>
                        <span className="rank-no hot">{i + 1}</span>
                        <span>
                          <span className="stk-name">{r.name}</span>{" "}
                          <span className="stk-code">{r.code}</span>
                        </span>
                        <span className="stk-right">
                          <span className="p num up">
                            +{fmtInt(r.deltaLots)} 張
                          </span>
                          <br />
                          <span className="c num">
                            餘額 {fmtInt(r.todayLots)} 張
                          </span>
                        </span>
                        <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                      </>
                    }
                  >
                    <p className="sub" style={{ margin: 0 }}>
                      前一交易日餘額 {fmtInt(r.todayLots - r.deltaLots)} 張 →{" "}
                      {inst.data.tradeDate} 最新餘額 {fmtInt(r.todayLots)} 張。
                    </p>
                  </XRow>
                ))}
                <p className="sub" style={{ marginTop: 8 }}>
                  融資增加代表散戶槓桿部位上升，是事實統計，不是買賣訊號。
                </p>
                </>
              )}
            </>
          ) : (
            <>
              <p className="sub">
                資料：近 {inst.data.daysUsed} 個交易日・
                {mkt === "listed" ? "證交所 T86 三大法人買賣超日報" : "櫃買中心三大法人買賣明細"}
                ・口徑＝外資（含自營商）＋投信買賣超股數・顯示{" "}
                {Math.min(15, instRows.length)} 檔（上限 15）
              </p>
              {instRows.length === 0 ? (
                <p style={{ fontSize: 14 }}>
                  此市場目前沒有連續{tab === "netbuy" ? "買超" : "賣超"} ≥ 2
                  天的個股。
                </p>
              ) : (
                instRows.slice(0, 15).map((r, i) => (
                  <XRow
                    key={r.code}
                    head={
                      <>
                        <span
                          className={`rank-no ${tab === "netbuy" ? "hot" : "cold"}`}
                        >
                          {i + 1}
                        </span>
                        <span>
                          <span className="stk-name">{r.name}</span>{" "}
                          <span className="stk-code">{r.code}</span>
                        </span>
                        <span className="stk-right">
                          <span className="p num">
                            連{tab === "netbuy" ? "買" : "賣"} {r.streak} 天
                          </span>
                          <br />
                          <span
                            className={`c num ${chgCls(r.totalNetLots)}`}
                          >
                            合計 {fmtSigned(r.totalNetLots)} 張
                          </span>
                        </span>
                        <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                      </>
                    }
                  >
                    <table className="mini">
                      <tbody>
                        <tr>
                          <th>連續{tab === "netbuy" ? "買超" : "賣超"}天數</th>
                          <td className="r num">{r.streak} 天</td>
                          <th>期間合計</th>
                          <td className={`r num ${chgCls(r.totalNetLots)}`}>
                            {fmtSigned(r.totalNetLots)} 張
                          </td>
                        </tr>
                        <tr>
                          <th>最新一日</th>
                          <td
                            className={`r num ${chgCls(r.latestNetLots)}`}
                            colSpan={3}
                          >
                            {fmtSigned(r.latestNetLots)} 張（外資＋投信）
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </XRow>
                ))
              )}
            </>
          )
        ) : isYearTab ? (
          mkt === "otc" ? (
            <p style={{ fontSize: 14 }}>
              一年新高／新低需要逐檔一年歷史行情；櫃買中心未提供可用的逐檔歷史來源，
              本榜先覆蓋上市候選股。{" "}
              <PageLink
                label="切換到上市查看 →"
                onClick={() => setMkt("listed")}
              />
            </p>
          ) : year.isPending ? (
            <p style={{ fontSize: 14 }}>
              一年高低比對中…（逐檔抓取近 12 個月每日行情，首次較久）
            </p>
          ) : !year.data?.ok ? (
            <p style={{ fontSize: 14 }}>
              {year.data?.message ?? "資料暫時無法取得，請稍後重新整理。"}
            </p>
          ) : (
            <>
              <p className="sub">
                資料日期：{year.data.tradeDate}・覆蓋範圍：全市場上市股中當日
                成交金額／漲幅／跌幅前段共 {year.data.coverage}{" "}
                檔候選股（非全市場逐檔掃描），逐檔比對近一年（約 250
                個交易日）每日最高／最低價；
                上市未滿一年的個股以上市以來高低比對（明細附比對天數）・入榜{" "}
                {yearRows.length} 檔
              </p>
              {yearRows.length === 0 ? (
                <p style={{ fontSize: 14 }}>
                  上述 {year.data.coverage} 檔候選股中，目前沒有收盤
                  {tab === "high52" ? "創一年新高" : "創一年新低"}
                  的個股（這是比對結果，不是資料缺漏；候選範圍外不在本榜比對內）。
                </p>
              ) : (
                yearRows.map((r, i) => (
                  <XRow
                    key={r.code}
                    head={
                      <>
                        <span
                          className={`rank-no ${tab === "high52" ? "hot" : "cold"}`}
                        >
                          {i + 1}
                        </span>
                        <span>
                          <span className="stk-name">{r.name}</span>{" "}
                          <span className="stk-code">{r.code}</span>
                        </span>
                        <span className="stk-right">
                          <span className="p num">{fmtPrice(r.close)}</span>
                          <br />
                          <span className="c num">
                            {tab === "high52" ? "一年高" : "一年低"}{" "}
                            {fmtPrice(
                              (tab === "high52" ? r.yearHigh : r.yearLow) ?? 0,
                            )}
                          </span>
                        </span>
                        <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                      </>
                    }
                  >
                    <p className="sub" style={{ margin: 0 }}>
                      {tab === "high52"
                        ? "收盤不低於此前一年最高價"
                        : "收盤不高於此前一年最低價"}
                      ・比對 {r.sessions} 個交易日（證交所個股日成交資訊）。
                    </p>
                  </XRow>
                ))
              )}
            </>
          )
        ) : !side ? (
          <p style={{ fontSize: 14 }}>全市場資料尚未取得，請回今日頁重新整理。</p>
        ) : (
          <>
            <p className="sub">
              資料日期：{market?.tradeDate}・{mkt === "listed" ? "上市" : "櫃買"}共{" "}
              {side.count} 檔有成交（證交所／櫃買中心公開收盤資料）・顯示前{" "}
              {rows.length} 檔
            </p>
            {rows.map((m, i) => (
              <MoverRow
                key={m.code}
                m={m}
                rank={i + 1}
                mode={tab === "down" ? "down" : "up"}
                favs={favs}
                toggleFav={toggleFav}
              />
            ))}
          </>
        )}
    </>
  );
}
