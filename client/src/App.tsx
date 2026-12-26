import { labels as methodNames } from "../../server/src/strategy-registry";
import { ACCOUNT_1_LABEL, ACCOUNT_1_SHORT, ACCOUNT_2_LABEL, ACCOUNT_2_SHORT } from "./account-labels";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
keepPreviousData,
useMutation,
useQuery,
useQueryClient,
} from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { publicDemo } from "./public-mode";
import { PublicHoldings, PublicSectors, PublicSimulation, usePublicSnapshot } from "./public-pages";
import {
PAGES,
WATCHLIST,
type PageKey,
} from "./data";
import {
GroupBar,
InfoTip,
IntlIndicesCard,
PageLink,
PreOpenEstimateCard,
ProbBar,
chgCls,
dirLabel,
fmtInt,
fmtMd,
fmtPct,
fmtPrice,
isTwMarketOpen,
quoteHealthLabel,
useFavorites
} from "./shared";
import {
HoldingsPage,
WatchlistPage,
type WatchlistGroupKey,
} from "./pages-personal";
import { CalendarPage } from "./pages";
import type { MarketGroupKey } from "./market";
import { LatestReportLink, ReportPage } from "./report";
import { AskCard } from "./ask";
import { MacroReleaseCard } from "./macro-release";
import { TechChart, type TechBar } from "./tech-chart";
// Heavy pages are lazy-loaded so the first paint only pays for the
// Today page; each chunk loads on first navigation to that page.
// The 深入區 detail chunk loads only after a stock is selected on
// the merged 觀察名單 page — opening that page shows the summary
// alone and pays nothing for the detail cards.
const FocusDetail = lazy(() =>
  import("./focus").then((m) => ({ default: m.FocusDetail })),
);
// 市場頁 (排行＋板塊合併，2026-12-16) and 成績頁 are lazy: neither
// chunk (boards/sectors content, pages-scores) rides the main
// bundle, so first paint only pays for 今日.
const MarketPage = lazy(() =>
  import("./market").then((m) => ({ default: m.MarketPage })),
);
const ScoresPage = lazy(() =>
  import("./pages-scores").then((m) => ({ default: m.ScoresPage })),
);
const BacktestPage = lazy(() =>
  import("./strategy").then((m) => ({ default: m.BacktestPage })),
);
const SimTradingPage = lazy(() =>
  import("./sim-trading").then((m) => ({ default: m.SimTradingPage })),
);
const DowSection = lazy(() =>
  import("./dow").then((m) => ({ default: m.DowSection })),
);
const AiPage = lazy(() =>
  import("./ai-page").then((m) => ({ default: m.AiPage })),
);
const WarRoomPage = lazy(() =>
  import("./war-room").then((m) => ({ default: m.WarRoomPage })),
);

type Ledger = ApiResponse<typeof api, "getLedger">;
type CalEvent = ApiResponse<typeof api, "getCalendar">["events"][number];

// "2026-12-01T06:10:05.000Z" -> "12/1 14:10"（Asia/Taipei) — the
// per-section last-updated labels in the Today page dateline.
function fmtFetchedAt(iso: string | null | undefined): string {
  if (!iso) return "待更新";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "待更新";
  const parts = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}

// Today's date in Asia/Taipei as YYYY-MM-DD — the yardstick for
// the prediction card's 今日已驗證 badge.
function taipeiTodayIso(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function weekdayLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  const names = ["日", "一", "二", "三", "四", "五", "六"];
  return `星期${names[d.getDay()] ?? ""}`;
}

// Next weekday (Mon–Fri) after an ISO date — the estimated target
// session of a preview computed from that day's close. Exchange
// holidays are not accounted for; the label says 預估.
function nextSessionLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  do {
    d.setDate(d.getDate() + 1);
  } while (d.getDay() === 0 || d.getDay() === 6);
  const names = ["日", "一", "二", "三", "四", "五", "六"];
  return `${d.getMonth() + 1}/${d.getDate()}（星期${names[d.getDay()] ?? ""}）`;
}

// Display-only cleanup for 法說會 details in the Today's 近期大事
// summary list: the stored detail is "地點：{venue}・{agenda}" where
// the venue carries a full street address in parentheses and the
// agenda is the same MOPS boilerplate sentence on every row. The
// summary keeps the venue (minus the parenthetical address) and the
// hosting broker when the boilerplate names one; the full text
// stays untouched on the 行事曆 page.
function slimEventDetail(e: CalEvent): string | null {
  const d = e.detail;
  if (!d) return d;
  if (e.kind !== "conference") return d;
  const parts = d.split("・");
  const first = parts[0] ?? "";
  const hasVenue = first.startsWith("地點：");
  const venue = hasVenue
    ? first
        .replace(/^地點：/, "")
        .replace(/[（(][^（）()]*[）)]/g, "")
        .trim()
    : "";
  const rest = (hasVenue ? parts.slice(1) : parts).join("・");
  const host = rest.match(/受邀參加由?(.+?)(?:所)?舉辦/)?.[1]
    ?.replace(/股份有限公司$/, "")
    .trim();
  const out: string[] = [];
  if (venue) out.push(`地點：${venue}`);
  if (host) out.push(`${host}主辦`);
  else if (
    rest &&
    !/受邀參加|舉辦之|營運概況|公司簡介|說明本公司|報告本公司/.test(rest)
  )
    out.push(rest);
  return out.length > 0 ? out.join("・") : d;
}

// Switchable methods for the Today page's 大盤預測 hero. Only tracks
// that issue a next-session direction call under the shared
// >=55% / <=45% rule are listed: gp (方法1, the default), tech
// （方法3）, arima （方法4）, lstm （方法5）, hht （方法7） and
// bbands （方法8）.
// 方法2・口訣 is a same-day scenario record, not a next-session
// forecast, and 方法6・週期望值 is a weekly-frequency call, so
// neither is deliberately offered here.
const PRED_METHODS = [
  {
    key: "gp",
    label: methodNames.gp,
    note: "方法 1・gp 式大盤預測模型（公開訊號加權）",
  },
  {
    key: "tech",
    label: methodNames.tech,
    note: "方法 3・技術指標投票（KD／RSI／MACD／均線／布林帶五票＋美股／日經／韓股三票，多數決）",
  },
  {
    key: "arima",
    label: methodNames.arima,
    note: "方法 4・ARIMAX 統計基準（指數序列自我迴歸，美股與日韓漲跌為外生變數）",
  },
  {
    key: "lstm",
    label: methodNames.lstm,
    note: "方法 5・LSTM 深度學習（AI 序列預測，於每日鎖定時產生，無即時試算）",
  },
  {
    key: "hht",
    label: methodNames.hht,
    note: "方法 7・HHT 週期預測（EMD 經驗模態分解＋希爾伯特轉換，依主導週期相位推估方向）",
  },
  {
    key: "bbands",
    label: methodNames.bbands,
    note: "方法 8・布林帶均值回歸（與模擬交易布林帶帳戶同規則：指數收盤下穿下軌偏漲、上穿上軌偏跌，未穿越持平）",
  },
] as const;
type PredMethodKey = (typeof PRED_METHODS)[number]["key"];

// Today page functional groups (2026-12-12): the page's blocks are
// split into five groups behind a sticky button bar so the page no
// longer grows block after block. One group shows at a time
// (default: the first, 大盤）; the 問一問 card and the dateline stay
// above the bar and never switch. Grouping is presentation only —
// every block keeps its content, numbers and data source, and each
// group's queries only run once that group is opened (same actions,
// same query keys / cache as before).
//   大盤：大盤總覽（含道氏判定摘要列，點進道氏組）、大盤走勢
//   預測：大盤預測、國際指數、AI 日報
//   排行：類股強弱、全市場排行・行情
//   事件：近期大事、持股相關公告
//   道氏：道氏理論完整工具（2026-12-16 自獨立主頁併入，理論
//     長文預設收合；與大盤組摘要列共用同一 getDowTheory 快取）
//   來源：資料來源
const TODAY_GROUPS = [
  { key: "market", label: "大盤" },
  { key: "forecast", label: "預測" },
  { key: "rank", label: "排行" },
  { key: "events", label: "事件" },
  { key: "dow", label: "道氏" },
  { key: "sources", label: "來源" },
] as const;
type TodayGroupKey = (typeof TODAY_GROUPS)[number]["key"];



// ---------------------------------------------------------------------------
// Today page
// ---------------------------------------------------------------------------

