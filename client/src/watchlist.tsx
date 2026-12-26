import { useHeldCodes } from "./use-portfolio";
// 觀察名單 page — split out of pages-personal.tsx (refactor item
// 19, 2026-12-15), logic verbatim: the same 21 觀察股 (16 real
// holdings + 5 picks) with live quotes, the same 漲跌幅 sorting,
// the signal-light / annotation helpers, and — since the
// 2026-12-12 merge with the old 專注 page — the per-stock 深入區
// below the summary, shown only after a Taiwan stock is selected.
// The 持股 page lives in holdings.tsx; the shared quote status
// line (QuoteBar) lives in shared.tsx. pages-personal.tsx is now
// only a re-export shell.

import {
Fragment,
Suspense,
useEffect,
useMemo,
useRef,
useState,
type MouseEvent as ReactMouseEvent,
type ReactNode,
} from "react";
import {
keepPreviousData,
useQuery,
} from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { WatchlistAdditionsSection } from "./stock-screens";
import { OpeningListSection } from "./opening-list";
import { KIND_INFO as PATTERN_KIND_INFO, PatternDefsDisclosure } from "./pattern-scan";
import { KIND_LABEL as SR_VOL_KIND_LABEL, SrVolDefsDisclosure } from "./sr-vol-scan";
import {
SNAPSHOT_HOLDINGS,
US_WATCHLIST,
WATCHLIST,
} from "./data";
import {
GroupBar,
INTL_STATUS_LABEL,
InfoTip,
QuoteBar,
WeeklyForecastCell,
type StockWeeklyForecast,
arrow,
chgCls,
fmtMd,
fmtPct,
fmtPrice,
useGroupScroll,
} from "./shared";
import { STALE, qk } from "./query-keys";

type Ledger = ApiResponse<typeof api, "getLedger">;
type Quote = Ledger["quotes"][number];

type UsStock = ApiResponse<typeof api, "getUsWatchlist">["stocks"][number];
type SignalStock = ApiResponse<typeof api, "getSignalLights">["stocks"][number];
type SignalHistoryStock =
  ApiResponse<typeof api, "getSignalLightHistory">["stocks"][number];

const SIGNAL_LIGHT_LABEL: Record<SignalStock["light"], string> = {
  buy: "買進",
  watch: "觀望",
  avoid: "避開",
  bottom_watch: "抄底觀察",
  insufficient: "資料不足",
};

/** Rule-version label of a stored/computed light (v1/v2 不混算）. */
function signalRuleLabel(
  ruleVersion: string | null | undefined,
  candidateKey: string | null | undefined,
): string {
  if (ruleVersion !== "v2") return "v1";
  const name =
    candidateKey === "v2a"
      ? "候選 A"
      : candidateKey === "v2b"
        ? "候選 B"
        : candidateKey === "v2c"
          ? "候選 C"
          : "";
  return name ? `v2・${name}` : "v2";
}

function signalTagClass(light: SignalStock["light"]): string {
  if (light === "buy") return "tag good";
  if (light === "avoid") return "tag bad";
  if (light === "watch") return "tag mid";
  return "tag";
}

/** The 燈號 cell: the light itself (a toggle button) with its basis
 *  date beside it on the same row, side by side and centre-aligned
 *  （美東日期 for the US block; the Taiwan trading day for the TW
 *  block, Phase 3; laid out in a row 2026-12-11 per user request —
 *  the date used to sit underneath the pill). 資料不足 renders as
 *  plain text — there is nothing to expand. */
function SignalLightCell({
  entry,
  loading,
  expanded,
  onToggle,
  market = "us",
}: {
  entry?: SignalStock | null;
  loading?: boolean;
  expanded: boolean;
  onToggle: () => void;
  market?: "us" | "tw";
}) {
  if (!entry) {
    return (
      <span style={{ fontSize: 12.5, color: "var(--dim)" }}>
        {loading ? "計算中…" : "—"}
      </span>
    );
  }
  if (entry.light === "insufficient") {
    return (
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          fontSize: 12.5,
          color: "var(--dim)",
          whiteSpace: "nowrap",
        }}
      >
        資料不足
        {entry.date ? (
          <span style={{ fontSize: 10 }}>
            基準日 {fmtMd(entry.date)}
          </span>
        ) : null}
      </span>
    );
  }
  return (
    <span style={{ display: "inline-flex", flexDirection: "row", gap: 6, alignItems: "center" }}>
      <button
        type="button"
        className={`${signalTagClass(entry.light)} wl-light-btn`}
        style={{ cursor: "pointer", fontFamily: "inherit" }}
        aria-expanded={expanded}
        aria-label={`${entry.symbol} 燈號${SIGNAL_LIGHT_LABEL[entry.light]}，${expanded ? "收合" : "展開"}條件明細`}
        onClick={onToggle}
      >
        {SIGNAL_LIGHT_LABEL[entry.light]} {expanded ? "▴" : "▾"}
      </button>
      {entry.date ? (
        <span style={{ fontSize: 10, color: "var(--dim)", whiteSpace: "nowrap" }}>
          基準日 {fmtMd(entry.date)}
          {market === "us" ? "（美東）" : ""}
        </span>
      ) : null}
    </span>
  );
}

/** Stored 燈號 history for one stock (added 2026-12-13): the daily
 *  lights the writers archived in signal_lights, oldest first,
 *  with flip events between consecutive stored sessions and any
 *  coverage dates where this stock has no stored row (named, not
 *  hidden). Read-only — getSignalLightHistory never recomputes. */
function SignalLightHistoryBlock({
  history,
  missingDates,
  loading,
}: {
  history?: SignalHistoryStock | null;
  missingDates?: string[];
  loading?: boolean;
}) {
  const entries = history?.entries ?? [];
  const flips = history?.flips ?? [];
  return (
    <div
      style={{
        marginTop: 10,
        paddingTop: 8,
        borderTop: "1px solid var(--border)",
      }}
    >
      <div style={{ fontWeight: 700 }}>
        燈號歷史（已存紀錄）
        {history?.latestLight ? (
          <span style={{ fontWeight: 400, color: "var(--dim)" }}>
            ：目前「{SIGNAL_LIGHT_LABEL[history.latestLight]}」（
            {signalRuleLabel(
              history.latestRuleVersion,
              history.latestCandidateKey,
            )}
            ）已持續 {history.runDays} 個已存交易日（最新基準日{" "}
            {history.latestDate ?? "—"}），期間翻燈 {flips.length}{" "}
            次；逐日標規則版本，v1／v2 不混算、持續天數不跨版本。
          </span>
        ) : null}
      </div>
      {loading && entries.length === 0 ? (
        <p style={{ margin: "2px 0 0", color: "var(--dim)", fontSize: 12.5 }}>
          歷史讀取中…
        </p>
      ) : entries.length === 0 ? (
        <p style={{ margin: "2px 0 0", color: "var(--dim)", fontSize: 12.5 }}>
          尚無已存歷史——燈號自每日收盤後逐日累積，存了才看得到，不回推造數。
        </p>
      ) : (
        <>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 6,
              marginTop: 6,
            }}
            aria-label="逐日已存燈號"
          >
            {entries.map((e) => (
              <span
                key={e.date}
                className={signalTagClass(e.light)}
                title={`${e.date} ${SIGNAL_LIGHT_LABEL[e.light]}・規則 ${signalRuleLabel(e.ruleVersion, e.candidateKey)}${e.close != null ? `・收盤 ${e.close}` : ""}`}
                style={{ fontSize: 11 }}
              >
                {fmtMd(e.date)}{" "}
                {SIGNAL_LIGHT_LABEL[e.light]}
                <span style={{ opacity: 0.75 }}>
                  {" "}
                  {signalRuleLabel(e.ruleVersion, e.candidateKey)}
                </span>
              </span>
            ))}
          </div>
          <p style={{ margin: "6px 0 0", fontSize: 12.5 }}>
            {flips.length === 0
              ? "已存期間內未翻燈。"
              : `翻燈：${flips
                  .map(
                    (f) =>
                      `${fmtMd(f.date)} ${SIGNAL_LIGHT_LABEL[f.from]}→${SIGNAL_LIGHT_LABEL[f.to]}${f.versionChanged ? `（規則 ${f.fromRuleVersion}→${f.toRuleVersion} 切換）` : ""}`,
                  )
                  .join("；")}。`}
          </p>
        </>
      )}
      {missingDates && missingDates.length > 0 ? (
        <p
          style={{
            margin: "4px 0 0",
            color: "var(--warn-text)",
            fontSize: 12.5,
          }}
        >
          缺存：{missingDates.join("、")}
          （該日無已存燈號，歷史只列已存紀錄、不補造；翻燈以相鄰已存紀錄判定）
        </p>
      ) : null}
    </div>
  );
}


