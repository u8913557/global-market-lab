// pages-scores/model-mantra — P3 自 pages-scores.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import type { ApiResponse } from "../api";
import { nextSessionDate } from "../../../server/src/trading-calendar";
import { OutcomeTag, XRow, arrow, chgCls, fmtInt, fmtMd, fmtPct, fmtPrice } from "../shared";
import { MANTRAS, MANTRA_NOTES } from "../data";
import { STALE, qk } from "../query-keys";
import { HIT_RATE_EFFECTIVE_THRESHOLD, HIT_RATE_INEFFECTIVE_THRESHOLD } from "../../../server/src/shared/constants";
import { LatestLockZone, ScoreLine, dayOutcome, finalLockStat } from "./foundation";
import type { DayRow, HubView, Ledger, Preview } from "./foundation";
import { MethodLockScores, OutcomeStrip } from "./lock-shared";
import { ParamsLink } from "./params";

// --- 方法1：大盤預測模型 -------------------------------------------------

export function ModelScores({
  ledger,
  preview,
  view,
}: {
  ledger: Ledger | undefined;
  preview: Preview | undefined;
  view: HubView;
}) {
  const bt = preview?.backtest ?? null;

  const m1Lock = finalLockStat(ledger?.predictions ?? []);
  return (
    <section className="card" id="method-1" aria-label="大盤預測模型成績">
      <h2>方法1・大盤預測模型</h2>
      <p className="sub">
        只預測下一個交易日的加權指數方向與上漲機率；鎖定與回測兩邊都附對照組（固定猜漲、沿用前一日方向）一起比。
      </p>
      <ScoreLine>
        <span>
          鎖定（定案）：{m1Lock.graded > 0 ? `命中 ${m1Lock.right}/${m1Lock.graded} 筆` : "尚無已驗收紀錄"}
        </span>
      </ScoreLine>

      {view === "lock" && (
      <>
      {(ledger?.predictions ?? []).length > 0 ? (
        <LatestLockZone
          locks={ledger?.predictions ?? []}
          indexQuote={ledger?.indexQuote ?? null}
        />
      ) : (
        <div className="note-box" style={{ marginTop: 0, marginBottom: 14 }}>
          <b>最新一筆預測</b>：
          {preview?.asOf
            ? `目標日 ${nextSessionDate(preview.asOf)} 的初估尚未鎖定（預定前一交易日 21:30 鎖定、目標日 07:30 定案）。目前沒有任何已鎖定的預測，下方只有歷史回測。`
            : "目前尚無任何鎖定紀錄，下一個交易日的初估尚未鎖定；下方只有歷史回測。"}
        </div>
      )}

      <h3>實際鎖定紀錄（鎖定預測 vs 實際收盤）</h3>
      <MethodLockScores
        locks={ledger?.predictions ?? []}
        indexQuote={ledger?.indexQuote ?? null}
        emptyText="尚無鎖定紀錄。每日 21:30 初估、07:30 定案自動鎖定後，這裡會逐日列出：日期、鎖定機率、偏漲／偏跌／持平、實際收盤與漲跌、猜對／未猜對，並用同一批紀錄算對照組（固定猜漲、沿用前一日方向）的命中率。"
        showBasis={false}
        footerNote="對照組以同一批鎖定紀錄的實際漲跌計算（±0.3% 內記持平）：固定猜漲＝每天都猜漲；沿用前一日方向＝拿前一筆鎖定日的實際方向當今天的方向。"
      />
      </>
      )}

      {view === "backtest" && (
      <>
      <h3 style={{ marginTop: 20 }}>歷史回測・方向命中率回放（近 60 個交易日・技術訊號子模型）</h3>
      {!bt ? (
        <p style={{ fontSize: 14 }}>
          {preview?.ok === false
            ? preview.message
            : "回測資料載入中或暫時無法取得。"}
        </p>
      ) : (
        <>
          <div className="stat-grid">
            <div className="stat">
              <div className="v num">{bt.threeWayRate != null ? `${bt.threeWayRate}%` : "—"}</div>
              <div className="l">模型・三向命中率（{bt.threeWayHits}/{bt.days}）</div>
            </div>
            <div className="stat">
              <div className="v num">{bt.binaryRate != null ? `${bt.binaryRate}%` : "—"}</div>
              <div className="l">模型・二元命中率（{bt.binaryHits}/{bt.binaryTotal}）</div>
            </div>
            <div className="stat">
              <div className="v num">{bt.controlUpRate != null ? `${bt.controlUpRate}%` : "—"}</div>
              <div className="l">對照組・固定猜漲</div>
            </div>
            <div className="stat">
              <div className="v num">{bt.controlPrevRate != null ? `${bt.controlPrevRate}%` : "—"}</div>
              <div className="l">對照組・沿用前一日方向</div>
            </div>
          </div>
          <p className="sub">
            對照組用同樣的三向規則（±0.3% 內記持平）評分：固定猜漲＝60
            日每天都猜漲；沿用前一日方向＝拿前一交易日的實際方向當今天的方向。
            另有基準率對照（以前 100 日上漲比例固定給方向）：{" "}
            {bt.controlBaseRate != null ? `${bt.controlBaseRate}%` : "—"}。
            籌碼、夜盤與國際指數訊號沒有歷史序列，回測僅含技術子模型，已如實標示。
          </p>
          <p className="sub" style={{ margin: "10px 0 2px" }}>
            最近 20 天回測（由新到舊）
          </p>
          <OutcomeStrip items={bt.last20} />
          <h3 style={{ marginTop: 18 }}>猜錯檢討</h3>
          {bt.wrongList.length === 0 ? (
            <p style={{ fontSize: 14 }}>近 60 日回測沒有猜錯紀錄。</p>
          ) : (
            <table className="mini">
              <thead>
                <tr>
                  <th>日期</th>
                  <th className="r">當時機率</th>
                  <th className="r">實際漲跌</th>
                </tr>
              </thead>
              <tbody>
                {bt.wrongList.map((w) => (
                  <tr key={w.date}>
                    <td className="num">{w.date}</td>
                    <td className="r num">{w.probability.toFixed(1)}%</td>
                    <td className={`r num ${chgCls(w.actualChangePct)}`}>
                      {fmtPct(w.actualChangePct)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      </>
      )}
      <ParamsLink method="gp" />
    </section>
  );
}

// --- 方法2・口訣歷史回測（1999 至今・日線近似） ---------------------------

type MantraBacktest = ApiResponse<typeof api, "getMantraBacktest">;
export type MantraBacktestRow = NonNullable<MantraBacktest["snapshot"]>["rows"][number];

function btVerdict(row: MantraBacktestRow): { label: string; cls: string } {
  const judged = row.right + row.wrong;
  if (judged < 20 || row.hitRate == null) {
    return { label: "樣本不足", cls: "sample-badge" };
  }
  if (row.hitRate >= HIT_RATE_EFFECTIVE_THRESHOLD) return { label: "偏有效", cls: "sample-badge good" };
  if (row.hitRate <= HIT_RATE_INEFFECTIVE_THRESHOLD) return { label: "偏無效", cls: "sample-badge" };
  return { label: "未分高下", cls: "sample-badge ok" };
}

function MantraBacktestSection() {
  const queryClient = useQueryClient();
  const [actionMessage, setActionMessage] = useState("");
  const query = useQuery({
    queryKey: qk.mantraBacktest(),
    queryFn: () => api.getMantraBacktest({}),
    staleTime: STALE.intraday,
  });
  const paramsQ = useQuery({
    queryKey: qk.methodParams(),
    queryFn: () => api.getMethodParams({}),
    staleTime: STALE.realtime,
  });
  const mantraEntry =
    paramsQ.data?.methods.find((m) => m.method === "mantra") ?? null;
  const refresh = useMutation({
    mutationFn: async () => await api.refreshMantraBacktest({}),
    onSuccess: (result) => {
      setActionMessage(result.message);
      void queryClient.invalidateQueries({ queryKey: qk.mantraBacktest() });
    },
    onError: (error) => {
      setActionMessage(
        error instanceof Error ? error.message : "回測計算失敗，請稍後再試。",
      );
    },
  });
  const autoRef = useRef(false);
  useEffect(() => {
    if (
      !autoRef.current &&
      query.data &&
      query.data.snapshot == null &&
      !refresh.isPending
    ) {
      autoRef.current = true;
      refresh.mutate();
    }
  }, [query.data, refresh.isPending]);

  const snap = query.data?.snapshot ?? null;
  const computing = refresh.isPending;
  const totalAppear = snap?.rows.reduce((s, r) => s + r.appear, 0) ?? 0;
  const judgedRows = (snap?.rows ?? []).filter((r) => r.right + r.wrong >= 20);
  const bestRow = judgedRows.reduce<MantraBacktestRow | null>(
    (best, r) => (best == null || (r.hitRate ?? 0) > (best.hitRate ?? 0) ? r : best),
    null,
  );
  const worstRow = judgedRows.reduce<MantraBacktestRow | null>(
    (worst, r) =>
      worst == null || (r.hitRate ?? 100) < (worst.hitRate ?? 100) ? r : worst,
    null,
  );

  return (
    <section className="card" aria-label="口訣歷史回測">
      <h2 style={{ fontSize: 19 }}>口訣歷史回測・方向命中率回放（長歷史）</h2>
      <p className="sub">
        把八條口訣的規則逐日套用到交易所公布的加權指數每日開高低收，統計每條口訣的出現次數與方向對／錯／未明確判定。
        資料來源：台灣證券交易所「發行量加權股價指數歷史資料」，自 1999-01-05（交易所提供之下限）起。
      </p>
      {query.isPending ? (
        <p style={{ fontSize: 14 }}>回測結果載入中…</p>
      ) : snap ? (
        <>
          <div className="stat-grid">
            <div className="stat">
              <div className="v num">{fmtInt(snap.sessions)}</div>
              <div className="l">回測交易日</div>
            </div>
            <div className="stat">
              <div className="v num">{fmtInt(totalAppear)}</div>
              <div className="l">訊號總次數</div>
            </div>
            <div className="stat">
              <div className="v num">
                {bestRow ? `${bestRow.mantra}・${bestRow.hitRate}%` : "—"}
              </div>
              <div className="l">命中率最高</div>
            </div>
            <div className="stat">
              <div className="v num">
                {worstRow ? `${worstRow.mantra}・${worstRow.hitRate}%` : "—"}
              </div>
              <div className="l">命中率最低</div>
            </div>
          </div>
          <p className="sub" style={{ margin: "2px 0 10px" }}>
            回測期間 {snap.fromDate} 至 {snap.toDate}・月份資料覆蓋{" "}
            {snap.monthsLoaded}/{snap.monthsRequested}・計算時間{" "}
            {snap.computedAt.slice(0, 10)}
          </p>
          <table className="mini">
            <thead>
              <tr>
                <th>口訣</th>
                <th className="r hide-m">出現</th>
                <th className="r hide-m">對</th>
                <th className="r hide-m">錯</th>
                <th className="r hide-m">未判定</th>
                <th className="r">命中率</th>
                <th>判讀</th>
              </tr>
            </thead>
            <tbody>
              {snap.rows.map((r) => {
                const verdict = btVerdict(r);
                return (
                  <tr key={r.mantra}>
                    <td>
                      <span className="wr-no">{r.mantra}</span>　
                      <b>{r.text}</b>
                      <span className="div-note">回測規則：{r.rule}</span>
                      <span className="wr-counts-m">
                        出現 {fmtInt(r.appear)}・對 {fmtInt(r.right)}・錯{" "}
                        {fmtInt(r.wrong)}・未判定 {fmtInt(r.unclear)}
                      </span>
                    </td>
                    <td className="r num hide-m">{fmtInt(r.appear)}</td>
                    <td className="r num hide-m">{fmtInt(r.right)}</td>
                    <td className="r num hide-m">{fmtInt(r.wrong)}</td>
                    <td className="r num hide-m">{fmtInt(r.unclear)}</td>
                    <td className="r num">
                      {r.hitRate != null ? `${r.hitRate}%` : "—"}
                    </td>
                    <td>
                      <span className={verdict.cls}>{verdict.label}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      ) : (
        <p style={{ fontSize: 14 }}>
          {computing
            ? "回測計算中…（逐月抓取 1999 年至今的指數日線，再逐日套用八條口訣，需要一些時間）"
            : "回測尚未計算（—／待更新）。"}
        </p>
      )}
      <div className="note-box" style={{ marginTop: 12 }}>
        <b>資料與限制：</b>
        口訣在即時觀察中用的是盤中 09:05、12:10、13:20
        的實際價位，這些歷史盤中快照沒有公開來源，因此回測改用每日開高低收近似：09:05→開盤價、下午盤勢→當日收盤漲跌、13:20→收盤價、沖高／跳水→當日最高／最低價，門檻用本方法的參數（本快照：大漲／大跌
        ±{snap?.paramsUsed?.bigMove ?? 1}%、橫盤 ±{snap?.paramsUsed?.flatBand ?? 0.3}%）。每條口訣的實際套用規則列在上表各列。
        歷史有效不代表未來有效。
      </div>
      {snap?.paramsUsed &&
        mantraEntry &&
        (snap.paramsUsed.bigMove !== (mantraEntry.current.bigMove ?? 1) ||
          snap.paramsUsed.flatBand !== (mantraEntry.current.flatBand ?? 0.3)) && (
          <div className="note-box" style={{ marginTop: 12 }}>
            <b>參數已變更：</b>此回測快照以大漲／大跌門檻{" "}
            {snap.paramsUsed.bigMove}%、橫盤帶 ±{snap.paramsUsed.flatBand}%
            計算，目前參數為 {mantraEntry.current.bigMove ?? 1}%／±
            {mantraEntry.current.flatBand ?? 0.3}
            %。按下方「重新計算回測」以目前參數更新快照。
          </div>
        )}
      <div style={{ marginTop: 12, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <button
          type="button"
          className="refresh-btn"
          disabled={computing}
          onClick={() => refresh.mutate()}
        >
          {computing ? "計算中…" : snap ? "重新計算回測" : "開始計算回測"}
        </button>
        {actionMessage && (
          <span style={{ fontSize: 13 }} role="status">
            {actionMessage}
          </span>
        )}
      </div>
    </section>
  );
}

// --- 方法2：口訣預測（自今日頁移入） -------------------------------------

/** One day's expanded detail for 方法2: 情境判斷 steps + 收盤回顧，
 *  shown inside that day's row (the three formerly separate sections
 *  repeated the same day three times; 2026-12-11 layout pass). */
function MantraDayDetail({ day }: { day: DayRow }) {
  // 缺值不畫成 0 元：區間位置只在收／高／低三者齊全且高 > 低時才算。
  const rangePos =
    day.close != null && day.high != null && day.low != null && day.high > day.low
      ? Math.min(
          100,
          Math.max(0, ((day.close - day.low) / (day.high - day.low)) * 100),
        )
      : null;
  const steps = day.matched
    .split("；")
    .map((seg) => seg.trim())
    .filter((seg) => seg !== "");
  return (
    <div className="m2-rec-body">
      <div className="m2-rec-field">
        <div className="m2-rec-lab">情境判斷（觀察用，非操作建議）</div>
        <ol className="m2-steps">
          {steps.map((seg, i) => {
            const when = seg.includes("12:10")
              ? "12:10"
              : seg.includes("13:20")
                ? "13:20"
                : seg.includes("09:05")
                  ? "09:05"
                  : seg.startsWith("盤前")
                    ? "盤前"
                    : seg.startsWith("盤間")
                      ? "盤中"
                      : seg.startsWith("開盤")
                        ? "開盤"
                        : seg.startsWith("尾盤")
                          ? "尾盤"
                          : null;
            return (
              <li className="m2-step" key={i}>
                <span className="m2-step-no" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="m2-step-body">
                  {when && <span className="m2-step-when">{when}</span>}
                  {seg}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
      <div className="m2-rec-field">
        <div className="m2-rec-lab">收盤回顧</div>
        <div className="m2-close">
          <span className="m2-close-lab">加權指數收盤</span>
          <span className="m2-close-val num">
            {day.close != null ? fmtPrice(day.close) : "—"}
          </span>
          <span className={`m2-close-chg num ${chgCls(day.changePct)}`}>
            {arrow(day.changePct)}
            {day.changePoints != null && day.changePoints >= 0
              ? "+"
              : day.changePoints != null
                ? "−"
                : ""}
            {fmtPrice(Math.abs(day.changePoints ?? 0))} 點（
            {fmtPct(day.changePct)}）
          </span>
          <span className="m2-close-trades">
            當日模擬交易{" "}
            <b>{day.trades.filter((t) => t.mantra !== "").length} 筆</b>
            （口訣觸發）
          </span>
        </div>
        <div className="m2-ohlc">
          <div className="m2-ohlc-item">
            <div className="l">開盤</div>
            <div className="v num">
              {day.open != null ? fmtPrice(day.open) : "—"}
            </div>
          </div>
          <div className="m2-ohlc-item">
            <div className="l">最高</div>
            <div className="v num up">
              {day.high != null ? fmtPrice(day.high) : "—"}
            </div>
          </div>
          <div className="m2-ohlc-item">
            <div className="l">最低</div>
            <div className="v num down">
              {day.low != null ? fmtPrice(day.low) : "—"}
            </div>
          </div>
          <div className="m2-ohlc-item">
            <div className="l">昨收</div>
            <div className="v num">
              {day.prevClose != null ? fmtPrice(day.prevClose) : "—"}
            </div>
          </div>
        </div>
        {rangePos != null && day.low != null && day.high != null && (
          <div className="m2-range" aria-hidden="true">
            <div className="m2-range-track">
              <span
                className="m2-range-fill"
                style={{ left: "0%", width: "100%" }}
              />
              <span
                className="m2-range-close"
                style={{ left: `${rangePos}%` }}
              />
            </div>
            <div className="m2-range-labs">
              <span>低 {fmtPrice(day.low)}</span>
              <span>收盤在當日區間的位置</span>
              <span>高 {fmtPrice(day.high)}</span>
            </div>
          </div>
        )}
        <div className="m2-verdict">
          <div className="m2-verdict-head">
            <span className="m2-verdict-lab">對答案（收盤驗收）</span>
            <OutcomeTag outcome={dayOutcome(day)} />
          </div>
          <p>{day.verdict}</p>
        </div>
      </div>
    </div>
  );
}

export function MantraScores({
  ledger,
  view,
}: {
  ledger: Ledger | undefined;
  view: HubView;
}) {
  const days = ledger?.days ?? [];
  const [tab, setTab] = useState<"daily" | "stats" | "backtest">("daily");
  // The hub's view switch steers this section too: 回測 view opens
  // the backtest tab, 鎖定 view returns to the daily judgments.
  useEffect(() => {
    if (view === "backtest") setTab("backtest");
    else if (view === "lock") setTab("daily");
  }, [view]);
  const [showMantras, setShowMantras] = useState(false);

  const pf = ledger?.portfolio ?? null;
  const mantraTrades = (pf?.trades ?? []).filter((t) => t.mantra !== "");

  const statsByMantra = useMemo(() => {
    const map = new Map(
      (ledger?.mantraStats ?? []).map((s) => [s.mantra, s]),
    );
    return map;
  }, [ledger]);
  const formalStats = (ledger?.mantraStats ?? []).filter(
    (s) => s.mantra !== "05",
  );
  const formalRight = formalStats.reduce((s, x) => s + x.right, 0);
  const formalWrong = formalStats.reduce((s, x) => s + x.wrong, 0);
  const formalUnclear = formalStats.reduce((s, x) => s + x.unclear, 0);
  const maxAppear = Math.max(
    0,
    ...(ledger?.mantraStats ?? []).map((s) => s.appear),
  );

  return (
    <>
      <section className="card" id="method-2" aria-label="口訣預測">
        <h2>方法2・口訣預測</h2>
        <p className="sub">
          以八條口訣對照當日盤勢做情境判斷、收盤後驗收；這裡只計預測準不準，買賣執行在「模擬交易」頁的口訣策略帳本。
        </p>
        <ScoreLine>
          <span>
            每日判定（{days.length} 日，不含 05 弱訊號）：方向對 {formalRight}・方向錯 {formalWrong}・未明確判定 {formalUnclear}
          </span>
        </ScoreLine>
        <p className="sub" style={{ marginTop: 0 }}>
          口訣無盤前預測：盤中（09:05／12:10／13:20）依當日盤勢判斷、收盤後驗收；最新一日在下方「每日判斷」第一列。
        </p>
        <div className="seg segwrap" role="group" aria-label="口訣預測分頁">
          <button
            type="button"
            className={tab === "daily" ? "on" : ""}
            aria-pressed={tab === "daily"}
            onClick={() => setTab("daily")}
          >
            每日判斷
          </button>
          <button
            type="button"
            className={tab === "stats" ? "on" : ""}
            aria-pressed={tab === "stats"}
            onClick={() => setTab("stats")}
          >
            口訣統計
          </button>
          <button
            type="button"
            className={tab === "backtest" ? "on" : ""}
            aria-pressed={tab === "backtest"}
            onClick={() => setTab("backtest")}
          >
            歷史回測
          </button>
        </div>

        {tab === "daily" && (
        <>
        <div className="m2-summary" role="group" aria-label="每日判斷總計">
          <div className="m2-summary-item">
            <div className="v num">{days.length}</div>
            <div className="l">觀察天數</div>
          </div>
          <div className="m2-summary-item">
            <div className="v num">
              {(ledger?.mantraStats ?? []).reduce((s, x) => s + x.appear, 0)}
            </div>
            <div className="l">訊號次數</div>
          </div>
          <div className="m2-summary-item is-right">
            <div className="v num">{formalRight}</div>
            <div className="l">方向對</div>
          </div>
          <div className="m2-summary-item is-wrong">
            <div className="v num">{formalWrong}</div>
            <div className="l">方向錯</div>
          </div>
          <div className="m2-summary-item">
            <div className="v num">{formalUnclear}</div>
            <div className="l">未明確判定</div>
          </div>
        </div>
        <p className="m2-progress-note">
          觀察自 2026-11-26 起累積 {days.length}{" "}
          日，正式判定不含 05 弱訊號；之後每個交易日由排程新增。點任一日展開當日的情境判斷與收盤回顧。
        </p>
        <div className="m2-stripbar">
          <span className="m2-strip-lab">近 20 日驗證</span>
          <div className="strip" aria-label="近二十日驗證紀錄">
            {Array.from({ length: 20 }).map((_, i) => {
              const d = days[i];
              return (
                <span
                  key={i}
                  className={`sq ${d ? dayOutcome(d) : ""}`}
                  title={
                    d
                      ? `${d.date}：${dayOutcome(d) === "right" ? "方向對" : dayOutcome(d) === "wrong" ? "方向錯" : "未明確判定"}`
                      : "尚無紀錄"
                  }
                />
              );
            })}
          </div>
          <div className="legend">
            <span>
              <span className="sq right" />
              方向對
            </span>
            <span>
              <span className="sq wrong" />
              方向錯
            </span>
            <span>
              <span className="sq unclear" />
              未明確判定
            </span>
            <span>
              <span className="sq" />
              尚無紀錄
            </span>
          </div>
        </div>
        {days.length === 0 ? (
          <p style={{ fontSize: 14 }}>尚無每日紀錄。</p>
        ) : (
          <div className="m2-records">
            {days.map((d, i) => (
              <XRow
                key={d.id}
                defaultOpen={i === 0}
                head={
                  <>
                    <span className="m2-rec-date">
                      <span className="d">{fmtMd(d.date)}</span>
                      <span className="y">{d.date.slice(0, 4)}</span>
                    </span>
                    <span className="m2-rec-main">
                      {d.matched.split("；")[0]}
                      <span className="m2-rec-sub">
                        收 {fmtPrice(d.close ?? 0)}・
                        {d.trades.filter((t) => t.mantra !== "").length}{" "}
                        筆口訣交易
                      </span>
                    </span>
                    <span className="m2-rec-right">
                      <span className={`p num ${chgCls(d.changePct)}`}>
                        {fmtPct(d.changePct)}
                      </span>
                      <OutcomeTag outcome={dayOutcome(d)} />
                    </span>
                  </>
                }
              >
                <MantraDayDetail day={d} />
              </XRow>
            ))}
          </div>
        )}
        <p className="m2-rule">
          收盤驗收規則：01 賣出假設以「收盤漲幅 ÷
          盤中最大漲幅」判定——不到一半為方向對、守住八成以上為方向錯、之間為未明確判定；07／03
          橫盤以收盤是否守住 ±0.3% 帶判定。沒有訊號就是不交易。
        </p>
        </>
        )}

        {tab === "stats" && (
        <>
        <h3>八條口訣・出現與判定統計</h3>
        <p className="sub">
          逐日累計每條口訣的出現次數與方向對／錯／未明確判定・觀察自 2026-11-26
          起，目前 {days.length} 天；整體總計見「每日判斷」分頁。
        </p>
        <p className="sub" style={{ margin: "2px 0 4px" }}>
          本週模擬交易 {mantraTrades.length}{" "}
          筆。正式情境判定共 {formalRight + formalWrong + formalUnclear}{" "}
          次（01、04、07／03）；05 於 11/27
          盤中出現偏陰弱訊號，未執行交易、結果未明確判定，不列入上述正式判定計數。
        </p>
        <div className="note-box" style={{ margin: "10px 0 14px" }}>
          <b>樣本門檻：</b>每條口訣約出現 <b>5–10 次</b>才可初步判讀命中率，
          <b>20 次以上</b>
          較有信心。目前每條最多僅出現 {maxAppear}{" "}
          次，<b>樣本不足，不計算命中率</b>
          ——命中率欄一律顯示「—」，僅呈現逐日紀錄與累計次數；待次數達門檻後，命中率會自動顯示。
          <div className="wr-progress" aria-hidden="true">
            <i style={{ width: `${Math.min(100, (maxAppear / 5) * 100)}%` }} />
          </div>
          <span style={{ fontSize: 12 }}>
            出現最多的口訣目前 {maxAppear} 次／初步判讀門檻 5 次
          </span>
        </div>
        <div className="wr-head" aria-hidden="true">
          <span>口訣</span>
          <span>內容</span>
          <span className="r">出現</span>
          <span className="r">對</span>
          <span className="r">錯</span>
          <span className="r">未判定</span>
          <span className="r">命中率</span>
          <span>逐日走勢</span>
          <span>樣本狀態</span>
        </div>
        <div>
          {MANTRAS.map((m) => {
            const s = statsByMantra.get(m.no);
            const appear = s?.appear ?? 0;
            const right = s?.right ?? 0;
            const wrong = s?.wrong ?? 0;
            const unclear = s?.unclear ?? 0;
            const judged = right + wrong;
            const rate =
              appear >= 5 && judged > 0
                ? `${((right / judged) * 100).toFixed(1)}%`
                : "—";
            const badge =
              appear >= 20 ? (
                <span className="sample-badge good">樣本充足（20+）</span>
              ) : appear >= 5 ? (
                <span className="sample-badge ok">可初步判讀（5+）</span>
              ) : (
                <span className="sample-badge">樣本不足（&lt;5）</span>
              );
            return (
              <div className="wr-row" key={m.no}>
                <span className="wr-no">{m.no}</span>
                <span className="wr-txt">
                  {m.txt}
                  <small>{MANTRA_NOTES[m.no] ?? ""}</small>
                  <span className="wr-counts-m">
                    出現 {appear}・對 {right}・錯 {wrong}・未判定 {unclear}・命中率{" "}
                    {rate}
                  </span>
                </span>
                <span className="wr-c r num">{appear}</span>
                <span className="wr-c r num">{right}</span>
                <span className="wr-c r num">{wrong}</span>
                <span className="wr-c r num">{unclear}</span>
                <span className="wr-rate r num">{rate}</span>
                <span>
                  <span className="wr-dots">
                    {days
                      .slice()
                      .reverse()
                      .map((d) => {
                        const hit = s?.days.find((x) => x.date === d.date);
                        return (
                          <span
                            key={d.date}
                            className={`wr-dot ${hit ? hit.outcome : ""}`}
                            title={`${d.date}${hit ? `：${hit.outcome === "right" ? "方向對" : hit.outcome === "wrong" ? "方向錯" : "未明確判定"}` : "：未出現"}`}
                          />
                        );
                      })}
                  </span>
                </span>
                <span className="wr-sample">{badge}</span>
              </div>
            );
          })}
        </div>
        <div className="legend" style={{ marginTop: 10 }}>
          <span>
            <span className="sq right" />
            方向對
          </span>
          <span>
            <span className="sq wrong" />
            方向錯
          </span>
          <span>
            <span className="sq unclear" />
            未明確判定
          </span>
          <span>
            <span className="sq" />
            未出現
          </span>
          <span>走勢點由左至右：{days.slice().reverse().map((d) => fmtMd(d.date)).join("、")}</span>
        </div>
        {/* The mantra texts already appear in the stats table above;
            the full-text grid is an appendix, collapsed by default. */}
        <h3 style={{ marginTop: 20 }}>
          <button
            type="button"
            aria-expanded={showMantras}
            onClick={() => setShowMantras((s) => !s)}
            style={{
              background: "none",
              border: "none",
              cursor: "pointer",
              font: "inherit",
              color: "inherit",
              padding: 0,
              minHeight: 44,
            }}
          >
            附錄・八大口訣全文 {showMantras ? "▴" : "▾"}
          </button>
        </h3>
        {showMantras && (
          <>
            <p className="sub">短線觀察口訣・字面推演僅供事後驗證，不構成操作建議</p>
            <div className="mantra-grid">
              {MANTRAS.map((m) => (
                <div className="mantra" key={m.no}>
                  <div className="no">口訣 {m.no}</div>
                  <div className="txt">{m.txt}</div>
                </div>
              ))}
            </div>
            <div className="note-box">
              判定門檻：大漲／大跌＝相對昨日收盤 ±1% 以上；橫盤＝±0.3%
              以內。每日於盤前、盤中（12:10）與收盤三個階段對照情境，收盤後記錄方向對／方向錯／未明確判定；模擬交易僅在
              09:05、12:10、13:20 三個時點依訊號執行。
            </div>
          </>
        )}
        </>
        )}
        <ParamsLink method="mantra" />
      </section>

      {tab === "backtest" && <MantraBacktestSection />}
    </>
  );
}
