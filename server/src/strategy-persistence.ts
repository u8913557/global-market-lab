import { desc, eq, lt } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import type { PerfStats } from "./engine";
import type { Ctx } from "./runtime";
import * as schema from "./schema";

export const STRATEGY_ORDER_RETENTION = 1000;

export function persistStrategyRun(db: BunSQLiteDatabase<typeof schema>, rows: {
  orders: (typeof schema.strategyOrders.$inferInsert)[];
  positions: (typeof schema.strategyPositions.$inferInsert)[];
  latest: typeof schema.strategyLatestRuns.$inferInsert;
}) {
  db.transaction((tx) => {
    if (rows.orders.length > 0) {
      tx.insert(schema.strategyOrders).values(rows.orders).run();
      const boundary = tx.select({ id: schema.strategyOrders.id })
        .from(schema.strategyOrders).orderBy(desc(schema.strategyOrders.id))
        .limit(1).offset(STRATEGY_ORDER_RETENTION - 1).get();
      if (boundary) tx.delete(schema.strategyOrders).where(lt(schema.strategyOrders.id, boundary.id)).run();
    }
    tx.delete(schema.strategyPositions).where(eq(schema.strategyPositions.strategy, rows.latest.strategy)).run();
    if (rows.positions.length > 0) tx.insert(schema.strategyPositions).values(rows.positions).run();
    tx.delete(schema.strategyLatestRuns).where(eq(schema.strategyLatestRuns.strategy, rows.latest.strategy)).run();
    tx.insert(schema.strategyLatestRuns).values(rows.latest).run();
  }, { behavior: "immediate" });
}

function annualizePct(
  totalReturnPct: number | null,
  tradingDays: number,
): number | null {
  if (totalReturnPct == null || tradingDays <= 0) return null;
  const frac = totalReturnPct / 100;
  if (frac <= -1) return -100;
  return (Math.pow(1 + frac, 252 / tradingDays) - 1) * 100;
}

export type BacktestArchiveInput = {
  strategy: string;
  symbol: string;
  symbolName: string;
  source: "single" | "compare";
  rangeKey: string;
  requestedFrom: string;
  requestedTo: string;
  runFrom: string;
  runTo: string;
  sessions: number;
  paramsNote: string;
  configNote: string;
  initCash: number;
  stats: PerfStats;
  /** Benchmark total return %; defaults to stats.benchmarkReturnPct. */
  benchmarkTotalReturnPct?: number | null;
  benchmarkAnnualReturnPct?: number | null;
  tradeCount: number;
  rewardScore: number | null;
};

export async function persistBacktestArchive(
  ctx: Ctx,
  input: BacktestArchiveInput,
  labels: { strategy: string; range: string },
): Promise<number | null> {
  try {
    const db = ctx.db<typeof schema>();
    const r2 = (v: number | null): number | null =>
      v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100;
    const r4 = (v: number | null): number | null =>
      v == null || !Number.isFinite(v) ? null : Math.round(v * 10000) / 10000;
    const s = input.stats;
    const benchTotal =
      input.benchmarkTotalReturnPct ?? s.benchmarkReturnPct;
    const benchAnnual =
      input.benchmarkAnnualReturnPct ??
      annualizePct(benchTotal, s.tradingDays);
    const inserted = await db
      .insert(schema.strategyBacktestArchives)
      .values({
        strategy: input.strategy,
        strategyLabel: labels.strategy,
        symbol: input.symbol,
        symbolName: input.symbolName,
        source: input.source,
        rangeKey: input.rangeKey,
        rangeLabel: labels.range,
        requestedFrom: input.requestedFrom,
        requestedTo: input.requestedTo,
        runFrom: input.runFrom,
        runTo: input.runTo,
        sessions: input.sessions,
        periodDays: s.periodDays,
        paramsNote: input.paramsNote,
        configNote: input.configNote,
        initCash: Math.round(input.initCash * 100) / 100,
        startValue: Math.round(s.startValue * 100) / 100,
        endValue: Math.round(s.endValue * 100) / 100,
        totalReturnPct: r2(s.totalReturnPct) ?? 0,
        annualReturnPct: r2(s.annualReturnPct),
        benchmarkTotalReturnPct: r2(benchTotal),
        benchmarkAnnualReturnPct: r2(benchAnnual),
        maxDrawdownPct: r2(s.maxDrawdownPct) ?? 0,
        maxDrawdownDays: s.maxDrawdownDays,
        sharpe: r4(s.sharpe),
        sortino: r4(s.sortino),
        calmar: r4(s.calmar),
        winRatePct: r2(s.winRatePct),
        tradeCount: input.tradeCount,
        profitFactor: r4(s.profitFactor),
        bestTradePct: r2(s.bestTradePct),
        worstTradePct: r2(s.worstTradePct),
        rewardScore: r2(input.rewardScore),
      })
      .returning({ id: schema.strategyBacktestArchives.id });
    ctx.invalidateQueries();
    return inserted[0]?.id ?? null;
  } catch {
    return null;
  }
}
