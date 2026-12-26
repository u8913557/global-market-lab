import {
  defineAction,
  type ActionsModule,
  z,
} from "./runtime";
import {
  backfillFundamentalsHistoryStep,
  backfillTwseHistoryStep,
  twseProgressOut,
} from "./etf-history";
import {
  syncFundamentals,
  syncLatestTwse,
} from "./shared-etf-history";
import {
  backfillRebalanceHistory,
} from "./backtest-model";
import * as schema from "./schema";
import {
  and,
  asc,
  eq,
  type SQL,
} from "drizzle-orm";
import {
  STOCK_DAY_MONTH_MIN_SESSIONS,
} from "./shared-market-runtime";
import {
  dowTheoryResponse,
  indexChartResponse,
  type DowTheoryOut,
  type IndexChartOut,
} from "./shared-focus-market";
import { loadDowTheory } from "./market-dow-analysis";
import { loadIndexChart } from "./market-index-chart";

export const routesHistory = {

  // 觸發方式：排程（managedCronJobs: twse-history-backfill，間隔逐步回填；亦可代理手動）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  backfillTwseHistory: defineAction({
    description:
      "One throttled step of the 證交所 history backfill into the local twse_* tables (run by the interval cron; also safe to run manually): first syncs the newest OpenAPI snapshots (BWIBBU_ALL valuation, MI_MARGN margin, t187ap05_L monthly revenue, MI_INDEX whole-market daily bars) plus the 基本面 store (OTC monthly revenue mopsfin_t187ap05_O and 綜合損益表 t187ap06_L_*/mopsfin_t187ap06_O_* six industry variants each, latest month/quarter) and a few MOPS summary-table periods of 近三年基本面歷史 (backfillFundamentalsHistory; done periods never refetched), then backfills watchlist STOCK_DAY stock-months (priority), then whole-market session dates walking backwards (BWIBBU_d + MI_MARGN + MI_INDEX by date) toward 2023-01-01, a few units per run with ~1.2s between requests so the exchange is never burst. Stored sessions are never refetched; holidays advance the cursor; network failures stop the step and retry next run. Returns what was fetched/inserted plus per-dataset progress (stored sessions, earliest–latest, codes, cursor) for the UI.",
    request: z.object({
      maxWatchlistMonths: z.number().int().min(0).max(40).default(10),
      maxMarketDates: z.number().int().min(0).max(20).default(4),
      forceSync: z.boolean().default(false),
    }),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      syncNotes: z.array(z.string()),
      watchlistFetched: z.number(),
      watchlistInserted: z.number(),
      marketDatesDone: z.array(z.string()),
      marketInserted: z.number(),
      progress: twseProgressOut,
    }),
    async handler(ctx, args) {
      const result = await backfillTwseHistoryStep(ctx, args);
      if (
        result.watchlistInserted > 0 ||
        result.marketInserted > 0 ||
        result.syncNotes.length > 0
      ) {
        ctx.invalidateQueries();
      }
      return result;
    },
  }),

  // 觸發方式：代理手動補資料（回填近三年基本面歷史）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  backfillFundamentalsHistory: defineAction({
    description:
      "Backfills 近三年基本面歷史 (monthly revenue + 綜合損益表 EPS/gross margin) for the watchlist's non-ETF stocks into the local twse_revenue_monthly / fund_income_quarterly tables from the 公開資訊觀測站 (MOPS) summary tables — monthly revenue t21sc03 static pages (Big5, 本國公司） and income-statement ajax_t163sb04 (all six industry variants per page; financial variants 金控/銀行/證券期貨/保險/異業 carry EPS but no gross-profit column, so gross margin stays null for them; ETFs never appear and are excluded) — listed and OTC, one whole-market page per period, newest first, 3 concurrent fetches with serialized writes. The latest month/quarter keeps arriving via the 證交所/櫃買 OpenAPI syncs (t187ap05/t187ap06); this action only fills the history window the 基本面三圖 draw (revenue: Jan of year−2 to last month; income: Q1 of year−3 to the latest deadline-complete quarter, so the last 12 quarters derive single-quarter EPS). Stored periods are never refetched (download_cache period markers + broad-coverage check) and stored rows are never rewritten (insert-missing only); failed or not-yet-published periods retry after 12h (force ignores the retry wait, never the done markers). maxPeriods caps pages per run (the 15-minute backfill cron runs 4; a manual/post-submit run can fill the whole ~100-period window). Returns fetched periods, inserted rows, failures and coverage progress.",
    request: z.object({
      maxPeriods: z.number().int().min(0).max(160).default(8),
      force: z.boolean().default(false),
    }),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      fetchedPeriods: z.array(z.string()),
      insertedRows: z.number(),
      failures: z.array(z.string()),
      progress: z.object({
        revenueTargetPeriods: z.number(),
        revenueDonePeriods: z.number(),
        incomeTargetPeriods: z.number(),
        incomeDonePeriods: z.number(),
        missing: z.array(z.string()),
        complete: z.boolean(),
        note: z.string(),
      }),
    }),
    async handler(ctx, args) {
      // Latest snapshots first so a full manual run lands history
      // and the newest OpenAPI month/quarter together.
      await syncLatestTwse(ctx).catch(() => undefined);
      await syncFundamentals(ctx).catch(() => undefined);
      const result = await backfillFundamentalsHistoryStep(ctx, {
        maxPeriods: args.maxPeriods,
        force: args.force,
      });
      if (result.insertedRows > 0) ctx.invalidateQueries();
      return result;
    },
  }),

  // 觸發方式：代理手動補資料（回填再平衡籃日線）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  backfillRebalanceHistory: defineAction({
    description:
      "Backfills the 再平衡 basket members' daily bars into twse_daily_bars back to 00679B's 2017-01-17 TPEx listing, so the basket (0050 60% / 00679B 40%) can genuinely run 近 1 / 3 / 5 年 backtests: 00679B from Yahoo Finance daily bars (00679B.TWO; raw OHLCV verified identical to the TPEx daily table; pre-listing synthetic rows and today's still-forming bar are dropped) and 0050 from TWSE STOCK_DAY monthly reports 2017-01..2022-12 (without it the 60% leg would be missing before 2023). Insert-missing only and idempotent — re-running tops up 00679B's tail and retries any failed 0050 months, never rewriting stored rows or archives. 近 10 / 20 年 remain impossible (00679B listed in 2017) and the 回測比較 matrix keeps labeling them 資料不足. Returns per-member source, fetched/inserted counts and the stored span.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      members: z.array(
        z.object({
          symbol: z.string(),
          name: z.string(),
          source: z.string(),
          fetched: z.number(),
          inserted: z.number(),
          from: z.string().nullable(),
          to: z.string().nullable(),
          sessions: z.number(),
          note: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const result = await backfillRebalanceHistory(ctx);
      if (result.members.some((m) => m.inserted > 0)) {
        ctx.invalidateQueries();
      }
      return result;
    },
  }),

  // 觸發方式：代理診斷（唯讀，列確認短月標記）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  listStockDayShortMonths: defineAction({
    description:
      "Lists the confirmed-short STOCK_DAY months (twse_stock_day_short_months): past months whose official TWSE STOCK_DAY reply itself came back stat OK with fewer than 10 rows (mid-month listing/delisting, long suspension), which monthIsComplete therefore treats as complete instead of refetching forever. Each marker carries the official row count and when it was fetched, for audit. Read-only.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      markers: z.array(
        z.object({
          code: z.string(),
          month: z.string(),
          rowCount: z.number(),
          fetchedAt: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.twseStockDayShortMonths)
        .orderBy(
          asc(schema.twseStockDayShortMonths.code),
          asc(schema.twseStockDayShortMonths.yearMonth),
        );
      return {
        ok: true,
        message:
          rows.length > 0
            ? `已確認短月標記 ${rows.length} 筆（官方 STOCK_DAY 回覆本身少於 ${STOCK_DAY_MONTH_MIN_SESSIONS} 筆的已結束月份，完整性檢查視為完整、不再重抓）。`
            : "目前沒有已確認短月標記。",
        markers: rows.map((r) => ({
          code: r.code,
          month: r.yearMonth,
          rowCount: r.rowCount,
          fetchedAt: r.fetchedAt.toISOString(),
        })),
      };
    },
  }),

  // 觸發方式：代理手動修復（清除短月標記，逃生門；刪除標記、非刪行情資料）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  clearStockDayShortMonth: defineAction({
    description:
      "Manually clears confirmed-short STOCK_DAY month markers (twse_stock_day_short_months) — the escape hatch if a marker is ever suspected wrong (e.g. TWSE once answered a truncated report): give code and/or month (YYYYMM) to clear matching markers, or neither to clear all. A cleared month is simply incomplete again, so the next diagnostic fetch / backfill refetches it and re-marks it only if the official reply is still stat OK and short. Stored bars are never touched.",
    request: z.object({
      code: z.string().trim().min(1).max(12).optional(),
      month: z
        .string()
        .regex(/^\d{6}$/)
        .optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      cleared: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const conds: SQL[] = [];
      if (args.code) {
        conds.push(eq(schema.twseStockDayShortMonths.code, args.code));
      }
      if (args.month) {
        conds.push(eq(schema.twseStockDayShortMonths.yearMonth, args.month));
      }
      const deleted = await db
        .delete(schema.twseStockDayShortMonths)
        .where(conds.length > 0 ? and(...conds) : undefined)
        .returning({ id: schema.twseStockDayShortMonths.id });
      if (deleted.length > 0) ctx.invalidateQueries();
      return {
        ok: true,
        message:
          deleted.length > 0
            ? `已清除 ${deleted.length} 筆短月標記；該月份下次抓取時會重新向證交所確認，官方回覆仍為短月才會重新標記。`
            : "沒有符合的短月標記可清除。",
        cleared: deleted.length,
      };
    },
  }),

  getIndexChart: defineAction({
    description:
      "Returns the TAIEX daily bars for the Today page's broker-style 大盤走勢 chart: ~16 months of sessions with OHLC (TWSE MI_5MINS_HIST via the durable index_history cache), closes and listed-market trade value in NT$ 億 (TWSE FMTQIK — the volume panel plots 成交金額）, MA5/10/20/60 overlays and per-bar KD / RSI / MACD series from the same computeIndicatorSeries factory as method 3 and the focus page (KD's RSV uses the close-range approximation, disclosed on the page), plus today's in-progress session appended from the live MIS t00 quote when newer than the last completed session. The client slices 1M / 3M / 6M / 1Y ranges from the full series so the moving averages and indicators keep their warmup. Read-only apart from the index_history cache fill; unavailable sources return ok=false with no bars, never invented numbers.",
    request: z.object({}),
    response: indexChartResponse,
    async handler(ctx): Promise<IndexChartOut> {
      return loadIndexChart(ctx);
    },
  }),

  getDowTheory: defineAction({
    description:
      "Returns the 道氏理論 (Dow Theory) reading of the Taiwan market for the 道氏 page: the TAIEX's 主要趨勢 / 次級趨勢 / 小型趨勢 directions from zigzag swing structure （頭頭高・底底高 etc.; ~2 years of TWSE FMTQIK closes plus today's live MIS t00 session when newer), the primary-trend stage estimate （累積／大眾參與／分配・過度， mirrored for a bear market) with its disclosed heuristic inputs, 成交金額 volume confirmation (up-day vs down-day averages, 20-session vs prior-60 trend), key levels （前高／前低 at both layers, 52-week range, MA200) with distances, a 123 法則 reversal watch, the classic Dow Jones Industrial (^DJI) vs Transportation (^DJT) confirmation pair plus the Philadelphia Semiconductor Index (^SOX) and Nasdaq Composite (^IXIC) judged the same way (5% zigzag structure, 52-week high distance) as a tech-side cross-check, all from Yahoo Finance; each confirmation index is independently nullable so one failed fetch does not blank the rest, and the chart series with swing pivots. Read-only, computed live; unavailable sources return ok=false or null sections, never invented numbers. Trend reading only, not trading advice.",
    request: z.object({}),
    response: dowTheoryResponse,
    async handler(ctx): Promise<DowTheoryOut> {
      return loadDowTheory(ctx);
    },
  }),
} satisfies ActionsModule;
