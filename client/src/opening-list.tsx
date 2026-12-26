// 開盤法盤中清單 (added 2026-12-22, user request P0+P1): the
// 觀察名單 page's third group. One row per Taiwan watchlist stock
// (33): day-candle icon, code/name with 法人買賣超（張）+ date
// underneath, price, change %, 週轉率, 同時段均量比, intraday
// sparkline (5K closes vs prev-close baseline and the first-bar
// entry lines), and the 5K 開盤法判定 pill （突破/假突破/破頂翻/
// 破底翻…; entry = first 5-minute bar high/low, completed closes
// only — see getOpeningList). Below the list, the 回放驗證 panel
// (getOpeningReplay, added 2026-12-22) replays the four headline
//判定 over Yahoo's ~60-session 5m history;判定 that clear the
// pre-declared gate carry a 訊號 mark on their pill, the rest
// stay 描述層. No 適合分數/摩卡三件事 (still not built).
// Sorting （週轉率 default, like the reference screenshot) and
// state filters are client-side over the one payload; row click
// expands the judging detail, and the detail can jump into the
// stock's 深入區 below the summary.

import { useMemo, useState } from "react";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { InfoTip, arrow, chgCls, fmtMd, fmtPct, fmtPrice } from "./shared";
import { STALE, qk } from "./query-keys";

type OpeningData = ApiResponse<typeof api, "getOpeningList">;
type OpeningRow = OpeningData["rows"][number];

type SortKey = "turnover" | "chg" | "volRatio" | "inst" | "default";
const SORTS: Array<{ key: SortKey; label: string }> = [
  { key: "turnover", label: "週轉率" },
  { key: "chg", label: "漲跌幅" },
  { key: "volRatio", label: "均量比" },
  { key: "inst", label: "法人買賣超" },
  { key: "default", label: "預設順序" },
];

type FilterKey = "all" | "breakout" | "bottomFlip" | "falseOrTop" | "limitUp";
const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: "all", label: "全部" },
  { key: "breakout", label: "突破" },
  { key: "bottomFlip", label: "破底翻" },
  { key: "falseOrTop", label: "假突破/破頂翻" },
  { key: "limitUp", label: "漲停" },
];

function matchesFilter(row: OpeningRow, filter: FilterKey): boolean {
  switch (filter) {
    case "breakout":
      return row.state === "breakout";
    case "bottomFlip":
      return row.state === "bottom_flip" || row.state === "reclaiming";
    case "falseOrTop":
      return (
        row.state === "false_breakout" ||
        row.state === "top_flip" ||
        row.state === "top_flip_recovered"
      );
    case "limitUp":
      return row.atLimitUp;
    default:
      return true;
  }
}

// 已是張數、帶正負號、null 為 —；與 intraday 股數換算不同。
function fmtSignedLots(v: number | null): string {
  if (v == null) return "—";
  const sign = v > 0 ? "+" : v < 0 ? "−" : "";
  return `${sign}${Math.abs(v).toLocaleString("en-US")}`;
}

function fmtTurnover(v: number | null): string {
  if (v == null) return "—";
  return v >= 0.1 ? v.toFixed(2) : v.toFixed(3);
}

/** Today's day candle so far (open/high/low/latest), red when
 *  latest >= open, green otherwise — the screenshot's left K棒
 *  column. Scaled to the day's range plus prevClose so a gap
 *  open reads at a glance. */
function DayCandle({ row }: { row: OpeningRow }) {
  const { open, high, low, price, prevClose } = row;
  if (open == null || high == null || low == null || price == null) {
    return (
      <span className="op-candle-empty" aria-hidden="true">
        —
      </span>
    );
  }
  const values = [open, high, low, price, ...(prevClose != null ? [prevClose] : [])];
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || Math.abs(max) * 0.01 || 1;
  const pad = span * 0.12;
  const y = (v: number) => 2 + ((max + pad - v) / (span + pad * 2)) * 40;
  const up = price >= open;
  const color = up ? "var(--up)" : "var(--down)";
  const bodyTop = y(Math.max(open, price));
  const bodyHeight = Math.max(2, Math.abs(y(open) - y(price)));
  return (
    <svg
      className="op-candle"
      viewBox="0 0 18 44"
      role="img"
      aria-label={`${row.symbol} 今日 K 棒：開 ${fmtPrice(open)}、高 ${fmtPrice(high)}、低 ${fmtPrice(low)}、現價 ${fmtPrice(price)}`}
    >
      {prevClose != null ? (
        <line
          x1="0"
          x2="18"
          y1={y(prevClose)}
          y2={y(prevClose)}
          stroke="var(--dim)"
          strokeWidth="0.7"
          strokeDasharray="2 2"
          opacity="0.65"
        />
      ) : null}
      <line
        x1="9"
        x2="9"
        y1={y(high)}
        y2={y(low)}
        stroke={color}
        strokeWidth="1.6"
      />
      <rect x="4" y={bodyTop} width="10" height={bodyHeight} fill={color} rx="1" />
    </svg>
  );
}