/** One-line stored-history coverage summary under a watchlist
 *  card's subtitle: how many daily lights are archived and which
 *  dates are still partial (missing symbols named in each stock's
 *  expanded detail). Renders nothing until history loads. */
function SignalCoverageLine({
  data,
}: {
  data?: ApiResponse<typeof api, "getSignalLightHistory">;
}) {
  if (!data || data.totalRows === 0) return null;
  const partial = data.coverage.filter((c) => c.missing.length > 0);
  return (
    <p className="sub" style={{ marginTop: -4 }} role="status">
      燈號歷史已存 {data.totalRows} 筆（{data.firstDate ?? "—"} ～{" "}
      {data.lastDate ?? "—"}，共 {data.poolTotal} 檔）；
      {partial.length === 0
        ? "各已存日期皆齊全。"
        : `缺口：${partial
            .map((c) => `${c.date} 缺 ${c.missing.length} 檔`)
            .join("、")}（缺哪幾檔見各檔燈號展開明細，不補造）。`}
      點燈號看逐日歷史與翻燈。
      {data.ruleState.decided
        ? data.ruleState.ruleVersion === "v2"
          ? data.ruleState.pending
            ? `日常燈號已判定採用 v2，自 ${data.ruleState.effectiveFrom} 起生效。`
            : `日常燈號目前為${data.ruleState.activeLabel}。`
          : "日常燈號維持規則 v1。"
        : ""}
    </p>
  );
}

/** 燈號 query status line (added 2026-12-13, 燈號資料出不來修復）:
 *  a failed live-lights query used to render as a silent "—" in
 *  every cell. Now the failure (or the server's stored-light
 *  fallback notice) is stated under the coverage line with a
 *  retry button; the 15-minute refetch also keeps trying. */
function SignalStatusLine({
  marketLabel,
  data,
  isError,
  isFetching,
  onRetry,
}: {
  marketLabel: string;
  data?: ApiResponse<typeof api, "getTwSignalLights">;
  isError: boolean;
  isFetching: boolean;
  onRetry: () => void;
}) {
  const notice =
    isError && !data
      ? `${marketLabel}燈號暫時無法取得（即時日線查詢失敗）；已存燈號歷史見上方覆蓋摘要。`
      : data && !data.ok
        ? data.message
        : data && data.message.includes("暫時無法取得")
          ? data.message
          : null;
  if (!notice) return null;
  return (
    <p className="sub" style={{ marginTop: -4 }} role="status">
      {notice}{" "}
      <button
        type="button"
        className="refresh-btn"
        aria-label={`重新取得${marketLabel}燈號`}
        disabled={isFetching}
        onClick={onRetry}
      >
        {isFetching ? "取得中…" : "重試"}
      </button>
    </p>
  );
}

/** Expanded 燈號 detail: the indicator snapshot plus every
 *  condition group's pass/fail, in evaluation order. */
