// 轉折通道預設建議（預測）— split placement (2026-12-16, user
// decision 「改成拆開放」, superseding the same-day single group on
// the 回測 page): the live half is ChannelLiveTab in the 作戰室
// （預設建議頭條＋觸發條件、現在這一段、跳到分段明細的連結）; the
// history half is ChannelSegmentsTab on the 回測 page as
// 「轉折通道分段明細」（損益對照、每段明細、走勢圖）. Both read the
// same getChannelTracking payload, which reuses the paper account's
// own signal computation and ledger; these components add no logic
// beyond wording, distances from the reference price, and chart
// slicing for the per-segment zoom. The chart is the backtest
// page's PriceChart (index close + channel bounds/S overlays +
// switch markers). The segments chart switches 1/5/15/30/60 分 vs
// 長期K線 (default 30 分）: short intervals aggregate Yahoo ^TWII
// 1-minute OHLC (getChannelIntraday, the Space's existing 1-minute
// channel) into candles with the daily channel bounds drawn as
// trigger-price reference lines and any in-window switch marked;
// 長期K線 is the daily PriceChart above. The live group is the
// channel's own stance, not
// the site-wide composite — labelled as such so it is not confused
// with the 作戰室「最終交易策略」.
// (index close + channel bounds/S overlays + switch markers).
import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { chgCls, fmtInt, fmtPct, fmtPrice, fmtSigned } from "./shared";
import { PriceChart } from "./strategy-shared";
import { qk } from "./query-keys";
import {
  CHANNEL_TARGET_BEARISH,
  CHANNEL_TARGET_BULLISH,
} from "../../server/src/shared/constants";

type Tracking = ApiResponse<typeof api, "getChannelTracking">;
type Segment = Tracking["segments"][number];

const fmtIdx = (v: number) => fmtInt(Math.round(v));

function allocationText(target: number): string {
  return target >= 1
    ? "50% 0050＋50% 00631L（台灣50正2）"
    : "50% 0050＋50% 現金（仍是做多半倉，不是做空）";
}

function directionText(target: number): string {
  return target >= 1 ? "偏多" : "偏空";
}

/** Distance from the reference price to a trigger level, worded by
 *  the trigger's direction: a 站上 trigger is met from below, a 跌破
 *  trigger from above — so a reference price already past the level
 *  reads 已越過/已跌破， never 還差. */
function distText(
  reference: number,
  level: number,
  condition: string,
): string {
  const pctOf = (pts: number) =>
    reference > 0 ? fmtPct((pts / reference) * 100) : "—";
  if (condition.includes("跌破")) {
    const pts = reference - level;
    return pts > 0
      ? `再跌 ${fmtIdx(pts)} 點（${pctOf(-pts)}）觸及`
      : `現價已在該價下方 ${fmtIdx(-pts)} 點（${pctOf(-pts)}）`;
  }
  const pts = level - reference;
  return pts > 0
    ? `再漲 ${fmtIdx(pts)} 點（${pctOf(pts)}）觸及`
    : `現價已在該價上方 ${fmtIdx(-pts)} 點（${pctOf(-pts)}）`;
}

/** Where the reference price sits vs a channel bound. */
function boundDistText(reference: number, bound: number): string {
  const pts = bound - reference;
  const pct = reference > 0 ? fmtPct((pts / reference) * 100) : "—";
  return pts >= 0
    ? `上方 ${fmtIdx(pts)} 點（${pct}）`
    : `下方 ${fmtIdx(-pts)} 點（${pct}）`;
}


function useChannelTracking() {
  return useQuery({
    queryKey: qk.channelTracking(),
    queryFn: () => api.getChannelTracking({}),
    refetchInterval: 120 * 1000,
  });
}

type TrackingQuery = ReturnType<typeof useChannelTracking>;

/** Loading / error card shared by both halves; null when data is in. */
function TrackingState({
  title,
  q,
}: {
  title: string;
  q: TrackingQuery;
}) {
  const data = q.data;
  if (q.isPending) {
    return (
      <section className="card" aria-label={title}>
        <h2>{title}</h2>
        <p className="sub">載入通道訊號與帳本中…</p>
      </section>
    );
  }
  if (q.isError || !data || !data.ok || !data.signal) {
    return (
      <section className="card" role="alert" aria-label={title}>
        <h2>{title}</h2>
        <p className="sub">
          {data?.message ??
            "轉折通道資料暫時無法取得，請稍後再試；不以估算數字代替。"}
        </p>
        <button
          type="button"
          className="seg"
          style={{ padding: "7px 18px", cursor: "pointer" }}
          onClick={() => void q.refetch()}
        >
          重新載入
        </button>
      </section>
    );
  }
  return null;
}

/** 作戰室「轉折通道即時追蹤」: only the live half — the current
 *  預設建議 headline with flip triggers, the current segment, and a
 *  link to the 回測 page's per-segment detail. History lives there. */
