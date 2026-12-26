import {
  type Ctx,
  z,
} from "./runtime";
import {
  NAME_BY_SYMBOL,
  OTC_SYMBOLS,
  TW_SOURCE_LABEL,
  WATCHLIST_STOCKS,
  WATCHLIST_SYMBOLS,
  fetchJson,
  fetchMisItemsBatched,
  latestIntradaySessionDate,
  loadIntradaySession,
  marketOut,
  parseNum,
  parseTwsePrice,
  portfolioTradeOut,
  quoteHealthOut,
  quoteOut,
  round2,
  routeTwData,
  storeIntradaySession,
  taipeiNowParts,
  type RoutedTwData,
  type StoredIntradaySession,
} from "./shared-market-runtime";
import {
  TW_SUFFIX_CACHE,
  twSuffixOrder,
  tzDateIso,
} from "./shared-international";
import {
  INTRADAY_CACHE_MS,
  factorRowOut,
  meanOf,
  percentileScores,
  type FactorRowOut,
  type RawFactorRow,
  tzHm,
} from "./shared-focus-market";
import {
  storeCtx,
} from "./action-context";
import * as schema from "./schema";
import {
  and,
  desc,
  eq,
  lt,
} from "drizzle-orm";
import {
  isoAddDays,
} from "./shared-etf-history";
import { computeFactorBundle } from "./market-factor-analysis";

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export const recordDayResponse = z.object({ ok: z.literal(true), dayId: z.number() });
export const recordImprovedMantraResponse = z.object({
  ok: z.literal(true),
  id: z.number(),
});
export const deleteDayResponse = z.object({ ok: z.literal(true) });
export const resetPortfolioResponse = z.object({ ok: z.literal(true) });
export const refreshQuoteResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  quote: quoteOut.nullable(),
  quoteHealth: quoteHealthOut,
});
export const diagnoseQuoteResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  mode: z.enum(["replay", "simulate"]),
  source: z.enum(["twse_mis", "yahoo"]).nullable(),
  sourceLabel: z.string(),
  tradeDate: z.string().nullable(),
  tradeTime: z.string().nullable(),
  stale: z.boolean(),
  staleReason: z.string().nullable(),
  sessionState: z.string(),
  sessionLabel: z.string(),
  wouldAllowJudgmentOrTrade: z.boolean(),
  quoteHealth: quoteHealthOut,
});
export const refreshMarketResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  market: marketOut.nullable(),
});
export const dataStatusResponse = z.object({
  quote: z.object({
    fetchedAt: z.string().nullable(),
    tradeDate: z.string().nullable(),
    health: quoteHealthOut,
  }),
  market: z.object({
    fetchedAt: z.string().nullable(),
    tradeDate: z.string().nullable(),
  }),
  calendar: z.object({ updatedAt: z.string().nullable() }),
  intl: z.object({ fetchedAt: z.string().nullable() }),
  // Durable cache status (added 2026-12-11): how many sessions the
  // history store holds and its newest session, and when the board
  // snapshots were last computed (and for which session).
  history: z.object({
    sessions: z.number(),
    latestDate: z.string().nullable(),
  }),
  boards: z.object({
    computedAt: z.string().nullable(),
    tradeDate: z.string().nullable(),
  }),
  // Weekly-expectation snapshots (added 2026-12-11): when the
  // stored 方法6 results were last computed and the latest
  // trading date each scope was computed against.
  weekly: z.object({
    computedAt: z.string().nullable(),
    taiexAsOf: z.string().nullable(),
    twAsOf: z.string().nullable(),
    usAsOf: z.string().nullable(),
  }),
  // The one shared market snapshot （指數/期貨日夜盤/籌碼/國際/匯率）
  // every module reads; null until first built. Read from the
  // stored row only — getDataStatus never triggers a fetch.
  sharedMarket: z.object({
    snapshotAt: z.string().nullable(),
    indexAsOf: z.string().nullable(),
    txNightLabel: z.string().nullable(),
    txNightStale: z.boolean().nullable(),
  }),
});
export const sharedMarketResponse = z.object({
  snapshotAt: z.string(),
  fingerprint: z.string(),
  indexAsOf: z.string().nullable(),
  indexClose: z.number().nullable(),
  indexChangePct: z.number().nullable(),
  tx: z.object({
    month: z.string(),
    reportDate: z.string().nullable(),
    dayLast: z.number().nullable(),
    daySettle: z.number().nullable(),
    nightLast: z.number().nullable(),
    nightChangePct: z.number().nullable(),
    nightBase: z.number().nullable(),
    nightLabel: z.string().nullable(),
    nightStale: z.boolean().nullable(),
    nightUsable: z.boolean(),
    nightSource: z.string().nullable(),
    nightQuoteTime: z.string().nullable(),
    nightNote: z.string().nullable(),
    settledLabel: z.string().nullable(),
    settledLast: z.number().nullable(),
  }),
  tsmc: z.object({
    month: z.string(),
    reportDate: z.string().nullable(),
    dayLast: z.number().nullable(),
    daySettle: z.number().nullable(),
    nightLast: z.number().nullable(),
    nightChangePct: z.number().nullable(),
    nightLabel: z.string().nullable(),
    nightStale: z.boolean().nullable(),
  }),
  chips: z.object({
    date: z.string().nullable(),
    foreignYi: z.number().nullable(),
    trustYi: z.number().nullable(),
    dealerYi: z.number().nullable(),
    foreignTrustYi: z.number().nullable(),
    marginDeltaLots: z.number().nullable(),
    putCallOiRatio: z.number().nullable(),
  }),
  intl: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      date: z.string(),
      close: z.number(),
      changePct: z.number(),
    }),
  ),
  usdTwd: z
    .object({
      value: z.number(),
      changePct: z.number(),
      date: z.string(),
    })
    .nullable(),
  errors: z.array(z.string()),
});
export const portfolioTradeResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  cash: z.number(),
  trade: portfolioTradeOut.nullable(),
});
export const openingHoldingsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  cash: z.number(),
  trades: z.array(portfolioTradeOut),
});
export const recordPredictionResponse = z.object({
  ok: z.literal(true),
  id: z.number(),
});
export const lockPredictionResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  targetDate: z.string(),
  graded: z.number(),
  locked: z.boolean(),
});
export const portfolioTradeRequest = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  // The mantra ledger trades the whole watchlist since 2026-12-10
  // (user decision); the sim accounts stay on the 21 in
  // STOCK_SYMBOLS / TRADABLE_SYMBOLS.
  symbol: z.enum(WATCHLIST_SYMBOLS),
  side: z.enum(["buy", "sell"]),
  price: z.number().positive(),
  shares: z.number().int().positive().max(10000000).optional(),
  mantra: z.string().max(8).default(""),
  note: z.string().max(1000).nullable().optional(),
});

