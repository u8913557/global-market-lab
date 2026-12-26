# Global Market Lab

Global Market Lab 是一套以台股為核心的市場觀察與策略研究工具。專案納入美股、日股與韓股等海外指數作為行情參考及部分預測模型的輸入。個股分析、回測及交易規則目前以台灣市場為主。

## 介面預覽

![Docker 自架版今日頁的大盤總覽，包含加權指數、漲跌、成交值、櫃買指數、漲跌家數及週線表現](docs/dashboard-preview.png)

## GitHub Pages 公開展示

[開啟公開展示](https://u8913557.github.io/global-market-lab/)可瀏覽沿用自架版 React 介面的今日、持股、板塊及模擬交易頁。GitHub Actions 在台灣交易日收盤後驗證證交所及櫃買中心的公開行情。持股、股息與模擬帳本為唯讀示範資料。交易登錄、日報、回測、運行模擬策略及 Android 同步由自架伺服器提供。

## 功能

| 功能 | 內容 |
| --- | --- |
| 市場觀察 | 台股與 ETF 行情、個股追蹤、排行、產業板塊、國際指數與市場行事曆。 |
| 大盤預測 | 比較技術指標投票、ARIMAX、AI 序列預測、週期望值與 HHT 等方法。追蹤鎖定預測、輸入快照與事後驗證結果。 |
| 策略回測 | 支援買入持有、定期定額、股息再投入、輪動與再平衡，並提供策略比較、參數掃描及滾動樣本外驗證（walk-forward）。引擎模擬手續費、交易稅、滑價及台股成交限制。 |
| 交易與持股紀錄 | 提供模擬交易帳本，以及手動登錄實際交易與股息的介面。 |
| 市場日報 | 彙整市場資料與預測結果，並透過託管平台的 AI 整合產生日報。 |

## 程式結構

| 路徑 | 用途 |
| --- | --- |
| `client/src/` | React 與 TypeScript 前端，使用 TanStack Query 管理資料請求、Recharts 繪製圖表。 |
| `server/src/actions.ts` | 行情擷取、預測、帳本、回測與排程使用的伺服器動作。 |
| `server/src/engine.ts` | 技術指標、台股成交模擬、策略回測及績效統計。 |
| `server/src/schema.ts`、`drizzle/` | Drizzle 資料表定義、SQL 遷移及公開公司行動種子資料。 |
| `server/src/serve.ts`、`server/src/scheduler.ts` | 自架 HTTP 入口、SQLite 初始化與台北時區排程。 |

## 執行環境

自架版使用 Bun 提供 HTTP 與 SQLite 服務，沿用原專案的行情、預測及回測運算。排程在 Bun 程序內執行，AI 推論可連接相容的外部服務。

行情來源依功能包含台灣證券交易所、櫃買中心、台灣期貨交易所與 Yahoo Finance。部分畫面在即時資料尚未載入時會顯示標有日期的靜態行情。公開儲存庫未附託管環境的執行期資料庫。

## Docker 自架


在專案目錄執行：

```sh
docker compose up -d --build
docker compose ps
```

開啟 [http://localhost:3000](http://localhost:3000)。容器第一次啟動時會建立 SQLite 資料庫並執行 Drizzle 遷移。SQLite 檔案存在 `market-data` Docker 磁碟區，重啟或重建容器會保留資料。這個版本從空的執行期資料庫開始，既有 Muse 帳本和預測記錄需要另行匯入。

### 設定

可將 `.env.example` 複製為 `.env` 並填入所需設定。

| 變數 | 用途 |
| --- | --- |
| `APP_PORT` | 主機連接埠，預設 `3000`。 |
| `APP_BIND` | 主機監聽位址，預設 `127.0.0.1`。同機 HTTPS 反向代理可維持此預設。 |
| `APP_USERNAME`、`APP_PASSWORD` | 設定密碼後啟用 HTTP Basic Auth，預設帳號為 `admin`。帳本為單一共用資料庫，請先設定密碼並使用 HTTPS 反向代理，再開放遠端使用。 |
| `AI_PROVIDER`、`AI_MODEL` | 選擇下方的 AI 供應商及模型。AI 預設停用。 |
| `ENABLE_SCHEDULER` | 預設啟用台北時區排程，包括行情更新、預測鎖定、日報、模擬交易檢查及每週參數優化。設為 `0` 可停用。 |

行情及歷史資料由容器直接向外部資料來源擷取。查看啟動或排程紀錄可執行 `docker compose logs -f app`。使用 `docker compose down` 停止服務。備份資料時先停止服務，再備份 `market-data` 磁碟區，確保 SQLite 資料檔與 WAL 檔一致。

### AI 供應商

在 `.env` 選擇一種接入方式。日報摘要、新聞情緒與 AI 序列預測共用同一個供應商。停用或推論失敗時，日報仍可保留市場及預測資料。啟用雲端供應商時，這些功能的推論輸入會送到所選服務。只想在自己的主機上處理推論時，請選擇受控的本機模型端點。

| `AI_PROVIDER` | 設定 |
| --- | --- |
| `openai` | 設定 `OPENAI_API_KEY`。`AI_MODEL` 留空時使用 `gpt-6.2-sol`，也可指定支援 Chat Completions JSON 模式的模型。 |
| `claude` | 設定 `ANTHROPIC_API_KEY`。`AI_MODEL` 留空時使用 `claude-haiku-5-5`，也可指定其他 Claude API 模型。 |
| `local` | 設定 `AI_BASE_URL` 與本機模型伺服器提供的 `AI_MODEL`。有設定伺服器驗證時填入 `LOCAL_LLM_API_KEY`。 |
| `codex` | 透過下方的 Codex CLI 橋接服務使用 ChatGPT 登入。`AI_MODEL` 可留空以沿用 CLI 預設模型。 |
| `off` | 停用推論。 |

本機 LLM 使用 OpenAI 相容的 `/v1/chat/completions`。模型跑在同一台 Docker 主機時，LM Studio 的 `AI_BASE_URL` 可填 `http://host.docker.internal:1234/v1`，Ollama 可填 `http://host.docker.internal:11434/v1`。模型伺服器須允許 Docker 容器連入。若本機伺服器不接受 `response_format`，設 `AI_LOCAL_JSON_MODE=0`，程式仍會驗證回傳 JSON。`AI_TIMEOUT_SECONDS` 可覆寫各功能原有的等待時間，接受 1–240 秒。

原有未指定 `AI_PROVIDER` 的設定仍可使用。相容模式會讀取舊的 `AI_API_KEY`。使用新版設定時，請把金鑰填入對應供應商的變數。 [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) · [Claude Messages](https://platform.claude.com/docs/en/api/messages/create) · [LM Studio](https://lmstudio.ai/docs/developer/openai-compat) · [Ollama](https://docs.ollama.com/api/openai-compatibility) · [Docker Desktop 網路](https://docs.docker.com/desktop/features/networking/networking-how-tos/)

#### Codex 訂閱登入

在 `.env` 設 `AI_PROVIDER=codex`，並將 `CODEX_BRIDGE_TOKEN` 設為至少 32 字元的隨機秘密。這是容器間使用的密鑰，與 ChatGPT 登入分開。橋接服務只有 Docker 網路能存取，登入狀態由官方 CLI 存在獨立的 `codex-auth` 磁碟區。橋接容器沒有掛載帳本資料庫。

```sh
docker compose --profile codex build codex-bridge
docker compose --profile codex run --rm codex-bridge codex -c 'cli_auth_credentials_store="file"' -c 'forced_login_method="chatgpt"' login --device-auth
docker compose --profile codex up -d --build
docker compose exec app bun server/src/ai-check.ts
```

依 CLI 顯示的網址與一次性代碼完成登入。若裝置登入被停用，在 ChatGPT 安全性設定或工作區權限啟用。Codex 使用量依所登入帳戶的方案及限額。 [Codex 裝置登入](https://developers.openai.com/codex/auth/#login-on-headless-devices) · [Codex 非互動執行](https://developers.openai.com/codex/noninteractive/)

OpenAI、Claude 或 Local LLM 改好 `.env` 後，執行 `docker compose up -d --build` 即可切換。可用 `docker compose exec app bun server/src/ai-check.ts` 測試接入。測試只傳送一段固定的測試字串。

## Android 持股與股息同步

更新 self-hosted 後，用 HTTPS 提供服務並設定 `APP_PASSWORD`。在原生 App 的「同步」頁輸入伺服器 HTTPS 網址、`APP_USERNAME`（預設 `admin`）和密碼，點「同步持股與股息」。持股以帳戶和代號區分，網頁的實際交易會更新可同步持股。持股的同步變更會記錄當下股數及均價，後續交易再依序加計。股息新增與刪除會反映在兩端。

如果本機自訂版本以 `REAL_HOLDINGS_1` 或 `REAL_HOLDINGS_2` 保存期初持股，先在網頁「持股」按「將既有期初持股加入手機同步」。該操作保留伺服器已同步的部位。行情、排程、回測、日報及模擬交易各自留在裝置上。舊版 Android 全庫快照端點已停止寫入，請更新 APK。

[Android 安裝與使用說明](https://github.com/u8913557/global-market-lab/tree/android)

## 資產與本機維護

- 從「資產 → 持股」切換合併或單一帳戶。合併均價依股數加權。報價日期不一致時保留逐筆舊價，缺少同日價格時不顯示完整總市值。舊持股成本沿用含費均價，新買進才將本次手續費納入成本。
- 「股息 → 入帳紀錄」使用單一表單，分配金額和實收允許依通知書覆寫。原有資料依發放日認列，在明細改成待確認後須手動確認。買進可指定自有資金、股息或混合。可用股息由兩帳戶共用，已支用的款項會限制刪除。資金分配和人工確認狀態留在自架資料庫，Android 仍只同步持股與股息。
- 「績效」顯示實收、再投入、同月比較與年度目標。已有同步結存但缺交易歷史時，系統不計算全期本金與年化報酬。時間加權報酬與回撤以完整報價日、日末資金流估計，基準為同期間 0050 價格變化。年化報酬用數值求根，現金流多次變號時可能有多個解。
- 「分析」以今天的配置套用歷史 ETF 成分，並提供只用新增資金買入的整股試算。試算不寫入交易。年度目標、配置比例與今日卡片偏好只記在本機瀏覽器，同一瀏覽器設定檔會共用，清除網站資料會重設。
- 以 localhost 或同源 HTTPS 開啟「系統設定與維護」。帳戶名稱及 AI 設定沿用部署環境，畫面只顯示設定狀態，不會呼叫 AI。版本標籤由 APP_VERSION 指定。暫停盤中行情不影響其他排程或手動更新。盤中行情失敗會在一分鐘後重試一次。

### 備份與還原

SQLite 快照在資料庫旁的 backups 目錄，預設每小時檢查，距上次自動快照至少一天才建立。AUTO_BACKUP=0 關閉自動備份。自動保留七份，手動及還原前快照各保留三份。快照含私人資料，不包含部署用環境變數。請預留磁碟空間，定期下載到受保護的其他儲存裝置，同一磁碟區的副本無法防止磁碟損毀。網頁匯出的 CSV 與 Excel XML 僅供查閱。

還原前請停止手機同步及其他視窗的寫入，選伺服器上的快照預覽。資料表結構、遷移紀錄和完整性通過檢查，再確認覆蓋。還原前會建立 rollback 快照，操作失敗時交易會回滾。還原不覆寫 local_ops 設定、環境變數或瀏覽器偏好。請勿在未受信任的網路上開放免登入服務。

### 與 Space 同步

同步前執行 `python scripts/sync-check.py check` 和 `python scripts/sync-check.py preflight`。依 sync-map.json 分類逐檔比對。共用的估值、配息、績效、再平衡和交易時段純函式在 server/src/shared。client/src/platform.ts 是選用介面，僅自架入口 selfhost.ts 載入維護功能。Space 端若要啟用再投入，需要提供對應的交易資金欄位、餘額校驗與原子寫入。不得覆蓋平台專用 runtime、私人種子與分歧的遷移檔。自架啟動時以冪等方式建立 receipt_status、reinvestments 和 local_ops，未異動共用 migration 編號。
