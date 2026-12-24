// Static editorial content + the embedded 2026-11-27 close snapshot.
// The snapshot is the fallback shown (and labeled) whenever live
// quotes have not been fetched yet; live values from getLedger
// quotes replace it per stock / per index field.

export type SnapHolding = {
  code: string;
  name: string;
  close: number;
  chg: number; // percent
  cat: string;
};

export const SNAPSHOT_DATE = "2026-11-27";

export const SNAPSHOT_INDEX = {
  close: 39308.08,
  change: 156.27,
  changePct: 0.4,
  open: 39168.57,
  high: 39495.41,
  low: 38890.53,
  prevClose: 39151.81,
};

export const SNAPSHOT_HOLDINGS: SnapHolding[] = [
  { code: "0050", name: "元大台灣50", close: 92.4, chg: -0.48, cat: "市值型 ETF" },
  { code: "0056", name: "元大高股息", close: 46.97, chg: -1.09, cat: "高股息 ETF" },
  { code: "006208", name: "富邦台50", close: 208.0, chg: -0.36, cat: "市值型 ETF" },
  { code: "00646", name: "元大 S&P 500", close: 75.9, chg: 1.0, cat: "海外 ETF" },
  { code: "00662", name: "富邦 NASDAQ-100", close: 22.64, chg: 1.66, cat: "海外 ETF" },
  { code: "00679B", name: "元大美債 20 年", close: 26.53, chg: -0.41, cat: "債券 ETF" },
  { code: "00687B", name: "國泰 20 年美債", close: 27.82, chg: -0.57, cat: "債券 ETF" },
  { code: "00878", name: "國泰永續高股息", close: 29.26, chg: -0.88, cat: "高股息 ETF" },
  { code: "00891", name: "中信關鍵半導體", close: 27.02, chg: -0.41, cat: "主題 ETF" },
  { code: "00918", name: "大華優利高填息30", close: 30.18, chg: -0.4, cat: "高股息 ETF" },
  { code: "00919", name: "群益台灣精選高息", close: 28.72, chg: -0.35, cat: "高股息 ETF" },
  { code: "00927", name: "群益半導體收益", close: 28.4, chg: -0.6, cat: "主題 ETF" },
  { code: "00937B", name: "群益 ESG 投等債20+", close: 14.26, chg: -0.35, cat: "債券 ETF" },
  { code: "009800", name: "中信 NASDAQ", close: 12.25, chg: 1.58, cat: "海外 ETF" },
  { code: "1101", name: "台泥", close: 25.05, chg: 0.4, cat: "個股・傳產" },
  { code: "2884", name: "玉山金", close: 40.5, chg: 1.25, cat: "個股・金融" },
];

// Published defaults omit user records.
export const REAL_HOLDINGS_1: Record<
  string,
  { shares: number; avgCost: number }
> = {};

// Published defaults omit user records.
export const REAL_HOLDINGS_2: Record<
  string,
  { shares: number; avgCost: number }
> = {};

export const BROKER_ACCOUNTS = ["帳號一", "帳號二"] as const;

/** One manual-trade step on a position state: buys add shares and
 *  re-weight the average cost; sells remove shares at the running
 *  average (an oversell flattens the position). Same rule as the
 *  server's askAdjustPosition loop, so client timelines agree
 *  with the server's per-call adjustment. */
export function applyTrade(
  state: { shares: number; cost: number },
  t: { side: "buy" | "sell"; shares: number; price: number },
): { shares: number; cost: number } {
  let { shares, cost } = state;
  if (t.side === "buy") {
    cost += t.shares * t.price;
    shares += t.shares;
  } else {
    const avg = shares > 0 ? cost / shares : 0;
    const sold = Math.min(t.shares, shares);
    cost -= sold * avg;
    shares -= sold;
    if (shares <= 0) {
      shares = 0;
      cost = 0;
    }
  }
  return { shares, cost };
}

// Published defaults omit user records.
export const REAL_TOTAL_COST_2 = 0;

// Published defaults omit user records.
export const REAL_TOTAL_COST_1 = 0;

export const MANTRAS = [
  { no: "01", txt: "早上大跌就要買，早上大漲就要賣" },
  { no: "02", txt: "下午大漲不追，下午大跌次日買" },
  { no: "03", txt: "早上大跌不割，不漲不跌就睡覺" },
  { no: "04", txt: "不沖高不賣，不跳水不買，橫盤不交易" },
  { no: "05", txt: "買陰不買陽，賣陽不賣陰" },
  { no: "06", txt: "逆勢而動，方為英雄" },
  { no: "07", txt: "高低盤整，再等一等" },
  { no: "08", txt: "高位橫盤再沖高，抓住時機趕緊拋" },
];

// Published defaults omit user records.
export const MANTRA_NOTES: Record<string, string> = {};

