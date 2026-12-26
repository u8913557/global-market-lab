package app.globalmarketlab.mobile

import android.content.Intent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.text.KeyboardOptions

/**
 * 同步／備份／設定三頁與搜尋股票對話框的 Compose 重寫。
 *
 * 對照舊版 MainActivity 的 View 寫法：
 * 同步頁 sync()、備份頁 backups()、設定頁 settings()、
 * 方法五 AI 端點對話框 editForecastAi()、搜尋股票對話框 searchStock()。
 * 文案照抄舊版；背景工作一律走 activity.runTask；確認框走 activity.confirm
 *（ComposeApp 的 AppState.confirm 對話框）。
 *
 * 注意：檔案選擇 Intent 的 request code 直接引用 MainActivity 的內部常數
 *（CERTIFICATE_REQUEST、BACKUP_WRITE_REQUEST、BACKUP_READ_REQUEST），
 * 結果由 MainActivity.onActivityResult／handleBackupDocument 既有方法處理，
 * 這裡只發起選擇器，不重寫處理邏輯。
 */

/** 頁面共用的捲動內容容器（對照舊版 legacy 頁的 body padding）。 */
@Composable
private fun PageColumn(activity: MainActivity, content: @Composable () -> Unit) {
    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(activity.appState.scrollState)
            .padding(16.dp, 12.dp, 16.dp, 24.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        content()
    }
}

/** 密碼輸入框（AppTextField 沒有遮罩變體，這裡沿用同樣外觀加遮罩）。 */
@Composable
private fun PasswordField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text(label) },
        modifier = modifier.fillMaxWidth(),
        singleLine = true,
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
    )
}