export const focusStateResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  targetPrice: z.number().nullable(),
});

// --- 當日分時走勢 (focus intraday chart, added 2026-12-11) ----------
// Yahoo Finance 1-minute bars for one watchlist Taiwan stock.
// Source policy (user 2026-12-12, TWSE-first): this stays Yahoo
// because TWSE's public intraday chart is 5-minute bars
// (getChartOhlcStatis frequency=5; verified 2026-12-12 it also
// returns "Information Data Not Found" outside a session) — there
// is no public TWSE 1-minute series, so the 1-minute chart and
// the 前十筆成交明細（分鐘版） keep Yahoo and label it. Yahoo's
// Taiwan quotes are delayed, not a real-time tick feed; the page
// says so next to the chart. Points keep only minutes Yahoo
// actually returned a close for (sparse names like 7805 stay
// sparse — nothing is forward-filled), trimmed to one session:
// the latest in the payload by default (outside trading hours
// that is the most recent session, isToday=false), or the
// requested past date for the 明細歷史回看 (period1/period2 for
// that Taipei day; Yahoo keeps ~30 days of 1-minute bars —
// verified 2026-12-12: 2026-11-13 returns its session,
// 2026-11-02 is HTTP 422). prevClose is Yahoo meta previousClose
// for the live session; for a past date it is chartPreviousClose
// (the close before that session — previousClose meta always
// describes the LATEST session and would be wrong for history).
// latest is the last returned minute close and changePct is
// measured against prevClose. Cached 60 seconds per symbol (30
// minutes for a past date — immutable) so the page's
// once-a-minute refresh does not hammer Yahoo; failures are
// never cached.
export const focusIntradayResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  // Data-source routing layer metadata: which source served the
  // bars, when the fetch completed, and whether a fallback switch
  // happened (with the reason) — the page labels all three.
  source: z.string(),
  sourceLabel: z.string(),
  fetchedAt: z.string().nullable(),
  fellBack: z.boolean(),
  fallbackReason: z.string().nullable(),
  // Asia/Taipei session date of the points (null when unavailable).
  date: z.string().nullable(),
  isToday: z.boolean(),
  prevClose: z.number().nullable(),
  latest: z.number().nullable(),
  changePct: z.number().nullable(),
  high: z.number().nullable(),
  low: z.number().nullable(),
  points: z.array(
    z.object({
      // "HH:MM" Asia/Taipei.
      time: z.string(),
      // Minutes since Taipei midnight, for the chart's x scale.
      minutes: z.number(),
      price: z.number(),
      // Shares traded that minute, when Yahoo reports it.
      volume: z.number().nullable(),
    }),
  ),
});

export type FocusIntraday = z.infer<typeof focusIntradayResponse>;
const intradayCache = new Map<string, { at: number; value: FocusIntraday }>();

/** Yahoo 1-minute intraday series for one Taiwan ticker —
 *  the routed primary leg of loadFocusIntraday (policy
 *  exception: TWSE's public intraday chart is 5-minute bars
 *  only, and there is no second 1-minute source to fall back
 *  to, so failure throws and surfaces labeled). Minute shape
 *  only — one session's { time, minutes, price, volume }
 *  points plus prevClose/latest/high/low — deliberately NOT
 *  the daily UsYearBar shape fetchYahooTwBars returns; the
 *  two helpers share only the suffix probe order and
 *  TW_SUFFIX_CACHE, never a parser. Without wantDate the
 *  latest session in the payload is kept; with wantDate
 *  (YYYY-MM-DD, Asia/Taipei) that past session. Suffixes are
 *  probed in twSuffixOrder; the first suffix yielding a
 *  non-empty session wins and is remembered. */
async function fetchYahooTwMinutes(
  symbol: string,
  name: string,
  wantDate: string | undefined,
  todayTaipei: string,
  tailFromMinute?: number,
): Promise<
  Omit<
    FocusIntraday,
    "source" | "sourceLabel" | "fetchedAt" | "fellBack" | "fallbackReason"
  >
