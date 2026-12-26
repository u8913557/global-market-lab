# Space ↔ 自架版架構對齊與同步（2026-12-26，P1 現況版）

逐檔對照表在 repo 根目錄 `sync-map.json`（兩邊各一份、內容一致，
321 entries、含 `actions` 段）；同步前檢查跑
`python3 scripts/sync-check.py`（檔清單/action diff/白名單）與
`python3 scripts/sync-check.py preflight`（私人字串、數字型常數警示、
獨有修復關鍵函式、migration 號、HEAD）。script 兩邊同版、依樹自動判
Space/自架（`space.json` 存在為 Space，亦可 `--side` 指定）。
exit code：0 通過、1 有差異、2 用法/環境錯誤。
自架對應文件為 `docs/space-selfhost-sync.md`，兩份內容應一致，
差異僅在自架版已去私人字串。

## 凍結對照點（自架 migration 重編 HEAD `814ef2f2`）

> 2026-12-26 Codex 完成自架 migration 重編並推上 self-hosted，
> HEAD **`814ef2f2`**（parent `00bba286`）；CI、typecheck、32 測試、
> Docker build、容器啟動、sync-check check/preflight 全過，
> Windows Docker 新版 migration 重建及原有資料還原完整性通過
> （Codex 回報）。Space 端隨後套用重編包 space-pending 的
> sync-map（321 entries，與自架逐字相同，
> sha256 `307fda35e90503f16132fd6b1b70d13982ea0a10bbccc59dbba208f664eee424`）
> 與本文件更新，備份私人 repo。下次同步對帳以自架 `814ef2f2`
> 為起點。Space 端備份 HEAD `be2d1fd0`。sync-map freezePoint
> 已更新至自架 `814ef2f2` / Space 私人備份 `be2d1fd0`
> （備註/凍結點更新 commit 在其後）。

- Space「我的台股」wo-de-tai-gu-jin-ri-live：私人 repo
  `u8913557/wo-de-tai-gu` main；Space 本體未發布，分享連結為舊版，
  直接開 Space 本體看新版。私人資料、帳戶客製化與平台專屬功能保留。
- 自架版 `u8913557/global-market-lab` self-hosted HEAD `814ef2f2`；
  workflow 檔不要用 snapshot push 覆蓋。
- Space 私人備份 `u8913557/wo-de-tai-gu` main HEAD `be2d1fd0`。

## 共同待辦（2026-12-26 定）

1. sync-map.json「待 Codex 推上」備註與舊凍結點已更新
   （自架 `814ef2f2`、Space 私人備份 `be2d1fd0`）。
2. 0021、0065、journal 保持 divergent 各自獨立，
   禁止整檔互相覆蓋。
3. 新增 migration 前雙方先協調編號，避免與自架
   0066、0067 衝突。
4. 持續隔離私人資料與平台專屬功能，私人資料絕不進公開樹。
- 分支現況：`global-market-lab` 只剩 **self-hosted / android /
  gh-pages**；**main 已消失**，不再作為同步目標。Android 不在本
  同步範圍。

## P1 執行結果（兩邊皆純重構、零行為變更）

1. 帳戶標籤常數一般化：共用碼只引用 `account-labels` 常數，
   硬編碼標籤全數改走常數（不對稱細節見「隔離設計」）。
2. real-holdings 邏輯/資料分離：`applyTrade`/`adjustPosition`
   抽到共用 logic 檔，`real-holdings.ts` 只留資料、內容絕不互覆。
3. 獨有 action 集中：Space 私人種子 2 支集中
   `server/src/routes/holdings-seed.ts`；自架獨有 5 支集中
   `server/src/routes-selfhost.ts`；兩邊 action 名與順序不變。
4. `sync-map.json` 與 `scripts/sync-check.py` 兩邊各一份、同版。

## Action mapping

- Space 160、自架 163、共同 158（清單見 `sync-map.json` 的
  `actions`）。
- 自架獨有 5 支集中在 `server/src/routes-selfhost.ts`，`actions.ts`
  以插入 helper 放回歷史位置，action 名順序與集中前完全一致：
  - `backfillUsSignalLights`：一次性手動回填工具，勿自動排程。
  - `getHoldingQuotes`、`getTodayMarket`、`getSimAccountArchives`：
    遺留唯讀入口，已被較寬的頁面 action 覆蓋，client 零使用。
  - `restartMantraAccount`：遺留相容入口，與
    `restartSimAccount`（accountKey=mantra）同一實作。
    （Space 有同名 service 函式、非 action，sync-check 白名單
    禁的是 action 定義、不是同名函式。）
  - 五支全數保留自架、不新增到 Space（刻意保留差異）。
