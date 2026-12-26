// query-keys — React Query key 工廠 + staleTime 分級（P3 收斂）。
// 原本 171 處手寫 queryKey 陣列字面值散落各檔，同一快取的
// useQuery / invalidateQueries / setQueryData 靠人工對齊字串；
// 現在全部經 qk.<name>(...參數) 產生。key 值逐一與收斂前相同
// （第一元素字串不變、後續參數原樣帶入），快取身分與失效
// 行為不變：無參數呼叫即前綴 key（invalidate 用），帶參數即
// 完整 key。新增查詢請在此加一支工廠，不要再手寫陣列。

type KeyPart = string | number | boolean | null | undefined;

const make =
  (name: string) =>
  (...parts: KeyPart[]): readonly KeyPart[] =>
    parts.length === 0 ? [name] : [name, ...parts];

export const qk = {
  aiJudgments: make("ai-judgments"),
  aiLedger: make("ai-ledger"),
  aiSignals: make("ai-signals"),
  backtestArchive: make("backtestArchive"),
  beginnerLists: make("beginner-lists"),
  calendar: make("calendar"),
  channelIntraday: make("channelIntraday"),
  channelTracking: make("channelTracking"),
  consensusAnalysis: make("consensus-analysis"),
  dailyReports: make("daily-reports"),
  dataStatus: make("data-status"),
  dividendCashflow: make("dividend-cashflow"),
  dividendRecords: make("dividend-records"),
  dowTheory: make("dow-theory"),
  earningsPreview: make("earnings-preview"),
  etfCards: make("etf-cards"),
  etfCompareOverlap: make("etf-compare-overlap"),
  etfConstituents: make("etf-constituents"),
  factorScreener: make("factor-screener"),
  focusDetail: make("focus-detail"),
  focusEarningsCommentary: make("focus-earnings-commentary"),
  focusEtfDetail: make("focus-etf-detail"),
  focusFundamentals: make("focus-fundamentals"),
  focusIntraday: make("focus-intraday"),
  focusOrderBook: make("focus-order-book"),
  focusPeerComparison: make("focus-peer-comparison"),
  focusThesis: make("focus-thesis"),
  focusTwseExtras: make("focus-twse-extras"),
  holdingsNews: make("holdings-news"),
  holdingsTotals: make("holdings-totals"),
  holdingsValueHistory: make("holdings-value-history"),
  incomePrefs: make("income-prefs"),
  maintenanceStatus: make("maintenance-status"),
  indexChart: make("index-chart"),
  instBoards: make("inst-boards"),
  instRadar: make("inst-radar"),
  ledger: make("ledger"),
  macroRelease: make("macro-release"),
  mantraBacktest: make("mantra-backtest"),
  marketTable: make("market-table"),
  methodForecasts: make("method-forecasts"),
  methodParams: make("method-params"),
  openingList: make("openingList"),
  openingReplay: make("openingReplay"),
  patternScan: make("patternScan"),
  preOpenEstimate: make("preOpenEstimate"),
  predictionPreview: make("prediction-preview"),
  predictionSnapshot: make("prediction-snapshot"),
  predictionSnapshots: make("prediction-snapshots"),
  priceAlerts: make("price-alerts"),
  realTrades: make("real-trades"),
  seasonality: make("seasonality"),
  sectorRotation: make("sector-rotation"),
  signalLightHistory: make("signalLightHistory"),
  signalLights: make("signalLights"),
  signalReplayLatest: make("signalReplayLatest"),
  simAccounts: make("sim-accounts"),
  srVolScan: make("srVolScan"),
  stockBoards: make("stock-boards"),
  stockScreens: make("stock-screens"),
  stockWeeklyExpectations: make("stockWeeklyExpectations"),
  strategyOrders: make("strategyOrders"),
  strategyPositions: make("strategyPositions"),
  strategySchedule: make("strategySchedule"),
  taiexIntraday: make("taiex-intraday"),
  taiexWmReplay: make("taiex-wm-replay"),
  tradingRules: make("trading-rules"),
  twSignalLights: make("twSignalLights"),
  twseBoards: make("twse-boards"),
  usBoards: make("us-boards"),
  usFactorScreener: make("us-factor-screener"),
  usSectors: make("us-sectors"),
  usMarket: make("usMarket"),
  usWatchlist: make("usWatchlist"),
  usWeeklyExpectations: make("usWeeklyExpectations"),
  warRoom: make("war-room"),
  warRoomPanel: make("war-room-panel"),
  watchlistAdditions: make("watchlist-additions"),
  weeklyExpectation: make("weekly-expectation"),
  yearBoards: make("year-boards"),
} as const;

// staleTime 分級（P3）：原本 79 處逐點手寫 30 秒／60 秒／5 分／
// 10 分／30 分五種值，收斂為四級。映射逐點數值不變，唯一例外：
// opening-list 的 openingList 原 30 秒 → 即時級 60 秒（與同為
// 即時行情的 ledger／prediction-preview／data-status 同級；
// 該查詢另有 refetchInterval 驅動更新，staleTime 只影響
// mount／focus 時是否立即重抓）。未寫 staleTime 的查詢維持
// SDK 預設，不在本收斂範圍（不新增行為）。
export const STALE = {
  /** 即時：帳本、預測預覽、資料狀態、美股／開盤前估計等分鐘級資料。 */
  realtime: 60 * 1000,
  /** 盤中：榜單、板塊、燈號、掃描等盤中會變、但不需分鐘級重抓。 */
  intraday: 5 * 60 * 1000,
  /** 日更：成分股、預測快照等以日為單位更新的資料。 */
  daily: 10 * 60 * 1000,
  /** 靜態：歷史回放、季節性等盤後定版後不再變的資料。 */
  static: 30 * 60 * 1000,
} as const;
