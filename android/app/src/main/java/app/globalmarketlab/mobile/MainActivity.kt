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
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.InputType
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.widget.*
import java.text.NumberFormat
import java.time.LocalDate
import java.time.DayOfWeek
import java.time.YearMonth
import java.util.Locale
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import org.json.JSONObject

class MainActivity : Activity() {
    private val baseColor = Color.rgb(13, 20, 30)
    private val surface = Color.rgb(18, 30, 45)
    private val tileColor = Color.rgb(23, 37, 53)
    private val borderColor = Color.rgb(42, 63, 83)
    private val primaryText = Color.rgb(235, 243, 252)
    private val muted = Color.rgb(168, 190, 213)
    private val accent = Color.rgb(245, 187, 70)
    private val upColor = Color.rgb(255, 132, 126)
    private val downColor = Color.rgb(126, 212, 137)
    private val number = NumberFormat.getNumberInstance(Locale.TAIWAN).apply { maximumFractionDigits = 2 }
    private val worker = Executors.newSingleThreadExecutor()
    private val liveWorker = Executors.newSingleThreadExecutor()
    private val liveHandler = Handler(Looper.getMainLooper())
    private var liveQuotes = emptyMap<String, LiveIndex>()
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
    private val store by lazy { MarketStore.get(this) }
    private val prefs by lazy { MarketSync.preferences(this) }
    private val savedSyncLogin by lazy { SavedSyncLogin(applicationContext) }
    private val savedSyncTrust by lazy { SavedSyncTrust(applicationContext) }
    private var certificateAddress: String? = null
    private lateinit var root: LinearLayout
    private lateinit var body: LinearLayout
    private lateinit var tabs: LinearLayout
    private lateinit var navigation: HorizontalScrollView
    private lateinit var contentScroll: ScrollView
    private lateinit var status: TextView
    private var page = Page.TODAY
    private var focused: WatchSymbol? = null
    private var rankLosers = false
    private var rankMarket = StockMarket.LISTED
    private var calendarPersonal = false
    private var calendarLimit = 30
    private var scoreMethod = 0
    private var todayMethod = 0
    private var expandedSim: String? = null
    private var multiTargetCode: String = BacktestMulti.INDEX_CODE
    private var multiCompare: List<BacktestMulti.BtOutcome> = emptyList()
    private var multiCompareLabel: String? = null
    private var multiCompareHeading: String = "六策略比較"
    private var multiHistoryExpanded: Long? = null
    private var multiGrid: BacktestMulti.GridResult? = null
    private var multiWf: BacktestMulti.WalkForwardResult? = null
    private var multiSeason: BacktestMulti.SeasonalityResult? = null
    private var multiExpanded: String? = null
    private var busy = false
    private val boardsUi by lazy {
        BoardsUi(
            store = store,
            card = ::card,
            label = ::label,
            column = ::column,
            row = { LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL } },
            control = ::control,
            action = ::action,
            stockRow = ::stockRow,
            heading = ::heading,
            toggle = ::toggle,
            runTask = { working, task -> runTask(working, task) },
            rerender = ::render,
            openFocus = { symbol -> if (!busy) openFocus(symbol) },
            downloadBars = {
                runTask("正在下載個股日線…") {
                    val done = downloadStockBars(store.holdings().map { it.code } + store.watchlist().map { it.code })
                    val us = downloadUsBars()
                    "$done $us"
                }
            },
            addBody = { view, params ->
                if (params == null) body.addView(view) else body.addView(view, params)
            },
            primaryText = primaryText,
            muted = muted,
            upColor = upColor,
            downColor = downColor,
            fmt = ::fmt,
            pct = ::pct,
            trendColor = ::trendColor,
            dp = ::dp,
        )
    }
    private val accounts = listOf("帳號一", "帳號二")

    private enum class Page(val title: String) {
        TODAY("今日"), HOLDINGS("持股"), WATCH("觀察名單"), FOCUS("專注"), RANK("排行"),
        SECTORS("板塊"), CALENDAR("行事曆"), SCORES("成績"),
        REPORT("日報"), BACKTEST("回測"), PAPER("模擬交易"), DIVIDENDS("股息"),
        SYNC("同步"), BACKUP("備份"), SETTINGS("設定"),
    }

    private val sections = Page.entries.takeWhile { it != Page.DIVIDENDS }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        page = Page.entries.find { it.name == savedInstanceState?.getString("pageName") } ?: Page.TODAY
        focused = savedInstanceState?.getString("focusCode")?.let { code ->
            WatchSymbol(code, savedInstanceState.getString("focusName") ?: code)
        }
        rankLosers = savedInstanceState?.getBoolean("rankLosers") ?: false
        rankMarket = StockMarket.entries.find { it.name == savedInstanceState?.getString("rankMarket") }
            ?: StockMarket.LISTED
        calendarPersonal = savedInstanceState?.getBoolean("calendarPersonal") ?: false
        calendarLimit = savedInstanceState?.getInt("calendarLimit") ?: 30
        scoreMethod = savedInstanceState?.getInt("scoreMethod") ?: 0
        todayMethod = savedInstanceState?.getInt("todayMethod") ?: 0
        expandedSim = savedInstanceState?.getString("expandedSim")
        BoardsEnhance.restoreState(savedInstanceState)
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
        val header = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(18), dp(10), dp(10), dp(7))
            setBackgroundColor(Color.rgb(12, 27, 44))
        }
        val brand = column()
        brand.addView(label("我的台股", 25, primaryText, true).apply { typeface = Typeface.SERIF })
        brand.addView(label("TAIWAN MARKET", 10, muted).apply { letterSpacing = .13f })
        header.addView(brand, LinearLayout.LayoutParams(0, -2, 1f))
        header.addView(control("搜尋") { if (!busy) searchStock() })
        val menu = control("更多") {}
        menu.setOnClickListener { if (!busy) showMenu(menu) }
        header.addView(menu)
        root.addView(header)
        tabs = LinearLayout(this).apply { setPadding(dp(10), dp(3), dp(10), dp(4)) }
        navigation = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            setBackgroundColor(Color.rgb(12, 27, 44))
            addView(tabs)
        }
        root.addView(navigation)
        status = label("", 14, accent).apply { setPadding(dp(20), dp(4), dp(20), dp(4)); visibility = View.GONE }
        root.addView(status)
        body = column().apply { setPadding(dp(16), dp(12), dp(16), dp(24)) }
        contentScroll = ScrollView(this).apply { isFillViewport = true; addView(body) }
        root.addView(contentScroll, LinearLayout.LayoutParams(-1, 0, 1f))
        render()
        if (!MarketSync.schedule(this)) showStatus("Android 暫時無法登記背景更新。")
        ForecastRuns.schedule(this)
        SimCheckpointJobs.schedule(this)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("pageName", page.name)
        outState.putString("focusCode", focused?.code)
        outState.putString("focusName", focused?.name)
        outState.putBoolean("rankLosers", rankLosers)
        outState.putString("rankMarket", rankMarket.name)
        outState.putBoolean("calendarPersonal", calendarPersonal)
        outState.putInt("calendarLimit", calendarLimit)
        outState.putInt("scoreMethod", scoreMethod)
        outState.putInt("todayMethod", todayMethod)
        outState.putString("expandedSim", expandedSim)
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

    private fun render() {
        tabs.removeAllViews()
        for (section in sections) {
            val selected = page == section || page == Page.DIVIDENDS && section == Page.HOLDINGS
            val item = control(section.title, selected) { open(section) }
            tabs.addView(item, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = dp(3) })
            if (selected) navigation.post {
                navigation.smoothScrollTo((item.left - (navigation.width - item.width) / 2).coerceAtLeast(0), 0)
            }
        }
        body.removeAllViews()
        when (page) {
            Page.TODAY -> today()
            Page.HOLDINGS -> holdings()
            Page.WATCH -> watchlist()
            Page.FOCUS -> focus()
            Page.RANK -> ranking()
            Page.SECTORS -> sectors()
            Page.CALENDAR -> calendar()
            Page.SCORES -> scores()
            Page.DIVIDENDS -> dividends()
            Page.REPORT -> reports()
            Page.BACKTEST -> backtests()
            Page.PAPER -> paper()
            Page.SYNC -> sync()
            Page.BACKUP -> backups()
            Page.SETTINGS -> settings()
        }
    }

    private fun open(section: Page) {
        if (busy) return
        page = section
        showStatus("")
        contentScroll.scrollTo(0, 0)
        render()
        if (section == Page.TODAY && polling) refreshLive()
        if (section == Page.HOLDINGS && polling) refreshHoldingQuotes()
    }

    private fun showMenu(anchor: View) {
        PopupMenu(this, anchor).apply {
            for (section in listOf(Page.SYNC, Page.BACKUP, Page.SETTINGS)) {
                menu.add(0, section.ordinal, 0, section.title)
            }
            setOnMenuItemClickListener { open(Page.entries[it.itemId]); true }
            show()
        }
    }

    private fun today() {
        val bars = store.bars()
        val latest = bars.lastOrNull()
        val prior = bars.getOrNull(bars.lastIndex - 1)
        val delta = if (latest != null && prior != null) latest.close - prior.close else null
        val week = latest?.let { last ->
            val monday = last.date.with(java.time.temporal.TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
            bars.lastOrNull { it.date < monday }?.let { previous -> (last.close - previous.close) / previous.close * 100 }
        }
        val turnover = store.latestTurnover()
        val breadth = store.breadth()
        val references = store.indexReferences().associateBy { it.id }
        val otc = references["otc"]
        val now = taipeiNow()
        val liveTaiex = LiveQuotes.sameDaySnapshot(liveQuotes["t00"], now)
        val liveOtc = LiveQuotes.sameDaySnapshot(liveQuotes["o00"], now)
        val points = listOfNotNull((liveTaiex?.open ?: latest?.open)?.let { "開 ${fmt(it)}" },
            (if (liveTaiex != null) liveTaiex.high else latest?.high)?.let { "高 ${fmt(it)}" },
            (if (liveTaiex != null) liveTaiex.low else latest?.low)?.let { "低 ${fmt(it)}" })
            .joinToString(" · ").ifBlank { null }
        val visibleDelta = liveTaiex?.change ?: delta
        val changePct = liveTaiex?.changePct ?: if (delta != null && prior != null) delta / prior.close * 100 else null

        heading("今日", liveTaiex?.let { "${it.at.toLocalDate()} · ${LiveQuotes.label(it)} · 證交所" }
            ?: latest?.let { "${it.date} · 證交所收盤" } ?: "下載後可離線查看")
        action("更新行情") { refresh() }
        card("大盤總覽") {
            metricRow(this,
                metric("加權指數", (liveTaiex?.last ?: latest?.close)?.let(::fmt), points),
                metric("漲跌", visibleDelta?.let(::signed), changePct?.let(::pct), trendColor(visibleDelta)),
            )
            metricRow(this,
                metric("成交值", turnover?.let { "${fmt(it.second / 100_000_000)} 億" }, turnover?.first?.toString()),
                metric("櫃買指數", (liveOtc?.last ?: otc?.close)?.let(::fmt),
                    liveOtc?.let { "${LiveQuotes.label(it)}\n${pct(it.changePct)}" }
                        ?: otc?.let { "${it.date} · ${pct(it.changePct)}" },
                    trendColor(liveOtc?.changePct ?: otc?.changePct)),
            )
            val breadthText = breadth?.let { "▲ ${it.rising}  ▼ ${it.falling}" }
            metricRow(this,
                metric("上市漲跌家數", breadthText, breadth?.let { "${it.date} · 平 ${it.unchanged} 家" }),
                metric("週線表現", week?.let(::pct), if (week == null) null else "較上週最後收盤", trendColor(week)),
            )
        }
        todayForecast()
        todayInternational(references)
        todayCalendar()
        todaySectors()
        todayAnnouncements()
        if (latest != null) card("收盤日報") {
            val change = if (prior == null || delta == null) "" else " · ${pct(delta / prior.close * 100)}"
            addView(label("${latest.date} 收盤 ${fmt(latest.close)}$change", 16, primaryText, true))
            addView(control("查看日報") { open(Page.REPORT) })
        }
    }

    private fun todayForecast() {
        // 今日頁的大盤預測切換：方法一、三、四、五、七都是次日預測，方向門檻依
        // 各方法參數面板（預設 >=55% / <=45%）。方法二・口訣是當日情境對照、方法六・
        // 週期望值是週頻率，故不列入切換。HHT 鎖定紀錄由本機排程寫入 forecast_locks。
        val methods = listOf(
            ForecastMethod.GP, ForecastMethod.TECH, ForecastMethod.ARIMA,
            ForecastMethod.LSTM, ForecastMethod.HHT,
        )
        val selected = methods[todayMethod]
        val latest = store.forecasts().asSequence()
            .filter { it.method == selected && it.target >= taipeiToday() }
            .sortedWith(compareBy<ForecastLock> { it.target }.thenByDescending { it.stage.ordinal })
            .firstOrNull()
        val selectedThresholds = when (selected) {
            ForecastMethod.GP -> MethodParams.MethodKey.GP
            ForecastMethod.TECH -> MethodParams.MethodKey.TECH
            ForecastMethod.HHT -> MethodParams.MethodKey.HHT
            else -> null
        }?.let { store.methodParams()[it] }
        val todayUp = selectedThresholds?.get("upThreshold") ?: 55.0
        val todayDown = selectedThresholds?.get("downThreshold") ?: 45.0
        card("大盤預測 · 下一個交易日") {
            val selector = chooser(methods.map { it.title }).apply { setSelection(todayMethod) }
            addView(selector, LinearLayout.LayoutParams(-1, dp(54)))
            selector.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
                override fun onNothingSelected(parent: AdapterView<*>?) = Unit
                override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                    if (!busy && position != todayMethod) {
                        todayMethod = position
                        render()
                    }
                }
            }
            if (latest != null) {
                val call = ForecastEngine.call(latest.probability, todayUp, todayDown)
                addView(label("${call.label} · 上漲機率 ${fmt(latest.probability)}%", 24,
                    trendColor(if (call == MarketCall.FLAT) 0.0 else latest.probability - 50), true))
                addView(label("${latest.stage.title}鎖定 · 目標日 ${latest.target}", 14, muted))
                addView(label("基準收盤 ${latest.asOf} · ${latest.recordedAt.toLocalTime().toString().take(5)} 寫入", 13, muted))
            } else {
                addView(label("${selected.title}目前沒有已鎖定的次日預測。", 15, muted))
            }
            // 成績頁的選單索引：0 方法一、1 方法二、2 方法三、3 方法四、4 方法五、
            // 5 方法六、6 方法七。
            val scoreIndex = when (selected) {
                ForecastMethod.GP -> 0
                ForecastMethod.TECH -> 2
                ForecastMethod.ARIMA -> 3
                ForecastMethod.LSTM -> 4
                ForecastMethod.HHT -> 6
            }
            addView(control("查看成績") { scoreMethod = scoreIndex; open(Page.SCORES) })
        }
    }

    private fun todayInternational(references: Map<String, IndexReference>) {
        card("國際指數") {
            for ((group, indices) in listOf(
                "美股隔夜" to OverviewFeeds.indices.take(4),
                "日韓市場" to OverviewFeeds.indices.drop(4),
            )) {
                addView(label(group, 14, muted, true).apply { setPadding(0, dp(8), 0, dp(3)) })
                for (index in indices) {
                    val quote = references[index.id]
                    overviewRow(this, index.name, quote?.let { "${it.date} 收盤" }, quote?.let { fmt(it.close) },
                        quote?.changePct?.let(::pct), trendColor(quote?.changePct))
                }
            }
        }
    }

    private fun todayCalendar() {
        val events = store.calendarEvents().filter { it.date >= taipeiToday() }.take(4)
        card("近期大事") {
            if (events.isEmpty()) addView(label("目前沒有已快取的近期除權息預告。", 15, muted))
            for (event in events) {
                val cash = event.cash?.takeIf { it > 0 }?.let { "每股 ${fmtFine(it)} 元" }
                overviewRow(this, "${event.code}  ${event.name}", "${event.date} · ${event.market.label}",
                    event.kind, cash, muted)
            }
            addView(control("查看行事曆") { open(Page.CALENDAR) })
        }
    }

    private fun todaySectors() {
        val sectors = store.latestSectors()
        card("類股強弱") {
            if (sectors.isEmpty()) addView(label("待更新", 15, muted))
            else {
                addView(label("${sectors.first().date} 類股收盤", 13, muted))
                for (sector in sectors.filter { it.changePct > 0 }.take(2) +
                    sectors.asReversed().filter { it.changePct < 0 }.take(2)) {
                    overviewRow(this, sector.name, null, fmt(sector.close), pct(sector.changePct), trendColor(sector.changePct))
                }
            }
            addView(control("查看板塊") { open(Page.SECTORS) })
        }
    }

    private fun todayAnnouncements() {
        val items = store.holdingAnnouncements().take(4)
        card("持股公告") {
            if (items.isEmpty()) addView(label("這台手機目前沒有已快取的持股公告。", 15, muted))
            for (item in items) {
                val quote = store.quote(item.code)
                val symbol = WatchSymbol(item.code, quote?.name ?: store.holdings().firstOrNull { it.code == item.code }
                    ?.name.orEmpty())
                val time = item.time.takeIf { it.length == 6 }?.let { "${it.take(2)}:${it.substring(2, 4)}" }
                    ?: item.time
                val row = column().apply {
                    setPadding(0, dp(8), 0, dp(8))
                    addView(label("${item.code}  ${symbol.name} · ${item.date} $time", 12, muted))
                    addView(label(item.subject, 15, primaryText))
                    setOnClickListener { if (!busy) openFocus(symbol) }
                }
                addView(row)
            }
        }
    }

    private fun overviewRow(
        parent: LinearLayout, title: String, detail: String?, value: String?, trend: String?, color: Int,
    ) {
        val row = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(7), 0, dp(7))
        }
        val name = column()
        name.addView(label(title, 15, primaryText))
        if (detail != null) name.addView(label(detail, 12, muted))
        row.addView(name, LinearLayout.LayoutParams(0, -2, 1f))
        val numbers = column().apply { gravity = Gravity.END }
        numbers.addView(label(value ?: "待更新", 15, if (value == null) muted else primaryText, true))
        if (trend != null) numbers.addView(label(trend, 13, color))
        row.addView(numbers)
        parent.addView(row, LinearLayout.LayoutParams(-1, -2))
    }

    private fun settings() {
        heading("設定")
        card("背景更新") {
            addView(label("手機約每兩小時檢查一次。實際時間依 Android 電量與網路狀態安排。", 15, muted))
            addView(Switch(this@MainActivity).apply {
                text = "允許背景更新"
                setTextColor(primaryText)
                isChecked = prefs.getBoolean("background", true)
                setOnCheckedChangeListener { _, checked ->
                    prefs.edit().putBoolean("background", checked).apply()
                    if (!MarketSync.schedule(this@MainActivity)) showStatus("無法登記背景更新。")
                    ForecastRuns.schedule(this@MainActivity)
                    SimCheckpointJobs.schedule(this@MainActivity)
                }
            })
        }
    }

    /** 方法六個股週預測：用該檔自己的收盤價歷史算下週方向，與大盤方法六同一套
     *  邏輯（60／120 交易日兩個窗口的平均週漲幅，持平帶 ±0.3%）。日線少於 130 個
     *  交易日或任一窗口期望值算不出來時回傳 null，由呼叫端決定要不要顯示。 */
    private fun weeklyCallText(code: String): String? {
        val bars = store.stockBars(code)
        if (bars.size < 130) return null
        val summary = WeeklyExpectation.summarize(bars) ?: return null
        val parts = summary.scores.mapNotNull { score ->
            val expected = score.expectedPct ?: return@mapNotNull null
            "${WeeklyExpectation.call(expected).label} ${pct(expected)}（${score.sessions}日）"
        }
        return if (parts.isEmpty()) null else "下週 " + parts.joinToString("・")
    }

    /** 下載個股日線（上市股用證交所 STOCK_DAY 逐月回補；上櫃股暫不支援）。
     *  已存的月份會跳過，所以重跑只補當月與缺口。回傳一句狀態訊息。 */
    private fun downloadStockBars(codes: List<String>): String {
        val distinct = codes.distinct()
        val pool = Executors.newFixedThreadPool(4)
        try {
            val futures = distinct.map { code ->
                pool.submit(Callable {
                    val market = store.quote(code)?.market ?: StockMarket.LISTED
                    if (market != StockMarket.LISTED) return@Callable "skip"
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
                if (skipped > 0) "（$skipped 檔上櫃暫不支援）" else "。"
        } finally {
            pool.shutdownNow()
        }
    }

    /** 下載美股日線（Yahoo Finance chart API，1 年）。回傳一句狀態訊息。 */
    private fun downloadUsBars(): String {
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

    private fun holdings() {
        heading("我的持有總覽")
        body.addView(label("目標價為自行設定的研究紀錄，非投資建議。", 13, muted))
        action("更新收盤行情") { refreshHoldingQuotes(force = true) }
        action("下載個股週預測日線") {
            runTask("正在下載持股日線…") {
                downloadStockBars(store.holdings().map { it.code })
            }
        }
        action("記錄買進／賣出") { recordStockTrade() }
        action("股息入帳紀錄") { open(Page.DIVIDENDS) }
        val dividendTotals = DividendSummary.summarize(store.dividends())
        if (dividendTotals.totalCount > 0) dividendSummaryCard(dividendTotals)
        val positions = store.holdings()
        val targets = store.targetPrices()
        if (positions.isEmpty()) card("尚無持股") {
            addView(label("記錄買進交易後，持股會出現在這裡。", 15, muted))
        }
        for (account in accounts) {
            val holdings = positions.filter { it.account == account }
            if (holdings.isEmpty()) continue
            val rows = holdings.map { it to store.quote(it.code) }
            val priced = rows.filter { it.second != null }
            val marketValue = priced.sumOf { (holding, quote) -> holding.shares * requireNotNull(quote).close }
            val gain = priced.sumOf { (holding, quote) ->
                holding.shares * requireNotNull(quote).close - holding.totalCost
            }
            val coverage = "已取得行情 ${priced.size}/${holdings.size} 檔"
            card("$account · ${holdings.size} 檔") {
                metricRow(this, metric("總市值", if (priced.isNotEmpty()) fmt(marketValue) else null, coverage),
                    metric("未實現損益", if (priced.isNotEmpty()) signedWhole(gain) else null, null, trendColor(gain)))
                val totalCost = holdings.sumOf { it.totalCost }
                addView(label("總成本（含買進手續費） ${fmt(totalCost)}", 16, primaryText, true))
                val dates = priced.mapNotNull { it.second?.date }.distinct().sorted()
                if (dates.isNotEmpty()) {
                    val caption = if (dates.size == 1) "收盤日期 ${dates.first()}"
                        else "跨日估值 ${dates.first()} 至 ${dates.last()}"
                    addView(label(caption, 14, muted))
                }
                rows.forEach { (holding, quote) ->
                    val position = "${fmt(holding.shares)} 股 · 均價 ${fmt(holding.averageCost)}"
                    val detail = if (quote == null) position else {
                        val stockGain = holding.shares * quote.close - holding.totalCost
                        "$position\n${quote.date} · 損益 ${signedWhole(stockGain)}"
                    }
                    val weekly = weeklyCallText(holding.code)
                    val fullDetail = listOfNotNull(detail, weekly, targetPriceLine(holding.code, quote?.close, targets))
                        .joinToString("\n")
                    stockRow(this, WatchSymbol(holding.code, holding.name), quote?.let { fmt(it.close) } ?: "—",
                        quote?.changePct?.let(::pct), trendColor(quote?.changePct),
                        fullDetail,
                        trailing = rowButtons(
                            control("編輯") { editHolding(holding) },
                            control("目標價") { editTargetPrice(WatchSymbol(holding.code, holding.name), quote?.close) },
                        ),
                    )
                }
            }
        }
        val trades = store.recentStockTrades()
        if (trades.isNotEmpty()) card("我的交易紀錄") {
            trades.forEach { (trade, gain) ->
                val side = if (trade.buy) "買進" else "賣出"
                val paid = if (trade.buy) "應付" else "淨收入"
                addView(label("${trade.day} · ${trade.account} · $side ${trade.code} · ${fmt(trade.shares)} 股 @ ${fmt(trade.price)}", 15, primaryText))
                val realized = gain?.let { " · 已實現損益 ${signed(it)}" }.orEmpty()
                addView(label("手續費 ${fmt(trade.feeCents / 100.0)} · $paid ${fmt(trade.settlement)}$realized", 14, muted))
            }
        }
    }

    private fun recordStockTrade() {
        val fields = column().apply { setPadding(dp(20), 0, dp(20), 0) }
        val account = chooser(accounts)
        val side = chooser(listOf("買進", "賣出"))
        val code = field("代號", "")
        val shares = field("股數", "", InputType.TYPE_CLASS_NUMBER)
        val decimal = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
        val price = field("成交價格（元）", "", decimal)
        val date = field("成交日期 YYYY-MM-DD", taipeiNow().toLocalDate().toString())
        val fee = field("手續費（元，留白為 0）", "", decimal)
        val tradeError = label("", 14, muted)
        listOf(account, side, code, shares, price, date, fee, tradeError).forEach { fields.addView(it) }
        val scroll = ScrollView(this).apply { addView(fields) }
        val dialog = AlertDialog.Builder(this).setTitle("記錄股票交易").setView(scroll)
            .setNegativeButton("取消", null).setPositiveButton("記錄", null).show()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val ticker = code.text.toString().trim().uppercase(Locale.ROOT)
            val count = shares.text.toString().toLongOrNull()
            val unit = price.text.toString().toDoubleOrNull()
            val day = runCatching { LocalDate.parse(date.text.toString().trim()) }.getOrNull()
            val inputFee = fee.text.toString().trim()
            val cents = if (inputFee.isEmpty()) 0L else runCatching {
                inputFee.toBigDecimal().movePointRight(2).longValueExact()
            }.getOrNull()
            when {
                !ticker.matches(Regex("[0-9][0-9A-Z]{3,9}")) -> code.error = "請輸入台股代號"
                count == null || count !in 1..100_000_000 -> shares.error = "請輸入有效股數"
                unit == null || !(unit > 0 && unit <= 1_000_000) -> price.error = "請輸入有效成交價"
                day == null -> date.error = "請輸入有效日期"
                cents == null || cents !in 0..1_000_000_000_000L -> fee.error = "請輸入有效金額，最多兩位小數"
                else -> {
                    val trade = StockTrade(account.selectedItem.toString(), ticker,
                        store.quote(ticker)?.name ?: ticker, side.selectedItemPosition == 0,
                        count, unit, day, cents)
                    val result = runCatching { store.recordStockTrade(trade) }
                    if (result.isFailure) tradeError.text = result.exceptionOrNull()?.message ?: "交易未儲存"
                    else {
                        dialog.dismiss()
                        open(Page.HOLDINGS)
                    }
                }
            }
        }
    }

    private fun watchlist() {
        heading("觀察名單")
        body.addView(label("目標價為自行設定的研究紀錄，非投資建議。", 13, muted))
        action("搜尋並新增觀察股") { searchStock(addToWatch = true) }
        action("下載個股週預測日線") {
            runTask("正在下載觀察股日線…") {
                downloadStockBars(store.watchlist().map { it.code })
            }
        }
        action("下載美股週預測日線") {
            runTask("正在下載美股日線…") {
                downloadUsBars()
            }
        }
        val watched = store.watchlist()
        val targets = store.targetPrices()
        if (watched.isEmpty()) {
            card("尚無觀察股") { addView(label("下載行情後，可用上市及上櫃股票代號或名稱搜尋。", 15, muted)) }
        } else {
            card("觀察股 · ${watched.size} 檔") {
                watched.forEach { symbol ->
                    val quote = store.quote(symbol.code)
                    val weekly = weeklyCallText(symbol.code)
                    val detail = quote?.let { "${it.market.label} · ${it.date}" }
                    val fullDetail = listOfNotNull(detail, weekly, targetPriceLine(symbol.code, quote?.close, targets))
                        .joinToString("\n")
                    stockRow(this, symbol, quote?.let { fmt(it.close) } ?: "—", quote?.changePct?.let(::pct),
                        trendColor(quote?.changePct), fullDetail,
                        trailing = control("目標價") { editTargetPrice(symbol, quote?.close) })
                }
            }
        }
        card("美股觀察 · ${StockHistory.US_WATCH.size} 檔") {
            addView(label("美股報價與週預測來自 Yahoo Finance（美元計價）。", 13, muted))
            StockHistory.US_WATCH.forEach { (symbol, name) ->
                val bars = store.stockBars(symbol)
                val last = bars.lastOrNull()
                val prev = bars.getOrNull(bars.size - 2)
                val changePct = if (last != null && prev != null && prev.close > 0)
                    (last.close / prev.close - 1) * 100 else null
                val weekly = weeklyCallText(symbol)
                val detail = when {
                    last == null -> "尚未下載日線，請先下載美股週預測日線"
                    weekly == null -> "${last.date} · 美元"
                    else -> "${last.date} · 美元\n$weekly"
                }
                stockRow(this, WatchSymbol(symbol, name), last?.let { fmt(it.close) } ?: "—",
                    changePct?.let(::pct), trendColor(changePct),
                    "$detail\n${targetPriceLine(symbol, last?.close, targets)}",
                    trailing = control("目標價") { editTargetPrice(WatchSymbol(symbol, name), last?.close) })
            }
        }
    }

    private fun focus() {
        val symbol = focused
        heading("個股專注")
        if (symbol == null) {
            action("搜尋股票") { searchStock() }
            return
        }
        val quote = store.quote(symbol.code)
        card("${symbol.code}  ${symbol.name}") {
            addView(label(quote?.let { fmt(it.close) } ?: "尚無行情", 32, primaryText, true))
            if (quote != null) {
                addView(label("${quote.market.label} · ${quote.date} 收盤", 14, muted))
                quote.changePct?.let { addView(label(pct(it), 19, trendColor(it), true)) }
            }
        }
        val watching = store.watchlist().any { it.code == symbol.code }
        action(if (watching) "從觀察名單移除" else "加入觀察名單") {
            if (watching) store.removeWatch(symbol.code) else store.addWatch(symbol)
            render()
        }
        val positions = store.holdings().filter { it.code == symbol.code }
        if (positions.isNotEmpty()) card("我的持股") {
            positions.forEach {
                addView(label("${it.account} · ${fmt(it.shares)} 股 · 均價 ${fmt(it.averageCost)}", 15))
            }
        }
        val enhance = FocusEnhance.prepare(store, symbol.code)
        val colors = FocusEnhance.Colors(primaryText, muted, upColor, downColor, accent)
        if (enhance.bars.isEmpty()) {
            card("專注頁強化・日線") {
                addView(label("尚未下載此檔日線，週預測、走勢與技術指標需要日線才能計算。", 15, muted))
            }
            action("下載此檔日線") {
                runTask("正在下載 ${symbol.code} 日線…") {
                    val us = StockHistory.US_WATCH.any { it.first == symbol.code }
                    if (us) {
                        val stored = StockHistory.loadUs(store, symbol.code)
                        if (stored > 0) "已下載 ${symbol.code} 日線 $stored 筆。" else "下載失敗，請稍後再試。"
                    } else downloadStockBars(listOf(symbol.code))
                }
            }
        } else {
            FocusEnhance.weeklyView(this, enhance, colors)?.let { card("方法六・下週預測") { addView(it) } }
            if (enhance.weekly == null) card("方法六・下週預測") {
                addView(label("日線僅 ${enhance.bars.size} 筆，至少需要 130 個交易日才能算下週預測。", 15, muted))
            }
            FocusEnhance.historyView(this, enhance, colors)?.let { card("近 60 日走勢") { addView(it) } }
            FocusEnhance.indicatorsView(this, enhance, colors)?.let { card("技術指標") { addView(it) } }
            if (enhance.bars.size < 130) action("下載更多日線（補滿 130 個交易日）") {
                runTask("正在下載 ${symbol.code} 日線…") {
                    val us = StockHistory.US_WATCH.any { it.first == symbol.code }
                    if (us) {
                        val stored = StockHistory.loadUs(store, symbol.code)
                        if (stored > 0) "已下載 ${symbol.code} 日線 $stored 筆。" else "下載失敗，請稍後再試。"
                    } else downloadStockBars(listOf(symbol.code))
                }
            }
        }
    }

    private fun ranking() {
        val latest = store.latestQuotes(rankMarket)
        val sorted = latest.mapNotNull { quote ->
            quote.changePct?.let { quote to it }
        }.filter { (_, change) -> if (rankLosers) change < 0.0 else change > 0.0 }
        val entries = if (rankLosers) sorted.sortedBy { it.second } else sorted.sortedByDescending { it.second }
        if (BoardsEnhance.rankTab == 0) heading("漲跌排行", latest.firstOrNull()?.date?.let { "$it · ${rankMarket.label}收盤" })
        BoardsEnhance.renderRankTabs(boardsUi)
        if (BoardsEnhance.rankTab != 0) {
            BoardsEnhance.renderRankTab(boardsUi)
            return
        }
        toggle(StockMarket.LISTED.label, StockMarket.OTC.label, rankMarket == StockMarket.LISTED) {
            rankMarket = if (it) StockMarket.LISTED else StockMarket.OTC
            render()
        }
        val picker = LinearLayout(this)
        picker.addView(control("漲幅榜", !rankLosers) { rankLosers = false; render() },
            LinearLayout.LayoutParams(0, -2, 1f))
        picker.addView(control("跌幅榜", rankLosers) { rankLosers = true; render() },
            LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = dp(8) })
        body.addView(picker, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(10) })
        card(if (rankLosers) "跌幅前 20" else "漲幅前 20") {
            if (entries.isEmpty()) addView(label("目前沒有符合條件的收盤行情。", 15, muted))
            entries.take(20).forEach { (quote, change) ->
                stockRow(this, WatchSymbol(quote.code, quote.name), fmt(quote.close), pct(change), trendColor(change))
            }
        }
    }

    private fun sectors() {
        val sectors = store.latestSectors()
        heading("板塊", sectors.firstOrNull()?.let { "${it.date} · 證交所類股收盤" })
        if (sectors.isEmpty()) {
            card("尚無類股行情") { addView(label("更新行情後可離線查看。", 15, muted)) }
            action("更新行情") { refresh() }
            return
        }
        BoardsEnhance.renderSectorRotation(boardsUi)
        BoardsEnhance.renderMoneyFlow(boardsUi)
    }

    private fun calendar() {
        heading("行事曆", "證交所與櫃買中心除權息預告")
        toggle("全部", "持股與觀察", !calendarPersonal) {
            calendarPersonal = !it
            calendarLimit = 30
            render()
        }
        val today = taipeiToday()
        val personal = (store.holdings().map { it.code } + store.watchlist().map { it.code }).toSet()
        val events = store.calendarEvents().filter { !calendarPersonal || it.code in personal }
        if (events.isEmpty()) {
            card("尚無符合的除權息預告") { addView(label("可以更新行情或切換篩選範圍。", 15, muted)) }
            action("更新行情") { refresh() }
            return
        }
        val ordered = events.filter { it.date >= today } + events.filter { it.date < today }.asReversed()
        for ((day, rows) in ordered.take(calendarLimit).groupBy { it.date }) {
            card(day.toString()) {
                rows.forEach { event ->
                    val cash = event.cash?.takeIf { it > 0 }?.let { " · 每股 ${fmtFine(it)} 元" }.orEmpty()
                    stockRow(this, WatchSymbol(event.code, event.name), event.kind, null, muted,
                        event.market.label + cash)
                }
            }
        }
        if (calendarLimit < ordered.size) action("顯示更多日期") { calendarLimit += 30; render() }
        BoardsEnhance.renderCalendarExtra(boardsUi)
    }

    private fun scores() {
        heading("成績")
        val choices = listOf(ForecastMethod.GP.title, "方法二・口訣歷史驗收",
            ForecastMethod.TECH.title, ForecastMethod.ARIMA.title, ForecastMethod.LSTM.title,
            "方法六・週期望值", ForecastMethod.HHT.title)
        val selector = chooser(choices).apply { setSelection(scoreMethod) }
        body.addView(selector, LinearLayout.LayoutParams(-1, dp(54)))
        selector.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onNothingSelected(parent: AdapterView<*>?) = Unit
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                if (!busy && position != scoreMethod) {
                    scoreMethod = position
                    render()
                }
            }
        }
        autoOptimizationSection()
        if (scoreMethod == 1) {
            mantraScores()
            return
        }
        val selected = when (scoreMethod) {
            0 -> ForecastMethod.GP
            2 -> ForecastMethod.TECH
            3 -> ForecastMethod.ARIMA
            4 -> ForecastMethod.LSTM
            6 -> ForecastMethod.HHT
            else -> null
        }
        if (selected != null) {
            lockedScores(selected)
            return
        }
        val weeklyParams = store.methodParams()[MethodParams.MethodKey.WEEKLY]
            ?: MethodParams.defaults(MethodParams.MethodKey.WEEKLY)
        val summary = WeeklyExpectation.summarize(store.bars(),
            (weeklyParams["windowA"] ?: 60.0).toInt(), (weeklyParams["windowB"] ?: 120.0).toInt(),
            weeklyParams["flatBand"] ?: 0.3)
        action("下載成績所需日線") {
            runTask("正在下載 14 個月的加權指數日線…") {
                val month = YearMonth.from(taipeiToday())
                MarketSync.loadIndex(store, month.minusMonths(13), month)
                "加權指數日線已更新。"
            }
        }
        card("方法六・週期望值預測") {
            addView(label("本機試算與歷史回測 · 持平帶 ±0.3%", 14, muted))
            if (summary == null) addView(label("至少需要 130 個交易日的本機日線。", 15, primaryText))
            else addView(label("基準收盤 ${summary.asOf} · 目標週 ${summary.targetFriday}", 14, muted))
        }
        summary?.scores?.forEach { score ->
            val expected = score.expectedPct
            card("${score.sessions} 個交易日") {
                metricRow(this, metric("預期週漲跌", expected?.let(::pct),
                    expected?.let { WeeklyExpectation.call(it).label }, trendColor(expected)),
                    metric("三向命中率", score.correctRate?.let { "${fmt(it)}%" }, "${score.weeksTested} 週回測"))
                if (score.observations > 0) addView(label("期望值取最近 ${score.observations} 筆週變動", 13, muted))
                fun rate(value: Double?) = value?.let { "${fmt(it)}%" } ?: "—"
                addView(label("方向命中 ${rate(score.directionRate)} · 固定看漲 ${rate(score.alwaysUpRate)} · 沿用前週 ${rate(score.previousWeekRate)}", 13, muted))
            }
        }
        stockWeeklyScoresSection()
        methodParamsPanel(MethodParams.MethodKey.WEEKLY)
    }

    private fun mantraScores() {
        val bars = store.bars()
        val complete = bars.count { it.high != null && it.low != null }
        card("方法二・口訣歷史驗收") {
            addView(label("用日線開高低收重播 8 則口訣 · 完整日線 $complete 筆", 14, muted))
            addView(label("以開盤和當日高低近似盤中觀察，持平帶 ±0.3%。", 13, muted))
        }
        action("下載口訣回測日線") {
            runTask("正在下載加權指數日線…") {
                val month = YearMonth.from(taipeiToday())
                MarketSync.loadIndex(store, month.minusMonths(13), month, requireExtremes = true)
                "口訣回測日線已更新。"
            }
        }
        val mantraParams = store.methodParams()[MethodParams.MethodKey.MANTRA]
            ?: MethodParams.defaults(MethodParams.MethodKey.MANTRA)
        MantraReplay.calculate(bars, mantraParams["bigMove"] ?: 1.0, mantraParams["flatBand"] ?: 0.3).forEachIndexed { index, entry ->
            card("${(index + 1).toString().padStart(2, '0')} · ${entry.rule}") {
                val hitRate = entry.hitRate?.let { "${fmt(it)}%" } ?: "—"
                addView(label("命中率 $hitRate · 對 ${entry.right} · 錯 ${entry.wrong} · 未明確 ${entry.unclear}", 15))
            }
        }
        methodParamsPanel(MethodParams.MethodKey.MANTRA)
    }

    private fun lockedScores(method: ForecastMethod) {
        val records = store.forecasts().filter { it.method == method }
        card(method.title) {
            addView(label("台北時間 21:30 初估 · 07:30 定案", 15, muted))
            addView(label("Android 排程可能延後。若超過鎖定時段，該次保持空白。", 13, muted))
            val graded = records.filter { it.grade != null }
            if (graded.isNotEmpty()) {
                addView(label("已驗收 ${graded.size} 筆 · 方向對 ${graded.count { it.grade == "方向對" }} 筆",
                    15, primaryText, true))
            }
        }
        if (method == ForecastMethod.LSTM) {
            val configured = runCatching { ForecastAi.credentials(this).read() }.getOrNull()
            card("自訂 AI 推論端點") {
                addView(label(if (configured == null) "設定後才會執行方法五。" else "已設定模型 ${configured.username}", 15, muted))
                addView(label("只送出公開指數與籌碼資料。", 13, muted))
                addView(control("設定 AI 端點") { editForecastAi(configured) })
                if (configured != null) addView(control("移除 AI 設定") {
                    confirm("移除 AI 端點？", "方法五將停止發送新推論請求。") {
                        runTask("正在移除…") {
                            ForecastAi.credentials(applicationContext).forget()
                            "已移除手機上的 AI 端點與金鑰。"
                        }
                    }
                })
            }
        }
        val methodKey = when (method) {
            ForecastMethod.GP -> MethodParams.MethodKey.GP
            ForecastMethod.TECH -> MethodParams.MethodKey.TECH
            ForecastMethod.ARIMA -> MethodParams.MethodKey.ARIMA
            ForecastMethod.LSTM -> MethodParams.MethodKey.LSTM
            ForecastMethod.HHT -> MethodParams.MethodKey.HHT
        }
        methodParamsPanel(methodKey)
        action("檢查本機鎖定") {
            runTask("正在檢查交易日和公開訊號…") { ForecastRuns.run(applicationContext) }
        }
        records.take(20).forEach { record ->
            card("${record.target} · ${record.stage.title}") {
                val thresholds = store.methodParams()[methodKey]
                val call = ForecastEngine.call(record.probability,
                    thresholds?.get("upThreshold") ?: 55.0, thresholds?.get("downThreshold") ?: 45.0)
                addView(label("${call.label} · 上漲機率 ${fmt(record.probability)}%", 19,
                    trendColor(if (call == MarketCall.FLAT) 0.0 else record.probability - 50), true))
                addView(label("基準日 ${record.asOf} · ${record.recordedAt.toLocalTime().toString().take(5)} 寫入", 13, muted))
                if (record.actual != null) {
                    addView(label("實際 ${pct(record.actual)} · ${record.grade}", 14, muted))
                }
                val details = label(record.details, 13, muted).apply { visibility = View.GONE }
                addView(control("訊號明細") { details.visibility = if (details.visibility == View.VISIBLE) View.GONE else View.VISIBLE })
                addView(details)
            }
        }
    }

    private fun editForecastAi(configured: SyncLogin?) {
        val panel = column().apply { setPadding(dp(18), 0, dp(18), 0) }
        val address = field("https://伺服器/v1/chat/completions", configured?.address.orEmpty(),
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI)
        val model = field("模型名稱", configured?.username.orEmpty())
        val token = field("API 金鑰（選填）", "", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
            .apply { importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO; isSaveEnabled = false }
        listOf(address, model, token).forEach { panel.addView(it) }
        panel.addView(label("儲存後，方法五會在本機鎖定時段向此端點傳送公開市場資料。", 14, muted))
        val dialog = AlertDialog.Builder(this).setTitle("方法五 AI 端點").setView(panel)
            .setNegativeButton("取消", null).setPositiveButton("儲存並啟用", null).show()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val entered = address.text.toString().trim()
            val secret = token.text.toString().ifEmpty {
                configured?.takeIf { it.address == entered }?.password.orEmpty()
            }
            val result = runCatching { ForecastAi.validate(entered, model.text.toString(), secret) }
            val config = result.getOrElse { address.error = it.message ?: "格式不正確"; return@setOnClickListener }
            dialog.dismiss()
            runTask("正在儲存…") {
                ForecastAi.credentials(applicationContext).save(config)
                "已在手機加密儲存方法五設定。"
            }
        }
    }

    private fun toggle(first: String, second: String, isFirst: Boolean, select: (Boolean) -> Unit) {
        val picker = LinearLayout(this)
        picker.addView(control(first, isFirst) { select(true) }, LinearLayout.LayoutParams(0, -2, 1f))
        picker.addView(control(second, !isFirst) { select(false) },
            LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = dp(8) })
        body.addView(picker, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(10) })
    }

    private fun searchStock(addToWatch: Boolean = false) {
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

    private fun openFocus(symbol: WatchSymbol) {
        focused = symbol
        open(Page.FOCUS)
    }

    private fun stockRow(
        parent: LinearLayout, symbol: WatchSymbol, value: String, change: String?,
        changeColor: Int, detail: String? = null, trailing: View? = null,
    ) {
        parent.addView(View(this).apply { setBackgroundColor(borderColor) }, LinearLayout.LayoutParams(-1, dp(1)))
        val outer = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        val row = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(3), dp(10), dp(4), dp(10))
            minimumHeight = dp(56)
            setOnClickListener { if (!busy) openFocus(symbol) }
        }
        val name = column()
        name.addView(label("${symbol.code}  ${symbol.name}", 15, primaryText, true))
        if (detail != null) name.addView(label(detail, 12, muted))
        row.addView(name, LinearLayout.LayoutParams(0, -2, 1f))
        val prices = column().apply { gravity = Gravity.END }
        prices.addView(label(value, 16, primaryText, true))
        if (change != null) prices.addView(label(change, 13, changeColor))
        row.addView(prices)
        outer.addView(row, LinearLayout.LayoutParams(0, -2, 1f))
        if (trailing != null) outer.addView(trailing)
        parent.addView(outer, LinearLayout.LayoutParams(-1, -2))
    }

    private fun editHolding(existing: Holding) {
        val fields = column().apply { setPadding(dp(20), 0, dp(20), 0) }
        val name = field("名稱", existing.name)
        val shares = field("股數", existing.shares.toString(), InputType.TYPE_CLASS_NUMBER)
        val cost = field("平均成本", existing.averageCost.toString(), InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL)
        listOf(name, shares, cost).forEach { fields.addView(it) }
        val dialog = AlertDialog.Builder(this).setTitle("編輯持股")
            .setMessage("${existing.account} · ${existing.code}")
            .setView(fields).setNegativeButton("取消", null).setPositiveButton("儲存", null)
            .setNeutralButton("刪除") { _, _ ->
                confirm("刪除 ${existing.code}？", "下一次同步會將這個帳戶的該項部位歸零。") { store.deleteHolding(existing); render() }
            }.show()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val count = shares.text.toString().toLongOrNull()
            val average = cost.text.toString().toDoubleOrNull()
            when {
                count == null || count !in 1L..10_000_000_000L -> shares.error = "請輸入有效股數"
                average == null || average !in 0.0..1e12 -> cost.error = "請輸入有效成本"
                else -> {
                    val title = name.text.toString().trim().ifEmpty { store.quote(existing.code)?.name ?: existing.code }
                    val retained = Math.round(existing.buyFeeCents * minOf(1.0, count.toDouble() / existing.shares))
                    store.putHolding(existing.copy(name = title.take(80), shares = count, averageCost = average, buyFeeCents = retained))
                    dialog.dismiss()
                    render()
                }
            }
        }
    }

    /** 目標價顯示行：未設定顯示「未設定」；有現價時一併顯示與現價的差距百分比。 */
    private fun targetPriceLine(code: String, close: Double?, targets: Map<String, MarketStore.TargetPrice>): String {
        val target = targets[code] ?: return "目標價 未設定"
        val gap = if (close != null && close > 0) "（${pct((target.price / close - 1) * 100)}）" else ""
        val note = target.note.trim().takeIf { it.isNotEmpty() }?.let { "・$it" }.orEmpty()
        return "目標價 ${fmt(target.price)}$gap$note"
    }

    /** 設定／清除一檔目標價：數字必填且須為正數，備註／理由可選填一句。 */
    private fun editTargetPrice(symbol: WatchSymbol, close: Double?) {
        val existing = store.targetPrice(symbol.code)
        val fields = column().apply { setPadding(dp(20), 0, dp(20), 0) }
        val decimal = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
        val price = field("目標價（元）", existing?.price?.toString().orEmpty(), decimal)
        val note = field("備註／理由（可選）", existing?.note.orEmpty())
        val hint = label("設定後會即時顯示目前價位與目標的差距。", 13, muted)
        listOf(price, note, hint).forEach { fields.addView(it) }
        val builder = AlertDialog.Builder(this).setTitle("設定目標價")
            .setMessage("${symbol.code}  ${symbol.name}${close?.let { " · 現價 ${fmt(it)}" }.orEmpty()}\n目標價為自行設定的研究紀錄，非投資建議。")
            .setView(fields).setNegativeButton("取消", null).setPositiveButton("儲存", null)
        if (existing != null) {
            builder.setNeutralButton("清除") { _, _ ->
                confirm("清除 ${symbol.code} 的目標價？", "之後會顯示為「未設定」。") {
                    store.clearTargetPrice(symbol.code); render()
                }
            }
        }
        val dialog = builder.show()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val value = price.text.toString().toDoubleOrNull()
            when {
                value == null || value <= 0 || value > 1_000_000 -> price.error = "請輸入有效目標價（大於 0）"
                else -> {
                    store.saveTargetPrice(MarketStore.TargetPrice(symbol.code, value, note.text.toString().trim().take(200)))
                    dialog.dismiss()
                    render()
                }
            }
        }
    }

    /** 一列放兩個並排按鈕（例如持股列的「編輯」「目標價」）。 */
    private fun rowButtons(vararg buttons: View) = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        buttons.forEach { addView(it, LinearLayout.LayoutParams(-2, -2).apply { marginStart = dp(6) }) }
    }

    /** 股息合計卡（DividendSummary.kt）：已入帳／待入帳合計與各帳戶小計。 */
    private fun dividendSummaryCard(totals: DividendTotals) {
        card("股息合計") {
            metricRow(this, metric("已入帳實收", fmt(totals.paidNet), "${totals.paidCount} 筆"),
                metric("待入帳", fmt(totals.pendingNet), "${totals.pendingCount} 筆"))
            totals.byAccount.forEach { subtotal ->
                addView(label("${subtotal.account} · 實收 ${fmt(subtotal.paidNet)}（${subtotal.paidCount} 筆）", 14))
            }
        }
    }

    private fun dividends() {
        heading("股息入帳紀錄")
        action("返回持股") { open(Page.HOLDINGS) }
        action("新增股息") { addDividend() }
        val rows = store.dividends()
        if (rows.isNotEmpty()) {
            dividendSummaryCard(DividendSummary.summarize(rows))
            val years = DividendSummary.byYear(rows)
            if (years.isNotEmpty()) card("年度彙總") {
                years.forEach { year ->
                    addView(label("${year.year} 年 · 實收 ${fmt(year.paidNet)}（${year.paidCount} 筆）" +
                        (if (year.pendingCount > 0) " · 待入帳 ${fmt(year.pendingNet)}（${year.pendingCount} 筆）" else ""), 15))
                }
            }
            val symbols = DividendSummary.bySymbol(rows)
            if (symbols.isNotEmpty()) card("依股票彙總") {
                symbols.forEach { symbol ->
                    addView(label("${symbol.symbol} ${symbol.name} · 累計實收 ${fmt(symbol.paidNet)}（${symbol.paidCount} 筆）", 15))
                }
            }
        }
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
        dailyReport()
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

    /** 結構化日報摘要（DailyReport.kt，本機資料版；AI 日報生成無法移植，手機本機沒有 LLM）。 */
    private fun dailyReport() {
        val data = DailyReport.build(store)
        card("結構化日報摘要") {
            addView(label("產生時間 ${data.generatedAt.toLocalDate()} ${data.generatedAt.toLocalTime().toString().take(5)} · 本機資料彙整", 14, muted))
        }
        val market = data.market
        if (market == null) {
            card("當日大盤") { addView(label("尚無加權指數日線。", 15, muted)) }
        } else {
            card("當日大盤 · ${market.date}") {
                metricRow(this, metric("收盤", fmt(market.close),
                    market.changePct?.let { "較前一日 ${pct(it)}" } ?: "—", trendColor(market.changePct ?: 0.0)),
                    metric("成交值", market.turnoverBillions?.let { "${fmt(it)} 億元" },
                        market.turnoverDate?.let { "成交值基準日 $it" }))
                addView(label("開盤 ${fmt(market.open)}" +
                    (market.high?.let { " · 最高 ${fmt(it)}" } ?: "") +
                    (market.low?.let { " · 最低 ${fmt(it)}" } ?: ""), 15))
                if (market.rising != null || market.falling != null) {
                    addView(label("上漲 ${market.rising ?: "—"} 家 · 下跌 ${market.falling ?: "—"} 家 · 平盤 ${market.unchanged ?: "—"} 家" +
                        (market.breadthDate?.let { "（$it）" } ?: ""), 14, muted))
                }
            }
        }
        card("次日預測彙整") {
            addView(label("已鎖定者顯示鎖定方向；未鎖定者為本機試算（方法五無本機試算）。", 14, muted))
        }
        data.forecasts.forEach { row ->
            card(row.method) {
                addView(label("${row.call ?: "—"}" +
                    (row.probability?.let { " · 上漲機率 ${fmt(it)}%" } ?: "") +
                    " · ${row.source}", 17, primaryText, true))
                row.target?.let { addView(label("目標日 $it", 14, muted)) }
                row.lastGrade?.let { addView(label("最近驗收：$it", 14, muted)) }
                row.details?.let { addView(label(it, 13, muted)) }
            }
        }
        if (data.weekly.isNotEmpty()) {
            card("方法六・下週預測") {
                addView(label("目標週五 ${data.weeklyTargetFriday ?: "—"}", 14, muted))
                data.weekly.forEach { row ->
                    addView(label("${row.window} 個交易日 · 預期 ${row.expectedPct?.let { pct(it) } ?: "—"} · ${row.call ?: "—"} · ${row.observations} 筆週變動", 15))
                }
            }
        }
        val holdings = data.holdings
        if (holdings == null) {
            card("持股摘要") { addView(label("尚無持股。", 15, muted)) }
        } else {
            card("持股摘要") {
                metricRow(this, metric("市值", holdings.marketValue?.let { fmt(it) },
                    "${holdings.totalCount} 檔 · ${holdings.pricedCount} 檔有行情"),
                    metric("未實現損益", holdings.unrealizedGain?.let { fmt(it) },
                        holdings.dayChange?.let { "今日變化 ${fmt(it)}" }, trendColor(holdings.unrealizedGain ?: 0.0)))
            }
        }
        if (data.watchlistEmpty) {
            card("觀察名單漲跌榜") { addView(label("觀察名單尚無股票。", 15, muted)) }
        } else {
            if (data.gainers.isNotEmpty()) card("觀察名單・漲幅前三") {
                data.gainers.forEach { mover ->
                    addView(label("${mover.code} ${mover.name} · ${fmt(mover.close)} · ${pct(mover.changePct)}", 15))
                }
            }
            if (data.losers.isNotEmpty()) card("觀察名單・跌幅前三") {
                data.losers.forEach { mover ->
                    addView(label("${mover.code} ${mover.name} · ${fmt(mover.close)} · ${pct(mover.changePct)}", 15))
                }
            }
        }
        if (data.events.isNotEmpty()) card("近期行事曆") {
            data.events.forEach { event ->
                addView(label("${event.date} · ${event.code} ${event.name} · ${event.kind}" +
                    (event.cash?.let { " · ${fmt(it)} 元" } ?: ""), 15))
            }
        }
    }

    private fun backtests() {
        val last = store.bars().lastOrNull()?.date ?: taipeiToday()
        val from = field("起日 YYYY-MM-DD", last.minusMonths(3).toString())
        val to = field("迄日 YYYY-MM-DD", last.toString())
        // 多策略回測（BacktestMulti.kt）：個股回測、六策略比較、網格搜尋、walk-forward、季節性。
        // 起日／迄日與下方「加權指數回測」卡共用，預設近 3 個月。
        fun multiRange(): Pair<LocalDate, LocalDate>? {
            val begin = runCatching { LocalDate.parse(from.text.toString()) }.getOrNull()
            val end = runCatching { LocalDate.parse(to.text.toString()) }.getOrNull()
            return if (begin == null || end == null || begin > end) null else begin to end
        }
        val multiTargets = BacktestMulti.targetsFor(store)
        val multiTarget = multiTargets.firstOrNull { it.code == multiTargetCode } ?: multiTargets.firstOrNull()
        val gridStrategy = chooser(listOf("雙均線", "布林帶"))
        val singleStrategy = chooser(BacktestMulti.BtStrategy.entries.map { it.label })
        card("多策略回測") {
            if (multiTarget != null) {
                val targetChooser = chooser(multiTargets.map { "${it.code} ${it.name}" }).apply {
                    val initial = multiTargets.indexOf(multiTarget)
                    setSelection(initial)
                    onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
                        override fun onNothingSelected(parent: AdapterView<*>?) = Unit
                        override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                            if (!busy && position != initial) {
                                multiTargetCode = multiTargets[position].code
                                multiCompare = emptyList(); multiCompareLabel = null
                                multiCompareHeading = "六策略比較"
                                multiGrid = null; multiWf = null; multiSeason = null; multiExpanded = null
                                render()
                            }
                        }
                    }
                }
                addView(targetChooser)
            }
            addView(label("單一策略、六策略比較、網格搜尋與 walk-forward 共用起日／迄日；訊號以收盤價計算、次日開盤執行。", 14, muted))
            addView(label("上櫃債券 ETF 無 TWSE 日線，無法回測；個股日線僅近 7 個月，方法六建議改用加權指數。", 14, muted))
            addView(label("網格／Walk-Forward 策略", 14, muted)); addView(gridStrategy)
            addView(label("單一策略", 14, muted)); addView(singleStrategy)
        }
        action("下載此標的日線") {
            val target = multiTarget
            if (target == null) {
                showStatus("沒有可回測的標的。")
                return@action
            }
            val range = multiRange()
            if (range == null) {
                showStatus("請輸入有效的起日與迄日。")
                return@action
            }
            runTask("正在下載 ${target.code} 日線…") {
                BacktestMulti.downloadTarget(store, target, range.first, range.second)
            }
        }
        action("六策略比較") {
            val target = multiTarget
            val range = multiRange()
            if (target == null || range == null) {
                showStatus("請輸入有效的起日與迄日。")
                return@action
            }
            runTask("正在比較六種策略…") {
                val outcomes = BacktestMulti.compareForTarget(store, target, range.first, range.second)
                multiCompare = outcomes
                multiCompareHeading = "六策略比較"
                multiCompareLabel = "${target.code} ${target.name} · ${range.first}～${range.second}"
                multiGrid = null; multiWf = null; multiSeason = null; multiExpanded = null
                val ok = outcomes.count { it.result != null }
                if (ok > 0) {
                    // 寫入歷史紀錄失敗不影響當次結果顯示。
                    runCatching {
                        store.saveBacktestMultiRun(
                            BacktestMulti.recordForCompare(target.code, target.name, range.first, range.second, outcomes),
                        )
                    }
                    "已比較六種策略（${target.code}，$ok 種有結果），已存入歷史紀錄。"
                } else {
                    "已比較六種策略（${target.code}，$ok 種有結果）。"
                }
            }
        }
        action("執行單一策略回測") {
            val target = multiTarget
            val range = multiRange()
            if (target == null || range == null) {
                showStatus("請輸入有效的起日與迄日。")
                return@action
            }
            val strategy = BacktestMulti.BtStrategy.entries[singleStrategy.selectedItemPosition]
            runTask("正在回測 ${strategy.label}…") {
                val outcome = BacktestMulti.runForTarget(store, target, strategy, range.first, range.second)
                multiCompare = listOf(outcome)
                multiCompareHeading = "單一策略回測"
                multiCompareLabel = "${target.code} ${target.name} · ${range.first}～${range.second}"
                multiGrid = null; multiWf = null; multiSeason = null; multiExpanded = null
                val result = outcome.result
                if (result != null) {
                    // 寫入歷史紀錄失敗不影響當次結果顯示。
                    runCatching { store.saveBacktestMultiRun(BacktestMulti.recordForSingle(result)) }
                    "已回測 ${strategy.label}（${target.code}），報酬 ${pct(result.returnPct)}，已存入歷史紀錄。"
                } else {
                    outcome.skippedReason ?: "此策略無結果。"
                }
            }
        }
        action("網格搜尋") {
            val target = multiTarget
            val range = multiRange()
            if (target == null || range == null) {
                showStatus("請輸入有效的起日與迄日。")
                return@action
            }
            val strategy = if (gridStrategy.selectedItemPosition == 1)
                BacktestMulti.BtStrategy.BBANDS else BacktestMulti.BtStrategy.DMAC
            runTask("正在網格搜尋 ${strategy.label}…") {
                multiGrid = BacktestMulti.gridForTarget(store, target, strategy, range.first, range.second)
                multiWf = null; multiSeason = null
                val saved = multiGrid?.let { grid ->
                    runCatching {
                        store.saveBacktestMultiRun(BacktestMulti.recordForGrid(grid, range.first, range.second))
                    }.isSuccess
                } ?: false
                if (saved) "網格搜尋完成，已存入歷史紀錄。" else "網格搜尋完成。"
            }
        }
        action("Walk-Forward 驗證") {
            val target = multiTarget
            val range = multiRange()
            if (target == null || range == null) {
                showStatus("請輸入有效的起日與迄日。")
                return@action
            }
            val strategy = if (gridStrategy.selectedItemPosition == 1)
                BacktestMulti.BtStrategy.BBANDS else BacktestMulti.BtStrategy.DMAC
            runTask("正在執行 Walk-Forward…") {
                multiWf = BacktestMulti.walkForwardForTarget(store, target, strategy, range.first, range.second)
                multiGrid = null; multiSeason = null
                if (multiWf == null) "Walk-Forward 無法執行：區間太短、前段網格無有效組合或後段回測無結果。"
                else {
                    val saved = runCatching {
                        store.saveBacktestMultiRun(
                            BacktestMulti.recordForWalkForward(multiWf!!, range.first, range.second),
                        )
                    }.isSuccess
                    if (saved) "Walk-Forward 完成，已存入歷史紀錄。" else "Walk-Forward 完成。"
                }
            }
        }
        action("季節性分析") {
            val target = multiTarget
            if (target == null) {
                showStatus("沒有可分析的標的。")
                return@action
            }
            runTask("正在分析季節性…") {
                multiSeason = BacktestMulti.seasonalityForTarget(store, target)
                multiGrid = null; multiWf = null
                if (multiSeason == null) "季節性分析需要至少 2 個完整年度的日線（個股僅近 7 個月，不足）。"
                else {
                    val saved = runCatching {
                        store.saveBacktestMultiRun(BacktestMulti.recordForSeasonality(multiSeason!!))
                    }.isSuccess
                    if (saved) "季節性分析完成，已存入歷史紀錄。" else "季節性分析完成。"
                }
            }
        }
        if (multiCompare.isNotEmpty()) {
            card("$multiCompareHeading · ${multiCompareLabel ?: ""}") {
                addView(label(if (multiCompareHeading == "六策略比較") "依報酬由高到低排序；基準為同區間買進持有大盤／標的本身。" else "基準為同區間買進持有大盤／標的本身。", 14, muted))
            }
            multiCompare.forEach { outcome ->
                val result = outcome.result
                if (result == null) {
                    card(outcome.skippedReason ?: "無結果") {
                        addView(label("此策略無結果。", 14, muted))
                    }
                } else {
                    val key = result.strategy.label
                    card("${result.strategy.label} · ${result.paramsLabel}") {
                        metricRow(this, metric("報酬", pct(result.returnPct),
                            "基準 ${pct(result.benchmarkPct)} · 超額 ${pct(result.excessPct)}",
                            trendColor(result.returnPct)),
                            metric("最大回撤", pct(result.maxDrawdownPct),
                                "最長 ${result.maxDrawdownDays} 日 · ${result.barsUsed} 筆日線"))
                        addView(label("期末 ${fmt(result.endingValue)} · 成交 ${result.trades.size} 筆 · " +
                            "勝率 ${result.winRatePct?.let { "${fmt(it)}%" } ?: "—"} · " +
                            "獲利因子 ${result.profitFactor?.let { fmt(it) } ?: "—"} · " +
                            "夏普 ${result.sharpe?.let { fmt(it) } ?: "—"}", 14))
                        if (result.note.isNotEmpty()) addView(label(result.note, 13, muted))
                        if (multiExpanded == key) {
                            result.trades.take(10).forEach { trade ->
                                addView(label("${trade.date} ${trade.side.label} ${fmt(trade.shares)} 股 @ ${fmt(trade.price)}", 13, muted))
                            }
                            if (result.trades.size > 10) addView(label("…共 ${result.trades.size} 筆，僅列前 10 筆。", 13, muted))
                        }
                    }
                    action(if (multiExpanded == key) "收起 ${result.strategy.label} 明細" else "查看 ${result.strategy.label} 明細") {
                        multiExpanded = if (multiExpanded == key) null else key
                        render()
                    }
                }
            }
        }
        multiGrid?.let { grid ->
            card("網格搜尋 · ${grid.strategy.label}（${grid.code} ${grid.name}）") {
                addView(label(grid.note, 14, muted))
                if (grid.rows.isEmpty()) addView(label("無有效組合（跳過 ${grid.skipped} 組）。", 15))
                grid.bestReturn?.let { best ->
                    addView(label("報酬最佳：${best.label} · 報酬 ${pct(best.result.returnPct)} · 夏普 ${best.result.sharpe?.let { fmt(it) } ?: "—"}", 15, primaryText, true))
                }
                grid.bestSharpe?.let { best ->
                    if (best.label != grid.bestReturn?.label) {
                        addView(label("夏普最佳：${best.label} · 報酬 ${pct(best.result.returnPct)} · 夏普 ${best.result.sharpe?.let { fmt(it) } ?: "—"}", 15))
                    }
                }
                grid.rows.sortedByDescending { it.result.returnPct }.take(5).forEach { row ->
                    addView(label("${row.label} · 報酬 ${pct(row.result.returnPct)} · 回撤 ${pct(row.result.maxDrawdownPct)} · 夏普 ${row.result.sharpe?.let { fmt(it) } ?: "—"}", 14))
                }
            }
        }
        multiWf?.let { wf ->
            card("Walk-Forward · ${wf.strategy.label}（${wf.code} ${wf.name}）") {
                addView(label("切分日 ${wf.splitDate} · 前段最佳：${wf.bestLabel}", 15, primaryText, true))
                metricRow(this, metric("後段・最佳參數", pct(wf.oosBestReturn),
                    "前段最佳報酬 ${pct(wf.inSampleBestReturn)}", trendColor(wf.oosBestReturn)),
                    metric("後段・現行預設", pct(wf.oosDefaultReturn),
                        if (wf.bestBeatsDefault) "最佳參數勝出" else "預設參數較佳", trendColor(wf.oosDefaultReturn)))
                addView(label(wf.note, 14, muted))
            }
        }
        multiSeason?.let { season ->
            card("季節性分析 · ${season.code} ${season.name}") {
                addView(label("完整年度：${season.completeYears.joinToString("、")} 年", 14, muted))
                season.months.forEach { month ->
                    addView(label("${month.month} 月 · 平均 ${pct(month.avgPct)} · 中位數 ${pct(month.medianPct)} · " +
                        "勝率 ${fmt(month.winRatePct)}% · 最佳 ${pct(month.bestPct)} · 最差 ${pct(month.worstPct)}（${month.years} 年）", 14))
                }
                season.bestCombos.take(5).forEachIndexed { index, combo ->
                    addView(label("第 ${index + 1} 名：每年持有 ${combo.months.joinToString("、")} 月 · 總報酬 ${pct(combo.totalReturnPct)}（${combo.segments} 段）", 14))
                }
                if (season.note.isNotEmpty()) addView(label(season.note, 13, muted))
            }
        }
        // 歷史回測紀錄（v16 backtest_multi_runs）：每次多策略回測後自動儲存一筆。
        // 舊的加權指數回測仍寫舊 backtests 表，本區只列多策略紀錄。
        card("歷史回測紀錄") {
            addView(label("每次執行單一策略、六策略比較、網格搜尋、Walk-Forward 或季節性分析後自動儲存一筆；點一筆展開看當次完整結果。", 14, muted))
        }
        val history = store.backtestMultiRuns()
        if (history.isEmpty()) {
            card("尚無歷史回測紀錄") {
                addView(label("執行一次多策略回測後會出現在這裡。", 14, muted))
            }
        } else {
            history.forEach { run ->
                val expanded = multiHistoryExpanded == run.id
                body.addView(control(
                    "${run.runAt.take(10)} ${run.runAt.substring(11, 16)} · ${run.code} ${run.name} · ${run.strategy}　${run.returnPct?.let { pct(it) } ?: "—"}${if (expanded) " ▲" else " ▼"}",
                ) {
                    multiHistoryExpanded = if (expanded) null else run.id
                    render()
                }, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) })
                if (expanded) {
                    val kindLabel = BacktestMulti.runKindLabel(run.kind)
                    val title = if (kindLabel == run.strategy) "$kindLabel · ${run.code} ${run.name}"
                    else "$kindLabel · ${run.strategy} · ${run.code} ${run.name}"
                    card(title) {
                        addView(label("執行時間 ${run.runAt.take(16).replace('T', ' ')} · 區間 ${run.fromDay}～${run.toDay}", 14, muted))
                        if (run.paramsLabel.isNotEmpty()) addView(label("參數：${run.paramsLabel}", 14))
                        if (run.returnPct != null) {
                            metricRow(this, metric("報酬", pct(run.returnPct),
                                "基準 ${run.benchmarkPct?.let { pct(it) } ?: "—"} · 超額 ${run.excessPct?.let { pct(it) } ?: "—"}",
                                trendColor(run.returnPct)),
                                metric("最大回撤", run.maxDrawdownPct?.let { pct(it) } ?: "—",
                                    "最長 ${run.maxDrawdownDays?.let { "$it 日" } ?: "—"} · 成交 ${run.trades} 筆"))
                            addView(label("勝率 ${run.winRatePct?.let { "${fmt(it)}%" } ?: "—"} · " +
                                "獲利因子 ${run.profitFactor?.let { fmt(it) } ?: "—"} · " +
                                "夏普 ${run.sharpe?.let { fmt(it) } ?: "—"}", 14))
                        } else {
                            addView(label("成交 ${run.trades} 筆", 14))
                        }
                        if (run.note.isNotEmpty()) addView(label(run.note, 13, muted))
                        BacktestMulti.detailLines(run).forEach { line ->
                            addView(label(line, 14))
                        }
                    }
                }
            }
            action("清除全部歷史回測紀錄") {
                confirm("清除全部歷史回測紀錄？", "將刪除 ${history.size} 筆多策略回測紀錄，無法復原；舊的加權指數回測紀錄不受影響。") {
                    runTask("正在清除…") {
                        val removed = store.clearBacktestMultiRuns()
                        multiHistoryExpanded = null
                        "已清除 $removed 筆歷史回測紀錄。"
                    }
                }
            }
        }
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
        } else {
            action("更新行情並檢查模擬交易") { refresh() }
            val (fast, slow) = store.paperMa()
            val fastField = field("短均線天數", fast.toString(), InputType.TYPE_CLASS_NUMBER)
            val slowField = field("長均線天數", slow.toString(), InputType.TYPE_CLASS_NUMBER)
            card("雙均線參數") {
                addView(label("目前：短均線 $fast 日 · 長均線 $slow 日", 15))
                addView(label("短均線", 14, muted)); addView(fastField)
                addView(label("長均線", 14, muted)); addView(slowField)
                addView(label("短均線 2–60 日，長均線 5–200 日，短均線須小於長均線。", 14, muted))
                addView(label("新參數只影響之後的交易訊號，過去的交易紀錄不變。", 14, muted))
            }
            action("儲存均線參數") {
                val newFast = fastField.text.toString().trim().toIntOrNull()
                val newSlow = slowField.text.toString().trim().toIntOrNull()
                val error = when {
                    newFast == null || newSlow == null -> "請輸入整數天數。"
                    else -> MarketEngine.validateMaParams(newFast, newSlow)
                }
                if (error != null) {
                    showStatus(error)
                    return@action
                }
                if (!store.savePaperMa(newFast, newSlow)) {
                    showStatus("尚未開始模擬，請先開始本機模擬。")
                    return@action
                }
                showStatus("已儲存：短均線 $newFast 日 · 長均線 $newSlow 日，之後的訊號用新參數計算。")
                render()
            }
        }
        records.asReversed().filter { it.first.side != null }.take(60).forEach { (entry, price) ->
            card("${entry.date} · ${side(entry.side)}") {
                addView(label("成交價 ${fmt(price ?: 0.0)} · 現金 ${fmt(entry.cash)}", 15))
            }
        }
        simComparison()
    }

    /**
     * 七本模擬帳戶的策略比較區（新增區塊；上方的雙均線模擬帳本不動）。
     * 第一次開啟本頁時自動開局（各 NT$1,000,000、零持股）。排名依開局
     * 報酬率排序；點一本帳戶展開看總值、部位、交易紀錄與參數面板。
     */
    private fun simComparison() {
        val today = taipeiToday()
        store.ensureSimAccounts(today)
        store.ensureMantraAccount()
        val states = store.simAccounts()
        val prices = SimAccounts.TRADABLE_UNIVERSE.mapNotNull { code ->
            store.quote(code)?.let { code to it.close }
        }.toMap()
        val ranked = SimAccounts.rankAccounts(states, prices)
        val mantraRow = store.mantraAccount()?.let { MantraAccount.rankRow(it, prices, today) }
        val merged = MantraAccount.mergeRanking(ranked, mantraRow)
        val last = store.simLastCheckpoint()
        card("策略比較（八本模擬帳戶）") {
            addView(label("各 NT$1,000,000 開局 · 同一批 09:05／12:10／13:20 檢查點 · 口訣帳戶 2026-12-10 開局、費稅 0；其餘七本同一套真實成本（手續費 0.1425%×0.6 折、低消 NT$20，賣出稅 ETF 0.1%／股票 0.3%）", 14, muted))
            addView(label(last?.let { "上次檢查點：${it.first} ${it.second.label} · ${it.third} 筆交易" }
                ?: "尚未執行檢查點", 14, muted))
            addView(label("依開局報酬率排序；點一本帳戶展開明細與參數。", 14, muted))
        }
        if (!MantraAccount.isLive(today)) {
            card("口訣策略 · 預告") {
                addView(label(MantraAccount.previewMessage(today), 15, muted))
            }
        }
        val slot = SimCheckpointRunner.currentCheckpoint(taipeiNow())
        action(if (slot == null) "執行檢查點（09:05 後開放）" else "執行檢查點（${slot.label}）") {
            runTask("正在執行檢查點…", { message: String -> showStatus(message); render() }) {
                SimCheckpointRunner.run(applicationContext, store)
            }
        }
        merged.forEach { row ->
            val expanded = expandedSim == row.key
            body.addView(control(
                "${row.label}　總值 ${fmt(row.totalValue)}　${pct(row.returnPct)}${if (expanded) " ▲" else " ▼"}",
            ) {
                expandedSim = if (expanded) null else row.key
                render()
            }, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) })
            if (expanded) {
                if (row.key == MantraAccount.KEY) mantraAccountDetail(row, prices)
                else {
                    val key = SimAccounts.SimAccountKey.entries.first { it.key == row.key }
                    simAccountDetail(key, ranked.first { it.key == key }, prices)
                }
            }
        }
    }

    /** 一本帳戶的展開明細：總值、部位、最近 10 筆交易，再附參數面板。 */
    private fun simAccountDetail(
        key: SimAccounts.SimAccountKey,
        entry: SimAccounts.SimRankedAccount,
        prices: Map<String, Double>,
    ) {
        val state = store.simAccounts().find { it.key == key } ?: return
        card("${key.label} · 明細") {
            addView(label("總值 ${fmt(entry.totalValue)} · 現金 ${fmt(entry.cash)} · 部位市值 ${fmt(entry.positionsValue)} · 報酬 ${pct(entry.returnPct)}", 15))
            if (state.positions.isEmpty()) addView(label("目前無持股。", 14, muted))
            state.positions.values.forEach { pos ->
                val price = prices[pos.code]
                val value = (price ?: pos.avgCost) * pos.shares
                addView(label("${pos.code}　${pos.shares} 股 @ 均價 ${fmt(pos.avgCost)}" +
                    (price?.let { " · 現價 ${fmt(it)} · 市值 ${fmt(value)}" } ?: " · 尚無報價"), 15))
            }
            val trades = store.simTrades(key, 10)
            if (trades.isEmpty()) addView(label("尚無交易紀錄。", 14, muted))
            trades.forEach { trade ->
                addView(label("${trade.date} ${trade.checkpoint.label} · ${trade.side.label} ${trade.code} ${trade.shares} 股 @ ${fmt(trade.price)} · 手續費 ${fmt(trade.commission)}" +
                    (if (trade.tax > 0) " · 稅 ${fmt(trade.tax)}" else "") +
                    (trade.realizedPnl?.let { " · 已實現 ${fmt(it)}" } ?: ""), 14))
                addView(label(trade.signal, 13, muted))
            }
        }
        simParamPanel(key, store.simParams())
    }

    /** 口訣帳戶的展開明細：總值、部位、最近 10 筆交易、口訣 02 待買清單。 */
    private fun mantraAccountDetail(
        row: MantraAccount.RankedRow,
        prices: Map<String, Double>,
    ) {
        val state = store.mantraAccount() ?: return
        card("${MantraAccount.LABEL} · 明細") {
            addView(label("總值 ${fmt(row.totalValue)} · 現金 ${fmt(row.cash)} · 部位市值 ${fmt(row.positionsValue)} · 報酬 ${pct(row.returnPct)}", 15))
            if (state.positions.isEmpty()) addView(label("目前無持股。", 14, muted))
            state.positions.values.forEach { pos ->
                val price = prices[pos.code]
                val value = (price ?: pos.avgCost) * pos.shares
                addView(label("${pos.code}　${pos.shares} 股 @ 均價 ${fmt(pos.avgCost)}" +
                    (price?.let { " · 現價 ${fmt(it)} · 市值 ${fmt(value)}" } ?: " · 尚無報價"), 15))
            }
            if (state.pendingBuy.isNotEmpty()) {
                addView(label("口訣 02 待買（次一交易日執行）：${state.pendingBuy.sorted().joinToString("、")}", 15))
            }
            val trades = store.mantraTrades(10)
            if (trades.isEmpty()) addView(label("尚無交易紀錄。", 14, muted))
            trades.forEach { trade ->
                addView(label("${trade.date} ${trade.checkpoint.label} · ${trade.side.label} ${trade.code} ${trade.shares} 股 @ ${fmt(trade.price)}" +
                    (trade.realizedPnl?.let { " · 已實現 ${fmt(it)}" } ?: ""), 14))
                addView(label(trade.signal, 13, muted))
            }
        }
        card("${MantraAccount.LABEL} · 參數") {
            addView(label("門檻依口訣原文固定：大漲／大跌 ±1%、橫盤 ±0.3%，無可調參數。成績頁方法二面板的門檻只影響口訣歷史回測，不影響本帳戶的即時判斷。", 14, muted))
        }
    }

    /** 一本帳戶的參數面板：範圍驗證後存檔並寫入變更紀錄，只影響之後的檢查點。 */
    private fun simParamPanel(key: SimAccounts.SimAccountKey, params: SimAccounts.SimParams) {
        val defs = SimAccounts.paramDefs(key)
        if (defs.isEmpty()) {
            card("${key.label} · 參數") {
                addView(label("買進持有無參數：開局第一個檢查點現金全數買進 0050，之後不再交易。", 14, muted))
            }
            return
        }
        val values = params.valuesFor(key)
        val fields = defs.associate { def ->
            def.key to field(def.label, formatParam(values[def.key] ?: def.def, def.decimals),
                InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL)
        }
        card("${key.label} · 參數") {
            defs.forEach { def ->
                addView(label("${def.label}（${formatParam(def.min, def.decimals)}–${formatParam(def.max, def.decimals)}）", 14, muted))
                addView(fields.getValue(def.key))
            }
            addView(label("新參數只影響之後的檢查點，過去的交易紀錄不變。", 14, muted))
        }
        action("儲存${key.label}參數") {
            val parsed = mutableMapOf<String, Double>()
            for (def in defs) {
                val raw = fields.getValue(def.key).text.toString().trim().toDoubleOrNull()
                if (raw == null) {
                    showStatus("「${def.label}」請輸入數字。")
                    return@action
                }
                if (raw < def.min || raw > def.max) {
                    showStatus("「${def.label}」須在 ${formatParam(def.min, def.decimals)}–${formatParam(def.max, def.decimals)} 之間。")
                    return@action
                }
                parsed[def.key] = raw
            }
            val saved = store.saveSimParams(key, parsed)
            showStatus("已儲存${key.label}參數：" +
                defs.joinToString("、") { "${it.label} ${formatParam(saved.getValue(it.key), it.decimals)}" } +
                "，之後的檢查點用新參數計算。")
            render()
        }
    }

    private fun formatParam(value: Double, decimals: Int) =
        String.format(Locale.TAIWAN, "%.${decimals}f", value)

    /** 參數自動優化（ParamOptimizer.kt）：手動觸發＋待確認提案的核准／拒絕。 */
    private fun autoOptimizationSection() {
        val notes = ParamOptimizer.lastRunNotes(this)
        val proposals = ParamOptimizer.pendingProposals(this)
        card("參數自動優化") {
            addView(label("每週一早上自動跑一次 walk-forward；鎖定資料未滿 20 個交易日的方法不調整，大幅變動列待確認提案、小幅自動套用。方法五 LSTM 無法回放歷史，自動優化不適用。", 14, muted))
            notes.forEach { (_, note) -> addView(label(note, 14)) }
            if (proposals.isEmpty()) addView(label("目前沒有待確認提案。", 14, muted))
        }
        action("手動執行參數自動優化") {
            runTask("正在執行參數自動優化（walk-forward）…") {
                val results = ParamOptimizer.runAutoOptimization(applicationContext)
                val applied = results.count { it.status == ParamOptimizer.OptimizeStatus.APPLIED }
                val pending = results.count { it.status == ParamOptimizer.OptimizeStatus.PENDING }
                val changed = results.filter { it.status != ParamOptimizer.OptimizeStatus.NOCHANGE }
                "自動優化完成：${applied} 法已套用、${pending} 法待確認。" +
                    if (changed.isNotEmpty()) changed.joinToString("；") { it.note } else "各方法皆無變動。"
            }
        }
        proposals.forEach { (method, proposal) ->
            val current = store.methodParams()[method] ?: MethodParams.defaults(method)
            val diffs = MethodParams.diffLines(method, current, proposal.params)
            card("${method.label} · 待確認提案") {
                addView(label("提出時間 ${proposal.createdAt.take(10)}", 14, muted))
                if (diffs.isNotEmpty()) addView(label(diffs.joinToString("；"), 15))
                if (proposal.note.isNotEmpty()) addView(label(proposal.note, 14))
            }
            action("核准${method.label}提案") {
                confirm("核准提案？", "將套用${method.label}的新參數" +
                    (if (diffs.isNotEmpty()) "：" + diffs.joinToString("；") else "") + "，並寫入調整紀錄。") {
                    runTask("正在套用提案…") {
                        if (ParamOptimizer.applyPendingProposal(applicationContext, method)) "已核准並套用${method.label}提案。"
                        else "提案已不存在。"
                    }
                }
            }
            action("拒絕${method.label}提案") {
                confirm("拒絕提案？", "保留${method.label}現行參數，不套用提案，拒絕會寫入調整紀錄。") {
                    runTask("正在拒絕提案…") {
                        if (ParamOptimizer.discardPendingProposal(applicationContext, method)) "已拒絕${method.label}提案，保留現行參數。"
                        else "提案已不存在。"
                    }
                }
            }
        }
    }

    /** 七法的方法參數面板（MethodParams.kt）：範圍驗證後存檔並寫入變更紀錄，只影響之後的預測／試算。 */
    private fun methodParamsPanel(method: MethodParams.MethodKey) {
        val defs = MethodParams.defs(method)
        val current = store.methodParams()[method] ?: MethodParams.defaults(method)
        val fields = defs.associate { def ->
            def.key to field(def.label, MethodParams.formatParam(current[def.key] ?: def.def, def.decimals),
                InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL)
        }
        card("${method.label} · 參數") {
            addView(label(method.note, 14, muted))
            defs.forEach { def ->
                addView(label("${def.label}（${MethodParams.formatParam(def.min, def.decimals)}–${MethodParams.formatParam(def.max, def.decimals)}）", 14, muted))
                addView(fields.getValue(def.key))
            }
            addView(label("新參數只影響之後的預測、試算與鎖定，已鎖定的成績紀錄不重算。", 14, muted))
        }
        action("儲存${method.label}參數") {
            val texts = defs.associate { it.key to fields.getValue(it.key).text.toString() }
            val (parsed, error) = MethodParams.tryParse(method, texts)
            if (error != null) {
                showStatus(error)
                return@action
            }
            val input = defs.associate { it.key to (texts.getValue(it.key).trim().toDoubleOrNull() ?: it.def) }
            val saved = store.saveMethodParams(method, requireNotNull(parsed))
            val diffs = MethodParams.diffLines(method, current, saved)
            val clamped = MethodParams.clampedNotes(method, input, saved)
            showStatus("已儲存${method.label}參數" +
                (if (diffs.isNotEmpty()) "：" + diffs.joinToString("；") else "（無變動）") +
                (if (clamped.isNotEmpty()) "；" + clamped.joinToString("；") else "") +
                "，之後的預測用新參數計算。")
            render()
        }
        action("恢復${method.label}預設參數") {
            store.saveMethodParams(method, MethodParams.defaults(method), note = "恢復預設")
            showStatus("已恢復${method.label}預設參數。")
            render()
        }
        val log = store.methodParamLog(method, 5)
        if (log.isNotEmpty()) {
            card("${method.label} · 調整紀錄") {
                log.forEach { entry ->
                    val diffs = MethodParams.diffLines(method, entry.before, entry.after)
                    addView(label("${entry.changedAt.take(10)} · ${entry.source}" +
                        (if (diffs.isNotEmpty()) "：" + diffs.joinToString("；") else "：無變動") +
                        (if (entry.note.isNotEmpty()) "（${entry.note}）" else ""), 14))
                }
            }
        }
    }

    /** 個股方法六成績（ScoresEnhance.kt）：持股＋觀察名單＋美股觀察共用的回放驗收。 */
    private fun stockWeeklyScoresSection() {
        val weeklyParams = store.methodParams()[MethodParams.MethodKey.WEEKLY]
            ?: MethodParams.defaults(MethodParams.MethodKey.WEEKLY)
        val names = mutableMapOf<String, String>()
        store.holdings().forEach { names[it.code] = it.name }
        store.watchlist().forEach { names[it.code] = it.name }
        StockHistory.US_WATCH.forEach { (symbol, name) -> names[symbol] = name }
        val codes = names.keys.sorted()
        action("記錄本週個股週預測並驗收") {
            runTask("正在記錄本週預測並驗收上週…") {
                var recorded = 0
                val barsByCode = mutableMapOf<String, List<Bar>>()
                for (code in codes) {
                    val bars = store.stockBars(code)
                    barsByCode[code] = bars
                    recorded += store.recordStockWeeklyPredictions(
                        StockWeeklyScores.predictBothWindows(code, bars, weeklyParams))
                }
                val graded = store.gradeStockWeeklyPredictions(barsByCode, weeklyParams["flatBand"] ?: 0.3)
                "已記錄 $recorded 筆本週個股週預測，驗收 $graded 筆上週預測。"
            }
        }
        if (codes.isEmpty()) {
            card("個股方法六成績") { addView(label("尚無持股與觀察股。", 15, muted)) }
            return
        }
        var shown = 0
        var lacking = 0
        codes.forEach { code ->
            val bars = store.stockBars(code)
            val grades = StockWeeklyScores.gradeBothWindows(code, names.getValue(code), bars, weeklyParams)
            if (grades.isEmpty()) {
                lacking++
                return@forEach
            }
            shown++
            grades.forEach { grade ->
                card("${grade.code} ${grade.name} · ${grade.windowDays} 日窗口") {
                    metricRow(this, metric("三向命中率", grade.hitRate?.let { "${fmt(it)}%" },
                        "已驗收 ${grade.weeksTested} 週 · 對 ${grade.correct} · 錯 ${grade.wrong} · 未明確 ${grade.unclear}"),
                        metric("方向命中率", grade.directionHitRate?.let { "${fmt(it)}%" },
                            StockWeeklyScores.streakText(grade.currentStreak)))
                    addView(label("最長連對 ${grade.longestWinStreak} 週 · 最長連錯 ${grade.longestLoseStreak} 週", 13, muted))
                }
            }
        }
        if (lacking > 0) {
            card("個股方法六成績 · 資料不足") {
                addView(label("$lacking 檔日線不足 130 筆或可回放週數為 0，暫不計分。請先到「觀察名單」下載個股週預測日線（持股在「持股」頁下載）。", 14, muted))
            }
        }
        if (shown == 0) {
            card("個股方法六成績") { addView(label("尚無可計分的個股：日線不足或可回放週數為 0。", 15, muted)) }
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

    private fun refresh() {
        if (page == Page.TODAY) refreshLive()
        runTask("正在更新公開行情…") {
            val errors = MarketSync.refresh(applicationContext)
            if (errors.isEmpty()) "行情已更新。" else errors.joinToString(" ") + " 可繼續使用本機資料。"
        }
    }

    private fun refreshHoldingQuotes(force: Boolean = false) {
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

    private fun runTask(working: String, task: () -> String) = runTask(working, { message: String ->
        showStatus(message)
        if (page != Page.BACKTEST || !message.contains("日線已下載")) render()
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
        body.addView(control(title, selected = true) { if (!busy) onClick() },
            LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) })
    }

    private fun control(title: String, selected: Boolean = false, click: () -> Unit) =
        Button(this).apply {
            text = title
            isAllCaps = false
            textSize = 14f
            minWidth = 0
            minimumWidth = 0
            minHeight = dp(48)
            minimumHeight = dp(48)
            setPadding(dp(10), 0, dp(10), 0)
            setTextColor(if (selected) accent else primaryText)
            background = panelDrawable(if (selected) Color.rgb(29, 44, 60) else surface, 8)
            setOnClickListener { if (!busy) click() }
        }

    private fun heading(title: String, subtitle: String? = null) {
        val group = column().apply { setPadding(0, dp(3), 0, dp(10)) }
        group.addView(label(title, 24, primaryText, true).apply {
            if (Build.VERSION.SDK_INT >= 28) setAccessibilityHeading(true)
        })
        if (subtitle != null) group.addView(label(subtitle, 14, muted))
        body.addView(group)
    }

    private fun metric(title: String, value: String?, detail: String?, color: Int = primaryText) =
        column().apply {
            setPadding(dp(10), dp(10), dp(10), dp(10))
            background = panelDrawable(tileColor, 10)
            addView(label(title, 13, muted))
            addView(label(value ?: "—", 22, color, true).apply {
                maxLines = 1
                setAutoSizeTextTypeUniformWithConfiguration(14, 22, 1, android.util.TypedValue.COMPLEX_UNIT_SP)
                minHeight = dp(31)
            })
            if (detail != null) addView(label(detail, 12, muted))
        }

    private fun metricRow(parent: LinearLayout, left: View, right: View) {
        val row = LinearLayout(this).apply {
            gravity = Gravity.FILL_VERTICAL
            addView(left, LinearLayout.LayoutParams(0, -1, 1f))
            addView(right, LinearLayout.LayoutParams(0, -1, 1f).apply { marginStart = dp(8) })
        }
        parent.addView(row, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) })
    }

    private fun panelDrawable(color: Int, radius: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
        setStroke(dp(1), borderColor)
    }

    private fun card(title: String, contents: LinearLayout.() -> Unit) {
        val panel = column().apply {
            setPadding(dp(16), dp(13), dp(16), dp(13))
            background = panelDrawable(surface, 12)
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
    private fun fmtFine(value: Number) = NumberFormat.getNumberInstance(Locale.TAIWAN).apply {
        maximumFractionDigits = 6
    }.format(value)
    private fun signed(value: Double) = if (value > 0) "+${fmt(value)}" else fmt(value)
    private fun signedWhole(value: Double): String {
        val sign = when {
            value > 0 -> "+"
            value < 0 -> "−"
            else -> ""
        }
        return sign + fmt(Math.round(kotlin.math.abs(value)))
    }
    private fun trendColor(value: Double?) = when {
        value == null || value == 0.0 -> primaryText
        value > 0 -> upColor
        else -> downColor
    }
    private fun pct(value: Double) = String.format(Locale.TAIWAN, "%+.2f%%", value)
    private fun side(value: String?) = if (value == "buy") "買進" else "賣出"
}
