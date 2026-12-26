// Read-only synthetic records. Do not load a database, environment or user storage here.
import { applyTrade } from "../../server/src/real-holdings-logic";
import { taipeiTodayIso } from "../../server/src/shared/taipei-date";
import type { Portfolio } from "./use-portfolio";
import type { ApiResponse, api } from "./api";

const now = taipeiTodayIso();
const day = (ago: number) =>
  new Date(Date.parse(now) - ago * 86400000).toISOString().slice(0, 10);
const accounts = ["帳號一", "帳號二"] as const;
const assets = [
  { symbol: "0050", name: "元大台灣50", price: 80, base: 68 },
  { symbol: "0056", name: "元大高股息", price: 38, base: 39 },
  { symbol: "2330", name: "台積電", price: 1080, base: 940 },
  { symbol: "00878", name: "國泰永續高股息", price: 23, base: 21 },
];
export const days = Array.from({ length: 81 }, (_, i) => ({
  date: day(400 - i * 5),
  closes: Object.fromEntries(
    assets.map(({ symbol, price, base }, j) => [
      symbol,
      +(
        base +
        ((price - base) * i) / 80 +
        Math.sin((Math.PI * i) / 80) * Math.cos(i / 4 + j) * base * 0.06
      ).toFixed(2),
    ]),
  ),
}));
export const quotes = assets.map(({ symbol, name, price }) => {
  const prevClose = days.at(-2)!.closes[symbol]!;
  return {
    symbol,
    name,
    latest: price,
    prevClose,
    change: price - prevClose,
    changePct: (price / prevClose - 1) * 100,
    open: null,
    high: null,
    low: null,
    source: "twse_mis" as const,
    sourceLabel: "示範價",
    tradeDate: now,
    tradeTime: "示範",
    fetchedAt: now,
  };
});
const trades: Portfolio["trades"] = [];
const positions: Portfolio["positions"] = [];
function buy(
  ago: number,
  accountIndex: 0 | 1,
  asset: number,
  shares: number,
  dividend = 0,
) {
  const { symbol, name } = assets[asset]!;
  const account = accounts[accountIndex];
  const price = days.find((d) => d.date === day(ago))!.closes[symbol]!;
  const trade = {
    id: trades.length + 1,
    date: day(ago),
    account,
    symbol,
    name,
    shares,
    price,
    side: "buy" as const,
    amount: +(shares * price).toFixed(2),
    feeCents: 0,
    dividendCents: dividend * 100,
    realizedPnl: null,
    note: dividend ? "示範・混合資金" : "示範・自有資金",
  };
  trades.unshift(trade);
  let p = positions.find((r) => r.account === account && r.code === symbol);
  if (!p) {
    p = {
      code: symbol,
      name,
      account,
      shares: 0,
      averageCost: 0,
      buyFeeCents: 0,
      checkpoint: false,
      revision: "demo",
    };
    positions.push(p);
  }
  const next = applyTrade(
    { shares: p.shares, cost: p.averageCost * p.shares },
    trade,
  );
  p.shares = next.shares;
  p.averageCost = next.cost / next.shares;
}
buy(400, 0, 0, 300);
buy(400, 0, 1, 600);
buy(400, 1, 2, 20);
buy(400, 1, 3, 800);
buy(210, 1, 0, 100);
buy(45, 0, 0, 20, 800);
export const portfolio: Portfolio = { ok: true, bases: [], positions, trades };
const records = [15, 60, 105, 150, 195, 240, 285, 330, 375].map((ago, i) => {
  const { symbol, name } = assets[i % 2 ? 1 : 3]!;
  const units = i % 2 ? 600 : 800,
    perUnit = i % 2 ? 0.8 : 0.5;
  return {
    id: i + 1,
    account: accounts[i % 2 ? 0 : 1],
    symbol,
    name,
    exDate: day(ago + 18),
    payDate: day(ago),
    units,
    perUnit,
    currency: "台幣",
    grossAmount: units * perUnit,
    netAmount: units * perUnit,
    taxWithheld: 0,
    nhiPremium: 0,
    fee: 0,
    unclaimed: 0,
    paymentMethod: "匯款",
    bankAccount: "",
    breakdown: [],
    source: "合成示範資料",
    note: null,
  };
});
function totals(rows: typeof records) {
  const sum = rows.reduce((s, r) => s + r.netAmount, 0);
  return { totalGross: sum, totalNet: sum };
}
export const receipts: ApiResponse<typeof api, "getDividendRecords"> = {
  records,
  ...totals(records),
  byAccount: accounts.map((account) => {
    const subset = records.filter((r) => r.account === account);
    return { account, count: subset.length, ...totals(subset) };
  }),
};
function funds(asOf = now) {
  const date = [day(180), day(90), now].reverse().find((d) => d <= asOf);
  return {
    industries: {
      "2330": "半導體",
      "2308": "電子零組件",
      "2891": "金融保險",
      "2412": "通信網路",
    },
    etfs: ["0050", "0056", "00878"].map((etfCode, i) => ({
      etfCode,
      issuer: "示範",
      source: "虛構成分權重",
      dataDate: date ?? null,
      fetchedAt: date ?? null,
      constituents: date
        ? ["2330", "2308", "2891", "2412"].map((code, j) => ({
            code,
            name: ["台積電", "台達電", "中信金", "中華電信"][j]!,
            weight:
              [50 - i * 18, 15 + i * 5, 15 + i * 8, 18 + i * 5][j]! +
              (date === now ? 0 : j === 1 ? 3 : j === 0 ? -3 : 0),
          }))
        : [],
    })),
  };
}
export function demoRead(action: string, args: unknown) {
  switch (action) {
    case "getDividendCashflow":
      return cashflow();
    case "getRealTrades":
      return portfolio;
    case "getDividendRecords":
      return receipts;
    case "getIncomePrefs":
      return { annualGoal: 0, targets: {} };
    case "setIncomePrefs":
      return { ok: true, message: "偏好已儲存。" };
    case "getHoldingsValueHistory":
      return { ok: true, days };
    case "getStockWeeklyExpectations":
      return { ok: true, stocks: [] };
    case "getEtfConstituents":
      return funds((args as { asOf?: string })?.asOf);
    default:
      throw Error("僅供展示，功能需自架版");
  }
}
type Cashflow = ApiResponse<typeof api, "getDividendCashflow">;
const month = (offset: number) =>
  new Date(Date.UTC(+now.slice(0, 4), +now.slice(5, 7) - 1 + offset, 1))
    .toISOString()
    .slice(0, 7);
