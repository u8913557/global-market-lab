package app.globalmarketlab.mobile

import android.app.AlertDialog
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.InputType
import android.text.Editable
import android.text.TextWatcher
import android.widget.*
import java.text.NumberFormat
import java.util.Locale
import java.util.concurrent.Callable
import java.util.concurrent.Executors

class MainActivity : ComponentActivity() {
    private val primaryText = Color.rgb(235, 243, 252)
    private val muted = Color.rgb(168, 190, 213)
    private val upColor = Color.rgb(255, 132, 126)
    private val downColor = Color.rgb(126, 212, 137)
    private val number = NumberFormat.getNumberInstance(Locale.TAIWAN).apply { maximumFractionDigits = 2 }
    private val worker = Executors.newSingleThreadExecutor()
    private val liveWorker = Executors.newSingleThreadExecutor()
    private val liveHandler = Handler(Looper.getMainLooper())
    internal var liveQuotes by mutableStateOf(emptyMap<String, LiveIndex>())
    private var polling = false
    private var liveRequest = false
    private var closingQuoteRequest = false
    private var lastClosingQuoteCheck: Long? = null
    private val livePoll = object : Runnable {
        override fun run() {
            if (!polling) return
            if (page == Page.TODAY && LiveQuotes.sessionIsOpen(taipeiNow())) refreshLive()
            liveHandler.postDelayed(this, 60_000)
        }
    }
    internal val store by lazy { MarketStore.get(this) }
    internal val prefs by lazy { MarketSync.preferences(this) }
    internal val savedSyncLogin by lazy { SavedSyncLogin(applicationContext) }
    internal val savedSyncTrust by lazy { SavedSyncTrust(applicationContext) }
    internal var certificateAddress: String? = null
    internal val appState by lazy { AppState(this) }
    internal var page by mutableStateOf(Page.TODAY)
    internal var focused: WatchSymbol? by mutableStateOf(null)
    /**
     * 觀察名單深入區（a59，對照 Space 觀察名單頁的 selectedCode）：
     * 選中的台股才在摘要下方展開專注卡片；null 時只顯示摘要。
     * 美股只有摘要，不進深入區。外部跳轉（搜尋／持股／排行／行事曆）
     * 帶指定標的時直接展開該檔深入區。
     */
    internal var deepSymbol: WatchSymbol? by mutableStateOf(null)
    /** 深入區捲動 nonce：重選已展開的同一檔時仍捲到深入區。 */
    internal var watchlistDeepNonce by mutableStateOf(0)
    /** 觀察名單摘要分組（a59）：0 台股摘要、1 美股摘要。 */
    internal var watchlistGroup by mutableStateOf(0)
    /** 觀察名單排序（a62，兩組共用）：0 預設順序、1 漲跌幅高→低、2 漲跌幅低→高。 */
    internal var watchlistSort by mutableStateOf(0)
    /** 行事曆美股事件「看行情」跳轉用：true 時觀察名單頁捲動至美股觀察區塊，用後即清。 */
    internal var watchlistJumpToUs by mutableStateOf(false)
    internal var rankLosers by mutableStateOf(false)
    internal var rankMarket by mutableStateOf(StockMarket.LISTED)
    internal var calendarPersonal by mutableStateOf(false)
    internal var calendarLimit by mutableStateOf(30)
    /** 行事曆分類（a65）：0 全部、1 除權息、2 法說會、3 美股財報、4 國際事件、5 國內市場、6 公告、7 公司事件、8 私人行程。 */
    internal var calendarGroup by mutableStateOf(0)
    /** 行事曆搜尋關鍵字（a65）：代號／名稱／主旨。 */
    internal var calendarQuery by mutableStateOf("")
    internal var scoreMethod by mutableStateOf(0)
    /** 日報頁功能分組（a69）：0 總結、1 市場國際、2 預測驗收、3 板塊新聞、4 口訣紀錄。 */
    internal var reportGroup by mutableStateOf(0)
    /** 回測頁功能分組（a70）：0 回測工具、1 訂單部位、2 季節性、3 燈號回放、4 說明規則。 */
    internal var backtestGroup by mutableStateOf(0)
    /** 成績頁功能分組（a68）：0 方法成績、1 八法共識、2 個股驗證、3 參數優化、4 鎖定快照。 */
    internal var scoresGroup by mutableStateOf(0)
    internal var todayMethod by mutableStateOf(0)
    /** 今日頁功能分組（a60）：0 大盤、1 預測、2 排行、3 事件、4 來源。 */
    internal var todayGroup by mutableStateOf(0)
    /** 持股頁功能分組（a61）：0 明細、1 走勢、2 分析、3 交易、4 股息。 */
    internal var holdingsGroup by mutableStateOf(0)
    /** 板塊頁功能分組（a64）：0 台股板塊、1 資金流向、2 美股板塊。 */
    internal var sectorsGroup by mutableStateOf(0)
    /** 模擬交易頁功能分組（a71）：0 策略比較、1 範本帳本、2 口訣帳本、3 參數區。 */
    internal var simGroup by mutableStateOf(0)
    /** 模擬交易顯示帳本（a71）：「all」全部，或某一本帳的 key（含口訣 "mantra"）。 */
    internal var simView by mutableStateOf("all")
    /** 排行頁功能分組（a72）：0 連漲榜、1 連空榜、2 事實榜、3 因子選股、4 行情、5 ETF。 */
    internal var rankGroup by mutableStateOf(0)
    internal var multiTargetCode: String by mutableStateOf(BacktestMulti.INDEX_CODE)
    internal var multiCompare: List<BacktestMulti.BtOutcome> by mutableStateOf(emptyList())
    internal var multiCompareLabel: String? by mutableStateOf(null)
    internal var multiCompareHeading: String by mutableStateOf("六策略比較")
    internal var multiHistoryExpanded: Long? by mutableStateOf(null)
    internal var multiGrid: BacktestMulti.GridResult? by mutableStateOf(null)
    internal var multiWf: BacktestMulti.WalkForwardResult? by mutableStateOf(null)
    internal var multiSeason: BacktestMulti.SeasonalityResult? by mutableStateOf(null)
    internal var multiExpanded: String? by mutableStateOf(null)
    internal var busy by mutableStateOf(false)
    internal val accounts = listOf("帳號一", "帳號二")

