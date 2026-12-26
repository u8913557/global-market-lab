import { afterEach, test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DividendSyncConflict, personalSync } from "../src/personal-sync";
import { createMorningScheduler } from "../src/scheduler";
import { persistStrategyRun } from "../src/strategy-persistence";
import * as schema from "../src/schema";

const openDatabases: Database[] = [];
afterEach(() => { for (const database of openDatabases.splice(0)) database.close(false); });
function testDatabase() {
  const sqlite = new Database(":memory:");
  openDatabases.push(sqlite);
  return sqlite;
}

function migrated(sqlite: Database) {
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "drizzle" });
  return db;
}

const receipt = {
  key: "550e8400-e29b-41d4-a716-446655440000",
  account: "帳號一" as const, symbol: "0050", name: "Fixture",
  exDate: "2025-01-10", payDate: "2025-02-10", units: 100, perUnit: 1,
  grossAmount: 100, netAmount: 100,
};

test("dividend sync deduplicates concurrent copies, but conflicting values roll back the batch", () => {
  const sqlite = testDatabase();
  migrated(sqlite);
  const sync = personalSync(sqlite);
  const write = (dividends: (typeof receipt)[]) => sync.write.immediate({
    holdings: [], deletedDividends: [], dividends,
  });
  write([receipt]);
  write([receipt, { ...receipt, key: "550e8400-e29b-41d4-a716-446655440001" }]);
  expect(sync.snapshot().dividends).toHaveLength(1);
  const other = { ...receipt, symbol: "0056", key: "550e8400-e29b-41d4-a716-446655440002" };
  expect(() => write([other, {
    ...receipt, netAmount: 99, key: "550e8400-e29b-41d4-a716-446655440003",
  }])).toThrow(DividendSyncConflict);
  expect(sync.snapshot().dividends).toHaveLength(1);
  write([other]);
  expect(sync.snapshot().dividends).toHaveLength(2);
});

test("a rejected strategy write retains the previous latest run and positions", () => {
  const sqlite = testDatabase();
  const db = migrated(sqlite);
  const latest = { strategy: "buyhold", source: "single" as const, runSymbol: "0050" };
  const positions = [{ ...latest, symbol: "0050", shares: 100 }];
  persistStrategyRun(db, { latest, positions, orders: [] });
  sqlite.exec("CREATE TRIGGER reject_test_run BEFORE INSERT ON strategy_latest_runs BEGIN SELECT RAISE(ABORT,'test'); END");
  expect(() => persistStrategyRun(db, {
    latest: { ...latest, runSymbol: "0056" }, positions: [], orders: [],
  })).toThrow();
  expect(db.select().from(schema.strategyPositions).get()?.shares).toBe(100);
  expect(db.select().from(schema.strategyLatestRuns).get()?.runSymbol).toBe("0050");
});

test("morning catch-up waits for both lock groups, then persists the report and skips reruns", async () => {
  const sqlite = testDatabase();
  const db = migrated(sqlite);
  const date = "2025-02-10";
  let time = new Date(date + "T07:52:00+08:00");
  let methodsReady = false;
  const calls: string[] = [];
  const tick = createMorningScheduler(async (name, args) => {
    calls.push(name);
    if (name === "lockPrediction") {
      expect(args).toEqual({ kind: "final", scheduledTargetDate: date });
      db.insert(schema.marketPredictions).values({ date, probability: 55 }).run();
    }
    if (name === "lockMethodPredictions") {
      if (!methodsReady) return { ok: false };
      for (const method of ["tech","arima","hht","bbands","lstm"] as const) db.insert(schema.methodPredictions).values({ date, method, probability: 55 }).run();
    }
    if (name === "generateDailyReport") {
      db.insert(schema.dailyReports).values({ date, payload: "{}" }).run();
    }
    return { ok: true, date };
  }, sqlite, () => time);
  await tick();
  expect(calls).toEqual(["lockPrediction", "lockMethodPredictions"]);
  methodsReady = true;
  await tick();
  await tick();
  expect(calls).toEqual(["lockPrediction", "lockMethodPredictions", "lockMethodPredictions", "generateDailyReport"]);
  time = new Date("2025-02-11T09:01:00+08:00");
  await tick();
  expect(calls).toHaveLength(4);
});