function view(account: keyof Cashflow["views"]): Cashflow["views"]["combined"] {
  const label =
    account === "combined" ? "合計" : accounts[account === "account1" ? 0 : 1];
  const holdings = quotes
    .map(({ symbol, name, latest: price }) => {
      const units = (a: string) =>
        positions.find((p) => p.code === symbol && p.account === a)?.shares ??
        0;
      const sharesAccount1 = units(accounts[0]),
        sharesAccount2 = units(accounts[1]);
      const shares =
        account === "combined" ? sharesAccount1 + sharesAccount2 : units(label);
      const history = records.filter((r) => r.symbol === symbol);
      const recent = history.filter((r) => r.payDate > day(365));
      const perUnit12m = recent.reduce((s, r) => s + r.perUnit, 0);
      const single = history[0]?.perUnit ?? null;
      const years = [1, 2, 3].map((i) => {
        const year = +now.slice(0, 4) - i;
        const rows = history.filter((r) => r.payDate.startsWith(String(year)));
        const totalPerUnit = rows.length
          ? rows.reduce((s, r) => s + r.perUnit, 0)
          : null;
        return {
          year,
          totalPerUnit,
          amount: totalPerUnit === null ? null : shares * totalPerUnit,
          count: rows.length,
          note: rows.length ? "示範樣本" : "無樣本",
        };
      });
      return {
        symbol,
        name,
        price,
        shares,
        sharesAccount1,
        sharesAccount2,
        priceDate: now,
        marketValue: price * shares,
        freqLabel: single ? "季配示範" : "無樣本",
        count12m: recent.length,
        perUnit12m,
        amount12m: perUnit12m * shares,
        rate12mPct: (perUnit12m / price) * 100,
        historySource: "合成資料",
        listingDate: "",
        historyNote: "僅示範樣本期間",
        years,
        singleCount: history.length,
        singleMax: single,
        singleMin: single,
        singleMedian: single,
      };
    })
    .filter((h) => h.shares > 0);
  const totalMarketValue = holdings.reduce((n, h) => n + h.marketValue, 0);
  const totalAmount12m = holdings.reduce((n, h) => n + h.amount12m, 0);
  const months = Array.from({ length: 12 }, (_, i) => {
    const payMonth = month(i + 1);
    const events = holdings
      .filter(
        (h) =>
          h.singleMedian !== null && i % 3 === (h.symbol === "0056" ? 1 : 2),
      )
      .map((h) => ({
        symbol: h.symbol,
        name: h.name,
        status: "estimated" as const,
        exDate: null,
        exMonthEst: month(i),
        payDate: null,
        payMonth,
        payMonthEstimated: true,
        perUnit: h.singleMedian,
        perUnitEstimated: true,
        shares: h.shares,
        amount: h.shares * h.singleMedian!,
        source: "合成配息",
        updatedAt: now,
        basis: "虛構季配範例",
      }));
    return {
      month: payMonth,
      label: payMonth,
      announced: 0,
      pendingPay: 0,
      estimated: events.reduce((n, e) => n + e.amount, 0),
      events,
    };
  });
  return {
    account,
    label,
    totalMarketValue,
    totalAmount12m,
    months,
    countdown: [],
    notes: ["各月金額為合成範例，未引用實際配息公告。"],
    holdings: holdings.map((h) => ({
      ...h,
      mvSharePct: (h.marketValue / totalMarketValue) * 100,
      contribSharePct: totalAmount12m
        ? (h.amount12m / totalAmount12m) * 100
        : null,
    })),
  };
}
function cashflow(): Cashflow {
  const empty = { status: "公開展示不連外查詢", fetchedAt: "", rows: [] };
  return {
    ok: true,
    message: "示範",
    today: now,
    generatedAt: new Date().toISOString(),
    windowStartMonth: month(1),
    windowEndMonth: month(12),
    views: {
      combined: view("combined"),
      account1: view("account1"),
      account2: view("account2"),
    },
    advanced: { moneydj: empty, goodinfo: empty },
    sourceStatuses: [],
  };
}
