# Global Market Lab｜我的台股

用 Docker 自架的台股投資儀表板。你可以合併查看兩個帳戶的持股、追蹤股息再投入，或用歷史行情回測策略，再用模擬帳戶觀察後續表現。交易與股息保存在自架主機的 SQLite 資料庫，AI 預設關閉。

[開啟公開展示](https://u8913557.github.io/global-market-lab/) · [Docker 快速開始](#docker-快速開始) · [Android 同步](#android-持股與股息同步) · [備份與還原](#備份與還原) · [下載版本](https://github.com/u8913557/global-market-lab/releases)

![今日頁的大盤總覽，包含加權指數、漲跌、成交值、櫃買指數、漲跌家數及週線表現](docs/dashboard-preview.png)

**公開展示**沿用自架版的今日、資產、市場、研究、策略五組導覽。可調整今日卡片、切換兩個示範帳戶，查看含息績效、ETF 重疊、再平衡與股息月曆。指數與類股使用 GitHub Actions 在交易日收盤後更新的公開快照。個股價格、持股、股息和策略紀錄均為合成資料，AI 研判為靜態範例，回測僅示範買入持有基準。登錄交易、執行完整策略或同步手機需使用自架版。

## 從哪裡開始

| 導覽 | 可以做什麼 |
| --- | --- |
| 今日 | 自訂卡片順序與顯示項目，查看大盤、國際指數、持股公告、行事曆與日報。 |
| 資產 | 合併或分帳查看持股，登記買賣與股息，追蹤年度目標、再投入及含息績效，管理觀察名單。 |
| 市場 | 查看個股與 ETF 行情、排行、類股輪動及成分股重疊。 |
| 研究 | 查看各方法的鎖定預測與事後成績，使用 AI 研判與作戰室。 |
| 策略 | 比較策略、掃描參數、執行滾動樣本外驗證，或在模擬帳戶重新開局並保留歷史交易。 |

個股、ETF 與交易規則以台灣市場為主。美股、日股、韓股等海外指數用於行情參考及部分模型輸入。行情來源包含證交所、櫃買中心、期交所及 Yahoo Finance。頁面會先顯示已下載的行情，請留意各欄位的報價日期。

## Docker 快速開始

安裝 Git 與支援 Compose 的 Docker 後，執行下列指令。

```sh
git clone --branch self-hosted https://github.com/u8913557/global-market-lab.git
cd global-market-lab
docker compose up -d --build
docker compose ps
```

開啟 [http://localhost:3000](http://localhost:3000)。第一次啟動會建立 SQLite 資料庫並執行遷移，初始帳本為空。第一次抓取行情可能需要一些時間，可用 `docker compose logs -f app` 查看進度。

預設只允許本機連線。若要從手機連入，請先設定密碼並配置 HTTPS。兩個券商帳戶共用一份帳本，沒有分開的登入權限。

### 設定

將 [`.env.example`](.env.example) 複製為 `.env`，按需要修改。套用設定時執行 `docker compose up -d`。請勿將 `.env`、資料庫或匯出檔提交到 Git。

| 變數 | 用途 |
| --- | --- |
| `APP_BIND`、`APP_PORT` | 預設為 `127.0.0.1` 和 `3000`。同機 HTTPS 反向代理可沿用此設定。 |
| `APP_USERNAME`、`APP_PASSWORD` | 預設帳號為 `admin`，設定密碼後啟用 HTTP Basic Auth。Android 同步需要密碼。 |
| `ACCOUNT_1_LABEL`、`ACCOUNT_2_LABEL` | 自訂兩個券商帳戶的名稱，預設為帳號一、帳號二。 |
| `ENABLE_SCHEDULER` | 預設啟用台北時區排程，包含行情更新、預測鎖定、日報及模擬交易檢查。設為 `0` 停用。 |
| `AUTO_BACKUP` | 預設啟用每日資料庫快照，設為 `0` 停用。此設定獨立於行情排程。 |
| `APP_VERSION` | 維護頁顯示的部署標籤，預設為 `local`。 |
| `AI_PROVIDER`、`AI_MODEL` | 選擇 [AI 供應商](#ai-供應商) 與模型。基本帳本操作無需 AI。 |

### 更新既有部署

先在「系統設定與維護」建立並下載備份。使用標準 Compose 配置時，請在原專案目錄執行以下指令，沿用原本的 `.env` 與 `market-data` 磁碟區。

```sh
git switch self-hosted
git pull --ff-only origin self-hosted
docker compose up -d --build
docker compose ps
```

若使用 Codex 橋接服務，請將啟動指令換成 `docker compose --profile codex up -d --build`。停止服務可用 `docker compose down`。**請勿加上 `-v`，以免刪除資料磁碟區。**

## 持股與股息

在「資產 → 持股」依需求選擇子頁。

| 子頁 | 操作與計算方式 |
| --- | --- |
| 明細 | 切換合併、帳號一或帳號二。同一標的按股數加權計算合併均價。缺少同日價格時仍可查閱舊價，完整總市值及損益顯示為「—」。 |
| 交易 | 記錄買賣。手續費留白按零元計，買進費用計入成本，賣出費用從收入扣除。既有含費均價不重複加費。 |
| 股息 | 從「入帳紀錄 → ＋ 新增一筆入帳紀錄」輸入配息。可展開通知書明細，覆寫分配金額與實收。預設按發放日認列，改為待確認後需人工確認實收。 |
| 績效 | 查看年度目標、每月與去年同期比較、近 12 個月實收、自有淨投入、含息損益及股息再投入率。 |
| 走勢 | 查看兩個帳戶及合併後的歷史市值與未實現損益。 |
| 分析 | 查閱 ETF 重疊、前十大有效曝險與產業分布，設定目標比例，用新增資金或可用股息試算買進股數。試算不會寫入交易。 |

**股息再投入**　買進時選擇「自有資金」「股息」或「混合」。兩個帳戶共用可用股息餘額。系統會檢查交易當日及後續已登記的資金用途，避免重複支用。已用於買進的股息不能直接刪除。

**績效解讀**　有同步結存而缺少完整交易歷史時，部分績效指標會留空。時間加權報酬（TWR）與最大回撤以完整報價日及日末現金流估算。年化報酬（XIRR）以數值法求根，現金流多次變號時可能有多個解。同期基準採 0050 價格報酬，未含股息。

**歷史成分**　指定截止日後，系統將當期可取得的 ETF 成分權重套用在目前持股市值上。這項比較無法還原當時實際持有的部位。

## Android 持股與股息同步

1. 自架端設定 `APP_PASSWORD`，並準備手機能連線且信任的 HTTPS 網址。
2. 從 [GitHub Releases](https://github.com/u8913557/global-market-lab/releases) 選擇 Android APK，依 [Android 版說明](https://github.com/u8913557/global-market-lab/tree/android) 安裝。
3. 在 App「同步」頁輸入自架網址、帳號和密碼，按「同步持股與股息」。

雙向同步範圍限於**持股與股息**。持股按帳戶及代號區分，手機接收的是部位結存。交易的資金來源與股息人工確認狀態留在自架資料庫。行情、排程、回測、日報及模擬交易由兩端各自管理。

## 備份與還原

以 localhost 或同源 HTTPS 開啟「系統設定與維護」。這裡可以查看排程紀錄、調整盤中更新頻率，並下載備份或匯出持股、交易與股息。

| 資料 | 保存方式 |
| --- | --- |
| SQLite 快照 | 位於資料庫旁的 `backups/`。預設每小時檢查一次，距上次自動快照滿一天才建立。自動保留 7 份，手動及還原前快照各保留 3 份。 |
| CSV、Excel XML | 供查閱及分析，不可用來完整還原資料庫。 |
| 部署設定 | `.env` 與 Codex 登入狀態不包含在 SQLite 快照中，請分開保管。 |
| 瀏覽器偏好 | 今日卡片、年度目標與配置比例保存在瀏覽器，清除網站資料會重設。 |

還原前先停止手機同步與其他視窗寫入。選擇伺服器上的快照，按「預覽還原」核對版本和筆數，再確認覆蓋。系統會檢查資料表結構、遷移紀錄及完整性，並在還原前建立回復快照。還原保留本機維護設定。

**快照含私人資料。** 請定期下載到另一個受保護的儲存裝置，以免磁碟損壞時連同原始資料一起遺失。

## AI 供應商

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

### Codex 訂閱登入

在 `.env` 設 `AI_PROVIDER=codex`，並將 `CODEX_BRIDGE_TOKEN` 設為至少 32 字元的隨機秘密。這是容器間使用的密鑰，與 ChatGPT 登入分開。橋接服務只有 Docker 網路能存取，登入狀態由官方 CLI 存在獨立的 `codex-auth` 磁碟區。橋接容器沒有掛載帳本資料庫。

```sh
docker compose --profile codex build codex-bridge
docker compose --profile codex run --rm codex-bridge codex -c 'cli_auth_credentials_store="file"' -c 'forced_login_method="chatgpt"' login --device-auth
docker compose --profile codex up -d --build
docker compose exec app bun server/src/ai-check.ts
```

依 CLI 顯示的網址與一次性代碼完成登入。若裝置登入被停用，在 ChatGPT 安全性設定或工作區權限啟用。Codex 使用量依所登入帳戶的方案及限額。 [Codex 裝置登入](https://developers.openai.com/codex/auth/#login-on-headless-devices) · [Codex 非互動執行](https://developers.openai.com/codex/noninteractive/)

OpenAI、Claude 或 Local LLM 改好 `.env` 後，執行 `docker compose up -d --build` 即可切換。可用 `docker compose exec app bun server/src/ai-check.ts` 測試接入。測試只傳送一段固定的測試字串。

## 開發與程式結構

自架版使用 Bun、React、TypeScript、Drizzle 與 SQLite。開發時可在專案根目錄執行以下指令。

```sh
bun install --frozen-lockfile
bun run typecheck
bun test server/test
bun run build:client
```

| 路徑 | 用途 |
| --- | --- |
| `client/src/` | React 與 TypeScript 前端，使用 TanStack Query 管理資料請求、Recharts 繪製圖表。 |
| `server/src/actions.ts` | 行情擷取、預測、帳本、回測與排程使用的伺服器動作。 |
| `server/src/engine.ts` | 技術指標、台股成交模擬、策略回測及績效統計。 |
| `server/src/schema.ts`、`drizzle/` | Drizzle 資料表定義、SQL 遷移及公開公司行動種子資料。 |
| `server/src/serve.ts`、`server/src/scheduler.ts` | 自架 HTTP 入口、SQLite 初始化與台北時區排程。 |

### 與 Space 同步

同步前執行 `python scripts/sync-check.py check` 和 `python scripts/sync-check.py preflight`。依 sync-map.json 分類逐檔比對。共用的估值、配息、績效、再平衡和交易時段純函式在 server/src/shared。client/src/platform.ts 是選用介面，僅自架入口 selfhost.ts 載入維護功能。Space 端若要啟用再投入，需要提供對應的交易資金欄位、餘額校驗與原子寫入。不得覆蓋平台專用 runtime、私人種子與分歧的遷移檔。自架啟動時以冪等方式建立 receipt_status、reinvestments 和 local_ops，未異動共用 migration 編號。
