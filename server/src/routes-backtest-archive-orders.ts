import {
  defineAction,
  z,
  type ActionsModule,
} from "./runtime";
import {
  BACKTEST_RANGE_LABELS,
  ORDER_SOURCE_LABELS,
  backtestArchiveResponse,
  backtestRangeKeyArg,
  deleteBacktestArchiveResponse,
  loadBasketCoverage,
  strategyOrdersResponse,
  strategyPositionsResponse,
  strategyScheduleResponse,
  type BacktestRangeKey,
  type OrderSource,
} from "./backtest-model";
import { type StrategyId } from "./engine";
import {
  latestQuoteBySymbol,
  taipeiNowParts,
} from "./shared-market-runtime";
import { STRATEGY_LABELS } from "./market-strategy-bars";
import * as schema from "./schema";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  lte,
  type SQL,
} from "drizzle-orm";
import { STRATEGY_ORDER_RETENTION } from "./strategy-persistence";
import { isSession } from "./trading-calendar";

export const routesBacktestArchiveOrders = {
  getBacktestArchive: defineAction({
    description:
      "Returns the backtest archive (strategy_backtest_archives) behind the 回測比較 page: one row per explicitly-run template backtest （單一回測 one template at a time — e.g. 近 10 年 / 近 20 年 runs — and each 策略比較 row), newest first, with template, period label (rangeKey), requested and actual run dates, sessions, parameter/configuration notes, and headline metrics (annualized and total return, benchmark annualized/total return, max drawdown, Sharpe/Sortino/Calmar, win rate, trade count, profit factor, reward score, end value). Also returns basketCoverage: the default ETF 輪動 / 再平衡 baskets' member data spans from the backfilled daily-bar store (rotation members back to 2023-01-01; rebalance members 0050 from 2017-01 and 00679B from its 2017-01-17 listing), the limiting member, and the longest period each basket can genuinely complete — the matrix labels it and disables one-tap runs whose period starts before the limiting member's data (再平衡 近 10 / 20 年 stay 資料不足). Optional filters: strategy template, rangeKey period, symbol. Paper research records only.",
    request: z.object({
      strategy: z.string().min(1).max(20).optional(),
      rangeKey: backtestRangeKeyArg,
      symbol: z.string().min(1).max(10).optional(),
      limit: z.number().int().min(1).max(1000).optional(),
    }),
    response: backtestArchiveResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof backtestArchiveResponse>> {
      const db = ctx.db<typeof schema>();
      const totalRows = await db
        .select({ id: schema.strategyBacktestArchives.id })
        .from(schema.strategyBacktestArchives);
      const conds: SQL[] = [];
      if (args.strategy) {
        conds.push(eq(schema.strategyBacktestArchives.strategy, args.strategy));
      }
      if (args.rangeKey) {
        conds.push(eq(schema.strategyBacktestArchives.rangeKey, args.rangeKey));
      }
      if (args.symbol) {
        conds.push(eq(schema.strategyBacktestArchives.symbol, args.symbol));
      }
      const where = conds.length > 0 ? and(...conds) : undefined;
      const rows = await db
        .select()
        .from(schema.strategyBacktestArchives)
        .where(where)
        .orderBy(desc(schema.strategyBacktestArchives.id))
        .limit(args.limit ?? 500);
      return {
        total: totalRows.length,
        rows: rows.map((r) => ({
          id: r.id,
          strategy: r.strategy,
          strategyLabel:
            STRATEGY_LABELS[r.strategy as StrategyId] ?? r.strategyLabel,
          symbol: r.symbol,
          symbolName: r.symbolName,
          source: r.source,
          sourceLabel: r.source === "compare" ? "策略比較" : "單一回測",
          rangeKey: r.rangeKey,
          rangeLabel:
            BACKTEST_RANGE_LABELS[r.rangeKey as BacktestRangeKey] ??
            r.rangeLabel,
          requestedFrom: r.requestedFrom,
          requestedTo: r.requestedTo,
          runFrom: r.runFrom,
          runTo: r.runTo,
          sessions: r.sessions,
          periodDays: r.periodDays,
          paramsNote: r.paramsNote,
          configNote: r.configNote,
          initCash: r.initCash,
          startValue: r.startValue,
          endValue: r.endValue,
          totalReturnPct: r.totalReturnPct,
          annualReturnPct: r.annualReturnPct,
          benchmarkTotalReturnPct: r.benchmarkTotalReturnPct,
          benchmarkAnnualReturnPct: r.benchmarkAnnualReturnPct,
          maxDrawdownPct: r.maxDrawdownPct,
          maxDrawdownDays: r.maxDrawdownDays,
          sharpe: r.sharpe,
          sortino: r.sortino,
          calmar: r.calmar,
          winRatePct: r.winRatePct,
          tradeCount: r.tradeCount,
          profitFactor: r.profitFactor,
          bestTradePct: r.bestTradePct,
          worstTradePct: r.worstTradePct,
          rewardScore: r.rewardScore,
          createdAt: r.createdAt.toISOString(),
        })),
        basketCoverage: await loadBasketCoverage(ctx),
      };
    },
  }),
  deleteBacktestArchive: defineAction({
    description:
      "Deletes backtest archive rows by id (the 回測比較 page's per-row / selected-rows delete). Only removes archive records; backtest orders, positions and every other track are untouched. Returns how many rows were deleted.",
    request: z.object({
      ids: z.array(z.number().int().positive()).min(1).max(100),
    }),
    response: deleteBacktestArchiveResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof deleteBacktestArchiveResponse>> {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select({ id: schema.strategyBacktestArchives.id })
        .from(schema.strategyBacktestArchives)
        .where(inArray(schema.strategyBacktestArchives.id, args.ids));
      if (existing.length === 0) {
        return { ok: false, deleted: 0, message: "找不到要刪除的存檔紀錄。" };
      }
      await db
        .delete(schema.strategyBacktestArchives)
        .where(inArray(schema.strategyBacktestArchives.id, args.ids));
      ctx.invalidateQueries();
      return {
        ok: true,
        deleted: existing.length,
        message: `已刪除 ${existing.length} 筆回測存檔。`,
      };
    },
  }),
  getStrategyOrders: defineAction({
    description:
      "Returns the layer-4 strategy order book (strategy_orders): executions recorded by the four strategy research tools — single backtests and strategy comparisons record all orders, grid search records only the best combination's, walk-forward only the most-stable combination's re-run over the full range. The book keeps the newest 1,000 orders (older ones are deleted on write; the response reports the retention limit and both the book total and the filtered match count). Optional filters: strategy template, symbol, status (filled/partial/unfilled/pending) and an order-date range. Newest first. Paper-simulation records only — separate from the mantra paper ledger and from any real holdings.",
    request: z.object({
      strategy: z.string().min(1).max(20).optional(),
      symbol: z.string().min(1).max(10).optional(),
      status: z
        .enum(["filled", "partial", "unfilled", "pending"])
        .optional(),
      from: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      to: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    response: strategyOrdersResponse,
    async handler(ctx, args): Promise<z.infer<typeof strategyOrdersResponse>> {
      const db = ctx.db<typeof schema>();
      const totalRows = await db
        .select({ id: schema.strategyOrders.id })
        .from(schema.strategyOrders);
      const conds: SQL[] = [];
      if (args.strategy) {
        conds.push(eq(schema.strategyOrders.strategy, args.strategy));
      }
      if (args.symbol) {
        conds.push(eq(schema.strategyOrders.symbol, args.symbol));
      }
      if (args.status) {
        conds.push(eq(schema.strategyOrders.status, args.status));
      }
      if (args.from) {
        conds.push(gte(schema.strategyOrders.orderDate, args.from));
      }
      if (args.to) {
        conds.push(lte(schema.strategyOrders.orderDate, args.to));
      }
      const where = conds.length > 0 ? and(...conds) : undefined;
      const matchedRows = await db
        .select({ id: schema.strategyOrders.id })
        .from(schema.strategyOrders)
        .where(where);
      const rows = await db
        .select()
        .from(schema.strategyOrders)
        .where(where)
        .orderBy(desc(schema.strategyOrders.id))
        .limit(args.limit ?? 200);
      return {
        total: totalRows.length,
        matched: matchedRows.length,
        retentionLimit: STRATEGY_ORDER_RETENTION,
        orders: rows.map((r) => ({
          id: r.id,
          strategy: r.strategy,
          // Canonical label wins over the stored one, so rows
          // recorded under an older template name read uniformly.
          strategyLabel:
            STRATEGY_LABELS[r.strategy as StrategyId] ?? r.strategyLabel,
          symbol: r.symbol,
          symbolName: r.symbolName,
          side: r.side,
          status: r.status,
          reason: r.reason,
          orderedShares: r.orderedShares,
          filledShares: r.filledShares,
          orderDate: r.orderDate,
          fillDate: r.fillDate,
          price: r.price,
          amount: r.amount,
          commission: r.commission,
          tax: r.tax,
          slippageCost: r.slippageCost,
          source: r.source,
          sourceLabel:
            ORDER_SOURCE_LABELS[r.source as OrderSource] ?? r.source,
          note: r.note,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),
  getStrategyPositions: defineAction({
    description:
      "Returns layer-4 paper positions: for every strategy template that has recorded a run (strategy_latest_runs header: source tool, target, range, parameter note, order count, update time), the holdings its latest recorded run ended with (strategy_positions: symbol, shares, average cost including buy fees — the backtest's own cost basis). Latest price, market value and unrealized P/L are computed at read time from the newest cached TWSE MIS quotes (quote_snapshots, t00 included); a symbol without a cached quote reports null price fields (shown as 待更新 on the page), never an invented price. These are paper-simulation positions only — never mixed with the user's real brokerage holdings or the mantra simulation ledger.",
    request: z.object({}),
    response: strategyPositionsResponse,
    async handler(
      ctx,
    ): Promise<z.infer<typeof strategyPositionsResponse>> {
      const db = ctx.db<typeof schema>();
      const runRows = await db
        .select()
        .from(schema.strategyLatestRuns)
        .orderBy(desc(schema.strategyLatestRuns.updatedAt));
      const posRows = await db
        .select()
        .from(schema.strategyPositions)
        .orderBy(
          asc(schema.strategyPositions.strategy),
          asc(schema.strategyPositions.symbol),
        );
      const quotes = await latestQuoteBySymbol(ctx);
      const r2 = (v: number): number => Math.round(v * 100) / 100;
      return {
        runs: runRows.map((r) => ({
          strategy: r.strategy,
          strategyLabel:
            STRATEGY_LABELS[r.strategy as StrategyId] ?? r.strategyLabel,
          source: r.source,
          sourceLabel:
            ORDER_SOURCE_LABELS[r.source as OrderSource] ?? r.source,
          runSymbol: r.runSymbol,
          runFrom: r.runFrom,
          runTo: r.runTo,
          paramsNote: r.paramsNote,
          orderCount: r.orderCount,
          updatedAt: r.updatedAt.toISOString(),
        })),
        positions: posRows.map((p) => {
          const q = quotes.get(p.symbol);
          const latest = q?.latest ?? null;
          const mv = latest != null ? r2(latest * p.shares) : null;
          const cost = p.shares * p.avgCost;
          const pnl = mv != null ? r2(mv - cost) : null;
          return {
            strategy: p.strategy,
            strategyLabel:
              STRATEGY_LABELS[p.strategy as StrategyId] ?? p.strategyLabel,
            symbol: p.symbol,
            symbolName: p.symbolName,
            shares: p.shares,
            avgCost: p.avgCost,
            latestPrice: latest,
            quoteDate: q?.tradeDate ?? null,
            marketValue: mv,
            unrealizedPnl: pnl,
            unrealizedPct:
              pnl != null && cost > 0
                ? Math.round((pnl / cost) * 10000) / 100
                : null,
            source: p.source,
            sourceLabel:
              ORDER_SOURCE_LABELS[p.source as OrderSource] ?? p.source,
          };
        }),
      };
    },
  }),
  getStrategySchedule: defineAction({
    description:
      "Returns the strategy engine's scheduled executions and their next run dates, computed from the trading calendar (the index_history table's actual TAIEX sessions): 定期定額 monthly purchases and ETF 輪動 monthly switches and 再平衡 monthly adjustments all execute at the first trading day of a month, and quarterly rebalancing at the first trading day of Jan/Apr/Jul/Oct. When the target month has no recorded sessions yet, the date is projected as that month's first weekday and flagged estimated (exchange holidays are not yet known for it). Read-only; the mantra simulation's 09:05/12:10/13:20 checkpoints are a separate track and are not part of this schedule.",
    request: z.object({}),
    response: strategyScheduleResponse,
    async handler(
      ctx,
    ): Promise<z.infer<typeof strategyScheduleResponse>> {
      const db = ctx.db<typeof schema>();
      const calRows = await db
        .select({ date: schema.indexHistory.date })
        .from(schema.indexHistory)
        .orderBy(asc(schema.indexHistory.date));
      const calendar = calRows.map((r) => r.date);
      const today = taipeiNowParts().today;
      const firstTradingDayOf = (
        ym: string,
      ): { date: string; estimated: boolean } => {
        const actual = calendar.find((d) => d.startsWith(ym));
        if (actual) return { date: actual, estimated: false };
        const [y = 2026, m = 1] = ym.split("-").map(Number);
        for (let day = 1; day <= 28; day++) {
          // Jan 1 is a fixed exchange holiday every year — never
          // project it as a trading day.
          if (m === 1 && day === 1) continue;
          const d = new Date(Date.UTC(y, m - 1, day));
          if (isSession(d.toISOString().slice(0,10))) {
            return {
              date: `${ym}-${String(day).padStart(2, "0")}`,
              estimated: true,
            };
          }
        }
        return { date: `${ym}-01`, estimated: true };
      };
      const nextMonthly = (): { date: string; estimated: boolean } => {
        const [ty = 2026, tm = 1] = today.split("-").map(Number);
        for (let k = 0; k < 14; k++) {
          const total = tm - 1 + k;
          const ym = `${ty + Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
          const fd = firstTradingDayOf(ym);
          if (fd.date >= today) return fd;
        }
        return firstTradingDayOf(today.slice(0, 7));
      };
      const nextQuarterly = (): { date: string; estimated: boolean } => {
        const [ty = 2026, tm = 1] = today.split("-").map(Number);
        for (let k = 0; k < 14; k++) {
          const total = tm - 1 + k;
          const month = (total % 12) + 1;
          if (![1, 4, 7, 10].includes(month)) continue;
          const ym = `${ty + Math.floor(total / 12)}-${String(month).padStart(2, "0")}`;
          const fd = firstTradingDayOf(ym);
          if (fd.date >= today) return fd;
        }
        return firstTradingDayOf(today.slice(0, 7));
      };
      const monthly = nextMonthly();
      const quarterly = nextQuarterly();
      return {
        today,
        lastSession: calendar[calendar.length - 1] ?? null,
        schedules: [
          {
            key: "dca_monthly",
            label: "定期定額（每月）",
            rule: "每月第一個交易日開盤，以固定金額買進（定期定額策略的排程買進）",
            nextDate: monthly.date,
            estimated: monthly.estimated,
          },
          {
            key: "rotation_monthly",
            label: "ETF 輪動（每月）",
            rule: "每月底評比成分 ETF 過去回看期間報酬，次一交易日（次月第一個交易日）開盤換股",
            nextDate: monthly.date,
            estimated: monthly.estimated,
          },
          {
            key: "rebalance_monthly",
            label: "再平衡（每月）",
            rule: "每月第一個交易日開盤，把各標的調回目標權重",
            nextDate: monthly.date,
            estimated: monthly.estimated,
          },
          {
            key: "rebalance_quarterly",
            label: "再平衡（每季）",
            rule: "每季第一個交易日（1／4／7／10 月）開盤，把各標的調回目標權重",
            nextDate: quarterly.date,
            estimated: quarterly.estimated,
          },
        ],
      };
    },
  }),
} satisfies ActionsModule;