/** Intraday sparkline: 5K closes, dashed prev-close baseline,
 *  faint first-bar high/low entry lines, last point dotted. */
function Sparkline({ row }: { row: OpeningRow }) {
  const pts = row.spark;
  if (pts.length < 2) {
    return (
      <span className="op-spark-empty">
        {row.barDate && row.state === "insufficient" ? "走勢待更新" : "—"}
      </span>
    );
  }
  const prices = pts.map((p) => p.price);
  const refs = [
    ...(row.prevClose != null ? [row.prevClose] : []),
    ...(row.entryHigh != null ? [row.entryHigh] : []),
    ...(row.entryLow != null ? [row.entryLow] : []),
  ];
  const max = Math.max(...prices, ...refs);
  const min = Math.min(...prices, ...refs);
  const span = max - min || Math.abs(max) * 0.01 || 1;
  const pad = span * 0.1;
  const x = (minutes: number) => 2 + ((minutes - 540) / 270) * 92;
  const y = (v: number) => 2 + ((max + pad - v) / (span + pad * 2)) * 32;
  const last = pts[pts.length - 1] as (typeof pts)[number];
  const up =
    row.prevClose != null ? last.price >= row.prevClose : last.price >= (pts[0]?.price ?? last.price);
  const color = up ? "var(--up)" : "var(--down)";
  const line = pts.map((p) => `${x(p.minutes)},${y(p.price)}`).join(" ");
  return (
    <svg
      className="op-spark"
      viewBox="0 0 96 36"
      role="img"
      aria-label={`${row.symbol} 盤中走勢（5 分 K 收盤，${pts.length} 根，最新 ${fmtPrice(last.price)}）`}
    >
      {row.entryHigh != null ? (
        <line x1="2" x2="94" y1={y(row.entryHigh)} y2={y(row.entryHigh)} stroke="var(--up)" strokeWidth="0.7" strokeDasharray="3 3" opacity="0.45" />
      ) : null}
      {row.entryLow != null ? (
        <line x1="2" x2="94" y1={y(row.entryLow)} y2={y(row.entryLow)} stroke="var(--down)" strokeWidth="0.7" strokeDasharray="3 3" opacity="0.45" />
      ) : null}
      {row.prevClose != null ? (
        <line x1="2" x2="94" y1={y(row.prevClose)} y2={y(row.prevClose)} stroke="var(--dim)" strokeWidth="0.7" strokeDasharray="2 2" opacity="0.7" />
      ) : null}
      <polyline points={line} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(last.minutes)} cy={y(last.price)} r="2.2" fill={color} />
    </svg>
  );
}

function statePillClass(row: OpeningRow): string {
  switch (row.state) {
    case "breakout":
    case "bottom_flip":
      return "op-pill op-pill-up";
    case "false_breakout":
    case "top_flip":
    case "broke_low":
      return "op-pill op-pill-down";
    case "top_flip_recovered":
    case "reclaiming":
    case "bottom_flip_failed":
      return "op-pill op-pill-mid";
    default:
      return "op-pill op-pill-flat";
  }
}

/** The判定 pill with its entry price, screenshot-style
 *  （突破 365 / 破底翻 902): the relevant first-bar extreme.
 *  判定 that cleared the replay gate carry a 訊號 mark (see
 *  OpeningReplayPanel); the rest stay plain 描述層 pills. */
function StatePill({
  row,
  isSignal,
}: {
  row: OpeningRow;
  isSignal: boolean;
}) {
  const entry =
    row.state === "bottom_flip" ||
    row.state === "reclaiming" ||
    row.state === "broke_low" ||
    row.state === "bottom_flip_failed"
      ? row.entryLow
      : row.entryHigh;
  return (
    <span className={`${statePillClass(row)}${isSignal ? " op-pill-signal" : ""}`}>
      {row.stateLabel}
      {entry != null && row.state !== "inside" && row.state !== "insufficient"
        ? ` ${fmtPrice(entry)}`
        : ""}
      {isSignal ? <span className="op-signal-mark">訊號</span> : null}
    </span>
  );
}

