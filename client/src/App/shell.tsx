import {platform} from "../platform";
// App/shell — P3 自 App.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { publicDemo } from "../public-mode";
import { PAGE_CATEGORIES, PAGES } from "../data";
import type { PageKey } from "../data";
import { isTwMarketOpen, useFavorites } from "../shared";
import { HoldingsPage, WatchlistPage } from "../pages-personal";
import type { WatchlistGroupKey } from "../pages-personal";
import { CalendarPage } from "../pages";
import type { MarketGroupKey } from "../market";
import { ReportPage } from "../report";
import { STALE, qk } from "../query-keys";
import { NAV_STATE_KEY, readPersistedJson, writePersistedJson } from "../persist";
import { TODAY_GROUPS } from "./helpers";
import type { TodayGroupKey } from "./helpers";
import { GlobalSearch, PageIcon } from "./search";
import type { SearchItem } from "./search";
import { TodayPage } from "./today";

// Heavy pages are lazy-loaded so the first paint only pays for the
// Today page; each chunk loads on first navigation to that page.
// The 深入區 detail chunk loads only after a stock is selected on
// the merged 觀察名單 page — opening that page shows the summary
// alone and pays nothing for the detail cards.
const FocusDetail = lazy(() =>
  import("../focus").then((m) => ({ default: m.FocusDetail })),
);
// 市場頁 (排行＋板塊合併，2026-12-16) and 成績頁 are lazy: neither
// chunk (boards/sectors content, pages-scores) rides the main
// bundle, so first paint only pays for 今日.
const MarketPage = lazy(() =>
  import("../market").then((m) => ({ default: m.MarketPage })),
);
const ScoresPage = lazy(() =>
  import("../pages-scores").then((m) => ({ default: m.ScoresPage })),
);
const BacktestPage = lazy(() =>
  import("../strategy").then((m) => ({ default: m.BacktestPage })),
);
const SimTradingPage = lazy(() =>
  import("../sim-trading").then((m) => ({ default: m.SimTradingPage })),
);
const AiPage = lazy(() =>
  import("../ai-page").then((m) => ({ default: m.AiPage })),
);
const WarRoomPage = lazy(() =>
  import("../war-room").then((m) => ({ default: m.WarRoomPage })),
);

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
    const parsedRaw = readPersistedJson(NAV_STATE_KEY, {
      sessionFirst: true,
    });
    if (parsedRaw == null) return null;
    const parsed = parsedRaw as Partial<PersistedNav>;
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
  // Storage unavailable; navigation just won't resume after a reload.
  writePersistedJson(
    NAV_STATE_KEY,
    { ...state, savedAt: Date.now() },
    { alsoSession: true },
  );
}

// ---------------------------------------------------------------------------
// App shell
// ---------------------------------------------------------------------------