export function ChannelLiveTab({
  onGoSegments,
}: {
  /** Jump to 回測頁「轉折通道分段明細」 (App-level page switch). */
  onGoSegments?: () => void;
}) {
  const q = useChannelTracking();
  const state = <TrackingState title="轉折通道即時追蹤" q={q} />;
  const data = q.data;
  if (!data || !data.ok || !data.signal) return state;

  const sig = data.signal;
  const acc = data.account;
  const currentSeg = data.segments.find((s) => s.open) ?? null;
  const flipTriggers = sig.triggers.filter((t) => t.flip);
  const otherTriggers = sig.triggers.filter((t) => !t.flip);

  return (
    <div>
      {/* 1. 現在的預設建議（頭條） */}
      <section className="card" aria-label="現在的預設建議">
        <h2>
          現在的預設建議（預測）{" "}
          {sig.lockState === "intraday-estimate" ? (
            <span className="tag mid">盤中推估</span>
          ) : sig.lockState === "awaiting-close" ? (
            <span className="tag mid">上一交易日已鎖定・今日待收盤</span>
          ) : (
            <span className="tag ok">已鎖定（{sig.date}）</span>
          )}
        </h2>
        <p className="sub">
          轉折通道訊號 {sig.date} 收盤後算出（ATR 14 天、
          {sig.rule === "vote5"
            ? `五 k 投票 k=1.5／2／2.5／3／4，≥3 票偏多；${sig.voteStartDate} 起生效，之前為單一 k=3`
            : "單一 k=3"}
          ）
          {sig.lockState === "intraday-estimate"
            ? "；盤中價只是推估，訊號要等今日收盤才會變。"
            : sig.lockState === "awaiting-close"
              ? "；若今日為交易日，今日收盤訊號尚未刊出，先以此為準。"
              : "，已鎖定。"}
          {sig.date === sig.voteStartDate
            ? "當日鎖定紀錄是改版決定前寫入的 k=3 版（偏空 0.5 倍、不重寫），執行目標依五 k 投票；次一交易日起鎖定改記投票版與票數。"
            : ""}
          訊號變了在次一交易日收盤調整。
        </p>
        <p className="sub">
          這是轉折通道自己的立場，不是全站的綜合策略；與本頁「最終交易策略」
          （交易策略分頁）口徑不同，兩者可能不一致。
        </p>
        <p
          className="kv"
          style={{ fontSize: 19, fontWeight: 900, margin: "6px 0" }}
        >
          {directionText(sig.targetMultiple)}・{sig.targetMultiple.toFixed(1)}{" "}
          倍
          {sig.rule === "vote5" ? `（五 k 投票 ${sig.votes}/5 票）` : ""} —{" "}
          {allocationText(sig.targetMultiple)}
        </p>
        <p className="kv" style={{ margin: "4px 0" }}>
          預設建議：維持 {sig.targetMultiple.toFixed(1)} 倍配置（
          {allocationText(sig.targetMultiple)}）。
          {sig.pendingAdjustment
            ? `帳本目前套用 ${sig.appliedTarget?.toFixed(1)} 倍，次一交易日收盤調整到 ${sig.targetMultiple.toFixed(1)} 倍。`
            : acc?.actualMultiple != null
              ? `帳本實際倍數 ${acc.actualMultiple.toFixed(2)} 倍（偏離目標超過 0.1 才再平衡）。`
              : ""}
        </p>
        <p className="kv" style={{ margin: "4px 0" }}>
          k=3 參考通道下緣 <b className="num">{fmtIdx(sig.lower)}</b>／S{" "}
          <b className="num">{fmtIdx(sig.mid)}</b>／上緣{" "}
          <b className="num">{fmtIdx(sig.upper)}</b>・{sig.modeLabel}；
          {sig.tracking === "down"
            ? `k=3 追蹤低點 ${fmtIdx(sig.candidate)}（${sig.candidateDate}）`
            : `k=3 追蹤高點 ${fmtIdx(sig.candidate)}（${sig.candidateDate}）`}
          。參考價 {fmtIdx(sig.referencePrice)}（{sig.referenceLabel}）。
        </p>
        {sig.voters.length > 0 && (
          <>
            <h3 style={{ marginTop: 12 }}>五 k 投票明細</h3>
            <div className="tbl-scroll">
              <table className="mini">
                <thead>
                  <tr>
                    <th>k</th>
                    <th>方向</th>
                    <th className="r">下緣／S／上緣</th>
                    <th>追蹤候選</th>
                  </tr>
                </thead>
                <tbody>
                  {sig.voters.map((v) => (
                    <tr key={v.k}>
                      <td className="num">{v.k}</td>
                      <td>
                        {v.target >= 1
                          ? `偏多 ${CHANNEL_TARGET_BULLISH} 倍`
                          : `偏空 ${CHANNEL_TARGET_BEARISH} 倍`}
                      </td>
                      <td className="r num">
                        {fmtIdx(v.lower)}／{fmtIdx(v.mid)}／{fmtIdx(v.upper)}
                      </td>
                      <td>
                        {v.tracking === "down" ? "低點" : "高點"}{" "}
                        {fmtIdx(v.candidate)}（{v.candidateDate}）
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="sub" style={{ margin: "4px 0 0" }}>
              每套 k 各自確認轉折點、各自投偏多／偏空一票，票數決定目標倍數；
              k=3 那套同時是上方標示的參考通道。
            </p>
          </>
        )}
        <h3 style={{ marginTop: 12 }}>下一步觸發條件（收盤判定）</h3>
        <ul className="params-log" style={{ marginTop: 0 }}>
          {flipTriggers.map((t) => (
            <li key={`${t.condition}-${t.price}`}>
              <b>
                {t.condition}（<span className="num">{fmtIdx(t.price)}</span>）
              </b>{" "}
              → {t.result}，次一交易日收盤調整。
              {distText(sig.referencePrice, t.price, t.condition)}。
            </li>
          ))}
          {otherTriggers.map((t) => (
            <li key={`${t.condition}-${t.price}`}>
              {t.condition}（<span className="num">{fmtIdx(t.price)}</span>）→{" "}
              {t.result}。
              {distText(sig.referencePrice, t.price, t.condition)}。
            </li>
          ))}
        </ul>
        <p className="sub" style={{ margin: "4px 0" }}>
          觸發價以最新訊號日的 ATR 與各 k 通道推估，下一交易日 ATR
          變動會微調；以收盤價判定。
        </p>
        {sig.lockState === "intraday-estimate" && data.intraday && (
          <p className="kv" style={{ margin: "4px 0" }}>
            <b>盤中推估</b>：目前加權指數{" "}
            <span className="num">{fmtIdx(data.intraday.price)}</span>（
            {data.intraday.tradeDate} {data.intraday.tradeTime}
            ，證交所 MIS）。推估只看現價與觸發價的距離，不重算通道；
            收盤價站上或跌破觸發價，訊號才會翻，盤中穿越不算。
          </p>
        )}
        <p className="sub" style={{ marginBottom: 0 }}>
          預測只寫觸發條件：收盤到哪個價位、訊號會怎麼變。不保證會漲會跌，
          買賣最終由你決定。
        </p>
      </section>
      {/* 2. 現在這一段 */}
      <section className="card" aria-label="現在這一段">
        <h2>現在這一段</h2>
        {currentSeg ? (
          <p className="sub">
            本段訊號 {currentSeg.signalDate} 切換至{" "}
            {currentSeg.targetMultiple.toFixed(1)} 倍（
            {directionText(currentSeg.targetMultiple)}），
            {currentSeg.adjustDate
              ? `${currentSeg.adjustDate} 收盤調整到位`
              : "次一交易日收盤調整"}
            ；切換日加權收盤 {fmtIdx(currentSeg.entryIndexClose)}，至今指數{" "}
            <span className={chgCls(currentSeg.indexChangePct)}>
              {fmtPct(currentSeg.indexChangePct)}
            </span>
            （{currentSeg.sessions} 個交易日）。
          </p>
        ) : (
          <p className="sub">訊號窗內尚無切換紀錄。</p>
        )}
        {acc ? (
          <>
            <div className="sim-grid">
              <div className="pf-box">
                <div className="lab">本段進場（調整日）</div>
                <div className="val num" style={{ fontSize: 17 }}>
                  {currentSeg
                    ? (currentSeg.adjustDate ?? "次一交易日收盤")
                    : (acc.entryDate ?? "尚未進場")}
                </div>
                <div className="note">
                  {currentSeg
                    ? `訊號 ${currentSeg.signalDate} 切換（加權收盤 ${fmtIdx(currentSeg.entryIndexClose)}）`
                    : ""}
                  {acc.entryTrades.length > 0
                    ? `；帳本進場 ${acc.entryDate}：${acc.entryTrades
                        .map(
                          (t) =>
                            `${t.symbol} ${t.side === "buy" ? "買" : "賣"} ${fmtInt(t.shares)} 股 @ ${fmtPrice(t.price)}`,
                        )
                        .join("；")}`
                    : `；帳本開局 ${acc.startDate}，等收盤批次配置`}
                </div>
              </div>
              <div className="pf-box">
                <div className="lab">目前損益（本段・帳本）</div>
                <div
                  className={`val num ${chgCls(currentSeg?.ledgerPnl ?? acc.pnl)}`}
                >
                  {currentSeg?.ledgerPnl != null
                    ? fmtSigned(currentSeg.ledgerPnl)
                    : acc.pnl != null
                      ? fmtSigned(acc.pnl)
                      : "部分缺報價"}
                </div>
                <div className="note">
                  {currentSeg?.ledgerPnl != null
                    ? `${fmtPct(currentSeg.ledgerPnlPct)}・帳本總值 ${acc.totalAssets != null ? fmtInt(acc.totalAssets) : "—"}（開局 ${fmtInt(acc.openingTotal)}）${currentSeg.ledgerNote ? `。${currentSeg.ledgerNote}` : ""}`
                    : acc.pnl != null
                      ? `帳本開局至今總損益${currentSeg?.ledgerNote ? `；${currentSeg.ledgerNote}` : ""}`
                      : acc.staleSymbols.length > 0
                        ? `${acc.staleSymbols.join("、")} 缺報價，總值未知，不以成本代替`
                        : (currentSeg?.ledgerNote ?? "")}
                </div>
              </div>
              <div className="pf-box">
                <div className="lab">本段持有天數</div>
                <div className="val num">
                  {currentSeg ? currentSeg.sessions : acc.holdingSessions}{" "}
                  交易日
                </div>
                <div className="note">
                  {currentSeg
                    ? `自訊號日 ${currentSeg.signalDate} 起至 ${sig.date} 共 ${Math.max(0, Math.round((Date.parse(`${sig.date}T00:00:00Z`) - Date.parse(`${currentSeg.signalDate}T00:00:00Z`)) / 86400000))} 個曆日；帳本持有 ${acc.holdingSessions} 交易日`
                    : `自開局 ${acc.startDate} 起至訊號日 ${acc.holdingCalendarDays} 個曆日`}
                </div>
              </div>
              <div className="pf-box">
                <div className="lab">距 k=3 參考上緣 {fmtIdx(sig.upper)}</div>
                <div className="val num" style={{ fontSize: 17 }}>
                  {boundDistText(sig.referencePrice, sig.upper)}
                </div>
                <div className="note">以{sig.referenceLabel}計</div>
              </div>
              <div className="pf-box">
                <div className="lab">距 k=3 參考下緣 {fmtIdx(sig.lower)}</div>
                <div className="val num" style={{ fontSize: 17 }}>
                  {boundDistText(sig.referencePrice, sig.lower)}
                </div>
                <div className="note">以{sig.referenceLabel}計</div>
              </div>
            </div>
          </>
        ) : (
          <p className="sub">
            轉折通道帳本尚未建立，本段只有訊號、沒有帳本損益；到模擬交易頁開啟後這裡會顯示。
          </p>
        )}
      </section>
      {/* 3. 連結：歷史分段與損益對照在回測頁 */}
      <section className="card" aria-label="分段明細與損益對照連結">
        <h2>每段明細與損益對照</h2>
        <p className="sub">
          歷史每一段的進出場與損益、策略對買進持有 0050
          的損益對照、通道走勢圖，放在回測頁「轉折通道分段明細」。
        </p>
        {onGoSegments ? (
          <button
            type="button"
            className="seg"
            style={{ padding: "9px 20px", cursor: "pointer" }}
            aria-label="前往回測頁轉折通道分段明細，看每段明細與損益對照"
            onClick={onGoSegments}
          >
            看每段明細與損益對照 →
          </button>
        ) : (
          <p className="sub" style={{ marginBottom: 0 }}>
            到回測頁選「轉折通道分段明細」查看。
          </p>
        )}
      </section>
    </div>
  );
}

type Intraday = ApiResponse<typeof api, "getChannelIntraday">;
type MinuteBar = Intraday["bars"][number];
type ChartInterval = "1" | "5" | "15" | "30" | "60" | "long";

const INTERVALS: Array<{ key: ChartInterval; label: string }> = [
  { key: "1", label: "1分" },
  { key: "5", label: "5分" },
  { key: "15", label: "15分" },
  { key: "30", label: "30分" },
  { key: "60", label: "60分" },
  { key: "long", label: "長期K線" },
];

/** Trading days shown per short interval (1-minute source holds ~5). */
const INTERVAL_DAYS: Record<string, number> = {
  "1": 1,
  "5": 2,
  "15": 3,
  "30": 3,
  "60": 5,
};

type Candle = {
  date: string;
  /** Bucket start, minutes since midnight (Asia/Taipei). */
  minutes: number;
  open: number;
  high: number;
  low: number;
  close: number;
};

/** Aggregate 1-minute bars into N-minute candles, buckets aligned to
 *  the 09:00 session open, never spanning days. */
function aggregateCandles(bars: MinuteBar[], intervalMin: number): Candle[] {
  const days = [...new Set(bars.map((b) => b.date))];
  const keep = new Set(days.slice(-(INTERVAL_DAYS[String(intervalMin)] ?? 5)));
  const out: Candle[] = [];
  for (const b of bars) {
    if (!keep.has(b.date)) continue;
    const bucket = 540 + Math.floor((b.minutes - 540) / intervalMin) * intervalMin;
    const last = out[out.length - 1];
    if (last && last.date === b.date && last.minutes === bucket) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
    } else {
      out.push({
        date: b.date,
        minutes: bucket,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      });
    }
  }
  return out;
}

const hm = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** Short-interval candles with the daily channel bounds as
 *  trigger-price reference lines. A bound far outside the visible
 *  price range is not allowed to squash the candles: it is labelled
 *  at the chart edge with its value instead of drawn. Switch
 *  markers land on the signal date's last candle in window. */
function IntradayChart({
  candles,
  levels,
  switches,
}: {
  candles: Candle[];
  levels: Array<{ label: string; value: number; color: string }>;
  switches: Array<{ date: string; targetMultiple: number }>;
}) {
  const W = 720;
  const H = 264;
  const PAD = 6;
  const n = candles.length;
  if (n === 0) return null;
  let lo = Math.min(...candles.map((c) => c.low));
  let hi = Math.max(...candles.map((c) => c.high));
  const priceRange = Math.max(hi - lo, 1);
  // Pull a nearby bound into view; leave a far one to the edge label
  // (a bound thousands of points away must not squash the candles).
  for (const lv of levels) {
    if (lv.value > hi && lv.value - hi <= priceRange * 0.35) hi = lv.value;
    if (lv.value < lo && lo - lv.value <= priceRange * 0.35) lo = lv.value;
  }
  const pad = (hi - lo) * 0.07;
  const min = lo - pad;
  const max = hi + pad;
  const step = (W - PAD * 2) / n;
  const x = (i: number) => PAD + step * (i + 0.5);
  const y = (v: number) => 14 + (1 - (v - min) / (max - min)) * (H - 52);
  const bodyW = Math.max(1, Math.min(9, step * 0.62));
  const first = candles[0];
  const lastC = candles[n - 1];
  const dayStarts = candles
    .map((c, i) => ({ c, i }))
    .filter(({ c, i }) => i === 0 || candles[i - 1]?.date !== c.date);
  const gridVals = [max - (max - min) * 0.05, (min + max) / 2, min + (max - min) * 0.05];
  return (
    <div className="kline-wrap">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`加權指數分時K線：${first?.date ?? ""} ${first ? hm(first.minutes) : ""} 至 ${lastC?.date ?? ""} ${lastC ? hm(lastC.minutes) : ""}，含通道觸發參考線與切換標記`}
      >
        {gridVals.map((v, i) => (
          <g key={i}>
            <line x1={PAD} x2={W - PAD} y1={y(v)} y2={y(v)} stroke="var(--line-soft)" strokeWidth="1" strokeDasharray="3 4" />
            <text x={W - PAD} y={y(v) - 3} fontSize="10" fill="var(--dim)" textAnchor="end">
              {fmtIdx(v)}
            </text>
          </g>
        ))}
        {dayStarts.slice(1).map(({ c, i }) => (
          <line
            key={c.date}
            x1={PAD + step * i}
            x2={PAD + step * i}
            y1={10}
            y2={H - 38}
            stroke="var(--line-soft)"
            strokeWidth="1"
          />
        ))}
        {candles.map((c, i) => {
          const up = c.close >= c.open;
          const color = up ? "#c62828" : "#1e7d32";
          const top = y(Math.max(c.open, c.close));
          const height = Math.max(1, Math.abs(y(c.open) - y(c.close)));
          return (
            <g key={`${c.date}-${c.minutes}`}>
              <line x1={x(i)} x2={x(i)} y1={y(c.high)} y2={y(c.low)} stroke={color} strokeWidth="1" />
              <rect x={x(i) - bodyW / 2} y={top} width={bodyW} height={height} fill={color} />
            </g>
          );
        })}
        {levels.map((lv) =>
          lv.value >= min && lv.value <= max ? (
            <g key={lv.label}>
              <line x1={PAD} x2={W - PAD} y1={y(lv.value)} y2={y(lv.value)} stroke={lv.color} strokeWidth="1.2" strokeDasharray="6 3" />
              <text x={PAD + 2} y={y(lv.value) - 3} fontSize="10.5" fontWeight="700" fill={lv.color}>
                {lv.label} {fmtIdx(lv.value)}
              </text>
            </g>
          ) : (
            <text
              key={lv.label}
              x={W - PAD}
              y={lv.value > max ? 12 : H - 40}
              fontSize="10.5"
              fontWeight="700"
              fill={lv.color}
              textAnchor="end"
            >
              {lv.value > max ? "↑" : "↓"} {lv.label} {fmtIdx(lv.value)}（圖外）
            </text>
          ),
        )}
        {switches.map((sw) => {
          const idx = candles.map((c) => c.date).lastIndexOf(sw.date);
          if (idx < 0) return null;
          const c = candles[idx];
          if (!c) return null;
          return sw.targetMultiple >= 1 ? (
            <path
              key={sw.date}
              d={`M${x(idx) - 5},${y(c.low) + 14} L${x(idx) + 5},${y(c.low) + 14} L${x(idx)},${y(c.low) + 5} Z`}
              fill="#c62828"
            />
          ) : (
            <path
              key={sw.date}
              d={`M${x(idx) - 5},${y(c.high) - 14} L${x(idx) + 5},${y(c.high) - 14} L${x(idx)},${y(c.high) - 5} Z`}
              fill="#1e7d32"
            />
          );
        })}
        {dayStarts.map(({ c, i }) => (
          <text key={`d-${c.date}`} x={PAD + step * i + 2} y={H - 24} fontSize="10" fill="var(--dim)">
            {c.date.slice(5)}
          </text>
        ))}
        <text x={PAD} y={H - 8} fontSize="10" fill="var(--dim)">
          {first?.date} {first ? hm(first.minutes) : ""}
        </text>
        <text x={W - PAD} y={H - 8} fontSize="10" fill="var(--dim)" textAnchor="end">
          {lastC?.date} {lastC ? hm(lastC.minutes) : ""}
        </text>
      </svg>
    </div>
  );
}

/** 回測頁「轉折通道分段明細」: only the history half — P&L vs
 *  buy-and-hold 0050, per-segment detail (newest first, tap a
 *  segment to zoom the chart to it), and the index/channel chart.
 *  The live 預設建議 is in the 作戰室. */
export function ChannelSegmentsTab() {
  const q = useChannelTracking();
  const [zoomKey, setZoomKey] = useState<string | null>(null);
  // Short interval by default (user follow-up 2026-12-16); picking a
  // segment switches to 長期K線 so the zoom lands on the daily chart.
  const [interval, setInterval] = useState<ChartInterval>("30");
  const intradayQ = useQuery({
    queryKey: qk.channelIntraday(),
    queryFn: () => api.getChannelIntraday({}),
    enabled: interval !== "long",
    refetchInterval: 120 * 1000,
  });
  const chartRef = useRef<HTMLDivElement | null>(null);
  const data = q.data;

  const chartResult = useMemo(() => {
    if (!data || data.chart.dates.length === 0) return null;
    const seg =
      zoomKey == null
        ? null
        : (data.segments.find((s) => s.signalDate === zoomKey) ?? null);
    const from = seg ? Math.max(0, seg.chartStartIndex - 10) : 0;
    const to = seg
      ? Math.min(data.chart.dates.length, seg.chartEndIndex + 11)
      : data.chart.dates.length;
    const slice = <T,>(arr: T[]) => arr.slice(from, to);
    // Switch markers become PriceChart entry/exit pairs: a switch to
    // 1.5x is an entry triangle, the next switch its exit; a switch
    // to 0.5x starts a defensive segment, drawn the same way so every
    // segment boundary is visible.
    const markers = data.chart.markers.filter(
      (m) => m.index >= from && m.index < to,
    );
    const trades = markers.map((m, i) => {
      const next = markers[i + 1];
      return {
        entryIndex: m.index - from,
        entryDate: data.chart.dates[m.index] ?? "",
        entryPrice: m.price,
        exitIndex: next ? next.index - from : null,
        exitDate: next ? (data.chart.dates[next.index] ?? null) : null,
        exitPrice: next ? next.price : null,
        shares: 0,
        pnl: null,
        returnPct: null,
        open: !next,
        symbol: null,
        exitReason: null,
      };
    });
    return {
      seg,
      result: {
        dates: slice(data.chart.dates),
        closes: slice(data.chart.closes),
        overlays: [
          {
            key: "upper",
            label: "參考上緣（k=3）",
            panel: "price" as const,
            values: slice(data.chart.upper),
          },
          {
            key: "mid",
            label: "中軸 S（k=3）",
            panel: "price" as const,
            values: slice(data.chart.mid),
          },
          {
            key: "lower",
            label: "參考下緣（k=3）",
            panel: "price" as const,
            values: slice(data.chart.lower),
          },
        ],
        trades,
      },
    };
  }, [data, zoomKey]);

  const state = <TrackingState title="轉折通道分段明細" q={q} />;
  if (!data || !data.ok || !data.signal) return state;

  const sig = data.signal;
  const acc = data.account;
  const cmp = data.comparison;
  const pickSegment = (s: Segment) => {
    const selecting = zoomKey !== s.signalDate;
    setZoomKey(selecting ? s.signalDate : null);
    if (selecting) setInterval("long");
    chartRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const intraday = intradayQ.data;
  const candles =
    interval !== "long" && intraday?.ok
      ? aggregateCandles(intraday.bars, Number(interval))
      : [];
  const candleDates = new Set(candles.map((c) => c.date));
  const inWindowSwitches = data.segments.filter((sg) =>
    candleDates.has(sg.signalDate),
  );
  const latestSwitch = data.segments.find((sg) => sg.open) ?? data.segments[0];

  return (
    <div>
      {/* 3. 損益對照 */}
      <section className="card" aria-label="損益對照">
        <h2>損益對照</h2>
        <p className="sub">
          這裡是歷史分段與損益對照；即時的預設建議與下一步觸發條件在作戰室
          「轉折通道即時追蹤」。
        </p>
        {cmp ? (
          <>
            <p className="sub">
              比較基準：同起點、同金額——{cmp.baseDate} 以 NT$
              {fmtInt(cmp.baseAmount)}{" "}
              開局。策略是轉折通道帳本實際總值；買進持有是同日以 0050
              收盤價全額買進、持有至今。兩邊皆未計配息（價格報酬），
              買進持有扣同帳本手續費模型（0.1425%×0.6、最低 NT$20），
              策略損益已含其交易手續費、證交稅與 5 bps 滑價。
            </p>
            <div className="sim-grid">
              <div className="pf-box">
                <div className="lab">策略總損益</div>
                <div className={`val num ${chgCls(cmp.strategyPnl)}`}>
                  {cmp.strategyPnl != null
                    ? fmtSigned(cmp.strategyPnl)
                    : "部分缺報價"}
                </div>
                <div className="note">
                  {cmp.strategyPnlPct != null
                    ? fmtPct(cmp.strategyPnlPct)
                    : ""}
                </div>
              </div>
              <div className="pf-box">
                <div className="lab">買進持有 0050 損益</div>
                <div className={`val num ${chgCls(cmp.buyHold?.pnl)}`}>
                  {cmp.buyHold ? fmtSigned(cmp.buyHold.pnl) : "暫缺"}
                </div>
                <div className="note">
                  {cmp.buyHold
                    ? `${fmtPct(cmp.buyHold.pnlPct)}・${cmp.baseDate} @ ${fmtPrice(cmp.buyHold.entryPrice)} 買 ${fmtInt(cmp.buyHold.shares)} 股，最新 ${fmtPrice(cmp.buyHold.latestPrice)}（${cmp.buyHold.latestDate}）`
                    : (cmp.buyHoldMissingReason ?? "")}
                </div>
              </div>
              <div className="pf-box">
                <div className="lab">差額（策略 − 買進持有）</div>
                <div className={`val num ${chgCls(cmp.diffPnl)}`}>
                  {cmp.diffPnl != null ? fmtSigned(cmp.diffPnl) : "—"}
                </div>
                <div className="note">
                  {cmp.diffPnl != null
                    ? cmp.diffPnl > 0
                      ? (cmp.strategyPnl ?? 0) < 0
                        ? "策略比買進持有少虧"
                        : "策略比買進持有多賺"
                      : cmp.diffPnl < 0
                        ? (cmp.strategyPnl ?? 0) > 0
                          ? "策略比買進持有少賺"
                          : "策略比買進持有多虧"
                        : "與買進持有相同"
                    : "任一邊缺資料時不算差額"}
                </div>
              </div>
            </div>
            <p className="sub" style={{ marginBottom: 0 }}>
              「買在最高點」那組完美擇時對照不在此列：既有帳本與訊號資料
              無法直接算出每段都在最高點進出的損益，硬算會誤讀成可達成的成績。
              帳本開局至今期間還短，差額先看方向、不要當策略優劣結論；
              長期驗證依據見模擬交易頁轉折通道帳本明細（walk-forward 與壓力測試）。
            </p>
          </>
        ) : (
          <p className="sub">帳本尚未建立，無損益可對照。</p>
        )}
      </section>
      {/* 4. 每段明細 */}
      <section className="card" aria-label="每段明細">
        <h2>每段明細（共 {data.segments.length} 段，點一段放大到該段）</h2>
        <p className="sub">
          一段＝一次訊號切換到下一次切換。帳本 {acc?.startDate ?? "—"}{" "}
          才開局，開局前的段落只有訊號與指數漲跌、沒有損益，不回填。
          段損益以調整日收盤的帳本快照總值為起訖（進場調整成本已反映在起點總值）。
          2026-12-21 起的切換段為五 k 投票版，之前的段落是單一 k=3
          版實際跑過的紀錄、不重算。
        </p>
        {data.segments.length === 0 ? (
          <p className="sub">圖表窗內尚無訊號切換。</p>
        ) : (
          <div style={{ display: "grid", gap: 8 }}>
            {data.segments.map((s, i) => {
              const selected = zoomKey === s.signalDate;
              return (
                <button
                  key={s.signalDate}
                  type="button"
                  aria-pressed={selected}
                  aria-label={`第 ${data.segments.length - i} 段，${s.signalDate} 切換至 ${s.targetMultiple.toFixed(1)} 倍${s.open ? "，進行中" : ""}，點選放大走勢圖到該段`}
                  onClick={() => pickSegment(s)}
                  style={{
                    textAlign: "left",
                    fontFamily: "inherit",
                    cursor: "pointer",
                    border: `1px solid ${selected ? "var(--accent)" : "var(--border)"}`,
                    borderRadius: "var(--radius-sm)",
                    background: selected
                      ? "var(--accent-soft)"
                      : "var(--soft)",
                    color: "var(--text)",
                    padding: "10px 13px",
                  }}
                >
                  <span
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 10,
                      flexWrap: "wrap",
                      fontWeight: 900,
                    }}
                  >
                    <span>
                      #{data.segments.length - i}{" "}
                      {s.targetMultiple >= 1 ? "▲" : "▼"}{" "}
                      {directionText(s.targetMultiple)}{" "}
                      {s.targetMultiple.toFixed(1)} 倍
                      {s.open ? "（進行中）" : ""}
                    </span>
                    <span
                      className={`num ${chgCls(s.ledgerPnl ?? s.indexChangePct)}`}
                    >
                      {s.ledgerPnl != null
                        ? `${fmtSigned(s.ledgerPnl)} 元（${fmtPct(s.ledgerPnlPct)}）`
                        : `指數 ${fmtPct(s.indexChangePct)}`}
                    </span>
                  </span>
                  <span
                    style={{
                      display: "block",
                      marginTop: 3,
                      fontSize: 13,
                      color: "var(--dim)",
                      lineHeight: 1.55,
                    }}
                  >
                    訊號 {s.signalDate}（加權收盤 {fmtIdx(s.entryIndexClose)}
                    ・
                    {s.rule === "vote5"
                      ? `五 k 投票 ${s.votes}/5 票`
                      : "k=3 版"}
                    ）
                    {s.adjustDate ? `・${s.adjustDate} 收盤調整` : ""}
                    {s.exitSignalDate
                      ? ` → 出場訊號 ${s.exitSignalDate}（收盤 ${fmtIdx(s.exitIndexClose ?? s.endIndexClose)}）`
                      : ` → 至今（${sig.date} 收盤 ${fmtIdx(s.endIndexClose)}）`}
                    ・{s.sessions} 個交易日・指數{" "}
                    {fmtPct(s.indexChangePct)}
                    {s.ledgerNote ? `。${s.ledgerNote}` : ""}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>
      {/* 5. 走勢圖：短區間分時 K 線（預設 30 分）／長期K線日線 */}
      <section className="card" aria-label="走勢圖" ref={chartRef}>
        <h2>
          走勢圖{" "}
          {interval === "long" && chartResult?.seg ? (
            <span className="tag ok">
              放大：第 {data.segments.length - data.segments.indexOf(chartResult.seg)}{" "}
              段（{chartResult.seg.signalDate} 起）
            </span>
          ) : null}
        </h2>
        <div
          className="seg segwrap"
          role="group"
          aria-label="走勢圖區間"
          style={{ marginBottom: 10 }}
        >
          {INTERVALS.map((iv) => (
            <button
              key={iv.key}
              type="button"
              className={interval === iv.key ? "on" : ""}
              aria-pressed={interval === iv.key}
              aria-label={`走勢圖區間 ${iv.label}`}
              onClick={() => setInterval(iv.key)}
            >
              {iv.label}
            </button>
          ))}
        </div>
        {interval === "long" ? (
          <>
            <p className="sub">
              加權指數收盤＋k=3 參考通道上緣／中軸 S／下緣（近 3
              年訊號日線；目標自 2026-12-21 起由五 k 投票決定），
              ▲ 為切換至該倍數的訊號日、▼ 為下一段切換日。
              {chartResult?.seg
                ? "已放大到所選段落前後各 10 個交易日。"
                : "點上方任一段可放大到該段。"}
            </p>
            {chartResult ? (
              <PriceChart
                result={chartResult.result}
                closeLabel="加權指數收盤"
                entryLabel="切換訊號（次一交易日收盤調整）"
                exitLabel="下一段切換訊號"
              />
            ) : (
              <p className="sub">圖表資料不足。</p>
            )}
            {zoomKey != null && (
              <button
                type="button"
                className="seg"
                style={{ padding: "7px 18px", cursor: "pointer", marginTop: 8 }}
                onClick={() => setZoomKey(null)}
              >
                回到全部走勢
              </button>
            )}
          </>
        ) : intradayQ.isPending ? (
          <p className="sub">載入 {interval} 分 K 線中…</p>
        ) : !intraday?.ok || candles.length === 0 ? (
          <>
            <p className="sub" role="alert">
              {intraday?.message ??
                "短區間分時資料暫時無法取得；不以日線冒充短線。"}
            </p>
            <button
              type="button"
              className="seg"
              style={{ padding: "7px 18px", cursor: "pointer" }}
              onClick={() => void intradayQ.refetch()}
            >
              重新載入分時資料
            </button>
          </>
        ) : (
          <>
            <p className="sub">
              加權指數 {interval} 分 K 線（Yahoo Finance 1 分鐘線聚合，延遲；
              {candles[0]?.date} 至 {intraday.lastDate} {intraday.lastTime}
              {intraday.isToday ? "，今日盤中" : "，非今日盤中"}）。
              虛線是日線算出的 k=3 參考通道上緣／中軸 S／下緣（
              {sig.date} 訊號），當收盤價位參考；目標由五 k
              投票決定，投票觸發價見作戰室「轉折通道即時追蹤」。
              訊號仍只在收盤判定，盤中穿越不算翻訊號。
              {inWindowSwitches.length > 0
                ? `圖中標記本窗切換點：${inWindowSwitches
                    .map(
                      (sg) =>
                        `${sg.signalDate} 切換至 ${sg.targetMultiple.toFixed(1)} 倍`,
                    )
                    .join("；")}（▲ 切至 ${CHANNEL_TARGET_BULLISH} 倍、▼ 切至 ${CHANNEL_TARGET_BEARISH} 倍，標在訊號日收盤）。`
                : `本窗內無訊號切換點${latestSwitch ? `（最近切換 ${latestSwitch.signalDate} 至 ${latestSwitch.targetMultiple.toFixed(1)} 倍，在窗外）` : ""}；歷史切換點在長期K線。`}
            </p>
            <IntradayChart
              candles={candles}
              levels={[
                { label: "參考上緣（k=3）", value: sig.upper, color: "var(--grey-2)" },
                { label: "中軸 S（k=3）", value: sig.mid, color: "#1565c0" },
                { label: "參考下緣（k=3）", value: sig.lower, color: "var(--grey-2)" },
              ]}
              switches={inWindowSwitches.map((sg) => ({
                date: sg.signalDate,
                targetMultiple: sg.targetMultiple,
              }))}
            />
          </>
        )}
        <p className="sub" style={{ margin: "10px 0 0" }}>
          口徑：ATR 14 天；2026-12-21 收盤訊號起五 k
          投票（k=1.5／2／2.5／3／4，
          {`≥3 票偏多 ${CHANNEL_TARGET_BULLISH} 倍、≤2 票偏空 ${CHANNEL_TARGET_BEARISH} 倍`}
          ），之前為單一 k=3；收盤後算訊號、次一交易日收盤調整、
          再平衡滑價 5 bps。圖上通道為 k=3 參考通道。
          資料來源：證交所 MI_5MINS_HIST（指數日線）、STOCK_DAY（0050／00631L
          收盤）、MIS（盤中推估價）、Yahoo Finance ^TWII 1 分鐘線（短區間
          K 線聚合，延遲）；缺資料明示缺因，不硬湊、不以日線冒充短線。
          本頁是既有策略的現況與觸發條件呈現，不是保證獲利的承諾。
        </p>
      </section>
    </div>
  );
}