/** 同步頁（舊版 sync()）。 */
@Composable
fun SyncPage(activity: MainActivity) {
    // tick 遞增（runTask／refresh 後）才重讀已存登入；輸入中重組不重讀金鑰庫。
    val tick = activity.appState.tick
    val saved = remember(tick) { runCatching { activity.savedSyncLogin.read() }.getOrNull() }
    val activeAddress = activity.prefs.getString("sync_address", null) ?: saved?.address
        ?: activity.store.syncServer()?.removeSuffix("/sync/personal").orEmpty()
    val activeLogin = saved?.takeIf { it.address == activeAddress }

    var address by remember(tick) { mutableStateOf(activeAddress) }
    var username by remember(tick) { mutableStateOf(activeLogin?.username.orEmpty()) }
    var password by remember(tick) { mutableStateOf("") }
    var rememberLogin by remember(tick) { mutableStateOf(activeLogin != null) }

    fun doSync(discard: Boolean) {
        val url = address.trim().trimEnd('/')
        val user = username.trim()
        val secret = password.ifEmpty {
            saved?.takeIf { it.address == url && it.username == user }?.password.orEmpty()
        }
        val shouldRemember = rememberLogin
        if (url.isBlank() || user.isBlank() || secret.isBlank()) {
            activity.showStatus("請填寫 HTTPS 網址、帳號和密碼。")
            return
        }
        activity.confirm(
            if (discard) "放棄未同步的持股變更？" else "與你的伺服器同步？",
            if (discard) "手機的未同步持股變更將被替換。股息仍會正常同步。" else "只會交換持股與股息。",
        ) {
            activity.runTask("同步中…") {
                val sync = SnapshotSync(activity.applicationContext, url, user, secret)
                sync.synchronize(discard)
                activity.prefs.edit().putString("sync_address", url).apply()
                val savedResult = runCatching {
                    if (shouldRemember) activity.savedSyncLogin.save(SyncLogin(url, user, secret))
                    else if (saved != null) activity.savedSyncLogin.forget()
                }
                if (savedResult.isSuccess) "持股與股息已同步。"
                else "持股與股息已同步，但未能更新手機的登入保存設定。"
            }
        }
    }

    PageColumn(activity) {
        SectionTitle("同步")
        AppCard("與 self-hosted 同步") {
            Text(
                "上傳本機變更並下載最新持股與股息。其他資料由手機本機保管。",
                fontSize = 15.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            AppTextField(
                value = address,
                onValueChange = { address = it },
                label = "https://你的伺服器",
                keyboardType = KeyboardType.Uri,
            )
            AppTextField(
                value = username,
                onValueChange = { username = it },
                label = "登入帳號",
            )
            PasswordField(
                value = password,
                onValueChange = { password = it },
                label = if (activeLogin == null) "APP_PASSWORD" else "已記住密碼，可留空",
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(checked = rememberLogin, onCheckedChange = { rememberLogin = it })
                Text("在這台手機記住帳密", fontSize = 15.sp, color = PrimaryText)
            }
        }
        PrimaryButton(
            "同步持股與股息",
            onClick = { if (!activity.busy) doSync(discard = false) },
            modifier = Modifier.fillMaxWidth(),
        )
        PrimaryButton(
            "改用伺服器持股",
            onClick = { if (!activity.busy) doSync(discard = true) },
            modifier = Modifier.fillMaxWidth(),
        )
        if (saved != null) {
            PrimaryButton(
                "清除已記住的帳密",
                onClick = {
                    if (activity.busy) return@PrimaryButton
                    activity.runTask("正在清除…") {
                        activity.savedSyncLogin.forget()
                        "已清除手機保存的同步登入資料。"
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )
        }
        PrimaryButton(
            "匯入此伺服器的 CA 憑證",
            onClick = {
                if (activity.busy) return@PrimaryButton
                val entered = address.trim().trimEnd('/')
                if (runCatching { SnapshotSync.endpoint(entered) }.isFailure) {
                    activity.showStatus("請先輸入伺服器的 HTTPS 網址。")
                    return@PrimaryButton
                }
                activity.certificateAddress = entered
                activity.startActivityForResult(
                    Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                    },
                    MainActivity.CERTIFICATE_REQUEST,
                )
            },
            modifier = Modifier.fillMaxWidth(),
        )
        val hasTrust = runCatching {
            activity.savedSyncTrust.contains(SnapshotSync.endpoint(address))
        }.getOrDefault(false)
        if (hasTrust) {
            PrimaryButton(
                "移除此伺服器的 CA 憑證",
                onClick = {
                    if (activity.busy) return@PrimaryButton
                    activity.runTask("正在移除憑證…") {
                        activity.savedSyncTrust.forget(SnapshotSync.endpoint(activeAddress))
                        "已移除這個伺服器的自訂 CA 憑證。"
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

/** 備份頁（舊版 backups()）。檔案選擇與結果處理沿用 MainActivity 既有方法。 */
@Composable
fun BackupPage(activity: MainActivity) {
    PageColumn(activity) {
        SectionTitle("備份")
        AppCard("資產匯出") {
            EmptyHint("含私人持股、交易與股息，請存放在安全的本機位置。報表不能用於還原。")
            for (xml in listOf(false,true)) OutlineButton(if (xml) "Excel XML" else "CSV", onClick = {
                if (!activity.busy) {
                    val picker = localDocumentIntent(Intent.ACTION_CREATE_DOCUMENT, if (xml) "application/xml" else "text/csv")
                        .putExtra(Intent.EXTRA_TITLE, "portfolio-" + taipeiToday() + if (xml) ".xml" else ".csv")
                    activity.startActivityForResult(picker, if (xml) MainActivity.XML_REQUEST else MainActivity.CSV_REQUEST)
                }
            })
        }
        AppCard("手機本機備份") {
            Text(
                "保存持股、股息、行情、回測與模擬帳本。同步帳密和 CA 憑證不會寫入備份。",
                fontSize = 15.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        PrimaryButton(
            "建立本機備份",
            onClick = {
                if (activity.busy) return@PrimaryButton
                val picker = localDocumentIntent(Intent.ACTION_CREATE_DOCUMENT, "application/json")
                    .putExtra(Intent.EXTRA_TITLE, "global-market-lab-${taipeiToday()}.json")
                activity.startActivityForResult(picker, MainActivity.BACKUP_WRITE_REQUEST)
            },
            modifier = Modifier.fillMaxWidth(),
        )
        PrimaryButton(
            "從本機備份還原",
            onClick = {
                if (activity.busy) return@PrimaryButton
                activity.startActivityForResult(
                    localDocumentIntent(Intent.ACTION_OPEN_DOCUMENT, "*/*"),
                    MainActivity.BACKUP_READ_REQUEST,
                )
            },
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** 對照舊版 MainActivity.localDocument()：只發起選擇器，處理邏輯不動。 */
private fun localDocumentIntent(action: String, mime: String) = Intent(action).apply {
    addCategory(Intent.CATEGORY_OPENABLE)
    type = mime
    putExtra(Intent.EXTRA_LOCAL_ONLY, true)
}

/** 設定頁（舊版 settings()，另含方法五 AI 端點卡片與對話框，舊版 editForecastAi()）。 */
@Composable
fun SettingsPage(activity: MainActivity) {
    val tick = activity.appState.tick
    var backgroundEnabled by remember {
        mutableStateOf(activity.prefs.getBoolean("background", true))
    }
    // 方法五 AI 端點設定（ForecastAi.credentials，profile "forecast-ai"）。
    val configured = remember(tick) {
        runCatching { ForecastAi.credentials(activity).read() }.getOrNull()
    }
    var showAiDialog by remember { mutableStateOf(false) }

    PageColumn(activity) {
        SectionTitle("系統設定與維護")
        AppCard("本機資料與同步") {
            val store = activity.store
            KvRow("同步設定", if (store.syncServer().isNullOrBlank()) "尚未同步" else "已設定")
            KvRow("持股部位", store.holdings().size.toString())
            KvRow("股息紀錄", store.dividends().size.toString())
            EmptyHint("只同步持股與股息。手動入帳狀態、再投入分配和績效目標保留在本機。")
            OutlineButton("同步設定", onClick = { activity.open(Page.SYNC) })
            OutlineButton("備份與匯出", onClick = { activity.open(Page.BACKUP) })
            OutlineButton("重試行情更新", onClick = { if (!activity.busy) activity.runTask("正在更新收盤行情…") {
                MarketSync.refreshClosingQuotes(activity.applicationContext).joinToString(" ").ifBlank { "收盤行情已檢查" }
            } })
        }
        AppCard("背景更新") {
            Text(
                "手機約每兩小時檢查一次。實際時間依 Android 電量與網路狀態安排。",
                fontSize = 15.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("允許背景更新", fontSize = 15.sp, color = PrimaryText)
                Switch(
                    checked = backgroundEnabled,
                    onCheckedChange = { checked ->
                        backgroundEnabled = checked
                        activity.prefs.edit().putBoolean("background", checked).apply()
                        if (!MarketSync.schedule(activity)) activity.showStatus("無法登記背景更新。")
                        ForecastRuns.schedule(activity)
                        SimCheckpointJobs.schedule(activity)
                    },
                )
            }
            // Android 16 診斷：背景工作最近一次待執行的原因（僅 API 36+ 且有紀錄時顯示）。
            val jobDiagnosis = remember(tick) { JobDiagnostics.pendingSummary(activity) }
            if (jobDiagnosis.isNotBlank()) {
                Text(
                    "背景工作待執行原因（Android 16）：\n$jobDiagnosis",
                    fontSize = 13.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        AppCard("自訂 AI 推論端點") {
            Text(
                if (configured == null) "設定後才會執行方法五。" else "已設定模型 ${configured.username}",
                fontSize = 15.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                "只送出公開指數與籌碼資料。",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            OutlineButton(
                "設定 AI 端點",
                onClick = { showAiDialog = true },
                modifier = Modifier.fillMaxWidth(),
            )
            if (configured != null) {
                OutlineButton(
                    "移除 AI 設定",
                    onClick = {
                        activity.confirm("移除 AI 端點？", "方法五將停止發送新推論請求。") {
                            activity.runTask("正在移除…") {
                                ForecastAi.credentials(activity.applicationContext).forget()
                                "已移除手機上的 AI 端點與金鑰。"
                            }
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
    if (showAiDialog) {
        ForecastAiDialog(activity, configured) { showAiDialog = false }
    }
}

/** 方法五 AI 端點編輯對話框（舊版 editForecastAi() 的 Compose 版）。 */
@Composable
private fun ForecastAiDialog(
    activity: MainActivity,
    configured: SyncLogin?,
    onDismiss: () -> Unit,
) {
    var address by remember { mutableStateOf(configured?.address.orEmpty()) }
    var model by remember { mutableStateOf(configured?.username.orEmpty()) }
    var token by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("方法五 AI 端點") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                AppTextField(
                    value = address,
                    onValueChange = { address = it },
                    label = "https://伺服器/v1/chat/completions",
                    keyboardType = KeyboardType.Uri,
                )
                AppTextField(
                    value = model,
                    onValueChange = { model = it },
                    label = "模型名稱",
                )
                PasswordField(
                    value = token,
                    onValueChange = { token = it },
                    label = "API 金鑰（選填）",
                )
                if (error != null) {
                    Text(
                        error ?: "",
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
                Text(
                    "儲存後，方法五會在本機鎖定時段向此端點傳送公開市場資料。",
                    fontSize = 14.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            TextBtn("儲存並啟用", onClick = {
                val entered = address.trim()
                val secret = token.ifEmpty {
                    configured?.takeIf { it.address == entered }?.password.orEmpty()
                }
                val result = runCatching { ForecastAi.validate(entered, model, secret) }
                val config = result.getOrElse {
                    error = it.message ?: "格式不正確"
                    return@TextBtn
                }
                onDismiss()
                activity.runTask("正在儲存…") {
                    ForecastAi.credentials(activity.applicationContext).save(config)
                    "已在手機加密儲存方法五設定。"
                }
            })
        },
        dismissButton = {
            TextBtn("取消", onClick = onDismiss)
        },
    )
}

/**
 * 搜尋股票對話框（舊版 searchStock(addToWatch = false) 的 Compose 版）。
 * 由頂欄「搜尋」按鈕觸發，總協調負責接線；點選結果即開專注頁。
 */
@Composable
fun SearchStockDialog(activity: MainActivity, onDismiss: () -> Unit) {
    var query by remember { mutableStateOf("") }
    var found by remember { mutableStateOf(emptyList<Quote>()) }
    var hint by remember { mutableStateOf("輸入代號或名稱") }

    fun updateSearch(keyword: String) {
        found = if (keyword.isBlank()) emptyList() else activity.store.searchQuotes(keyword)
        hint = when {
            keyword.isBlank() -> "輸入代號或名稱"
            found.isEmpty() -> "本機行情沒有符合的股票"
            else -> "點選股票查看收盤行情"
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("搜尋上市與上櫃股票") },
        text = {
            Column {
                AppTextField(
                    value = query,
                    onValueChange = {
                        query = it
                        updateSearch(it.trim())
                    },
                    label = "搜尋股票代號或名稱",
                )
                Text(
                    hint,
                    fontSize = 14.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(0.dp, 8.dp, 0.dp, 0.dp),
                )
                LazyColumn(Modifier.height(260.dp).padding(0.dp, 8.dp, 0.dp, 0.dp)) {
                    items(found) { quote ->
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .clickable {
                                    onDismiss()
                                    activity.openFocus(WatchSymbol(quote.code, quote.name))
                                }
                                .padding(0.dp, 10.dp, 0.dp, 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                "${quote.code}   ${quote.name}  ·  ${quote.market.label}",
                                fontSize = 15.sp,
                                color = PrimaryText,
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextBtn("關閉", onClick = onDismiss)
        },
    )
}
