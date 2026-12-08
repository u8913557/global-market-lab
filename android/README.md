# Global Market Lab Android

Kotlin 原生 Android 應用程式，支援 Android 8.0（API 26）以上。今日、持股、日報、回測及模擬交易在手機上各自讀取本機 SQLite。

- 今日頁可以下載證交所公開收盤行情。Android 背景工作約每兩小時檢查行情，實際時間由系統決定。
- 離線時可查看已下載行情、編輯持股、查收盤摘要、用本機日線回測，以及查看模擬帳本。新收盤行情需先下載，回測區間及雙均線的前置日線必須已快取。
- 回測支援買入持有及雙均線 10／50。模擬帳本從啟用後的交易日開始，按雙均線訊號使用次日開盤價。

## 手動同步

使用本專案版本的 `server/src/serve.ts` 重新建置 self-hosted，並用 HTTPS 提供服務。設定 `APP_PASSWORD`，帳號預設為 `admin`，可用 `APP_USERNAME` 自訂。手機在「同步」頁輸入 HTTPS 網址、帳號和密碼。密碼不會儲存在手機設定。

手機可以上傳 SQLite 的資料快照，也可以下載快照來替換本機資料。同步包含行情、持股、回測和模擬交易。伺服器將 Android 資料存入 self-hosted SQLite 的獨立快照表。網頁原有的持股、股息、成績與模擬交易資料使用各自的表，這版尚未提供兩種資料結構間的轉換。同步需要手動執行，兩端的介面與排程各自運作。

遠端每次寫入後會更新版本號。如果另一台手機已更新，伺服器會拒絕舊版本覆寫。下載前請先確認是否要替換目前手機上的資料。每次上傳的請求上限為 1 MB。

## 建置

在 Android Studio 開啟本目錄，使用 JDK 17、Android SDK 35 和 Gradle 8.11.1。命令列執行：

```sh
gradle :app:testDebugUnitTest :app:assembleDebug
```

APK 位於 `app/build/outputs/apk/debug/app-debug.apk`。
