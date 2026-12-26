// shared/watchlist — 觀察名單單一定義（server/client 共用、自架
// 同步同名同路徑）。P2 收斂原本雙份定義：server core 的
// HOLDING/PICK/WATCH_ONLY_STOCKS 與 client data.ts 的 WATCHLIST
// （含 US_WATCHLIST vs intl-us US_WATCH_STOCKS）。
//
// 兩邊呈現差異明示保留、不硬湊：
// - 順序：本表依 server 順序（核心持股→原選股→觀察）；client
//   持股段依 SNAPSHOT_HOLDINGS 快照順序（CLIENT_HOLDING_ORDER）。
// - 名稱：client 顯示名與 server 名不同者以 clientName 覆寫
//   （如 00646「元大 S&P 500」vs server「元大S&P500」）。
// - cat：client 觀察名單分類標籤（僅 watch-only 段需要；持股段
//   分類來自 client SNAPSHOT_HOLDINGS，不在此重複）。
// 名單增減只改這裡；各衍生集合（ALL_STOCKS/WATCHLIST_STOCKS/
// MANTRA_PICK_SYMBOLS/client WATCHLIST）由本表推導。

export type WatchlistGroup = "holding" | "pick" | "watchOnly";

export type WatchlistEntry = {
  symbol: string;
  /** server 名稱（NAME_BY_SYMBOL 等）。 */
  name: string;
  group: WatchlistGroup;
  /** client 顯示名（與 name 不同時才寫）。 */
  clientName?: string;
  /** client 觀察名單分類標籤（watch-only 段）。 */
  cat?: string;
};

/** 台股觀察名單全表（server 順序）。holding = 16 核心持股；
 *  pick = 原 5 選股（holding+pick = 模擬帳 21 檔宇宙）；
 *  watchOnly = 只觀察、不進模擬帳宇宙（7805 威聯通科技
 *  2026-12-11 加入，上櫃、歷史未滿一年）。 */
export const WATCHLIST_ENTRIES: WatchlistEntry[] = [
  { symbol: "0050", name: "元大台灣50", group: "holding" },
  { symbol: "0056", name: "元大高股息", group: "holding" },
  { symbol: "00878", name: "國泰永續高股息", group: "holding" },
  { symbol: "00919", name: "群益台灣精選高息", group: "holding" },
  { symbol: "2884", name: "玉山金", group: "holding" },
  { symbol: "006208", name: "富邦台50", group: "holding" },
  { symbol: "00687B", name: "國泰20年美債", group: "holding", clientName: "國泰 20 年美債" },
  { symbol: "00646", name: "元大S&P500", group: "holding", clientName: "元大 S&P 500" },
  { symbol: "00662", name: "富邦NASDAQ", group: "holding", clientName: "富邦 NASDAQ-100" },
  { symbol: "00679B", name: "元大美債20年", group: "holding", clientName: "元大美債 20 年" },
  { symbol: "00937B", name: "群益ESG投等債20+", group: "holding", clientName: "群益 ESG 投等債20+" },
  { symbol: "00918", name: "大華優利高填息30", group: "holding" },
  { symbol: "00891", name: "中信關鍵半導體", group: "holding" },
  { symbol: "00927", name: "群益半導體收益", group: "holding" },
  { symbol: "009800", name: "中信NASDAQ", group: "holding", clientName: "中信 NASDAQ" },
  { symbol: "1101", name: "台泥", group: "holding" },
  { symbol: "2330", name: "台積電", group: "pick" },
  { symbol: "2454", name: "聯發科", group: "pick" },
  { symbol: "2317", name: "鴻海", group: "pick" },
  { symbol: "2382", name: "廣達", group: "pick" },
  { symbol: "3231", name: "緯創", group: "pick" },
  { symbol: "2303", name: "聯電", group: "watchOnly", cat: "個股・半導體" },
  { symbol: "2603", name: "長榮", group: "watchOnly", cat: "個股・航運" },
  { symbol: "2881", name: "富邦金", group: "watchOnly", cat: "個股・金融" },
  { symbol: "2412", name: "中華電", group: "watchOnly", cat: "個股・電信" },
  { symbol: "6669", name: "緯穎", group: "watchOnly", cat: "個股・電子" },
  { symbol: "3017", name: "奇鋐", group: "watchOnly", cat: "個股・電子" },
  { symbol: "2308", name: "台達電", group: "watchOnly", cat: "個股・電子" },
  { symbol: "3711", name: "日月光投控", group: "watchOnly", cat: "個股・半導體" },
  { symbol: "2408", name: "南亞科", group: "watchOnly", cat: "個股・半導體" },
  { symbol: "00713", name: "元大台灣高息低波", group: "watchOnly", cat: "高股息 ETF" },
  { symbol: "00929", name: "復華台灣科技優息", group: "watchOnly", cat: "高股息 ETF" },
  { symbol: "7805", name: "威聯通科技", group: "watchOnly", cat: "個股・數位雲端" },
];