    // Page 列舉已移至 Page.kt（頂層），供 Compose 導覽與各頁共用。

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        page = Page.entries.find { it.name == savedInstanceState?.getString("pageName") } ?: Page.TODAY
        focused = savedInstanceState?.getString("focusCode")?.let { code ->
            WatchSymbol(code, savedInstanceState.getString("focusName") ?: code)
        }
        watchlistGroup = savedInstanceState?.getInt("watchlistGroup") ?: 0
        watchlistSort = savedInstanceState?.getInt("watchlistSort") ?: 0
        rankLosers = savedInstanceState?.getBoolean("rankLosers") ?: false
        rankMarket = StockMarket.entries.find { it.name == savedInstanceState?.getString("rankMarket") }
            ?: StockMarket.LISTED
        calendarPersonal = savedInstanceState?.getBoolean("calendarPersonal") ?: false
        calendarLimit = savedInstanceState?.getInt("calendarLimit") ?: 30
        calendarGroup = savedInstanceState?.getInt("calendarGroup") ?: 0
        calendarQuery = savedInstanceState?.getString("calendarQuery") ?: ""
        scoreMethod = savedInstanceState?.getInt("scoreMethod") ?: 0
        reportGroup = savedInstanceState?.getInt("reportGroup") ?: 0
        backtestGroup = savedInstanceState?.getInt("backtestGroup") ?: 0
        scoresGroup = savedInstanceState?.getInt("scoresGroup") ?: 0
        todayMethod = savedInstanceState?.getInt("todayMethod") ?: 0
        todayGroup = savedInstanceState?.getInt("todayGroup") ?: 0
        holdingsGroup = savedInstanceState?.getInt("holdingsGroup") ?: 0
        sectorsGroup = savedInstanceState?.getInt("sectorsGroup") ?: 0
        simGroup = savedInstanceState?.getInt("simGroup") ?: 0
        simView = savedInstanceState?.getString("simView") ?: "all"
        rankGroup = savedInstanceState?.getInt("rankGroup") ?: 0
        BoardsEnhance.restoreState(savedInstanceState)
        // 舊版只存台股／美股切換：存過美股時對應新分組的美股板塊組。
        if (BoardsEnhance.sectorMarketUs) sectorsGroup = 2
        certificateAddress = savedInstanceState?.getString("certificateAddress")
        enableEdgeToEdge()
        setContent {
            MarketLabTheme {
                AppScaffold(activity = this, state = appState)
            }
        }
        if (!MarketSync.schedule(this)) showStatus("Android 暫時無法登記背景更新。")
        ForecastRuns.schedule(this)
        SimCheckpointJobs.schedule(this)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("pageName", page.name)
        outState.putString("focusCode", focused?.code)
        outState.putString("focusName", focused?.name)
        outState.putInt("watchlistGroup", watchlistGroup)
        outState.putInt("watchlistSort", watchlistSort)
        outState.putBoolean("rankLosers", rankLosers)
        outState.putString("rankMarket", rankMarket.name)
        outState.putBoolean("calendarPersonal", calendarPersonal)
        outState.putInt("calendarLimit", calendarLimit)
        outState.putInt("calendarGroup", calendarGroup)
        outState.putString("calendarQuery", calendarQuery)
        outState.putInt("scoreMethod", scoreMethod)
        outState.putInt("reportGroup", reportGroup)
        outState.putInt("backtestGroup", backtestGroup)
        outState.putInt("scoresGroup", scoresGroup)
        outState.putInt("todayMethod", todayMethod)
        outState.putInt("todayGroup", todayGroup)
        outState.putInt("holdingsGroup", holdingsGroup)
        outState.putInt("sectorsGroup", sectorsGroup)
        outState.putInt("simGroup", simGroup)
        outState.putString("simView", simView)
        outState.putInt("rankGroup", rankGroup)
        BoardsEnhance.saveState(outState)
        outState.putString("certificateAddress", certificateAddress)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        worker.shutdown()
        liveWorker.shutdownNow()
        super.onDestroy()
    }

    override fun onStart() {
        super.onStart()
        polling = true
        if (page == Page.TODAY) refreshLive()
        if (page == Page.HOLDINGS) refreshHoldingQuotes()
        liveHandler.postDelayed(livePoll, 60_000)
    }

    override fun onStop() {
        polling = false
        liveHandler.removeCallbacks(livePoll)
        super.onStop()
    }

    private fun refreshLive() {
        if (liveRequest) return
        liveRequest = true
        liveWorker.execute {
            val updates = runCatching { LiveQuotes.fetch(taipeiNow()) }.getOrDefault(emptyMap())
            runOnUiThread {
                if (!isDestroyed) {
                    liveRequest = false
                    liveQuotes = liveQuotes + updates
                    if (polling && page == Page.TODAY && !busy) render()
                }
            }
        }
    }

    /**
     * 舊版 render() 的等價物：Compose 重組由狀態驅動，這裡只遞增 tick。
     * 所有舊呼叫點不動。
     */
    private fun render() {
        appState.refresh()
    }

    internal fun open(section: Page) {
        if (busy) return
        page = section
        appState.showStatus("")
        appState.scrollToTop()
        if (section == Page.TODAY && polling) refreshLive()
        if (section == Page.HOLDINGS && polling) refreshHoldingQuotes()
    }

    /** 方法六個股週預測：用該檔自己的收盤價歷史算下週方向，與大盤方法六同一套
     *  邏輯（60／120 交易日兩個窗口的平均週漲幅，持平帶 ±0.3%）。日線少於 130 個
     *  交易日或任一窗口期望值算不出來時回傳 null，由呼叫端決定要不要顯示。 */
    internal fun weeklyCallText(code: String): String? {
        val bars = store.stockBars(code)
        if (bars.size < 130) return null
        val summary = WeeklyExpectation.summarize(bars) ?: return null
        val parts = summary.scores.mapNotNull { score ->
            val expected = score.expectedPct ?: return@mapNotNull null
            "${WeeklyExpectation.call(expected).label} ${pct(expected)}（${score.sessions}日）"
        }
        return if (parts.isEmpty()) null else "下週 " + parts.joinToString("・")
    }

    /** 下載個股日線（上市股用證交所 STOCK_DAY 逐月回補，近 13 個月；
     *  上櫃股走 Yahoo 年線補齊，抓不到才跳過）。
     *  已存的月份會跳過，所以重跑只補當月與缺口。回傳一句狀態訊息。 */
    internal fun downloadStockBars(codes: List<String>): String {
        val distinct = codes.distinct()
        val pool = Executors.newFixedThreadPool(4)
        try {
            val futures = distinct.map { code ->
                pool.submit(Callable {
                    val market = store.quote(code)?.market ?: StockMarket.LISTED
                    if (market != StockMarket.LISTED) {
                        val stored = StockHistory.loadOtcViaYahoo(store, code)
                        return@Callable if (stored > 0) "ok" else "skip"
                    }
                    StockHistory.loadListed(store, code)
                    "ok"
                })
            }
            var done = 0
            var skipped = 0
            for (future in futures) {
                when (runCatching { future.get() }.getOrNull()) {
                    "ok" -> done++
                    "skip" -> skipped++
                    else -> Unit
                }
            }
            return "已下載 $done 檔個股日線" +
                if (skipped > 0) "（$skipped 檔上櫃日線未取得）" else "。"
        } finally {
            pool.shutdownNow()
        }
    }

    /** 下載美股日線（Yahoo Finance chart API，1 年）。回傳一句狀態訊息。 */
    internal fun downloadUsBars(): String {
        val pool = Executors.newFixedThreadPool(4)
        try {
            val futures = StockHistory.US_WATCH.map { (symbol, _) ->
                pool.submit(Callable { StockHistory.loadUs(store, symbol) })
            }
            var done = 0
            var failed = 0
            for (future in futures) {
                val stored = runCatching { future.get() }.getOrNull()
                if (stored != null && stored > 0) done++ else failed++
            }
            return "已下載 $done 檔美股日線" + if (failed > 0) "（$failed 檔失敗）" else "。"
        } finally {
            pool.shutdownNow()
        }
    }

    internal fun searchStock(addToWatch: Boolean = false) {
        val panel = column().apply { setPadding(dp(18), 0, dp(18), 0) }
        val query = field("搜尋股票代號或名稱", "")
        panel.addView(query)
        val hint = label("輸入代號或名稱", 14, muted)
        panel.addView(hint)
        val matches = ListView(this).apply { divider = null }
        panel.addView(matches, LinearLayout.LayoutParams(-1, dp(260)))
        val dialog = AlertDialog.Builder(this).setTitle(if (addToWatch) "新增觀察股" else "搜尋上市與上櫃股票")
            .setView(panel).setNegativeButton("關閉", null).show()
        var found = emptyList<Quote>()
        query.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(value: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun afterTextChanged(value: Editable?) = Unit
            override fun onTextChanged(value: CharSequence?, start: Int, before: Int, count: Int) {
                val keyword = value.toString().trim()
                found = if (keyword.isBlank()) emptyList() else store.searchQuotes(keyword)
                hint.text = when {
                    keyword.isBlank() -> "輸入代號或名稱"
                    found.isEmpty() -> "本機行情沒有符合的股票"
                    else -> "點選股票查看收盤行情"
                }
                matches.adapter = ArrayAdapter(this@MainActivity, android.R.layout.simple_list_item_1,
                    found.map { "${it.code}   ${it.name}  ·  ${it.market.label}" })
            }
        })
        matches.setOnItemClickListener { _, _, index, _ ->
            val quote = found[index]
            val symbol = WatchSymbol(quote.code, quote.name)
            dialog.dismiss()
            if (addToWatch) {
                store.addWatch(symbol)
                render()
            } else openFocus(symbol)
        }
    }

    internal fun openFocus(symbol: WatchSymbol) {
        // a59：專注頁已併入觀察名單頁的深入區（Space 同款合併）。
        // 外部跳轉帶指定標的：到觀察名單頁台股摘要並直接展開該檔深入區。
        focused = symbol
        deepSymbol = symbol
        watchlistDeepNonce++
        watchlistGroup = 0
        open(Page.WATCH)
    }

    /** 觀察名單列／燈號／型態項目點選：選取展開深入區，再點同一檔收起。 */
    internal fun selectDeep(symbol: WatchSymbol) {
        if (deepSymbol?.code == symbol.code) {
            deepSymbol = null
        } else {
            deepSymbol = symbol
            watchlistDeepNonce++
        }
    }

    /** 收起深入區，回到摘要。 */
    internal fun closeDeep() {
        deepSymbol = null
    }

    /** 美股事件「看行情」：到觀察名單頁並捲動至美股觀察區塊（美股不在專注頁範圍內）。 */
    internal fun openUsWatchlist() {
        watchlistGroup = 1
        watchlistJumpToUs = true
        open(Page.WATCH)
    }

    /** 目標價顯示行：未設定顯示「未設定」；有現價時一併顯示與現價的差距百分比。 */
    internal fun targetPriceLine(code: String, close: Double?, targets: Map<String, MarketStore.TargetPrice>): String {
        val target = targets[code] ?: return "目標價 未設定"
        val gap = if (close != null && close > 0) "（${pct((target.price / close - 1) * 100)}）" else ""
        val note = target.note.trim().takeIf { it.isNotEmpty() }?.let { "・$it" }.orEmpty()
        return "目標價 ${fmt(target.price)}$gap$note"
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
        if (requestCode == CSV_REQUEST || requestCode == XML_REQUEST) {
            runTask("正在匯出報表…") {
                contentResolver.openOutputStream(uri, "wt")?.use { store.exportPortfolio(requestCode == XML_REQUEST, it) }
                    ?: error("無法寫入選擇的本機位置。")
                "報表已儲存。"
            }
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
        if (requestCode in setOf(BACKUP_WRITE_REQUEST, BACKUP_READ_REQUEST, CSV_REQUEST, XML_REQUEST)) {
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

    internal companion object {
        const val CERTIFICATE_REQUEST = 19
        const val BACKUP_WRITE_REQUEST = 20
        const val BACKUP_READ_REQUEST = 21
        const val CSV_REQUEST = 22
        const val XML_REQUEST = 23
    }

    internal fun refresh() {
        if (page == Page.TODAY) refreshLive()
        runTask("正在更新公開行情…") {
            val errors = MarketSync.refresh(applicationContext)
            val prunedNote = MarketSync.lastCalendarPruneCount.takeIf { it > 0 }
                ?.let { "，已清理過期超過 7 天事件 $it 筆" }.orEmpty()
            if (errors.isEmpty()) "行情已更新$prunedNote。" else errors.joinToString(" ") + " 可繼續使用本機資料。"
        }
    }

    /**
     * 行事曆頁頂欄「更新資料」（a66，對照 Space 頂欄在行事曆頁的
     * 更新資料按鈕）：同時刷新行情與行事曆。MarketSync.refresh
     * 本就包含除權息預告刷新（replaceCalendar），此處只改標籤與
     * 完成訊息，工作內容與更新行情相同。
     */
    internal fun refreshData() {
        if (page == Page.TODAY) refreshLive()
        runTask("正在更新行情與行事曆…") {
            val errors = MarketSync.refresh(applicationContext)
            val prunedNote = MarketSync.lastCalendarPruneCount.takeIf { it > 0 }
                ?.let { "，已清理過期超過 7 天事件 $it 筆" }.orEmpty()
            if (errors.isEmpty()) "行情與行事曆已更新$prunedNote。" else errors.joinToString(" ") + " 可繼續使用本機資料。"
        }
    }

    internal fun refreshHoldingQuotes(force: Boolean = false) {
        if (closingQuoteRequest) return
        val now = SystemClock.elapsedRealtime()
        if (!force) {
            if (lastClosingQuoteCheck?.let { now - it < 5 * 60_000L } == true) return
            val target = MarketSync.lastPossibleClose(taipeiNow())
            if (store.holdings().none { store.quote(it.code)?.date?.let { date -> date >= target } != true }) return
        }
        lastClosingQuoteCheck = now
        closingQuoteRequest = true
        if (force) showStatus("正在更新收盤行情…")
        worker.execute {
            val result = runCatching { MarketSync.refreshClosingQuotes(applicationContext) }
            runOnUiThread {
                closingQuoteRequest = false
                if (!isDestroyed && page == Page.HOLDINGS) {
                    val errors = result.getOrElse { listOf("收盤行情未更新。") }
                    if (errors.isNotEmpty()) showStatus(errors.joinToString(" ") + " 保留已下載的行情。")
                    else if (force) showStatus("已檢查收盤行情。")
                    render()
                }
            }
        }
    }

    internal fun runTask(working: String, task: () -> String) = runTask(working, { message: String ->
        showStatus(message)
        if (page != Page.BACKTEST || !message.contains("日線已下載")) render()
    }, task)

    internal fun <T> runTask(working: String, onSuccess: (T) -> Unit, task: () -> T) {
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

    internal fun confirm(title: String, detail: String, proceed: () -> Unit) {
        appState.confirm(title, detail, proceed)
    }

    internal fun showStatus(message: String) {
        appState.showStatus(message)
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

    internal fun dp(value: Int) = (value * resources.displayMetrics.density + .5f).toInt()
    internal fun fmt(value: Number) = number.format(value)
    internal fun fmtFine(value: Number) = NumberFormat.getNumberInstance(Locale.TAIWAN).apply {
        maximumFractionDigits = 6
    }.format(value)
    internal fun signed(value: Double) = if (value > 0) "+${fmt(value)}" else fmt(value)
    internal fun signedWhole(value: Double): String {
        val sign = when {
            value > 0 -> "+"
            value < 0 -> "−"
            else -> ""
        }
        return sign + fmt(Math.round(kotlin.math.abs(value)))
    }
    internal fun trendColor(value: Double?) = when {
        value == null || value == 0.0 -> primaryText
        value > 0 -> upColor
        else -> downColor
    }
    internal fun pct(value: Double) = String.format(Locale.TAIWAN, "%+.2f%%", value)
    internal fun side(value: String?) = if (value == "buy") "買進" else "賣出"
}