function OpeningDetail({
  row,
  sessionDate,
  signalStates,
  replayKnown,
  onGoDetail,
}: {
  row: OpeningRow;
  sessionDate: string | null;
  signalStates: ReadonlySet<string>;
  replayKnown: boolean;
  onGoDetail: (code: string) => void;
}) {
  const provisional =
    row.price != null && row.entryHigh != null && row.entryLow != null
      ? row.price > row.entryHigh
        ? `現價 ${fmtPrice(row.price)} 已在第一根高點 ${fmtPrice(row.entryHigh)} 之上（判定以已完成 5 分 K 收盤為準，現價僅供對照）`
        : row.price < row.entryLow
          ? `現價 ${fmtPrice(row.price)} 已在第一根低點 ${fmtPrice(row.entryLow)} 之下（判定以已完成 5 分 K 收盤為準，現價僅供對照）`
          : `現價 ${fmtPrice(row.price)} 在第一根區間 ${fmtPrice(row.entryLow)}–${fmtPrice(row.entryHigh)} 內`
      : null;
  return (
    <div className="op-detail">
      <div className="op-detail-grid">
        <div>
          <span className="mkt-lab">5 分 K 判定</span>
          <p>
            {row.entryHigh != null && row.entryLow != null ? (
              <>
                第一根 5 分 K（09:00–09:05）高 {fmtPrice(row.entryHigh)}／低{" "}
                {fmtPrice(row.entryLow)}（進場價）；已完成 {row.barsUsed} 根
                {row.lastBarClose != null
                  ? `，最新完成收盤 ${fmtPrice(row.lastBarClose)}（${row.lastBarTime}）`
                  : ""}
                ；目前「{row.stateLabel}」
                {row.stateSince ? `（自 ${row.stateSince}）` : ""}。
              </>
            ) : (
              "進場價未定（第一根 5 分 K 未完成或缺資料），不判定。"
            )}
          </p>
          {row.events.length > 0 ? (
            <p className="op-events">
              轉換：{row.events.map((e) => `${e.time} ${e.label}（收 ${fmtPrice(e.close)}）`).join(" → ")}
            </p>
          ) : null}
          {signalStates.has(row.state) ? (
            <p>
              「{row.stateLabel}」已通過下方回放驗證門檻（當日與次日勝率、中位報酬皆優於同時刻基準），以訊號呈現；仍是歷史傾向標記，不是買賣建議。
            </p>
          ) : replayKnown &&
            ["breakout", "bottom_flip", "false_breakout", "top_flip"].includes(
              row.state,
            ) ? (
            <p>
              「{row.stateLabel}」未通過下方回放驗證門檻，維持描述層（型態描述，不作方向訊號）。
            </p>
          ) : null}
          {provisional ? <p>{provisional}。</p> : null}
        </div>
        <div>
          <span className="mkt-lab">法人買賣超（三大法人合計，張）</span>
          <p>
            {row.instTotalLots != null ? (
              <>
                {row.instDate ? `${fmtMd(row.instDate)} ` : ""}合計{" "}
                <b className={chgCls(row.instTotalLots)}>
                  {fmtSignedLots(row.instTotalLots)} 張
                </b>
                （外資 {fmtSignedLots(row.instForeignLots)}／投信{" "}
                {fmtSignedLots(row.instTrustLots)}／自營商{" "}
                {fmtSignedLots(row.instDealerLots)}）
              </>
            ) : (
              (row.instNote ?? "法人資料未取得")
            )}
          </p>
          <span className="mkt-lab">量能</span>
          <p>
            週轉率 {fmtTurnover(row.turnoverPct)}
            {row.turnoverPct != null ? "%" : ""}
            {row.volumeLots != null
              ? `（成交 ${row.volumeLots.toLocaleString("en-US")} 張`
              : "（成交量未取得"}
            {row.sharesOutstanding != null
              ? ` ÷ 發行 ${(row.sharesOutstanding / 1e8).toFixed(2)} 億${row.isEtf ? "單位" : "股"}）`
              : "）"}
            ；均量比 {row.volRatio != null ? row.volRatio.toFixed(2) : "—"}
            {row.volRatio != null
              ? `（同時段口徑：累計量至 ${row.volRatioAsOf} ÷ 前 ${row.volRatioDays} 日同時段平均，Yahoo 量能）`
              : row.volRatioNote
                ? `（${row.volRatioNote}）`
                : ""}
          </p>
        </div>
        <div>
          <span className="mkt-lab">來源與時間</span>
          <p>
            現價：{row.quoteSource}
            {row.quoteTime ? ` ${row.quoteTime}` : ""}
            {sessionDate ? `（${fmtMd(sessionDate)}）` : ""}；5 分 K：
            {row.barSource}
            {row.barDate ? `（${fmtMd(row.barDate)}` : ""}
            {row.lastBarTime ? `，最新完成根 ${row.lastBarTime}` : ""}
            {row.barDate ? "）" : ""}。
            {row.turnoverNote ? `週轉率：${row.turnoverNote}。` : ""}
          </p>
          {row.note ? <p className="op-note">{row.note}</p> : null}
          <button
            type="button"
            className="refresh-btn"
            aria-label={`${row.symbol} ${row.name} 在下方展開深入區`}
            onClick={() => onGoDetail(row.symbol)}
          >
            深入區 →
          </button>
        </div>
      </div>
    </div>
  );
}

