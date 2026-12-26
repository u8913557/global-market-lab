# Space ↔ 自架版架構對齊與同步（2026-12-26，P1 現況版）

逐檔對照表在 repo 根目錄 `sync-map.json`（兩邊各一份、內容一致，
366 entries、含 `actions` 段）；同步前檢查跑
`python3 scripts/sync-check.py`（檔清單/action diff/白名單）與
`python3 scripts/sync-check.py preflight`（私人字串、數字型常數警示、
獨有修復關鍵函式、migration 號、HEAD）。script 兩邊同版、依樹自動判
Space/自架（`space.json` 存在為 Space，亦可 `--side` 指定）。
exit code：0 通過、1 有差異、2 用法/環境錯誤。

## 凍結對照點

- Space「我的台股」wo-de-tai-gu-jin-ri-live：私人 repo `u8913557/wo-de-tai-gu`
  main，P1 前 HEAD `7ed6472e`，**P1 最終 HEAD `70bff496`**。
- 自架版 `u8913557/global-market-lab` self-hosted：對齊凍結點 **`ad47917d`**
  （CI typecheck 完成點；`self-hosted-checks` workflow 已含
  `bun run typecheck`，workflow 檔不要用 snapshot push 覆蓋）。
  P1 自架重構（帳戶標籤常數化、real-holdings 邏輯/資料分離、獨有 action 集中、
  本文件與 sync-map/script）在 `ad47917d` 之後逐筆 snapshot push，
  **P1 最終 HEAD `8aaaf4ce`**。
- 分支現況：`global-market-lab` 只剩 **self-hosted / android / gh-pages**；
  **main 已消失**，不再作為同步目標。Android 不在本同步範圍。

## Action mapping

- Space 160、自架 163、共同 158（清單見 `sync-map.json` 的 `actions`）。
- 自架獨有 5 支集中在 `server/src/routes-selfhost.ts`，`actions.ts`
  以插入 helper 放回歷史位置，action 名順序與集中前完全一致：
  - `backfillUsSignalLights`：一次性手動回填工具，勿自動排程。
  - `getHoldingQuotes`、`getTodayMarket`、`getSimAccountArchives`：
    遺留唯讀入口，已被較寬的頁面 action 覆蓋，client 零使用。
  - `restartMantraAccount`：遺留相容入口，與
    `restartSimAccount`（accountKey=mantra）同一實作。
  - 五支全數保留自架、不新增到 Space（刻意保留差異）。
    （Space 有同名 service 函式 `restartMantraAccount`、非 action，
    sync-check 白名單禁的是 action 定義、不是同名函式。）
- Space 獨有 2 支私人種子匯入（`seedInitialLedger`、`seedDividendRecords`）
  集中 Space `server/src/routes/holdings-seed.ts`，絕不進公開樹，
  `privacy.test.ts` 與 sync-check 白名單雙重禁止（公開樹連名稱出現都不允許）。

## Routes mapping（現況）

- Space `server/src/routes/` 22 檔（ai-alerts、boards-market、
  calendar-portfolio、etf-constituents、focus、history-index-report、
  holdings-dividends、holdings-seed、ledger-ask、market-data、
  method-params-mantra、prediction-locks、prediction-us、signals、
  sim-accounts、sim-checkpoint-trades、strategy-archive-orders、
  strategy-backtest、strategy-comparison、strategy-grid、
  strategy-walkforward、war-channel-market）。
- 自架 `server/src/routes-*.ts` 19 檔：alerts、analysis、
  backtest（aggregator）+ backtest-strategy/grid/walkforward/comparison/
  archive-orders 五檔、boards、focus、forecast、history、mantra、market、
  portfolio、reports、signals、simulation、selfhost（獨有 action）。
- 交叉對照（依共同 action 所在檔案）：
  - routes-backtest 五檔 ↔ strategy-backtest/grid/walkforward/comparison/archive-orders
  - routes-simulation ↔ sim-accounts + sim-checkpoint-trades
  - routes-forecast ↔ prediction-locks + method-params-mantra
  - routes-market ↔ market-data + prediction-us + ledger-ask
  - routes-boards ↔ boards-market + calendar-portfolio
  - routes-analysis ↔ war-channel-market
  - routes-alerts ↔ ai-alerts + etf-constituents
  - routes-portfolio ↔ holdings-dividends（扣 2 支 seed）
  - routes-mantra ↔ calendar-portfolio
  - routes-reports + routes-history ↔ history-index-report
  - routes-focus ↔ focus；routes-signals ↔ signals

## Services / client mapping

- Space `server/src/services/` 50 檔 + README，頂層另有 engine、schema、
  real-holdings、etf-categories、etf-constituents、snapshot-cache、
  strategy-registry、trading-calendar、account-labels。
- 自架 `server/src` 扁平檔：market-*（market-common 拆分）、shared-*（隔離層）、
  routes-* 與無前綴檔。逐檔對應見 `sync-map.json`，不可機械 rename。