- Space 獨有 2 支私人種子匯入（`seedInitialLedger`、
  `seedDividendRecords`）集中 `server/src/routes/holdings-seed.ts`，
  絕不進公開樹，`privacy.test.ts` 與 sync-check 白名單雙重禁止
  （公開樹連名稱出現都不允許）。

## Routes mapping（現況）

- Space `server/src/routes/` 22 檔（ai-alerts、boards-market、
  calendar-portfolio、etf-constituents、focus、history-index-report、
  holdings-dividends、holdings-seed、ledger-ask、market-data、
  method-params-mantra、prediction-locks、prediction-us、signals、
  sim-accounts、sim-checkpoint-trades、strategy-archive-orders、
  strategy-backtest、strategy-comparison、strategy-grid、
  strategy-walkforward、war-channel-market）。
- 自架 `server/src/routes-*.ts` 19 檔：alerts、analysis、
  backtest（aggregator）+ backtest-strategy/grid/walkforward/
  comparison/archive-orders 五檔、boards、focus、forecast、
  history、mantra、market、portfolio、reports、signals、
  simulation、selfhost（獨有 action）。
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

- Space `server/src/services/` 50 檔 + README，頂層另有 engine、
  schema、real-holdings、etf-categories、etf-constituents、
  snapshot-cache、strategy-registry、trading-calendar、
  account-labels（+ account-labels.custom 私有客製）。
- 自架 `server/src` 扁平檔：market-*（market-common 拆分）、
  shared-*（隔離層）、routes-* 與無前綴檔。逐檔對應見
  `sync-map.json`，不可機械 rename。
- signal-lights 多對多（勿同名機械同步）：Space 美股燈號
  `server/src/services/signal-lights.ts` ↔ 自架
  `server/src/shared-international.ts`（美股/國際段）；自架
  `server/src/signal-lights.ts` 是台股燈號 ↔ Space
  `services/tw-signal-lights.ts` + `services/scans.ts` +
  `services/signal-replay.ts` 三檔合併對應，逐段 diff、不可
  整檔覆蓋。
- Client 兩邊檔名大致一致；自架多 action-fields.ts、
  public-mode.ts、public-pages.tsx、scenario.tsx、
  use-portfolio.ts、account-labels.ts、real-holdings-logic.ts
  （public-* 為公開模式專屬，刻意差異）。

## 隔離設計與刻意保留差異

- `runtime.ts`：自架 Ctx/defineAction 相容層（Space 用其 SDK）。
- `action-context.ts`：AsyncLocalStorage ambient ctx。
- `serve.ts` / `scheduler.ts` / `personal-sync.ts` /
  `inference.ts` / `ai-check.ts`：Docker 服務、排程、持股同步、
  AI provider，自架專屬。
- 帳戶標籤：核心常數名兩邊一致（`ACCOUNT_1_LABEL` /
  `ACCOUNT_2_LABEL` / `BROKER_ACCOUNTS`；不存在
  `ACCOUNT_LABEL_1` 這種對照名），但**常數集不對稱**：
  - Space `server/src/account-labels.ts` 另有
    `ACCOUNT_1_SHORT`、`ACCOUNT_2_SHORT`、
    `ACCOUNT_1_MAIN_LABEL`、`ACCOUNT_2_SECOND_LABEL`、
    `CARE_FUND_LABEL`、`CARE_SHARES_LABEL`、
    `OWN_ACCOUNT_LABEL`、`CARE_ACCOUNT_LABEL`、
    `ACCOUNT_LABELS`、`DEFAULT_ACCOUNT_LABELS` 與
    `AccountLabels` 型別；client 直接 import server 模組，
    沒有 `client/src/account-labels.ts`。客製值讀私有檔
    `account-labels.custom.ts`（`CUSTOM_ACCOUNT_LABELS`）。
  - 自架另有 `DEFAULT_ACCOUNT_1_LABEL`、
    `DEFAULT_ACCOUNT_2_LABEL` 與 `BrokerAccountLabel` 型別，
    server 與 `client/src/account-labels.ts` 各一份；客製讀
    部署環境變數 `ACCOUNT_1_LABEL` / `ACCOUNT_2_LABEL` 並由
    serve 注入 client。
  - 一般化預設為「帳號一/帳號二」；私有標籤值絕不進公開 repo，
    公開樹只放一般化預設與客製機制。標籤同時是儲存鍵，客製須在
    匯入個人資料前設定或先遷移已存列。同步共用碼時若用到
    Space 專屬常數，須先在自架補對應常數、不可假設兩邊全集相同。