type ReplayData = ApiResponse<typeof api, "getOpeningReplay">;
type ReplayState = ReplayData["states"][number];
type ReplayHorizon = ReplayState["sameDay"];

function fmtWin(v: number | null): string {
  return v == null ? "—" : `${v.toFixed(1)}%`;
}

function HorizonLine({
  label,
  h,
}: {
  label: string;
  h: ReplayHorizon;
}) {
  const winBetter =
    h.winRatePct != null &&
    h.baselineWinRatePct != null &&
    h.winRatePct > h.baselineWinRatePct;
  const medBetter =
    h.medianDirPct != null &&
    h.medianDirPct > 0 &&
    h.baselineMedianDirPct != null &&
    h.medianDirPct > h.baselineMedianDirPct;
  return (
    <div className="op-replay-horizon">
      <span className="op-replay-horizon-lab">
        {label}（n={h.n}）
      </span>
      <span>
        勝率{" "}
        <b className={winBetter ? "up" : undefined}>{fmtWin(h.winRatePct)}</b>
        <span className="op-replay-base">
          （基準 {fmtWin(h.baselineWinRatePct)}）
        </span>
      </span>
      <span>
        方向中位{" "}
        <b className={medBetter ? "up" : undefined}>
          {fmtPct(h.medianDirPct, 3)}
        </b>
        <span className="op-replay-base">
          （基準 {fmtPct(h.baselineMedianDirPct, 3)}・平均{" "}
          {fmtPct(h.meanDirPct, 3)}）
        </span>
      </span>
    </div>
  );
}

/** 回放驗證結果區 (added 2026-12-22): the gate verdicts behind
 *  which判定 pills carry the 訊號 mark. Method + gate stated
 *  before the numbers, W/M 回放 style; limitations explicit. */
