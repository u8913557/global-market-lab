# 錯誤處理語意表（P3 定版，2026-12-26）

盤點範圍：`server/src` + `client/src`（P3 後狀態，grep 計數）。
現況不是一套語意，而是依「錯誤發生在哪一層、呼叫端能不能
補救」分工；本表把既有分工寫成規則，**不要求**把既有路徑
改寫成同一種形狀。P3 程式碼只做低風險一致化（persist 三套
吞錯收斂為 `client/src/persist.ts` 共用 helper）；其餘路徑
行為不變，之後新程式碼照本表選形狀，改舊路徑時逐處評估。

## 盤點（約數，grep 計數）

| 形狀 | 約數 | 主要位置 |
|---|---|---|
| `catch`（含 `.catch(`） | 438 | server services 為主 |
| `catch {`（不取 error 物件） | 213 | 預期內失敗、降級 |
| `catch (e/err)` | 87 | 需要訊息或分類時 |
| `ok: false` + `message` 回傳 | 153 | action／service 結果物件 |
| `throw new Error` | 66 | 程式錯誤、不可補救輸入 |
| client `isError` 呈現 | 55 | useQuery 失敗畫面 |
| client mutation `onError` | 48 | 操作失敗訊息 |
| `console.*` | 11 | 僅診斷，不作使用者訊息 |

## 語意分工（定版規則）

### 1. 資料來源失敗（外部 API／爬取／快取 miss）→ `null` / `[]` / 空 Map 降級

- 單一值拿不到回 `null`（例：`loadIntlSnapshot().catch(() => null)`、
  http-cache 讀不到回 `null`）；清單型回 `[]`；索引型回空
  `Map`。呼叫端必須能分辨「查不到」與「查到但為空」時，
  用 `null`，不要用 `[]` 冒充查不到。
- 降級必須在畫面或回傳訊息揭露缺因（既有慣例：明示缺哪個
  來源、資料日期），不塞假資料、不以估算填補。
- 同一請求多個獨立來源時，逐來源 `.catch(() => null)` 隔離，
  一個來源壞掉不拖垮整卡（ask-holdings、channel 等既有寫法）。

### 2. 業務結果失敗（資料不足、參數不合法、尚未就緒）→ `{ ok: false, message }`

- action／service 對「預期內、使用者看得懂」失敗回結果物件，
  `message` 用繁中講清原因與下一步；client 以 `data.ok === false`
  呈現 message，不另外 throw。
- 成功形狀與失敗形狀共用同一 response schema（`ok` 欄位
  判別），不要一半 throw、一半回物件。

### 3. 程式錯誤／不變量被破壞 → `throw`

- 只用於「不該發生」：輸入違反內部契約、狀態不一致。
  不要用 throw 表達資料來源暫時失敗（那是第 1 類），也不要
  catch 後吞掉程式錯誤假裝降級。
- client mutation 失敗走 `onError` 顯示 `失敗：${e.message}`
  並保留使用者輸入（ask 既有寫法），不靜默失敗。

### 4. 本機持久化失敗 → 吞錯 + 功能照常

- localStorage／sessionStorage 不可用、JSON 損壞：吞錯，
  功能以記憶體狀態繼續（導覽不 resume、收藏／比較籃不持久化）。
  統一走 `client/src/persist.ts`，儲存 key 與格式不變；
  驗證邏輯留在呼叫端。
- 這是唯一允許「完全靜默」的類別，因為使用者無從補救、
  且不影響數字正確性。

### 5. 背景／排程批次 → 逐步驟隔離 + 結果彙報

- 每步驟獨立 try/catch 或 `.catch(() => undefined/null)`，
  一步失敗不中斷整批；結果以 ok/message/duration 彙報
  （data-batch 既有慣例）。靜默跳過必須是「已是最新」這類
  預期狀態，不是失敗被吞。

### 6. 呈現層

- useQuery 失敗：`isError` 顯示失敗訊息 + 重試入口，不顯示
  空資料假裝正常；`isPending` 與 `isError` 與「空」三態分開。
- 數字缺值顯示 `—`（fmt 家族既有慣例），不顯示 0 冒充。

## 禁止事項

- 空 `catch {}` 無註解（現況 0 處，維持）。
- catch 後回傳看似正常的假資料（假價格、假命中率、預設
  方向）——查不到就明說查不到。
- 用 `console.*` 當使用者可見的錯誤訊息。
- 把第 1 類降級改成 throw 讓整頁失敗，或把第 3 類程式錯誤
  降級成 null 掩蓋 bug；改類別前先確認呼叫端語意。

## 未收斂（刻意保留）

- 438 處 catch 未逐一改寫：多數已符合上表分工，全面改寫
  風險高於收益。之後碰到哪一處、順手對照本表。
- `ok: false` 與 throw 的邊界在少數舊 service 仍有混用，
  以呼叫端現行處理為準，不在本表強行統一。
