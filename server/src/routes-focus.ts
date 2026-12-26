import {
  defineAction,
  type ActionsModule,
  z,
} from "./runtime";
import {
  focusIntradayResponse,
  focusOrderBookResponse,
  focusStateResponse,
  loadFocusIntraday,
  loadFocusOrderBook,
  snapshotAllOrderBooks,
  type FocusIntraday,
  type FocusOrderBook,
} from "./focus-market";
import * as schema from "./schema";
import {
  and,
  desc,
  eq,
  isNull,
  notInArray,
} from "drizzle-orm";
import {
  HOLDING_SYMBOLS,
  NAME_BY_SYMBOL,
  OTC_SYMBOLS,
  TW_SOURCE_LABEL,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  focusDetailResponse,
  loadFocusDetail,
  type FocusDetail,
} from "./market-common";
import {
  loadStockScreens,
  loadTwseBoards,
  loadWatchlistAdditions,
  stockScreensResponse,
  twseBoardsResponse,
  type StockScreens,
  type TwseBoards,
} from "./etf-history";
import {
  focusFundamentalsResponse,
  focusTwseExtrasResponse,
  loadFocusFundamentals,
  loadFocusTwseExtras,
  type FocusFundamentals,
  type FocusTwseExtras,
} from "./shared-fundamentals";
import {
  earningsCommentaryCardResponse,
  earningsCommentaryGenerateResponse,
  earningsPreviewResponse,
  focusEtfDetailResponse,
  focusPeerComparisonResponse,
  focusThesisResponse,
  generateEarningsCommentary,
  loadEarningsCommentaryCard,
  loadEarningsPreview,
  loadFocusEtfDetail,
  loadFocusPeerComparison,
  loadFocusThesis,
  recordSimRecommendation,
  thesisDateField,
  thesisWriteResponse,
  type EarningsCommentaryCard,
  type EarningsPreview,
  type FocusEtfDetail,
  type FocusPeerComparison,
  type FocusThesis,
} from "./fundamentals";