function OpeningReplayPanel({
  replay,
  isLoading,
  isError,
  forcing,
  onForce,
}: {
  replay: ReplayData | undefined;
  isLoading: boolean;
  isError: boolean;
  forcing: boolean;
  onForce: () => void;
}) {
  const executedLabel = replay?.executedAt
    ? new Date(replay.executedAt).toLocaleString("zh-TW", {
        timeZone: "Asia/Taipei",
        hour12: false,
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;
  return (
    <div className="op-replay" aria-label="開盤法判定回放驗證">
      <div className="op-replay-head">
        <h3>判定回放驗證</h3>
        {replay?.ok ? (
          <span
            className={`mode-badge ${replay.passedStates.length > 0 ? "real" : ""}`}
          >
            {replay.passedStates.length > 0
              ? `${replay.states
                  .filter((s) => s.gatePassed)
                  .map((s) => s.label)
                  .join("、")} 過門檻・訊號呈現`
              : "皆未過門檻・維持描述層"}
          </span>
        ) : null}
        <button
          type="button"
          className="refresh-btn"
          aria-label="重新執行開盤法判定回放驗證"
          disabled={forcing || isLoading}
          onClick={onForce}
          style={{ marginLeft: "auto" }}
        >
          {forcing ? "驗證中…" : "重新驗證"}
        </button>
      </div>
      <p className="op-replay-method">
        口徑（看數字前先定）：證交所 MIS 分時僅提供今日、無官方歷史分時，歷史回放用
        Yahoo Finance 5 分鐘線可取得的最長窗口（約 60
        個交易日，超出即被 Yahoo 拒絕），範圍限觀察名單 33
        檔（以今日名單回溯）、只用已完成交易日（不含今日）、第一根 5 分 K
        完整且當日至少 50 根的股票日才進樣本。逐股票日重跑與上方清單完全相同的判定狀態機，樣本＝每檔每日每種判定首次成立，基準價＝觸發那根
        5 分 K 收盤；當日報酬＝觸發收盤→當日收盤，次日報酬＝觸發收盤→次一交易日收盤（含當日剩餘時段）。突破／破底翻為偏多（報酬&gt;0
        為勝）、假突破／破頂翻為偏空警示（報酬&lt;0 為勝），報酬恰為 0
        不算勝；「方向中位」已依方向正負號調整，正值代表往判定方向走。基準＝全部股票日在相同觸發時刻無條件進場的報酬，避免觸發早晚製造假優勢。門檻（預先訂定）：當日與次日樣本皆
        ≥{replay?.gateMinSamples ?? 100}
        ，且兩段勝率皆優於基準、方向中位報酬皆為正且優於基準——全過才升級為訊號呈現，未過維持描述層並逐項列出原因。
      </p>
      {isLoading && !replay ? (
        <p className="sub">回放驗證載入中…（首次需逐檔抓 60 日 5 分 K，約需十餘秒，之後同日直接顯示存檔）</p>
      ) : isError && !replay ? (
        <p className="sub" role="alert">
          回放驗證暫時無法取得（查詢失敗），判定先維持描述層。{" "}
          <button
            type="button"
            className="refresh-btn"
            aria-label="重新取得開盤法判定回放驗證"
            disabled={forcing}
            onClick={onForce}
          >
            {forcing ? "驗證中…" : "重試"}
          </button>
        </p>
      ) : replay && !replay.ok ? (
        <p className="sub" role="alert">
          {replay.message}判定先維持描述層。
        </p>
      ) : replay ? (
        <>
          <p className="sub op-replay-meta">
            {replay.dateFrom && replay.dateTo
              ? `${replay.dateFrom}～${replay.dateTo}・${replay.sessions} 個交易日・${replay.stockDays.toLocaleString("en-US")} 個股票日`
              : ""}
            {replay.excludedStockDays > 0
              ? `（排除資料不完整 ${replay.excludedStockDays} 個股票日）`
              : ""}
            ・取得 {replay.stocksOk}/{replay.stocksTotal} 檔
            {executedLabel ? `・驗證於 ${executedLabel}` : ""}
            {replay.fromStore ? "（存檔結論，跨日自動重算）" : ""}
          </p>
          {replay.warnings.map((w) => (
            <p key={w} className="sub op-warning" role="status">
              {w}
            </p>
          ))}
          <div className="op-replay-grid">
            {replay.states.map((s) => (
              <div
                key={s.state}
                className={`op-replay-card${s.gatePassed ? " op-replay-pass" : ""}`}
              >
                <div className="op-replay-card-head">
                  <b>{s.label}</b>
                  <span className="op-replay-dir">{s.directionLabel}</span>
                  <span
                    className={`op-replay-verdict${s.gatePassed ? " pass" : ""}`}
                  >
                    {s.gatePassed ? "過門檻・訊號" : "未過門檻・描述"}
                  </span>
                </div>
                <p className="op-replay-samples">
                  樣本 {s.samples} 次（每檔每日首次成立）
                  {s.medianTriggerTime
                    ? `・觸發時刻中位 ${s.medianTriggerTime}`
                    : ""}
                </p>
                <HorizonLine label="當日" h={s.sameDay} />
                <HorizonLine label="次日" h={s.nextDay} />
                {s.gateFailures.length > 0 ? (
                  <p className="op-replay-fail">
                    未過：{s.gateFailures.join("；")}
                  </p>
                ) : (
                  <p className="op-replay-ok">
                    當日與次日勝率、中位報酬皆優於同時刻基準，上方清單此判定標「訊號」。
                  </p>
                )}
              </div>
            ))}
          </div>
          <p className="op-replay-limits">
            限制：窗口僅約 60
            個交易日且為樣本內統計；同日多檔與連續日樣本重疊、非獨立，門檻是呈現規則不是顯著性檢定。未扣手續費、交易稅與滑價，觸發收盤價未必成交得到；次日報酬含除權息跳空（未還原）。名單以今日觀察名單回溯，有存活者偏差。過門檻不保證未來有效，訊號只是型態方向的歷史傾向標記，不是買賣建議。
          </p>
        </>
      ) : null}
    </div>
  );
}

export function OpeningListSection({
  onToggleDetail,
}: {
  onToggleDetail: (code: string) => void;
}) {
  const queryClient = useQueryClient();
  const [sort, setSort] = useState<SortKey>("turnover");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [forcing, setForcing] = useState(false);

  const query = useQuery({
    queryKey: qk.openingList(),
    queryFn: () => api.getOpeningList({}),
    staleTime: STALE.realtime,
    placeholderData: keepPreviousData,
    refetchInterval: (q) =>
      q.state.data?.marketOpen ? 60 * 1000 : 5 * 60 * 1000,
  });
  const data = query.data;

  const forceRefresh = async () => {
    setForcing(true);
    try {
      const fresh = await api.getOpeningList({ force: true });
      queryClient.setQueryData(qk.openingList(), fresh);
    } catch {
      void query.refetch();
    } finally {
      setForcing(false);
    }
  };

  const replayQuery = useQuery({
    queryKey: qk.openingReplay(),
    queryFn: () => api.getOpeningReplay({}),
    staleTime: STALE.static,
    placeholderData: keepPreviousData,
  });
  const replay = replayQuery.data;
  const [forcingReplay, setForcingReplay] = useState(false);
  const forceReplay = async () => {
    setForcingReplay(true);
    try {
      const fresh = await api.getOpeningReplay({ force: true });
      queryClient.setQueryData(qk.openingReplay(), fresh);
    } catch {
      void replayQuery.refetch();
    } finally {
      setForcingReplay(false);
    }
  };
  const signalStates = useMemo(
    () => new Set<string>(replay?.ok ? replay.passedStates : []),
    [replay],
  );

  const rows = useMemo(() => {
    const all = data?.rows ?? [];
    const filtered = all.filter((r) => matchesFilter(r, filter));
    if (sort === "default") return filtered;
    const key = (r: OpeningRow): number => {
      switch (sort) {
        case "turnover":
          return r.turnoverPct ?? -Infinity;
        case "chg":
          return r.changePct ?? -Infinity;
        case "volRatio":
          return r.volRatio ?? -Infinity;
        case "inst":
          return r.instTotalLots ?? -Infinity;
        default:
          return 0;
      }
    };
    return filtered.slice().sort((a, b) => key(b) - key(a));
  }, [data, filter, sort]);

  const counts = useMemo(() => {
    const all = data?.rows ?? [];
    return Object.fromEntries(
      FILTERS.map((f) => [f.key, all.filter((r) => matchesFilter(r, f.key)).length]),
    ) as Record<FilterKey, number>;
  }, [data]);

  const fetchedLabel = data
    ? new Date(data.fetchedAt).toLocaleTimeString("zh-TW", {
        timeZone: "Asia/Taipei",
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : null;

  return (
    <section className="card wl-section" id="opening-list" aria-label="開盤法盤中清單">
      <div className="wl-head">
        <h2>
          開盤法盤中清單{" "}
          <span className="mode-badge real">
            觀察名單 {data?.rows.length ?? 33} 檔
          </span>
          <InfoTip text="參考開盤法選股清單的元素（不含適合分數與摩卡三件事）。四種判定（突破／破底翻／假突破／破頂翻）已做歷史回放驗證（見清單下方驗證區）：過預先訂定門檻的判定在標籤上加「訊號」，未過維持描述層。判定口徑：進場價＝第一根 5 分 K（09:00–09:05）的高點（多方）與低點（空方），只用已完成 5 分 K 的收盤判定，嚴格越過才算（等於進場價不算）。突破＝收盤越過第一根高點；假突破＝突破後收盤跌回高點之下（第一根）；破頂翻＝突破後連續 2 根收盤跌破高點，之後收盤站回高點之上為破頂翻後站回；破底翻＝收盤跌破第一根低點後，連續 2 根收盤站回低點之上（1 根為站回低點待確認）；區間內＝已完成收盤未離開第一根區間。現價位置僅供對照，不參與判定。法人欄為三大法人合計買賣超（張，外資＋投信＋自營商），證交所 T86／櫃買中心三大法人收盤後公布，盤中顯示的是前一交易日、逐列標日期，不冒充盤中即時。週轉率＝成交量÷已發行股數（ETF 為發行單位數）。均量比為同時段口徑：Yahoo 5 分鐘線今日累計量（至最後完成根）÷前 4 個交易日同時段累計量平均，兩邊同為 Yahoo 量能口徑（Yahoo 台股量低於官方量，故不用官方量當分子）。資料證交所優先（MIS 即時報價與分時），Yahoo Finance 5 分鐘線為延遲備援，逐列標來源與最新一根時間；Yahoo 落後交易日時不以舊日 K 棒判定。點列展開判定明細與來源，明細內可跳深入區。" />
        </h2>
        <button
          type="button"
          className="refresh-btn"
          aria-label="立即更新開盤法清單"
          disabled={forcing || query.isFetching}
          onClick={() => void forceRefresh()}
          style={{ marginLeft: "auto" }}
        >
          {forcing || query.isFetching ? "更新中…" : "更新"}
        </button>
      </div>
      <p className="sub wl-sub">
        {data ? (
          <>
            {data.sessionDate ? `${fmtMd(data.sessionDate)} 交易日` : "交易日未定"}
            {data.marketOpen
              ? "・盤中（每分鐘自動更新）"
              : data.isToday
                ? "・已收盤或未開盤"
                : "・上一交易日"}
            {fetchedLabel ? `・抓取 ${fetchedLabel}` : ""}・{data.quoteSourceLabel}
            {data.instDateListed
              ? `・法人上市 ${fmtMd(data.instDateListed)}`
              : ""}
            {data.instDateOtc ? `／上櫃 ${fmtMd(data.instDateOtc)}` : ""}
            （收盤後公布，盤中為前一交易日）
          </>
        ) : (
          "載入中…"
        )}
      </p>

      <div className="op-controls">
        <div className="seg segwrap compact" role="group" aria-label="開盤法清單排序" style={{ marginBottom: 0 }}>
          {SORTS.map((s) => (
            <button
              key={s.key}
              type="button"
              className={sort === s.key ? "on" : ""}
              aria-pressed={sort === s.key}
              onClick={() => setSort(s.key)}
            >
              {s.label}
              {s.key !== "default" ? " 高→低" : ""}
            </button>
          ))}
        </div>
        <div className="seg segwrap compact" role="group" aria-label="開盤法判定篩選" style={{ marginBottom: 0 }}>
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              className={filter === f.key ? "on" : ""}
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
            >
              {f.label} {counts[f.key]}
            </button>
          ))}
        </div>
      </div>

      {data?.warnings.map((w) => (
        <p key={w} className="sub op-warning" role="status">
          {w}
        </p>
      ))}

      {query.isLoading && !data ? (
        <p style={{ fontSize: 14 }}>開盤法清單載入中…（逐檔抓 5 分 K，約需數秒）</p>
      ) : query.isError && !data ? (
        <p className="sub" role="alert">
          開盤法清單暫時無法取得（查詢失敗），稍後會自動再試。{" "}
          <button
            type="button"
            className="refresh-btn"
            aria-label="重新取得開盤法清單"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {query.isFetching ? "取得中…" : "重試"}
          </button>
        </p>
      ) : data && !data.ok ? (
        <p className="sub" role="alert">
          {data.message}{" "}
          <button
            type="button"
            className="refresh-btn"
            aria-label="重新取得開盤法清單"
            disabled={forcing}
            onClick={() => void forceRefresh()}
          >
            {forcing ? "取得中…" : "重試"}
          </button>
        </p>
      ) : rows.length === 0 ? (
        <p className="sub">目前沒有符合「{FILTERS.find((f) => f.key === filter)?.label}」的標的（這是篩選結果，不是資料缺漏）。</p>
      ) : (
        <>
          <div className="op-head" aria-hidden="true">
            <span>K棒</span>
            <span>代號／名稱</span>
            <span className="r">現價</span>
            <span className="r">漲跌%</span>
            <span className="r">週轉%</span>
            <span className="r">均量比</span>
            <span>即時走勢</span>
            <span className="r">5K判定</span>
          </div>
          <div className="op-list">
            {rows.map((row) => {
              const isExpanded = expanded === row.symbol;
              return (
                <div key={row.symbol} className={`op-row-wrap${isExpanded ? " op-expanded" : ""}`}>
                  <button
                    type="button"
                    className="op-row"
                    aria-expanded={isExpanded}
                    aria-label={`${row.symbol} ${row.name}，現價 ${row.price != null ? fmtPrice(row.price) : "未取得"}，漲跌 ${fmtPct(row.changePct)}，週轉率 ${fmtTurnover(row.turnoverPct)}%，均量比 ${row.volRatio != null ? row.volRatio.toFixed(2) : "未取得"}，判定 ${row.stateLabel}，${isExpanded ? "收合" : "展開"}明細`}
                    onClick={() => setExpanded(isExpanded ? null : row.symbol)}
                  >
                    <span className="op-candle-cell">
                      <DayCandle row={row} />
                    </span>
                    <span className="op-id">
                      <span className="op-id-line">
                        <span className="num wl-stock-code">{row.symbol}</span>
                        {row.atLimitUp ? <span className="op-limit op-limit-up">漲停</span> : null}
                        {row.atLimitDown ? <span className="op-limit op-limit-down">跌停</span> : null}
                      </span>
                      <span className="wl-stock-name">{row.name}</span>
                      <span className={`op-inst num ${chgCls(row.instTotalLots)}`}>
                        法{fmtSignedLots(row.instTotalLots)}
                        {row.instTotalLots != null ? "張" : ""}
                        {row.instDate ? (
                          <span className="op-inst-date">・{fmtMd(row.instDate)}</span>
                        ) : null}
                      </span>
                    </span>
                    <span className="op-price num">
                      {row.price != null ? fmtPrice(row.price) : "—"}
                    </span>
                    <span className={`op-chg num ${chgCls(row.changePct)}`}>
                      {arrow(row.changePct)}
                      {fmtPct(row.changePct)}
                    </span>
                    <span className="op-metrics">
                      <span className="op-metric num" data-label="週轉%">
                        {fmtTurnover(row.turnoverPct)}
                      </span>
                      <span
                        className={`op-metric num${row.volRatio != null && row.volRatio >= 1.5 ? " op-hot" : ""}`}
                        data-label="均量比"
                      >
                        {row.volRatio != null ? row.volRatio.toFixed(2) : "—"}
                      </span>
                    </span>
                    <span className="op-spark-cell">
                      <Sparkline row={row} />
                    </span>
                    <span className="op-state">
                      <StatePill row={row} isSignal={signalStates.has(row.state)} />
                      {row.stateSince ? (
                        <span className="op-state-since">{row.stateSince}</span>
                      ) : null}
                    </span>
                  </button>
                  {isExpanded ? (
                    <OpeningDetail
                      row={row}
                      sessionDate={data?.sessionDate ?? null}
                      signalStates={signalStates}
                      replayKnown={replay?.ok === true}
                      onGoDetail={onToggleDetail}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        </>
      )}

      <OpeningReplayPanel
        replay={replay}
        isLoading={replayQuery.isLoading}
        isError={replayQuery.isError}
        forcing={forcingReplay}
        onForce={() => void forceReplay()}
      />

      <details className="op-defs">
        <summary>判定與口徑說明</summary>
        <ul>
          <li>
            進場價＝第一根 5 分 K（09:00–09:05）高點（多方）／低點（空方）；只用已完成 5 分 K 收盤判定，進行中那根與現價不參與（現價位置在展開明細對照）。
          </li>
          <li>
            突破：收盤嚴格越過第一根高點。假突破：突破後收盤跌回高點之下（第一根）。破頂翻：突破後連續 2 根收盤跌破高點；之後收盤站回高點之上為「破頂翻後站回」。
          </li>
          <li>
            破底翻：收盤跌破第一根低點後，連續 2 根收盤站回低點之上（1 根為「站回低點待確認」，跌破當下為「跌破第一根低點」）；破底翻後收盤再跌回低點之下為「破底翻後跌回」。區間內：已完成收盤未離開第一根區間。收盤等於進場價不算越過。
          </li>
          <li>
            法人＝三大法人合計買賣超（張，外資＋投信＋自營商），證交所 T86／櫃買中心三大法人日報，收盤後公布——盤中看到的是前一交易日，逐列標日期。
          </li>
          <li>
            週轉率＝成交量÷已發行股數（ETF 為發行單位數）。均量比＝同時段口徑：Yahoo 5 分鐘線累計量至最後完成根 ÷ 前 4 個交易日同時段累計量平均（兩邊同為 Yahoo 量能；Yahoo 台股量低於官方量，分子不用官方量以免口徑不一致；Yahoo 量能延遲修訂，開盤初期均量比偏低、隨資料補齊收斂）。
          </li>
          <li>
            資料證交所優先（MIS 即時報價、MIS 分時），抓不到改 Yahoo Finance 5 分鐘線（延遲行情）；逐列來源與最新一根時間在展開明細。Yahoo 落後交易日時該列不判定、不以舊日 K 棒冒充。
          </li>
          <li>
            本清單不含適合分數／買賣建議。四種判定已回放驗證（上方驗證區）：過門檻者標「訊號」，未過者維持描述層；訊號是歷史傾向標記，不是買賣建議。
          </li>
        </ul>
      </details>
    </section>
  );
}