test("upgrade from migration 0034 preserves an existing dividend", async () => {
  const sqlite = testDatabase();
  const db = drizzle(sqlite, { schema });
  const previous = mkdtempSync(join(tmpdir(), "market-lab-migrations-"));
  const journal = await Bun.file("drizzle/meta/_journal.json").json() as {
    entries: { tag: string; when: number }[];
  };
  const entries = journal.entries.slice(0, 34);
  try {
    mkdirSync(join(previous, "meta"));
    writeFileSync(join(previous, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
    for (const { tag } of entries) copyFileSync(join("drizzle", tag + ".sql"), join(previous, tag + ".sql"));
    migrate(db, { migrationsFolder: previous });
    db.insert(schema.dividendRecords).values(receipt).run();
    migrate(db, { migrationsFolder: "drizzle" });
    expect(db.select().from(schema.dividendRecords).get()?.netAmount).toBe(100);
    const applied = sqlite.query("SELECT created_at FROM __drizzle_migrations").values().flat();
    expect(journal.entries.every(entry => applied.includes(entry.when))).toBe(true);
  } finally {
    rmSync(previous, { recursive: true, force: true });
  }
});

test("automatic index backtest does not alter the strategy ledger or archives", async () => {
  const { Actions } = await import("../src/actions");
  const sqlite = testDatabase();
  const db = migrated(sqlite);
  const prices = [];
  for (let i = 0; i < 440; i++) {
    const date = new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10);
    const close = 100 + i;
    prices.push({ date, open: close, high: close, low: close, close });
  }
  db.insert(schema.indexHistory).values(prices).run();
  const action = Actions.runStrategyBacktest;
  const ctx = {
    db: () => db,
    personal: personalSync(sqlite),
    invalidateQueries: () => {},
    inference: { complete: () => { throw new Error("Unexpected inference"); } },
  } as Parameters<typeof action.handler>[0];
  const args = { symbol: "t00", strategy: "buyhold", from: "2021-02-01", to: "2021-02-28" };
  const manual = await action.handler(ctx, action.request.parse({ ...args, archive: true }));
  expect(manual.ok).toBe(true);
  expect(manual.archiveId).not.toBeNull();
  const previous = [
    db.select().from(schema.strategyOrders).all(),
    db.select().from(schema.strategyPositions).all(),
    db.select().from(schema.strategyLatestRuns).all(),
    db.select().from(schema.strategyBacktestArchives).all(),
  ];
  const preview = await action.handler(ctx, action.request.parse({ ...args, archive: false }));
  expect(preview.ok).toBe(true);
  expect(preview.archiveId).toBeNull();
  expect([
    db.select().from(schema.strategyOrders).all(),
    db.select().from(schema.strategyPositions).all(),
    db.select().from(schema.strategyLatestRuns).all(),
    db.select().from(schema.strategyBacktestArchives).all(),
  ]).toEqual(previous);
});

test("a failed paper trade leaves cash and positions intact and a replay only books once", async () => {
  const { Actions } = await import("../src/actions");
  const sqlite = testDatabase();
  const db = migrated(sqlite);
  db.insert(schema.portfolioState).values({ id: 1, cash: 1000000, startingCash: 1000000 }).run();
  const trade = Actions.recordPortfolioTrade;
  const ctx = { db: () => db, personal: personalSync(sqlite), invalidateQueries: () => {} } as unknown as Parameters<typeof trade.handler>[0];
  const args = trade.request.parse({ symbol: "0050", date: "2026-12-14", side: "buy", price: 50, shares: 1000, mantra: "" });
  sqlite.exec("CREATE TRIGGER reject_paper_trade BEFORE INSERT ON portfolio_trades BEGIN SELECT RAISE(ABORT,'test'); END");
  await expect(trade.handler(ctx, args)).rejects.toThrow();
  expect(db.select().from(schema.portfolioState).get()?.cash).toBe(1000000);
  expect(db.select().from(schema.positions).all()).toHaveLength(0);
  sqlite.exec("DROP TRIGGER reject_paper_trade");
  await trade.handler(ctx, args);
  await trade.handler(ctx, args);
  expect(db.select().from(schema.portfolioState).get()?.cash).toBe(950000);
  expect(db.select().from(schema.positions).get()?.shares).toBe(1000);
  expect(db.select().from(schema.portfolioTrades).all()).toHaveLength(1);
});

test("rotation values month-end before the next open and keeps partially sold shares", async () => {
  const { barsFromRows, simulateRotation } = await import("../src/engine");
  const dates = ["2025-12-30", "2025-12-31", "2026-01-02", "2026-01-30", "2026-02-02", "2026-02-03"];
  const rows = (prices: number[], opens = prices, volumes = dates.map(() => 100000)) =>
    dates.map((date, i) => ({ date, close: prices[i]!, open: opens[i]!, high: Math.max(prices[i]!, opens[i]!), low: Math.min(prices[i]!, opens[i]!), volume: volumes[i] }));
  const basket = [
    { symbol: "0050", tickKind: "etf" as const, bars: barsFromRows(rows([99, 100, 101, 100, 95, 96], [99, 100, 101, 100, 95, 96], [100000, 100000, 100000, 100000, 100, 100000])) },
    { symbol: "0056", tickKind: "etf" as const, bars: barsFromRows(rows([100, 100, 100, 110, 110, 111])) },
  ];
  const options = { initCash: 10000, lotSize: 1, feeRate: 0, allowOddLot: true, lookback: 1 };
  const plain = simulateRotation(basket, dates.slice(2), options);
  expect(plain.legs.slice(1).map(x => x.date)).toEqual(["2026-02-02", "2026-02-02"]);
  const firstBuy = plain.legs[0]!;
  expect(plain.equity[1]).toBeCloseTo(10000 - firstBuy.amount + firstBuy.shares * 100);
  const real = simulateRotation(basket, dates.slice(2), {
    ...options, realMode: { feeDiscount: 0.6, slippageBps: 0, volumeLimitPct: 5 },
  });
  const sale = real.legs.find(x => x.side === "sell")!;
  expect(sale.shares).toBe(5);
  expect(real.legs.some(x => x.symbol === "0056" && x.side === "buy")).toBe(false);
  expect(real.equity[3]! - real.equity[2]!).toBeCloseTo(real.legs[0]!.shares - sale.shares);
});

test("non-finite indicator windows recover and flat RSI stays neutral", async () => {
  const { smaSeries, emaSeries, rsiSeries, barsFromRows } = await import("../src/engine");
  const values = Float64Array.of(10, 11, NaN, 13, 14, 15);
  expect(smaSeries(values, 2)[4]).toBe(13.5);
  // Space engine semantics (source of truth): emaSeries forward-fills
  // non-finite bars instead of restarting after the gap, so the NaN
  // at index 2 is filled with 11 and the recursion runs
  // 10.5 -> 10.833... -> 12.277... -> 13.425925... at index 4
  // (the old restart semantics gave 13.5).
  expect(emaSeries(values, 2)[4]).toBeCloseTo(13.425925925925926, 12);
  expect(rsiSeries(values, 2)[5]).toBe(100);
  expect(rsiSeries(Float64Array.of(10, 10, 10), 2)[2]).toBe(50);
  // Same forward-fill semantics in barsFromRows (Space source): a
  // non-finite OHLC print is a data hole filled from the previous
  // finite value, not a RangeError; a leading hole stays NaN.
  const holed = barsFromRows([
    { date: "2025-01-01", open: 1, high: 1, low: 1, close: NaN },
    { date: "2025-01-02", open: 2, high: 2, low: 2, close: 10 },
    { date: "2025-01-03", open: 3, high: 3, low: 3, close: NaN },
  ]);
  expect(Number.isNaN(holed.close[0])).toBe(true);
  expect(holed.close[2]).toBe(10);
});

test("thesis ranges deduplicate and a rejected replacement retains the old thesis and ranges", async () => {
  const { Actions } = await import("../src/actions");
  const sqlite = testDatabase();
  const db = migrated(sqlite);
  const action = Actions.saveThesis;
  const ctx = { db: () => db, personal: personalSync(sqlite), invalidateQueries: () => {} } as unknown as Parameters<typeof action.handler>[0];
  const args = { symbol: "0050", statement: "Fixture thesis", invalidation: "Fixture condition" };
  const write = (statement: string, ranges: { metricKey: string; rangeText: string }[]) =>
    action.handler(ctx, action.request.parse({ ...args, statement, ranges }));
  await write(args.statement, [
    { metricKey: "test", rangeText: "first" },
    { metricKey: "test", rangeText: "last" },
  ]);
  expect(db.select().from(schema.thesisMetricRanges).all().map(row => row.rangeText)).toEqual(["last"]);
  sqlite.exec("CREATE TRIGGER reject_test_range BEFORE INSERT ON thesis_metric_ranges BEGIN SELECT RAISE(ABORT,'test'); END");
  await expect(write("Second thesis", [{ metricKey: "test", rangeText: "second" }])).rejects.toThrow();
  expect(db.select().from(schema.theses).get()?.statement).toBe(args.statement);
  expect(db.select().from(schema.thesisMetricRanges).get()?.rangeText).toBe("last");
});

test("failed simulation buys and sells preserve the comparison account", async () => {
  const { Actions } = await import("../src/actions");
  const sqlite = testDatabase();
  const db = migrated(sqlite);
  const account = { label: "Fixture", startDate: "2026-12-01", cash: 100000, startingCash: 100000 };
  db.insert(schema.simAccounts).values([{ key: "dca", ...account }, { key: "channel", ...account }]).run();
  db.insert(schema.simSnapshots).values(["2026-11-26", "2026-12-01"].map(date => ({
    date, accountKey: "mantra", cash: 100000, positionsValue: 0, totalAssets: 100000,
  }))).run();
  db.insert(schema.simPositions).values({
    accountKey: "dca", era: 1, symbol: "0050", name: "Fixture", shares: 100, avgCost: 45,
  }).run();
  sqlite.exec("CREATE TRIGGER reject_sim_trade BEFORE INSERT ON sim_trades BEGIN SELECT RAISE(ABORT,'test'); END");
  const action = Actions.recordSimTrade;
  const ctx = { db: () => db, personal: personalSync(sqlite), invalidateQueries: () => {} } as unknown as Parameters<typeof action.handler>[0];
  for (const side of ["buy", "sell"] as const) {
    const args = action.request.parse({ accountKey: "dca", symbol: "0050", side, price: 50, shares: 20, date: "2026-12-14" });
    await expect(action.handler(ctx, args)).rejects.toThrow("test");
    expect(db.select().from(schema.simAccounts).all().find(x => x.key === "dca")?.cash).toBe(100000);
    expect(db.select().from(schema.simPositions).get()?.shares).toBe(100);
    expect(db.select().from(schema.simTrades).all()).toHaveLength(0);
  }
});

import { simulateDividendReinvest } from "../src/engine";

test("dividend reinvestment shares bought on an ex-date earn no dividend that day", () => {
  const dates = ["2025-01-02", "2025-01-03", "2025-01-06", "2025-01-07"];
  const px = new Float64Array([10, 10, 10, 10]);
  const bars = { dates, open: px, high: px, low: px, close: px };
  const result = simulateDividendReinvest(
    bars,
    [
      { date: "2025-01-03", amountPerShare: 1 },
      { date: "2025-01-06", amountPerShare: 1 },
    ],
    { initCash: 10000, lotSize: 1000, feeRate: 0 },
  );
  // Day 2: 1,000 shares held from day 1 close earn NT$1,000, reinvested
  // at day 3 open into 100 more shares. Day 3 is also an ex-date, but
  // those 100 shares were not held at day 2 close, so day 3 pays on
  // 1,000 shares only (not 1,100).
  expect(result.events.map((e) => e.sharesHeld)).toEqual([1000, 1000]);
  expect(result.totalDividends).toBe(2000);
});
