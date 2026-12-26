// App/today — P3 自 App.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { ACCOUNT_1_LABEL, ACCOUNT_1_SHORT, ACCOUNT_2_LABEL, ACCOUNT_2_SHORT } from "../account-labels";
import { lazy, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { usePublicSnapshot } from "../public-pages";
import type { ApiResponse } from "../api";
import { GroupBar, InfoTip, IntlIndicesCard, PageLink, PreOpenEstimateCard, MethodCallHead, chgCls, fmtInt, fmtMd, fmtPct, fmtPrice, quoteHealthLabel } from "../shared";
import type { MarketGroupKey } from "../market";
import { LatestReportLink } from "../report";
import { AskCard } from "../ask";
import { MacroReleaseCard } from "../macro-release";
import { TechChart } from "../tech-chart";
import type { TechBar } from "../tech-chart";
import { taipeiTodayIso } from "../../../server/src/shared/taipei-date";
import { STALE, qk } from "../query-keys";
import { DIRECTION_DOWN_THRESHOLD, DIRECTION_UP_THRESHOLD } from "../../../server/src/shared/constants";
import { PRED_METHODS, TODAY_GROUPS, fmtFetchedAtMinute, nextSessionLabel, slimEventDetail, weekdayLabel } from "./helpers";
import type { Ledger, PredMethodKey, TodayGroupKey } from "./helpers";

// 道氏組 lazy chunk（原在 App shell，P3 拆分後移至唯一使用者
// 本檔，避免 shell↔today 循環 import；載入時機不變）。
const DowSection = lazy(() =>
  import("../dow").then((m) => ({ default: m.DowSection })),
);

// ---------------------------------------------------------------------------
// Today page
// ---------------------------------------------------------------------------

export function TodayPage({
  ledger,
  preview,
  dataStatus,
  refreshing,
  publicDemo,
  group,
  onSelectGroup,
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
  /** Public demo build: closing-snapshot indices, no live actions. */
  publicDemo: boolean;
  /** Selected group, owned by App so legacy 道氏 links and the
   *  reload-resume state can land on the 道氏 group directly. */
  group: TodayGroupKey;
  onSelectGroup: (group: TodayGroupKey) => void;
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
    queryKey: qk.calendar(),
    queryFn: () => api.getCalendar({}),
    enabled: !publicDemo && group === "events",
  });
  const holdingsNews = useQuery({
    queryKey: qk.holdingsNews(),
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
    queryKey: qk.sectorRotation(),
    queryFn: () => api.getSectorRotation({}),
    staleTime: STALE.intraday,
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
    queryKey: qk.indexChart(),
    queryFn: () => api.getIndexChart({}),
    staleTime: STALE.intraday,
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
    queryKey: qk.dowTheory(),
    queryFn: () => api.getDowTheory({}),
    staleTime: STALE.intraday,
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
    queryKey: qk.methodForecasts(),
    queryFn: () => api.getMethodForecasts({}),
    staleTime: STALE.intraday,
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
        ? `${fmtFetchedAtMinute(dataStatus.quote.fetchedAt)} 更新`
        : "待更新";
  const srcTimeMarket = dataStatus?.market.fetchedAt
    ? `${
        dataStatus.market.tradeDate
          ? `${fmtMd(dataStatus.market.tradeDate)} 收盤・`
          : ""
      }${fmtFetchedAtMinute(dataStatus.market.fetchedAt)} 更新`
    : "待更新";
  const srcTimeIntl = dataStatus?.intl.fetchedAt
    ? `${fmtFetchedAtMinute(dataStatus.intl.fetchedAt)} 取得`
    : "待更新";
  const srcTimeCal = dataStatus?.calendar.updatedAt
    ? `${fmtFetchedAtMinute(dataStatus.calendar.updatedAt)} 更新`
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
            ? `${fmtMd(dataStatus.market.tradeDate)} 收盤（${fmtFetchedAtMinute(dataStatus?.market.fetchedAt)}）`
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
            行事曆 {fmtFetchedAtMinute(dataStatus?.calendar.updatedAt)}・國際{" "}
            {fmtFetchedAtMinute(dataStatus?.intl.fetchedAt)}・歷史{" "}
            {dataStatus?.history.sessions
              ? `${dataStatus.history.sessions} 日（最新 ${dataStatus.history.latestDate ? fmtMd(dataStatus.history.latestDate) : "—"}）`
              : "尚無"}
            ・看板{" "}
            {dataStatus?.boards.computedAt
              ? fmtFetchedAtMinute(dataStatus.boards.computedAt)
              : "尚無"}
            ・共用市場快照{" "}
            {dataStatus?.sharedMarket.snapshotAt
              ? `${fmtFetchedAtMinute(dataStatus.sharedMarket.snapshotAt)}${dataStatus.sharedMarket.txNightStale ? "（夜盤過期）" : ""}`
              : "尚無"}
            ・週期望值{" "}
            {dataStatus?.weekly.computedAt
              ? fmtFetchedAtMinute(dataStatus.weekly.computedAt)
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
                  大盤預測・下一個交易日（{`≥${DIRECTION_UP_THRESHOLD}% 偏漲、≤${DIRECTION_DOWN_THRESHOLD}% 偏跌、其餘持平`}）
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
                  <MethodCallHead
                    direction={selHead.direction}
                    probability={selHead.probability}
                    variant="hero"
                  />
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
                    ? fmtFetchedAtMinute(dataStatus.boards.computedAt)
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
