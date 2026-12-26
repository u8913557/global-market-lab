# Action 觸發方式清單（P1 盤點，2026-12-26）

盤點方法：Space `server/src/routes/*.ts`（自架對應扁平 `server/src/routes-*.ts`） 全部 `defineAction` 名稱，與
`client/src` 的 `api.<name>(` 呼叫及 `ApiResponse<typeof api, "<name>">`
型別引用比對。盤點時共 160 個 action、126 個被 UI 呼叫、34 個未被
UI 呼叫。P1 已刪除其中 2 個死 action（`getEtfData`、`getFocus`，
client 零呼叫且無排程/代理用途），現共 **158 個 action**，其餘
action 名稱與順序不變。剩餘 32 個未被 UI 呼叫者逐一在程式碼註解
標註觸發方式（`// 觸發方式：…`，位於各 action 定義上方），分類如下。

## 排程（managedCronJobs，見 space.json）

| action | 排程 |
|---|---|
| `snapshotOrderBooks` | order-book-snapshot（收盤後存五檔快照） |
| `backfillTwseHistory` | twse-history-backfill（間隔逐步回填；亦可代理手動） |
| `warmMarketData` | tai-gu-market-warm（背景預熱） |
| `refreshDataBatch` | data-batch-quotes / closing / boards / intl（分批背景刷新） |
| `lockPrediction` | gp-prediction-preliminary-lock / final-lock（21:30 預鎖 / 07:30 終鎖） |
| `lockMethodPredictions` | method-prediction-preliminary-lock / final-lock |
| `lockWeeklyPrediction` | weekly-expectation-lock（週五收盤後） |
| `updateSignalLights` | us-signal-lights-update（美股收盤後約 05:45） |
| `updateTwSignalLights` | tw-signal-lights-update（台股收盤後 14:05） |
| `updatePatternScan` | pattern-scan-update（14:05） |
| `updateSrVolScan` | sr-vol-scan-update（14:05） |

## 代理寫入 / 代理診斷（UI 無表單，由代理經 action 呼叫）

| action | 用途 |
|---|---|
| `recordPortfolioTrade` | 口訣模擬交易記錄 |
| `recordOpeningHoldings` | 開局持股授予 |
| `recordImprovedMantra` | 改良口訣記錄 |
| `recordDay` | 每日口訣判定紀錄 |
| `recordPrediction` | 獨立預測軌道紀錄/更正 |
| `recordSimTrade` | 模擬帳戶手動更正（刻意無 UI 表單） |
| `diagnoseQuoteRefresh` | 唯讀診斷：報價新鮮度閘門 |
| `getSharedMarketSnapshot` | 唯讀：共用市場快照（UI 經各頁 action 間接讀） |
| `listStockDayShortMonths` | 唯讀診斷：確認短月標記清單 |
| `backfillFundamentalsHistory` | 手動補資料：近三年基本面歷史 |
| `backfillRebalanceHistory` | 手動補資料：再平衡籃日線 |
| `backfillSignalLightDate` | 手動補資料：缺漏燈號日期 |
| `clearStockDayShortMonth` | 手動修復：清除短月標記（逃生門；刪標記、非刪行情資料） |

## one-shot（已執行的一次性匯入/修復，冪等保護）

| action | 用途 |
|---|---|
| （Space 私人種子匯入，公開樹不含） | 初始帳本匯入 |
| （Space 私人種子匯入，公開樹不含） | 股息通知匯入 |
| `flagStaleMethodLocks` | 2026-12-01 預鎖事故資料品質修復 |
| `evaluateSignalLightV2Adoption` | 燈號 v2 採用評估 |
| `completeSignalLights` | 補 2026-12-08/09 台股燈號 |
| `completeSignalReplayDiagnostic3y` | 3 年燈號回放診斷補跑 |

## 破壞性（代理寫入，執行前須使用者明確指示）

| action | 破壞範圍 |
|---|---|
| `resetPortfolio` | 刪除全部口訣部位與交易、現金回復 NT$1,000,000；每日紀錄不動 |
| `deleteDay` | 刪除指定日紀錄與該日口訣結果列 |

## P1 已刪除（原 34 個未呼叫之二）

| action | 刪除理由 |
|---|---|
| `getEtfData` | client 零呼叫；ETF 規模改由 `getEtfCards` 供應 |
| `getFocus` | client 零呼叫；深入區選取只寫不讀（`setFocusSymbol` 保留），其 queryKey `focus-state` 的 2 處死 invalidate 一併刪除 |