- real-holdings 邏輯/資料分離：`real-holdings-logic.ts`
  （applyTrade/adjustPosition，Space 在 services/ 下）是共用
  邏輯；`real-holdings.ts` 只留資料（自架空版、Space 私人
  持股），內容絕不互覆。Client 同名 logic 檔承載同一
  applyTrade 規則（自架 client 有、Space client 無此檔）。
- migration 已對齊編號：0001–0065 兩邊同號同名。0021 與 0065
  分類 **divergent**（0021 各自保留帳戶預設；0065 各自保留手續費
  處理及 Space 私人回填差異），禁止整檔互相覆蓋，Space 私人內容
  不可進公開樹。自架 0066 `scheduled_morning_runs`、0067
  `mantra_archives curve_json` 為 **selfhost-only** 專屬尾號，
  Space 無對應。下次新增 migration 前雙方先協調編號，
  避免與自架 0066、0067 衝突。
- Docker/serve/scheduler/personal-sync/public-mode/inference、
  AsyncLocalStorage 與 db.transaction、seed actions（Space
  私人）、real-holdings 內容、client public-* 皆刻意保留差異。

## 護欄

- `server/test/privacy.test.ts`（自架）：禁止私人標籤（字串片段
  組裝、護欄檔本身不含字面值）、seed actions、帳號樣本與密鑰
  賦值，掃描涵蓋全部公開文字檔。
- `scripts/sync-check.py preflight`：私人字串掃描（自架/公開樹
  零殘留才可推；Space 私人樹命中屬私人資料層預期、只報告不
  判錯，數字掃描亦跳過私人資料檔不印出其數字）、數字型常數
  警示（疑似持股股數/成本金額的大額常數列警示、不誤殺）、
  獨有修復關鍵函式存在檢查（eligibleShares、
  dividendCoverageDisclosure 等）、migration 號對照、HEAD 驗證。
- CI（自架）：`bun run typecheck` + `bun test server/test` +
  docker build + 容器啟動檢查（`ad47917d` 起含 typecheck）。

## 同步檢查清單

1. 同步前跑 `scripts/sync-check.py` 與 `preflight`，差異逐一分類
   （通用/專屬/遺留），不要硬湊。
2. 檢查對方獨有修復是否在目標樹存在（preflight 關鍵函式清單）。
3. server+client 型別相依同筆 commit；私人字串 grep 零殘留才推
   公開 repo。
4. 平台特有修改只進隔離層（runtime/action-context/serve/
   scheduler/personal-sync/shared-*），共用碼不寫平台分支、
   只引用常數（注意標籤常數集不對稱，見上）。
5. 推後驗 HEAD 與 parent 鏈；CI 無法本機驗證時明說，請使用者看
   GitHub Actions。
6. Space 改動不發布；自架逐筆 commit snapshot push（不支援刪檔，
   集中/分離留 aggregator re-export）；Android 不碰、workflow
   不碰。

## 後續同步原則

- 共用程式碼維持相同檔名、路徑、函式名稱及介面。
- 私人資料及平台專屬實作獨立管理；Space 私人資料絕不推送到
  公開的 global-market-lab。
- divergent 檔案禁止整檔互相覆蓋，只對照 schema/功能意圖逐段處理。
- 下次新增 migration 前，雙方先協調編號，避免與自架版
  0066、0067 衝突。
- 分類以 sync-map.json 為準：shared / divergent /
  selfhost-only / private-space-only，同步前跑 sync-check。

## 已退役

- 舊 `github-space-sync.md`（Space→公開 main 的 scrub 同步流程）
  與 `scrub-space-export.py` 去個人化腳本**已退役**：公開 main
  已消失、同步改走本文件 + `sync-map.json` +
  `scripts/sync-check.py` 的逐檔對照，不要再照舊流程跑 scrub
  後推公開版。
- 本檔舊版（對齊當日對照與逐段執行紀錄）已由本現況版取代，
  舊凍結點與「CI typecheck 未完成」等敘述不再有效。

