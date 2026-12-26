import {
  defineAction,
  type ActionsModule,
  z,
} from "./runtime";
import {
  marketTableResponse,
} from "./shared-prediction-engine";
import {
  etfCardsResponse,
  marketTableData,
  type EtfCards,
} from "./shared-etf-history";
import {
  beginnerResponse,
  calendarResponse,
  ensureKnownCalendarEvents,
  fetchEtfBasics,
  instBoardsResponse,
  instRadarUpdateResponse,
  loadBoardSnapshot,
  loadCalendar,
  saveBoardSnapshot,
  stockBoardsResponse,
  type BeginnerLists,
  type StockBoards,
  type YearBoards,
  yearBoardsResponse,
} from "./shared-market-boards";
import {
  stockBoardsData,
} from "./shared-simulation-engine";
import { beginnerListsData, instBoardsData, yearBoardsData } from "./market-board-queries";
import { doRefreshCalendar } from "./market-calendar-refresh";
import { etfCardsData } from "./market-etf-cards";
import { fetchHoldingsNewsItems } from "./market-report-inputs";
import { sectorRotationData } from "./market-sector-rotation";
import { updateInstRadar } from "./market-institutional-data";
import {
  sectorRotationResponse,
  type SectorRotation,
} from "./shared-focus-market";
import {
  computeInstRadar,
  instRadarResponse,
  type InstRadar,
} from "./market-boards";
import {
  computeSeasonality,
  seasonalityResponse,
  type SeasonalityOut,
} from "./backtest-model";
import {
  NAME_BY_SYMBOL,
} from "./shared-market-runtime";
import {
  DEFAULT_FACTOR_WEIGHTS,
  computeFactorScreener,
  factorScreenerResponse,
  factorWeightsIn,
  type FactorScreenerOut,
} from "./focus-market";
import {
  etfCompareOverlap,
  etfCompareOverlapResponse,
  type EtfCompareOverlap,
} from "./etf-history";