/** client 持股段顯示順序（原 SNAPSHOT_HOLDINGS 順序）。 */
export const CLIENT_HOLDING_ORDER: string[] = [
  "0050", "0056", "006208", "00646", "00662", "00679B", "00687B", "00878", "00891", "00918", "00919", "00927", "00937B", "009800", "1101", "2884",
];

/** 模擬帳專屬可交易標的（轉折通道 00631L）：不在觀察名單上，
 *  不得進 ALL_STOCKS/WATCHLIST_STOCKS，否則漏進 DMAC 池、口訣
 *  選股池、燈號與所有觀察名單畫面。報價走 TWSE STOCK_DAY。 */
export const SIM_ONLY_STOCKS = [
  { symbol: "00631L", name: "元大台灣50正2" },
] as const;

/** TPEx 上櫃的觀察名單標的（三檔債券 ETF + 7805）：MIS 用 otc_、
 *  Yahoo 用 .TWO、全市場日表在櫃買 map；所有依市場路由的查詢
 *  都 key 在這個集合，必須列全名單上的上櫃標的。 */
export const OTC_SYMBOLS = new Set(["00687B", "00679B", "00937B", "7805"]);

/** 美股觀察名單（只顯示報價）：刻意不在台股 WATCHLIST 內，不進
 *  全域搜尋、深入區、口訣帳、模擬帳與策略範圍。cat 為 client
 *  分類標籤。 */
export const US_WATCHLIST_ENTRIES: Array<{
  symbol: string;
  name: string;
  cat: string;
}> = [
  { symbol: "NVDA", name: "NVIDIA 輝達", cat: "半導體" },
  { symbol: "GOOGL", name: "Alphabet（Google）", cat: "科技・網路" },
  { symbol: "QCOM", name: "高通 Qualcomm", cat: "半導體" },
  { symbol: "MSFT", name: "微軟 Microsoft", cat: "科技・軟體" },
  { symbol: "AAPL", name: "蘋果 Apple", cat: "科技・消費電子" },
  { symbol: "AMZN", name: "亞馬遜 Amazon", cat: "科技・電商雲端" },
  { symbol: "META", name: "Meta", cat: "科技・社群" },
  { symbol: "TSLA", name: "特斯拉 Tesla", cat: "電動車" },
  { symbol: "AMD", name: "超微 AMD", cat: "半導體" },
  { symbol: "AVGO", name: "博通 Broadcom", cat: "半導體" },
  { symbol: "TSM", name: "台積電 ADR", cat: "半導體・ADR" },
  { symbol: "BIIB", name: "百健 Biogen", cat: "生技" },
  { symbol: "FTNT", name: "飛塔 Fortinet", cat: "資安" },
  { symbol: "QQQ", name: "Invesco QQQ", cat: "ETF・Nasdaq-100" },
];