- Client 兩邊檔名大致一致；自架多 action-fields.ts、public-mode.ts、
  public-pages.tsx、scenario.tsx、use-portfolio.ts、account-labels.ts、
  real-holdings-logic.ts（public-* 為公開模式專屬，刻意差異）。

## 隔離設計與刻意保留差異

- `runtime.ts`：自架 Ctx/defineAction 相容層（Space 用其 SDK）。
- `action-context.ts`：AsyncLocalStorage ambient ctx。
- `serve.ts` / `scheduler.ts` / `personal-sync.ts` / `inference.ts` /
  `ai-check.ts`：Docker 服務、排程、持股同步、AI provider，自架專屬。
- 帳戶標籤：核心常數名兩邊一致（`ACCOUNT_1_LABEL` /
  `ACCOUNT_2_LABEL` / `BROKER_ACCOUNTS`；不存在 `ACCOUNT_LABEL_1`
  這種對照名），但**常數集不對稱**：Space 另有 `ACCOUNT_1_SHORT`、
  `ACCOUNT_2_SHORT`、`ACCOUNT_1_MAIN_LABEL`、`ACCOUNT_2_SECOND_LABEL`、
  `CARE_FUND_LABEL`、`CARE_SHARES_LABEL`、`OWN_ACCOUNT_LABEL`、
  `CARE_ACCOUNT_LABEL`、`ACCOUNT_LABELS`、`DEFAULT_ACCOUNT_LABELS`
  （client 直接 import server 模組、無 `client/src/account-labels.ts`）；
  自架另有 `DEFAULT_ACCOUNT_1_LABEL`、`DEFAULT_ACCOUNT_2_LABEL` 與
  `BrokerAccountLabel` 型別（server 與 client 各一份）。同步共用碼時
  若用到 Space 專屬常數，須先在自架補對應常數、不可假設兩邊全集相同。
  一般化預設為「帳號一/帳號二」；使用者可後續客製為私有資料的一部分——
  Space 讀私有客製檔、自架讀部署環境變數 `ACCOUNT_1_LABEL` /
  `ACCOUNT_2_LABEL` 並由 serve 注入 client。私有標籤值絕不進公開 repo，
  公開樹只放一般化預設與客製機制。標籤同時是儲存鍵，客製須在匯入
  個人資料前設定或先遷移已存列。
- real-holdings 邏輯/資料分離：`real-holdings-logic.ts`
  （applyTrade/adjustPosition，Space 在 services/ 下）是共用邏輯；
  `real-holdings.ts` 只留資料（自架空版、Space 私人持股），內容絕不互覆。
  Client 同名 logic 檔承載同一 applyTrade 規則。
- migration 編號不同（Space 至 0065、自架至 0068），drizzle 不可直接覆蓋。
- Docker/serve/scheduler/personal-sync/public-mode/inference、
  AsyncLocalStorage 與 db.transaction、seed actions（Space 私人）、
  real-holdings 內容、client public-* 皆刻意保留差異。

## 護欄

- `server/test/privacy.test.ts`：禁止私人標籤（字串片段組裝、護欄檔本身
  不含字面值）、seed actions、帳號樣本與密鑰賦值，掃描涵蓋全部公開文字檔。
- `scripts/sync-check.py preflight`：私人字串掃描（自架/公開樹零殘留
  才可推；Space 私人樹命中屬私人資料層預期、只報告不判錯）、數字型常數警示
  （疑似持股股數/成本金額的大額常數列警示、不誤殺）、獨有修復關鍵函式
  存在檢查（eligibleShares、dividendCoverageDisclosure 等）、
  migration 號對照、HEAD 驗證。
- CI：`bun run typecheck` + `bun test server/test` + docker build +
  容器啟動檢查（`ad47917d` 起含 typecheck）。

## 同步檢查清單

1. 同步前跑 `scripts/sync-check.py` 與 `preflight`，差異逐一分類
   （通用/專屬/遺留），不要硬湊。
2. 檢查對方獨有修復是否在目標樹存在（preflight 關鍵函式清單）。
3. server+client 型別相依同筆 commit；私人字串 grep 零殘留才推公開 repo。
4. 平台特有修改只進隔離層（runtime/action-context/serve/scheduler/
   personal-sync/shared-*），共用碼不寫平台分支、只引用常數
   （注意標籤常數集不對稱，見上）。
5. 推後驗 HEAD 與 parent 鏈；CI 無法本機驗證時明說，請使用者看 GitHub Actions。
6. Space 改動不發布；自架逐筆 commit snapshot push（不支援刪檔，
   集中/分離留 aggregator re-export）；Android 不碰、workflow 不碰。

## 已退役

- 舊 `github-space-sync.md`（Space→公開 main 的 scrub 同步流程）與
  `scrub-space-export.py` 去個人化腳本**已退役**：公開 main 已消失、
  同步改走本文件 + `sync-map.json` + `scripts/sync-check.py` 的逐檔對照，
  不要再照舊流程跑 scrub 後推公開版。
