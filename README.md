# Global Market Lab Android

Kotlin 原生台股 App，支援 Android 8.0（API 26）以上。手機使用自己的 SQLite 和 Android 背景排程。

## 安裝

在 [GitHub Releases](https://github.com/u8913557/global-market-lab/releases) 下載已簽署的通用 APK，或在 Android Studio 開啟 [android](android/) 專案自行建置。首次啟用同步時，請輸入你自己的 self-hosted HTTPS 網址及登入資料。

如果已安裝以不同金鑰簽署的測試版，Android 會拒絕直接覆蓋。切換到正式發行版前，請先同步可同步的資料，並保留需要的本機紀錄。卸載時會清除該 App 的手機本機資料。

## 離線使用

- **今日**可下載證交所公開行情。離線時仍可查看已下載的收盤行情。
- **持股與股息**可離線記錄。兩個券商帳號分開管理。
- **日報、回測與模擬交易**使用手機上的日線與帳本。下載所需交易日後，可離線執行回測。

## 與自己的伺服器同步

1. 更新 [self-hosted](https://github.com/u8913557/global-market-lab/tree/self-hosted) 的 Docker 部署，設定 `APP_PASSWORD` 並提供 HTTPS。
2. 若網頁有寫在設定中的既有期初持股，先在網頁「持股」按「將既有期初持股加入手機同步」。
3. App 打開「同步」，填入 HTTPS 網址、帳號（預設 `admin`）與密碼，點「同步持股與股息」。

每次同步會送出手機變更，再取得伺服器最新持股和股息。行情、回測、報告、模擬帳本及排程設定仍由手機各自管理。股息交換的欄位包含券商帳號、代號、日期、單位、分配金額和實收金額，網頁已有的銀行資訊與所得細項保留在伺服器。

勾選「在這台手機記住帳密」後，App 會在成功同步時用 Android Keystore 加密保存登入資料。之後可將密碼欄留空，直接使用已記住的帳密。點「清除已記住的帳密」即可從手機移除。

如果自架 HTTPS 使用私有 CA，請先輸入伺服器網址，再點「匯入此伺服器的 CA 憑證」，選擇由你信任的伺服器管理員提供的 PEM 或 DER 檔。App 只對指定主機和連接埠使用這份憑證，仍會驗證伺服器的名稱或 IP。

若同一筆持股在兩端修改，同步會保留手機的未送出變更並提示衝突。可選「改用伺服器持股」放棄手機尚未同步的持股變更，再依最新資料編輯。

## 從原始碼建置

使用 JDK 17、Android SDK 35 和 Gradle 8.11.1。在 `android/` 執行：

```sh
gradle :app:testDebugUnitTest :app:assembleDebug
```

APK 會產生在 `android/app/build/outputs/apk/debug/app-debug.apk`。