function TodayPage({
  ledger,
  preview,
  dataStatus,
  refreshing,
  group,
  onSelectGroup,
  publicDemo,
  onGoScores,
  onGoMarket,
  onGoCalendar,
  onGoReport,
}: {
  ledger: Ledger | undefined;
  preview: ApiResponse<typeof api, "getPredictionPreview"> | undefined;
  dataStatus: ApiResponse<typeof api, "getDataStatus"> | undefined;
  /** True while a manual quote refresh is in flight: sections keep
   *  their current values and only carry a 更新中 badge. */
  refreshing: boolean;
  /** Selected group, owned by App so legacy 道氏 links and the
   *  reload-resume state can land on the 道氏 group directly. */
  group: TodayGroupKey;
  onSelectGroup: (group: TodayGroupKey) => void;
  /** Public demo build: closing-snapshot indices, no live actions. */
  publicDemo: boolean;
  onGoScores: () => void;
  onGoMarket: (group: MarketGroupKey) => void;
  onGoCalendar: () => void;
  onGoReport: () => void;
}) {
  // All figures come from the live MIS quotes / market snapshot /
  // FMTQIK history — no fixed snapshot constants. Missing data shows
  // as — (待更新） rather than a frozen value.
  const snapshot = usePublicSnapshot();
  const closingQuote = (entry: NonNullable<typeof snapshot.data>["indices"][number] | undefined) => entry ? {
    latest: entry.close, changePct: entry.changePct, change: entry.change ?? null,
    tradeDate: entry.date, tradeTime: "收盤", open: null, high: null, low: null, prevClose: null,
  } : null;
  const idx = publicDemo ? closingQuote(snapshot.data?.indices.find((entry) => entry.name === "加權指數"))
    : ledger?.indexQuote ?? null;
  const live = idx != null;
  const index = {
    close: idx?.latest ?? null,
    change: idx?.change ?? null,
    changePct: idx?.changePct ?? null,
    open: idx?.open ?? null,
    high: idx?.high ?? null,
    low: idx?.low ?? null,
    prevClose: idx?.prevClose ?? null,
    tradeDate: idx?.tradeDate ?? "",
    tradeTime: idx?.tradeTime ?? "",
  };
  const otcIdx = publicDemo ? closingQuote(snapshot.data?.indices.find((entry) => entry.name === "櫃買指數"))
    : ledger?.otcIndexQuote ?? null;
  const mstats = preview?.marketStats ?? null;

  const groupBarRef = useRef<HTMLElement | null>(null);
  const selectGroup = (key: TodayGroupKey) => {
    onSelectGroup(key);
    // If the button bar is already stuck to the top (the user
    // scrolled deep into the previous group), align the new
    // group's top under the bar instead of leaving the viewport
    // stranded mid-page; near the top, leave the scroll untouched
    // so the dateline and 問一問 stay in view.
    const bar = groupBarRef.current;
    if (!bar) return;
    const stickyTop = Number.parseFloat(getComputedStyle(bar).top) || 0;
    const target =
      bar.getBoundingClientRect().top + window.scrollY - stickyTop;
    if (window.scrollY > target) window.scrollTo({ top: target });
  };

  // 近期大事 / 持股相關公告 data: same actions and query keys as
  // before （行事曆頁 shares the ["calendar"] cache), but only
  // fetched once the 事件 group is opened.
  const calendar = useQuery({
    queryKey: ["calendar"],
    queryFn: () => api.getCalendar({}),
    enabled: !publicDemo && group === "events",
  });
  const holdingsNews = useQuery({
    queryKey: ["holdings-news"],
    queryFn: () => api.getHoldingsNews({}),
    enabled: !publicDemo && group === "events",
  });
  const events = calendar.data?.events ?? [];
  const news = holdingsNews.data?.items ?? [];

  const upcomingEvents = events.filter(
    (e) => !index.tradeDate || e.date >= index.tradeDate,
  );
  const shownEvents = (upcomingEvents.length > 0 ? upcomingEvents : events).slice(0, 7);

  // 持股相關公告：預設只顯示最新 7 筆，其餘收合（配息季／法說會旺季
  // 同日多筆時清單不會無限拉長）；展開狀態只影響顯示，資料不變。
  const [newsOpen, setNewsOpen] = useState(false);
  // Dateline freshness: the summary line (quote source/stale badge +
  // 全市場 close) always shows; the six per-section timestamps fold
  // behind a toggle so the first screen reaches the market figures.
  const [freshnessOpen, setFreshnessOpen] = useState(false);
  const shownNews = newsOpen ? news : news.slice(0, 7);

  const market = ledger?.market ?? null;
  // Sector summary reads the SAME getSectorRotation payload as the
  // 市場頁台股板塊 group (one source, one labeled date) — top / bottom 3 by the
  // latest session's change.
  const rotation = useQuery({
    queryKey: ["sector-rotation"],
    queryFn: () => api.getSectorRotation({}),
    staleTime: 5 * 60 * 1000,
    // 類股強弱 lives in the 排行 group: fetch on first open, then
    // reuse the shared cache （市場頁台股板塊 uses the same key).
    enabled: !publicDemo && group === "rank",
    // Refetches keep the previous sectors on screen until the new
    // payload lands — never blank the card mid-refresh.
    placeholderData: keepPreviousData,
  });

  // 大盤走勢 (broker-style TAIEX chart): full ~16-month bar series
  // from getIndexChart; the chart slices 1M/3M/6M/1Y client-side.
  const indexChart = useQuery({
    queryKey: ["index-chart"],
    queryFn: () => api.getIndexChart({}),
    staleTime: 5 * 60 * 1000,
    // 大盤走勢 lives in the 大盤 group (the default), so this runs
    // on open as before and pauses while another group shows.
    enabled: !publicDemo && group === "market",
    placeholderData: keepPreviousData,
  });
  // 道氏判定 summary strip inside 大盤總覽 (2026-12-14): the Dow
  // Theory reading is a market-level call, so its headline
  // （主要／次級／小型趨勢＋階段） sits in the 大盤 group where it can
  // be read at a glance; the full tool and explanation live in
  // the 道氏 group (merged into 今日 2026-12-16). Same action and
  // query key, so the two always show the same判定 and clicking
  // through reuses the cache.
  const dow = useQuery({
    queryKey: ["dow-theory"],
    queryFn: () => api.getDowTheory({}),
    staleTime: 5 * 60 * 1000,
    enabled: !publicDemo && group === "market",
    placeholderData: keepPreviousData,
  });
  const dowData =
    dow.data?.ok && dow.data.primary && dow.data.secondary ? dow.data : null;
  const dowPrimary = dowData?.primary ?? null;
  const dowSecondary = dowData?.secondary ?? null;
  const dowDirTag = (d: "up" | "down" | "range") =>
    d === "up" ? "tag bad" : d === "down" ? "tag good" : "tag mid";
  const dowDirArrow = (d: "up" | "down" | "range") =>
    d === "up" ? "▲ " : d === "down" ? "▼ " : "◆ ";

  const indexTechBars = useMemo<TechBar[]>(
    () =>
      (indexChart.data?.bars ?? []).map((b) => ({
        date: b.date,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        changePct: b.changePct,
        volume: b.volumeYi,
        ma5: b.ma5,
        ma10: b.ma10,
        ma20: b.ma20,
        ma60: b.ma60,
        k: b.k,
        d: b.d,
        rsi: b.rsi,
        dif: b.dif,
        dea: b.dea,
        hist: b.hist,
      })),
    [indexChart.data],
  );

  // 大盤預測 hero 的方法切換（預設 gp＝方法1）。方法3／4／5的
  // 鎖定紀錄與即時試算取自 getMethodForecasts（與成績頁同一支
  // action、同一 queryKey 共用快取），只在切到非 gp 方法時才抓，
  // 今日頁預設開啟不增加任何負擔。
  const [predMethod, setPredMethod] = useState<PredMethodKey>("gp");
  const methodForecasts = useQuery({
    queryKey: ["method-forecasts"],
    queryFn: () => api.getMethodForecasts({}),
    staleTime: 5 * 60 * 1000,
    enabled: !publicDemo && group === "forecast" && predMethod !== "gp",
    placeholderData: keepPreviousData,
  });

  // Sector card keeps only the day's strongest / weakest three; the
  // full 37-sector rotation table lives on the 板塊 page.
  const rotationOk = rotation.data?.ok ? rotation.data : null;
  const sectorsSorted = useMemo(
    () =>
      (rotationOk?.sectors ?? [])
        .filter((s) => s.chg1d != null)
        .slice()
        .sort((a, b) => (b.chg1d ?? 0) - (a.chg1d ?? 0)),
    [rotationOk],
  );
  const sectorTop = sectorsSorted.slice(0, 3);
  // Bottom three must not overlap the top three: with fewer than six
  // sectors, slice(-3) would repeat sectors already listed as
  // strongest. Take the tail of what remains after the top three;
  // when that leaves fewer than three rows, the card shows
  // 「資料不足」 instead of padding with repeats.
  const sectorBottom = sectorsSorted.slice(3).slice(-3).reverse();

  const predictions = ledger?.predictions ?? [];
  const finalPredictions = predictions.filter((p) => p.kind === "final");
  const latestFinal = finalPredictions[0] ?? null;
  const pv = preview ?? null;

  // ----- 大盤預測 hero: the selected method's headline -----
  // gp keeps its long-standing behavior (latest final lock, else the
  // live preview). The other methods read ONLY their own track:
  // newest final lock from method_predictions (data-quality-flagged
  // rows excluded), else their live trial (tech / arima / hht) or latest
  // lock of either kind (lstm, which has no live trial). No method
  // ever borrows another method's numbers; a method with nothing to
  // show gets an honest empty note.
  type PredHead = {
    direction: string;
    probability: number | null;
    status: string;
  };
  type PredLock = {
    date: string;
    direction: string;
    outcome: "right" | "wrong" | "unclear" | null;
    actualChangePct: number | null;
  };
  const mf = methodForecasts.data ?? null;
  const methodLocks = useMemo(
    () =>
      (mf?.locks ?? [])
        .filter((l) => l.method === predMethod && l.dataQuality == null)
        .slice()
        .sort((a, b) => {
          if (a.date !== b.date) return b.date.localeCompare(a.date);
          if (a.kind === b.kind) return 0;
          return a.kind === "final" ? -1 : 1;
        }),
    [mf, predMethod],
  );
  const methodFinal = methodLocks.find((l) => l.kind === "final") ?? null;
  let selHead: PredHead | null = null;
  let selLock: PredLock | null = null;
  let selEmpty: string | null = null;
  if (predMethod === "gp") {
    selLock = latestFinal;
    selHead = latestFinal
      ? {
          direction: latestFinal.direction,
          probability: latestFinal.probability,
          status: `定案鎖定・目標日 ${latestFinal.date}（07:30 開盤前鎖定）`,
        }
      : pv?.ok && pv.probability != null && pv.direction != null && pv.asOf != null
        ? {
            direction: pv.direction,
            probability: pv.probability,
            status: `即時試算・以 ${pv.asOf} 收盤資料推估下一個交易日（預估 ${nextSessionLabel(pv.asOf)}）；定案於開盤前 07:30 鎖定`,
          }
        : null;
    if (!selHead) {
      selEmpty =
        pv?.ok === false
          ? `大盤預測試算暫時無法取得（${pv.message}）。`
          : "大盤預測試算中…（彙整大盤歷史、法人籌碼與期權訊號）";
    }
  } else if (methodFinal) {
    selLock = methodFinal;
    selHead = {
      direction: methodFinal.direction,
      probability: methodFinal.probability,
      status: `定案鎖定・目標日 ${methodFinal.date}（07:30 開盤前鎖定）`,
    };
  } else if (predMethod === "lstm" && mf?.lstm) {
    const l = mf.lstm;
    selLock = methodLocks.find((x) => x.date === l.targetDate) ?? null;
    selHead = {
      direction: l.direction,
      probability: l.probability,
      status:
        l.kind === "final"
          ? `定案鎖定・目標日 ${l.targetDate}（07:30 開盤前鎖定）`
          : `初估鎖定・目標日 ${l.targetDate}（21:30 鎖定；定案於開盤前 07:30 更新）`,
    };
  } else if (predMethod !== "lstm" && mf?.asOf) {
    const t =
      predMethod === "tech"
        ? mf.tech
        : predMethod === "hht"
          ? mf.hht
          : predMethod === "bbands"
            ? mf.bbands
            : mf.arima;
    if (t) {
      selHead = {
        direction: t.direction,
        probability: t.probability,
        status: `即時試算・以 ${mf.asOf} 收盤資料推估下一個交易日（預估 ${nextSessionLabel(mf.asOf)}）；定案於開盤前 07:30 鎖定`,
      };
    }
  }
  if (predMethod !== "gp" && !selHead) {
    selEmpty = methodForecasts.isError
      ? "此方法的預測資料暫時無法取得，請稍後再試。"
      : mf == null
        ? "載入此方法的預測中…"
        : "此方法尚無可顯示的預測（定案鎖定與即時試算皆待更新）。";
  }
  const headLock = selLock;

  // 今日已驗證 badge for the SELECTED method's lock: once its target
  // session has closed, grade its direction against the actual close
  // with the site's shared rule (±0.3% flat band; flat on either side
  // = unclear). The stored outcome (graded server-side at the next
  // lock) wins; before that grading runs, the same rule is applied
  // to the live index quote's closing change so the badge appears
  // right after the close instead of the next morning.
  const todayIso = taipeiTodayIso();
  const verify = useMemo<{
    outcome: "right" | "wrong" | "unclear";
    actualChangePct: number;
    isToday: boolean;
  } | null>(() => {
    if (
      !headLock ||
      (headLock.direction !== "up" &&
        headLock.direction !== "down" &&
        headLock.direction !== "flat")
    ) {
      return null;
    }
    if (headLock.outcome != null && headLock.actualChangePct != null) {
      return {
        outcome: headLock.outcome,
        actualChangePct: headLock.actualChangePct,
        isToday: headLock.date === todayIso,
      };
    }
    if (
      headLock.date === index.tradeDate &&
      index.changePct != null &&
      (index.tradeDate < todayIso || index.tradeTime >= "13:30")
    ) {
      const actual =
        index.changePct > 0.3 ? "up" : index.changePct < -0.3 ? "down" : "flat";
      return {
        outcome:
          headLock.direction === actual
            ? "right"
            : headLock.direction === "flat" || actual === "flat"
              ? "unclear"
              : "wrong",
        actualChangePct: index.changePct,
        isToday: headLock.date === todayIso,
      };
    }
    return null;
  }, [headLock, index.tradeDate, index.changePct, index.tradeTime, todayIso]);
  const verifyPending =
    headLock != null && verify == null && headLock.date === todayIso;

  // Per-source freshness labels for the page-end 資料來源 block,
  // built from the same getDataStatus timestamps as the dateline.
  // Sources with no stored snapshot (fetched live on each open)
  // honestly read 開啟時即時取得 instead of inventing a time.
  const quoteHealth = ledger?.quoteHealth ?? dataStatus?.quote.health ?? null;
  const srcTimeQuote = quoteHealth
    ? quoteHealthLabel(quoteHealth)
    : live
      ? `${fmtMd(index.tradeDate)} ${index.tradeTime}`
      : dataStatus?.quote.fetchedAt
        ? `${fmtFetchedAt(dataStatus.quote.fetchedAt)} 更新`
        : "待更新";
  const srcTimeMarket = dataStatus?.market.fetchedAt
    ? `${
        dataStatus.market.tradeDate
          ? `${fmtMd(dataStatus.market.tradeDate)} 收盤・`
          : ""
      }${fmtFetchedAt(dataStatus.market.fetchedAt)} 更新`
    : "待更新";
  const srcTimeIntl = dataStatus?.intl.fetchedAt
    ? `${fmtFetchedAt(dataStatus.intl.fetchedAt)} 取得`
    : "待更新";
  const srcTimeCal = dataStatus?.calendar.updatedAt
    ? `${fmtFetchedAt(dataStatus.calendar.updatedAt)} 更新`
    : "待更新";

  // Per-tile date chip: a tile dated differently from the index
  // quote （成交值／漲跌家數晚一日、週線自上週起算） gets the warning
  // chip so mixed dates never read as same-day figures.
  const dateChip = (
    date: string | null | undefined,
    label?: string,
    crossLabel = true,
  ) => {
    if (!date) return null;
    const cross = Boolean(index.tradeDate) && date !== index.tradeDate;
    return (
      <span className={`tdate${cross ? " tdate-cross" : ""}`}>
        {label ?? fmtMd(date)}
        {cross && crossLabel ? "・非當日" : ""}
      </span>
    );
  };

  // Breadth callout: index direction vs advance/decline counts.
  // Divergence (index up but decliners lead, or the reverse) and
  // one-sided breadth (one side at least double the other) are the
  // readings a scan of equal-weight tiles would miss.
  const breadthUp = market?.breadth.listedUp ?? null;
  const breadthDown = market?.breadth.listedDown ?? null;
  let breadthAlert: string | null = null;
  if (breadthUp != null && breadthDown != null && breadthUp > 0 && breadthDown > 0) {
    const ratio = (a: number, b: number) => (a / b).toFixed(1).replace(/\.0$/, "");
    // Direction comparison only when breadth and index share a
    // date; cross-day breadth （家數彙整晚一日） is labelled with its
    // own date and never compared against today's index move.
    const sameDay = market != null && market.tradeDate === index.tradeDate;
    const datePrefix =
      !sameDay && market?.tradeDate ? `${fmtMd(market.tradeDate)} ` : "";
    if (sameDay && index.change != null && index.change > 0 && breadthDown > breadthUp) {
      breadthAlert = `指數上漲，但跌家數多於漲家數（${ratio(breadthDown, breadthUp)} 倍）`;
    } else if (sameDay && index.change != null && index.change < 0 && breadthUp > breadthDown) {
      breadthAlert = `指數下跌，但漲家數多於跌家數（${ratio(breadthUp, breadthDown)} 倍）`;
    } else if (breadthDown >= breadthUp * 2) {
      breadthAlert = `${datePrefix}跌家數約為漲家數 ${ratio(breadthDown, breadthUp)} 倍`;
    } else if (breadthUp >= breadthDown * 2) {
      breadthAlert = `${datePrefix}漲家數約為跌家數 ${ratio(breadthUp, breadthDown)} 倍`;
    }
  }

  return (
    <div className="wrap">
      <p className="dateline">
        <span>
          <b>
            {index.tradeDate
              ? (() => {
                  const [y = "", m = "", d = ""] = index.tradeDate.split("-");
                  return `${y} 年 ${Number(m)} 月 ${Number(d)} 日（${weekdayLabel(index.tradeDate)}）`;
                })()
              : "日期待更新"}
          </b>
          {live ? "行情資料" : "行情待更新"}
        </span>
        <span
          className={`live-badge ${quoteHealth && !quoteHealth.stale ? "live" : "snap"}`}
          role={quoteHealth?.stale ? "alert" : undefined}
        >
          {quoteHealth
            ? quoteHealthLabel(quoteHealth)
            : live
              ? `資料時間：${index.tradeDate} ${index.tradeTime}`
              : "即時行情連線未取得・數字待更新"}
        </span>
        {refreshing && (
          <span className="live-badge snap" role="status">
            更新中…
          </span>
        )}
        <span>
          最後更新：全市場{" "}
          {dataStatus?.market.tradeDate
            ? `${fmtMd(dataStatus.market.tradeDate)} 收盤（${fmtFetchedAt(dataStatus?.market.fetchedAt)}）`
            : "待更新"}
          ・<span className="up">紅漲</span>／<span className="down">綠跌</span>
        </span>
        <button
          type="button"
          className="fresh-toggle"
          aria-expanded={freshnessOpen}
          onClick={() => setFreshnessOpen((o) => !o)}
        >
          {freshnessOpen ? "收合資料時間明細" : "資料時間明細"}
        </button>
        {freshnessOpen && (
          <span className="fresh-detail">
            行事曆 {fmtFetchedAt(dataStatus?.calendar.updatedAt)}・國際{" "}
            {fmtFetchedAt(dataStatus?.intl.fetchedAt)}・歷史{" "}
            {dataStatus?.history.sessions
              ? `${dataStatus.history.sessions} 日（最新 ${dataStatus.history.latestDate ? fmtMd(dataStatus.history.latestDate) : "—"}）`
              : "尚無"}
            ・看板{" "}
            {dataStatus?.boards.computedAt
              ? fmtFetchedAt(dataStatus.boards.computedAt)
              : "尚無"}
            ・共用市場快照{" "}
            {dataStatus?.sharedMarket.snapshotAt
              ? `${fmtFetchedAt(dataStatus.sharedMarket.snapshotAt)}${dataStatus.sharedMarket.txNightStale ? "（夜盤過期）" : ""}`
              : "尚無"}
            ・週期望值{" "}
            {dataStatus?.weekly.computedAt
              ? fmtFetchedAt(dataStatus.weekly.computedAt)
              : "尚無"}
          </span>
        )}
      </p>

      {/* 問一問 — natural-language Q&A over the Space's own data */}
      <AskCard />

      {/* Functional group switcher: sticky under the top bar so it
          stays reachable while scrolling; horizontally scrollable
          on phones. The 問一問 card above it never switches. */}
      <GroupBar
        groups={TODAY_GROUPS}
        value={group}
        onSelect={selectGroup}
        ariaLabel="今日頁分類"
        className="today-groupbar"
        barRef={groupBarRef}
      />

      {group === "market" && (
        <>
          {/* ======= Market summary ======= */}
          <section
            className="card"
            id="summary"
            aria-label="大盤總覽"
            aria-busy={refreshing}
            style={
              refreshing
                ? { opacity: 0.72, transition: "opacity .2s" }
                : { transition: "opacity .2s" }
            }
          >
            <h2>
              大盤總覽
              <InfoTip text="加權指數與櫃買指數為證交所 MIS 即時行情優先、抓不到或過期時切 Yahoo Finance 備援（櫃買指數無 Yahoo 備援），來源、報價時間與過期狀態見頁首報價列；成交值與週線取自證交所加權指數歷史（FMTQIK）；漲跌家數為證交所／櫃買中心收盤統計。每格右上角標示該格自己的資料日期；成交值與週線尚未取得時收合為一行待更新提示，不佔格位、不放佔位數字。卡片下方道氏判定列與道氏組是同一份判定（加權指數近兩年轉折結構判主要／次級／小型趨勢，階段為規則推估），點列進道氏組看完整內容。" />
            </h2>
            {/* Tiles: 指數 / 漲跌 / 成交值 / 櫃買 / 漲跌家數 / 週線.
                Open/high/low and the intraday range fold into the index
                tile's secondary line (open merged with high/low when
                equal, so the same price is never printed twice). The two
                FMTQIK tiles （成交值 / 週線） render only when they have
                a value; while pending they collapse into one 待更新 line
                under the grid instead of two empty tiles. */}
            <div className="tiles">
              <div className="tile tile-main">
                {dateChip(index.tradeDate)}
                <div className="lab">加權指數{live ? (publicDemo ? "・收盤" : "・最新") : "・待更新"}</div>
                <div className="val num">
                  {index.close != null ? fmtPrice(index.close) : "—"}
                </div>
                <div className="note">
                  {(() => {
                    const o = index.open;
                    const h = index.high;
                    const l = index.low;
                    const fp = (v: number | null) => (v != null ? fmtPrice(v) : "—");
                    const parts: string[] =
                      o != null && h != null && o === h
                        ? [`開／高 ${fp(o)}`, `低 ${fp(l)}`]
                        : o != null && l != null && o === l
                          ? [`開／低 ${fp(o)}`, `高 ${fp(h)}`]
                          : [`開 ${fp(o)}`, `高 ${fp(h)}`, `低 ${fp(l)}`];
                    if (h != null && l != null)
                      parts.push(`震盪 ${fmtInt(h - l)} 點`);
                    parts.push(`昨收 ${fp(index.prevClose)}`);
                    return parts.join("・");
                  })()}
                </div>
              </div>
              <div className="tile">
                {dateChip(index.tradeDate)}
                <div className="lab">漲跌</div>
                {publicDemo && index.change == null && index.changePct != null ? (
                  <>
                    <div className={`val num ${chgCls(index.changePct)}`}>
                      {fmtPct(index.changePct)}
                    </div>
                    <div className="note">收盤對昨收</div>
                  </>
                ) : index.change != null ? (
                  <>
                    <div className={`val num ${chgCls(index.change)}`}>
                      {(index.change > 0 ? "+" : index.change < 0 ? "−" : "") +
                        fmtPrice(Math.abs(index.change))}
                    </div>
                    <div className="note">
                      <span className={`num ${chgCls(index.changePct)}`}>
                        {fmtPct(index.changePct)}
                      </span>
                      ・{live && !publicDemo ? "最新成交" : "收盤"}對昨收
                    </div>
                  </>
                ) : (
                  <>
                    <div className="val num">—</div>
                    <div className="note">待更新</div>
                  </>
                )}
              </div>
              {mstats?.tradeValueYi != null && (
                <div className="tile">
                  {dateChip(preview?.asOf)}
                  <div className="lab">成交值</div>
                  <div className="val num">
                    {mstats.tradeValueYi.toLocaleString("en-US", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                    <span style={{ fontSize: 14 }}> 億</span>
                  </div>
                  <div className="note">上市市場・新台幣・證交所市場成交資訊</div>
                </div>
              )}
              <div className="tile">
                {otcIdx?.latest != null && dateChip(otcIdx.tradeDate)}
                <div className="lab">櫃買指數</div>
                {otcIdx?.latest != null ? (
                  <>
                    <div className="val num">{fmtPrice(otcIdx.latest)}</div>
                    <div className="note">
                      <span className={`num ${chgCls(otcIdx.changePct)}`}>
                        {fmtPct(otcIdx.changePct)}
                      </span>
                      ・上櫃市場
                    </div>
                  </>
                ) : (
                  <>
                    <div className="val num">—</div>
                    <div className="note">待更新・上櫃市場</div>
                  </>
                )}
              </div>
              <div
                className={`tile tile-breadth${breadthAlert ? " tile-alert" : ""}`}
              >
                {market != null && dateChip(market.tradeDate)}
                <div className="lab">漲跌家數（上市）</div>
                {market != null && market.breadth.listedUp != null ? (
                  <>
                    <div
                      className="val num"
                      style={{
                        fontSize: 19,
                        whiteSpace: "normal",
                        overflow: "visible",
                        textOverflow: "clip",
                        display: "flex",
                        flexWrap: "wrap",
                        columnGap: 10,
                      }}
                    >
                      <span className="up" style={{ whiteSpace: "nowrap" }}>
                        ▲ {market.breadth.listedUp}
                      </span>
                      <span className="down" style={{ whiteSpace: "nowrap" }}>
                        ▼ {market.breadth.listedDown ?? "—"}
                      </span>
                    </div>
                    <div className="note">
                      平盤 {market.breadth.listedFlat ?? "—"} 家・證交所收盤統計
                      {idx?.tradeDate && market.tradeDate !== idx.tradeDate
                        ? "・家數彙整較即時指數晚一日"
                        : ""}
                    </div>
                    {breadthAlert && (
                      <span className="breadth-alert">{breadthAlert}</span>
                    )}
                  </>
                ) : (
                  <>
                    <div className="val num">—</div>
                    <div className="note">待更新・證交所收盤統計</div>
                  </>
                )}
              </div>
              {mstats?.weekChangePoints != null && (
                <div className="tile tile-week">
                  {mstats.weekBaseDate &&
                    dateChip(
                      mstats.weekBaseDate,
                      `自 ${fmtMd(mstats.weekBaseDate)}`,
                      false,
                    )}
                  <div className="lab">週線表現</div>
                  <div className={`val num ${chgCls(mstats.weekChangePoints)}`}>
                    {`${mstats.weekChangePoints > 0 ? "+" : mstats.weekChangePoints < 0 ? "−" : ""}${fmtInt(Math.abs(mstats.weekChangePoints))}`}
                    <span style={{ fontSize: 14 }}> 點</span>
                  </div>
                  <div className="note">
                    自上週最後交易日收盤起算・{fmtPct(mstats.weekChangePct)}
                  </div>
                </div>
              )}
            </div>
            {(mstats?.tradeValueYi == null || mstats?.weekChangePoints == null) && (
              <p className="sub" style={{ marginTop: 8 }}>
                待更新：
                {[
                  mstats?.tradeValueYi == null ? "成交值" : null,
                  mstats?.weekChangePoints == null ? "週線表現" : null,
                ]
                  .filter(Boolean)
                  .join("、")}
                （證交所 FMTQIK 收盤資料，取得後自動補上）
              </p>
            )}
            {/* 道氏判定： headline of the 道氏 group's reading, shown
                here so the market direction is visible at a glance;
                the whole strip is one button into the 道氏 group
                for the full tool (same getDowTheory cache). */}
            {!publicDemo && (
            <button
              type="button"
              className="dow-summary"
              onClick={() => selectGroup("dow")}
              aria-label={
                dowData
                  ? `道氏判定：主要趨勢${dowPrimary?.label ?? ""}、次級趨勢${dowSecondary?.label ?? ""}、小型趨勢${dowData.minor?.label ?? "—"}${dowData.stage ? `、階段${dowData.stage.name}` : ""}。前往道氏組看完整判定`
                  : "道氏判定，前往道氏組看完整判定"
              }
            >
              <span className="dow-summary-head">
                <span className="dow-summary-title">道氏判定</span>
                {dowData?.asOf && (
                  <span className="dow-summary-date">
                    {fmtMd(dowData.asOf)}
                    {dowData.live ? "・盤中暫值" : "・收盤"}
                  </span>
                )}
                <span className="dow-summary-go">看完整判定 → 道氏組</span>
              </span>
              {dowData && dowPrimary && dowSecondary ? (
                <>
                  <span className="dow-summary-tags">
                    <span className={dowDirTag(dowPrimary.direction)}>
                      主要 {dowDirArrow(dowPrimary.direction)}
                      {dowPrimary.label}
                    </span>
                    <span className={dowDirTag(dowSecondary.direction)}>
                      次級 {dowDirArrow(dowSecondary.direction)}
                      {dowSecondary.label}
                    </span>
                    {dowData.minor && (
                      <span className={dowDirTag(dowData.minor.direction)}>
                        小型 {dowDirArrow(dowData.minor.direction)}
                        {dowData.minor.label}
                      </span>
                    )}
                    {dowData.stage && (
                      <span className="tag">階段 {dowData.stage.name}（推估）</span>
                    )}
                  </span>
                  <span className="dow-summary-note">
                    主要結構「{dowPrimary.structure}」・次級結構「
                    {dowSecondary.structure}」
                  </span>
                </>
              ) : (
                <span className="dow-summary-note">
                  {dow.isPending
                    ? "判定載入中…（讀加權指數近兩年走勢判定主要／次級／小型趨勢與階段）"
                    : "判定資料暫時無法取得，點進道氏組可重新整理。"}
                </span>
              )}
            </button>
            )}
          </section>

          {/* ======= 大盤走勢： broker-style TAIEX chart ======= */}
          {!publicDemo && (
          <section className="card" aria-label="大盤走勢">
            <h2>
              大盤走勢
              <InfoTip text="加權指數日 K 線：開高低收取自證交所 MI_5MINS_HIST（index_history 快取），收盤與成交金額取自 FMTQIK；今日盤中以即時行情接續一根。均線 MA5／10／20／60 與 KD／RSI／MACD 由完整序列計算（與成績頁方法3、深入區同一套指標工廠），切換 1M／3M／6M／1Y 只切顯示區間、不重算。KD 的 RSV 以近 9 日收盤區間近似（FMTQIK 只有收盤價），如實標示。量能柱為上市成交金額（億元），不是成交股數。" />
            </h2>
            {indexChart.data?.ok && indexTechBars.length > 0 ? (
              <TechChart
                bars={indexTechBars}
                ohlc
                volumeLabel="成交金額（億元）"
                defaultRange="6M"
              />
            ) : indexChart.isPending ? (
              <p style={{ fontSize: 14 }}>大盤走勢載入中…（彙整加權指數逐日 OHLC 與成交金額）</p>
            ) : (
              <p style={{ fontSize: 14 }}>
                大盤走勢資料暫時無法取得，請稍後點「更新行情」再試。
              </p>
            )}
          </section>)}
        </>
      )}

      {group === "forecast" && (
        <div
          className="cols"
          aria-busy={refreshing}
          style={
            refreshing
              ? { opacity: 0.72, transition: "opacity .2s" }
              : { transition: "opacity .2s" }
          }
        >
          <div>
            {/* 大盤預測 — Prediction Hub headline only: the selected
                method's newest call (direction + probability + ProbBar)
                on a dark hero card. Default method is gp （方法1）; the
                dropdown switches to the other next-session forecast
                tracks （方法3／4／5）. Signal detail, lock tables and
                backtests live once on the 成績 page hub. */}
            <section className="hero" aria-label="大盤預測">
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "6px 14px",
                }}
              >
                <div className="lab">
                  大盤預測・下一個交易日（≥55% 偏漲、≤45% 偏跌、其餘持平）
                </div>
                <label
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 7,
                  }}
                >
                  <span className="note">預測方法</span>
                  <select
                    className="hero-select"
                    aria-label="大盤預測方法"
                    value={predMethod}
                    onChange={(e) =>
                      setPredMethod(e.target.value as PredMethodKey)
                    }
                  >
                    {PRED_METHODS.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {selHead ? (
                <>
                  <div className="note" style={{ marginTop: 4 }}>
                    {selHead.status}
                  </div>
                  <div className="big" style={{ margin: "2px 0 4px" }}>
                    <span
                      className={
                        selHead.direction === "up"
                          ? "up"
                          : selHead.direction === "down"
                            ? "down"
                            : ""
                      }
                    >
                      {dirLabel(selHead.direction)}
                    </span>
                    ・上漲機率{" "}
                    {selHead.probability != null
                      ? `${selHead.probability.toFixed(1)}%`
                      : "—"}
                  </div>
                  {selHead.probability != null && (
                    <ProbBar
                      probability={selHead.probability}
                      direction={selHead.direction}
                    />
                  )}
                  {headLock != null && verify != null && (
                    <div style={{ marginTop: 10 }}>
                      <span
                        style={{
                          display: "inline-block",
                          fontSize: 13.5,
                          fontWeight: 700,
                          padding: "3px 12px",
                          borderRadius: 20,
                          border: "1px solid",
                          color:
                            verify.outcome === "right"
                              ? "#ffd97a"
                              : verify.outcome === "wrong"
                                ? "#ff9d97"
                                : "var(--navy-dim)",
                        }}
                      >
                        {verify.outcome === "right"
                          ? "✓ "
                          : verify.outcome === "wrong"
                            ? "✗ "
                            : ""}
                        {verify.isToday
                          ? "今日已驗證"
                          : `已驗證（目標日 ${fmtMd(headLock.date)}）`}
                        ：
                        {verify.outcome === "right"
                          ? "方向對"
                          : verify.outcome === "wrong"
                            ? "方向錯"
                            : "落在持平帶・未明確判定"}
                        （實際收盤 {fmtPct(verify.actualChangePct)}）
                      </span>
                    </div>
                  )}
                  {verifyPending && (
                    <div className="note" style={{ marginTop: 8 }}>
                      尚未驗收・今日收盤後對照實際漲跌驗證
                    </div>
                  )}
                </>
              ) : (
                <p style={{ fontSize: 14, marginTop: 6 }}>{selEmpty}</p>
              )}
              <div className="note" style={{ marginTop: 8 }}>
                {PRED_METHODS.find((m) => m.key === predMethod)?.note ?? ""}
                ・方法2・口訣為當日情境對照、方法6為週頻，不列入次日預測切換（八種方法見成績頁）。
              </div>
              <p style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="linklike"
                  onClick={onGoScores}
                  style={{
                    background: "none",
                    border: "none",
                    cursor: "pointer",
                    fontSize: 13.5,
                    padding: 0,
                    minHeight: 44,
                    fontFamily: "inherit",
                    fontWeight: 700,
                    textAlign: "left",
                  }}
                >
                  看完整成績：訊號明細、回測、實際鎖定紀錄與八種方法 → 成績頁
                </button>
              </p>
            </section>
            {/* 今日台股開盤前預估 — standalone 5-vote pre-open card
                （夜盤×2＋納斯達克/道瓊/VIX), independent of 方法1–8. */}
            {!publicDemo && <PreOpenEstimateCard />}
            {/* 最新日報 — the daily summary lives only on the 日報 page;
                here just the newest report's date + headline + link. */}
            <LatestReportLink onGoReport={onGoReport} />
          </div>
          <div>
            {/* 國際指數 — US majors overnight + KOSPI/Nikkei early
                reference; also feeds the prediction model. */}
            <IntlIndicesCard onGoScores={onGoScores} preview={preview} />
          </div>
        </div>
      )}

      {group === "rank" && (
        <div
          className="cols"
          aria-busy={refreshing}
          style={
            refreshing
              ? { opacity: 0.72, transition: "opacity .2s" }
              : { transition: "opacity .2s" }
          }
        >
          <div>
            {/* Sector strength — summary only: strongest / weakest 3
                from the SAME getSectorRotation payload the 板塊 page
                renders in full (one source, one labeled date). */}
            <section
              className={rotationOk ? "card" : "card compact-card"}
              aria-label="類股強弱"
            >
              <h3>類股強弱</h3>
              <p className="sub">
                {rotationOk
                  ? `${rotationOk.tradeDate} 收盤・與市場頁台股板塊同一份類股輪動資料・漲幅前 3 與後 3`
                  : "類股輪動資料（尚待更新）"}
              </p>
              {rotationOk && sectorTop.length === 0 ? (
                <p style={{ fontSize: 14, marginTop: 6 }}>
                  類股資料尚待更新，按「更新行情」後再看。
                </p>
              ) : rotationOk ? (
                <>
                  <h4 className="sim-h" style={{ marginTop: 2 }}>
                    {sectorTop.length > 0 &&
                    sectorTop.every((s) => (s.chg1d ?? 0) <= 0)
                      ? "當日跌幅最小"
                      : "當日最強"}
                  </h4>
                  {sectorTop.map((s) => (
                    <div
                      key={s.name}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "baseline",
                        padding: "3px 0",
                        fontSize: 14,
                      }}
                    >
                      <span className="stk-name">{s.name}</span>
                      <span className={`num ${chgCls(s.chg1d)}`}>
                        {fmtPct(s.chg1d)}
                      </span>
                    </div>
                  ))}
                  <h4 className="sim-h">
                    {sectorBottom.length > 0 &&
                    sectorBottom.every((s) => (s.chg1d ?? 0) >= 0)
                      ? "當日漲幅最小"
                      : "當日最弱"}
                  </h4>
                  {sectorBottom.map((s) => (
                    <div
                      key={s.name}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "baseline",
                        padding: "3px 0",
                        fontSize: 14,
                      }}
                    >
                      <span className="stk-name">{s.name}</span>
                      <span className={`num ${chgCls(s.chg1d)}`}>
                        {fmtPct(s.chg1d)}
                      </span>
                    </div>
                  ))}
                  {sectorBottom.length < 3 && (
                    <p style={{ fontSize: 14, marginTop: 6 }}>資料不足</p>
                  )}
                </>
              ) : null}
              <p style={{ marginTop: 6 }}>
                <PageLink label="看完整輪動 → 市場頁台股板塊" onClick={() => onGoMarket("twSectors")} />
              </p>
            </section>
          </div>
          <div>
            {/* Whole-market boards live on the 排行 page (their one
                authoritative home); here just a pointer. */}
            <section
              className={
                market != null && market.listed.up.length > 0
                  ? "card"
                  : "card compact-card"
              }
              aria-label="全市場排行與行情"
            >
              <h3>全市場排行・行情</h3>
              {market != null && market.listed.up.length > 0 ? (
                <>
                  <p className="sub">
                    {market.tradeDate} 收盤・上市漲幅前 3（共{" "}
                    {market.listed.count} 檔）
                  </p>
                  {market.listed.up.slice(0, 3).map((m) => (
                    <div
                      key={m.code}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "baseline",
                        padding: "3px 0",
                        fontSize: 14,
                      }}
                    >
                      <span className="stk-name">
                        {m.name}（{m.code}）
                      </span>
                      <span className={`num ${chgCls(m.changePct)}`}>
                        {fmtPct(m.changePct)}
                      </span>
                    </div>
                  ))}
                  <p style={{ marginTop: 6 }}>
                    <PageLink label="全部排行與全表行情 → 市場頁" onClick={() => onGoMarket("facts")} />
                  </p>
                </>
              ) : (
                <PageLink label="前往市場頁 →" onClick={() => onGoMarket("facts")} />
              )}
            </section>
          </div>
        </div>
      )}

      {group === "events" && (
        <>
        {/* 美國 PCE／GDP 公布對照：前值先放、實際值 12/23 21:30 公布後填 */}
        <MacroReleaseCard />
        <div
          className="cols"
          aria-busy={refreshing}
          style={
            refreshing
              ? { opacity: 0.72, transition: "opacity .2s" }
              : { transition: "opacity .2s" }
          }
        >
          <div>
            {/* Events — driven by the live calendar (getCalendar) */}
            <section className="card" aria-label="近期大事">
              <h3>近期大事</h3>
              <p className="sub">
                行事曆即時資料・除權息、法說會、國際事件與公司事件（完整清單見行事曆頁）
              </p>
              {shownEvents.length === 0 ? (
                <p style={{ fontSize: 14 }}>
                  行事曆資料載入中或尚無事件；開啟行事曆頁可手動更新。
                </p>
              ) : (
                <ul className="plain">
                  {shownEvents.map((e) => (
                    <li key={e.id}>
                      <span className="ev-date ev-chip">
                        {fmtMd(e.date)}
                      </span>
                      <span
                        aria-hidden="true"
                        style={{ color: "var(--dim)", marginRight: 6 }}
                      >
                        ・
                      </span>
                      {e.title}
                      {e.detail ? (
                        <span className="div-note">{slimEventDetail(e)}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              <p style={{ marginTop: 6 }}>
                <PageLink
                  label="配息日、除權息與完整行事曆 → 行事曆頁（金額與日期以行事曆即時資料為準）"
                  onClick={onGoCalendar}
                />
              </p>
            </section>
          </div>
          <div>
            {/* News — MOPS major announcements for the 16 holdings.
                Layout mirrors 近期大事 above: date first (ev-date),
                company code + name bold on the same line, the subject
                on its own second line; only the newest 7 show until
                expanded. Same data, same source, same empty state. */}
            <section className="card" aria-label="持股相關公告">
              <h3>持股相關公告</h3>
              <p className="sub">
                公開資訊觀測站重大訊息・16 檔持股相關（開啟時即時抓取）
              </p>
              {news.length === 0 ? (
                <p style={{ fontSize: 14 }}>
                  最近一期公開資訊觀測站重大訊息清單中，尚無 16
                  檔持股的公告；有新的法說會、配息或公司公告時會出現在這裡。
                </p>
              ) : (
                <>
                  <ul className="plain news">
                    {shownNews.map((n, i) => (
                      <li key={`${n.code}-${n.date}-${i}`}>
                        <span className="ev-date ev-chip">
                          {/^\d{4}-\d{2}-\d{2}$/.test(n.date)
                            ? fmtMd(n.date)
                            : n.date}
                        </span>
                        <span
                          aria-hidden="true"
                          style={{ color: "var(--dim)", marginRight: 6 }}
                        >
                          ・
                        </span>
                        <span className="stk-name">
                          {n.code} {n.name}
                        </span>
                        {n.time ? (
                          <span className="news-time">
                            {n.time.slice(0, 2)}:{n.time.slice(2, 4)}
                          </span>
                        ) : null}
                        <span className="news-subj">{n.subject}</span>
                      </li>
                    ))}
                  </ul>
                  {news.length > 7 ? (
                    <p style={{ marginTop: 6 }}>
                      <button
                        type="button"
                        onClick={() => setNewsOpen((v) => !v)}
                        aria-expanded={newsOpen}
                        style={{
                          background: "none",
                          border: "none",
                          color: "var(--accent)",
                          cursor: "pointer",
                          fontSize: 13.5,
                          padding: 0,
                          minHeight: 44,
                          fontFamily: "inherit",
                          fontWeight: 700,
                          textAlign: "left",
                        }}
                      >
                        {newsOpen
                          ? "收合公告"
                          : `顯示全部 ${news.length} 筆公告（還有 ${news.length - 7} 筆）`}
                      </button>
                    </p>
                  ) : null}
                </>
              )}
            </section>
          </div>
        </div>
        </>
      )}

      {group === "dow" && !publicDemo && <DowSection />}

      {group === "sources" && (
        <>
          <section className="sources-foot" aria-label="資料來源">
            <h3>資料來源</h3>
            <p className="sub" style={{ fontSize: 11 }}>
              台股資料證交所優先（MIS 即時、盤後官方報表），沒有或抓不到才切 Yahoo
              Finance 備援並在該處註明；美股走 Yahoo。各卡片另標自己的來源與資料時間。
            </p>

            <div className="src-group">
              <p className="src-glabel">行情與指數</p>
              <div className="src-row">
                <span className="src-name">
                  證交所 MIS 即時行情（優先）／Yahoo Finance（備援）
                </span>
                <span className="src-data">
                  即時行情與加權／櫃買指數；過期或備援時標明來源、報價時間與原因
                </span>
                <span className="src-time">{srcTimeQuote}</span>
              </div>
              <div className="src-row">
                <span className="src-name">證交所／櫃買中心公開資料</span>
                <span className="src-data">全市場收盤、類股指數與漲跌家數</span>
                <span className="src-time">{srcTimeMarket}</span>
              </div>
              <div className="src-row">
                <span className="src-name">本站彙整</span>
                <span className="src-data">
                  逐日全市場歷史、看板與週期望值
                </span>
                <span className="src-time">
                  {dataStatus?.boards.computedAt
                    ? fmtFetchedAt(dataStatus.boards.computedAt)
                    : "尚無"}
                </span>
              </div>
              <div className="src-row">
                <span className="src-name">證交所加權指數歷史（FMTQIK）</span>
                <span className="src-data">成交值與週線</span>
                <span className="src-time">開啟時即時取得</span>
              </div>
              <div className="src-row">
                <span className="src-name">證交所 STOCK_DAY 官方日線</span>
                <span className="src-data">
                  上市個股日線（燈號、掃描、深入區 K 線；上櫃標的改用 Yahoo）
                </span>
                <span className="src-time">開啟時即時取得</span>
              </div>
              <div className="src-row">
                <span className="src-name">Yahoo Finance</span>
                <span className="src-data">
                  國際指數（含 VIX 恐慌指數）、美股日線、台股 1
                  分鐘線（證交所公開分時只有 5
                  分鐘線）與上櫃個股日線備援
                </span>
                <span className="src-time">{srcTimeIntl}</span>
              </div>
            </div>

            <div className="src-group">
              <p className="src-glabel">類股・公告・行事曆</p>
              <div className="src-row">
                <span className="src-name">證交所逐日指數行情</span>
                <span className="src-data">
                  類股強弱（與市場頁台股板塊同一份類股輪動彙整）
                </span>
                <span className="src-time">開啟時即時取得</span>
              </div>
              <div className="src-row">
                <span className="src-name">公開資訊觀測站</span>
                <span className="src-data">持股相關重大訊息</span>
                <span className="src-time">開啟時即時取得</span>
              </div>
              <div className="src-row">
                <span className="src-name">本站行事曆</span>
                <span className="src-data">
                  近期大事：除權息預告、法說會公告與國際官方行事曆
                </span>
                <span className="src-time">{srcTimeCal}</span>
              </div>
            </div>

            <div className="src-group">
              <p className="src-glabel">使用者提供</p>
              <div className="src-row">
                <span className="src-name">{ACCOUNT_1_LABEL}券商截圖</span>
                <span className="src-data">持有（{ACCOUNT_1_SHORT}帳戶）股數與平均成本</span>
                <span className="src-time">2026-11-18 提供</span>
              </div>
              <div className="src-row">
                <span className="src-name">{ACCOUNT_2_LABEL}券商截圖</span>
                <span className="src-data">
                  持有（{ACCOUNT_2_SHORT}帳戶 4 檔）股數與平均成本，兩帳戶分開列示
                </span>
                <span className="src-time">2026-12-01 提供</span>
              </div>
              <div className="src-row">
                <span className="src-name">收益分配通知書</span>
                <span className="src-data">股息入帳紀錄，逐筆標示來源</span>
                <span className="src-time">使用者提供</span>
              </div>
            </div>

            <p className="src-note">
              所有數字開啟時自動連線更新，連線未取得時顯示待更新，不放固定快照值。
            </p>
          </section>
        </>
      )}

      {!publicDemo && (<footer className="pagefoot">
        研究聲明：本頁為個人投資研究與口訣觀察紀錄，所有內容（包含大盤預測模型與口訣模擬交易）皆為假設性推演，
        不構成任何投資建議或買賣邀約。模擬交易頁的各策略帳本為現金紙上交易，未涉及真實資金。
      </footer>)}
    </div>
  );
}

// Bottom-nav line icons: one consistent stroke set (24px grid,
// currentColor) keyed by page, replacing the old geometric glyphs
// （市場 used to read as a hamburger menu).
function PageIcon({ pageKey }: { pageKey: PageKey }) {
  const paths: Record<PageKey, ReactNode> = {
    today: (
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </>
    ),
    holdings: (
      <>
        <rect x="3" y="6" width="18" height="13" rx="2" />
        <path d="M3 10h18" />
        <circle cx="16.5" cy="14.5" r="1" fill="currentColor" stroke="none" />
      </>
    ),
    watchlist: (
      <>
        <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z" />
        <circle cx="12" cy="12" r="3" />
      </>
    ),
    market: <path d="M5 20v-9M10 20V5M15 20v-7M20 20V8M3 20h18" />,
    calendar: (
      <>
        <rect x="3" y="5" width="18" height="16" rx="2" />
        <path d="M3 10h18M8 3v4M16 3v4" />
        <circle cx="8" cy="15" r="1" fill="currentColor" stroke="none" />
        <circle cx="12" cy="15" r="1" fill="currentColor" stroke="none" />
        <circle cx="16" cy="15" r="1" fill="currentColor" stroke="none" />
      </>
    ),
    scores: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M8.5 12.5l2.5 2.5 5-5.5" />
      </>
    ),
    report: (
      <>
        <path d="M7 3h7l5 5v13H7z" />
        <path d="M14 3v5h5M10 13h5M10 17h5" />
      </>
    ),
    backtest: (
      <>
        <path d="M4 4v16h16" />
        <path d="M7 15l4-5 3 3 5-6" />
      </>
    ),
    sim: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M10 8.5l6 3.5-6 3.5z" />
      </>
    ),
    ai: (
      <>
        <rect x="7" y="7" width="10" height="10" rx="2" />
        <rect x="10.5" y="10.5" width="3" height="3" />
        <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
      </>
    ),
    warroom: (
      <>
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="4.5" />
        <path d="M12 12L18.5 5.5" />
        <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
      </>
    ),
  };
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths[pageKey]}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Global search — covers the watchlist, all listed ETFs and
// every listed / OTC code (via the same whole-market tables the 行情
// and ETF views use). A hit routes to its page: watchlist → 觀察名單
// with that stock's 深入區 expanded, ETF → 市場頁的 ETF 組， any
// other stock → 市場頁的行情組.
// ---------------------------------------------------------------------------

type SearchItem = {
  code: string;
  name: string;
  kind: "watch" | "etf" | "listed" | "otc";
};

const SEARCH_KIND_LABEL: Record<SearchItem["kind"], string> = {
  watch: "觀察名單",
  etf: "ETF",
  listed: "上市",
  otc: "上櫃",
};

function GlobalSearch({
  onPick,
}: {
  onPick: (item: SearchItem) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  // Mobile: the search box stays collapsed behind a magnifier toggle so the
  // top bar keeps a single row; tapping the toggle expands it.
  const [expanded, setExpanded] = useState(false);
  const kw = query.trim().toLowerCase();
  const listed = useQuery({
    queryKey: ["market-table", "listed"],
    queryFn: () => api.getMarketTable({ market: "listed" }),
    enabled: kw.length > 0,
    staleTime: 5 * 60 * 1000,
  });
  const otc = useQuery({
    queryKey: ["market-table", "otc"],
    queryFn: () => api.getMarketTable({ market: "otc" }),
    enabled: kw.length > 0,
    staleTime: 5 * 60 * 1000,
  });

  const items = useMemo<SearchItem[]>(() => {
    if (!kw) return [];
    const match = (code: string, name: string) =>
      code.toLowerCase().includes(kw) || name.toLowerCase().includes(kw);
    const out: SearchItem[] = [];
    const seen = new Set<string>();
    for (const w of WATCHLIST) {
      if (match(w.code, w.name)) {
        out.push({ code: w.code, name: w.name, kind: "watch" });
        seen.add(w.code);
      }
    }
    const pushRows = (
      rows: Array<{ code: string; name: string }> | undefined,
      market: "listed" | "otc",
    ) => {
      for (const r of rows ?? []) {
        if (out.length >= 12) return;
        if (seen.has(r.code) || !match(r.code, r.name)) continue;
        seen.add(r.code);
        out.push({
          code: r.code,
          name: r.name,
          kind:
            market === "listed" && r.code.startsWith("00") ? "etf" : market,
        });
      }
    };
    pushRows(listed.data?.rows, "listed");
    pushRows(otc.data?.rows, "otc");
    return out.slice(0, 12);
  }, [kw, listed.data, otc.data]);

  const pick = (item: SearchItem) => {
    setOpen(false);
    setExpanded(false);
    setQuery("");
    onPick(item);
  };
  const loading = listed.isPending || otc.isPending;

  return (
    <div className={`search-wrap${expanded ? " open" : ""}`}>
      <button
        type="button"
        className="search-toggle"
        aria-label={expanded ? "收合搜尋" : "開啟搜尋"}
        aria-expanded={expanded}
        onClick={() => setExpanded((e) => !e)}
      >
        <svg
          viewBox="0 0 24 24"
          width="20"
          height="20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden="true"
          focusable="false"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.8-3.8" />
        </svg>
      </button>
      <form
        className="searchbox"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          const first = items[0];
          if (first) pick(first);
        }}
      >
        <input
          type="search"
          inputMode="search"
          placeholder="搜尋代號或名稱"
          aria-label="全站搜尋股票代號或名稱"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        />
        <button type="submit">搜尋</button>
      </form>
      {open && kw && (
        <div className="search-results" role="listbox" aria-label="搜尋結果">
          {items.length === 0 ? (
            <p className="search-empty">
              {loading
                ? "搜尋中…（載入全市場代號表）"
                : "查無符合的股票，請確認代號或名稱。"}
            </p>
          ) : (
            items.map((it) => (
              <button
                key={`${it.kind}-${it.code}`}
                type="button"
                className="search-item"
                role="option"
                aria-selected="false"
                aria-label={`${it.code} ${it.name}（${SEARCH_KIND_LABEL[it.kind]}）`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(it);
                }}
              >
                <span className="num">{it.code}</span>
                <span>{it.name}</span>
                <span className="tag">{SEARCH_KIND_LABEL[it.kind]}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Navigation resume (2026-12-14, user: 「背景更新時可以不要一直跳回今日
// 頁面嗎」). The current page used to live only in React state, so any
// reload of the webview — the shell refreshing the frame after a
// background data update, or the OS recreating a backgrounded webview —
// remounted the app on its initial state: the 今日 page, wherever the
// user actually was. The nav state (page, 排行 tab, 觀察名單 group and
// expanded stock, 行情／ETF focus, scroll position) is now persisted to
// sessionStorage + localStorage on every navigation, scroll, hide and
// once a minute while visible, and restored on mount. A saved state
// older than 4 hours is treated as a fresh open and lands on 今日 as
// before, so the daily landing page is unchanged; within that window a
// background reload returns to exactly where the user left off.
// ---------------------------------------------------------------------------

const NAV_STATE_KEY = "taigu-nav-state-v1";
const NAV_STATE_MAX_AGE_MS = 4 * 60 * 60 * 1000;
const MARKET_GROUP_KEYS: readonly MarketGroupKey[] = [
  "taiex",
  "up",
  "facts",
  "twSectors",
  "down",
  "factors",
  "quotes",
  "etf",
  "flow",
  "radar",
  "usSectors",
];
const TODAY_GROUP_KEYS: readonly TodayGroupKey[] = TODAY_GROUPS.map(
  (g) => g.key,
);

type PersistedNav = {
  page: PageKey;
  marketGroup: MarketGroupKey;
  todayGroup: TodayGroupKey;
  watchlistGroup: WatchlistGroupKey;
  detailCode: string | null;
  stockFocus: string;
  stockMarket: "listed" | "otc";
  etfFocus: string;
  scrollY: number;
  savedAt: number;
};

function loadPersistedNav(): PersistedNav | null {
  try {
    const raw =
      window.sessionStorage.getItem(NAV_STATE_KEY) ??
      window.localStorage.getItem(NAV_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedNav>;
    const savedAt = parsed.savedAt;
    if (typeof savedAt !== "number" || !Number.isFinite(savedAt)) return null;
    const age = Date.now() - savedAt;
    if (age < 0 || age > NAV_STATE_MAX_AGE_MS) return null;
    // Legacy pages (pre-2026-12-16 整併）: 排行/板塊 resume on the
    // merged 市場 page (keeping the board tab / landing on 台股板塊）,
    // 道氏 resumes on 今日's 道氏 group.
    const legacy = parsed as { page?: string; boardTab?: string };
    let page = PAGES.find((p) => p.key === parsed.page)?.key;
    let marketGroup: MarketGroupKey = MARKET_GROUP_KEYS.includes(
      parsed.marketGroup as MarketGroupKey,
    )
      ? (parsed.marketGroup as MarketGroupKey)
      : "up";
    let todayGroup: TodayGroupKey = TODAY_GROUP_KEYS.includes(
      parsed.todayGroup as TodayGroupKey,
    )
      ? (parsed.todayGroup as TodayGroupKey)
      : "market";
    if (!page && legacy.page === "boards") {
      page = "market";
      if (
        MARKET_GROUP_KEYS.includes(legacy.boardTab as MarketGroupKey)
      ) {
        marketGroup = legacy.boardTab as MarketGroupKey;
      }
    } else if (!page && legacy.page === "sectors") {
      page = "market";
      marketGroup = "twSectors";
    } else if (!page && legacy.page === "dow") {
      page = "today";
      todayGroup = "dow";
    }
    if (!page) return null;
    return {
      page,
      marketGroup,
      todayGroup,
      watchlistGroup:
        parsed.watchlistGroup === "us" || parsed.watchlistGroup === "opening"
          ? parsed.watchlistGroup
          : "tw",
      detailCode:
        typeof parsed.detailCode === "string" && parsed.detailCode
          ? parsed.detailCode
          : null,
      stockFocus:
        typeof parsed.stockFocus === "string" ? parsed.stockFocus : "",
      stockMarket: parsed.stockMarket === "otc" ? "otc" : "listed",
      etfFocus: typeof parsed.etfFocus === "string" ? parsed.etfFocus : "",
      scrollY:
        typeof parsed.scrollY === "number" &&
        Number.isFinite(parsed.scrollY)
          ? Math.max(0, parsed.scrollY)
          : 0,
      savedAt,
    };
  } catch {
    return null;
  }
}

function savePersistedNav(state: Omit<PersistedNav, "savedAt">) {
  try {
    const raw = JSON.stringify({ ...state, savedAt: Date.now() });
    window.sessionStorage.setItem(NAV_STATE_KEY, raw);
    window.localStorage.setItem(NAV_STATE_KEY, raw);
  } catch {
    // Storage unavailable; navigation just won't resume after a reload.
  }
}

// ---------------------------------------------------------------------------
// App shell
// ---------------------------------------------------------------------------

export function App() {
  // Restored once on mount; null (first open, or last use over 4 hours
  // ago) keeps the original defaults, starting on 今日.
  const [restoredNav] = useState(loadPersistedNav);
  const [page, setPage] = useState<PageKey>(restoredNav?.page ?? "today");
  const [marketGroup, setMarketGroup] = useState<MarketGroupKey>(
    restoredNav?.marketGroup ?? "up",
  );
  const [todayGroup, setTodayGroup] = useState<TodayGroupKey>(
    restoredNav?.todayGroup ?? "market",
  );
  // Pending 「看完整回放」 intent from the 成績 page summary card,
  // handed to BacktestPage so it lands on 燈號回放 whenever its
  // chunk mounts (same pattern as pendingBoardGuideOpen).
  const [pendingBacktestLights, setPendingBacktestLights] =
    useState(false);
  // Pending 「看每段明細與損益對照」 intent from the 作戰室
  // 「轉折通道即時追蹤」 group, handed to BacktestPage so it lands
  // on 轉折通道分段明細 (same pattern as pendingBacktestLights).
  const [pendingBacktestChannel, setPendingBacktestChannel] =
    useState(false);
  // Pending 「看模型說明」 navigation intent: set by the 深入區 link
  // below and handed to MarketPage/BoardGuide as a prop, so it is
  // still there whenever that page actually mounts (however long
  // its chunk takes to load) instead of being a one-shot event
  // fired after a fixed delay that a not-yet-mounted listener
  // would miss. BoardGuide expands + scrolls on mount, then calls
  // back to clear this, so returning to 市場 via the nav later
  // does not re-trigger the jump.
  const [pendingBoardGuideOpen, setPendingBoardGuideOpen] = useState(false);
  const [stockFocus, setStockFocus] = useState(restoredNav?.stockFocus ?? "");
  const [stockMarket, setStockMarket] = useState<"listed" | "otc">(
    restoredNav?.stockMarket ?? "listed",
  );
  const [etfFocus, setEtfFocus] = useState(restoredNav?.etfFocus ?? "");
  const queryClient = useQueryClient();
  const { favs, toggle: toggleFav } = useFavorites();

  const focusMut = useMutation({
    mutationFn: async (symbol: string) =>
      await api.setFocusSymbol({ symbol }),
    // The 深入區 still opens locally on failure; surface that the
    // server-side last-selection record was not saved (a reload
    // within 4 hours may not restore it) instead of failing
    // silently. Reuses the refreshError alert bar below the header.
    onError: (err) => {
      console.warn("setFocusSymbol failed", err);
      setRefreshError(
        `最後選取紀錄儲存失敗，重載後可能無法恢復深入區：${err instanceof Error ? err.message : String(err)}`,
      );
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["focus-state"] }),
  });

  // Merged 觀察名單 page (2026-12-12): the 深入區 selection. Null =
  // summary only — opening the page from the nav always starts that
  // way (goPage below), even though the last selection is still
  // recorded in focus_state (setFocusSymbol below); focus_state is
  // never read back to auto-expand. The one exception is a reload
  // resume (2026-12-14): if the webview was recreated by a background
  // update while a detail was open, that same detail is restored so
  // the user stays where they were. The nonce re-triggers the
  // scroll-to-detail when an external jump names the stock whose
  // detail is already open. Collapsing keeps the focus_state record
  // (it is the last-selected stock, not a visibility flag).
  const [detailSel, setDetailSel] = useState<{
    code: string;
    nonce: number;
  } | null>(() =>
    restoredNav?.detailCode
      ? { code: restoredNav.detailCode, nonce: 0 }
      : null,
  );

  // 觀察名單 summary group （台股摘要／美股摘要 button switcher,
  // 2026-12-12, same treatment as Today / 持股）. Owned here so
  // external jumps land on the right group; switching groups
  // never touches the 深入區 selection above.
  const [watchlistGroup, setWatchlistGroup] = useState<WatchlistGroupKey>(
    restoredNav?.watchlistGroup ?? "tw",
  );

  // Persist the nav state for reload resume (see loadPersistedNav).
  // The ref always holds the latest values so the scroll / hide /
  // heartbeat listeners below never save a stale page.
  const navStateRef = useRef<Omit<PersistedNav, "savedAt" | "scrollY">>({
    page,
    marketGroup,
    todayGroup,
    watchlistGroup,
    detailCode: detailSel?.code ?? null,
    stockFocus,
    stockMarket,
    etfFocus,
  });
  navStateRef.current = {
    page,
    marketGroup,
    todayGroup,
    watchlistGroup,
    detailCode: detailSel?.code ?? null,
    stockFocus,
    stockMarket,
    etfFocus,
  };
  // Save on every navigation change. The first run is skipped: on a
  // resumed mount it would overwrite the saved scroll position with
  // the not-yet-restored 0 and refresh the timestamp of a state the
  // user may not actually return to.
  const navSaveReady = useRef(false);
  useEffect(() => {
    if (!navSaveReady.current) {
      navSaveReady.current = true;
      return;
    }
    savePersistedNav({ ...navStateRef.current, scrollY: window.scrollY });
  }, [page, marketGroup, todayGroup, watchlistGroup, detailSel, stockFocus, stockMarket, etfFocus]);
  // Save the scroll position as it moves (throttled), when the page is
  // hidden or unloaded (the moment a background update may recreate
  // the webview), and once a minute while visible so a long read
  // without scrolling still counts as current use.
  useEffect(() => {
    const save = () =>
      savePersistedNav({ ...navStateRef.current, scrollY: window.scrollY });
    let timer: number | null = null;
    const onScroll = () => {
      if (timer != null) return;
      timer = window.setTimeout(() => {
        timer = null;
        save();
      }, 400);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") save();
    };
    const heartbeat = window.setInterval(() => {
      if (!document.hidden) save();
    }, 60_000);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (timer != null) window.clearTimeout(timer);
      window.clearInterval(heartbeat);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  // Restore the saved scroll position once after a resumed mount.
  // Content height grows as queries land and lazy chunks load, so the
  // position is re-aimed a few times over the first two seconds; any
  // touch, wheel or key press cancels it immediately so the user is
  // never yanked away from something they started doing. When a
  // 觀察名單 detail was restored, that page scrolls the detail into
  // view itself, so no scroll restore runs here.
  useEffect(() => {
    const target = restoredNav?.scrollY ?? 0;
    if (
      target <= 0 ||
      (restoredNav?.page === "watchlist" && restoredNav?.detailCode)
    ) {
      return;
    }
    if ("scrollRestoration" in window.history) {
      window.history.scrollRestoration = "manual";
    }
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
    };
    const restore = () => {
      if (!cancelled) window.scrollTo({ top: target });
    };
    const raf = window.requestAnimationFrame(restore);
    const timers = [300, 900, 1800].map((ms) =>
      window.setTimeout(restore, ms),
    );
    window.addEventListener("touchstart", cancel, { passive: true });
    window.addEventListener("wheel", cancel, { passive: true });
    window.addEventListener("keydown", cancel);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
      timers.forEach((t) => window.clearTimeout(t));
      window.removeEventListener("touchstart", cancel);
      window.removeEventListener("wheel", cancel);
      window.removeEventListener("keydown", cancel);
    };
    // Runs once on mount; restoredNav never changes afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // External jump carrying a designated stock (global search, 持股，
  // 排行…): counts as selected — land on the merged page with the
  // 深入區 already expanded and scrolled into view.
  const goWatchlistDetail = (code: string) => {
    setWatchlistGroup("tw");
    focusMut.mutate(code);
    setDetailSel((prev) => ({ code, nonce: (prev?.nonce ?? 0) + 1 }));
    setPage("watchlist");
  };

  // Click inside the summary itself: select (and record), or
  // collapse when the already-selected row/tag/levels are clicked
  // again.
  const toggleWatchlistDetail = (code: string) => {
    if (detailSel?.code === code) {
      setDetailSel(null);
      return;
    }
    focusMut.mutate(code);
    setDetailSel((prev) => ({ code, nonce: (prev?.nonce ?? 0) + 1 }));
  };

  // Nav entries: opening 觀察名單 from the nav always starts from
  // the 台股摘要 group alone (no auto-expanded 深入區）.
  const goPage = (key: PageKey) => {
    if (key === "watchlist") {
      setDetailSel(null);
      setWatchlistGroup("tw");
    }
    setPage(key);
    window.scrollTo({ top: 0 });
  };

  const goStock = (code: string, market: "listed" | "otc") => {
    setStockFocus(code);
    setStockMarket(market);
    setMarketGroup("quotes");
    setPage("market");
    window.scrollTo({ top: 0 });
  };

  const onSearchPick = (item: SearchItem) => {
    if (item.kind === "watch") {
      goWatchlistDetail(item.code);
    } else if (item.kind === "etf") {
      setEtfFocus(item.code);
      setMarketGroup("etf");
      setPage("market");
      window.scrollTo({ top: 0 });
    } else {
      goStock(item.code, item.kind);
    }
  };

  // Top-level queries only run on the pages that actually consume
  // them (ledger: 今日/持股/觀察名單/市場/成績/模擬交易;
  // preview: 今日/成績; dataStatus: 今日/持股/觀察名單), so
  // landing on 行事曆/日報/回測 etc. does not fetch them.
  const ledger = useQuery({
    queryKey: ["ledger"],
    queryFn: () => api.getLedger({}),
    enabled:
      !publicDemo && (
      page === "today" ||
      page === "holdings" ||
      page === "watchlist" ||
      page === "market" ||
      page === "scores" ||
      page === "sim"),
    // A refetch never blanks the page: the previous ledger stays on
    // screen until the new one lands, then values swap in place.
    placeholderData: keepPreviousData,
  });
  const preview = useQuery({
    queryKey: ["prediction-preview"],
    queryFn: () => api.getPredictionPreview({}),
    enabled: !publicDemo && (page === "today" || page === "scores"),
    // Shared-snapshot consumer: same cadence as 作戰室 panel /
    // 開盤前預估 so 方法1夜盤 never lags the panel by minutes.
    staleTime: 60 * 1000,
    refetchInterval: 120 * 1000,
    placeholderData: keepPreviousData,
  });
  const dataStatus = useQuery({
    queryKey: ["data-status"],
    queryFn: () => api.getDataStatus({}),
    enabled:
      !publicDemo &&
      (page === "today" || page === "holdings" || page === "watchlist"),
    staleTime: 60 * 1000,
    placeholderData: keepPreviousData,
  });

  // 分批更新：報價（快）與全市場快照（慢）分開觸發、分開完成。按鈕的
  // 「更新中…」只跟報價走 — 報價一回來就先顯示；全市場快照在背景
  // 完成後自行 invalidate ledger 更新畫面，不再綁住按鈕。慢資料平時
  // 由背景預熱排程（平日 14:10）維護，這裡的手動觸發是備援。
  // Invalidation happens ONLY on success (onSuccess, not
  // onSettled): a failed refresh leaves every cached value exactly
  // as it was — nothing is cleared or refetched on failure. The
  // quote refresh also re-runs the sector rotation and the
  // prediction preview (both keep their previous data on screen via
  // keepPreviousData until the new payload lands) and the
  // international indices; holdings news is deliberately NOT
  // invalidated by the refresh button. On the 行事曆 page the same
  // top-bar button is labelled 更新資料 and additionally runs the
  // calendar refresh below, so that page has a single refresh
  // button; on every other page it stays 更新行情 (quotes only).
  // Last quote-refresh failure, shown as an alert bar under the
  // header until the next successful refresh. A failed refresh
  // (the action's { ok: false } or a thrown transport error) never
  // invalidates anything, so the on-screen prices stay exactly as
  // they were — the alert is what keeps that from looking like a
  // successful update that changed nothing.
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const refreshQuoteMut = useMutation({
    // No vars = automatic refresh (page open / intraday poll): the
    // server reuses stored data when it already holds the latest
    // completed session's close. { force: true } = the manual
    // 更新行情 button: always fetch fresh.
    mutationFn: (vars?: { force?: boolean }) =>
      api.refreshQuote({ force: vars?.force }),
    onSuccess: (res) => {
      // The action reports failure as { ok: false } rather than
      // throwing. Invalidate either way: on failure the prices
      // stay the last stored rows, but the quote-health verdict
      // (source / trade time / stale reason) changed and the page
      // must show it instead of dressing old prices as live.
      setRefreshError(res.ok ? null : res.message);
      queryClient.invalidateQueries({ queryKey: ["ledger"] });
      queryClient.invalidateQueries({ queryKey: ["data-status"] });
      queryClient.invalidateQueries({ queryKey: ["sector-rotation"] });
      queryClient.invalidateQueries({ queryKey: ["prediction-preview"] });
      queryClient.invalidateQueries({ queryKey: ["usMarket"] });
      queryClient.invalidateQueries({ queryKey: ["preOpenEstimate"] });
      queryClient.invalidateQueries({ queryKey: ["index-chart"] });
    },
    onError: (err) => {
      setRefreshError(
        `報價更新失敗：${err instanceof Error ? err.message : String(err)}`,
      );
    },
  });
  const refreshMarketMut = useMutation({
    mutationFn: (vars?: { force?: boolean }) =>
      api.refreshMarketData({ force: vars?.force }),
    onSuccess: (res) => {
      if (!res.ok) {
        setRefreshError(res.message);
        return;
      }
      queryClient.invalidateQueries({ queryKey: ["ledger"] });
      queryClient.invalidateQueries({ queryKey: ["data-status"] });
    },
    onError: (err) => {
      setRefreshError(
        `全市場快照更新失敗：${err instanceof Error ? err.message : String(err)}`,
      );
    },
  });
  // Calendar refresh, owned here because the top-bar 更新資料
  // button (行事曆 page) triggers it together with the quote and
  // market refreshes. The 行事曆 page's own auto-refresh (when it
  // opens with no auto events yet) goes through the same mutation,
  // and a failure message is handed back down for display in the
  // page, where the old 更新行事曆 button used to report it.
  const [calendarRefreshMessage, setCalendarRefreshMessage] =
    useState<string | null>(null);
  const refreshCalendarMut = useMutation({
    mutationFn: () => api.refreshCalendar({}),
    onSuccess: (res) => {
      setCalendarRefreshMessage(res.ok ? null : res.message);
    },
    onError: (err) => {
      setCalendarRefreshMessage(
        `行事曆更新失敗：${err instanceof Error ? err.message : String(err)}`,
      );
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["calendar"] });
      queryClient.invalidateQueries({ queryKey: ["data-status"] });
    },
  });
  const refreshedOnce = useRef(false);
  useEffect(() => {
    // Mount auto-refresh only on 今日/持股/觀察名單; landing on
    // another page defers it until one of those pages is opened.
    // refreshedOnce still guards against StrictMode double-invoke
    // (and against re-running on later page switches).
    if (publicDemo || refreshedOnce.current) return;
    if (page !== "today" && page !== "holdings" && page !== "watchlist")
      return;
    refreshedOnce.current = true;
    refreshQuoteMut.mutate(undefined);
    refreshMarketMut.mutate(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  // 盤中自動更新 (user request 2026-12-03): while the 持股 or
  // 觀察名單 page is open during the TWSE session (Mon–Fri
  // 09:00–13:30 Asia/Taipei), re-run the quote refresh every 60
  // seconds so prices move without a manual press. Only the quote
  // refresh runs (not the slow whole-market snapshot). A failed
  // poll lands in the same refreshError alert as a failed manual
  // press and leaves the displayed prices untouched. nowTick
  // re-renders the pages' "上次更新・N 分鐘前" label every 30 s.
  const refreshQuoteRef = useRef(refreshQuoteMut);
  refreshQuoteRef.current = refreshQuoteMut;
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    if (publicDemo || (page !== "holdings" && page !== "watchlist")) return;
    const tick = window.setInterval(() => setNowTick(Date.now()), 30_000);
    const poll = window.setInterval(() => {
      if (document.hidden) return;
      if (!isTwMarketOpen(new Date())) return;
      if (refreshQuoteRef.current.isPending) return;
      refreshQuoteRef.current.mutate(undefined);
    }, 60_000);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(poll);
    };
  }, [page]);

  // Bottom nav is a single horizontally scrolling row: keep the
  // active tab scrolled into view whenever the page changes.
  const bottomNavRef = useRef<HTMLDivElement>(null);
  // Which ends of the bottom-nav row still hide tabs: drives the
  // gradient + chevron hints (each hides once its end is reached).
  const [navEdges, setNavEdges] = useState({ left: false, right: true });
  const updateNavEdges = () => {
    const c = bottomNavRef.current;
    if (!c) return;
    setNavEdges({
      left: c.scrollLeft > 4,
      right: c.scrollLeft + c.clientWidth < c.scrollWidth - 4,
    });
  };
  useEffect(() => {
    const container = bottomNavRef.current;
    const active = container?.querySelector<HTMLElement>(
      "[aria-current='page']",
    );
    if (!container || !active) return;
    const left =
      active.offsetLeft - (container.clientWidth - active.offsetWidth) / 2;
    container.scrollTo({ left, behavior: "smooth" });
    const t = window.setTimeout(updateNavEdges, 350);
    return () => window.clearTimeout(t);
  }, [page]);
  useEffect(() => {
    updateNavEdges();
    window.addEventListener("resize", updateNavEdges);
    return () => window.removeEventListener("resize", updateNavEdges);
  }, []);

  const refreshing = refreshQuoteMut.isPending;
  // On the 行事曆 page the top-bar button is 更新資料 and refreshes
  // quotes and the calendar together, so its pending state also
  // waits for the calendar refresh; elsewhere it is 更新行情 and
  // only the quote refresh gates it.
  const isCalendarPage = page === "calendar";
  const topRefreshing =
    refreshing || (isCalendarPage && refreshCalendarMut.isPending);

  const navigation = publicDemo
    ? PAGES.filter(({ key }) => key === "today" || key === "holdings" || key === "market" || key === "sim")
    : PAGES;
  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)" }}>
      <header className="topbar">
        <div className="topbar-in">
          <div className="brand">
            我的台股<small>TAIWAN MARKET</small>
          </div>
          <nav className="topnav" aria-label="主要頁面">
            {navigation.map((p) => (
              <button
                key={p.key}
                type="button"
                className={page === p.key ? "on" : ""}
                aria-current={page === p.key ? "page" : undefined}
                onClick={() => goPage(p.key)}
              >
                {p.label}
              </button>
            ))}
          </nav>
          {!publicDemo && (<div className="top-right">
            <GlobalSearch onPick={onSearchPick} />
            <button
              type="button"
              className="refresh-btn"
              disabled={topRefreshing}
              onClick={() => {
                refreshQuoteMut.mutate({ force: true });
                refreshMarketMut.mutate({ force: true });
                if (isCalendarPage) refreshCalendarMut.mutate();
              }}
              aria-label={isCalendarPage ? "更新資料" : "更新行情"}
            >
              {topRefreshing
                ? "更新中…"
                : isCalendarPage
                  ? "更新資料"
                  : "更新行情"}
            </button>
          </div>)}
        </div>
      </header>

      {publicDemo && (
        <aside className="wrap" style={{ paddingBottom: 0 }}>
          <p className="disclaimer">公開展示版・指數與類股使用證交所及櫃買中心收盤快照，持股、股息與模擬帳本使用虛構示範資料。</p>
        </aside>
      )}

      {refreshError && (
        <div className="wrap" style={{ paddingTop: 10, paddingBottom: 0 }}>
          <p
            className="disclaimer"
            role="alert"
            style={{ marginBottom: 0 }}
          >
            {refreshError}・畫面保留上次成功取得的價格，未以舊資料冒充更新。
          </p>
        </div>
      )}

      <main>
        <Suspense
          fallback={
            <div className="wrap">
              <p className="sub">頁面載入中…</p>
            </div>
          }
        >
        {page === "today" && (
          <TodayPage
            ledger={ledger.data}
            preview={preview.data}
            dataStatus={dataStatus.data}
            refreshing={refreshing}
            publicDemo={publicDemo}
            group={todayGroup}
            onSelectGroup={setTodayGroup}
            onGoScores={() => setPage("scores")}
            onGoMarket={(group) => {
              setMarketGroup(group);
              setPage("market");
              window.scrollTo({ top: 0 });
            }}
            onGoCalendar={() => {
              setPage("calendar");
              window.scrollTo({ top: 0 });
            }}
            onGoReport={() => {
              setPage("report");
              window.scrollTo({ top: 0 });
            }}
          />
        )}
        {page === "holdings" && (publicDemo ? <PublicHoldings /> : (
          <HoldingsPage
            ledger={ledger.data}
            refreshing={refreshing}
            quoteFetchedAt={dataStatus.data?.quote.fetchedAt ?? null}
            nowMs={nowTick}
            onGoDetail={goWatchlistDetail}
          />
        ))}

        {!publicDemo && page === "watchlist" && (
          <WatchlistPage
            ledger={ledger.data}
            refreshing={refreshing}
            quoteFetchedAt={dataStatus.data?.quote.fetchedAt ?? null}
            nowMs={nowTick}
            group={watchlistGroup}
            onSelectGroup={setWatchlistGroup}
            selectedCode={detailSel?.code ?? null}
            detailScrollNonce={detailSel?.nonce ?? 0}
            onToggleDetail={toggleWatchlistDetail}
            onCloseDetail={() => setDetailSel(null)}
            detail={
              detailSel ? (
                <FocusDetail
                  ledger={ledger.data}
                  symbol={detailSel.code}
                  onGoCalendar={() => {
                    setPage("calendar");
                    window.scrollTo({ top: 0 });
                  }}
                  onGoGuide={() => {
                    setMarketGroup("up");
                    // Record the intent before switching pages; the
                    // guide is collapsed by default, and BoardGuide
                    // expands + scrolls itself once mounted, so this
                    // lands on the actual model write-up no matter
                    // when the market page finishes loading.
                    setPendingBoardGuideOpen(true);
                    setPage("market");
                  }}
                />
              ) : null
            }
          />
        )}
        {page === "market" && (publicDemo ? <div className="wrap"><PublicSectors /></div> : (
          <MarketPage
            ledger={ledger.data}
            favs={favs}
            toggleFav={toggleFav}
            group={marketGroup}
            onGroupChange={setMarketGroup}
            focusCode={stockFocus}
            focusMarket={stockMarket}
            etfFocusCode={etfFocus}
            onGoDetail={goWatchlistDetail}
            guideOpenPending={pendingBoardGuideOpen}
            onGuideOpenConsumed={() => setPendingBoardGuideOpen(false)}
          />
        ))}

        {!publicDemo && page === "calendar" && (
          <CalendarPage
            onAutoRefreshCalendar={() => refreshCalendarMut.mutate()}
            calendarRefreshMessage={calendarRefreshMessage}
            onGoStock={(code) => goStock(code, "listed")}
            onGoDetail={goWatchlistDetail}
            onGoUsStock={() => {
              setDetailSel(null);
              setWatchlistGroup("us");
              setPage("watchlist");
              window.setTimeout(() => {
                document
                  .getElementById("us-watchlist")
                  ?.scrollIntoView({ behavior: "smooth" });
              }, 350);
            }}
          />
        )}
        {!publicDemo && page === "scores" && (
          <ScoresPage
            ledger={ledger.data}
            preview={preview.data}
            onGoBacktestLights={() => {
              setPendingBacktestLights(true);
              setPage("backtest");
              window.scrollTo({ top: 0 });
            }}
          />
        )}
        {!publicDemo && page === "report" && (
          <ReportPage
            onGoToday={() => {
              setPage("today");
              window.scrollTo({ top: 0 });
            }}
          />
        )}
        {!publicDemo && page === "ai" && <AiPage />}
        {!publicDemo && page === "warroom" && (
          <WarRoomPage
            onGoBacktestChannel={() => {
              setPendingBacktestChannel(true);
              setPage("backtest");
              window.scrollTo({ top: 0 });
            }}
          />
        )}
        {!publicDemo && page === "backtest" && (
          <BacktestPage
            openLightsPending={pendingBacktestLights}
            onOpenLightsConsumed={() => setPendingBacktestLights(false)}
            openChannelPending={pendingBacktestChannel}
            onOpenChannelConsumed={() => setPendingBacktestChannel(false)}
          />
        )}
        {page === "sim" && (publicDemo ? <PublicSimulation /> : <SimTradingPage ledger={ledger.data} />)}
        </Suspense>
      </main>

      <nav className="bottomnav" aria-label="主要頁面">
        <div
          className="bottomnav-in"
          ref={bottomNavRef}
          onScroll={updateNavEdges}
        >
          {navigation.map((p) => (
            <button
              key={p.key}
              type="button"
              className={page === p.key ? "on" : ""}
              aria-current={page === p.key ? "page" : undefined}
              onClick={() => goPage(p.key)}
            >
              <span className="ic" aria-hidden="true">
                <PageIcon pageKey={p.key} />
              </span>
              {p.label}
            </button>
          ))}
        </div>
        {navEdges.left && (
          <button
            type="button"
            className="bottomnav-more left"
            aria-label="顯示前面的頁面"
            onClick={() =>
              bottomNavRef.current?.scrollBy({
                left: -260,
                behavior: "smooth",
              })
            }
          >
            <span aria-hidden="true">‹</span>
          </button>
        )}
        {navEdges.right && (
          <button
            type="button"
            className="bottomnav-more right"
            aria-label="顯示更多頁面"
            onClick={() =>
              bottomNavRef.current?.scrollBy({
                left: 260,
                behavior: "smooth",
              })
            }
          >
            <span aria-hidden="true">›</span>
          </button>
        )}
      </nav>
    </div>
  );
}