## 重構 P1–P3 同步（2026-12-26 晚）

注意：本節 P1–P3 指重構批次，與上文 2026-12-26 上午架構對齊
的 P1 不同。

- 自架 `self-hosted`：起始 `62b28d6f` → P1 `58134684` →
  P2 `3519f41e` → P3 `533d1643`（凍結點記錄至 P3，本節與
  sync-map 凍結點更新 commit 在其後）。
- Space 私人備份 `main`：起始 `e69de1e2` → P1 `bb587085` →
  P2 `3df8dbaf` → P3 `217726d4`（同上，凍結更新在其後）。
- P1：缺報價損益統一 null/不可得、ATR 收斂 engine 單一實作、
  台指期夜盤昨收交叉校驗、刪死 action `getEtfData`/`getFocus`。
- P2：engine 拆子模組 + barrel、`shared/` 常數/數學/台北日期/
  觀察名單單一定義、16 支胖 handler 下沉 `*-handler.ts`
  （自架扁平 routes 一行委派，handler 本體自自架抽出保留
  自架專屬修正）、`services/universe|http-cache|feeds|ctx|
  intl-bars|channel-signal|response-schemas` 同名同路徑
  （ctx 為自架 AsyncLocalStorage shim）。
- P3：query-key 工廠 + 快取分級 + persist 統一、client 五大檔
  拆子模組 + barrel（自架 public-demo 差異移植進 App/shell
  與 App/today）、倍數/門檻文案引用常數、fmt 同名異義改名、
  `MethodCallHead`、`docs/error-semantics.md`；唯一快取數值
  改變 openingList staleTime 30→60 秒。
- 驗證（本機）：自架每批 typecheck 通過、test 52→58→58 pass、
  sync-check OK（shared 217→247→280）；CI 無法本機驗證，
  請看 GitHub Actions。
- 未完成：私人備份舊 `server/src/engine.test.ts` 刪檔 snapshot
  push 不支援，仍殘留在私人 repo，交 Codex 刪除（新測試在
  `server/test/engine.test.ts`，舊檔可能被 bun test 掃到造成
  重複測試）；client `OTC_CODES` 缺 7805 刻意保留待使用者決定。
- divergent migration 0021/0065/journal 未互相覆蓋，自架
  0066/0067 tail 不變；Android 未碰、Space 未發布。

## 五支 action 同步（2026-12-26 晚，自架基底 fea9b635）

- `confirmDividendRecord` / `getIncomePrefs` / `setIncomePrefs` /
  `exportPortfolioData` / `getMaintenanceStatus` 已同步自架
  `server/src/routes-portfolio.ts`，同名同介面（request/response/
  訊息與 Space 一致）；actions 共同 162、自架 167、Space 164。
- 儲存適配自架原始表（personal-sync 建立、不新增 migration）：
  `receipt_status(id,confirmed)`、`reinvestments(id,cents)`、
  新增 `portfolio_prefs(key,value,updated_at)`。Space 0068 三表
  欄位形狀不同，屬等效儲存、非整檔同步。
- `exportPortfolioData` 持股基準為同步結存 `checkpointRows()`，
  資金來源由股息出資分數推導（全額 dividend/部分 mixed/無列
  未記錄）；CSV 含公式注入防護（字串以 `= + @ -` 開頭加引號）。
  `getMaintenanceStatus` 的 `ai.provider` 由部署設定推導
  （與 `/ops/status` 同規則），永不回金鑰。
- client：`platform.ts` 兩邊皆接 confirm/export action；
  `income.tsx` 年度目標與 `rebalance.tsx` 目標配置改存 DB
  prefs，localStorage 舊值（`annual.target`/`allocation.v1`）
  首次載入一次性遷移、DB 優先；`query-keys.ts` 補
  `incomePrefs`/`maintenanceStatus` 後兩邊逐字相同；
  `operations.tsx`（divergent）僅最小手術：匯出改走
  `exportPortfolioData`、拿掉 `/ops/receipt` 的 confirmReceipt
  覆寫，未整檔覆蓋。public demo 補 prefs 示範回應。
- `sync-map.json` 兩邊逐字相同（actions.shared 含五支）；
  divergent 0021/0065/journal/operations 未覆蓋。
- 驗證（本機自架）：typecheck 通過、bun test 77 pass、
  build 通過、sync-check check/preflight OK（私人字串零命中）。
  CI 無法本機驗證，請看 GitHub Actions。
