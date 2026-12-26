// Engine pure-function tests (P1, 2026-12-26). Lives in
// server/test/ (not server/src/) so the self-hosted tree syncs
// the same shared test file; run with `bun run test`
// (package.json: bun test server/test). Covers the engine core:
// ATR semantics, unified valuation, five-k vote, 昨收 cross-check,
// signal lights, trading-calendar dates, tick/commission/tax and
// the dividend-reinvestment regression (moved from
// server/src/engine.test.ts).
import { describe, expect, test } from "bun:test";
import {
  atrColumn,
  atrLast,
  channelVoteTarget,
  computeSignalIndicators,
  computeSignalLight,
  countTradingDays,
  crossCheckBasePrice,
  isTradingDay,
  isValidTickPrice,
  limitDownPrice,
  limitUpPrice,
  nextTradingDay,
  prevTradingDay,
  realCommission,
  realTax,
  roundToTickPrice,
  signalLightAt,
  simulateDividendReinvest,
  smaSeries,
  tickSizeFor,
  valuePositions,
  type Bars,
} from "../src/engine";

function barsFromCloses(closes: number[], spread = 0.01): Bars {
  const dates = closes.map(
    (_, i) => `2026-${String(1 + Math.floor(i / 28)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`,
  );
  return {
    dates,
    open: Float64Array.from(closes),
    high: Float64Array.from(closes, (c) => c * (1 + spread)),
    low: Float64Array.from(closes, (c) => c * (1 - spread)),
    close: Float64Array.from(closes),
  };
}


// Regression test for the PR#2 fix (dividend reinvestment ex-date
// eligibility): shares bought at a session's open — a reinvestment,
// or the initial buy on the window's first session — must not earn
// that same session's dividend. Only shares held at the previous
// session's close are eligible.

function flatBars(dates: string[], price: number): Bars {
  const col = () => new Float64Array(dates.map(() => price));
  return { dates, open: col(), high: col(), low: col(), close: col() };
}

describe("simulateDividendReinvest ex-date eligibility", () => {
  test("reinvestment bought on an ex-date earns no dividend that day", () => {
    // Price flat at 10, NT$10,000 buys 1,000 shares on day 1.
    const bars = flatBars(
      ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09"],
      10,
    );
    const result = simulateDividendReinvest(
      bars,
      [
        // Ex-date on the initial-buy session: nothing held at the
        // previous close, so no dividend at all.
        { date: "2026-01-05", amountPerShare: 1 },
        // Pays on the 1,000 shares held; reinvested at the next
        // session's (01-07) open into 100 more shares.
        { date: "2026-01-06", amountPerShare: 1 },
        // Same session as that reinvestment buy: only the 1,000
        // shares held at the 01-06 close are eligible, not 1,100.
        { date: "2026-01-07", amountPerShare: 1 },
        // By now both reinvestments (01-07 and 01-08 opens) are
        // held at the previous close: all 1,200 shares pay.
        { date: "2026-01-09", amountPerShare: 1 },
      ],
      { initCash: 10_000, lotSize: 1000, feeRate: 0 },
    );

    expect(result.events.map((e) => [e.date, e.sharesHeld, e.cashAmount])).toEqual([
      ["2026-01-06", 1000, 1000],
      ["2026-01-07", 1000, 1000],
      ["2026-01-09", 1200, 1200],
    ]);
    expect(result.totalDividends).toBe(3200);
    expect(result.endShares).toBe(1200);
  });
});

