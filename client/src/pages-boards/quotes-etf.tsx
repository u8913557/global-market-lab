// pages-boards/quotes-etf — P3 自 pages-boards.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { Fragment, useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "../api";
import type { ApiResponse } from "../api";
import { FavStar, PageLink, XRow, arrow, chgCls, fmtInt, fmtPct, fmtPrice, fmtSigned } from "../shared";
import { WATCHLIST } from "../data";
import { EtfCards } from "../etf-cards";
import { STALE, qk } from "../query-keys";
import { DIRECTION_UP_THRESHOLD } from "../../../server/src/shared/constants";
import { LabeledSeg } from "./guide";
import type { FavProps } from "./guide";
import { BoardRow } from "./strength";

// ---------------------------------------------------------------------------
// 行情（全市場行情表）— a tab of the 排行 page since the consolidation
// ---------------------------------------------------------------------------

type TableRow = ApiResponse<typeof api, "getMarketTable">["rows"][number];

/** Unified search behavior across the four search entries (top-bar
 *  global search, 行情 code filter, ETF code filter): an exact
 *  watchlist-code match always offers the same jump — open that
 *  stock's 深入區 on the merged 觀察名單 page — instead of each entry
 *  behaving differently. */
function WatchJumpLink({
  q,
  onGoDetail,
}: {
  q: string;
  onGoDetail?: (code: string) => void;
}) {
  if (!onGoDetail) return null;
  const hit = WATCHLIST.find((w) => w.code === q.trim());
  if (!hit) return null;
  return (
    <p style={{ margin: "0 0 8px" }}>
      <PageLink
        label={`${hit.code} ${hit.name} 是觀察名單股 → 在觀察名單深入區開啟`}
        onClick={() => onGoDetail(hit.code)}
      />
    </p>
  );
}

