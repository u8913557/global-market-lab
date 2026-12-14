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
      if (!methodsReady) return Response.json({ ok: false });
      db.insert(schema.methodPredictions).values({ date, method: "tech", probability: 55 }).run();
    }
    if (name === "generateDailyReport") {
      db.insert(schema.dailyReports).values({ date, payload: "{}" }).run();
    }
    return Response.json({ ok: true, date });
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