// --- ATR: one implementation, three named semantics -------------
describe("atrColumn semantics", () => {
  // Flat 100 with high 101 / low 99: every true range is exactly 2
  // in price units and log(101/99) in log units.
  const n = 40;
  const high = new Float64Array(n).fill(101);
  const low = new Float64Array(n).fill(99);
  const close = new Float64Array(n).fill(100);

  test("wilder-price-incl-first seeds after the window, value 2", () => {
    const col = atrColumn(high, low, close, 14, "wilder-price-incl-first");
    expect(Number.isNaN(col[13] ?? NaN)).toBe(false);
    expect(atrLast(col)).toBeCloseTo(2, 12);
    // Legacy warmup: exactly `period` bars never produce a value.
    const short = atrColumn(
      high.slice(0, 14),
      low.slice(0, 14),
      close.slice(0, 14),
      14,
      "wilder-price-incl-first",
    );
    expect(atrLast(short)).toBeNull();
  });

  test("wilder-price needs 14 true ranges from bar 2 on", () => {
    expect(
      atrLast(
        atrColumn(
          high.slice(0, 14),
          low.slice(0, 14),
          close.slice(0, 14),
          14,
          "wilder-price",
        ),
      ),
    ).toBeNull();
    expect(atrLast(atrColumn(high, low, close, 14, "wilder-price"))).toBeCloseTo(
      2,
      12,
    );
  });

  test("sma-log-incl-first is the mean log true range (ratio)", () => {
    const col = atrColumn(high, low, close, 14, "sma-log-incl-first");
    expect(Number.isNaN(col[12] ?? NaN)).toBe(true);
    expect(col[13]).toBeCloseTo(Math.log(101 / 99), 12);
    expect(atrLast(col)).toBeCloseTo(Math.log(101 / 99), 12);
  });

  test("incl-first and wilder-price differ when the first bar is wide", () => {
    const h = Float64Array.from(high);
    const l = Float64Array.from(low);
    h[0] = 130;
    l[0] = 70; // first-bar true range 60, counted only incl-first
    const incl = atrLast(atrColumn(h, l, close, 14, "wilder-price-incl-first"));
    const excl = atrLast(atrColumn(h, l, close, 14, "wilder-price"));
    expect(incl).not.toBeNull();
    expect(excl).not.toBeNull();
    expect(incl ?? 0).toBeGreaterThan(excl ?? 0);
  });

  test("non-finite bars delay the Wilder seed, never poison it", () => {
    const h = Float64Array.from(high);
    h[0] = NaN;
    h[1] = NaN;
    expect(
      atrLast(atrColumn(h, low, close, 14, "wilder-price-incl-first")),
    ).toBeCloseTo(2, 12);
  });
});

// --- Unified missing-quote valuation ----------------------------
describe("valuePositions （缺報價不可得）", () => {
  const positions = [
    { symbol: "0050", shares: 1000, avgCost: 90 },
    { symbol: "0056", shares: 2000, avgCost: 50 },
  ];

  test("all quoted: totals are the plain sums", () => {
    const v = valuePositions(positions, (s) => (s === "0050" ? 100 : 55));
    expect(v.positionsValue).toBe(210_000);
    expect(v.unrealizedPnl).toBe(20_000);
    expect(v.totalAssets(10_000)).toBe(220_000);
    expect(v.missingSymbols).toEqual([]);
    expect(v.quotedCount).toBe(2);
  });

  test("one missing quote: position and totals null, partial disclosed", () => {
    const v = valuePositions(positions, (s) => (s === "0050" ? 100 : null));
    const missing = v.valued.find((p) => p.symbol === "0056");
    expect(missing?.marketValue).toBeNull();
    expect(missing?.unrealizedPnl).toBeNull();
    expect(missing?.unrealizedPct).toBeNull();
    expect(v.positionsValue).toBeNull();
    expect(v.unrealizedPnl).toBeNull();
    expect(v.totalAssets(10_000)).toBeNull();
    expect(v.quotedValue).toBe(100_000); // partial sum, not a total
    expect(v.missingSymbols).toEqual(["0056"]);
    expect(v.quotedCount).toBe(1);
  });

  test("zero-share rows are not positions", () => {
    const v = valuePositions(
      [{ symbol: "0050", shares: 0, avgCost: 90 }],
      () => null,
    );
    expect(v.valued).toEqual([]);
    expect(v.positionsValue).toBe(0);
  });
});

// --- Five-k vote -------------------------------------------------
describe("channelVoteTarget", () => {
  test(">=3 bullish of 5 => 1.5x, else 0.5x", () => {
    expect(channelVoteTarget([1.5, 1.5, 1.5, 0.5, 0.5], 0.5)).toEqual({
      votes: 3,
      voteTarget: 1.5,
    });
    expect(channelVoteTarget([1.5, 1.5, 0.5, 0.5, 0.5], 1.5)).toEqual({
      votes: 2,
      voteTarget: 0.5,
    });
    expect(channelVoteTarget([1.5, 1.5, 1.5, 1.5, 1.5], 0.5).voteTarget).toBe(1.5);
    expect(channelVoteTarget([0.5, 0.5, 0.5, 0.5, 0.5], 1.5).voteTarget).toBe(0.5);
  });

  test("warmup (fewer than 5 voters) falls back to reference target", () => {
    expect(channelVoteTarget([1.5, 1.5, 1.5], 0.5)).toEqual({
      votes: 3,
      voteTarget: 0.5,
    });
  });
});