> {
  // Taipei has no DST, so the +08:00 day window is exact.
  const rangeQuery = wantDate
    ? (() => {
        const dayStart = Math.floor(
          Date.parse(`${wantDate}T00:00:00+08:00`) / 1000,
        );
        // Tail fetch (2026-12-23 入庫）: only the minutes after the
        // last stored one download, with a 1-minute overlap.
        const p1 =
          tailFromMinute != null
            ? dayStart + Math.max(0, tailFromMinute - 1) * 60
            : dayStart;
        return `period1=${p1}&period2=${dayStart + 86400}`;
      })()
    : "range=1d";
  for (const suffix of twSuffixOrder(symbol)) {
    try {
      const payload = (await fetchJson(
        `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}${suffix}?interval=1m&${rangeQuery}`,
        15000,
      )) as {
        chart?: {
          result?: Array<{
            meta?: {
              previousClose?: number | null;
              chartPreviousClose?: number | null;
            };
            timestamp?: number[];
            indicators?: {
              quote?: Array<{
                close?: Array<number | null>;
                volume?: Array<number | null>;
              }>;
            };
          }>;
        };
      };
      const result = payload.chart?.result?.[0];
      const stamps = result?.timestamp ?? [];
      const quote = result?.indicators?.quote?.[0];
      const closes = quote?.close ?? [];
      const volumes = quote?.volume ?? [];
      type RawPoint = {
        date: string;
        minutes: number;
        time: string;
        price: number;
        volume: number | null;
      };
      const raw: RawPoint[] = [];
      for (let i = 0; i < stamps.length; i++) {
        const ts = stamps[i];
        const close = closes[i];
        if (ts == null || close == null || !Number.isFinite(close) || close <= 0) {
          continue;
        }
        const time = tzHm(ts, "Asia/Taipei");
        const [h = 0, m = 0] = time.split(":").map(Number);
        const volume = volumes[i];
        raw.push({
          date: tzDateIso(ts, "Asia/Taipei"),
          minutes: h * 60 + m,
          time,
          price: round2(close),
          volume:
            volume != null && Number.isFinite(volume) && volume >= 0
              ? volume
              : null,
        });
      }
      if (raw.length === 0) continue;
      // Keep only one session: the requested past date, else the
      // latest session in the payload. (Yahoo's period query also
      // appends one stray latest-session point — the date filter
      // drops it.)
      const date = wantDate ?? raw[raw.length - 1]?.date ?? null;
      if (date == null) continue;
      const byMinute = new Map<number, RawPoint>();
      for (const p of raw) {
        if (p.date === date) byMinute.set(p.minutes, p);
      }
      const session = [...byMinute.values()].sort(
        (a, b) => a.minutes - b.minutes,
      );
      if (session.length === 0) continue;
      // Past date: chartPreviousClose is the close before that
      // session; previousClose meta always describes the latest
      // session and would mislabel history.
      const prevRaw =
        wantDate && wantDate < todayTaipei
          ? result?.meta?.chartPreviousClose
          : (result?.meta?.previousClose ??
            result?.meta?.chartPreviousClose);
      const prevClose =
        prevRaw != null && Number.isFinite(prevRaw) && prevRaw > 0
          ? round2(prevRaw)
          : null;
      const latest = session[session.length - 1]?.price ?? null;
      const prices = session.map((p) => p.price);
      TW_SUFFIX_CACHE.set(symbol, suffix);
      return {
        ok: true,
        message: "分時資料已載入",
        symbol,
        name,
        date,
        isToday: date === todayTaipei,
        prevClose,
        latest,
        changePct:
          latest != null && prevClose != null
            ? round2(((latest - prevClose) / prevClose) * 100)
            : null,
        high: Math.max(...prices),
        low: Math.min(...prices),
        points: session.map((p) => ({
          time: p.time,
          minutes: p.minutes,
          price: p.price,
          volume: p.volume,
        })),
      };
    } catch {
      // try the next suffix
    }
  }
  throw new Error(
    wantDate
      ? `${wantDate} 無分鐘資料（可能為非交易日，或超出 Yahoo 1 分鐘線近約 30 天保存範圍）`
      : "Yahoo 1 分鐘線未回應",
  );
}

