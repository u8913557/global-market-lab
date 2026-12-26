// pages-boards/strength — P3 自 pages-boards.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "../api";
import type { ApiResponse } from "../api";
import { FavStar, UsLightTag, WeeklyForecastCell, XRow, arrow, chgCls, fmtPct, fmtPrice } from "../shared";
import { STALE, qk } from "../query-keys";
import { LabeledSeg } from "./guide";
import type { FavProps, Ledger } from "./guide";

// ---------------------------------------------------------------------------
// 連漲榜 / 連空榜（相對強弱訊號試算）
// ---------------------------------------------------------------------------

type BoardRowData = ApiResponse<typeof api, "getStockBoards">["up"][number];

export function BoardRow({
  r,
  rank,
  mode,
  indexPct,
  favs,
  toggleFav,
}: {
  r: BoardRowData;
  rank: number;
  mode: "up" | "down";
  indexPct?: number | null;
} & FavProps) {
  const streak = mode === "up" ? r.streakUp : r.streakDown;
  return (
    <XRow
      head={
        <>
          <span className={`rank-no ${mode === "up" ? "hot" : "cold"}`}>
            {rank}
          </span>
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
            <th>次日上漲機率（模型）</th>
            <td className="r num">
              <b>{r.probability.toFixed(1)}%</b>
            </td>
            <th>{mode === "up" ? "連續上漲" : "連續下跌"}</th>
            <td className="r num">{streak} 天</td>
          </tr>
          {indexPct != null && (
            <tr>
              <th>相對大盤</th>
              <td className={`r num ${chgCls(r.changePct - indexPct)}`} colSpan={3}>
                {fmtPct(r.changePct - indexPct)}
                （個股漲跌幅 − 加權指數漲跌幅）
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </XRow>
  );
}

type UsBoardsData = ApiResponse<typeof api, "getUsBoards">;
type UsStreakRowData = UsBoardsData["up"][number];
export type UsFactRowData = UsBoardsData["facts"][number];

function UsBoardRow({
  r,
  rank,
  mode,
  benchmarkPct,
}: {
  r: UsStreakRowData;
  rank: number;
  mode: "up" | "down";
  benchmarkPct?: number | null;
}) {
  const streak = mode === "up" ? r.streakUp : r.streakDown;
  return (
    <XRow
      head={
        <>
          <span className={`rank-no ${mode === "up" ? "hot" : "cold"}`}>
            {rank}
          </span>
          <span>
            <span className="stk-name">{r.name}</span>{" "}
            <span className="stk-code">{r.symbol}・美股</span>
          </span>
          <span className="stk-right">
            <span className="p num">{fmtPrice(r.close)}</span>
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
            <th>次日上漲機率（模型）</th>
            <td className="r num">
              <b>{r.probability.toFixed(1)}%</b>
            </td>
            <th>{mode === "up" ? "連續上漲" : "連續下跌"}</th>
            <td className="r num">{streak} 天</td>
          </tr>
          {benchmarkPct != null && (
            <tr>
              <th>相對 S&P 500</th>
              <td
                className={`r num ${chgCls(r.changePct - benchmarkPct)}`}
                colSpan={3}
              >
                {fmtPct(r.changePct - benchmarkPct)}
                （個股漲跌幅 − S&P 500 漲跌幅）
              </td>
            </tr>
          )}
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

function UsStrengthContent({ mode }: { mode: "up" | "down" }) {
  const [tab, setTab] = useState<"signal" | "progress">("signal");
  const query = useQuery({
    queryKey: qk.usBoards(),
    queryFn: () => api.getUsBoards({}),
  });
  const boards = query.data;
  const rows = boards?.ok ? (mode === "up" ? boards.up : boards.down) : [];
  const v = boards?.validation ?? null;

  return (
    <>
      <p className="sub">
        {mode === "up"
          ? "美股 14 檔中連續上漲 ≥ 2 天者，依同一套模型估計的次日上漲機率排序；機率高不代表一定上漲"
          : "美股 14 檔中連續下跌 ≥ 2 天者，依模型次日上漲機率由低到高排序，提醒持有者留意，非放空建議"}
      </p>
      <LabeledSeg label="檢視">
        <div className="seg" role="group" aria-label="榜單分頁">
          <button
            type="button"
            className={tab === "signal" ? "on" : ""}
            onClick={() => setTab("signal")}
          >
            {mode === "up" ? "連漲模型榜" : "連空模型榜"}
          </button>
          <button
            type="button"
            className={tab === "progress" ? "on" : ""}
            onClick={() => setTab("progress")}
          >
            驗證進度
          </button>
        </div>
      </LabeledSeg>
      {tab === "progress" ? (
        query.isPending ? (
          <p style={{ fontSize: 14 }}>驗證資料計算中…</p>
        ) : !boards?.ok || !v ? (
          <p style={{ fontSize: 14 }}>
            {boards?.message ?? "驗證資料暫時無法取得。"}
          </p>
        ) : (
          <>
            <p style={{ fontSize: 14 }}>
              以同一套規則回放最近 {v.evalDays} 個交易日：每日收盤後選出當時的{" "}
              {mode === "up" ? "連漲榜" : "連空榜"}（14 檔美股全體），看次一交易日
              {mode === "up"
                ? "漲跌幅是否贏過 S&P 500"
                : "漲跌幅是否輸給 S&P 500"}
              。
            </p>
            <div className="stat-grid">
              <div className="stat">
                <div className="v num">
                  {mode === "up" ? v.upSamples : v.downSamples}
                </div>
                <div className="l">驗證樣本（檔次）</div>
              </div>
              <div className="stat">
                <div className="v num">
                  {(mode === "up" ? v.upHitRate : v.downHitRate) != null
                    ? `${mode === "up" ? v.upHitRate : v.downHitRate}%`
                    : "—"}
                </div>
                <div className="l">
                  {mode === "up" ? "次日贏過 S&P 500 比例" : "次日輸給 S&P 500 比例"}
                </div>
              </div>
              <div className="stat">
                <div className="v num">
                  {(mode === "up" ? v.upAvgExcess : v.downAvgExcess) != null
                    ? fmtPct(mode === "up" ? v.upAvgExcess : v.downAvgExcess)
                    : "—"}
                </div>
                <div className="l">平均次日相對 S&P 500 漲跌</div>
              </div>
              <div className="stat">
                <div className="v num">{v.evalDays}</div>
                <div className="l">回放交易日</div>
              </div>
            </div>
            <p className="sub">
              樣本為「榜上個股 × 次日」的檔次合計；相對大盤以 S&P 500（^GSPC）同日漲跌幅為基準。
              美股只有 14 檔，樣本數遠小於台股全市場榜，命中率波動大，只供對照。這是歷史回放驗證，不是未來保證。
            </p>
          </>
        )
      ) : query.isPending ? (
        <p style={{ fontSize: 14 }}>
          模型榜計算中…（抓取 14 檔美股近一年日線，首次計算較久）
        </p>
      ) : !boards?.ok ? (
        <p style={{ fontSize: 14 }}>
          {boards?.message ?? "模型榜暫時無法取得，請稍後重新整理。"}
        </p>
      ) : (
        <>
          <p className="sub">
            資料日期：{boards.tradeDate}（美東）・以近 {boards.sessionsUsed}{" "}
            個交易日日線計算（Yahoo Finance 日線，美元）・共 {rows.length} 檔入榜
          </p>
          {rows.length === 0 ? (
            <p style={{ fontSize: 14 }}>
              目前 14 檔美股中沒有連續{mode === "up" ? "上漲" : "下跌"} ≥ 2
              天且資料足夠的個股。
            </p>
          ) : (
            <>
              {rows.map((r, i) => (
                <UsBoardRow
                  key={r.symbol}
                  r={r}
                  rank={i + 1}
                  mode={mode}
                  benchmarkPct={boards.benchmarkChangePct}
                />
              ))}
              <p className="sub" style={{ marginTop: 8 }}>
                模型方法見本頁下方「榜單與篩選說明」；機率是模型估計，不是保證。燈號逐條條件見觀察名單頁。
              </p>
            </>
          )}
        </>
      )}
    </>
  );
}

export function StrengthBoardContent({
  ledger,
  mode,
  favs,
  toggleFav,
}: {
  ledger: Ledger | undefined;
  mode: "up" | "down";
} & FavProps) {
  const [tab, setTab] = useState<"signal" | "progress">("signal");
  const query = useQuery({
    queryKey: qk.stockBoards(),
    queryFn: () => api.getStockBoards({}),
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
  });
  const boards = query.data;
  const rows = boards?.ok ? (mode === "up" ? boards.up : boards.down) : [];
  const v = boards?.validation ?? null;
  const indexPct = ledger?.indexQuote?.changePct ?? null;
  const [bmkt, setBmkt] = useState<"tw" | "us">("tw");
  const marketSeg = (
    <LabeledSeg label="市場">
      <div className="seg" role="group" aria-label="市場切換">
        <button
          type="button"
          className={bmkt === "tw" ? "on" : ""}
          aria-pressed={bmkt === "tw"}
          onClick={() => setBmkt("tw")}
        >
          台股
        </button>
        <button
          type="button"
          className={bmkt === "us" ? "on" : ""}
          aria-pressed={bmkt === "us"}
          onClick={() => setBmkt("us")}
        >
          美股
        </button>
      </div>
    </LabeledSeg>
  );
  if (bmkt === "us") {
    return (
      <>
        {marketSeg}
        <UsStrengthContent mode={mode} />
      </>
    );
  }

  return (
    <>
      {marketSeg}
      <p className="sub">
        {mode === "up"
          ? "連續上漲 ≥ 2 天的個股，依本站模型估計的次日上漲機率排序；機率高不代表一定上漲"
          : "連續下跌 ≥ 2 天的個股，依模型次日上漲機率由低到高排序，提醒持有者留意，非放空建議"}
      </p>
        <LabeledSeg label="檢視">
          <div className="seg" role="group" aria-label="榜單分頁">
            <button
              type="button"
              className={tab === "signal" ? "on" : ""}
              onClick={() => setTab("signal")}
            >
              {mode === "up" ? "連漲模型榜" : "連空模型榜"}
            </button>
            <button
              type="button"
              className={tab === "progress" ? "on" : ""}
              onClick={() => setTab("progress")}
            >
              驗證進度
            </button>
          </div>
        </LabeledSeg>
        {tab === "progress" ? (
          query.isPending ? (
            <p style={{ fontSize: 14 }}>驗證資料計算中…</p>
          ) : !boards?.ok || !v ? (
            <p style={{ fontSize: 14 }}>
              {boards?.message ?? "驗證資料暫時無法取得。"}
            </p>
          ) : (
            <>
              <p style={{ fontSize: 14 }}>
                以同一套規則回放最近 {v.evalDays} 個交易日：每日收盤後選出當時的{" "}
                {mode === "up" ? "連漲榜" : "連空榜"}前 20 名，看次一交易日
                {mode === "up"
                  ? "漲跌幅是否贏過加權指數"
                  : "漲跌幅是否輸給加權指數"}
                。
              </p>
              <div className="stat-grid">
                <div className="stat">
                  <div className="v num">
                    {mode === "up" ? v.upSamples : v.downSamples}
                  </div>
                  <div className="l">驗證樣本（檔次）</div>
                </div>
                <div className="stat">
                  <div className="v num">
                    {(mode === "up" ? v.upHitRate : v.downHitRate) != null
                      ? `${mode === "up" ? v.upHitRate : v.downHitRate}%`
                      : "—"}
                  </div>
                  <div className="l">
                    {mode === "up" ? "次日贏過大盤比例" : "次日輸給大盤比例"}
                  </div>
                </div>
                <div className="stat">
                  <div className="v num">
                    {(mode === "up" ? v.upAvgExcess : v.downAvgExcess) != null
                      ? fmtPct(mode === "up" ? v.upAvgExcess : v.downAvgExcess)
                      : "—"}
                  </div>
                  <div className="l">平均次日相對大盤漲跌</div>
                </div>
                <div className="stat">
                  <div className="v num">{v.evalDays}</div>
                  <div className="l">回放交易日</div>
                </div>
              </div>
              <p className="sub">
                樣本為「榜上個股 × 次日」的檔次合計；相對大盤以加權指數同日漲跌幅為基準
                （上櫃個股亦同）。這是歷史回放驗證，不是未來保證；實際每日榜單自上線日起逐日累積。
              </p>
            </>
          )
        ) : query.isPending ? (
          <p style={{ fontSize: 14 }}>
            模型榜計算中…（彙整近 66 個交易日全市場逐檔行情，首次計算較久）
          </p>
        ) : !boards?.ok ? (
          <p style={{ fontSize: 14 }}>
            {boards?.message ?? "模型榜暫時無法取得，請稍後重新整理。"}
          </p>
        ) : (
          <>
            <p className="sub">
              資料日期：{boards.tradeDate}・以近 {boards.sessionsUsed}{" "}
              個交易日全市場逐檔收盤計算（證交所 MI_INDEX／櫃買中心每日收盤行情）・共{" "}
              {rows.length} 檔入榜
            </p>
            {rows.length === 0 ? (
              <p style={{ fontSize: 14 }}>
                目前沒有連續{mode === "up" ? "上漲" : "下跌"} ≥ 2
                天且資料足夠的個股。
              </p>
            ) : (
              <>
                {rows.map((r, i) => (
                  <BoardRow
                    key={`${r.market}-${r.code}`}
                    r={r}
                    rank={i + 1}
                    mode={mode}
                    indexPct={indexPct}
                    favs={favs}
                    toggleFav={toggleFav}
                  />
                ))}
                <p className="sub" style={{ marginTop: 8 }}>
                  模型方法見本頁下方「榜單與篩選說明」；機率是模型估計，不是保證。
                </p>
              </>
            )}
          </>
        )}
    </>
  );
}
