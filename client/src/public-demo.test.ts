import { test, expect } from "bun:test";
import {
  demoRead,
  portfolio,
  receipts,
  quotes,
} from "./public-fixture";
import { sections } from "./App/navigation";
import { PAGES } from "./data";
import { dividendCashflowResponse } from "../../server/src/shared-opening-replay";
test("public navigation covers each page once", () => {
  expect(sections.flatMap((s) => s.items).sort()).toEqual(
    PAGES.map((p) => p.key).sort(),
  );
});
test("demo rejects writes and unknown requests", () => {
  for (const action of [
    "addRealTrade",
    "addDividendRecord",
    "deleteDividendRecord",
    "askQuestion",
    "unknown",
  ])
    expect(() => demoRead(action, {})).toThrow();
});
test("synthetic accounts reconcile with the public cash flow", () => {
  const { combined, account1, account2 } = dividendCashflowResponse.parse(
    demoRead("getDividendCashflow", {}),
  ).views;
  expect(combined.totalMarketValue).toEqual(
    portfolio.positions.reduce(
      (n, p) => n + p.shares * quotes.find((q) => q.symbol === p.code)!.latest,
      0,
    ),
  );
  expect(combined.totalAmount12m).toEqual(
    account1.totalAmount12m + account2.totalAmount12m,
  );
  expect(combined.months).toHaveLength(12);
  expect(receipts.totalNet).toEqual(
    receipts.records.reduce((s, r) => s + r.netAmount, 0),
  );
});