export async function loadFocusIntraday(
  symbol: string,
  wantDate?: string,
): Promise<FocusIntraday> {
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const todayTaipei = taipeiNowParts().today;
  const cacheKey = wantDate ? `${symbol}@${wantDate}` : symbol;
  const cacheMs =
    wantDate && wantDate < todayTaipei ? 30 * 60 * 1000 : INTRADAY_CACHE_MS;
  const cached = intradayCache.get(cacheKey);
  if (cached && Date.now() - cached.at < cacheMs) {
    return cached.value;
  }
  const fail = (message: string): FocusIntraday => ({
    ok: false,
    message,
    symbol,
    name,
    source: "yahoo",
    sourceLabel: TW_SOURCE_LABEL.yahoo,
    fetchedAt: null,
    fellBack: false,
    fallbackReason: null,
    date: wantDate ?? null,
    isToday: false,
    prevClose: null,
    latest: null,
    changePct: null,
    high: null,
    low: null,
    points: [],
  });
  if (wantDate && wantDate > todayTaipei) {
    return fail("歷史日期不能晚於今日。");
  }
  // Durable store (2026-12-23 入庫）: a final stored session serves
  // without downloading; a live session serves inside the 60 s
  // window; otherwise only the new tail minutes download and merge.
  const nowParts = taipeiNowParts();
  const fromStored = (
    stored: StoredIntradaySession,
  ): FocusIntraday | null => {
    const points = stored.points
      .filter((pt) => pt.price != null)
      .map((pt) => ({
        time: `${String(Math.floor(pt.minute / 60)).padStart(2, "0")}:${String(pt.minute % 60).padStart(2, "0")}`,
        minutes: pt.minute,
        price: pt.price ?? 0,
        volume: pt.volume,
      }));
    if (points.length === 0) return null;
    const latest = points[points.length - 1]?.price ?? null;
    const prices = points.map((pt) => pt.price);
    return {
      ok: true,
      message: "分時資料已載入",
      symbol,
      name,
      source: "yahoo",
      sourceLabel: TW_SOURCE_LABEL.yahoo,
      fetchedAt: new Date(stored.fetchedAt).toISOString(),
      fellBack: false,
      fallbackReason: null,
      date: stored.date,
      isToday: stored.date === todayTaipei,
      prevClose: stored.prevClose,
      latest,
      changePct:
        latest != null && stored.prevClose != null && stored.prevClose > 0
          ? round2(((latest - stored.prevClose) / stored.prevClose) * 100)
          : null,
      high: Math.max(...prices),
      low: Math.min(...prices),
      points,
    };
  };
  const storeSession = async (value: FocusIntraday): Promise<void> => {
    if (!value.date || value.points.length === 0) return;
    const lastMinute = value.points[value.points.length - 1]?.minutes ?? 0;
    const final =
      value.date < todayTaipei ||
      (value.date === todayTaipei &&
        nowParts.minutes >= 13 * 60 + 35 &&
        lastMinute >= 13 * 60 + 30);
    await storeIntradaySession(
      symbol,
      "yahoo_1m",
      value.date,
      value.prevClose,
      final,
      value.points.map((pt) => ({
        minute: pt.minutes,
        price: pt.price,
        volume: pt.volume,
        value: null,
        open: null,
        high: null,
        low: null,
        close: pt.price,
      })),
    );
  };
  if (wantDate) {
    const stored = await loadIntradaySession(symbol, "yahoo_1m", wantDate);
    if (stored && (stored.final || wantDate < todayTaipei)) {
      const value = fromStored(stored);
      if (value) {
        intradayCache.set(cacheKey, { at: Date.now(), value });
        return value;
      }
    }
  } else {
    const latestDate = await latestIntradaySessionDate(symbol, "yahoo_1m");
    const stored = latestDate
      ? await loadIntradaySession(symbol, "yahoo_1m", latestDate)
      : null;
    if (stored) {
      const sessionMayHaveAdvanced =
        stored.date < todayTaipei &&
        nowParts.dow >= 1 &&
        nowParts.dow <= 5 &&
        nowParts.minutes >= 9 * 60;
      if (
        stored.final && !sessionMayHaveAdvanced ||
        Date.now() - stored.fetchedAt < INTRADAY_CACHE_MS
      ) {
        const value = fromStored(stored);
        if (value) {
          intradayCache.set(cacheKey, { at: Date.now(), value });
          return value;
        }
      }
      if (stored.date === todayTaipei && !stored.final) {
        // Tail-only download: minutes after the last stored one.
        try {
          const lastMinute =
            stored.points[stored.points.length - 1]?.minute ?? 540;
          const tail = await fetchYahooTwMinutes(
            symbol,
            name,
            todayTaipei,
            todayTaipei,
            lastMinute,
          );
          const merged = new Map<number, FocusIntraday["points"][number]>();
          for (const pt of stored.points) {
            if (pt.price != null) {
              merged.set(pt.minute, {
                time: `${String(Math.floor(pt.minute / 60)).padStart(2, "0")}:${String(pt.minute % 60).padStart(2, "0")}`,
                minutes: pt.minute,
                price: pt.price,
                volume: pt.volume,
              });
            }
          }
          for (const pt of tail.points) merged.set(pt.minutes, pt);
          const points = [...merged.values()].sort(
            (a, b) => a.minutes - b.minutes,
          );
          const latest = points[points.length - 1]?.price ?? null;
          const prevClose = tail.prevClose ?? stored.prevClose;
          const prices = points.map((pt) => pt.price);
          const value: FocusIntraday = {
            ok: true,
            message: "分時資料已載入",
            symbol,
            name,
            source: "yahoo",
            sourceLabel: TW_SOURCE_LABEL.yahoo,
            fetchedAt: new Date().toISOString(),
            fellBack: false,
            fallbackReason: null,
            date: todayTaipei,
            isToday: true,
            prevClose,
            latest,
            changePct:
              latest != null && prevClose != null && prevClose > 0
                ? round2(((latest - prevClose) / prevClose) * 100)
                : null,
            high: Math.max(...prices),
            low: Math.min(...prices),
            points,
          };
          await storeSession(value);
          intradayCache.set(cacheKey, { at: Date.now(), value });
          return value;
        } catch {
          const value = fromStored(stored);
          if (value) return value;
        }
      }
    }
  }
  // Routed through the data-source layer: Yahoo 1-minute is the
  // primary leg by policy exception (TWSE public intraday is
  // 5-minute bars only — see the section comment); there is no
  // second 1-minute source to fall back to, so failure surfaces
  // with the source labeled.
  try {
    const routed = await routeTwData({
      primary: {
        source: "yahoo",
        label: "Yahoo Finance 1 分鐘線",
        run: () =>
          fetchYahooTwMinutes(symbol, name, wantDate, todayTaipei),
      },
    });
    const value: FocusIntraday = {
      ...routed.value,
      source: routed.source,
      sourceLabel: routed.sourceLabel,
      fetchedAt: routed.fetchedAt,
      fellBack: routed.fellBack,
      fallbackReason: routed.fallbackReason,
    };
    await storeSession(value);
    intradayCache.set(cacheKey, { at: Date.now(), value });
    return value;
  } catch (err) {
    // Source down: serve the stored session when one exists.
    const fallbackDate =
      wantDate ?? (await latestIntradaySessionDate(symbol, "yahoo_1m"));
    if (fallbackDate) {
      const stored = await loadIntradaySession(
        symbol,
        "yahoo_1m",
        fallbackDate,
      );
      if (stored) {
        const value = fromStored(stored);
        if (value) return value;
      }
    }
    return fail(
      wantDate
        ? err instanceof Error
          ? err.message
          : "歷史分鐘資料暫時無法取得，請稍後重新載入。"
        : "分時資料暫時無法取得（Yahoo 1 分鐘線未回應），請稍後重新載入。",
    );
  }
}