export function App() {
  // Restored once on mount; null (first open, or last use over 4 hours
  // ago) keeps the original defaults, starting on 今日.
  const [restoredNav] = useState(loadPersistedNav);
  const [page, setPage] = useState<PageKey>(
    publicDemo && restoredNav?.page === "settings"
      ? "today"
      : (restoredNav?.page ?? "today"),
  );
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

  // 主分類（P4）：今日/資產/市場/研究/策略/設定，分類下為子頁面。
  // 公開展示無本機維護後端，不顯示設定分類。
  const categories = publicDemo
    ? PAGE_CATEGORIES.filter((c) => c.key !== "settings")
    : PAGE_CATEGORIES;
  const activeCategory =
    categories.find((c) => (c.pages as readonly string[]).includes(page)) ??
    categories[0];
  const goCategory = (category: (typeof PAGE_CATEGORIES)[number]) => {
    const first = category.pages[0];
    if (first) goPage(first as PageKey);
  };
  // 子頁提示（2026-12-26 使用者定案保留六分類，與 Space 同步）：
  // 分類按鈕標出子頁數，子頁列標明所屬分類與完整對照，避免看起來
  // 像頁面變少。公開模式 categories 已排除設定分類，對照行只列
  // 可見分類（五分類共 11 頁），不暴露設定頁。
  const pageLabel = (key: string) =>
    PAGES.find((p) => p.key === key)?.label ?? key;
  const categorySubLabels = (
    category: (typeof PAGE_CATEGORIES)[number],
  ) => category.pages.map(pageLabel).join("、");
  const visiblePageCount = categories.reduce(
    (n, c) => n + c.pages.length,
    0,
  );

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
    queryKey: qk.ledger(),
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
    queryKey: qk.predictionPreview(),
    queryFn: () => api.getPredictionPreview({}),
    enabled: !publicDemo && (page === "today" || page === "scores"),
    // Shared-snapshot consumer: same cadence as 作戰室 panel /
    // 開盤前預估 so 方法1夜盤 never lags the panel by minutes.
    staleTime: STALE.realtime,
    refetchInterval: 120 * 1000,
    placeholderData: keepPreviousData,
  });
  const dataStatus = useQuery({
    queryKey: qk.dataStatus(),
    queryFn: () => api.getDataStatus({}),
    enabled:
      !publicDemo &&
      (page === "today" || page === "holdings" || page === "watchlist"),
    staleTime: STALE.realtime,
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
      queryClient.invalidateQueries({ queryKey: qk.ledger() });
      queryClient.invalidateQueries({ queryKey: qk.dataStatus() });
      queryClient.invalidateQueries({ queryKey: qk.sectorRotation() });
      queryClient.invalidateQueries({ queryKey: qk.predictionPreview() });
      queryClient.invalidateQueries({ queryKey: qk.usMarket() });
      queryClient.invalidateQueries({ queryKey: qk.preOpenEstimate() });
      queryClient.invalidateQueries({ queryKey: qk.indexChart() });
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
      queryClient.invalidateQueries({ queryKey: qk.ledger() });
      queryClient.invalidateQueries({ queryKey: qk.dataStatus() });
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
      queryClient.invalidateQueries({ queryKey: qk.calendar() });
      queryClient.invalidateQueries({ queryKey: qk.dataStatus() });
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


  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)" }}>
      <header className="topbar">
        <div className="topbar-in">
          <div className="brand">
            我的台股<small>TAIWAN MARKET</small>
          </div>
          <nav className="topnav" aria-label="主分類">
            {categories.map((c) => (
              <button
                key={c.key}
                type="button"
                className={activeCategory.key === c.key ? "on" : ""}
                aria-current={
                  activeCategory.key === c.key ? "page" : undefined
                }
                aria-label={`${c.label}分類，共 ${c.pages.length} 個子頁：${categorySubLabels(c)}`}
                title={`${c.label}分類子頁：${categorySubLabels(c)}`}
                onClick={() => goCategory(c)}
              >
                {c.label}
                {c.pages.length > 1 && (
                  <span className="nav-count" aria-hidden="true">
                    {c.pages.length}頁
                  </span>
                )}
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

      <div className="wrap cat-subbar-wrap">
        <div className="cat-subbar">
          <span className="cat-subbar-lab">
            {activeCategory.label}分類
            <span className="cat-subbar-hint">
              子頁面（共 {activeCategory.pages.length} 頁）
              {activeCategory.pages.length > 1 ? "，點選切換：" : "："}
            </span>
          </span>
          <div
            className="seg segwrap compact"
            role="group"
            aria-label={`${activeCategory.label}分類子頁面`}
          >
            {activeCategory.pages.map((key) => {
              const p = PAGES.find((x) => x.key === key);
              if (!p) return null;
              return (
                <button
                  key={key}
                  type="button"
                  className={page === key ? "on" : ""}
                  aria-pressed={page === key}
                  aria-label={`${activeCategory.label}分類子頁：${p.label}`}
                  onClick={() => goPage(key as PageKey)}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
          <span className="cat-subbar-now" aria-live="polite">
            目前：{activeCategory.label} › {pageLabel(page)}
          </span>
        </div>
        <p className="cat-subbar-map">
          全部 {visiblePageCount} 頁都在
          {categories.length === 6 ? "六" : "五"}分類裡：
          {categories
            .map((c) => `${c.label}（${categorySubLabels(c)}）`)
            .join("｜")}
        </p>
      </div>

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
        {page === "holdings" && (
          <HoldingsPage
            ledger={ledger.data}
            refreshing={refreshing}
            quoteFetchedAt={dataStatus.data?.quote.fetchedAt ?? null}
            nowMs={nowTick}
            onGoDetail={goWatchlistDetail}
          />
        )}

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
        {page === "market" && (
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
        )}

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
        {page === "sim" && <SimTradingPage ledger={ledger.data} />}
        {!publicDemo && page === "settings" && platform.Maintenance && (
          <div className="wrap">
            <platform.Maintenance />
          </div>
        )}
        </Suspense>
      </main>

      <nav className="bottomnav" aria-label="主要頁面">
        <div
          className="bottomnav-in"
          ref={bottomNavRef}
          onScroll={updateNavEdges}
        >
          {categories.map((c) => (
            <button
              key={c.key}
              type="button"
              className={activeCategory.key === c.key ? "on" : ""}
              aria-current={
                activeCategory.key === c.key ? "page" : undefined
              }
              aria-label={`${c.label}分類，共 ${c.pages.length} 個子頁：${categorySubLabels(c)}`}
              title={`${c.label}分類子頁：${categorySubLabels(c)}`}
              onClick={() => goCategory(c)}
            >
              <span className="ic" aria-hidden="true">
                <PageIcon pageKey={c.pages[0] as PageKey} />
              </span>
              <span>
                {c.label}
                {c.pages.length > 1 && (
                  <span className="nav-count" aria-hidden="true">
                    {c.pages.length}頁
                  </span>
                )}
              </span>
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