export const routesFocus = {

  getFocus: defineAction({
    description:
      "Returns the merged 觀察名單 page's saved 深入區 selection state: the last-selected stock (one of the watchlist symbols — 16 real holdings + 5 picks + the watch-only names; defaults to 0050 before anything is saved) and its user-set target price, if any.",
    request: z.object({}),
    response: focusStateResponse,
    async handler(ctx): Promise<z.infer<typeof focusStateResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.focusState)
        .where(eq(schema.focusState.id, 1))
        .limit(1);
      const saved = rows[0]?.symbol;
      const symbol =
        saved && NAME_BY_SYMBOL.has(saved) ? saved : "0050";
      const t = await db
        .select()
        .from(schema.focusTargets)
        .where(eq(schema.focusTargets.symbol, symbol))
        .limit(1);
      return {
        ok: true,
        message: "深入區選取設定已載入",
        symbol,
        targetPrice: t[0]?.targetPrice ?? null,
      };
    },
  }),

  setFocusSymbol: defineAction({
    description:
      "Saves which of the watchlist stocks is selected for the 深入區 on the merged 觀察名單 page, so the last selection is recorded (the page itself always opens summary-only and does not auto-expand the 深入區). Rejects symbols outside the watchlist.",
    request: z.object({ symbol: z.string().min(1).max(10) }),
    response: focusStateResponse,
    async handler(ctx, args): Promise<z.infer<typeof focusStateResponse>> {
      if (!NAME_BY_SYMBOL.has(args.symbol)) {
        return {
          ok: false,
          message: "只能從觀察名單中選擇深入區標的。",
          symbol: args.symbol,
          targetPrice: null,
        };
      }
      const db = ctx.db<typeof schema>();
      const now = new Date();
      await db
        .insert(schema.focusState)
        .values({ id: 1, symbol: args.symbol, updatedAt: now })
        .onConflictDoUpdate({
          target: schema.focusState.id,
          set: { symbol: args.symbol, updatedAt: now },
        });
      const t = await db
        .select()
        .from(schema.focusTargets)
        .where(eq(schema.focusTargets.symbol, args.symbol))
        .limit(1);
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `深入區標的已切換為 ${args.symbol}`,
        symbol: args.symbol,
        targetPrice: t[0]?.targetPrice ?? null,
      };
    },
  }),

  setFocusTarget: defineAction({
    description:
      "Sets (or clears, with targetPrice=null) the user-entered profit target price for one watchlist stock in the 深入區. Stored per symbol in focus_targets; never seeded — a target exists only when the user saves one.",
    request: z.object({
      symbol: z.string().min(1).max(10),
      targetPrice: z.number().positive().max(1000000).nullable(),
    }),
    response: focusStateResponse,
    async handler(ctx, args): Promise<z.infer<typeof focusStateResponse>> {
      if (!NAME_BY_SYMBOL.has(args.symbol)) {
        return {
          ok: false,
          message: "只能為觀察名單中的股票設定目標價。",
          symbol: args.symbol,
          targetPrice: null,
        };
      }
      const db = ctx.db<typeof schema>();
      if (args.targetPrice == null) {
        await db
          .delete(schema.focusTargets)
          .where(eq(schema.focusTargets.symbol, args.symbol));
      } else {
        const now = new Date();
        await db
          .insert(schema.focusTargets)
          .values({
            symbol: args.symbol,
            targetPrice: args.targetPrice,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: schema.focusTargets.symbol,
            set: { targetPrice: args.targetPrice, updatedAt: now },
          });
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        message:
          args.targetPrice == null
            ? "目標價已清除"
            : `目標價已儲存：${args.targetPrice}`,
        symbol: args.symbol,
        targetPrice: args.targetPrice,
      };
    },
  }),

  getFocusDetail: defineAction({
    description:
      "Returns the 深入區 deep view for one of the watchlist stocks, all live: the latest MIS quote; daily bars (listed: TWSE STOCK_DAY OHLC + volume for ~14 months; OTC names: closes from TPEx daily quotes, since TPEx has no working per-stock OHLC endpoint — flagged via ohlc=false), each bar carrying MA5/10/20/60 and the per-bar KD / RSI / MACD series for the chart's sub-panels; the latest KD / RSI / MACD / MA5 / MA20 / MA60 / Bollinger values with the same five indicator votes the method-3 model uses; institutional (foreign + trust) net buy/sell in lots for the last 8 sessions with buy/sell streaks (TWSE T86 / TPEx 3insti); the latest margin balance and its day change; the per-stock model's next-day up-probability (same disclosed model as the 排行 boards); the stock's recent MOPS major announcements; its calendar events (e.g. ex-dividend dates); the user's saved target price for it; and its nearest support / resistance levels (scanSrVol over the stock's own completed bars: last 120 sessions' swing highs/lows clustered by price, distances vs the live quote when one exists else the latest close; close-only histories cluster close pivots, nothing reconstructed). Read-only with respect to the simulation ledger, prediction locks, daily records and mantra stats.",
    request: z.object({ symbol: z.string().min(1).max(10) }),
    response: focusDetailResponse,
    async handler(ctx, args): Promise<FocusDetail> {
      if (!NAME_BY_SYMBOL.has(args.symbol)) {
        return {
          ok: false,
          message: "深入區標的必須是觀察名單之一。",
          symbol: args.symbol,
          name: args.symbol,
          market: "listed",
          isRealHolding: false,
          quote: null,
          bars: [],
          ohlc: false,
          historyNote: "",
          indicators: null,
          inst: null,
          margin: null,
          model: null,
          news: [],
          events: [],
          targetPrice: null,
          supportResistance: null,
        };
      }
      try {
        return await loadFocusDetail(ctx, args.symbol);
      } catch {
        // Last-resort guard: any unexpected failure in the assembly
        // still returns the ok=false payload (the page shows the
        // "暫時無法取得" card with a reload button) instead of an
        // action error the focus page cannot render.
        return {
          ok: false,
          message: "深入區資料暫時無法取得，請稍後重新整理。",
          symbol: args.symbol,
          name: NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol,
          market: OTC_SYMBOLS.has(args.symbol) ? "otc" : "listed",
          isRealHolding: HOLDING_SYMBOLS.has(args.symbol),
          quote: null,
          bars: [],
          ohlc: false,
          historyNote: "",
          indicators: null,
          inst: null,
          margin: null,
          model: null,
          news: [],
          events: [],
          targetPrice: null,
          supportResistance: null,
        };
      }
    },
  }),

  getFocusIntraday: defineAction({
    description:
      "Returns the 分時走勢 1-minute bars for one watchlist Taiwan stock in the 深入區 (chart + 前十筆成交明細分鐘版）, routed through the Taiwan data-source layer: Yahoo Finance 1-minute bars are the primary leg by policy exception (TWSE's public intraday chart is 5-minute bars only; the response carries source/sourceLabel/fetchedAt/fellBack so the page labels the source). Without date: the latest session (today intraday, or the most recent completed session outside trading hours with isToday=false). With date (YYYY-MM-DD): that past session's minute bars for the 明細歷史回看 (Yahoo keeps ~30 days of 1-minute bars; older or non-session dates return ok=false with the reason). Points carry only minutes Yahoo actually returned a close for (sparse names stay sparse, never forward-filled). prevClose is the close before the returned session, latest its last minute close, changePct latest vs prevClose. Yahoo Taiwan quotes are delayed, not a real-time tick feed — the page states that. Cached 60 seconds (30 minutes for a past date); failures return ok=false with no points, never invented prices. Read-only.",
    request: z.object({
      symbol: z.string().min(1).max(10),
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    }),
    response: focusIntradayResponse,
    async handler(_ctx, args): Promise<FocusIntraday> {
      if (!NAME_BY_SYMBOL.has(args.symbol)) {
        return {
          ok: false,
          message: "深入區標的必須是觀察名單之一。",
          symbol: args.symbol,
          name: args.symbol,
          source: "yahoo",
          sourceLabel: TW_SOURCE_LABEL.yahoo,
          fetchedAt: null,
          fellBack: false,
          fallbackReason: null,
          date: args.date ?? null,
          isToday: false,
          prevClose: null,
          latest: null,
          changePct: null,
          high: null,
          low: null,
          points: [],
        };
      }
      return loadFocusIntraday(args.symbol, args.date);
    },
  }),

  getFocusOrderBook: defineAction({
    description:
      "Returns the 上下五檔委買委賣 (five-level order book) for one watchlist Taiwan stock in the 深入區, routed through the Taiwan data-source layer with TWSE MIS as primary and no Yahoo fallback (Yahoo has no five-level book). mode=live fetches the current MIS book (a/b/f/g fields, lots) with its own data timestamp (t + tlong), a computed delaySec while the market is open, and a status (live/preopen/closed_today/prev_close) so the page labels post-close books as 收盤資料； reading a final book also stores it as that session's closing snapshot. mode=history reads the stored closing snapshot for date (default: latest available) — TWSE publishes no historical five-level source, so history accumulates from daily snapshots starting 2026-12-12; snapshotDates lists what is available for the picker. Taiwan stocks only (US names have no book source here).",
    request: z.object({
      symbol: z.string().min(1).max(10),
      mode: z.enum(["live", "history"]).default("live"),
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    }),
    response: focusOrderBookResponse,
    async handler(ctx, args): Promise<FocusOrderBook> {
      if (!NAME_BY_SYMBOL.has(args.symbol)) {
        return {
          ok: false,
          message: "深入區標的必須是觀察名單之一（五檔僅台股）。",
          symbol: args.symbol,
          name: args.symbol,
          mode: args.mode,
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
      }
      return loadFocusOrderBook(ctx, args.symbol, args.mode, args.date);
    },
  }),

  snapshotOrderBooks: defineAction({
    description:
      "Stores today's closing five-level order-book snapshot for every watchlist Taiwan stock (one TWSE MIS request for the whole watchlist) into order_book_snapshots, building the 歷史五檔 history that TWSE does not publish. Run by the weekday 13:40 Asia/Taipei cron after the close; safe to run any time — books that are not final yet are skipped and already-stored sessions are never rewritten. Returns how many snapshots were newly saved.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      saved: z.number(),
      date: z.string(),
    }),
    async handler(ctx) {
      const result = await snapshotAllOrderBooks(ctx);
      if (result.saved > 0) ctx.invalidateQueries();
      return result;
    },
  }),


  getTwseBoards: defineAction({
    description:
      "Returns the 證交所 official-data boards for the 排行 page, read from the local twse_* history store (latest OpenAPI snapshot auto-synced when the store is behind; stored rows served offline when TWSE is unreachable): 估值榜 low-PE top 10 and high-dividend-yield top 10 (BWIBBU, listed ordinary shares only — ETFs are not in BWIBBU and the payload carries the universe count so the page can say so), 融資增減排行 margin-balance increase top 10 and decrease top 10 in lots with short balance and 券資比 (MI_MARGN), and 月營收年增排行 revenue YoY top 10 with MoM and cumulative YoY (t187ap05_L, revenue month labeled). Every section carries its data date; progress reports how much history the background backfill has stored per dataset (sessions/months, earliest–latest, codes, cursor, target). Listed market only; TPEx is not covered in this batch.",
    request: z.object({}),
    response: twseBoardsResponse,
    async handler(ctx): Promise<TwseBoards> {
      return loadTwseBoards(ctx);
    },
  }),

  getStockScreens: defineAction({
    description:
      "Returns the four 選股篩選 screens beside the 排行 page 事實榜， computed from the same stores the fact boards read: 價值 (BWIBBU listed ordinary shares only, ETFs not in BWIBBU, latest snapshot; 0 < PE ≤ maxPE, dividend yield ≥ minYield%, PB ≤ maxPB, sorted by yield — the three thresholds are user-adjustable via the optional maxPE/minYield/maxPB arguments, defaults 12/5/2, out-of-range values fall back to the default for that leg, and the thresholds actually applied are returned as valueThresholds), 成長 (t187ap05_L monthly revenue YoY ≥ 50% and cumulative YoY ≥ 30% with monthly revenue ≥ NT$100M and latest cumulative EPS > 0 from t187ap06_L — cumulative EPS is a positivity gate, and cumulative-EPS YoY versus the same quarter last year (MOPS-backfilled history) is shown as a candidate metric, never presenting the cumulative level itself as growth), 品質 (listed general-industry cumulative gross margin 30–95%, derived ROE = PB ÷ PE ≥ 15% latest and ≥ 10% at three stored valuation dates ~60/120 sessions back, cumulative EPS > 0 — labeled 推估 ROE because the site holds no balance-sheet ROE source), and 主題掃描 (non-composite sectors categorized 強勢/轉強 with positive 5-session three-party net inflow from the 板塊 page's sector-rotation/money-flow computation, top 3 sectors by inflow, candidates their top-4 constituents by latest traded value). Each section carries the qualifying total, universe, source note and data date, plus top-10 candidates with key numbers and whether each is already on the core watchlist or already added from a screen. Candidate lists only: no buy/sell advice, buy points, target prices, or price predictions.",
    request: z.object({
      maxPE: z.number().optional(),
      minYield: z.number().optional(),
      maxPB: z.number().optional(),
    }),
    response: stockScreensResponse,
    async handler(ctx, args): Promise<StockScreens> {
      return loadStockScreens(ctx, args);
    },
  }),

  addToWatchlistFromScreen: defineAction({
    description:
      "Adds one 選股篩選 candidate to the user's 篩選加入觀察股 list (watchlist_additions) so it appears in the 觀察名單 page's 篩選加入 section and can hold a 論點 via saveThesis. The code must exist in the site's valuation, revenue, or income-statement stores (name and market are resolved server-side from those rows, never trusted from the client). A code already on the core watchlist or already added returns ok with already=true and writes nothing. Added names deliberately do not enter sim trading, the mantra pick pool, signal lights, or any locked-record computation — those keep deriving from the core watchlist unchanged.",
    request: z.object({
      code: z.string().trim().min(1).max(10),
      screen: z.enum(["value", "growth", "quality", "theme"]),
    }),
    response: z.object({
      ok: z.boolean(),
      already: z.boolean(),
      message: z.string(),
      code: z.string(),
      name: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const coreName = NAME_BY_SYMBOL.get(args.code);
      if (coreName) {
        return {
          ok: true,
          already: true,
          message: `${coreName}（${args.code}）已在觀察名單中，可直接去論點卡建立論點。`,
          code: args.code,
          name: coreName,
        };
      }
      const existing = await db
        .select()
        .from(schema.watchlistAdditions)
        .where(eq(schema.watchlistAdditions.code, args.code))
        .limit(1);
      if (existing[0]) {
        return {
          ok: true,
          already: true,
          message: `${existing[0].name}（${args.code}）已加入觀察名單，可去論點卡建立論點。`,
          code: args.code,
          name: existing[0].name,
        };
      }
      // Resolve name/market from the stores the screens read.
      const val = await db
        .select()
        .from(schema.twseValuationDaily)
        .where(eq(schema.twseValuationDaily.code, args.code))
        .orderBy(desc(schema.twseValuationDaily.date))
        .limit(1);
      const inc = await db
        .select()
        .from(schema.fundIncomeQuarterly)
        .where(eq(schema.fundIncomeQuarterly.code, args.code))
        .orderBy(
          desc(schema.fundIncomeQuarterly.year),
          desc(schema.fundIncomeQuarterly.quarter),
        )
        .limit(1);
      const rev = await db
        .select()
        .from(schema.twseRevenueMonthly)
        .where(eq(schema.twseRevenueMonthly.code, args.code))
        .orderBy(desc(schema.twseRevenueMonthly.yearMonth))
        .limit(1);
      const name = val[0]?.name || inc[0]?.name || rev[0]?.name || "";
      if (!name) {
        return {
          ok: false,
          already: false,
          message: `查不到代號 ${args.code} 的公司資料，無法加入觀察名單。`,
          code: args.code,
          name: "",
        };
      }
      const market =
        inc[0]?.market === "otc" || rev[0]?.market === "otc"
          ? "otc"
          : "listed";
      await db.insert(schema.watchlistAdditions).values({
        code: args.code,
        name,
        market,
        sourceScreen: args.screen,
        addedAt: new Date(),
      });
      ctx.invalidateQueries();
      return {
        ok: true,
        already: false,
        message: `已將 ${name}（${args.code}）加入觀察名單。下一步：去論點卡建立論點，寫下你自己的判斷與失效條件。`,
        code: args.code,
        name,
      };
    },
  }),

  removeWatchlistAddition: defineAction({
    description:
      "Removes one 篩選加入觀察股 from watchlist_additions (the 觀察名單 page's 篩選加入 section). A saved 論點 for the code is kept in the theses tables and reappears if the code is added again; the core watchlist is never touched.",
    request: z.object({ code: z.string().trim().min(1).max(10) }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.watchlistAdditions)
        .where(eq(schema.watchlistAdditions.code, args.code))
        .limit(1);
      if (!rows[0]) {
        return { ok: false, message: "這檔不在篩選加入的觀察股名單中。" };
      }
      await db
        .delete(schema.watchlistAdditions)
        .where(eq(schema.watchlistAdditions.code, args.code));
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `已將 ${rows[0].name}（${args.code}）移出篩選加入的觀察股。`,
      };
    },
  }),

  getWatchlistAdditions: defineAction({
    description:
      "Returns the 篩選加入觀察股 list (watchlist_additions, oldest first) for the 觀察名單 page section: code, name, market, which of the four 選股篩選 screens it came from, and the date added (Asia/Taipei). Empty until the user adds a screen candidate from the 排行 page.",
    request: z.object({}),
    response: z.object({
      additions: z.array(
        z.object({
          code: z.string(),
          name: z.string(),
          market: z.string(),
          sourceScreen: z.string(),
          addedDate: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      return { additions: await loadWatchlistAdditions(ctx) };
    },
  }),

  getFocusTwseExtras: defineAction({
    description:
      "Returns the 證交所 official-data extras for one watchlist stock in the 深入區, read from the local twse_* history store (latest snapshot auto-synced when behind): valuation line (PE / dividend yield / PB from BWIBBU with data date and how many stored days of history this code has), the 融資融券 chips card numbers (margin balance, day change in lots, short balance, 券資比 from MI_MARGN), and the latest monthly revenue line (revenue in NT$ 億， YoY/MoM/cumulative YoY from t187ap05_L for listed names / 櫃買中心 mopsfin_t187ap05_O for OTC names, with the revenue month). ETFs have no BWIBBU valuation or monthly revenue, and TPEx names have no BWIBBU/MI_MARGN coverage in this batch — those return null with an explicit 缺資料 note, never a substitute column.",
    request: z.object({ symbol: z.string().min(1).max(10) }),
    response: focusTwseExtrasResponse,
    async handler(ctx, args): Promise<FocusTwseExtras> {
      return loadFocusTwseExtras(ctx, args.symbol);
    },
  }),

  getFocusFundamentals: defineAction({
    description:
      "Returns the 基本面三圖 data for one watchlist stock in the 深入區, read from the local store (latest snapshots auto-synced when stale): 近三年月營收 points (months 1–12 × last three years, revenue in NT$ 億 with YoY, plus the latest month's three-year comparison; listed 證交所 t187ap05_L / OTC 櫃買中心 mopsfin_t187ap05_O), and the last 12 quarters of single-quarter gross margin % （營業毛利淨額÷營業收入， general-industry 綜合損益表 t187ap06_*_ci only — financial-industry variants have no gross-profit column and return an explicit 缺資料 note) and single-quarter EPS in TWD/share （基本每股盈餘 from all six industry variants). Published income-statement amounts are cumulative year-to-date, so single-quarter figures subtract the previous quarter of the same year and are null until that quarter is stored — cumulative numbers are never presented as single-quarter (the latest cumulative EPS/margin are returned separately, labeled). The latest month/quarter comes from the 證交所/櫃買 OpenAPI syncs and 近三年 history is backfilled from the 公開資訊觀測站 (MOPS) summary tables into the local store (backfillFundamentalsHistory; stored periods never refetched) — the history field reports coverage progress while the backfill is still filling; only stored periods are returned. Financial-industry names （金控 etc.) appear in the monthly-revenue table on a net-revenue basis (financialNote states it) and have EPS but no gross margin. ETFs have no 財報 or monthly revenue and return 缺資料 notes. Every section carries its source and data date.",
    request: z.object({ symbol: z.string().min(1).max(10) }),
    response: focusFundamentalsResponse,
    async handler(ctx, args): Promise<FocusFundamentals> {
      return loadFocusFundamentals(ctx, args.symbol);
    },
  }),

  getFocusEtfDetail: defineAction({
    description:
      "Returns the seven ETF-only sections for one ETF in the 觀察名單深入區 (ordinary shares return isEtf=false with empty sections; the client mounts these cards only for 00-prefixed symbols): 成分股明細 (top 10 holdings + weights + industry distribution from the stored etf_constituents snapshots — issuer official sites refreshed monthly, industry from the official TWSE/TPEx company tables), 配息紀錄 (Yahoo Finance chart dividend-event history merged with upcoming calendar ex-dividend forecasts, trailing-12-month cash/count, inferred frequency, trailing yield estimate), 淨值與折溢價 (current issuer estimated NAV / premium % / previous NAV / units from TWSE MIS all_etf.txt, plus ~3 years of daily NAV + premium history from TWSE ETF e添富 for listed ETFs — OTC bond ETFs state the history gap), 績效表現 (1/3/5-year total return from Yahoo adjclose with annualised figures and actual covered years; benchmark diff vs ^GSPC/^NDX where that is the real tracking index, vs 加權指數 ^TWII labelled 對照基準 for Taiwan equity ETFs whose custom indices have no Yahoo series, none for bond ETFs), 費用率 (no TWSE/Yahoo aggregate source exists — returns nulls with an explicit 缺資料 note pointing at the prospectus fee tiers and SITCA expense ratios, never a substitute), 追蹤誤差 (approximation: annualised stdev of daily ETF-vs-benchmark return differences over the last year, labelled 近似 with its口徑 limits), and 基金規模變化 (current scale + last-12-months monthly scale from e添富 for listed ETFs, units outstanding and day change from MIS). Tracking-index name and listing date come from TWSE t187ap47_L. Every section carries source and data date; missing data is null with a reason. Read-only; no buy/sell advice.",
    request: z.object({ symbol: z.string().min(1).max(10) }),
    response: focusEtfDetailResponse,
    async handler(ctx, args): Promise<FocusEtfDetail> {
      return loadFocusEtfDetail(ctx, args.symbol);
    },
  }),

  getFocusPeerComparison: defineAction({
    description:
      "Returns the 同業比較 (peer comparison) card data for one Taiwan ordinary share in the 觀察名單深入區: the target row first plus 3–6 peers from the same market only （上市/上櫃 never mixed), chosen business-model first via a curated subgroup per watchlist stock （晶圓代工/封測, IC 設計, 電子代工, 金控, 貨櫃航運, 散熱, 電源, 記憶體, 網通設備…; same-industry market-cap-closest fallback), validated at read time against the official company basic-data tables (t187ap03_L / mopsfin_t187ap03_O, which also supply each row's official industry and shares outstanding). Columns: PE / PB / cash dividend yield from the BWIBBU store (listed only — OTC cells stay null with the reason), latest monthly revenue (NT$ 億） and YoY from the revenue store (t187ap05_L / mopsfin_t187ap05_O), single-quarter gross margin % and EPS for the last 12 stored quarters derived exactly like the 基本面三圖 (cumulative minus previous cumulative, null with a reason when the previous quarter is not stored — cumulative is never shown as single-quarter), and market cap = shares outstanding × latest close (whole-market daily-close table, Yahoo daily bars fallback, source labeled per row). Statistics (max / Q3 / median / Q1 / min, linear-interpolation quartiles, target + peers, missing excluded) cover the comparable metrics per quarter where applicable; revenue and market cap carry no statistics. Every metric carries source and data date; missing cells are null with a reason, never zero-filled. ETFs return isEtf with no rows (the client does not mount the card for them); US tickers have no 深入區 and never call this. Read-only apart from the existing latest-snapshot syncs; no buy/sell advice.",
    request: z.object({ symbol: z.string().min(1).max(10) }),
    response: focusPeerComparisonResponse,
    async handler(ctx, args): Promise<FocusPeerComparison> {
      return loadFocusPeerComparison(ctx, args.symbol);
    },
  }),

  getEarningsCommentary: defineAction({
    description:
      "Returns the 財報短評 (post-earnings commentary) card data for one Taiwan ordinary share in the 觀察名單深入區, beside the 基本面三圖: the latest stored quarter (label + 綜合損益表出表日期）, whether a commentary can be generated, whether the latest published quarter still needs one (no commentary yet for that quarter, or its numbers changed since the newest commentary — the card then prompts 財報已公布，可產生短評， naming a passed 行事曆 法說會/財報 event for the symbol when the calendar holds one), that calendar event, and the stored commentaries (newest plus history, each with its three sections 變了什麼/與預期差在哪/接下來看什麼， fact lines, sources with data dates, and generation time). Read-only; generation is a separate user-triggered action, never automatic. ETFs return isEtf with no rows (the client does not mount the card — funds have no 季報）; US tickers have no 深入區 and never call this.",
    request: z.object({ symbol: z.string().min(1).max(10) }),
    response: earningsCommentaryCardResponse,
    async handler(ctx, args): Promise<EarningsCommentaryCard> {
      return loadEarningsCommentaryCard(ctx, args.symbol);
    },
  }),

  generateEarningsCommentary: defineAction({
    description:
      "Generates and stores one 財報短評 for the latest stored quarter of a Taiwan ordinary share, only when the user presses the button on the 財報短評 card in the 觀察名單深入區. Facts come solely from the 基本面三圖 loader (single-quarter gross margin / EPS derived cumulative-minus-previous-cumulative, null with the reason when the previous quarter is not stored; latest monthly revenue + YoY; previous-quarter / year-ago-quarter / previous-month comparisons when stored) and the 行事曆 store, then ctx.inference — the same mechanism as 問一問 — writes ≤300 字 in three sections （變了什麼 / 與預期差在哪 / 接下來看什麼）. Every number must already appear in the gathered facts (checked server-side; on mismatch, advice-like wording, over-length, or AI failure the deterministic fact draft is stored instead, flagged aiOk=false). The Space holds no analyst-consensus data, so 與預期差在哪 states 法人預期查不到 rather than inventing an expectation. Returns the stored commentary with its fact lines and sources, refreshPeer=true only when the numbers snapshot changed since the previous commentary (the client then refreshes the 同業比較 card), and thesisPrompt=true so the client prompts checking the 論點評分卡. ETFs and symbols with no stored quarter return ok=false with the reason. No buy/sell advice, buy points, target prices, or price predictions.",
    request: z.object({ symbol: z.string().min(1).max(10) }),
    response: earningsCommentaryGenerateResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof earningsCommentaryGenerateResponse>> {
      return generateEarningsCommentary(ctx, args.symbol);
    },
  }),

  getEarningsPreview: defineAction({
    description:
      "Returns the 財報前瞻 (pre-earnings preview) for one Taiwan ordinary share, the same payload behind both the 行事曆 財報/法說會 event card and the 觀察名單深入區 card (between the 基本面三圖 and the 財報短評 card): before the event, 上次財報數字 (latest stored quarter's single-quarter gross margin / EPS and latest monthly revenue + YoY from the 基本面三圖 loader, so numbers match those charts exactly — single-quarter figures null with the reason when the previous quarter is not stored, cumulative labeled 對照 only), 近期月營收走勢 (last six stored months), and 這次要看的重點指標 (deterministic watch items naming what to observe with stored comparison values, never a predicted result); 法人預期 is stated as absent (the Space holds no analyst-consensus data) rather than guessed. After the event date passes the status flips to published with a prompt to the 深入區 財報短評 card and no conclusion of its own. With no calendar 財報/法說會 event for the symbol, the next statutory 財報申報期限 frames the preview and is labeled as such. ETFs return status none; US tickers never call this. Read-only apart from the existing latest-snapshot syncs; no buy/sell advice, buy points, target prices, or price predictions.",
    request: z.object({ symbol: z.string().min(1).max(10) }),
    response: earningsPreviewResponse,
    async handler(ctx, args): Promise<EarningsPreview> {
      return loadEarningsPreview(ctx, args.symbol);
    },
  }),

  getFocusThesis: defineAction({
    description:
      "Returns the 論點 (investment thesis) card data for one Taiwan watchlist stock in the 觀察名單深入區, after the 同業比較 card: the user's own saved thesis (one per symbol — statement, key assumptions, invalidation condition, catalyst notes, confidence 高/中/低， last/next review dates), its 3–5 pillars with the scorecard fields （原始預期 / 目前狀態 / 趨勢 符合預期・落後・待觀察）, the dated update log （發生了什麼， affected pillar, 加強/削弱/中性）, the user's 觀察區間 text per linked metric, catalyst events from the 行事曆 store for this symbol （法說會 / 除權息 / 公司事件， upcoming plus the last 7 days so a just-passed event prompts an update), and the next statutory 月營收 (10th) and 財報申報期限 as dated catalysts. ETFs (00-prefixed) return the 策略論點 version instead of company-operation pillars, plus 配息紀錄 (past cash dividends accumulated in corporate_actions merged with upcoming calendar ex-dividend forecasts), a trailing-12-month dividend yield derived from those records over the latest stored close (BWIBBU covers ordinary shares only, so the derivation and its record coverage are stated), and 成分股變化 (newest vs previous etf_constituents snapshot: top holdings, added/removed counts, largest weight changes). An empty thesis returns thesis=null for the guidance empty state — nothing is seeded or AI-written. Also returns the 模擬交易建議 at the card bottom (simRecommendation + simHistory): 模擬交易時建議買 when pillars are majority 符合預期 and the invalidation condition is untriggered, 模擬交易時建議賣 when any pillar is 落後 or the invalidation condition is marked triggered, otherwise status none with the reason; each recommendation carries a one-sentence basis naming the driving pillar or invalidation condition with pillar counts, source, and scorecard date, and is stored in thesis_sim_recommendations when it changes so history is viewable. That sim-only wording is the only advice on the card — never advice for real holdings, no buy points, no target prices.",
    request: z.object({ symbol: z.string().min(1).max(10) }),
    response: focusThesisResponse,
    async handler(ctx, args): Promise<FocusThesis> {
      return loadFocusThesis(ctx, args.symbol);
    },
  }),

  saveThesis: defineAction({
    description:
      "Creates or replaces the user's own 論點 for one watchlist symbol from the 論點 card editor: statement and invalidation condition are required (the user's own judgement, never AI-written), plus key assumptions, whether the invalidation condition has triggered (user-marked, with its date), catalyst notes, confidence （高/中/低）, last/next review dates, up to 5 pillars each with scorecard fields （原始預期 / 目前狀態 / 趨勢）, and the user's 觀察區間 text per linked metric. Pillar ids round-trip so update-log entries keep pointing at the same pillar; removed pillars leave their log entries pointing at the whole thesis. Stored in theses / thesis_pillars / thesis_metric_ranges; after saving, the 模擬交易建議 is recomputed from the scorecard and appended to thesis_sim_recommendations when it or its basis changed （模擬交易時建議買 / 模擬交易時建議賣 only — never advice for real holdings). No target price is accepted or stored.",
    request: z.object({
      symbol: z.string().min(1).max(10),
      statement: z.string().trim().min(1).max(500),
      keyAssumptions: z.string().trim().max(2000).default(""),
      invalidation: z.string().trim().min(1).max(1000),
      invalidationTriggered: z.boolean().default(false),
      invalidationTriggeredDate: thesisDateField.default(null),
      catalysts: z.string().trim().max(2000).default(""),
      confidence: z.enum(["high", "medium", "low"]).default("medium"),
      lastReviewedDate: thesisDateField.default(null),
      nextReviewDate: thesisDateField.default(null),
      pillars: z
        .array(
          z.object({
            id: z.number().int().positive().nullable().default(null),
            // Client-generated identity (crypto.randomUUID() in
            // the editor); null only from legacy payloads, in
            // which case the server generates one before writing.
            clientKey: z.string().trim().max(100).nullable().default(null),
            title: z.string().trim().min(1).max(100),
            expectation: z.string().trim().max(1000).default(""),
            currentStatus: z.string().trim().max(1000).default(""),
            trend: z
              .enum(["on_track", "lagging", "watching"])
              .default("watching"),
          }),
        )
        .max(5)
        .default([]),
      ranges: z
        .array(
          z.object({
            metricKey: z.string().min(1).max(40),
            rangeText: z.string().trim().max(200).default(""),
          }),
        )
        .max(10)
        .default([]),
    }),
    response: thesisWriteResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof thesisWriteResponse>> {
      const db = ctx.db<typeof schema>();
      if (!NAME_BY_SYMBOL.has(args.symbol)) {
        // 篩選加入的觀察股 (watchlist_additions) may also hold a
        // thesis — that is the screen flow's stated next step.
        const added = await db
          .select({ code: schema.watchlistAdditions.code })
          .from(schema.watchlistAdditions)
          .where(eq(schema.watchlistAdditions.code, args.symbol))
          .limit(1);
        if (added.length === 0) {
          return { ok: false, message: "只能為觀察名單中的標的建立論點。" };
        }
      }
      const now = new Date();
      const kind = /^00/.test(args.symbol) ? "etf" : "stock";
      const values = {
        symbol: args.symbol,
        kind: kind as "stock" | "etf",
        statement: args.statement,
        keyAssumptions: args.keyAssumptions,
        invalidation: args.invalidation,
        invalidationTriggered: args.invalidationTriggered ? 1 : 0,
        // Triggered with no date given defaults to today
        // (Asia/Taipei); untriggered clears the date.
        invalidationTriggeredDate: args.invalidationTriggered
          ? (args.invalidationTriggeredDate ?? taipeiNowParts().today)
          : null,
        catalysts: args.catalysts,
        confidence: args.confidence,
        lastReviewedDate: args.lastReviewedDate,
        nextReviewDate: args.nextReviewDate,
        updatedAt: now,
        // Reviving a row a failed deleteThesis left marked (the
        // symbol unique index keeps one row per symbol): clear
        // the deletion marker so the saved thesis is visible.
        deletedAt: null,
      };
      // Self-hosted atomicity: snapshot the previous thesis and
      // its children before writing. The Space version cannot use
      // db.transaction and leaves the main row saved when child
      // sync fails; here a double failure restores the snapshot
      // and rethrows, so a rejected replacement retains the old
      // thesis and ranges exactly as the transactional version did.
      const previousThesis = (
        await db
          .select()
          .from(schema.theses)
          .where(eq(schema.theses.symbol, args.symbol))
          .limit(1)
      )[0] ?? null;
      const previousPillars = previousThesis
        ? await db
            .select()
            .from(schema.thesisPillars)
            .where(eq(schema.thesisPillars.thesisId, previousThesis.id))
        : [];
      const previousRanges = previousThesis
        ? await db
            .select()
            .from(schema.thesisMetricRanges)
            .where(eq(schema.thesisMetricRanges.thesisId, previousThesis.id))
        : [];
      // Main row first, as one upsert claiming the theses.symbol
      // unique index (no db.transaction): a concurrent first save
      // for the same symbol updates the claimed row instead of
      // throwing after a select-then-insert race. createdAt is
      // insert-only, so a re-save keeps the original creation time.
      const upserted = await db
        .insert(schema.theses)
        .values({ ...values, createdAt: now })
        .onConflictDoUpdate({
          target: schema.theses.symbol,
          set: values,
        })
        .returning({ id: schema.theses.id });
      const thesisId = upserted[0]?.id ?? null;
      if (thesisId == null) {
        return { ok: false, message: "論點儲存失敗，請再試一次。" };
      }
      const tid = thesisId;
      // Dedupe round-tripped pillar ids and client keys before
      // writing (keep the first): a duplicated id or key would
      // write the same row twice and leave the second copy's
      // fields as the stored pillar.
      const seenPillarIds = new Set<number>();
      const seenPillarClientKeys = new Set<string>();
      const effectivePillars = args.pillars.filter((pillar) => {
        if (pillar.id != null) {
          if (seenPillarIds.has(pillar.id)) return false;
          seenPillarIds.add(pillar.id);
        }
        const clientKey = pillar.clientKey?.trim() ? pillar.clientKey : null;
        if (clientKey != null) {
          if (seenPillarClientKeys.has(clientKey)) return false;
          seenPillarClientKeys.add(clientKey);
        }
        return true;
      });
      // Child sync (pillars + ranges) runs as a retryable unit:
      // pillars claim the (thesis_id, client_key) unique index
      // (migration 0051) by upsert, so a blind re-send of the
      // same payload — pillar id still null — updates the row
      // the first send inserted instead of duplicating it.
      // Legacy payloads without a client key fall back to the
      // id-based update, with ids inserted by a failed first
      // attempt remembered by position so the retry updates
      // those rows instead of inserting duplicates; a key the
      // server generates for such a pillar is likewise
      // remembered by position, never stored as NULL. Ranges
      // upsert on their unique key and removed rows are deleted
      // last, so the whole sync is idempotent under this retry
      // — and under a manual re-save from a reloaded editor,
      // whose pillar ids and client keys round-trip.
      const insertedPillarIdByIndex = new Map<number, number>();
      const generatedClientKeyByIndex = new Map<number, string>();
      const syncThesisChildren = async (): Promise<void> => {

      // Pillars: upsert the ones carrying a client key on
      // (thesis_id, client_key); legacy pillars without a key
      // update by round-tripped id (or the id a failed first
      // sync attempt already inserted) and get a server-
      // generated key when their row has none. Removed pillars
      // are deleted last (their update-log entries fall back to
      // the whole thesis, never deleted).
      const oldPillars = await db
        .select()
        .from(schema.thesisPillars)
        .where(eq(schema.thesisPillars.thesisId, tid));
      const oldById = new Map(oldPillars.map((p) => [p.id, p]));
      const keptIds = new Set<number>();
      for (let i = 0; i < effectivePillars.length; i++) {
        const p = effectivePillars[i];
        if (!p) continue;
        const pValues = {
          thesisId: tid,
          sortOrder: i,
          title: p.title,
          expectation: p.expectation,
          currentStatus: p.currentStatus,
          trend: p.trend,
          updatedAt: now,
        };
        const payloadClientKey = p.clientKey?.trim() ? p.clientKey : null;
        if (payloadClientKey != null) {
          const upsertedPillar = await db
            .insert(schema.thesisPillars)
            .values({
              ...pValues,
              clientKey: payloadClientKey,
              createdAt: now,
            })
            .onConflictDoUpdate({
              target: [
                schema.thesisPillars.thesisId,
                schema.thesisPillars.clientKey,
              ],
              set: pValues,
            })
            .returning({ id: schema.thesisPillars.id });
          const upsertedId = upsertedPillar[0]?.id;
          if (upsertedId != null) keptIds.add(upsertedId);
          continue;
        }
        // Legacy path (no client key in the payload): never
        // store NULL — reuse the stored row's key when there is
        // one, otherwise generate a key once per position so a
        // retry of this sync writes the same identity.
        let generatedClientKey = generatedClientKeyByIndex.get(i);
        if (generatedClientKey == null) {
          generatedClientKey = crypto.randomUUID();
          generatedClientKeyByIndex.set(i, generatedClientKey);
        }
        const existingPillarId =
          p.id != null && oldById.has(p.id)
            ? p.id
            : (insertedPillarIdByIndex.get(i) ?? null);
        if (existingPillarId != null) {
          keptIds.add(existingPillarId);
          await db
            .update(schema.thesisPillars)
            .set({
              ...pValues,
              clientKey:
                oldById.get(existingPillarId)?.clientKey ??
                generatedClientKey,
            })
            .where(eq(schema.thesisPillars.id, existingPillarId));
        } else {
          const insertedPillar = await db
            .insert(schema.thesisPillars)
            .values({
              ...pValues,
              clientKey: generatedClientKey,
              createdAt: now,
            })
            .returning({ id: schema.thesisPillars.id });
          const insertedId = insertedPillar[0]?.id;
          if (insertedId != null) {
            insertedPillarIdByIndex.set(i, insertedId);
            keptIds.add(insertedId);
          }
        }
      }
      for (const old of oldPillars) {
        if (keptIds.has(old.id)) continue;
        await db
          .update(schema.thesisUpdates)
          .set({ pillarId: null })
          .where(eq(schema.thesisUpdates.pillarId, old.id));
        await db
          .delete(schema.thesisPillars)
          .where(eq(schema.thesisPillars.id, old.id));
      }

      // Metric 觀察區間： replace the set wholesale (empty text
      // rows are dropped, so clearing a range removes it). Dedupe
      // by metricKey first (last entry wins, including an empty
      // one that clears the range): the unique index on
      // (thesis_id, metric_key) would otherwise reject a bulk
      // insert carrying duplicates. Upsert the new set before
      // deleting anything — never delete-then-insert, which lost
      // every stored range when the insert failed — then remove
      // only the keys the request no longer carries.
      const rangeByKey = new Map<string, string>();
      for (const r of args.ranges) rangeByKey.set(r.metricKey, r.rangeText);
      const rangeRows = [...rangeByKey.entries()].filter(
        ([, rangeText]) => rangeText.length > 0,
      );
      for (const [metricKey, rangeText] of rangeRows) {
        await db
          .insert(schema.thesisMetricRanges)
          .values({ thesisId: tid, metricKey, rangeText, updatedAt: now })
          .onConflictDoUpdate({
            target: [
              schema.thesisMetricRanges.thesisId,
              schema.thesisMetricRanges.metricKey,
            ],
            set: { rangeText, updatedAt: now },
          });
      }
      if (rangeRows.length > 0) {
        await db
          .delete(schema.thesisMetricRanges)
          .where(
            and(
              eq(schema.thesisMetricRanges.thesisId, tid),
              notInArray(
                schema.thesisMetricRanges.metricKey,
                rangeRows.map(([metricKey]) => metricKey),
              ),
            ),
          );
      } else {
        await db
          .delete(schema.thesisMetricRanges)
          .where(eq(schema.thesisMetricRanges.thesisId, tid));
      }
      };
      try {
        await syncThesisChildren();
      } catch (firstErr) {
        try {
          await syncThesisChildren();
        } catch {
          // Restore the pre-save snapshot (diff-based, so rows
          // the failed sync never touched are not rewritten),
          // then surface the failure instead of reporting a
          // partial save.
          const restoreChildren = async <
            T extends { id: number },
          >(
            table: typeof schema.thesisPillars | typeof schema.thesisMetricRanges,
            previous: T[],
          ): Promise<void> => {
            const current = (await db
              .select()
              .from(table)
              .where(eq(table.thesisId, tid))) as T[];
            const previousById = new Map(previous.map((r) => [r.id, r]));
            for (const row of current) {
              if (!previousById.has(row.id)) {
                await db.delete(table).where(eq(table.id, row.id));
              }
            }
            const currentById = new Map(current.map((r) => [r.id, r]));
            for (const row of previous) {
              const cur = currentById.get(row.id);
              if (!cur) {
                await db.insert(table).values(row as never);
              } else if (JSON.stringify(cur) !== JSON.stringify(row)) {
                await db
                  .update(table)
                  .set(row as never)
                  .where(eq(table.id, row.id));
              }
            }
          };
          await restoreChildren(schema.thesisPillars, previousPillars);
          await restoreChildren(schema.thesisMetricRanges, previousRanges);
          if (previousThesis) {
            await db
              .update(schema.theses)
              .set(previousThesis)
              .where(eq(schema.theses.id, tid));
          } else {
            await db.delete(schema.theses).where(eq(schema.theses.id, tid));
          }
          ctx.invalidateQueries();
          throw firstErr;
        }
      }
      // 模擬交易建議 follows the scorecard: recompute from the
      // just-saved pillars and append to history when changed.
      // This append is the log half of the save: retry it once,
      // and if it still fails say so explicitly instead of
      // reporting a clean save — recordSimRecommendation dedupes
      // on the latest basis, so a manual re-save appends the
      // missing row without duplicating history.
      const recommendationArgs = [
        ctx,
        kind === "etf",
        {
          id: tid,
          symbol: args.symbol,
          invalidation: values.invalidation,
          invalidationTriggered: values.invalidationTriggered,
          invalidationTriggeredDate: values.invalidationTriggeredDate,
          lastReviewedDate: values.lastReviewedDate,
          updatedAt: now,
        },
        effectivePillars,
      ] as const;
      try {
        await recordSimRecommendation(...recommendationArgs);
      } catch (firstErr) {
        try {
          await recordSimRecommendation(...recommendationArgs);
        } catch {
          ctx.invalidateQueries();
          return {
            ok: false,
            message: `論點已儲存，但模擬交易建議紀錄寫入失敗（${firstErr instanceof Error ? firstErr.message : String(firstErr)}）；再次按儲存即可補齊建議紀錄。`,
          };
        }
      }
      ctx.invalidateQueries();
      return { ok: true, message: "論點已儲存" };
    },
  }),

  deleteThesis: defineAction({
    description:
      "Deletes the user's 論點 for one watchlist symbol together with its pillars, update log, metric ranges, and 模擬交易建議 history. Only ever called from the 論點 card's confirmed delete control.",
    request: z.object({ symbol: z.string().min(1).max(10) }),
    response: thesisWriteResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof thesisWriteResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.theses)
        .where(eq(schema.theses.symbol, args.symbol))
        .limit(1);
      const thesis = rows[0];
      if (!thesis) return { ok: false, message: "這檔尚無論點可刪除。" };
      // No db.transaction wraps the deletes, so deletion runs in
      // stages （方案 B): stage 0 stamps deleted_at, which makes
      // readers (deleted_at IS NULL) stop showing the thesis at
      // once; children are then deleted in dependency order and
      // the theses row LAST, so a failure midway leaves a marked
      // parent row as the progress marker. This lookup above
      // deliberately does NOT filter deleted_at, so re-running
      // deleteThesis finds the marked row and resumes exactly
      // where it stopped — deleting already-gone children is a
      // no-op. If stage 0 itself fails, nothing has been deleted
      // and the error is reported as-is. Each stage is retried
      // once before reporting, and the failure message names the
      // stage that stopped.
      const stages: Array<{ label: string; run: () => Promise<unknown> }> = [
        {
          label: "刪除標記",
          run: () =>
            db
              .update(schema.theses)
              .set({ deletedAt: new Date() })
              .where(eq(schema.theses.id, thesis.id)),
        },
        {
          label: "更新紀錄",
          run: () =>
            db
              .delete(schema.thesisUpdates)
              .where(eq(schema.thesisUpdates.thesisId, thesis.id)),
        },
        {
          label: "支柱",
          run: () =>
            db
              .delete(schema.thesisPillars)
              .where(eq(schema.thesisPillars.thesisId, thesis.id)),
        },
        {
          label: "觀察區間",
          run: () =>
            db
              .delete(schema.thesisMetricRanges)
              .where(eq(schema.thesisMetricRanges.thesisId, thesis.id)),
        },
        {
          label: "模擬交易建議紀錄",
          run: () =>
            db
              .delete(schema.thesisSimRecommendations)
              .where(
                eq(schema.thesisSimRecommendations.thesisId, thesis.id),
              ),
        },
        {
          label: "論點主文",
          run: () =>
            db.delete(schema.theses).where(eq(schema.theses.id, thesis.id)),
        },
      ];
      for (const stage of stages) {
        try {
          await stage.run();
        } catch (firstErr) {
          try {
            await stage.run();
          } catch {
            ctx.invalidateQueries();
            return {
              ok: false,
              message: `論點刪除在「${stage.label}」階段失敗（${firstErr instanceof Error ? firstErr.message : String(firstErr)}），刪除尚未完成；論點主文仍保留，再次執行刪除即可從未完成處續刪，不會留下無主的子資料。`,
            };
          }
        }
      }
      ctx.invalidateQueries();
      return { ok: true, message: "論點已刪除" };
    },
  }),

  addThesisUpdate: defineAction({
    description:
      "Adds one dated entry to a 論點's update log: what happened, which pillar it affects (or the whole thesis), and whether it strengthens, weakens, or is neutral to the thesis — negative evidence is recorded the same way as positive. The thesis must already exist.",
    request: z.object({
      symbol: z.string().min(1).max(10),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式需為 YYYY-MM-DD"),
      note: z.string().trim().min(1).max(1000),
      pillarId: z.number().int().positive().nullable().default(null),
      impact: z.enum(["strengthen", "weaken", "neutral"]).default("neutral"),
    }),
    response: thesisWriteResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof thesisWriteResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.theses)
        .where(
          and(
            eq(schema.theses.symbol, args.symbol),
            isNull(schema.theses.deletedAt),
          ),
        )
        .limit(1);
      const thesis = rows[0];
      if (!thesis) {
        return { ok: false, message: "請先建立論點，再新增更新紀錄。" };
      }
      let pillarId = args.pillarId;
      if (pillarId != null) {
        const p = await db
          .select()
          .from(schema.thesisPillars)
          .where(
            and(
              eq(schema.thesisPillars.id, pillarId),
              eq(schema.thesisPillars.thesisId, thesis.id),
            ),
          )
          .limit(1);
        if (p.length === 0) pillarId = null;
      }
      await db.insert(schema.thesisUpdates).values({
        thesisId: thesis.id,
        pillarId,
        date: args.date,
        note: args.note,
        impact: args.impact,
        createdAt: new Date(),
      });
      ctx.invalidateQueries();
      return { ok: true, message: "更新紀錄已新增" };
    },
  }),

  deleteThesisUpdate: defineAction({
    description:
      "Deletes one entry from a 論點's update log by id, from the 論點 card's per-entry delete control.",
    request: z.object({ id: z.number().int().positive() }),
    response: thesisWriteResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof thesisWriteResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.thesisUpdates)
        .where(eq(schema.thesisUpdates.id, args.id));
      ctx.invalidateQueries();
      return { ok: true, message: "更新紀錄已刪除" };
    },
  }),

  draftThesisPillars: defineAction({
    description:
      "Asks the model to reorganise the user's own draft 論點 statement and invalidation condition into 3–5 pillar titles with expectation wording, key assumptions, and catalyst notes — a draft only: nothing is written to the database, and the 論點 card shows it in the editor for the user to edit and confirm before saving. The prompt forbids inventing facts or numbers beyond the user's words and forbids buy/sell advice, buy points, and target prices. For ETFs the pillars are framed as 配息穩定性 / 成分股變化 / 殖利率 strategy pillars.",
    request: z.object({
      symbol: z.string().min(1).max(10),
      statement: z.string().trim().min(1).max(500),
      invalidation: z.string().trim().min(1).max(1000),
    }),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      pillars: z.array(
        z.object({ title: z.string(), expectation: z.string() }),
      ),
      keyAssumptions: z.string(),
      catalysts: z.string(),
    }),
    async handler(ctx, args) {
      const name = NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol;
      const isEtf = /^00/.test(args.symbol);
      const draftSchema = z.object({
        pillars: z
          .array(
            z.object({
              title: z.string().max(100),
              expectation: z.string().max(500),
            }),
          )
          .min(1)
          .max(5),
        keyAssumptions: z.string().max(1000),
        catalysts: z.string().max(1000),
      });
      const prompt = [
        `使用者正在為${isEtf ? "ETF" : "台股"}「${name}（${args.symbol}）」建立投資論點紀錄。論點是使用者自己的判斷，你的工作只是把使用者已經寫下的話整理成結構，不要替使用者編新的判斷。`,
        `使用者的一句話論點：「${args.statement}」`,
        `使用者的失效條件：「${args.invalidation}」`,
        isEtf
          ? "這是 ETF 策略論點：支柱請圍繞配息穩定性、成分股變化、殖利率這三個面向整理，不要寫公司營運支柱。"
          : "支柱是支撐這句話論點的 3 到 5 條理由，每條給一個短標題和一句原始預期（預期要寫成之後可以拿事實對照的樣子）。",
        "嚴格規則：只整理使用者上面寫的內容，不要加入使用者沒提到的事實、數字、公司消息或市場判斷；不要寫買賣建議、買點、賣點或目標價；不要預測股價。關鍵假設與催化劑也只能從使用者的話推導整理，沒有就留空字串。全部用繁體中文。",
      ].join("\n");
      try {
        const result = await ctx.inference.complete(prompt, {
          schema: draftSchema,
        });
        return {
          ok: true,
          message: "AI 草稿已產生，尚未儲存——請檢查修改後再按儲存。",
          pillars: result.pillars.map((p) => ({
            title: p.title.trim(),
            expectation: p.expectation.trim(),
          })),
          keyAssumptions: result.keyAssumptions.trim(),
          catalysts: result.catalysts.trim(),
        };
      } catch {
        return {
          ok: false,
          message: "AI 草稿暫時無法產生，請手動填寫支柱，或稍後再試。",
          pillars: [],
          keyAssumptions: "",
          catalysts: "",
        };
      }
    },
  }),
} satisfies ActionsModule;
