// P0–P6 同步共用模組測試：valuation / receipts / performance /
// rebalance / quote-session 的計算語意。
import { describe, expect, test } from "bun:test";
import { performance, xirr } from "../src/shared/performance";
import { judgeQuoteFreshness, taipeiClockOf } from "../src/shared/quote-session";
import { plan } from "../src/shared/rebalance";
import { eligibleShares, paidBy, reinvestableBalance } from "../src/shared/receipts";
import {
  sameSession,
  valuationCoverage,
  valuationDay,
  valuationTotals,
} from "../src/shared/valuation";

describe("valuation", () => {
  test("基準日取最新報價日，不混合交易日", () => {
    expect(valuationDay(["2026-12-24", undefined, "2026-12-26"])).toBe(
      "2026-12-26",
    );
    expect(sameSession("2026-12-24", "2026-12-26")).toBe(false);
    const cov = valuationCoverage([
      { code: "0050", quoteDate: "2026-12-26" },
      { code: "2330", quoteDate: "2026-12-24" },
      { code: "1101" },
    ]);
    expect(cov.complete).toBe(false);
    expect(cov.missing).toEqual(["2330", "1101"]);
    expect(cov.priced).toBe(1);
  });
  test("valuationTotals：同日完整、舊價不混算、缺價保留部分、空帳戶不擋合併", () => {
    const rows = [
      { code: "0050", shares: 1000, cost: 50000, price: 60, quoteDate: "2026-12-24" },
      { code: "00878", shares: 2000, cost: 40000, price: 25, quoteDate: "2026-12-24" },
    ];
    const full = valuationTotals(rows);
    expect(full.complete).toBe(true);
    expect(full.totalMarketValue).toBe(110000);
    expect(full.unrealizedPnl).toBe(20000);
    // 一檔只有舊報價：完整市值不可得，部分只計基準日那檔。
    const mixed = valuationTotals([
      rows[0]!,
      { ...rows[1]!, quoteDate: "2026-12-23" },
    ]);
    expect(mixed.complete).toBe(false);
    expect(mixed.missing).toEqual(["00878"]);
    expect(mixed.totalMarketValue).toBeNull();
    expect(mixed.unrealizedPnl).toBeNull();
    expect(mixed.quotedMarketValue).toBe(60000);
    expect(mixed.priced).toBe(1);
    // 缺價（price null）同樣不可得、部分保留。
    const noPrice = valuationTotals([
      rows[0]!,
      { ...rows[1]!, price: null, quoteDate: undefined },
    ]);
    expect(noPrice.totalMarketValue).toBeNull();
    expect(noPrice.quotedMarketValue).toBe(60000);
    // 空帳戶：完整、合計 0。
    const empty = valuationTotals([]);
    expect(empty.complete).toBe(true);
    expect(empty.totalMarketValue).toBe(0);
    expect(empty.unrealizedPnl).toBe(0);
    // 指定全域基準日：本組全是前一日報價 → 全部缺基準日報價。
    const stale = valuationTotals(rows, { day: "2026-12-26" });
    expect(stale.complete).toBe(false);
    expect(stale.quotedMarketValue).toBeNull();
    expect(stale.missing).toEqual(["0050", "00878"]);
  });
});

describe("receipts", () => {
  test("待確認與未發放不計入實收", () => {
    expect(paidBy({ payDate: "2026-12-20", confirmed: false }, "2026-12-26")).toBe(false);
    expect(paidBy({ payDate: "2026-12-20", confirmed: null }, "2026-12-26")).toBe(true);
    expect(paidBy({ payDate: "2027-01-10" }, "2026-12-26")).toBe(false);
  });
  test("除息後買進不計、賣出保留權益", () => {
    const trades = [
      { date: "2026-12-10", side: "buy", shares: 1000 },
      { date: "2026-12-20", side: "sell", shares: 500 },
    ];
    // 目前 1500 股；除息日 12/15：資格 = 1500 + 500（除息後賣出）= 2000
    expect(eligibleShares(1500, "2026-12-15", trades)).toBe(2000);
    // 除息日 12/05：資格 = 1500 - 1000 + 500 = 1000
    expect(eligibleShares(1500, "2026-12-05", trades)).toBe(1000);
  });
  test("可再投入餘額", () => {
    const receipts = [
      { payDate: "2026-11-01", netAmount: 10000, confirmed: true },
      { payDate: "2026-12-01", netAmount: 5000, confirmed: false },
    ];
    expect(reinvestableBalance(receipts, 3000, "2026-12-26")).toBe(7000);
  });
});

describe("performance", () => {
  test("xirr 基本", () => {
    const r = xirr([
      { date: "2025-01-01", amount: -100 },
      { date: "2026-01-01", amount: 110 },
    ]);
    expect(r).not.toBeNull();
    expect(Math.abs((r ?? 0) - 0.1)).toBeLessThan(0.01);
    expect(xirr([{ date: "2025-01-01", amount: -100 }])).toBeNull();
  });
  test("twr/回撤/含息損益", () => {
    const perf = performance(
      [
        { date: "2026-01-01", total: 100 },
        { date: "2026-06-01", total: 90 },
        { date: "2027-01-01", total: 121 },
      ],
      [{ date: "2026-06-01", amount: 10 }],
    );
    expect(perf).not.toBeNull();
    // wealth = (90+10)/100 * 121/90 = 1.344
    expect(Math.abs((perf?.twr ?? 0) - 0.3444)).toBeLessThan(0.001);
    expect(perf?.profit).toBeCloseTo(31, 6);
    expect(performance([{ date: "2026-01-01", total: 100 }], [])).toBeNull();
  });
});

describe("rebalance", () => {
  test("只補低於目標、整股、剩現金", () => {
    const result = plan(
      [
        { code: "0050", mv: 80000, shares: 1000 },
        { code: "00878", mv: 20000, shares: 1000 },
      ],
      { "0050": 50, "00878": 50 },
      10000,
    );
    expect(result).not.toBeNull();
    expect(result?.orders[0]?.qty).toBe(0);
    expect(result?.orders[1]?.qty).toBe(500);
    expect(result?.cash).toBe(0);
  });
  test("目標合計非 100 回 null", () => {
    expect(
      plan([{ code: "0050", mv: 100, shares: 1 }], { "0050": 90 }, 100),
    ).toBeNull();
  });
});

describe("quote-session", () => {
  test("盤前上一交易日收盤不判過期", () => {
    // 2026-12-28 週一 08:00 台北
    const now = taipeiClockOf(Date.parse("2026-12-28T08:00:00+08:00"));
    const f = judgeQuoteFreshness(
      { tradeDate: "2026-12-24", tradeTime: "13:30:00" },
      now,
      { isTradingDay: () => true },
    );
    expect(f.stale).toBe(false);
    expect(f.sessionState).toBe("pre_open");
  });
  test("盤中舊日期判過期", () => {
    const now = taipeiClockOf(Date.parse("2026-12-28T10:00:00+08:00"));
    const f = judgeQuoteFreshness(
      { tradeDate: "2026-12-24", tradeTime: "13:30:00" },
      now,
      { isTradingDay: () => true },
    );
    expect(f.stale).toBe(true);
  });
});