// --- 上下五檔委買委賣 (five-level order book, added 2026-12-12) ----
// TWSE MIS getStockInfo (the same endpoint as the live quotes):
// a = ask prices, b = bid prices, f = ask lots, g = bid lots
// (underscore-joined, best first, lots), t = data time HH:MM:SS,
// tlong = data timestamp epoch ms, d = session date. Verified
// 2026-12-12 against the user's screenshots: 6770's closing book
// matched exactly (bid 47.25×103 … 47.05×565, ask 47.30×45 …
// 47.50×156, t=13:30:00 on 2026-12-11, still served Saturday
// morning); 2330 and otc_7805 likewise. Routed through the
// data-source layer as TWSE-primary with NO Yahoo fallback —
// Yahoo has no five-level book, so failure surfaces labeled.
// MIS is an unofficial snapshot feed (~5s cadence, userDelay
// 5000): the card shows the data timestamp and, while the market
// is open, the computed delay; after the close it shows the
// final book labeled 收盤資料. History: MIS serves only the
// current book and TWSE publishes no historical five-level
// source, so closing books accumulate into order_book_snapshots
// (weekday 13:40 cron for the whole watchlist + opportunistic
// capture when the focus page reads a final book); the history
// view reads those snapshots and says when accumulation started.

const orderBookLevelOut = z.object({
  price: z.number().nullable(),
  lots: z.number().nullable(),
});

export const focusOrderBookResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  mode: z.enum(["live", "history"]),
  // Routing-layer metadata (source + fetch timestamp + fallback).
  source: z.string(),
  sourceLabel: z.string(),
  fetchedAt: z.string().nullable(),
  fellBack: z.boolean(),
  fallbackReason: z.string().nullable(),
  // Session date the book belongs to (YYYY-MM-DD).
  date: z.string().nullable(),
  // MIS data time HH:MM:SS Asia/Taipei (t field) and its epoch ms
  // (tlong) — the book's own timestamp, shown on the card.
  dataTime: z.string().nullable(),
  timestampMs: z.number().nullable(),
  // Seconds between the book timestamp and now; only meaningful
  // while the market is open (null after the close / history).
  delaySec: z.number().nullable(),
  status: z.enum([
    "live",
    "preopen",
    "closed_today",
    "prev_close",
    "history",
    "unavailable",
  ]),
  lastPrice: z.number().nullable(),
  prevClose: z.number().nullable(),
  bids: z.array(orderBookLevelOut),
  asks: z.array(orderBookLevelOut),
  bidTotalLots: z.number().nullable(),
  askTotalLots: z.number().nullable(),
  // Snapshot dates available for this symbol, newest first —
  // drives the history date picker in both modes.
  snapshotDates: z.array(z.string()),
  // History mode: when the snapshot was captured (ISO).
  capturedAt: z.string().nullable(),
});

export type FocusOrderBook = z.infer<typeof focusOrderBookResponse>;
type OrderBookLevel = z.infer<typeof orderBookLevelOut>;

type ParsedOrderBook = {
  symbol: string;
  date: string;
  dataTime: string;
  timestampMs: number | null;
  lastPrice: number | null;
  prevClose: number | null;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  bidTotalLots: number | null;
  askTotalLots: number | null;
};

function parseMisLevels(
  pricesRaw: string | undefined,
  lotsRaw: string | undefined,
): OrderBookLevel[] {
  const prices = (pricesRaw ?? "").split("_");
  const lots = (lotsRaw ?? "").split("_");
  const out: OrderBookLevel[] = [];
  for (let i = 0; i < 5; i++) {
    const price = parseTwsePrice(prices[i]);
    const lotNum = parseNum(lots[i]);
    out.push({
      price,
      lots: lotNum != null && lotNum >= 0 ? Math.round(lotNum) : null,
    });
  }
  return out;
}

function parseMisOrderBook(
  item: Record<string, string> & { trade?: { z?: string } },
): ParsedOrderBook | null {
  const symbol = item.c ?? "";
  const rawDate = item.d ?? "";
  if (!symbol || rawDate.length !== 8) return null;
  const bids = parseMisLevels(item.b, item.g);
  const asks = parseMisLevels(item.a, item.f);
  if (
    bids.every((l) => l.price == null) &&
    asks.every((l) => l.price == null)
  ) {
    return null;
  }
  const sumLots = (levels: OrderBookLevel[]): number | null => {
    const known = levels.filter((l) => l.lots != null);
    return known.length > 0
      ? known.reduce((s, l) => s + (l.lots ?? 0), 0)
      : null;
  };
  const tlong = parseNum(item.tlong);
  return {
    symbol,
    date: `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`,
    dataTime: item.t ?? "",
    timestampMs: tlong != null && tlong > 0 ? tlong : null,
    lastPrice:
      parseTwsePrice(item.z) ??
      parseTwsePrice(item.pz) ??
      parseTwsePrice(item.trade?.z),
    prevClose: parseTwsePrice(item.y),
    bids,
    asks,
    bidTotalLots: sumLots(bids),
    askTotalLots: sumLots(asks),
  };
}

const ORDER_BOOK_CACHE_MS = 10 * 1000;
const orderBookCache = new Map<
  string,
  { at: number; routed: RoutedTwData<ParsedOrderBook> }
>();

