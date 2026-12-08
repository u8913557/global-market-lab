package app.globalmarketlab.mobile

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.view.WindowInsets
import android.widget.*
import java.text.NumberFormat
import java.time.LocalDate
import java.time.YearMonth
import java.util.Locale
import java.util.concurrent.Executors
import org.json.JSONObject

class MainActivity : Activity() {
    private val baseColor = Color.rgb(13, 24, 38)
    private val surface = Color.rgb(22, 39, 58)
    private val primaryText = Color.rgb(235, 243, 252)
    private val muted = Color.rgb(168, 190, 213)
    private val accent = Color.rgb(245, 187, 70)
    private val number = NumberFormat.getNumberInstance(Locale.TAIWAN).apply { maximumFractionDigits = 2 }
    private val worker = Executors.newSingleThreadExecutor()
    private val store by lazy { MarketStore.get(this) }
    private val prefs by lazy { MarketSync.preferences(this) }
    private val savedSyncLogin by lazy { SavedSyncLogin(applicationContext) }
    private val savedSyncTrust by lazy { SavedSyncTrust(applicationContext) }
    private var certificateAddress: String? = null
    private lateinit var root: LinearLayout
    private lateinit var body: LinearLayout
    private lateinit var tabs: LinearLayout
    private lateinit var status: TextView
    private var page = 0
    private var busy = false
    private val sections = listOf("今日", "持股", "股息", "日報", "回測", "模擬交易", "同步", "備份")
    private val accounts = listOf("帳號一", "帳號二")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        page = savedInstanceState?.getInt("page") ?: 0
        certificateAddress = savedInstanceState?.getString("certificateAddress")
        root = column().apply { setBackgroundColor(baseColor) }
        setContentView(root)
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            root.setOnApplyWindowInsetsListener { view, insets ->
                val safe = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
                insets
            }
            root.requestApplyInsets()
        }
        val header = column().apply { setPadding(dp(20), dp(18), dp(20), dp(6)) }
        header.addView(label("Global Market Lab", 26, accent, true))
        header.addView(label("台股 · 手機本機資料", 14, muted))
        root.addView(header)
        tabs = LinearLayout(this).apply { setPadding(dp(12), 0, dp(12), 0) }
        root.addView(HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(tabs) })
        status = label("", 14, accent).apply { setPadding(dp(20), dp(4), dp(20), dp(4)); visibility = View.GONE }
        root.addView(status)
        body = column().apply { setPadding(dp(16), dp(12), dp(16), dp(24)) }
        root.addView(ScrollView(this).apply { isFillViewport = true; addView(body) },
            LinearLayout.LayoutParams(-1, 0, 1f))
        render()
        if (!MarketSync.schedule(this)) showStatus("Android 暫時無法登記背景更新。")
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putInt("page", page)
        outState.putString("certificateAddress", certificateAddress)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        worker.shutdown()
        super.onDestroy()
    }

    private fun render() {
        tabs.removeAllViews()
        sections.forEachIndexed { index, name ->
            tabs.addView(Button(this).apply {
                text = name
                isAllCaps = false
                setTextColor(if (page == index) accent else primaryText)
                setOnClickListener { if (!busy) { page = index; showStatus(""); render() } }
            })
        }
        body.removeAllViews()
        when (page) {
            0 -> today()
            1 -> holdings()
            2 -> dividends()
            3 -> reports()
            4 -> backtests()
            5 -> paper()
            6 -> sync()
            7 -> backups()
        }
    }

    private fun today() {
        val bars = store.bars()
        val latest = bars.lastOrNull()
        card("加權指數") {
            addView(label(latest?.let { fmt(it.close) } ?: "尚無行情", 32, primaryText, true))
            if (latest != null) {
                val prior = bars.getOrNull(bars.lastIndex - 1)
                addView(label("${latest.date} 收盤" + (prior?.let {
                    " · ${pct((latest.close / it.close - 1) * 100)}"
                } ?: ""), 15, muted))
            }
        }
        action("更新公開行情") { refresh() }
        card("背景更新") {
            addView(label("手機約每兩小時檢查一次。實際時間依 Android 電量和網路狀態安排。", 15, muted))
            addView(Switch(this@MainActivity).apply {
                text = "允許背景更新"
                setTextColor(primaryText)
                isChecked = prefs.getBoolean("background", true)
                setOnCheckedChangeListener { _, checked ->
                    prefs.edit().putBoolean("background", checked).apply()
                    if (!MarketSync.schedule(this@MainActivity)) showStatus("無法登記背景更新。")
                }
            })
        }
    }

    private fun holdings() {
        action("新增持股") { editHolding(null) }
        val holdings = store.holdings()
        if (holdings.isEmpty()) card("尚無持股") { addView(label("新增持股後，已下載的收盤行情可離線查看。", 15, muted)) }
        for (holding in holdings) {
            val quote = store.quote(holding.code)
            card("${holding.code}  ${holding.name}") {
                addView(label(holding.account, 14, muted))
                addView(label("${fmt(holding.shares)} 股 · 均價 ${fmt(holding.averageCost)}", 16))
                if (quote != null) {
                    val value = quote.close * holding.shares
                    addView(label("收盤 ${fmt(quote.close)} · 市值 ${fmt(value)}", 15))
                    addView(label("${quote.date} · 未實現損益 ${fmt(value - holding.averageCost * holding.shares)}", 14, muted))
                }
                addView(Button(this@MainActivity).apply { text = "編輯"; setOnClickListener { editHolding(holding) } })
            }
        }
    }

    private fun editHolding(existing: Holding?) {
        val fields = column().apply { setPadding(dp(20), 0, dp(20), 0) }
        val code = field("代號", existing?.code.orEmpty()).apply { isEnabled = existing == null }
        val name = field("名稱", existing?.name.orEmpty())
        val account = chooser(accounts).apply {
            setSelection(accounts.indexOf(existing?.account).coerceAtLeast(0))
            isEnabled = existing == null
        }
        val shares = field("股數", existing?.shares?.toString().orEmpty(), InputType.TYPE_CLASS_NUMBER)
        val cost = field("平均成本", existing?.averageCost?.toString().orEmpty(), InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL)
        listOf(account, code, name, shares, cost).forEach { fields.addView(it) }
        val builder = AlertDialog.Builder(this).setTitle(if (existing == null) "新增持股" else "編輯持股")
            .setView(fields).setNegativeButton("取消", null).setPositiveButton("儲存", null)
        if (existing != null) builder.setNeutralButton("刪除") { _, _ ->
            confirm("刪除 ${existing.code}？", "下一次同步會將這個帳戶的該項部位歸零。") { store.deleteHolding(existing); render() }
        }
        val dialog = builder.show()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val ticker = code.text.toString().trim().uppercase(Locale.ROOT)
            val count = shares.text.toString().toLongOrNull()
            val average = cost.text.toString().toDoubleOrNull()
            val broker = account.selectedItem.toString()
            when {
                !ticker.matches(Regex("[0-9][0-9A-Z]{3,9}")) -> code.error = "請輸入台股代號"
                existing == null && store.holdings().any { it.code == ticker && it.account == broker } -> code.error = "這個帳戶已有此代號"
                count == null || count !in 1L..10_000_000_000L -> shares.error = "請輸入有效股數"
                average == null || average !in 0.0..1e12 -> cost.error = "請輸入有效成本"
                else -> {
                    val title = name.text.toString().trim().ifEmpty { store.quote(ticker)?.name ?: ticker }
                    store.putHolding(Holding(ticker, title.take(80), count, average, broker))
                    dialog.dismiss()
                    render()
                }
            }
        }
    }

    private fun dividends() {
        action("新增股息") { addDividend() }
        val rows = store.dividends()
        if (rows.isEmpty()) card("尚無股息紀錄") { addView(label("可手動新增，或從伺服器同步。", 15, muted)) }
        for (row in rows) {
            card(row.getString("symbol") + "  " + row.optString("name")) {
                addView(label("${row.optString("account").ifBlank { "未指定帳戶" }} · 發放 ${row.getString("payDate")}", 15))
                addView(label("分配 ${fmt(row.getDouble("grossAmount"))} · 實收 ${fmt(row.getDouble("netAmount"))}", 16))
                addView(label("除息 ${row.getString("exDate")} · ${fmt(row.getDouble("units"))} 單位", 14, muted))
                addView(Button(this@MainActivity).apply {
                    text = "刪除"
                    setOnClickListener {
                        confirm("刪除這筆股息？", "已同步的紀錄會在下次同步時從伺服器移除。") {
                            store.deleteDividend(row)
                            render()
                        }
                    }
                })
            }
        }
    }

    private fun addDividend() {
        val broker = chooser(accounts + "未指定帳戶")
        val code = field("股票代號", "")
        val name = field("名稱（選填）", "")
        val ex = field("除息日 YYYY-MM-DD", "")
        val pay = field("發放日 YYYY-MM-DD", "")
        val numeric = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
        val amounts = listOf("持有單位", "每單位金額", "分配金額", "實收金額").map { field(it, "", numeric) }
        val fields = column().apply {
            setPadding(dp(20), 0, dp(20), 0)
            (listOf(broker, code, name, ex, pay) + amounts).forEach { addView(it) }
        }
        val dialog = AlertDialog.Builder(this).setTitle("新增股息")
            .setView(ScrollView(this).apply { addView(fields) })
            .setNegativeButton("取消", null).setPositiveButton("儲存", null).show()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val ticker = code.text.toString().trim().uppercase(Locale.ROOT)
            if (!ticker.matches(Regex("[0-9][0-9A-Z]{3,9}"))) {
                code.error = "請輸入有效代號"
                return@setOnClickListener
            }
            for (date in listOf(ex, pay)) {
                if (runCatching { LocalDate.parse(date.text.toString()) }.isFailure) {
                    date.error = "請輸入 YYYY-MM-DD"
                    return@setOnClickListener
                }
            }
            val numbers = amounts.map { input ->
                val value = input.text.toString().toDoubleOrNull()
                if (value == null || value !in 0.0..1e12) {
                    input.error = "請輸入有效數字"
                    return@setOnClickListener
                }
                value
            }
            store.addDividend(JSONObject()
                .put("account", accounts.getOrNull(broker.selectedItemPosition).orEmpty())
                .put("symbol", ticker).put("name", name.text.toString().trim().take(80))
                .put("exDate", ex.text.toString()).put("payDate", pay.text.toString())
                .put("units", numbers[0]).put("perUnit", numbers[1])
                .put("grossAmount", numbers[2]).put("netAmount", numbers[3]))
            dialog.dismiss()
            render()
        }
    }

    private fun reports() {
        val bars = store.bars()
        if (bars.isEmpty()) {
            card("本機收盤摘要") { addView(label("先在今日頁下載公開行情。", 15, muted)) }
            return
        }
        val lastDays = bars.indices.reversed().take(30)
        val notes = store.paper().associateBy { it.first.date }
        card("本機收盤摘要") {
            val date = chooser(lastDays.map { bars[it].date.toString() })
            val summary = label("", 17)
            addView(date)
            addView(summary)
            date.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
                override fun onNothingSelected(parent: AdapterView<*>?) = Unit
                override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                    val index = lastDays[position]
                    val bar = bars[index]
                    val previous = bars.getOrNull(index - 1)
                    val trade = notes[bar.date]?.first?.side
                    summary.text = listOfNotNull(
                        "開盤 ${fmt(bar.open)}　收盤 ${fmt(bar.close)}",
                        previous?.let { "較前一交易日 ${pct((bar.close / it.close - 1) * 100)}" },
                        trade?.let { "模擬交易 · ${side(it)}" },
                    ).joinToString("\n")
                }
            }
        }
    }

    private fun backtests() {
        val last = store.bars().lastOrNull()?.date ?: taipeiToday()
        val from = field("起日 YYYY-MM-DD", last.minusMonths(3).toString())
        val to = field("迄日 YYYY-MM-DD", last.toString())
        val strategy = chooser(listOf("雙均線 10／50", "買入持有"))
        card("加權指數回測") {
            addView(strategy)
            addView(label("起日", 14, muted)); addView(from)
            addView(label("迄日", 14, muted)); addView(to)
            addView(label("初始資金 NT$1,000,000 · 以指數單位模擬", 14, muted))
        }
        action("使用本機資料回測") {
            val begin = runCatching { LocalDate.parse(from.text.toString()) }.getOrNull()
            val end = runCatching { LocalDate.parse(to.text.toString()) }.getOrNull()
            if (begin == null || end == null || begin > end) {
                showStatus("請輸入有效的起日與迄日。")
                return@action
            }
            val buyHold = strategy.selectedItemPosition == 1
            runTask("正在回測…") {
                val bars = store.bars()
                require(bars.firstOrNull()?.date?.let { it <= begin.plusDays(7) } == true &&
                    bars.last().date >= end.minusDays(7)) { "本機行情未涵蓋所選區間。" }
                store.saveBacktest(MarketEngine.backtest(bars, begin, end, 1_000_000.0, buyHold))
                "已儲存回測。"
            }
        }
        action("下載所選區間行情") {
            val begin = runCatching { LocalDate.parse(from.text.toString()) }.getOrNull()
            val end = runCatching { LocalDate.parse(to.text.toString()) }.getOrNull()
            if (begin == null || end == null || begin > end || end > taipeiToday() || begin < end.minusYears(5)) {
                showStatus("請輸入有效日期，區間最長五年，迄日須為今天或之前。")
                return@action
            }
            runTask("正在下載日線…") {
                MarketSync.loadIndex(store, YearMonth.from(begin.minusMonths(4)), YearMonth.from(end))
                "日線已下載，可以離線回測。"
            }
        }
        store.backtests().forEach { result ->
            card(result.getString("strategy")) {
                addView(label("${result.getString("from")} ～ ${result.getString("to")}", 14, muted))
                addView(label("報酬 ${pct(result.getDouble("return"))} · 最大回撤 ${pct(result.getDouble("drawdown"))}", 17))
                addView(label("期末 ${fmt(result.getDouble("ending"))} · 成交 ${result.getInt("orders")} 筆", 15))
            }
        }
    }

    private fun paper() {
        val start = store.paperStart()
        val records = store.paper()
        val latest = records.lastOrNull()?.first
        card("雙均線模擬帳本") {
            addView(label(if (start == null) "尚未開始" else "已啟用 · 起始日 $start", 16, muted))
            addView(label("現金 NT$ ${fmt(latest?.cash ?: 1_000_000.0)}", 23, primaryText, true))
            addView(label("指數單位 ${fmt(latest?.units ?: 0.0)}", 15))
            addView(label("依前一交易日收盤訊號模擬，成交以次日開盤價計算。", 15, muted))
        }
        if (start == null) action("開始本機模擬") {
            store.startPaper(taipeiToday())
            render()
        }
        else action("更新行情並檢查模擬交易") { refresh() }
        records.asReversed().filter { it.first.side != null }.take(60).forEach { (entry, price) ->
            card("${entry.date} · ${side(entry.side)}") {
                addView(label("成交價 ${fmt(price ?: 0.0)} · 現金 ${fmt(entry.cash)}", 15))
            }
        }
    }

    private fun sync() {
        val saved = runCatching { savedSyncLogin.read() }.getOrNull()
        val activeAddress = prefs.getString("sync_address", null) ?: saved?.address
            ?: store.syncServer()?.removeSuffix("/sync/personal").orEmpty()
        val activeLogin = saved?.takeIf { it.address == activeAddress }
        val address = field("https://你的伺服器", activeAddress,
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI)
        val user = field("登入帳號", activeLogin?.username.orEmpty())
        val password = field(if (activeLogin == null) "APP_PASSWORD" else "已記住密碼，可留空", "",
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD).apply {
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
            isSaveEnabled = false
        }
        val remember = CheckBox(this).apply {
            text = "在這台手機記住帳密"
            isChecked = activeLogin != null
        }
        card("與 self-hosted 同步") {
            addView(label("上傳本機變更並下載最新持股與股息。其他資料由手機本機保管。", 15, muted))
            listOf(address, user, password).forEach { addView(it) }
            addView(remember)
        }
        for (discard in listOf(false, true)) {
            action(if (discard) "改用伺服器持股" else "同步持股與股息") {
                val url = address.text.toString().trim().trimEnd('/')
                val username = user.text.toString().trim()
                val secret = password.text.toString().ifEmpty {
                    saved?.takeIf { it.address == url && it.username == username }?.password.orEmpty()
                }
                val shouldRemember = remember.isChecked
                if (url.isBlank() || username.isBlank() || secret.isBlank()) {
                    showStatus("請填寫 HTTPS 網址、帳號和密碼。")
                    return@action
                }
                confirm(
                    if (discard) "放棄未同步的持股變更？" else "與你的伺服器同步？",
                    if (discard) "手機的未同步持股變更將被替換。股息仍會正常同步。" else "只會交換持股與股息。",
                ) {
                    runTask("同步中…") {
                        val sync = SnapshotSync(applicationContext, url, username, secret)
                        sync.synchronize(discard)
                        prefs.edit().putString("sync_address", url).apply()
                        val savedResult = runCatching {
                            if (shouldRemember) savedSyncLogin.save(SyncLogin(url, username, secret))
                            else if (saved != null) savedSyncLogin.forget()
                        }
                        if (savedResult.isSuccess) "持股與股息已同步。"
                        else "持股與股息已同步，但未能更新手機的登入保存設定。"
                    }
                }
            }
        }
        if (saved != null) action("清除已記住的帳密") {
            runTask("正在清除…") {
                savedSyncLogin.forget()
                "已清除手機保存的同步登入資料。"
            }
        }
        action("匯入此伺服器的 CA 憑證") {
            val entered = address.text.toString().trim().trimEnd('/')
            if (runCatching { SnapshotSync.endpoint(entered) }.isFailure) {
                showStatus("請先輸入伺服器的 HTTPS 網址。")
                return@action
            }
            certificateAddress = entered
            startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
            }, CERTIFICATE_REQUEST)
        }
        if (runCatching { savedSyncTrust.contains(SnapshotSync.endpoint(address.text.toString())) }.getOrDefault(false)) {
            action("移除此伺服器的 CA 憑證") {
                runTask("正在移除憑證…") {
                    savedSyncTrust.forget(SnapshotSync.endpoint(activeAddress))
                    "已移除這個伺服器的自訂 CA 憑證。"
                }
            }
        }
    }

    private fun backups() {
        card("手機本機備份") {
            addView(label("保存持股、股息、行情、回測與模擬帳本。同步帳密和 CA 憑證不會寫入備份。", 15, muted))
        }
        action("建立本機備份") {
            val picker = localDocument(Intent.ACTION_CREATE_DOCUMENT, "application/json")
                .putExtra(Intent.EXTRA_TITLE, "global-market-lab-${taipeiToday()}.json")
            startActivityForResult(picker, BACKUP_WRITE_REQUEST)
        }
        action("從本機備份還原") {
            startActivityForResult(localDocument(Intent.ACTION_OPEN_DOCUMENT, "*/*"), BACKUP_READ_REQUEST)
        }
    }

    private fun localDocument(action: String, mime: String) = Intent(action).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = mime
        putExtra(Intent.EXTRA_LOCAL_ONLY, true)
    }

    private fun isLocalDocument(uri: Uri) =
        uri.scheme == "content" && uri.authority in setOf(
            "com.android.externalstorage.documents",
            "com.android.providers.downloads.documents",
            "com.android.providers.media.documents",
        )

    private fun handleBackupDocument(requestCode: Int, uri: Uri) {
        if (!isLocalDocument(uri)) {
            showStatus("請選擇手機、記憶卡或 USB 儲存裝置上的檔案。")
            return
        }
        val backup = LocalBackup(store)
        if (requestCode == BACKUP_WRITE_REQUEST) {
            runTask("正在備份…") {
                val bytes = backup.create()
                contentResolver.openOutputStream(uri, "wt")?.use { it.write(bytes) }
                    ?: error("無法寫入選擇的本機位置。")
                "本機備份已儲存。"
            }
            return
        }
        runTask("正在檢查備份…", { prepared: LocalBackup.Prepared ->
            showStatus("備份已檢查。")
            confirm("還原這份本機備份？", "會替換手機目前的持股、股息、行情、回測與模擬帳本。") {
                runTask("正在還原…") {
                    backup.restore(prepared)
                    store.syncServer()?.removeSuffix("/sync/personal")?.let {
                        prefs.edit().putString("sync_address", it).apply()
                    }
                    "本機資料已還原。"
                }
            }
        }) {
            contentResolver.openInputStream(uri)?.use { backup.read(it) }
                ?: error("無法讀取選擇的備份。")
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == BACKUP_WRITE_REQUEST || requestCode == BACKUP_READ_REQUEST) {
            if (resultCode == RESULT_OK) data?.data?.let { handleBackupDocument(requestCode, it) }
            return
        }
        if (requestCode != CERTIFICATE_REQUEST) return
        val entered = certificateAddress
        certificateAddress = null
        val uri = data?.data ?: return
        if (resultCode != RESULT_OK || entered == null) return
        runTask("正在讀取憑證…") {
            val bytes = contentResolver.openInputStream(uri)?.use { input ->
                val buffer = ByteArray(65_537)
                var length = 0
                while (length < buffer.size) {
                    val count = input.read(buffer, length, buffer.size - length)
                    if (count < 0) break
                    length += count
                }
                buffer.copyOf(length)
            } ?: error("無法讀取憑證檔。")
            savedSyncTrust.save(SnapshotSync.endpoint(entered), bytes)
            prefs.edit().putString("sync_address", entered).apply()
            "已匯入此伺服器專用的 CA 憑證。"
        }
    }

    private companion object {
        const val CERTIFICATE_REQUEST = 19
        const val BACKUP_WRITE_REQUEST = 20
        const val BACKUP_READ_REQUEST = 21
    }

    private fun refresh() = runTask("正在更新公開行情…") {
        val errors = MarketSync.refresh(applicationContext)
        if (errors.isEmpty()) "行情已更新。" else errors.joinToString(" ") + " 可繼續使用本機資料。"
    }

    private fun runTask(working: String, task: () -> String) = runTask(working, { message: String ->
        showStatus(message)
        if (page != 4 || !message.contains("日線已下載")) render()
    }, task)

    private fun <T> runTask(working: String, onSuccess: (T) -> Unit, task: () -> T) {
        if (busy) return
        busy = true
        showStatus(working)
        worker.execute {
            val result = runCatching(task)
            runOnUiThread {
                if (!isDestroyed) {
                    busy = false
                    result.fold(onSuccess) { showStatus(it.localizedMessage ?: "操作失敗。") }
                }
            }
        }
    }

    private fun confirm(title: String, detail: String, proceed: () -> Unit) {
        AlertDialog.Builder(this).setTitle(title).setMessage(detail)
            .setNegativeButton("取消", null).setPositiveButton("確定") { _, _ -> proceed() }.show()
    }

    private fun showStatus(message: String) {
        status.text = message
        status.visibility = if (message.isBlank()) View.GONE else View.VISIBLE
    }

    private fun action(title: String, onClick: () -> Unit) {
        body.addView(Button(this).apply { text = title; setOnClickListener { if (!busy) onClick() } },
            LinearLayout.LayoutParams(-1, -2))
    }

    private fun card(title: String, contents: LinearLayout.() -> Unit) {
        val panel = column().apply {
            setPadding(dp(16), dp(13), dp(16), dp(13))
            background = GradientDrawable().apply { setColor(surface); cornerRadius = dp(12).toFloat() }
            addView(label(title, 19, primaryText, true).apply { setPadding(0, 0, 0, dp(8)) })
            contents()
        }
        body.addView(panel, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(10) })
    }

    private fun column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    private fun label(value: String, size: Int, color: Int = primaryText, bold: Boolean = false) =
        TextView(this).apply {
            text = value; textSize = size.toFloat(); setTextColor(color)
            if (bold) setTypeface(typeface, Typeface.BOLD)
        }

    private fun field(hint: String, value: String, kind: Int = InputType.TYPE_CLASS_TEXT) = EditText(this).apply {
        this.hint = hint; inputType = kind; setSingleLine(true); setText(value)
    }

    private fun chooser(values: List<String>) = Spinner(this).apply {
        adapter = ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item, values)
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density + .5f).toInt()
    private fun fmt(value: Number) = number.format(value)
    private fun pct(value: Double) = String.format(Locale.TAIWAN, "%+.2f%%", value)
    private fun side(value: String?) = if (value == "buy") "買進" else "賣出"
}