export function QuotesContent({
  favs,
  toggleFav,
  focusCode,
  focusMarket,
  onGoDetail,
}: FavProps & {
  focusCode?: string;
  focusMarket?: "listed" | "otc";
  onGoDetail?: (code: string) => void;
}) {
  const [mkt, setMkt] = useState<"listed" | "otc">("listed");
  const [q, setQ] = useState("");
  const [expanded, setExpanded] = useState<string>("");
  useEffect(() => {
    if (focusCode) setQ(focusCode);
    if (focusMarket) setMkt(focusMarket);
  }, [focusCode, focusMarket]);
  const [sortKey, setSortKey] = useState<"changePct" | "close" | "volume" | "value">("value");
  const query = useQuery({
    queryKey: qk.marketTable(mkt),
    queryFn: () => api.getMarketTable({ market: mkt }),
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
  });
  const favRows = useMemo(
    () => (query.data?.rows ?? []).filter((r) => favs.has(r.code)),
    [query.data, favs],
  );
  const { rows, filteredCount } = useMemo(() => {
    const all = query.data?.rows ?? [];
    const kw = q.trim().toLowerCase();
    const filtered = kw
      ? all.filter(
          (r) =>
            r.code.toLowerCase().includes(kw) || r.name.toLowerCase().includes(kw),
        )
      : all;
    return {
      rows: filtered
        .slice()
        .sort((a, b) => b[sortKey] - a[sortKey])
        .slice(0, 200),
      filteredCount: filtered.length,
    };
  }, [query.data, q, sortKey]);

  return (
    <>
        <p className="sub">
          全市場行情表・資料來源：證交所／櫃買中心公開收盤資料
          {query.data?.tradeDate ? `（${query.data.tradeDate}）` : ""}
          ・點任一檔可展開開盤、最高、最低明細
        </p>
        {favRows.length > 0 && (
          <div
            style={{
              border: "1px solid var(--border)",
              borderRadius: 6,
              padding: "8px 10px",
              marginBottom: 12,
            }}
          >
            <h3 style={{ fontSize: 15, margin: "2px 0 6px" }}>
              我的最愛（{mkt === "listed" ? "上市" : "上櫃"}・{favRows.length} 檔）
            </h3>
            {favRows.map((r) => (
              <div
                key={r.code}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "3px 0",
                  fontSize: 14,
                }}
              >
                <span style={{ flex: 1 }}>
                  <span className="num">{r.code}</span>　{r.name}
                </span>
                <span className="num">{fmtPrice(r.close)}</span>
                <span className={`num ${chgCls(r.changePct)}`}>
                  {arrow(r.changePct)}
                  {fmtPct(r.changePct)}
                </span>
                <FavStar code={r.code} favs={favs} toggle={toggleFav} />
              </div>
            ))}
            <p className="sub" style={{ margin: "4px 0 0" }}>
              最愛存在本機，切換上市／上櫃會顯示該市場的最愛。
            </p>
          </div>
        )}
        <LabeledSeg label="市場">
          <div className="seg" role="group" aria-label="市場切換">
            <button
              type="button"
              className={mkt === "listed" ? "on" : ""}
              onClick={() => setMkt("listed")}
            >
              上市
            </button>
            <button
              type="button"
              className={mkt === "otc" ? "on" : ""}
              onClick={() => setMkt("otc")}
            >
              上櫃
            </button>
          </div>
        </LabeledSeg>
        <LabeledSeg label="排序">
          <div className="seg" role="group" aria-label="排序方式">
            {(
              [
                ["value", "成交金額"],
                ["volume", "成交量"],
                ["changePct", "漲跌幅"],
                ["close", "價格"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={sortKey === k ? "on" : ""}
                onClick={() => setSortKey(k)}
              >
                {label}
              </button>
            ))}
          </div>
        </LabeledSeg>
        <div style={{ margin: "4px 0 10px" }}>
          <input
            type="search"
            aria-label="篩選股票代號或名稱"
            placeholder="輸入代號或名稱篩選"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{
              width: "100%",
              border: "1px solid var(--border)",
              borderRadius: 4,
              padding: "8px 10px",
              fontSize: 14,
              minHeight: 44,
            }}
          />
        </div>
        <WatchJumpLink q={q} onGoDetail={onGoDetail} />
        {query.isPending ? (
          <div aria-label="載入中">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                style={{
                  height: 18,
                  borderRadius: 3,
                  background: "#ddd0ae",
                  margin: "12px 0",
                  width: `${92 - i * 5}%`,
                }}
              />
            ))}
          </div>
        ) : query.data && !query.data.ok ? (
          <p style={{ fontSize: 14 }}>{query.data.message}，請稍後再試。</p>
        ) : (
          <>
            <p className="search-note">
              {q.trim()
                ? `符合「${q.trim()}」共 ${filteredCount} 檔・顯示 ${rows.length} 檔`
                : `共 ${query.data?.rows.length ?? 0} 檔有成交，依${
                    sortKey === "value"
                      ? "成交金額"
                      : sortKey === "volume"
                        ? "成交量"
                        : sortKey === "changePct"
                          ? "漲跌幅"
                          : "價格"
                  }排序・顯示前 ${rows.length} 檔（上限 200）`}
            </p>
            <div className="mkt-scroll">
            <table className="hold mkt">
              <thead>
                <tr>
                  <th>代號／名稱</th>
                  <th className="r">價格</th>
                  <th className="r">漲跌幅</th>
                  <th className="r hide-m">成交金額</th>
                  <th className="r hide-m">成交量（股）</th>
                  <th aria-label="最愛" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r: TableRow) => (
                  <Fragment key={r.code}>
                    <tr>
                      <td>
                        <button
                          type="button"
                          aria-expanded={expanded === r.code}
                          aria-label={`展開 ${r.code} ${r.name} 開高低明細`}
                          onClick={() =>
                            setExpanded((cur) => (cur === r.code ? "" : r.code))
                          }
                          style={{
                            background: "none",
                            border: "none",
                            padding: 0,
                            font: "inherit",
                            color: "inherit",
                            cursor: "pointer",
                            textAlign: "left",
                            minHeight: 44,
                          }}
                        >
                          <span className="num">{r.code}</span>　{r.name}{" "}
                          <span aria-hidden="true">
                            {expanded === r.code ? "▴" : "▾"}
                          </span>
                        </button>
                      </td>
                      <td className="r num">{fmtPrice(r.close)}</td>
                      <td className={`r num ${chgCls(r.changePct)}`}>
                        {arrow(r.changePct)}
                        {fmtPct(r.changePct)}
                      </td>
                      <td className="r num hide-m">{fmtInt(r.value)}</td>
                      <td className="r num hide-m">{fmtInt(r.volume)}</td>
                      <td>
                        <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                      </td>
                    </tr>
                    {expanded === r.code && (
                      <tr>
                        <td colSpan={6} style={{ background: "var(--surface-2, #efe5cd)" }}>
                          <table className="mini" style={{ margin: 0 }}>
                            <tbody>
                              <tr>
                                <th>開盤</th>
                                <td className="r num">
                                  {r.open != null ? fmtPrice(r.open) : "—"}
                                </td>
                                <th>最高</th>
                                <td className="r num">
                                  {r.high != null ? fmtPrice(r.high) : "—"}
                                </td>
                                <th>最低</th>
                                <td className="r num">
                                  {r.low != null ? fmtPrice(r.low) : "—"}
                                </td>
                              </tr>
                              <tr>
                                <th>昨收</th>
                                <td className="r num">
                                  {fmtPrice(r.close - r.change)}
                                </td>
                                <th>漲跌</th>
                                <td className={`r num ${chgCls(r.change)}`}>
                                  {fmtSigned(r.change)}
                                </td>
                                <th>成交金額</th>
                                <td className="r num">{fmtInt(r.value)}</td>
                              </tr>
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
            </div>
            <div className="mkt-cards">
              {rows.map((r: TableRow) => (
                <div className="mkt-card" key={r.code}>
                  <div className="mkt-card-head">
                    <button
                      type="button"
                      className="mkt-card-name"
                      aria-expanded={expanded === r.code}
                      aria-label={`展開 ${r.code} ${r.name} 開高低明細`}
                      onClick={() =>
                        setExpanded((cur) => (cur === r.code ? "" : r.code))
                      }
                    >
                      <span className="num">{r.code}</span>　{r.name}{" "}
                      <span aria-hidden="true">
                        {expanded === r.code ? "▴" : "▾"}
                      </span>
                    </button>
                    <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                  </div>
                  <div className="mkt-card-main">
                    <span className="num mkt-card-price">{fmtPrice(r.close)}</span>
                    <span className={`num ${chgCls(r.changePct)}`}>
                      {arrow(r.changePct)}
                      {fmtPct(r.changePct)}
                    </span>
                    <span className={`num ${chgCls(r.change)}`}>
                      {fmtSigned(r.change)}
                    </span>
                  </div>
                  <div className="mkt-card-sub">
                    <div>
                      <span className="mkt-lab">成交金額</span>
                      <span className="num">{fmtInt(r.value)}</span>
                    </div>
                    <div>
                      <span className="mkt-lab">成交量（股）</span>
                      <span className="num">{fmtInt(r.volume)}</span>
                    </div>
                  </div>
                  {expanded === r.code && (
                    <div className="mkt-card-detail">
                      <div>
                        <span className="mkt-lab">開盤</span>
                        <span className="num">
                          {r.open != null ? fmtPrice(r.open) : "—"}
                        </span>
                      </div>
                      <div>
                        <span className="mkt-lab">最高</span>
                        <span className="num">
                          {r.high != null ? fmtPrice(r.high) : "—"}
                        </span>
                      </div>
                      <div>
                        <span className="mkt-lab">最低</span>
                        <span className="num">
                          {r.low != null ? fmtPrice(r.low) : "—"}
                        </span>
                      </div>
                      <div>
                        <span className="mkt-lab">昨收</span>
                        <span className="num">
                          {fmtPrice(r.close - r.change)}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
    </>
  );
}


type BeginnerData = ApiResponse<typeof api, "getBeginnerLists">;

/** The ETF browser's 長期篩選 tab: the old 新手 page's long-term ETF
 *  table plus its short-term stock screen results — one home for both
 *  screens; the logic itself is explained once in BoardGuide. */
function LongScreenContent({
  beginner,
  favs,
  toggleFav,
}: {
  beginner: { data: BeginnerData | undefined; isPending: boolean };
} & FavProps) {
  const data = beginner.data;
  return (
    <>
      <h3 style={{ marginTop: 6 }}>長期：分散持有的大型 ETF</h3>
      <p className="sub">
        篩選邏輯見本頁下方「榜單與篩選說明」・名單由公開資料即時計算
      </p>
      {beginner.isPending ? (
        <p style={{ fontSize: 14 }}>
          名單計算中…（彙整近 66 個交易日全市場行情）
        </p>
      ) : !data?.ok ? (
        <p style={{ fontSize: 14 }}>
          {data?.message ?? "名單暫時無法取得，請稍後重新整理。"}
        </p>
      ) : (
        <>
          <p className="search-note">
            資料日期：{data.tradeDate}・依近 20 日平均成交金額排序前{" "}
            {data.longEtfs.length} 檔・漲跌與最大跌幅以近{" "}
            {data.longEtfs[0]?.retSessions ?? 60} 個交易日計算
          </p>
          <table className="hold">
            <thead>
              <tr>
                <th>代號／名稱</th>
                <th className="r">價格</th>
                <th className="r">期間漲跌</th>
                <th className="r hide-m">最大跌幅</th>
                <th className="r hide-m">規模（估算）</th>
                <th className="r hide-m">20 日均成交金額</th>
                <th aria-label="最愛" />
              </tr>
            </thead>
            <tbody>
              {data.longEtfs.map((r) => (
                <tr key={r.code}>
                  <td>
                    <span className="num">{r.code}</span>　{r.name}
                  </td>
                  <td className="r num">{fmtPrice(r.close)}</td>
                  <td className={`r num ${chgCls(r.retPct)}`}>
                    {fmtPct(r.retPct)}
                  </td>
                  <td className="r num down">{fmtPct(r.maxDrawdownPct)}</td>
                  <td className="r num hide-m">
                    {r.scaleYi != null ? `${fmtInt(r.scaleYi)} 億` : "—"}
                  </td>
                  <td className="r num hide-m">
                    {r.avgValueYi.toFixed(1)} 億
                  </td>
                  <td>
                    <FavStar code={r.code} favs={favs} toggle={toggleFav} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <h3 id="short-screen" style={{ marginTop: 22 }}>
        短期篩選結果（個股）
      </h3>
      <p className="sub">
        符合四項公開條件的個股・條件內容與資料來源見下方「榜單與篩選說明」
      </p>
      {beginner.isPending ? (
        <p style={{ fontSize: 14 }}>篩選名單計算中…</p>
      ) : !data?.ok ? null : data.shortPicks.length === 0 ? (
        <p style={{ fontSize: 14 }}>
          目前沒有同時符合四項條件的個股（{data.tradeDate}
          ）；條件不變，名單隨每日資料更新。
        </p>
      ) : (
        <>
          <p className="search-note">
            {data.tradeDate} 符合四項條件共 {data.shortPicks.length} 檔
          </p>
          {data.shortPicks.map((r) => (
            <XRow
              key={`${r.market}-${r.code}`}
              head={
                <>
                  <span>
                    <span className="stk-name">{r.name}</span>{" "}
                    <span className="stk-code">
                      {r.code}・{r.market === "listed" ? "上市" : "上櫃"}
                    </span>
                  </span>
                  <span className="stk-right">
                    <span className="p num">{fmtPrice(r.close)}</span>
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
                    <th>法人連買</th>
                    <td className="r num">{r.streak} 天</td>
                    <th>20 日均成交金額</th>
                    <td className="r num">{r.avgValueYi.toFixed(2)} 億</td>
                  </tr>
                  <tr>
                    <th>月線（20 日均）</th>
                    <td className="r num">{fmtPrice(r.ma20)}</td>
                    <th>季線（60 日均）</th>
                    <td className="r num">{fmtPrice(r.ma60)}</td>
                  </tr>
                </tbody>
              </table>
            </XRow>
          ))}
        </>
      )}
    </>
  );
}

export function EtfBrowser({
  favs,
  toggleFav,
  focusCode,
  jumpToScreen,
}: FavProps & {
  focusCode?: string;
  jumpToScreen?: number;
  onGoDetail?: (code: string) => void;
}) {
  const [tab, setTab] = useState<"all" | "bullish" | "long">("all");
  useEffect(() => {
    if (focusCode) setTab("all");
  }, [focusCode]);
  useEffect(() => {
    if (jumpToScreen && jumpToScreen > 0) {
      setTab("long");
      const t = window.setTimeout(() => {
        document
          .getElementById("short-screen")
          ?.scrollIntoView({ behavior: "smooth" });
      }, 350);
      return () => window.clearTimeout(t);
    }
  }, [jumpToScreen]);
  const boards = useQuery({
    queryKey: qk.stockBoards(),
    queryFn: () => api.getStockBoards({}),
    enabled: tab === "bullish",
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
  });
  // The merged long-term screen: the old 新手 page's long-term ETF
  // table and short-term stock screen, both from getBeginnerLists.
  const beginner = useQuery({
    queryKey: qk.beginnerLists(),
    queryFn: () => api.getBeginnerLists({}),
    enabled: tab === "long",
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
  });

  return (
    <>
        <p className="sub">
          上市櫃 ETF 卡片列表・價格來源：證交所/櫃買中心每日收盤行情・分類與殖利率口徑見下方「榜單與篩選說明」
        </p>
        <LabeledSeg label="分頁">
          <div className="seg" role="group" aria-label="ETF 分頁">
            <button
              type="button"
              className={tab === "all" ? "on" : ""}
              onClick={() => setTab("all")}
            >
              全部
            </button>
            <button
              type="button"
              className={tab === "bullish" ? "on" : ""}
              onClick={() => setTab("bullish")}
            >
              明日偏漲
            </button>
            <button
              type="button"
              className={tab === "long" ? "on" : ""}
              onClick={() => setTab("long")}
            >
              長期篩選
            </button>
          </div>
        </LabeledSeg>
        {tab === "bullish" ? (
          boards.isPending ? (
            <p style={{ fontSize: 14 }}>
              模型計算中…（彙整近 66 個交易日全市場行情）
            </p>
          ) : !boards.data?.ok ? (
            <p style={{ fontSize: 14 }}>
              {boards.data?.message ?? "模型資料暫時無法取得。"}
            </p>
          ) : boards.data.etfBullish.length === 0 ? (
            <p style={{ fontSize: 14 }}>
              目前沒有次日上漲機率 ≥ {DIRECTION_UP_THRESHOLD}% 的上市 ETF（
              {boards.data.tradeDate} 模型計算）。
            </p>
          ) : (
            <>
              <p className="sub">
                {boards.data.tradeDate}{" "}
                模型計算：次日上漲機率 ≥ {DIRECTION_UP_THRESHOLD}% 的上市 ETF（模型方法見本頁下方
                「榜單與篩選說明」，機率是估計不是保證）
              </p>
              {boards.data.etfBullish.map((r, i) => (
                <BoardRow
                  key={r.code}
                  r={r}
                  rank={i + 1}
                  mode="up"
                  favs={favs}
                  toggleFav={toggleFav}
                />
              ))}
            </>
          )
        ) : tab === "long" ? (
          <LongScreenContent
            beginner={beginner}
            favs={favs}
            toggleFav={toggleFav}
          />
        ) : (
          <EtfCards favs={favs} toggleFav={toggleFav} focusCode={focusCode} />
        )}
    </>
  );
}

// ---------------------------------------------------------------------------
// 成績（八種方法分開呈現、各自計分：大盤預測模型／口訣預測／技術指標