async function fetchMisOrderBook(
  symbol: string,
  explicitCtx?: Ctx,
): Promise<RoutedTwData<ParsedOrderBook>> {
  const cached = orderBookCache.get(symbol);
  if (cached && Date.now() - cached.at < ORDER_BOOK_CACHE_MS) {
    return cached.routed;
  }
  // Stored live book inside the 10 s window serves from the DB
  // (2026-12-23 入庫）; every fetched book is stored deduped by
  // symbol + session date + data time, old intraday rows pruned.
  const ctx = explicitCtx ?? storeCtx();
  if (ctx) {
    try {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.liveOrderBooks)
        .where(eq(schema.liveOrderBooks.symbol, symbol))
        .orderBy(desc(schema.liveOrderBooks.fetchedAt))
        .limit(1);
      const row = rows[0];
      if (row && Date.now() - row.fetchedAt.getTime() < ORDER_BOOK_CACHE_MS) {
        const book = JSON.parse(row.payload) as ParsedOrderBook;
        const routed: RoutedTwData<ParsedOrderBook> = {
          value: book,
          source: "twse",
          sourceLabel: TW_SOURCE_LABEL.twse,
          fetchedAt: row.fetchedAt.toISOString(),
          fellBack: false,
          fallbackReason: null,
        };
        orderBookCache.set(symbol, { at: Date.now(), routed });
        return routed;
      }
    } catch {
      // Store unreadable: fetch live as before.
    }
  }
  const ex = OTC_SYMBOLS.has(symbol) ? "otc" : "tse";
  const routed = await routeTwData<ParsedOrderBook>({
    primary: {
      source: "twse",
      label: "證交所 MIS 五檔",
      run: async () => {
        const data = (await fetchJson(
          `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${ex}_${symbol}.tw&json=1&delay=0`,
          15000,
        )) as {
          msgArray?: Array<
            Record<string, string> & { trade?: { z?: string } }
          >;
        };
        const item = (data.msgArray ?? []).find((m) => m.c === symbol);
        const book = item ? parseMisOrderBook(item) : null;
        if (!book) throw new Error("MIS 未回傳五檔資料");
        return book;
      },
    },
    // No fallback leg: Yahoo has no five-level book.
  });
  orderBookCache.set(symbol, { at: Date.now(), routed });
  const book = routed.value;
  if (ctx) {
    try {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      await db
        .insert(schema.liveOrderBooks)
        .values({
          symbol: book.symbol,
          date: book.date,
          dataTime: book.dataTime,
          payload: JSON.stringify(book),
          fetchedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            schema.liveOrderBooks.symbol,
            schema.liveOrderBooks.date,
            schema.liveOrderBooks.dataTime,
          ],
          set: { payload: JSON.stringify(book), fetchedAt: now },
        });
    } catch {
      // Best-effort store; the fetched book still serves.
    }
  }
  if (ctx) {
    try {
      const db = ctx.db<typeof schema>();
      const cutoff = isoAddDays(taipeiNowParts().today, -7);
      await db
        .delete(schema.liveOrderBooks)
        .where(lt(schema.liveOrderBooks.date, cutoff));
    } catch {
      // Prune is housekeeping only.
    }
  }
  return routed;
}

/** A book is final (storable as the session's closing snapshot)
 *  when its session is already over: a past date, or today at/
 *  after the 13:30 close — and its own data time is the closing
 *  book (<= 13:30:00), never a later after-hours update. */
function orderBookIsFinal(book: ParsedOrderBook): boolean {
  const now = taipeiNowParts();
  if (book.dataTime > "13:30:00") return false;
  if (book.date < now.today) return true;
  return book.date === now.today && now.minutes >= 13 * 60 + 30;
}

async function storeOrderBookSnapshot(
  ctx: Ctx,
  book: ParsedOrderBook,
): Promise<boolean> {
  if (!orderBookIsFinal(book)) return false;
  const db = ctx.db<typeof schema>();
  const inserted = await db
    .insert(schema.orderBookSnapshots)
    .values({
      symbol: book.symbol,
      date: book.date,
      payload: JSON.stringify({
        bids: book.bids,
        asks: book.asks,
        bidTotalLots: book.bidTotalLots,
        askTotalLots: book.askTotalLots,
        lastPrice: book.lastPrice,
        prevClose: book.prevClose,
        dataTime: book.dataTime,
        timestampMs: book.timestampMs,
      }),
      dataTime: book.dataTime,
    })
    .onConflictDoNothing()
    .returning({ id: schema.orderBookSnapshots.id });
  return inserted.length > 0;
}

async function orderBookSnapshotDates(
  ctx: Ctx,
  symbol: string,
): Promise<string[]> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select({ date: schema.orderBookSnapshots.date })
    .from(schema.orderBookSnapshots)
    .where(eq(schema.orderBookSnapshots.symbol, symbol))
    .orderBy(desc(schema.orderBookSnapshots.date))
    .limit(120);
  return rows.map((r) => r.date);
}