// --- 昨收 cross-check --------------------------------------------
describe("crossCheckBasePrice", () => {
  test("match within tolerance, mismatch beyond", () => {
    expect(crossCheckBasePrice(38_926, 38_926).status).toBe("match");
    expect(crossCheckBasePrice(38_926.4, 38_926).status).toBe("match");
    const bad = crossCheckBasePrice(38_926, 37_364);
    expect(bad.status).toBe("mismatch");
    expect(bad.diff).toBe(38_926 - 37_364);
  });

  test("no official yet => unavailable; no candidate => no-candidate", () => {
    expect(crossCheckBasePrice(38_926, null).status).toBe("unavailable");
    expect(crossCheckBasePrice(null, 38_926).status).toBe("no-candidate");
    expect(crossCheckBasePrice(0, 38_926).status).toBe("no-candidate");
  });
});

// --- Signal lights ------------------------------------------------
describe("signal lights", () => {
  test("too few bars => insufficient, no indicators", () => {
    const bars = barsFromCloses(Array.from({ length: 30 }, (_, i) => 100 + i));
    const r = computeSignalLight(bars);
    expect(r.light).toBe("insufficient");
    expect(r.indicators).toBeNull();
  });

  test("long uptrend produces a judged light; prefix equivalence holds", () => {
    const closes = Array.from({ length: 220 }, (_, i) =>
      100 * Math.pow(1.003, i),
    );
    const bars = barsFromCloses(closes);
    const full = computeSignalLight(bars);
    expect(full.light).not.toBe("insufficient");
    expect(full.indicators).not.toBeNull();
    // signalLightAt on precomputed columns == computeSignalLight
    // on the prefix (the replay contract).
    const series = computeSignalIndicators(bars);
    const at = signalLightAt(series, 150);
    const prefix: Bars = {
      dates: bars.dates.slice(0, 151),
      open: bars.open.slice(0, 151),
      high: bars.high.slice(0, 151),
      low: bars.low.slice(0, 151),
      close: bars.close.slice(0, 151),
    };
    expect(at.light).toBe(computeSignalLight(prefix).light);
    expect(at.date).toBe(bars.dates[150] ?? null);
  });
});

// --- Trading-calendar dates ---------------------------------------
describe("trading calendar", () => {
  const cal = ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-28"];
  test("is/next/prev/count", () => {
    expect(isTradingDay(cal, "2026-12-24")).toBe(true);
    expect(isTradingDay(cal, "2026-12-25")).toBe(false);
    expect(nextTradingDay(cal, "2026-12-24")).toBe("2026-12-28");
    expect(nextTradingDay(cal, "2026-12-25")).toBe("2026-12-28");
    expect(nextTradingDay(cal, "2026-12-28")).toBeNull();
    expect(prevTradingDay(cal, "2026-12-28")).toBe("2026-12-24");
    expect(prevTradingDay(cal, "2026-12-21")).toBeNull();
    expect(countTradingDays(cal, "2026-12-22", "2026-12-28")).toBe(4);
    expect(countTradingDays(cal, "2026-12-25", "2026-12-27")).toBe(0);
  });
});

// --- Tick / limits / commission / tax ------------------------------
describe("tick, limits, fees", () => {
  test("tick sizes and validity", () => {
    expect(tickSizeFor(9.99, "stock")).toBe(0.01);
    expect(tickSizeFor(49.95, "stock")).toBe(0.05);
    expect(tickSizeFor(50, "stock")).toBe(0.1);
    expect(tickSizeFor(500, "stock")).toBe(1);
    expect(tickSizeFor(29.84, "etf")).toBe(0.01);
    expect(isValidTickPrice(49.95, "stock")).toBe(true);
    expect(isValidTickPrice(49.93, "stock")).toBe(false);
    expect(roundToTickPrice(49.93, "stock")).toBe(49.95);
  });

  test("daily limits are ±10% snapped to tick", () => {
    expect(limitUpPrice(100, "stock")).toBe(110);
    expect(limitDownPrice(100, "stock")).toBe(90);
  });

  test("commission floor and tax rates", () => {
    expect(realCommission(0, 0.6)).toBe(0);
    expect(realCommission(1_000, 0.6)).toBe(20); // NT$20 floor
    expect(realCommission(1_000_000, 0.6)).toBe(855);
    expect(realTax(1_000_000, "stock")).toBe(3_000);
    expect(realTax(1_000_000, "etf")).toBe(1_000);
    expect(realTax(1_000_000, null)).toBe(0);
  });

  test("sma warmup is NaN, then the plain mean", () => {
    const col = smaSeries(Float64Array.from([1, 2, 3, 4, 5]), 3);
    expect(Number.isNaN(col[1] ?? NaN)).toBe(true);
    expect(col[2]).toBe(2);
    expect(col[4]).toBe(4);
  });
});
