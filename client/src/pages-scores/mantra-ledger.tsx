// pages-scores/mantra-ledger — P3 自 pages-scores.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useMemo } from "react";
import type { ReactNode } from "react";
import { HoldingsTable, XRow, arrow, chgCls, fmtInt, fmtPct, fmtPrice, fmtSigned } from "../shared";
import { PICK_CODES } from "./foundation";
import type { Ledger, QuoteRow } from "./foundation";


// The 口訣策略 account's full ledger — moved to the 模擬交易 page in
// the 2026-12-01 three-layer restructure (the prediction scoring
// above stays here; the account itself lives with the other
// per-strategy paper accounts). Same data, same history: the mantra
// portfolio opened 2026-11-26, untouched by the move.
export function MantraLedgerDetail({
  ledger,
  archiveCurve,
}: {
  ledger: Ledger | undefined;
  /** Archive equity curve, rendered inside the single archive
   *  section below (the sim page owns the curve component). */
  archiveCurve?: ReactNode;
}) {
  const days = ledger?.days ?? [];
  const latestDay = days[0] ?? null;
  const quotesBySymbol = useMemo(() => {
    const map = new Map<string, QuoteRow>();
    for (const q of ledger?.quotes ?? []) map.set(q.symbol, q);
    return map;
  }, [ledger]);
  const pf = ledger?.portfolio ?? null;
  const mantraTrades = (pf?.trades ?? []).filter((t) => t.mantra !== "");
  const openingTrades = (pf?.trades ?? []).filter((t) =>
    (t.note ?? "").includes("開局"),
  );
  return (
      <section className="card" aria-label="口訣策略帳本">
        <h2 style={{ fontSize: 19 }}>
          方法 2・口訣策略・完整帳本{" "}
          <span className="mode-badge sim">模擬交易・紙上帳本</span>
        </h2>
        <p className="sub">
          口訣預測的執行面（成績在「成績」頁方法 2）・帳本資料時間：
          {latestDay?.date ?? "2026-11-27"} 收盤・持股價格隨即時行情更新，市值與總值即時重算
        </p>
        {pf ? (
          <>
            <div className="sim-grid">
              <div className="pf-box">
                <div className="lab">組合總值</div>
                <div className="val num">{pf.totalAssets != null ? fmtInt(pf.totalAssets) : "不可得"}</div>
              </div>
              <div className="pf-box">
                <div className="lab">現金</div>
                <div className="val num">{fmtInt(pf.cash)}</div>
              </div>
              <div className="pf-box">
                <div className="lab">持股市值</div>
                <div className="val num">{pf.positionsValue != null ? fmtInt(pf.positionsValue) : "不可得"}</div>
              </div>
              <div className="pf-box">
                <div className="lab">未實現損益</div>
                <div className={`val num ${chgCls(pf.unrealizedPnl)}`}>
                  {pf.unrealizedPnl != null
                    ? fmtSigned(pf.unrealizedPnl)
                    : "不可得"}
                </div>
              </div>
              <div className="pf-box">
                <div className="lab">已實現損益</div>
                <div className="val num">{fmtSigned(pf.realizedPnl)}</div>
              </div>
              <div className="pf-box">
                <div className="lab">口訣交易筆數</div>
                <div className="val num">{mantraTrades.length}</div>
              </div>
            </div>
            {pf.staleSymbols.length > 0 && (
              <p className="kv" style={{ margin: "4px 0" }}>
                部分缺報價：{pf.staleSymbols.join("、")}
                無可用報價（無報價或報價日期舊於最新交易日），市值與未實現損益不可得，不以成本代替（已報價部分市值 NT$
                {fmtInt(pf.quotedPositionsValue)} 僅供對照）；已計價{" "}
                {pf.quotedCount} 檔。
              </p>
            )}
            <p className="kv" style={{ margin: "4px 0" }}>
              開局（{pf.openDate}）：現金 NT$1,000,000、持股
              0。交易全由口訣觸發（費用 0、整張買賣）。
            </p>

            <h4 className="sim-h">
              模擬持股
            </h4>
            <div className="tbl-scroll">
            <HoldingsTable
              mode="sim"
              priceLabel="最新價"
              rows={pf.positions.map((p) => ({
                code: p.symbol,
                name: p.name,
                shares: p.shares,
                avgCost: p.avgCost,
                price: p.latestPrice,
                mv: p.marketValue,
                pnl: p.unrealizedPnl,
                pnlPct: p.unrealizedPct,
              }))}
            />
            </div>

            <h4 className="sim-h">
              自選股（候選 {PICK_CODES.length} 檔・最多同時持有 10 檔）
            </h4>
            <div className="tbl-scroll">
            <table className="mini">
              <thead>
                <tr>
                  <th>代號</th>
                  <th>名稱</th>
                  <th className="r">最新價</th>
                  <th className="r">漲跌幅</th>
                  <th className="r">持有股數</th>
                  <th>狀態</th>
                </tr>
              </thead>
              <tbody>
                {PICK_CODES.map((code) => {
                  const q = quotesBySymbol.get(code);
                  const pos = pf.positions.find((p) => p.symbol === code);
                  return (
                    <tr key={code}>
                      <td className="num">{code}</td>
                      <td>{q?.name ?? code}</td>
                      <td className="r num">
                        {q?.latest != null ? fmtPrice(q.latest) : "—"}
                      </td>
                      <td className={`r num ${chgCls(q?.changePct)}`}>
                        {arrow(q?.changePct)}
                        {fmtPct(q?.changePct ?? null)}
                      </td>
                      <td className="r num">{fmtInt(pos?.shares ?? 0)}</td>
                      <td className="hide-m">
                        {(pos?.shares ?? 0) > 0 ? "持有中" : "觀察中"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>

            <h4 className="sim-h">交易紀錄</h4>
            <p className="kv" style={{ margin: "4px 0" }}>
              口訣觸發交易：<b>{mantraTrades.length} 筆</b>
              。檢查點（09:05／12:10／13:20）無訊號就不交易
              {openingTrades.length > 0 && (
                <>
                  ；帳本另有開局起始持有 {openingTrades.length}{" "}
                  筆，不扣現金
                </>
              )}
              。
            </p>
            {mantraTrades.length > 0 && (
              <div className="tbl-scroll">
              <table className="mini">
                <thead>
                  <tr>
                    <th>日期</th>
                    <th>代號</th>
                    <th>方向</th>
                    <th className="r">股數</th>
                    <th className="r">價格</th>
                    <th>口訣</th>
                  </tr>
                </thead>
                <tbody>
                  {mantraTrades.map((t) => (
                    <tr key={t.id}>
                      <td>{t.date}</td>
                      <td className="num">{t.symbol}</td>
                      <td>{t.side === "buy" ? "買進" : "賣出"}</td>
                      <td className="r num">{fmtInt(t.shares)}</td>
                      <td className="r num">{fmtPrice(t.price)}</td>
                      <td>{t.mantra || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
            {openingTrades.length > 0 && (
            <XRow head={<span>開局起始持有（{openingTrades[0]?.date}・{openingTrades.length} 筆）</span>}>
              <table className="mini">
                <thead>
                  <tr>
                    <th>日期</th>
                    <th>代號</th>
                    <th>名稱</th>
                    <th className="r">股數</th>
                    <th className="r">價格</th>
                    <th className="r">金額</th>
                  </tr>
                </thead>
                <tbody>
                  {openingTrades.map((t) => (
                    <tr key={t.id}>
                      <td>{t.date}</td>
                      <td className="num">{t.symbol}</td>
                      <td>{t.name}</td>
                      <td className="r num">{fmtInt(t.shares)}</td>
                      <td className="r num">{fmtPrice(t.price)}</td>
                      <td className="r num">{fmtInt(t.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="sub" style={{ marginTop: 6 }}>
                開局起始持有不扣現金，金額合計 NT$736,790。
              </p>
            </XRow>
            )}

            {pf.archive && (
              <XRow
                head={
                  <span>
                    封存紀錄・舊口訣帳戶（{pf.archive.startDate} –{" "}
                    {pf.archive.endDate}・{pf.archive.trades.length} 筆交易）
                  </span>
                }
              >
                <p className="kv" style={{ margin: "4px 0" }}>
                  舊帳本於 {pf.archive.endDate} 封存：開局（
                  {pf.archive.startDate}）現金 NT$
                  {fmtInt(pf.archive.startingCash)} ＋ 16 檔各 1
                  張，開局總值 NT${fmtInt(pf.archive.openingTotal)}；封存時現金
                  NT${fmtInt(pf.archive.finalCash)}、持股市值 NT$
                  {fmtInt(pf.archive.finalPositionsValue)}、總值 NT$
                  {fmtInt(pf.archive.finalTotalAssets)}，較開局{" "}
                  <b className={chgCls(pf.archive.returnPct)}>
                    {fmtPct(pf.archive.returnPct)}
                  </b>
                  。封存紀錄不刪除、不重算。
                </p>
                {archiveCurve}
                <h4 className="sim-h">封存時持股</h4>
                {pf.archive.positions.length > 0 ? (
                  <div className="tbl-scroll">
                  <table className="mini">
                    <thead>
                      <tr>
                        <th>代號</th>
                        <th>名稱</th>
                        <th className="r">股數</th>
                        <th className="r">平均成本</th>
                        <th className="r">成本合計</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pf.archive.positions.map((p) => (
                        <tr key={p.symbol}>
                          <td className="num">{p.symbol}</td>
                          <td>{p.name}</td>
                          <td className="r num">{fmtInt(p.shares)}</td>
                          <td className="r num">{fmtPrice(p.avgCost)}</td>
                          <td className="r num">
                            {fmtInt(p.shares * p.avgCost)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                ) : (
                  <p className="kv" style={{ margin: "4px 0" }}>
                    封存時無持股。
                  </p>
                )}
                <h4 className="sim-h">封存交易紀錄</h4>
                {pf.archive.trades.length > 0 ? (
                  <div className="tbl-scroll">
                  <table className="mini">
                    <thead>
                      <tr>
                        <th>日期</th>
                        <th>代號</th>
                        <th>方向</th>
                        <th className="r">股數</th>
                        <th className="r">價格</th>
                        <th>口訣</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pf.archive.trades.map((t) => (
                        <tr key={t.id}>
                          <td>{t.date}</td>
                          <td className="num">{t.symbol}</td>
                          <td>{t.side === "buy" ? "買進" : "賣出"}</td>
                          <td className="r num">{fmtInt(t.shares)}</td>
                          <td className="r num">{fmtPrice(t.price)}</td>
                          <td>
                            {t.mantra ||
                              ((t.note ?? "").includes("開局")
                                ? "開局起始持有"
                                : "—")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                ) : (
                  <p className="kv" style={{ margin: "4px 0" }}>
                    舊帳本沒有交易紀錄。
                  </p>
                )}
              </XRow>
            )}

            {(ledger?.improvedMantras ?? []).length > 0 && (
              <>
                <h4 className="sim-h">改良口訣（累積數據後歸納）</h4>
                {(ledger?.improvedMantras ?? []).map((m) => (
                  <p key={m.id} style={{ fontSize: 13.5 }}>
                    {m.text}
                    {m.note ? (
                      <span className="src" style={{ display: "block", fontSize: 11.5, color: "var(--grey-2)" }}>
                        {m.note}
                      </span>
                    ) : null}
                  </p>
                ))}
              </>
            )}

            <details className="bt-fold" style={{ marginTop: 14 }}>
              <summary>
                規則說明
                <span className="bt-fold-note">核心保留・自選池・檢查點・費用</span>
              </summary>
              <div className="bt-fold-body">
              <p className="sub" style={{ margin: 0 }}>
              目標是股票總市值＋現金最大化。16
              檔核心建立部位後每檔至少保留 1
              張，賣出只賣超過 1
              張的部分；自選股池子為觀察名單（16
              檔核心以外都是候選，含
              ETF；觀察名單增減時池子跟著變），同時持有最多 10
              檔，換股須先賣掉整檔空出名額；整張買賣、不買零股；不當沖，當日買進不能當日賣出（伺服器端強制）。交易點只有日盤三個（開盤
              09:05、盤中約 12:10、尾盤約
              13:20），盤後與夜盤訊號只作隔日依據。手續費
              0、做多 only。所有買賣由助手依總值最大化決定並記錄，不設手動買賣表單。
              </p>
              </div>
            </details>
            <p className="sub" style={{ marginTop: 8 }}>
              模擬僅供觀察口訣效益，絕非投資建議。
            </p>
          </>
        ) : (
          <p style={{ fontSize: 14 }}>帳本載入中…</p>
        )}
      </section>
  );
}