export async function loadFocusOrderBook(
  ctx: Ctx,
  symbol: string,
  mode: "live" | "history",
  wantDate?: string,
): Promise<FocusOrderBook> {
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const base: FocusOrderBook = {
    ok: false,
    message: "",
    symbol,
    name,
    mode,
    source: "twse",
    sourceLabel: TW_SOURCE_LABEL.twse,
    fetchedAt: null,
    fellBack: false,
    fallbackReason: null,
    date: null,
    dataTime: null,
    timestampMs: null,
    delaySec: null,
    status: "unavailable",
    lastPrice: null,
    prevClose: null,
    bids: [],
    asks: [],
    bidTotalLots: null,
    askTotalLots: null,
    snapshotDates: [],
    capturedAt: null,
  };
  const snapshotDates = await orderBookSnapshotDates(ctx, symbol).catch(
    () => [] as string[],
  );
  base.snapshotDates = snapshotDates;

  if (mode === "history") {
    const date = wantDate ?? snapshotDates[0];
    if (!date) {
      return {
        ...base,
        message:
          "尚無歷史五檔快照。證交所無公開歷史五檔來源，本站自 2026-12-12 起每個交易日收盤後累積快照，之後即可回看。",
      };
    }
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.orderBookSnapshots)
      .where(
        and(
          eq(schema.orderBookSnapshots.symbol, symbol),
          eq(schema.orderBookSnapshots.date, date),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) {
      return {
        ...base,
        date,
        message: `${date} 尚無五檔快照（快照自 2026-12-12 起每日收盤累積，該日可能在累積開始之前或當日未抓到）。`,
      };
    }
    let payload: {
      bids?: OrderBookLevel[];
      asks?: OrderBookLevel[];
      bidTotalLots?: number | null;
      askTotalLots?: number | null;
      lastPrice?: number | null;
      prevClose?: number | null;
      dataTime?: string;
      timestampMs?: number | null;
    } = {};
    try {
      payload = JSON.parse(row.payload) as typeof payload;
    } catch {
      payload = {};
    }
    return {
      ...base,
      ok: true,
      message: "歷史五檔快照已載入",
      date: row.date,
      dataTime: payload.dataTime ?? row.dataTime,
      timestampMs: payload.timestampMs ?? null,
      status: "history",
      lastPrice: payload.lastPrice ?? null,
      prevClose: payload.prevClose ?? null,
      bids: payload.bids ?? [],
      asks: payload.asks ?? [],
      bidTotalLots: payload.bidTotalLots ?? null,
      askTotalLots: payload.askTotalLots ?? null,
      capturedAt: row.capturedAt.toISOString(),
    };
  }

  try {
    const routed = await fetchMisOrderBook(symbol, ctx);
    const book = routed.value;
    // Opportunistic capture: reading a final book stores it as
    // that session's closing snapshot (idempotent).
    const stored = await storeOrderBookSnapshot(ctx, book).catch(
      () => false,
    );
    if (stored && !base.snapshotDates.includes(book.date)) {
      base.snapshotDates = [book.date, ...base.snapshotDates].sort((a, b) =>
        b.localeCompare(a),
      );
    }
    const now = taipeiNowParts();
    const status: FocusOrderBook["status"] =
      book.date < now.today
        ? "prev_close"
        : now.minutes < 9 * 60
          ? "preopen"
          : now.minutes >= 13 * 60 + 30
            ? "closed_today"
            : "live";
    return {
      ...base,
      ok: true,
      message: "五檔資料已載入",
      source: routed.source,
      sourceLabel: routed.sourceLabel,
      fetchedAt: routed.fetchedAt,
      fellBack: routed.fellBack,
      fallbackReason: routed.fallbackReason,
      date: book.date,
      dataTime: book.dataTime,
      timestampMs: book.timestampMs,
      delaySec:
        (status === "live" || status === "preopen") &&
        book.timestampMs != null
          ? Math.max(0, Math.round((Date.now() - book.timestampMs) / 1000))
          : null,
      status,
      lastPrice: book.lastPrice,
      prevClose: book.prevClose,
      bids: book.bids,
      asks: book.asks,
      bidTotalLots: book.bidTotalLots,
      askTotalLots: book.askTotalLots,
    };
  } catch (err) {
    return {
      ...base,
      message: `五檔資料暫時無法取得（${err instanceof Error ? err.message : "證交所 MIS 未回應"}），請稍後重新載入。`,
    };
  }
}

/** Daily closing snapshot for the whole watchlist via the batched
 *  MIS fetcher (small sequential batches with retry — the old
 *  single 35-channel request died whole on one reset). Run by the
 *  weekday 13:40 cron; safe to run any time — books that are not
 *  final yet are skipped, stored sessions are never rewritten
 *  (unique symbol+date, onConflictDoNothing), and a partial batch
 *  failure saves what landed and names what did not. */
export async function snapshotAllOrderBooks(
  ctx: Ctx,
): Promise<{ ok: boolean; message: string; saved: number; date: string }> {
  const now = taipeiNowParts();
  try {
    const { items, failures } = await fetchMisItemsBatched([
      ...WATCHLIST_STOCKS.map((s) => s.symbol),
    ]);
    let saved = 0;
    let seen = 0;
    let latestDate = "";
    for (const item of items) {
      const symbol = item.c ?? "";
      if (!NAME_BY_SYMBOL.has(symbol)) continue;
      const book = parseMisOrderBook(item);
      if (!book) continue;
      seen += 1;
      if (book.date > latestDate) latestDate = book.date;
      if (await storeOrderBookSnapshot(ctx, book)) saved += 1;
    }
    if (seen === 0) {
      return {
        ok: false,
        message: `證交所 MIS 未回傳五檔資料，快照未儲存${failures.length > 0 ? `（${failures.join("；")}）` : ""}`,
        saved: 0,
        date: now.today,
      };
    }
    return {
      ok: failures.length === 0,
      message: `${
        saved > 0
          ? `已儲存 ${saved} 檔 ${latestDate} 收盤五檔快照`
          : `${latestDate} 五檔快照已存在或尚未收盤，未新增`
      }${failures.length > 0 ? `；部分批次失敗：${failures.join("；")}` : ""}`,
      saved,
      date: latestDate || now.today,
    };
  } catch (err) {
    return {
      ok: false,
      message: `五檔快照失敗：${err instanceof Error ? err.message : String(err)}`,
      saved: 0,
      date: now.today,
    };
  }
}

export const dividendWriteResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
});

type FactorWeights = {
  value: number;
  quality: number;
  growth: number;
  momentum: number;
  dividend: number;
  sentiment: number;
  risk: number;
};

export const DEFAULT_FACTOR_WEIGHTS: FactorWeights = {
  value: 20,
  quality: 15,
  growth: 15,
  momentum: 20,
  dividend: 10,
  sentiment: 10,
  risk: 10,
};

const FACTOR_FAMILY_KEYS = [
  "value",
  "quality",
  "growth",
  "momentum",
  "dividend",
  "sentiment",
  "risk",
] as const;
type FactorFamilyKey = (typeof FACTOR_FAMILY_KEYS)[number];

