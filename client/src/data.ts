declare const __PUBLIC_DEMO__: boolean;
// Static editorial content + the embedded 2026-11-27 holdings
// snapshot rows (SNAPSHOT_HOLDINGS: watchlist membership/order;
// live values from getLedger quotes replace prices per stock).

export type SnapHolding = {
  code: string;
  name: string;
  close: number;
  chg: number; // percent
  cat: string;
};

export const SNAPSHOT_HOLDINGS: SnapHolding[] = typeof __PUBLIC_DEMO__ !== "undefined" && __PUBLIC_DEMO__ ? [] : [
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

// Published defaults omit user records. Names match the Space
// original (REAL_HOLDINGS / REAL_TOTAL_COST for the first account,
// _2 for the second); the _1 spellings stay as aliases.
export const REAL_HOLDINGS: Record<
  string,
  { shares: number; avgCost: number }
> = {};

export const REAL_HOLDINGS_1 = REAL_HOLDINGS;

// Published defaults omit user records.
export const REAL_HOLDINGS_2: Record<
  string,
  { shares: number; avgCost: number }
> = {};

export { BROKER_ACCOUNTS } from "./account-labels";

export { applyTrade } from "./real-holdings-logic";

// Published defaults omit user records.
export const REAL_TOTAL_COST = 0;

export const REAL_TOTAL_COST_1 = REAL_TOTAL_COST;

// Published defaults omit user records.
export const REAL_TOTAL_COST_2 = 0;
// 觀察名單單一定義在 server/src/shared/watchlist（P2 收斂雙份定義）；
// 本檔 WATCHLIST/US_WATCHLIST 由該表推導，順序/顯示名/cat 不變。
import {
  CLIENT_HOLDING_ORDER,
  US_WATCHLIST_ENTRIES,
  WATCHLIST_ENTRIES,
} from "../../server/src/shared/watchlist";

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
export const WATCHLIST: Array<{ code: string; name: string; cat?: string }> = typeof __PUBLIC_DEMO__ !== "undefined" && __PUBLIC_DEMO__ ? [] : [
  ...CLIENT_HOLDING_ORDER.map((code) => {
    const e = WATCHLIST_ENTRIES.find((x) => x.symbol === code);
    return { code, name: e?.clientName ?? e?.name ?? code };
  }),
  ...WATCHLIST_ENTRIES.filter((e) => e.group !== "holding").map((e) => ({
    code: e.symbol,
    name: e.clientName ?? e.name,
    ...(e.cat ? { cat: e.cat } : {}),
  })),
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
export const US_WATCHLIST: Array<{ code: string; name: string; cat: string }> =
  US_WATCHLIST_ENTRIES.map((e) => ({ code: e.symbol, name: e.name, cat: e.cat }));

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
  { key: "today", label: "今日" },
  { key: "holdings", label: "持股" },
  { key: "watchlist", label: "觀察名單" },
  { key: "market", label: "市場" },
  { key: "calendar", label: "行事曆" },
  { key: "scores", label: "成績" },
  { key: "report", label: "日報" },
  { key: "backtest", label: "回測" },
  { key: "sim", label: "模擬交易" },
  { key: "ai", label: "AI研判" },
  { key: "warroom", label: "作戰室" },
  { key: "settings", label: "設定" },
] as const;

// 主分類（P4 資訊架構，與 Space 統一）：今日（今日/行事曆/日報）
// 資產（持股/觀察名單）市場（市場）研究（成績/AI研判/作戰室）
// 策略（模擬交易/回測）設定（系統設定與維護）。
export const PAGE_CATEGORIES = [
  { key: "today", label: "今日", pages: ["today", "calendar", "report"] },
  { key: "assets", label: "資產", pages: ["holdings", "watchlist"] },
  { key: "market", label: "市場", pages: ["market"] },
  { key: "research", label: "研究", pages: ["scores", "ai", "warroom"] },
  { key: "strategy", label: "策略", pages: ["sim", "backtest"] },
  { key: "settings", label: "設定", pages: ["settings"] },
] as const;

export type PageKey = (typeof PAGES)[number]["key"];