export const routesBoards = {

  getMarketTable: defineAction({
    description:
      "Returns the full latest-session quote table for one market (listed = TWSE STOCK_DAY_ALL, otc = TPEx daily quotes): code, name, close, change, change percent, volume and trade value for every traded stock, for the 行情 page and the ETF list (ETF rows are the codes starting with 00). The source files are once-a-day closing tables, so a parsed table is cached server-side and reused while it is still the latest completed session's file (or within 10 minutes of a fetch) instead of refetching the identical payload on every call.",
    request: z.object({
      market: z.enum(["listed", "otc"]),
    }),
    response: marketTableResponse,
    async handler(ctx, args): Promise<z.infer<typeof marketTableResponse>> {
      return marketTableData(ctx, args.market);
    },
  }),

  getStockBoards: defineAction({
    description:
      "Computes the per-stock model boards （連漲榜／連空榜） from the last 66 completed sessions of full-market daily quotes (TWSE MI_INDEX by date + TPEx daily quotes by date): for every listed and OTC stock, its consecutive up/down streak and a next-day up-probability from our disclosed model (own 40-session up-day base rate + 5-day momentum and 20-day-mean deviation adjustments, same weights as the index model). 連漲 = up-streak >= 2 ranked by probability, 連空 = down-streak >= 2 ranked by lowest probability; also returns the bullish-ETF list (probability >= 55%) and a validation block replaying the board rule over the last ~20 sessions (next-day excess return vs the TAIEX, hit rates). The history comes from the durable history_sessions store (only missing sessions are downloaded; stored sessions are never refetched), and the computed payload is stored in board_snapshots and served from the stored copy while it belongs to the latest completed session.",
    request: z.object({}),
    response: stockBoardsResponse,
    async handler(ctx): Promise<StockBoards> {
      return stockBoardsData(ctx);
    },
  }),

  getInstBoards: defineAction({
    description:
      "Returns the factual institutional and margin boards for the 排行 page: 連買／連賣 — per-stock consecutive sessions of net buying/selling by foreign investors (incl. dealer) plus investment trusts, from TWSE T86 (listed) and the TPEx institutional report (OTC) over the last 8 sessions, ranked by streak length then total net lots; 融資大增 — the latest session's margin-balance increase in lots per stock (TWSE MI_MARGN + TPEx margin balance table); and 今日法人買超金額排行 (topBuy) — the latest session present in the T86 / TPEx reports ranked by foreign + trust combined net buying converted to NT$ 億 at that session's close (top 10 across listed + OTC), with the foreign and trust legs split out and the stock's same-day change %; instDate is that session's date (T86 is published after the close, so before publication it is the previous trading day). All figures are exchange-published facts, no prediction.",
    request: z.object({}),
    response: instBoardsResponse,
    async handler(ctx): Promise<z.infer<typeof instBoardsResponse>> {
      return instBoardsData(ctx);
    },
  }),

  getSectorRotation: defineAction({
    description:
      "Computes the 板塊 (sector rotation) view for all 37 TWSE sector indices, live at open: each sector's 1/5/20-session returns from the official sector index closes in the 66-session full-market history (MI_INDEX by date), relative strength vs the TAIEX, an RRG-style rotation category （強勢/轉強/轉弱/弱勢 from the 5- and 20-session relative strength signs), constituent volume change (latest session vs the prior-5-session average, constituents from the official TWSE/TPEx industry classification), foreign + trust net buying summed over constituents (latest session and last 5 sessions, lots, from TWSE T86 / TPEx institutional reports), and the sector's leading / lagging stock on the latest session. Also returns the 資金流向分布 (money-flow distribution): the three institutional parties split out — foreign, investment trust, and dealers (the dealer leg is new; T86 column 11 / TPEx 3insti column 22, 自行買賣＋避險） — as per-sector net amounts in NT$ 億 (net shares × that session's close, latest session and 5-session cumulative) plus whole-market party totals over every stock in the two reports. Each sector also carries its 主要成分股 (top 8 constituents by latest-session traded value, NT$ 億) for the six-section sector cards. The computed payload is stored in board_snapshots and served from the stored copy within a 30-minute reuse window; recomputed only after that.",
    request: z.object({}),
    response: sectorRotationResponse,
    async handler(ctx): Promise<SectorRotation> {
      return sectorRotationData(ctx);
    },
  }),

  getInstRadar: defineAction({
    description:
      "Returns the 三大法人資金雷達 data: daily three-party institutional net amounts (NT$ 億, net shares x that session's close) for 30 self-built thematic sectors in 5 categories （半導體 / AI硬體 / 金融 / 傳產 / 其他）, each sector 5-15 representative constituent stocks, over the last up-to-56 completed sessions. Sources: TWSE T86 (listed) + TPEx 3insti (OTC) per-stock foreign (incl. foreign dealer desks) / investment trust / dealer （自行買賣＋避險） net shares, closes from the durable history_sessions store. Per-sector daily party splits and per-stock daily totals are aligned to the returned dates; the client derives the four-quadrant bubble coordinates (x = last-5-session net, y = 5-session mean daily flow minus prior-20-session mean). Stored sessions in inst_radar_days are final and never refetched; missing sessions are backfilled on read (first open fills ~2.5 months), and the boards batch plus a weekday 16:10 cron keep it current after each close.",
    request: z.object({}),
    response: instRadarResponse,
    async handler(ctx): Promise<InstRadar> {
      return computeInstRadar(ctx);
    },
  }),

  updateInstRadar: defineAction({
    description:
      "Refreshes the 三大法人資金雷達 store: downloads any missing sessions (up to the last 56) of TWSE T86 + TPEx 3insti constituent rows into inst_radar_days and reports stored/fetched session counts and the latest covered date. Run by the weekday 16:10 artifact-action cron after the institutional reports publish, by the boards data batch, and by the page's 更新 button; already-stored sessions are never refetched.",
    request: z.object({}),
    response: instRadarUpdateResponse,
    async handler(ctx): Promise<z.infer<typeof instRadarUpdateResponse>> {
      return updateInstRadar(ctx);
    },
  }),

  getSeasonality: defineAction({
    description:
      "Computes the 季節性 (seasonality) analysis for the TAIEX (symbol t00) or one of the watchlist stocks over complete calendar years (yearsBack 0 = all available, otherwise the most recent N complete years): per-calendar-month return statistics (mean / median / win rate / best / worst / compounded, from month-end closes), the year × month return matrix, the buy-and-hold total and annualized return over the same window, and — when at least 3 complete years exist — an exhaustive subset search returning, for each round-trip count (1 / 2 / 3 blocks of consecutive held months per year, blocks wrapping the year boundary), the month combination with the highest compounded return (months outside the combination earn 0%, zero fees), with its years-beating-buy-and-hold share and worst year. TAIEX month-end closes come from the durable TWSE MI_5MINS_HIST index_history cache (1999→, price index), with Yahoo Finance ^TWII monthly bars filling months the cache misses; stock month closes come from Yahoo Finance monthly adjclose bars cached in memory for 12 hours; every Yahoo monthly series first passes a scale-seam repair (a >±40% month whose implied factor snaps to a whole number 2–10 within 5% and whose new level persists is a split-adjustment seam, not a market move: earlier months are rescaled by that factor and the repair is disclosed in sourceNote — this fixes 0050's fabricated 2014-01 −75.47%, a seam where Yahoo applied the 2025 1:4 split only from 2014-01 on); the current incomplete month is excluded. Historical statistics only — in-sample best combinations carry overfitting risk, which the page states. Read-only: writes nothing except the index_history cache fill the strategy engine already performs.",
    request: z.object({
      symbol: z.string().min(1).max(10),
      yearsBack: z.number().int().min(0).max(40).optional(),
    }),
    response: seasonalityResponse,
    async handler(ctx, args): Promise<SeasonalityOut> {
      try {
        return await computeSeasonality(ctx, args.symbol, args.yearsBack ?? 0);
      } catch (err) {
        return {
          ok: false,
          message: `季節性計算失敗：${err instanceof Error ? err.message : String(err)}`,
          symbol: args.symbol,
          name:
            args.symbol === "t00"
              ? "加權指數"
              : (NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol),
          isIndex: args.symbol === "t00",
          sourceNote: "",
          dataFrom: null,
          dataTo: null,
          completeYears: [],
          monthStats: [],
          yearRows: [],
          buyHold: null,
          combos: [],
        };
      }
    },
  }),

  getFactorScreener: defineAction({
    description:
      "Runs the Layer-3 factor Pipeline over the watchlist (16 real holdings + 5 picks + the watch-only stocks) and returns the stock screener: per stock, the raw factors computed live from the dashboard's existing sources — momentum (20/60/120-session returns from TWSE STOCK_DAY bars; 120-day is null when the ~7-month history is too short), volatility (Wilder ATR-14, listed only since TPEx publishes no per-stock OHLC; annualized 20-session historical volatility), liquidity (20-session average volume in lots and average traded value), technicals (RSI-14 and MACD 12/26/9 from computeIndicatorSeries — the same indicator-factory implementation as the focus page, so the values agree — plus close vs MA20/MA60), risk (beta vs the TAIEX over date-aligned returns, and maximum drawdown from the engine's own drawdown analysis), dividend (trailing-12-month yield and payout stability from calendar_events ex-dividend records with amounts only; null when no such record exists), value (PE / PB / dividend yield from TWSE BWIBBU_ALL, which covers individual stocks only, so ETFs return null), and news sentiment (the daily report's MOPS-announcement AI scoring pipeline widened to all watchlist stocks; null — never 0 — when a stock has no announcement in the last 45 days or the AI did not respond). Quality (ROE/ROA) and growth (EPS/revenue growth) have no financial-statement source and are always null （待接資料）. Each of the seven scored families （價值／品質／成長／動能／股息／新聞情緒／風險） is cross-sectionally percentile-ranked across the watchlist stocks per component and averaged; the composite is the weighted mean over the families available for that stock with the caller-supplied weights (defaults 20/15/15/20/10/10/10 — an architecture demonstration, not backtest-validated), renormalized over the participating families, which are listed per row as familiesUsed. Raw factors are cached server-side for 30 minutes keyed by the latest session; scores and composites are recomputed per call. Read-only research: writes nothing, no trading advice.",
    request: z.object({
      weights: factorWeightsIn.optional(),
    }),
    response: factorScreenerResponse,
    async handler(ctx, args): Promise<FactorScreenerOut> {
      const weights = args.weights ?? DEFAULT_FACTOR_WEIGHTS;
      try {
        return await computeFactorScreener(ctx, weights);
      } catch (err) {
        return {
          ok: false,
          message: `因子 Pipeline 計算失敗：${err instanceof Error ? err.message : String(err)}`,
          asOfDate: "",
          bwibbuDate: null,
          sentimentOk: false,
          weightsUsed: weights,
          rows: [],
        };
      }
    },
  }),

  getYearBoards: defineAction({
    description:
      "Returns the 創一年新高／新低 boards: candidates are the full listed market's top 15 by trade value, top 15 gainers and top 15 losers (up to 45, picked from the 66-session full-market history); fetches each candidate's last 12 months of daily bars from the TWSE per-stock STOCK_DAY report and flags stocks whose latest close is at or above the prior 52 weeks' highest high, or at or below the lowest low. OTC candidates are excluded because TPEx publishes no working per-stock history endpoint; the candidate coverage (not an all-stock scan) is stated in the response and on the page.",
    request: z.object({}),
    response: yearBoardsResponse,
    async handler(ctx): Promise<YearBoards> {
      return yearBoardsData(ctx);
    },
  }),

  getBeginnerLists: defineAction({
    description:
      "Returns the 新手 page's two computed lists. Long-term: listed ETFs ranked by 20-day average trade value (liquidity), each with estimated scale (units outstanding from TWSE t187ap47_L × latest close), return over the fetched ~60-session window and the window's maximum drawdown, all computed from real daily quotes. Short-term: stocks passing the published screen — foreign+trust net buying for at least 3 consecutive sessions (T86 / TPEx institutional reports), close above both the 20-day and 60-day means, 20-day average trade value at least NT$50M, price at least NT$10 — computed from the same 66-session full-market history.",
    request: z.object({}),
    response: beginnerResponse,
    async handler(ctx): Promise<BeginnerLists> {
      return beginnerListsData(ctx);
    },
  }),

  getEtfData: defineAction({
    description:
      "Returns listed-ETF basics from TWSE OpenAPI t187ap47_L （上市 ETF 基本資料）: units outstanding per fund, for the ETF page to estimate scale as units × latest close. Fetched live from the TWSE OpenAPI and cached server-side for 6 hours. (TWSE's BWIBBU yield table covers individual stocks only, so no official ETF yield aggregate exists to merge.)",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      tradeDate: z.string(),
      rows: z.array(
        z.object({
          code: z.string(),
          units: z.number(),
        }),
      ),
    }),
    async handler(ctx): Promise<{
      ok: boolean;
      tradeDate: string;
      rows: Array<{ code: string; units: number }>;
    }> {
      // Durable copy first (board_snapshots "etf_basics", 6-hour
      // reuse window matching the in-memory fetch cache): the
      // t187ap47_L file changes at most daily, so a stored copy
      // inside the window is served without a download.
      const snap = await loadBoardSnapshot<{
        ok: boolean;
        tradeDate: string;
        rows: Array<{ code: string; units: number }>;
      }>(ctx, "etf_basics");
      if (
        snap &&
        snap.payload.ok &&
        snap.payload.rows.length > 0 &&
        Date.now() - snap.computedAt < 6 * 60 * 60 * 1000
      ) {
        return snap.payload;
      }
      try {
        const { tradeDate, map } = await fetchEtfBasics();
        const result = {
          ok: true,
          tradeDate,
          rows: [...map.entries()].map(([code, units]) => ({ code, units })),
        };
        if (result.rows.length > 0) {
          await saveBoardSnapshot(ctx, "etf_basics", tradeDate, result);
        }
        return result;
      } catch {
        return { ok: false, tradeDate: "", rows: [] };
      }
    },
  }),

  getEtfCards: defineAction({
    description:
      "Returns the listed+OTC ETF card list （市場頁 ETF 分組）: every TWSE-listed and TPEx-listed ETF (listedCount/otcCount split the total; category counts are multi-label and sum above it) with category tags （市值型/高股息/月配息/美股型/主動式/槓桿反向/債券/海外/主題， derived from the t187ap47_L fund type + code suffix + name/index keywords + actual dividend cadence; funds matching nothing are counted as 未歸類， never forced), latest close/change/volume (TWSE closing table; OTC from the TPEx dated daily table, no-trade funds included as dormant with their latest sampled close), estimated scale (units outstanding × close; t187ap47_L for listed, MIS disclosure units for OTC), range total returns 當日/近1月/近3月/近6月/近1年 with distributions added back simply (no reinvestment; bases aligned on weekly sampled closes with actual base dates; funds listed inside a window report since-listing with the day count, never annualized), price-only 年報酬 alongside, weekly KD(9) over sampled weekly closes (close-only approximation), the weekly-close sparkline, trailing-12-month cash-distribution yield from TWSE TWT49U (partial actual sum, labeled, under a year; 近12月無配息 when none) with frequency label, and issuer estimated NAV / premium % / previous NAV with disclosure timestamp from TWSE MIS all_etf.txt (premiumCovered/premiumDate summarize coverage; undisclosed funds are null per-field). TPEx publishes no historical ex-dividend aggregate, so OTC rows carry no yield/monthly tag and their range totals are price-only with divKnown=false (labeled 未含息）. The payload is stored in board_snapshots and served from the stored copy while it belongs to the latest session, with premium values overlaid fresh at read time; a payload whose OTC leg failed is served but never stored, so the next open retries.",
    request: z.object({}),
    response: etfCardsResponse,
    async handler(ctx): Promise<EtfCards> {
      return etfCardsData(ctx);
    },
  }),

  getEtfCompareOverlap: defineAction({
    description:
      "Returns constituent-overlap data for the ETF 比較籃 (2–4 ETF codes): per-fund coverage from the stored etf_constituents snapshots (issuer official sites, refreshed monthly — only the 16 watchlist ETFs in ETF_ISSUERS are covered; every other ETF returns covered=false with the reason, never an estimate) and, for each pair where both funds are covered, the weighted overlap Σ min(weightA, weightB) over common constituents with the common count, each side's common-weight sum, and the top 10 common holdings with both weights. Each fund carries its snapshot source and data date (dates may differ per fund). Read-only; no buy/sell advice.",
    request: z.object({
      codes: z.array(z.string().trim().min(4).max(7)).min(2).max(4),
    }),
    response: etfCompareOverlapResponse,
    async handler(ctx, args): Promise<EtfCompareOverlap> {
      return etfCompareOverlap(ctx, args.codes);
    },
  }),

  getHoldingsNews: defineAction({
    description:
      "Returns the latest MOPS major-announcement feed entries (TWSE OpenAPI t187ap04_L) that belong to the user's 16 holdings — date, time, company and subject — for the Today page's announcements section. Live exchange disclosure data, refreshed on each call.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      items: z.array(
        z.object({
          date: z.string(),
          time: z.string(),
          code: z.string(),
          name: z.string(),
          subject: z.string(),
        }),
      ),
    }),
    async handler(): Promise<{
      ok: boolean;
      message: string;
      items: Array<{
        date: string;
        time: string;
        code: string;
        name: string;
        subject: string;
      }>;
    }> {
      try {
        const items = await fetchHoldingsNewsItems();
        return { ok: true, message: "持股公告已取得", items: items.slice(0, 10) };
      } catch (err) {
        return {
          ok: false,
          message: `持股公告取得失敗：${err instanceof Error ? err.message : String(err)}`,
          items: [],
        };
      }
    },
  }),

  getCalendar: defineAction({
    description:
      "Returns the 行事曆 (calendar) events: verified known events (00878 and 00679B dividend payment day 2026-12-11, the expected 00919 Q4 dividend-amount announcement window 2026-11-30 to 12-01, the 006208 split e-vote deadline and beneficiaries' meeting, domestic market dates, international events from the official Fed / BLS / ECB / BoJ published schedules, and the 13 individual US watchlist stocks' next-quarter earnings dates (QQQ is an ETF and has no earnings date) — manual known events checked 2026-12-10 against published earnings calendars, labelled 預估 with Eastern dates and Taipei conversions) plus auto-fetched rows (TWSE + TPEx ex-dividend/ex-rights forecasts, MOPS investor-conference announcements with date, time and venue, and the US tickers' declared dividend ex-dates from Yahoo Finance chart events), sorted by date. Only upcoming events and those that ended within the last 7 days (Asia/Taipei) are returned — older events are deleted on refresh. Events carry a related stock symbol when they belong to one security.",
    request: z.object({}),
    response: calendarResponse,
    async handler(ctx): Promise<z.infer<typeof calendarResponse>> {
      await ensureKnownCalendarEvents(ctx);
      return loadCalendar(ctx);
    },
  }),

  refreshCalendar: defineAction({
    description:
      "Refreshes the calendar's auto events from public sources — TWSE OpenAPI TWT48U_ALL and TPEx OpenAPI ex-right forecast tables (upcoming ex-dividend / ex-rights dates with cash dividend per share), the MOPS daily major-news feed via TWSE OpenAPI t187ap04_L (investor-conference announcements parsed for date, time and venue), and Yahoo Finance chart events=div,split for the 14 US watchlist tickers (declared dividend ex-dates with amounts, verified feasible 2026-12-10) — replacing the previous TAIWAN auto rows only (US auto rows are insert-if-missing), ensures the verified known events (dividend payment days, 00919 announcement window, 006208 meetings, Fed/BLS/ECB/BoJ schedule events, US earnings-date estimates) exist, and deletes every event — all categories, known and auto alike — whose last day is more than 7 days past (Asia/Taipei), keeping the last 7 days for looking back; pruned events are never re-inserted by later refreshes. The scheduled warmup and closing data batch run the same refresh, so they prune too. Returns the full calendar.",
    request: z.object({}),
    response: calendarResponse,
    async handler(ctx): Promise<z.infer<typeof calendarResponse>> {
      const result = await doRefreshCalendar(ctx);
      ctx.invalidateQueries();
      return result;
    },
  }),
} satisfies ActionsModule;