export const factorWeightsIn = z.object({
  value: z.number().min(0).max(100),
  quality: z.number().min(0).max(100),
  growth: z.number().min(0).max(100),
  momentum: z.number().min(0).max(100),
  dividend: z.number().min(0).max(100),
  sentiment: z.number().min(0).max(100),
  risk: z.number().min(0).max(100),
});

export const factorScreenerResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOfDate: z.string(),
  bwibbuDate: z.string().nullable(),
  sentimentOk: z.boolean(),
  weightsUsed: factorWeightsIn,
  rows: z.array(factorRowOut),
});

export type FactorScreenerOut = z.infer<typeof factorScreenerResponse>;

export async function computeFactorScreener(
  ctx: Ctx,
  weights: FactorWeights,
): Promise<FactorScreenerOut> {
  const bundle = await computeFactorBundle(ctx);
  const rows = bundle.rows;

  const byFamily = (
    pick: (r: RawFactorRow) => Array<{ value: number | null; invert: boolean }>,
  ): Map<string, number | null> => {
    // Each component is percentile-ranked separately, then averaged
    // per stock over the components that exist for it.
    const first = rows[0];
    const template = first ? pick(first) : [];
    const componentMaps: Array<Map<string, number>> = [];
    for (let c = 0; c < template.length; c++) {
      componentMaps.push(
        percentileScores(
          rows.map((r) => ({
            symbol: r.symbol,
            value: pick(r)[c]?.value ?? null,
          })),
          template[c]?.invert ?? false,
        ),
      );
    }
    const out = new Map<string, number | null>();
    for (const r of rows) {
      out.set(
        r.symbol,
        meanOf(componentMaps.map((m) => m.get(r.symbol) ?? null)),
      );
    }
    return out;
  };

  const familyScores = new Map<string, Record<FactorFamilyKey, number | null>>();
  const valueMap = byFamily((r) => [
    { value: r.peForScore, invert: true },
    { value: r.pbForScore, invert: true },
    { value: r.bwYield, invert: false },
  ]);
  const momentumMap = byFamily((r) => [
    { value: r.mom20, invert: false },
    { value: r.mom60, invert: false },
    { value: r.mom120, invert: false },
  ]);
  const dividendMap = byFamily((r) => [
    { value: r.divYield, invert: false },
    { value: r.divCv != null ? -r.divCv : null, invert: false },
  ]);
  const sentimentMap = byFamily((r) => [
    { value: r.sentimentScore, invert: false },
  ]);
  const riskMap = byFamily((r) => [
    { value: r.maxDrawdownPct, invert: false },
    { value: r.beta != null ? -Math.abs(r.beta - 1) : null, invert: false },
  ]);
  for (const r of rows) {
    familyScores.set(r.symbol, {
      value: valueMap.get(r.symbol) ?? null,
      quality: null,
      growth: null,
      momentum: momentumMap.get(r.symbol) ?? null,
      dividend: dividendMap.get(r.symbol) ?? null,
      sentiment: sentimentMap.get(r.symbol) ?? null,
      risk: riskMap.get(r.symbol) ?? null,
    });
  }

  const outRows: FactorRowOut[] = rows.map((r) => {
    const scores = familyScores.get(r.symbol) ?? {
      value: null,
      quality: null,
      growth: null,
      momentum: null,
      dividend: null,
      sentiment: null,
      risk: null,
    };
    let denom = 0;
    let numer = 0;
    const familiesUsed: string[] = [];
    for (const key of FACTOR_FAMILY_KEYS) {
      const score = scores[key];
      const w = weights[key];
      if (score != null && w > 0) {
        denom += w;
        numer += score * w;
        familiesUsed.push(key);
      }
    }
    const composite =
      denom > 0 ? Math.round((numer / denom) * 10) / 10 : null;

    const unavailable: string[] = [];
    if (r.mom120 == null)
      unavailable.push(`120 日動能（歷史僅 ${r.sessions} 個交易日）`);
    if (r.atr14 == null)
      unavailable.push(
        r.market === "otc" ? "ATR（櫃買無逐日 OHLC）" : "ATR（資料不足）",
      );
    if (r.hv20 == null) unavailable.push("歷史波動率（資料不足）");
    if (r.avgVolLots20 == null) unavailable.push("流動性（成交量資料不足）");
    if (r.rsi14 == null) unavailable.push("技術指標（資料不足）");
    if (r.beta == null) unavailable.push("Beta（與指數配對不足）");
    if (r.divYield == null) unavailable.push("股息（行事曆無附金額除息紀錄）");
    if (r.sentimentScore == null)
      unavailable.push(
        bundle.sentimentOk
          ? "新聞情緒（近期無公告）"
          : "新聞情緒（AI 情緒評分未回應）",
      );
    if (r.pe == null && r.pb == null && r.bwYield == null)
      unavailable.push("價值（BWIBBU 無此股資料）");
    unavailable.push("品質（ROE／ROA 待接資料：無財報來源）");
    unavailable.push("成長（EPS／營收成長 待接資料：無財報來源）");

    const { peForScore: _pe, pbForScore: _pb, ...wire } = r;
    void _pe;
    void _pb;
    return {
      ...wire,
      familyScores: scores,
      familiesUsed,
      composite,
      unavailable,
    };
  });

  outRows.sort((a, b) => {
    if (a.composite == null && b.composite == null) return 0;
    if (a.composite == null) return 1;
    if (b.composite == null) return -1;
    return b.composite - a.composite;
  });

  return {
    ok: true,
    message: "因子 Pipeline 已計算",
    asOfDate: bundle.asOfDate,
    bwibbuDate: bundle.bwibbuDate,
    sentimentOk: bundle.sentimentOk,
    weightsUsed: weights,
    rows: outRows,
  };
}