// The watchlist: the 16 real holdings, the 5 original picks,
// the 11 stocks added 2026-12-03, and 7805 威聯通科技 added
// 2026-12-11. The list is variable — its size is always derived
// from WATCHLIST.length / WATCHLIST_STOCKS.length, never written
// out as a fixed count. When it changes, everything derived from
// it follows. The sim accounts keep trading the original 21 (16
// holdings + 5 picks); since 2026-12-10 the mantra ledger trades
// the whole watchlist (its free-pick pool is derived as the
// watchlist minus the 16 core holdings, at most 10 held at
// once). The server enforces that split (WATCHLIST_STOCKS vs
// ALL_STOCKS in server/src/actions.ts).
// Used by the top-bar global search (watchlist hits route to the
// watchlist page with that stock's 深入區 expanded), the watchlist
// page and the strategy pages' symbol scopes. `cat` is the
// watchlist page's category label for
// stocks that have no SNAPSHOT_HOLDINGS row.
export const WATCHLIST: Array<{ code: string; name: string; cat?: string }> = [
  ...SNAPSHOT_HOLDINGS.map((h) => ({ code: h.code, name: h.name })),
  { code: "2330", name: "台積電" },
  { code: "2454", name: "聯發科" },
  { code: "2317", name: "鴻海" },
  { code: "2382", name: "廣達" },
  { code: "3231", name: "緯創" },
  { code: "2303", name: "聯電", cat: "個股・半導體" },
  { code: "2603", name: "長榮", cat: "個股・航運" },
  { code: "2881", name: "富邦金", cat: "個股・金融" },
  { code: "2412", name: "中華電", cat: "個股・電信" },
  { code: "6669", name: "緯穎", cat: "個股・電子" },
  { code: "3017", name: "奇鋐", cat: "個股・電子" },
  { code: "2308", name: "台達電", cat: "個股・電子" },
  { code: "3711", name: "日月光投控", cat: "個股・半導體" },
  { code: "2408", name: "南亞科", cat: "個股・半導體" },
  { code: "00713", name: "元大台灣高息低波", cat: "高股息 ETF" },
  { code: "00929", name: "復華台灣科技優息", cat: "高股息 ETF" },
  { code: "7805", name: "威聯通科技", cat: "個股・數位雲端" },
];

// US watchlist stocks (added 2026-12-08 at the user's direction;
// BIIB and FTNT added 2026-12-09, Phase 0 of the signal-light plan;
// QQQ — the Invesco Nasdaq-100 ETF — added 2026-12-14):
// 14 US-listed names shown as a quote-only block on the 觀察名單
// page, below the Taiwan watchlist stocks. Quotes come from the server's
// getUsWatchlist action (Yahoo Finance daily bars — the same source
// as the international indices — priced in USD). Display only:
// these are deliberately NOT in WATCHLIST above, so they stay out
// of the global search, the 深入區 detail, the mantra ledger, the
// sim accounts and every strategy scope.
export const US_WATCHLIST: Array<{ code: string; name: string; cat: string }> = [
  { code: "NVDA", name: "NVIDIA 輝達", cat: "半導體" },
  { code: "GOOGL", name: "Alphabet（Google）", cat: "科技・網路" },
  { code: "QCOM", name: "高通 Qualcomm", cat: "半導體" },
  { code: "MSFT", name: "微軟 Microsoft", cat: "科技・軟體" },
  { code: "AAPL", name: "蘋果 Apple", cat: "科技・消費電子" },
  { code: "AMZN", name: "亞馬遜 Amazon", cat: "科技・電商雲端" },
  { code: "META", name: "Meta", cat: "科技・社群" },
  { code: "TSLA", name: "特斯拉 Tesla", cat: "電動車" },
  { code: "AMD", name: "超微 AMD", cat: "半導體" },
  { code: "AVGO", name: "博通 Broadcom", cat: "半導體" },
  { code: "TSM", name: "台積電 ADR", cat: "半導體・ADR" },
  { code: "BIIB", name: "百健 Biogen", cat: "生技" },
  { code: "FTNT", name: "飛塔 Fortinet", cat: "資安" },
  { code: "QQQ", name: "Invesco QQQ", cat: "ETF・Nasdaq-100" },
];

// Bottom-navigation pages. Three-layer restructure (2026-12-01):
// the old 策略 page is split into 回測 (historical experiments) and
// 模擬交易 (per-strategy paper accounts), and 成績 is renamed
// 成績 (prediction accuracy only). Every figure has one
// authoritative home; other pages show a summary + link only.
// 2026-12-03: the Today page's real-holdings overview and the
// 21-stock watchlist moved out of 今日 into their own tabs —
// 持股 (holdings) and 觀察名單 (watchlist) — right after 今日，
// because the Today page had grown too long.
// 2026-12-12: 觀察名單 and the old 專注 page merged into one page —
// the summary tables on top, and the former 專注 cards as a 深入區
// below that only appears after a Taiwan stock is selected (never
// expanded on page open; US rows have no detail). The merged page
// keeps the single 觀察名單 nav entry.
// 2026-12-16: 作戰室 page added after AI研判 — 台指期面板＋三維
// 多空評分＋綜合方向評分 (getWarRoom, read-only aggregation).
// 2026-12-14: 道氏 page added after 板塊 — Dow Theory explanation
// plus a live tool judging the TAIEX primary / secondary / minor
// trend and stage (getDowTheory).
// 2026-12-16 方案二整併：13 頁 → 11 頁。排行＋板塊合併為「市場」
// （9 組按鈕切換、按組才載入）；道氏併入今日為第 6 組（舊道氏
// 連結／保存狀態導向今日道氏組，見 App.tsx loadPersistedNav）。
export const PAGES = [
  { key: "today", label: "今日", icon: "☀" },
  { key: "holdings", label: "持股", icon: "▥" },
  { key: "watchlist", label: "觀察名單", icon: "▧" },
  { key: "market", label: "市場", icon: "☰" },
  { key: "calendar", label: "行事曆", icon: "▦" },
  { key: "scores", label: "成績", icon: "✓" },
  { key: "report", label: "日報", icon: "▤" },
  { key: "backtest", label: "回測", icon: "∿" },
  { key: "sim", label: "模擬交易", icon: "▣" },
  { key: "ai", label: "AI研判", icon: "◎" },
  { key: "warroom", label: "作戰室", icon: "◉" },
] as const;

export type PageKey = (typeof PAGES)[number]["key"];
export const REAL_HOLDINGS = REAL_HOLDINGS_1;
export const REAL_HOLDINGS_KGI = REAL_HOLDINGS_2;
export const REAL_TOTAL_COST_KGI = REAL_TOTAL_COST_2;