function SignalLightDetail({
  entry,
  market = "us",
  history,
  missingDates,
  historyLoading,
}: {
  entry: SignalStock;
  market?: "us" | "tw";
  history?: SignalHistoryStock | null;
  missingDates?: string[];
  historyLoading?: boolean;
}) {
  const ind = entry.indicators;
  return (
    <div style={{ textAlign: "left", fontSize: 13, lineHeight: 1.7 }}>
      <p style={{ margin: "0 0 6px" }}>
        規則版本：
        <b>{signalRuleLabel(entry.ruleVersion, entry.candidateKey)}</b>
        {entry.ruleVersion === "v2"
          ? "（避開另加跌勢延續確認；抄底觀察仍是觀察旗標）"
          : "（v2 候選未採用或尚未生效時維持 v1）"}
      </p>
      {ind ? (
        <p style={{ margin: "0 0 6px" }}>
          指標快照（基準日 {entry.date ?? "—"}
          {market === "us" ? "・美東" : ""}）：收盤 {ind.close.toFixed(2)}／
          MA20 {ind.ma20.toFixed(2)}／MA60 {ind.ma60.toFixed(2)}／
          MA20 5 日斜率 {ind.ma20Slope5 >= 0 ? "+" : ""}{ind.ma20Slope5.toFixed(1)}%／
          RSI {ind.rsi.toFixed(1)}／DIF {ind.dif.toFixed(2)}／DEA {ind.dea.toFixed(2)}／
          %b {ind.pctB.toFixed(2)}／K {ind.k.toFixed(1)}／D {ind.d.toFixed(1)}／
          20 日報酬 {ind.ret20 >= 0 ? "+" : ""}{ind.ret20.toFixed(1)}%／
          60 日高點回落 {ind.dd60.toFixed(1)}%
          {ind.ret5 != null && ind.prior20LowClose != null ? (
            <>
              ／近 5 日報酬 {ind.ret5 >= 0 ? "+" : ""}
              {ind.ret5.toFixed(1)}%／前 20 日收盤低點{" "}
              {ind.prior20LowClose.toFixed(2)}
              {ind.isNew20Low ? "（收盤已跌破）" : ""}
            </>
          ) : null}
        </p>
      ) : null}
      {entry.groups.map((g) => (
        <div key={g.light} style={{ marginBottom: 8 }}>
          <div style={{ fontWeight: 700 }}>
            {g.label}：{g.matched ? "符合" : "不符合"}
            {g.light === "bottom_watch" ? (
              <span style={{ fontWeight: 400, color: "var(--warn-text)" }}>
                （觀察旗標，不是買進訊號）
              </span>
            ) : null}
          </div>
          <div style={{ color: "var(--dim)", fontSize: 12.5 }}>{g.rule}</div>
          {g.conditions.length > 0 ? (
            <ul style={{ margin: "2px 0 0", paddingLeft: 18 }}>
              {g.conditions.map((c) => (
                <li key={c.key}>
                  <span className={c.passed ? "down" : "up"} style={{ fontWeight: 700 }}>
                    {c.passed ? "✓ 成立" : "✗ 不成立"}
                  </span>{" "}
                  {c.label}
                  <span style={{ color: "var(--dim)" }}>（{c.detail}）</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ))}
      <SignalLightHistoryBlock
        history={history}
        missingDates={missingDates}
        loading={historyLoading}
      />
      <p style={{ margin: "8px 0 0", color: "var(--dim)", fontSize: 12.5 }}>
        判定順序：抄底觀察 → 避開 → 買進，先符合先贏，其餘為觀望。
        {market === "us"
          ? "燈號每天美股收盤後計算一次，當天不變"
          : "燈號每天台股收盤後計算一次（14:05 更新），當天不變"}
        ；此為趨勢狀態描述，不是買賣建議。
      </p>
    </div>
  );
}

type AnnoTagItem = {
  label: string;
  group: "pattern" | "divergence" | "volume" | "volatility" | "sr";
  date: string;
};

/** Fixed display order of the 標注 groups (user request
 *  2026-12-11): 型態 → 背離 → 量價異常 → 波動提醒 → 支撐壓力. */
const ANNO_GROUP_ORDER: Array<{
  key: AnnoTagItem["group"];
  label: string;
}> = [
  { key: "pattern", label: "型態" },
  { key: "divergence", label: "背離" },
  { key: "volume", label: "量價異常" },
  { key: "volatility", label: "波動提醒" },
  { key: "sr", label: "支撐壓力" },
];

/** Nearest 支撐／壓力 prices, shown inline to the right of the
 *  current price on the same line (moved out of the 標注
 *  支撐壓力 group 2026-12-11 per user request — no separate
 *  line, not part of the annotation grouping). Clicking toggles
 *  that stock's 深入區 below the summary, where the same levels
 *  are drawn on the K 線圖. Renders nothing when the scan has no
 *  levels. */
function SrLevelsInline({
  support,
  resistance,
  code,
  name,
  selected,
  onGoDetail,
}: {
  support: number | null;
  resistance: number | null;
  code: string;
  name: string;
  selected?: boolean;
  onGoDetail: (code: string) => void;
}) {
  if (support == null && resistance == null) return null;
  return (
    <button
      type="button"
      className="anno-levels"
      aria-label={`${code} ${name}・支撐 ${support != null ? fmtPrice(support) : "無"}・壓力 ${resistance != null ? fmtPrice(resistance) : "無"}・${selected ? "收起深入區" : "在下方深入區看 K 線圖標注"}`}
      onClick={() => onGoDetail(code)}
    >
      {support != null ? `支撐 ${fmtPrice(support)}` : ""}
      {support != null && resistance != null ? "・" : ""}
      {resistance != null ? `壓力 ${fmtPrice(resistance)}` : ""}
    </button>
  );
}

/** The 標注 cell (added 2026-12-11, next to the 燈號 column):
 *  this stock's current facts from the two daily scans — 型態／
 *  背離／量價異常 tags from getPatternScan, 波動提醒 tags and
 *  跌破支撐／突破壓力 tags from getSrVolScan. Tags are grouped
 *  by category in the fixed order above, one labelled line per
 *  group (grouped 2026-12-11 per user request — not all mixed
 *  together). The nearest 支撐／壓力 prices are NOT here: they
 *  sit to the right of the current price (SrLevelsInline).
 *  Every tag is a button toggling that stock's 深入區 below the
 *  summary, where the stock's K 線圖 draws the same facts as
 *  chart annotations. Facts only — no buy/sell advice, no new
 *  judgment. */
function AnnoTagsCell({
  items,
  loading,
  code,
  name,
  selected,
  onGoDetail,
}: {
  items: AnnoTagItem[];
  loading: boolean;
  code: string;
  name: string;
  selected?: boolean;
  onGoDetail: (code: string) => void;
}) {
  if (items.length === 0) {
    return (
      <span className="anno-empty">{loading ? "掃描中…" : "—"}</span>
    );
  }
  const tagCls = (g: AnnoTagItem["group"]) =>
    g === "divergence"
      ? "tag mid"
      : g === "volatility" || g === "sr"
        ? "tag ok"
        : "tag";
  return (
    <span className="anno-cell">
      {ANNO_GROUP_ORDER.map(({ key, label }) => {
        const gItems = items.filter((it) => it.group === key);
        if (gItems.length === 0) return null;
        return (
          <span key={key} className="anno-group">
            <span className="anno-glabel" aria-hidden="true">
              {label}
            </span>
            <span className="anno-tags">
              {gItems.map((it) => (
                <button
                  key={`${it.group}-${it.label}-${it.date}`}
                  type="button"
                  className={tagCls(it.group)}
                  style={{ cursor: "pointer", fontFamily: "inherit" }}
                  aria-label={`${code} ${name}・${label}・${it.label}（${fmtMd(it.date)}）・${selected ? "收起深入區" : "在下方深入區看 K 線圖標注"}`}
                  onClick={() => onGoDetail(code)}
                >
                  {it.label}
                </button>
              ))}
            </span>
          </span>
        );
      })}
    </span>
  );
}

// ---------------------------------------------------------------------------
// 觀察名單 page — the watchlist (16 real holdings + the picks)
// ---------------------------------------------------------------------------

// 觀察名單 page functional groups (2026-12-12, same treatment as
// the Today / 持股 pages): the summary blocks below the resident
// quote bar are split into two groups behind a sticky button bar
// so the page no longer grows block after block. One group shows
// at a time (default: the first, 台股摘要）; the 深入區 below the
// summary is NOT part of either group — switching groups never
// closes or reopens it. Grouping is presentation only — every
// block keeps its content, numbers and data source, and each
// group's queries only run once that group is opened (same
// actions, same query keys / cache).
//   台股摘要：台股觀察名單摘要表＋型態／支撐壓力定義說明（摺疊，
//             收在台股組底部）
//   美股摘要：美股觀察摘要表（14 檔，沒有深入區）
const WATCHLIST_GROUPS = [
  { key: "tw", label: "台股摘要" },
  // 開盤法盤中清單 (2026-12-22, P0+P1): the same 33 Taiwan
  // names as an intraday opening-method list （法人/週轉/均量比/
  // 走勢/K棒/漲停 + 5分K判定）; its own query runs only while
  // this group is open (opening-list.tsx).
  { key: "opening", label: "開盤法" },
  { key: "us", label: "美股摘要" },
] as const;
export type WatchlistGroupKey = (typeof WATCHLIST_GROUPS)[number]["key"];

export function WatchlistPage({
  ledger,
  refreshing,
  quoteFetchedAt,
  nowMs,
  group,
  onSelectGroup,
  selectedCode,
  detailScrollNonce,
  onToggleDetail,
  onCloseDetail,
  detail,
}: {
  ledger: Ledger | undefined;
  refreshing: boolean;
  /** When the quote snapshots were last fetched (data-status). */
  quoteFetchedAt: string | null;
  /** Ticking clock from App, for the 上次更新 relative label. */
  nowMs: number;
  /** Selected summary group (see WATCHLIST_GROUPS). Owned by App
   *  so external jumps land on the right group: a designated
   *  Taiwan stock （搜尋／持股／排行） opens 台股摘要 with its 深入區
   *  expanded; the calendar's US event jump opens 美股摘要； opening
   *  from the nav resets to 台股摘要. */
  group: WatchlistGroupKey;
  onSelectGroup: (group: WatchlistGroupKey) => void;
  /** The Taiwan stock whose 深入區 is expanded below the summary,
   *  or null for summary-only. The page always opens null (App
   *  owns the state and never seeds it from focus_state); only a
   *  click here or an external jump carrying a stock sets it. */
  selectedCode: string | null;
  /** Bumped on every selection so re-selecting the already-open
   *  stock from elsewhere still scrolls to the 深入區. */
  detailScrollNonce: number;
  /** Row / tag / support-resistance click: select, or collapse
   *  when that stock is already selected. */
  onToggleDetail: (code: string) => void;
  onCloseDetail: () => void;
  /** The 深入區 cards (lazy FocusDetail from App), rendered only
   *  while a stock is selected — its data loads after selection,
   *  never on page open. */
  detail: ReactNode;
}) {
  const summaryRef = useRef<HTMLElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const scrollBehavior = (): ScrollBehavior =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "auto"
      : "smooth";
  // Summary ↔ 深入區 is a very long page on a phone (33 Taiwan
  // cards + 14 US cards): a smooth scroll over that distance
  // takes seconds, so long jumps land instantly and only short
  // ones glide.
  const scrollToEl = (el: HTMLElement | null) => {
    if (!el) return;
    const distance = Math.abs(el.getBoundingClientRect().top);
    el.scrollIntoView({
      behavior:
        distance > window.innerHeight * 2 ? "auto" : scrollBehavior(),
      block: "start",
    });
  };
  const groupBarRef = useRef<HTMLElement | null>(null);
  const alignToBar = useGroupScroll(groupBarRef);
  const selectGroup = (key: WatchlistGroupKey) => {
    onSelectGroup(key);
    // Same scroll handling as the Today / 持股 pages
    // (useGroupScroll). Switching groups never touches the
    // 深入區 selection below.
    alignToBar();
  };
  // 回到摘要 always lands on the Taiwan summary (where the
  // selected row lives): from the 美股摘要 group, switch back
  // first, then scroll once the Taiwan table has rendered (the
  // delayed re-aim covers its async rows settling, same as the
  // scroll-to-detail effect below).
  const backToSummary = () => {
    if (group !== "tw") {
      onSelectGroup("tw");
      const scroll = () => scrollToEl(summaryRef.current);
      window.requestAnimationFrame(scroll);
      window.setTimeout(scroll, 350);
      return;
    }
    scrollToEl(summaryRef.current);
  };
  const closeDetail = () => {
    onCloseDetail();
    backToSummary();
  };
  // Selecting a stock (here or via an external jump) reveals the
  // 深入區 below the summary and scrolls to it. The second,
  // delayed scroll re-targets after the summary's async rows
  // (標注 tags, US quotes) settle and shift the detail's position
  // on a first visit; on an already-loaded page it is a no-op
  // re-aim at the same spot.
  useEffect(() => {
    if (!selectedCode) return;
    const scroll = () => scrollToEl(detailRef.current);
    const raf = window.requestAnimationFrame(scroll);
    const timer = window.setTimeout(scroll, 350);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
    // scrollToEl is a stable local helper; the selection and
    // its nonce are the real triggers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCode, detailScrollNonce]);
  // Whole-row click toggles the detail; clicks on inner buttons
  // (name, 支撐壓力, 標注 tags, 燈號 toggle) keep their own
  // handlers and must not toggle a second time via bubbling.
  const rowClick =
    (code: string) =>
    (e: ReactMouseEvent<HTMLElement>) => {
      if ((e.target as HTMLElement).closest("button")) return;
      onToggleDetail(code);
    };
  const selectedName =
    WATCHLIST.find((w) => w.code === selectedCode)?.name ?? "";

  const quotesBySymbol = useMemo(() => {
    const map = new Map<string, Quote>();
    for (const q of ledger?.quotes ?? []) map.set(q.symbol, q);
    return map;
  }, [ledger]);

  // US watchlist quotes (display only): Yahoo Finance daily bars via
  // getUsWatchlist, USD. Kept on its own query — never merged into
  // the Taiwan quotes above. Refetches every 15 minutes while the
  // page is open, like the international-indices card.
  const usQuery = useQuery({
    queryKey: qk.usWatchlist(),
    queryFn: () => api.getUsWatchlist({}),
    // 美股摘要 group only: fetched when that group is first
    // opened, then reused from cache (same key as before).
    enabled: group === "us",
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const usBySymbol = useMemo(() => {
    const map = new Map<string, UsStock>();
    for (const s of usQuery.data?.stocks ?? []) map.set(s.symbol, s);
    return map;
  }, [usQuery.data]);

  // Per-stock weekly forecasts （方法6・週期望值 on each stock's own
  // closes) for the 下週預測 column. Same query key as the 持股
  // page, so the two pages share one fetch.
  const weeklyQ = useQuery({
    queryKey: qk.stockWeeklyExpectations(),
    queryFn: () => api.getStockWeeklyExpectations({}),
    // 台股摘要 group (the default): runs on open as before and
    // pauses while the 美股摘要 group shows.
    enabled: group === "tw",
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
    // Same convergence as the 持股 page's query (shared key): the
    // server scan fills in across calls, so refetch while any
    // window is still 資料不足, then stop.
    refetchInterval: (query) => {
      const d = query.state.data;
      const complete =
        d != null &&
        d.stocks.length > 0 &&
        d.stocks.every((s) =>
          s.windows.every((w) => w.expectedPct != null),
        );
      return complete ? false : 30_000;
    },
  });
  const weeklyBySymbol = useMemo(() => {
    const map = new Map<string, StockWeeklyForecast>();
    for (const s of weeklyQ.data?.stocks ?? []) map.set(s.symbol, s);
    return map;
  }, [weeklyQ.data]);

  // Same weekly forecasts for the 11 US names, from their own
  // Yahoo Finance daily closes (getUsWeeklyExpectations) — the
  // 美股觀察 table's 下週預測 column.
  const usWeeklyQ = useQuery({
    queryKey: qk.usWeeklyExpectations(),
    queryFn: () => api.getUsWeeklyExpectations({}),
    enabled: group === "us",
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const usWeeklyBySymbol = useMemo(() => {
    const map = new Map<string, StockWeeklyForecast>();
    for (const s of usWeeklyQ.data?.stocks ?? []) map.set(s.symbol, s);
    return map;
  }, [usWeeklyQ.data]);

  // Signal lights （燈號 Phase 1): the 燈號引擎's light for each US
  // ticker, computed server-side from completed US sessions only.
  // Its own query, like the US quotes; the expanded symbol shows
  // the per-condition pass/fail detail.
  const signalQ = useQuery({
    queryKey: qk.signalLights(),
    queryFn: () => api.getSignalLights({}),
    enabled: group === "us",
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const signalBySymbol = useMemo(() => {
    const map = new Map<string, SignalStock>();
    for (const s of signalQ.data?.stocks ?? []) map.set(s.symbol, s);
    return map;
  }, [signalQ.data]);
  const [expandedLight, setExpandedLight] = useState<string | null>(null);

  // Stored 燈號 history (added 2026-12-13): read-only
  // getSignalLightHistory over signal_lights — per-stock daily
  // lights, flips and coverage gaps shown in the expanded detail.
  const usHistoryQ = useQuery({
    queryKey: qk.signalLightHistory("US"),
    queryFn: () => api.getSignalLightHistory({ market: "US" }),
    enabled: group === "us",
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
  });
  const usHistoryBySymbol = useMemo(() => {
    const map = new Map<string, SignalHistoryStock>();
    for (const s of usHistoryQ.data?.stocks ?? []) map.set(s.symbol, s);
    return map;
  }, [usHistoryQ.data]);
  const usMissingBySymbol = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const c of usHistoryQ.data?.coverage ?? []) {
      for (const sym of c.missing) {
        const arr = map.get(sym) ?? [];
        arr.push(c.date);
        map.set(sym, arr);
      }
    }
    for (const arr of map.values()) arr.sort();
    return map;
  }, [usHistoryQ.data]);

  // Taiwan signal lights （燈號 Phase 3): the same engine's light
  // for each watchlist stock, computed server-side from
  // completed Taiwan sessions only (getTwSignalLights). Its own
  // query and its own expansion state — the TW rows never share
  // entries with the US block above.
  const twSignalQ = useQuery({
    queryKey: qk.twSignalLights(),
    queryFn: () => api.getTwSignalLights({}),
    enabled: group === "tw",
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const twSignalBySymbol = useMemo(() => {
    const map = new Map<string, SignalStock>();
    for (const s of twSignalQ.data?.stocks ?? []) map.set(s.symbol, s);
    return map;
  }, [twSignalQ.data]);
  const [expandedTwLight, setExpandedTwLight] = useState<string | null>(null);

  // Taiwan stored 燈號 history — same read-only query, market TW.
  const twHistoryQ = useQuery({
    queryKey: qk.signalLightHistory("TW"),
    queryFn: () => api.getSignalLightHistory({ market: "TW" }),
    enabled: group === "tw",
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
  });
  const twHistoryBySymbol = useMemo(() => {
    const map = new Map<string, SignalHistoryStock>();
    for (const s of twHistoryQ.data?.stocks ?? []) map.set(s.symbol, s);
    return map;
  }, [twHistoryQ.data]);
  const twMissingBySymbol = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const c of twHistoryQ.data?.coverage ?? []) {
      for (const sym of c.missing) {
        const arr = map.get(sym) ?? [];
        arr.push(c.date);
        map.set(sym, arr);
      }
    }
    for (const arr of map.values()) arr.sort();
    return map;
  }, [twHistoryQ.data]);

  // 標注 (added 2026-12-11): per-stock tags from the same two
  // daily scans — identical query keys, so React Query shares
  // one fetch with the definitions disclosures at the bottom of
  // this card (and with the 深入區's chart annotations below,
  // which read the same facts). Neither scan has a list section
  // of its own anymore (型態與背離 removed 2026-12-11; 支撐壓力
  // 與波動提醒's per-item list and per-stock levels table
  // removed 2026-12-11): this column and the focus chart are
  // their only surfaces.
  const patternScanQ = useQuery({
    queryKey: qk.patternScan(),
    queryFn: () => api.getPatternScan({}),
    enabled: group === "tw",
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const srVolScanQ = useQuery({
    queryKey: qk.srVolScan(),
    queryFn: () => api.getSrVolScan({}),
    enabled: group === "tw",
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const annoBySymbol = useMemo(() => {
    const map = new Map<string, AnnoTagItem[]>();
    const push = (symbol: string, item: AnnoTagItem) => {
      const arr = map.get(symbol) ?? [];
      arr.push(item);
      map.set(symbol, arr);
    };
    for (const s of patternScanQ.data?.signals ?? []) {
      push(s.symbol, {
        label: PATTERN_KIND_INFO[s.kind]?.label ?? s.kind,
        group:
          s.category === "divergence"
            ? "divergence"
            : s.category === "volume"
              ? "volume"
              : "pattern",
        date: s.date,
      });
    }
    for (const s of srVolScanQ.data?.signals ?? []) {
      push(s.symbol, {
        label: SR_VOL_KIND_LABEL[s.kind] ?? s.kind,
        group: s.category === "sr" ? "sr" : "volatility",
        date: s.date,
      });
    }
    return map;
  }, [patternScanQ.data, srVolScanQ.data]);
  const srLevelsBySymbol = useMemo(() => {
    const map = new Map<
      string,
      { support: number | null; resistance: number | null }
    >();
    for (const s of srVolScanQ.data?.stocks ?? []) {
      map.set(s.symbol, {
        support: s.support?.price ?? null,
        resistance: s.resistance?.price ?? null,
      });
    }
    return map;
  }, [srVolScanQ.data]);
  const annoLoading =
    (patternScanQ.isLoading && patternScanQ.data == null) ||
    (srVolScanQ.isLoading && srVolScanQ.data == null);

  const idx = ledger?.indexQuote ?? null;
  const live = idx != null;
  const indexTradeDate = idx?.tradeDate ?? "";

  // One row per watchlist stock: live price /
  // change from the same MIS quotes the rest of the site uses; a
  // missing quote shows — with the row kept (never a frozen snapshot
  // value). isHeld marks the 16 real holdings (either broker
  // account); the other 16 are 觀察 only, exactly as the 深入區
  // labels them.
  const held = useHeldCodes();
  const rows = WATCHLIST.map((w) => {
    const q = quotesBySymbol.get(w.code);
    const snap = SNAPSHOT_HOLDINGS.find((h) => h.code === w.code);
    return {
      code: w.code,
      name: w.name,
      cat: snap?.cat ?? w.cat ?? "個股",
      price: q?.latest ?? null,
      chg: q?.changePct ?? null,
      priceNote:
        q?.latest != null &&
        q.tradeDate !== "" &&
        indexTradeDate !== "" &&
        q.tradeDate < indexTradeDate
          ? `${fmtMd(q.tradeDate)} ${q.tradeTime.slice(0, 5)}・上一筆`
          : null,
      isHeld: held.has(w.code),
    };
  });

  // Same sorting control as the 持股 tables: default watchlist
  // order, or by daily change high→low / low→high.
  const [sort, setSort] = useState<"default" | "desc" | "asc">("default");
  const visible =
    sort === "default"
      ? rows
      : rows
          .slice()
          .sort((a, b) =>
            sort === "desc"
              ? (b.chg ?? -Infinity) - (a.chg ?? -Infinity)
              : (a.chg ?? Infinity) - (b.chg ?? Infinity),
          );

  // US rows: the 14 names always render (a missing quote shows —
  // with the row kept, same rule as the Taiwan table); the page's
  // 漲跌幅 sort applies to this block too.
  const usRows = US_WATCHLIST.map((w) => {
    const q = usBySymbol.get(w.code);
    return {
      code: w.code,
      name: w.name,
      cat: w.cat,
      price: q?.close ?? null,
      chg: q?.changePct ?? null,
      date: q?.date ?? "",
      statusLabel: q ? INTL_STATUS_LABEL[q.status] : null,
    };
  });
  const usVisible =
    sort === "default"
      ? usRows
      : usRows
          .slice()
          .sort((a, b) =>
            sort === "desc"
              ? (b.chg ?? -Infinity) - (a.chg ?? -Infinity)
              : (a.chg ?? Infinity) - (b.chg ?? Infinity),
          );
  const usLoading = usQuery.isLoading && usQuery.data == null;
  // Quote-query failure is its own state, distinct from a
  // successful-but-empty result: the action reports a Yahoo
  // outage as ok=false with an empty list (never throws), and a
  // transport failure lands in isError — either way the block
  // shows an error notice with a retry button instead of the
  // empty-state copy. Same split as SignalStatusLine above.
  const usError =
    !usLoading &&
    (usQuery.isError || (usQuery.data != null && !usQuery.data.ok));
  const usMissing =
    !usLoading && !usError && (usQuery.data?.stocks.length ?? 0) === 0;

  return (
    <div className="wrap">
      <div
        aria-busy={refreshing}
        style={
          refreshing
            ? { opacity: 0.72, transition: "opacity .2s" }
            : { transition: "opacity .2s" }
        }
      >
        <QuoteBar quoteFetchedAt={quoteFetchedAt} nowMs={nowMs} health={ledger?.quoteHealth ?? null} />
        {/* Functional group switcher: sticky under the top bar so
            it stays reachable while scrolling; horizontally
            scrollable on phones. The quote bar above it and the
            深入區 below the summary never switch. */}
        <GroupBar
          groups={WATCHLIST_GROUPS}
          value={group}
          onSelect={selectGroup}
          ariaLabel="觀察名單分類"
          className="watchlist-groupbar"
          barRef={groupBarRef}
        />
        {/* The 漲跌幅 sort applies to both summary groups, so it
            sits resident under the group bar instead of inside
            the Taiwan card's head. */}
        {group !== "opening" && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
            marginBottom: 12,
          }}
        >
          <div
            className="seg segwrap compact wl-sort"
            role="group"
            aria-label="觀察名單排序"
            style={{ marginBottom: 0 }}
          >
            <button
              type="button"
              className={sort === "default" ? "on" : ""}
              aria-pressed={sort === "default"}
              onClick={() => setSort("default")}
            >
              預設順序
            </button>
            <button
              type="button"
              className={sort === "desc" ? "on" : ""}
              aria-pressed={sort === "desc"}
              onClick={() => setSort("desc")}
            >
              漲跌幅 高→低
            </button>
            <button
              type="button"
              className={sort === "asc" ? "on" : ""}
              aria-pressed={sort === "asc"}
              onClick={() => setSort("asc")}
            >
              漲跌幅 低→高
            </button>
          </div>
          <span className="sub" style={{ margin: 0 }}>
            美股觀察跟隨同一排序
          </span>
        </div>
        )}
        {group === "opening" && (
          <OpeningListSection onToggleDetail={onToggleDetail} />
        )}
        {group === "tw" && (
        <section
          className="card wl-section"
          id="watchlist-summary"
          ref={summaryRef}
          aria-label="觀察名單"
        >
          <div className="wl-head">
          <h2>
            觀察名單{" "}
            <span className="mode-badge real">{WATCHLIST.length} 檔觀察股</span>
            <InfoTip text={`${WATCHLIST.length} 檔觀察股：${SNAPSHOT_HOLDINGS.length} 檔持有（帳號一＋帳號二兩帳戶，明細見持股頁）加上 ${WATCHLIST.length - SNAPSHOT_HOLDINGS.length} 檔自選觀察股（${WATCHLIST.filter((w) => !SNAPSHOT_HOLDINGS.some((h) => h.code === w.code)).map((w) => w.name).join("、")}，未持有真實部位）。觀察名單主要用於看行情與研究；口訣模擬帳戶的自選股池子即為觀察名單（16 檔核心以外任選最多 10 檔，含 ETF；名單增減時池子跟著變），其餘模擬交易的可交易範圍維持原 21 檔。最新價與漲跌幅為證交所 MIS 即時行情優先、抓不到或過期時切 Yahoo Finance 備援（來源、報價時間與過期狀態見頁首報價列），隨行情更新；點任一檔（整列、標籤或支撐壓力價位）在本頁下方展開該檔深入區深度追蹤，再點一次收起；開啟本頁只顯示摘要、不自動展開，全站搜尋、持股與市場頁帶著指定標的跳轉過來則直接展開該檔深入區。下週預測欄是方法6・週期望值套用到個股：各股用自己的收盤價組成週線，過去 3 個月／6 個月的平均週漲幅為下週期望值，±0.3% 判偏漲／偏跌／持平，不鎖定；結果存入資料庫快照，最新交易日與窗口參數沒變時直接用存好的、不重算，收盤後由背景批次算好；樣本不足的窗口顯示「資料不足」。燈號欄與美股同一套燈號引擎（規則版本見每檔燈號明細，v1 或驗證勝出的 v2 候選）（日線來源：上市標的證交所 STOCK_DAY 官方日線，上櫃標的 Yahoo Finance）：每天台股收盤後計算一次（14:05 更新），當天不變，基準日為台股交易日；點燈號可展開逐條條件與已存燈號歷史（逐日燈號、翻燈、缺存日期）。抄底觀察是觀察旗標，不是買進訊號。標注欄是同一批每日掃描（型態與背離、支撐壓力與波動提醒）在該檔的目前結果：型態／背離／波動小標籤，點任一標籤展開下方深入區，在該檔 K 線圖上看同樣的標注畫在圖上；最近支撐、壓力價位列在最新價右邊同一行，同樣可點展開深入區；只標示事實，不提供買賣建議。`} />
          </h2>
          </div>
          <p className="sub wl-sub">
            {SNAPSHOT_HOLDINGS.length} 檔持有＋
            {WATCHLIST.length - SNAPSHOT_HOLDINGS.length}{" "}
            檔自選觀察股・最新價與漲跌幅隨即時行情更新・點台股列在下方展開深入區（再點一次收起），美股只有摘要；下週預測、燈號、標注的算法說明見標題旁 ⓘ。
          </p>
          <SignalCoverageLine data={twHistoryQ.data} />
          <SignalStatusLine
            marketLabel="台股"
            data={twSignalQ.data}
            isError={twSignalQ.isError}
            isFetching={twSignalQ.isFetching}
            onRetry={() => void twSignalQ.refetch()}
          />
          <div className="mkt-scroll">
          <table className="hold wl-table">
            <thead className="band-real">
              <tr>
                <th>代號／名稱</th>
                <th className="r">{live ? "最新價" : "收盤價"}</th>
                <th className="r">漲跌幅</th>
                <th className="r">下週預測（週期望值）</th>
                <th className="r">燈號</th>
                <th className="r wl-anno-h">標注</th>
                <th className="r">狀態</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => {
                const sig = twSignalBySymbol.get(r.code);
                const expanded = expandedTwLight === r.code;
                const selected = selectedCode === r.code;
                return (
                <Fragment key={r.code}>
                <tr
                  className={`wl-clickable${selected ? " wl-selected" : ""}`}
                  onClick={rowClick(r.code)}
                >
                  <td className="wl-stock-cell">
                    <button
                      type="button"
                      className="stock-link wl-stock"
                      aria-pressed={selected}
                      aria-label={`${r.code} ${r.name}・${selected ? "收起深入區" : "在下方展開深入區"}`}
                      onClick={() => onToggleDetail(r.code)}
                    >
                      <span className="num wl-stock-code">{r.code}</span>
                      <span className="wl-stock-name">{r.name}</span>
                      <span className="wl-cat wl-stock-cat">{r.cat}</span>
                    </button>
                    {selected ? (
                      <span className="tag ok wl-selected-tag">深入區</span>
                    ) : null}
                  </td>
                  <td className="r num wl-price">
                    <span className="wl-price-line">
                      <span>{r.price != null ? fmtPrice(r.price) : "—"}</span>
                      <SrLevelsInline
                        support={srLevelsBySymbol.get(r.code)?.support ?? null}
                        resistance={srLevelsBySymbol.get(r.code)?.resistance ?? null}
                        code={r.code}
                        name={r.name}
                        selected={selected}
                        onGoDetail={onToggleDetail}
                      />
                    </span>
                    {r.priceNote ? (
                      <span
                        style={{
                          display: "block",
                          fontSize: 10.5,
                          fontWeight: 400,
                        }}
                      >
                        {r.priceNote}
                      </span>
                    ) : null}
                  </td>
                  <td className={`r num wl-chg ${chgCls(r.chg)}`}>
                    {arrow(r.chg)}
                    {fmtPct(r.chg ?? null)}
                  </td>
                  <td className="r">
                    <WeeklyForecastCell
                      entry={weeklyBySymbol.get(r.code)}
                      loading={weeklyQ.isLoading}
                      small
                    />
                  </td>
                  <td className="r">
                    <SignalLightCell
                      entry={sig}
                      loading={twSignalQ.isLoading}
                      expanded={expanded}
                      market="tw"
                      onToggle={() =>
                        setExpandedTwLight(expanded ? null : r.code)
                      }
                    />
                  </td>
                  <td className="r wl-anno-c">
                    <AnnoTagsCell
                      items={annoBySymbol.get(r.code) ?? []}
                      loading={annoLoading}
                      code={r.code}
                      name={r.name}
                      selected={selected}
                      onGoDetail={onToggleDetail}
                    />
                  </td>
                  <td className="r">
                    {r.isHeld ? (
                      <span className="tag ok">持有</span>
                    ) : (
                      <span className="tag mid">觀察</span>
                    )}
                  </td>
                </tr>
                {expanded && sig && sig.light !== "insufficient" ? (
                  <tr className="wl-detail">
                    <td colSpan={7}>
                      <SignalLightDetail
                        entry={sig}
                        market="tw"
                        history={twHistoryBySymbol.get(r.code) ?? null}
                        missingDates={twMissingBySymbol.get(r.code) ?? []}
                        historyLoading={twHistoryQ.isLoading}
                      />
                    </td>
                  </tr>
                ) : null}
                </Fragment>
                );
              })}
            </tbody>
          </table>
          </div>
          {/* Phone width: the seven-column table (with the 下週預測
              column) cannot fit the card without crushing the name /
              漲跌幅 text mid-token, so each stock becomes a stacked
              card instead — same pattern as the 排行 page's market
              table (.mkt-cards). */}
          <div className="mkt-cards wl-cards">
            {visible.map((r) => {
              const sig = twSignalBySymbol.get(r.code);
              const expanded = expandedTwLight === r.code;
              const selected = selectedCode === r.code;
              return (
              <div
                className={`mkt-card wl-clickable${selected ? " wl-selected" : ""}`}
                key={r.code}
                onClick={rowClick(r.code)}
              >
                <div className="mkt-card-head">
                  <button
                    type="button"
                    className="mkt-card-name wl-stock"
                    aria-pressed={selected}
                    aria-label={`${r.code} ${r.name}・${selected ? "收起深入區" : "在下方展開深入區"}`}
                    onClick={() => onToggleDetail(r.code)}
                  >
                    <span className="num wl-stock-code">{r.code}</span>
                    <span className="wl-stock-name">{r.name}</span>
                    <span className="wl-cat wl-stock-cat">{r.cat}</span>
                  </button>
                  {selected ? (
                    <span className="tag ok">深入區</span>
                  ) : null}
                  {r.isHeld ? (
                    <span className="tag ok">持有</span>
                  ) : (
                    <span className="tag mid">觀察</span>
                  )}
                </div>
                <div className="mkt-card-main">
                  <span className="num mkt-card-price">
                    {r.price != null ? fmtPrice(r.price) : "—"}
                  </span>
                  <SrLevelsInline
                    support={srLevelsBySymbol.get(r.code)?.support ?? null}
                    resistance={srLevelsBySymbol.get(r.code)?.resistance ?? null}
                    code={r.code}
                    name={r.name}
                    selected={selected}
                    onGoDetail={onToggleDetail}
                  />
                  <span className={`num ${chgCls(r.chg)}`}>
                    {arrow(r.chg)}
                    {fmtPct(r.chg ?? null)}
                  </span>
                  {r.priceNote ? (
                    <span style={{ fontSize: 10.5, color: "var(--dim)" }}>
                      {r.priceNote}
                    </span>
                  ) : null}
                </div>
                <div className="mkt-card-sub">
                  <div>
                    <span className="mkt-lab">下週預測（週期望值）</span>
                    <WeeklyForecastCell
                      entry={weeklyBySymbol.get(r.code)}
                      loading={weeklyQ.isLoading}
                      small
                    />
                  </div>
                  <div>
                    <span className="mkt-lab">燈號</span>
                    <SignalLightCell
                      entry={sig}
                      loading={twSignalQ.isLoading}
                      expanded={expanded}
                      market="tw"
                      onToggle={() =>
                        setExpandedTwLight(expanded ? null : r.code)
                      }
                    />
                  </div>
                  <div className="wl-anno-wrap">
                    <AnnoTagsCell
                      items={annoBySymbol.get(r.code) ?? []}
                      loading={annoLoading}
                      code={r.code}
                      name={r.name}
                      selected={selected}
                      onGoDetail={onToggleDetail}
                    />
                  </div>
                </div>
                {expanded && sig && sig.light !== "insufficient" ? (
                  <SignalLightDetail
                        entry={sig}
                        market="tw"
                        history={twHistoryBySymbol.get(r.code) ?? null}
                        missingDates={twMissingBySymbol.get(r.code) ?? []}
                        historyLoading={twHistoryQ.isLoading}
                      />
                ) : null}
              </div>
              );
            })}
          </div>
          {/* 型態／背離／量價異常的 17 種定義說明 (added
              2026-12-11; collapsed 2026-12-11 per user request):
              the scan's per-item results live in each row's 標注
              column above (and on the 深入區 chart below), so the
              standalone list section that used to sit below this
              card is gone; only the definitions stay, folded into
              this disclosure at the bottom of the stock block. */}
          <PatternDefsDisclosure />
          {/* 支撐壓力與波動提醒的 7 種定義與門檻說明 (added
              2026-12-11; collapsed 2026-12-11 per user request):
              the scan's per-item results live in each row's
              標注 column above and each stock's nearest
              support / resistance sits to the right of its
              price on the same line (and in the 深入區), so the
              standalone list section + levels table that used
              to sit below this card are gone; only the
              definitions stay, folded into this disclosure at
              the bottom of the stock block. */}
          <SrVolDefsDisclosure />
        </section>
        )}

        {/* US watchlist (added 2026-12-08; BIIB / FTNT added
            2026-12-09; QQQ added 2026-12-14): 14 US-listed names — Yahoo Finance daily
            bars in USD, the same source as the international
            indices. Not part of the Taiwan watchlist: no 深入區
            click-through (US rows never expand a detail), no
            mantra / sim / strategy scope. The
            燈號 column (Phase 1, 2026-12-09) is the signal-light
            engine's per-stock light; the Taiwan table above has
            its own 燈號 column since Phase 3 (2026-12-10). */}
        {group === "us" && (
        <section className="card wl-section" id="us-watchlist" aria-label="美股觀察名單">
          <div className="wl-head">
          <h2>
            美股觀察{" "}
            <span className="mode-badge real">{US_WATCHLIST.length} 檔・美元計價</span>
            <InfoTip text="14 檔美股觀察股：NVIDIA 輝達、Alphabet（Google）、高通 Qualcomm、微軟 Microsoft、蘋果 Apple、亞馬遜 Amazon、Meta、特斯拉 Tesla、超微 AMD、博通 Broadcom、台積電 ADR（2026-12-08 加入），百健 Biogen、飛塔 Fortinet（2026-12-09 加入），以及 Invesco QQQ（Nasdaq-100 ETF，2026-12-14 加入）。報價來源 Yahoo Finance 日線（與國際指數同一來源），價格為美元；狀態依美東時間判斷（上一交易日收盤／盤中暫值／當日收盤）。下週預測欄與台股同一套方法6・週期望值：各股用自己的 Yahoo 日線收盤組成週線，過去 3 個月／6 個月的平均週漲幅為下週期望值，±0.3% 判偏漲／偏跌／持平，不鎖定；結果存入資料庫快照，美股最新交易日與窗口參數沒變時直接用存好的、不重算，每天早上由背景批次在美股收盤後算好；樣本不足的窗口顯示「資料不足」。燈號欄是燈號引擎（規則版本見每檔燈號明細，v1 或驗證勝出的 v2 候選；與台股共用同一套規則，只用日線 OHLCV 與 MA／RSI／MACD／布林帶／KD 指標）：每天美股收盤後計算一次、當天不變，基準日為美東日期；點燈號可展開逐條條件與已存燈號歷史（逐日燈號、翻燈、缺存日期）。抄底觀察是觀察旗標，不是買進訊號。僅供觀察，不進模擬交易與口訣組合，也沒有深入區（點美股列不展開）；台股觀察名單不變（口訣自選池即觀察名單扣除 16 檔核心，其餘模擬交易維持 21 檔）。頁面開啟時每 15 分鐘自動更新。" />
          </h2>
          </div>
          <p className="sub wl-sub">
            美股 {US_WATCHLIST.length} 檔・最新價為美元・資料日期與狀態依美東時間標示；下週預測、燈號的算法說明見標題旁 ⓘ。台股表的標注欄（型態／支撐壓力掃描）只涵蓋台股，美股不列。
          </p>
          <SignalCoverageLine data={usHistoryQ.data} />
          <SignalStatusLine
            marketLabel="美股"
            data={signalQ.data}
            isError={signalQ.isError}
            isFetching={signalQ.isFetching}
            onRetry={() => void signalQ.refetch()}
          />
          {usLoading ? (
            <p style={{ fontSize: 14 }}>美股報價載入中…</p>
          ) : (
            <>
            <div className="mkt-scroll">
            <table className="hold wl-table wl-table-us">
              <thead className="band-real">
                <tr>
                  <th>代號／名稱</th>
                  <th className="r">最新價（US$）</th>
                  <th className="r">漲跌幅</th>
                  <th className="r">下週預測（週期望值）</th>
                  <th className="r">燈號</th>
                  <th className="r">狀態</th>
                </tr>
              </thead>
              <tbody>
                {usVisible.map((r) => {
                  const sig = signalBySymbol.get(r.code);
                  const expanded = expandedLight === r.code;
                  return (
                  <Fragment key={r.code}>
                  <tr>
                    <td className="wl-stock-cell">
                      <span className="wl-stock">
                        <span className="num wl-stock-code">{r.code}</span>
                        <span className="wl-stock-name">{r.name}</span>
                        <span className="wl-cat wl-stock-cat">{r.cat}</span>
                      </span>
                    </td>
                    <td className="r num wl-price">
                      {r.price != null ? fmtPrice(r.price) : "—"}
                    </td>
                    <td className={`r num ${chgCls(r.chg)}`}>
                      {arrow(r.chg)}
                      {fmtPct(r.chg ?? null)}
                    </td>
                    <td className="r">
                      <WeeklyForecastCell
                        entry={usWeeklyBySymbol.get(r.code)}
                        loading={usWeeklyQ.isLoading}
                        small
                      />
                    </td>
                    <td className="r">
                      <SignalLightCell
                        entry={sig}
                        loading={signalQ.isLoading}
                        expanded={expanded}
                        onToggle={() =>
                          setExpandedLight(expanded ? null : r.code)
                        }
                      />
                    </td>
                    <td className="r">
                      {r.statusLabel ? (
                        <span className="tag mid">{r.statusLabel}</span>
                      ) : (
                        "—"
                      )}
                      {r.date ? (
                        <span
                          style={{
                            display: "block",
                            fontSize: 10.5,
                            fontWeight: 400,
                          }}
                        >
                          {fmtMd(r.date)}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                  {expanded && sig && sig.light !== "insufficient" ? (
                    <tr className="wl-detail">
                      <td colSpan={6}>
                        <SignalLightDetail
                        entry={sig}
                        history={usHistoryBySymbol.get(r.code) ?? null}
                        missingDates={usMissingBySymbol.get(r.code) ?? []}
                        historyLoading={usHistoryQ.isLoading}
                      />
                      </td>
                    </tr>
                  ) : null}
                  </Fragment>
                  );
                })}
              </tbody>
            </table>
            </div>
            {/* Phone width: stacked cards, same pattern as the
                Taiwan table above. */}
            <div className="mkt-cards wl-cards">
              {usVisible.map((r) => {
                const sig = signalBySymbol.get(r.code);
                const expanded = expandedLight === r.code;
                return (
                <div className="mkt-card" key={r.code}>
                  <div className="mkt-card-head">
                    <span className="wl-stock" style={{ flex: 1 }}>
                      <span className="num wl-stock-code">{r.code}</span>
                      <span className="wl-stock-name">{r.name}</span>
                      <span className="wl-cat wl-stock-cat">{r.cat}</span>
                    </span>
                    {r.statusLabel ? (
                      <span className="tag mid">{r.statusLabel}</span>
                    ) : null}
                  </div>
                  <div className="mkt-card-main">
                    <span className="num mkt-card-price">
                      {r.price != null ? fmtPrice(r.price) : "—"}
                    </span>
                    <span className={`num ${chgCls(r.chg)}`}>
                      {arrow(r.chg)}
                      {fmtPct(r.chg ?? null)}
                    </span>
                    {r.date ? (
                      <span style={{ fontSize: 10.5, color: "var(--dim)" }}>
                        資料日期 {fmtMd(r.date)}
                      </span>
                    ) : null}
                  </div>
                  <div className="mkt-card-sub">
                    <div>
                      <span className="mkt-lab">下週預測（週期望值）</span>
                      <WeeklyForecastCell
                        entry={usWeeklyBySymbol.get(r.code)}
                        loading={usWeeklyQ.isLoading}
                        small
                      />
                    </div>
                    <div>
                      <span className="mkt-lab">燈號</span>
                      <SignalLightCell
                        entry={sig}
                        loading={signalQ.isLoading}
                        expanded={expanded}
                        onToggle={() =>
                          setExpandedLight(expanded ? null : r.code)
                        }
                      />
                    </div>
                  </div>
                  {expanded && sig && sig.light !== "insufficient" ? (
                    <SignalLightDetail
                        entry={sig}
                        history={usHistoryBySymbol.get(r.code) ?? null}
                        missingDates={usMissingBySymbol.get(r.code) ?? []}
                        historyLoading={usHistoryQ.isLoading}
                      />
                  ) : null}
                </div>
                );
              })}
            </div>
            </>
          )}
          {usError ? (
            <p className="sub" style={{ marginTop: 8 }} role="alert">
              {(usQuery.data?.stocks.length ?? 0) > 0
                ? "美股報價更新失敗：以上顯示的是上次成功取得的報價，可能不是最新；稍後會自動再試。"
                : "美股報價暫時無法取得（Yahoo Finance 無回應或查詢失敗），稍後會自動再試。"}{" "}
              <button
                type="button"
                className="refresh-btn"
                aria-label="重新取得美股報價"
                disabled={usQuery.isFetching}
                onClick={() => void usQuery.refetch()}
              >
                {usQuery.isFetching ? "取得中…" : "重試"}
              </button>
            </p>
          ) : usMissing ? (
            <p className="sub" style={{ marginTop: 8 }}>
              目前沒有美股報價資料，稍後會自動再試。
            </p>
          ) : null}
        </section>
        )}
      </div>

      {/* 篩選加入的觀察股 (2026-12-13): candidates added from the
          排行頁選股篩選， with their 論點卡； renders nothing until
          the first candidate is added. */}
      <WatchlistAdditionsSection />

      {/* 深入區 (merged from the old 專注 page, 2026-12-12): below
          whichever summary group is showing (it belongs to
          neither group, so switching 台股摘要／美股摘要 never
          closes it), rendered only after a Taiwan stock is
          selected —
          opening the page shows the summary alone and loads no
          detail data. The header stays sticky while scrolling the
          detail so 回到摘要 / 收起 are always in reach; the lazy
          detail chunk suspends inside this zone only, never
          blanking the summary above. */}
      {selectedCode && (
        <div
          className="wl-detail-zone"
          id="watchlist-detail"
          ref={detailRef}
          aria-label={`${selectedCode} ${selectedName} 深入區`}
        >
          <div className="wl-detail-head">
            <button
              type="button"
              className="wl-detail-back"
              onClick={backToSummary}
            >
              ↑ 回到摘要
            </button>
            <span className="wl-detail-title">
              深入區・<span className="num">{selectedCode}</span>{" "}
              {selectedName}
            </span>
            <button
              type="button"
              className="refresh-btn"
              aria-label="收起深入區"
              onClick={closeDetail}
            >
              收起 ✕
            </button>
          </div>
          <Suspense
            fallback={
              <section className="card" aria-label="深入區載入中">
                <p style={{ fontSize: 14 }}>
                  深入區載入中…（{selectedCode} {selectedName}）
                </p>
              </section>
            }
          >
            {detail}
          </Suspense>
        </div>
      )}
    </div>
  );
}
