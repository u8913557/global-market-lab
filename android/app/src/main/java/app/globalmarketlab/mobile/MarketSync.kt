package app.globalmarketlab.mobile

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.Executors
import java.util.concurrent.Future
import kotlin.math.abs

private val TAIPEI = ZoneId.of("Asia/Taipei")
fun taipeiToday(): LocalDate = LocalDate.now(TAIPEI)

object MarketSync {
    private const val JOB_ID = 500
    private const val TWO_HOURS = 2L * 60 * 60 * 1000
    private const val INDEX_URL = "https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST"
    private const val QUOTES_URL = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL"
    private const val TURNOVER_URL = "https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK"
    private const val OTC_URL = "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes"
    private const val SECTOR_URL = "https://openapi.twse.com.tw/v1/indicesReport/MI_INDEX"
    private const val LISTED_CALENDAR_URL = "https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL"
    private const val OTC_CALENDAR_URL = "https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost"

    fun preferences(context: Context) = context.getSharedPreferences("market_settings", Context.MODE_PRIVATE)

    fun schedule(context: Context): Boolean {
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (!preferences(context).getBoolean("background", true)) {
            scheduler.cancel(JOB_ID)
            return true
        }
        if (scheduler.getPendingJob(JOB_ID) != null) return true
        return scheduler.schedule(JobInfo.Builder(JOB_ID, ComponentName(context, MarketSyncJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPeriodic(TWO_HOURS)
            .setPersisted(true)
            .build()) == JobScheduler.RESULT_SUCCESS
    }

    @Synchronized
    /** 最近一次刷新清理的過期超過 7 天事件筆數（a67，見 refresh()）。 */
    internal var lastCalendarPruneCount = 0
        private set

    fun refresh(context: Context): List<String> {
        val store = MarketStore.get(context)
        val today = taipeiToday()
        val paperStart = store.paperStart()
        val lastPaper = store.paper().lastOrNull()?.first?.date ?: paperStart
        val month = YearMonth.from(today)
        val errors = mutableListOf<String>()
        try {
            val oldest = lastPaper?.minusMonths(4)?.let(YearMonth::from) ?: month.minusMonths(4)
            loadIndex(store, oldest, month)
            if (paperStart != null) store.advancePaper(paperStart, store.bars())
            val now = taipeiNow()
            store.gradeForecasts(store.bars().filter {
                it.date < now.toLocalDate() || it.date == now.toLocalDate() && now.toLocalTime() >= LiveQuotes.close
            }, store.methodParams())
        } catch (error: Exception) {
            errors.add("加權指數未更新。")
        }
        errors.addAll(refreshClosingQuotes(context))
        try {
            val sectors = arrayRows(SECTOR_URL) { row ->
                val title = row.optString("指數").trim()
                val date = marketDate(row.optString("日期"))
                val close = number(row.optString("收盤指數"))
                val change = number(row.optString("漲跌百分比"))
                if (!title.endsWith("類指數") || date == null || date > today ||
                    close == null || close <= 0 || change == null) null
                else SectorClose(title.removeSuffix("類指數"), date, close, change)
            }
            require(sectors.isNotEmpty())
            store.putSectors(sectors)
        } catch (error: Exception) {
            errors.add("類股收盤未更新。")
        }
        for (market in StockMarket.entries) {
            try {
                store.replaceCalendar(market, loadCalendar(market, today))
            } catch (error: Exception) {
                errors.add("${market.label}除權息未更新。")
            }
        }
        // a67：過期事件清理（對照 Space pruneExpiredCalendarEvents）：
        // 刷新時刪除過期超過 7 天的事件，7 天內過期的留供回看；台股來源
        // 的抓取窗口同步縮為 7 天（見 loadCalendar），已刪事件不會被
        // 後續刷新重新種回。
        lastCalendarPruneCount = runCatching {
            store.pruneExpiredCalendarEvents(today.minusDays(7))
        }.getOrDefault(0)
        try {
            val values = fetchTurnoverSeries(today)
            require(values.isNotEmpty())
            store.putTurnover(values)
        } catch (error: Exception) {
            errors.add("上市成交值未更新。")
        }
        // a10 背景同步：成交量榜（上市＋上櫃）與 BWIBBU，每 2 小時隨 refresh() 跑一次；
        // 寫入資料庫後排行／板塊頁優先讀快取，按需抓取只留作備援。
        val target = lastPossibleClose(taipeiNow())
        for (market in StockMarket.entries) {
            try {
                val rows = fetchVolume(market, target)
                require(rows.isNotEmpty())
                store.putVolumeRows(market, target, rows)
            } catch (error: Exception) {
                errors.add("${market.label}成交量榜未更新。")
            }
        }
        try {
            val (bwibbuDate, byCode) = fetchBwibbu()
            require(byCode.isNotEmpty())
            store.putBwibbu(bwibbuDate, byCode)
        } catch (error: Exception) {
            errors.add("本益比與殖利率未更新。")
        }
        errors.addAll(OverviewFeeds.refresh(store, today))
        return errors
    }

    @Synchronized
    fun refreshClosingQuotes(context: Context): List<String> {
        val store = MarketStore.get(context)
        val target = lastPossibleClose(taipeiNow())
        return StockMarket.entries.mapNotNull { market ->
            val latest = runCatching { closingSnapshot(market, target) }.getOrDefault(emptyList())
            val daily = if (latest.none { it.date == target }) {
                runCatching { dailyClosingTable(market, target) }.getOrDefault(emptyList())
            } else emptyList()
            val quotes = daily.ifEmpty { latest }
            if (quotes.isNotEmpty()) store.putQuotes(quotes)
            val label = market.label
            when {
                quotes.isEmpty() -> "${label}收盤行情未更新。"
                quotes.none { it.date == target } && store.bars().lastOrNull()?.date == target &&
                    store.latestQuotes(market).none { it.date == target } ->
                    "${label}最新收盤資料尚未取得。"
                else -> null
            }
        }
    }

    /**
     * 上市／上櫃收盤表 JSON 共用下載：dailyClosingTable（收盤行情）與
     * fetchVolume（成交量榜）抓的是同一份 MI_INDEX／dailyQuotes，本函數保證
     * 同一 (市場，日期）只下載一次，兩邊共用同一份解析結果。JSONObject 只讀
     * 不寫，兩邊共用同一實例安全；下載失敗不入快取，下次呼叫會重試。
     * 快取只保留最新一天，避免舊資料佔用記憶體。
     */
    private val closingPayloadCache = mutableMapOf<Pair<StockMarket, LocalDate>, JSONObject>()

    private fun closingTableUrl(market: StockMarket, date: LocalDate): String =
        if (market == StockMarket.LISTED) {
            "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${date.format(DateTimeFormatter.BASIC_ISO_DATE)}&type=ALLBUT0999&response=json"
        } else {
            "https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date=${date.toString().replace('-', '/')}&response=json"
        }

    private fun closingPayload(market: StockMarket, date: LocalDate): JSONObject? {
        synchronized(closingPayloadCache) {
            closingPayloadCache[market to date]?.let { return it }
        }
        val payload = runCatching { JSONObject(readPublicJson(closingTableUrl(market, date))) }.getOrNull()
            ?: return null
        if (!payload.optString("stat").equals("ok", ignoreCase = true) ||
            marketDate(payload.optString("date")) != date) return null
        synchronized(closingPayloadCache) {
            closingPayloadCache.entries.removeIf { it.key.second != date }
            closingPayloadCache[market to date] = payload
        }
        return payload
    }

    /**
     * 成交量榜／成交金額榜：本機收盤表沒有量能欄位，向證交所 MI_INDEX（上市）
     * 與櫃買 dailyQuotes（上櫃）抓取，欄位以名稱對照（與 dailyClosingTable
     * 同一套寫法），抓不到欄位時回傳空清單、由呼叫端顯示原因，不編造數字。
     * 背景同步（refresh）與開頁按需抓取（BoardsEnhance.refreshVolume）共用。
     * 收盤表 JSON 與 dailyClosingTable 共用同一份下載（見 closingPayload），
     * 同一 (市場，日期）不會重複下載。
     */
    internal fun fetchVolume(market: StockMarket, date: LocalDate): List<VolumeRow> {
        val listed = market == StockMarket.LISTED
        val payload = closingPayload(market, date) ?: return emptyList()
        val tables = payload.optJSONArray("tables") ?: return emptyList()
        val codeLabel = if (listed) "證券代號" else "代號"
        val table = (0 until tables.length()).mapNotNull { tables.optJSONObject(it) }
            .firstOrNull { it.optJSONArray("fields")?.optString(0) == codeLabel } ?: return emptyList()
        val fields = table.optJSONArray("fields") ?: return emptyList()
        val columns = (0 until fields.length()).associateBy(fields::getString)
        val codeColumn = columns[codeLabel] ?: return emptyList()
        val nameColumn = columns[if (listed) "證券名稱" else "名稱"] ?: return emptyList()
        val closeColumn = columns[if (listed) "收盤價" else "收盤"] ?: return emptyList()
        val changeColumn = columns[if (listed) "漲跌價差" else "漲跌"] ?: return emptyList()
        val signColumn = columns["漲跌(+/-)"]
        val volumeColumn = columns["成交股數"] ?: return emptyList()
        val valueColumn = columns["成交金額"] ?: return emptyList()
        val rows = table.optJSONArray("data") ?: return emptyList()
        val tags = Regex("<[^>]*>")
        return (0 until rows.length()).mapNotNull { offset ->
            val row = rows.optJSONArray(offset) ?: return@mapNotNull null
            val code = row.optString(codeColumn).trim()
            val name = row.optString(nameColumn).trim()
            if (code.isBlank() || name.isBlank()) return@mapNotNull null
            if (!listed && (name.contains('購') || name.contains('售'))) return@mapNotNull null
            val close = number(row.optString(closeColumn))?.takeIf { it > 0 }
                ?: return@mapNotNull null
            val volume = number(row.optString(volumeColumn)) ?: return@mapNotNull null
            val value = number(row.optString(valueColumn)) ?: return@mapNotNull null
            val change = number(row.optString(changeColumn).replace('−', '-'))
            val sign = signColumn?.let { row.optString(it).replace(tags, "").trim() }
            val signedChange = if (sign == "-" || sign == "−") change?.let { -abs(it) } else change
            val changePct = if (signedChange != null && close - signedChange > 0) {
                signedChange / (close - signedChange) * 100
            } else {
                null
            }
            VolumeRow(code, name, market, close, changePct, volume, value)
        }
    }

    /** BWIBBU_ALL（證交所公開彙總，僅含個股）：本益比／股價淨值比／殖利率。背景同步與按需抓取共用。 */
    internal fun fetchBwibbu(): Pair<LocalDate?, Map<String, Bwibbu>> {
        val rows = JSONArray(readPublicJson(
            "https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL"))
        val byCode = mutableMapOf<String, Bwibbu>()
        var date: LocalDate? = null
        for (index in 0 until rows.length()) {
            val row = rows.optJSONObject(index) ?: continue
            val code = row.optString("Code").trim()
            if (code.isEmpty()) continue
            if (date == null) date = marketDate(row.optString("Date"))
            byCode[code] = Bwibbu(
                number(row.optString("PEratio")),
                number(row.optString("PBratio")),
                number(row.optString("DividendYield")),
            )
        }
        return date to byCode
    }

    /**
     * 上市成交值序列（證交所 FMTQIK，與 refresh 原有抓取同一端點與欄位）：
     * 預設當月與上月（[monthsBack] = 2）；putTurnover 逐日 upsert，
     * 跨月累積寫入 market_turnover。資金流向卡片取最近 20 日均值，
     * 故需兩個月。大盤 K 線的量能柱要畫滿 6M／1Y 時由呼叫端傳較大的
     * [monthsBack]（例如 17 個月）一次補齊舊月份，背景同步仍只跑 2 個月。
     */
    internal fun fetchTurnoverSeries(today: LocalDate, monthsBack: Int = 2): List<Pair<LocalDate, Double>> {
        val months = (0 until monthsBack).map { YearMonth.from(today).minusMonths(it.toLong()) }
        val values = months.flatMap { month ->
            val param = month.atDay(1).toString().replace("-", "")
            val rows = JSONObject(readPublicJson(
                "$TURNOVER_URL?date=$param&response=json"))
                .optJSONArray("data") ?: return@flatMap emptyList<Pair<LocalDate, Double>>()
            (0 until rows.length()).mapNotNull { index ->
                val row = rows.optJSONArray(index) ?: return@mapNotNull null
                val date = marketDate(row.optString(0))
                val amount = number(row.optString(2))
                if (date != null && date <= today && amount != null && amount >= 0) date to amount else null
            }
        }
        return values.distinctBy { it.first }.sortedBy { it.first }
    }

    private fun closingSnapshot(market: StockMarket, target: LocalDate): List<Quote> {
        val listed = market == StockMarket.LISTED
        val codeKey = if (listed) "Code" else "SecuritiesCompanyCode"
        val nameKey = if (listed) "Name" else "CompanyName"
        val closeKey = if (listed) "ClosingPrice" else "Close"
        return arrayRows(if (listed) QUOTES_URL else OTC_URL) { row ->
            val date = marketDate(row.optString("Date"))?.takeIf { it <= target } ?: return@arrayRows null
            val close = number(row.optString(closeKey))?.takeIf { it > 0 } ?: return@arrayRows null
            val code = row.optString(codeKey).trim()
            val name = row.optString(nameKey).trim()
            if (!usableStock(code, name, market)) null
            else Quote(code, name, date, close, number(row.optString("Change")), market)
        }
    }

    private fun dailyClosingTable(market: StockMarket, date: LocalDate): List<Quote> {
        val payload = closingPayload(market, date) ?: return emptyList()
        val tables = payload.getJSONArray("tables")
        val listed = market == StockMarket.LISTED
        val codeLabel = if (listed) "證券代號" else "代號"
        val tags = Regex("<[^>]*>")
        return (0 until tables.length()).flatMap { index ->
            val table = tables.getJSONObject(index)
            val fields = table.optJSONArray("fields") ?: return@flatMap emptyList()
            val columns = (0 until fields.length()).associateBy(fields::getString)
            val codeColumn = columns[codeLabel] ?: return@flatMap emptyList()
            val nameColumn = columns[if (listed) "證券名稱" else "名稱"] ?: return@flatMap emptyList()
            val closeColumn = columns[if (listed) "收盤價" else "收盤"] ?: return@flatMap emptyList()
            val changeColumn = columns[if (listed) "漲跌價差" else "漲跌"] ?: return@flatMap emptyList()
            val signColumn = columns["漲跌(+/-)"]
            val rows = table.optJSONArray("data") ?: return@flatMap emptyList()
            (0 until rows.length()).mapNotNull { offset ->
                val row = rows.getJSONArray(offset)
                val code = row.optString(codeColumn).trim()
                val name = row.optString(nameColumn).trim()
                if (!usableStock(code, name, market)) return@mapNotNull null
                val close = number(row.optString(closeColumn))?.takeIf { it > 0 } ?: return@mapNotNull null
                val change = number(row.optString(changeColumn).replace('−', '-'))
                val sign = signColumn?.let { row.optString(it).replace(tags, "").trim() }
                val signedChange = if (sign == "-" || sign == "−") change?.let { -kotlin.math.abs(it) } else change
                Quote(code, name, date, close, signedChange, market)
            }
        }
    }

    private fun usableStock(code: String, name: String, market: StockMarket): Boolean =
        code.isNotBlank() && name.isNotBlank() &&
            (market == StockMarket.LISTED || (!name.contains('購') && !name.contains('售')))

    internal fun lastPossibleClose(now: LocalDateTime): LocalDate {
        var date = now.toLocalDate()
        if (now.toLocalTime() < LiveQuotes.close) date = date.minusDays(1)
        while (date.dayOfWeek.value > 5) date = date.minusDays(1)
        return date
    }

    private fun loadCalendar(market: StockMarket, today: LocalDate): List<CalendarEvent> {
        val listed = market == StockMarket.LISTED
        val url = if (listed) LISTED_CALENDAR_URL else OTC_CALENDAR_URL
        // a67：抓取窗口與保留規則一致（過去 7 天），已清理的舊事件
        // 不會被後續刷新重新種回。
        val from = today.minusDays(7)
        val until = today.plusDays(120)
        return arrayRows(url) { row ->
            val date = marketDate(row.optString(if (listed) "Date" else "ExRrightsExDividendDate"))
            val code = row.optString(if (listed) "Code" else "SecuritiesCompanyCode").trim()
            val name = row.optString(if (listed) "Name" else "CompanyName").trim()
            val rawKind = row.optString(if (listed) "Exdividend" else "ExRrightsExDividend").trim()
            val kind = when (rawKind) {
                "息", "除息" -> "除息"
                "權", "除權" -> "除權"
                else -> "除權息"
            }
            if (date == null || date !in from..until || code.isBlank() || name.isBlank() ||
                name.contains('購') || name.contains('售')) null
            else CalendarEvent(market, date, code, name, kind, number(row.optString("CashDividend")))
        }
    }

    private fun <T : Any> arrayRows(url: String, parse: (JSONObject) -> T?): List<T> {
        val raw = JSONArray(readPublicJson(url))
        return (0 until raw.length()).mapNotNull { raw.optJSONObject(it)?.let(parse) }
    }

    @Synchronized
    fun loadIndex(store: MarketStore, from: YearMonth, to: YearMonth, requireExtremes: Boolean = false) {
        val current = YearMonth.from(taipeiToday())
        require(from <= to && to <= current)
        var month = from
        while (month <= to) {
            if (Thread.currentThread().isInterrupted) throw InterruptedException()
            if (!store.hasBars(month, requireExtremes) || month >= current.minusMonths(1)) {
                val param = month.atDay(1).toString().replace("-", "")
                val json = JSONObject(readPublicJson("$INDEX_URL?date=$param&response=json"))
                val rows = json.optJSONArray("data") ?: throw IllegalStateException("指數日線暫未取得。")
                val bars = (0 until rows.length()).mapNotNull { index ->
                    val row = rows.getJSONArray(index)
                    val date = marketDate(row.optString(0))
                    val open = number(row.optString(1))
                    val close = number(row.optString(4))
                    if (date == null || YearMonth.from(date) != month || date > taipeiToday() ||
                        open == null || open <= 0 || close == null || close <= 0) null
                    else Bar(date, open, close, number(row.optString(2))?.takeIf { it >= close },
                        number(row.optString(3))?.takeIf { it in 0.01..close })
                }
                store.putBars(bars)
            }
            month = month.plusMonths(1)
        }
    }

    internal fun readPublicJson(url: String, userAgent: String? = null): String {
        val conn = URL(url).openConnection() as HttpURLConnection
        return try {
            conn.connectTimeout = 12_000
            conn.readTimeout = 20_000
            conn.instanceFollowRedirects = false
            conn.setRequestProperty("Accept", "application/json")
            if (userAgent != null) conn.setRequestProperty("User-Agent", userAgent)
            require(conn.responseCode == 200)
            conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } finally {
            conn.disconnect()
        }
    }

    internal fun number(value: String): Double? =
        value.replace(",", "").trim().toDoubleOrNull()?.takeIf { it.isFinite() }

    internal fun marketDate(value: String): LocalDate? = runCatching {
        val text = value.trim()
        val segments = text.split("/", "-")
        if (segments.size == 3) {
            val year = segments[0].toInt()
            LocalDate.of(if (year < 1911) year + 1911 else year, segments[1].toInt(), segments[2].toInt())
        } else {
            require(text.matches(Regex("\\d{7,8}")))
            val year = text.dropLast(4).toInt()
            LocalDate.of(if (year < 1911) year + 1911 else year, text.takeLast(4).take(2).toInt(), text.takeLast(2).toInt())
        }
    }.getOrNull()
}

class MarketSyncJob : JobService() {
    private val worker = Executors.newSingleThreadExecutor()
    private var task: Future<*>? = null
    private var active: JobParameters? = null

    override fun onStartJob(params: JobParameters): Boolean {
        active = params
        task = worker.submit {
            val retry = runCatching { MarketSync.refresh(applicationContext).containsAll(
                listOf("加權指數未更新。", "上市收盤行情未更新。"),
            ) }.getOrDefault(true)
            Handler(Looper.getMainLooper()).post {
                if (active === params) {
                    active = null
                    jobFinished(params, retry)
                }
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        JobDiagnostics.logStopped("MarketSyncJob", params)
        active = null
        task?.cancel(true)
        return true
    }

    override fun onDestroy() {
        worker.shutdownNow()
        super.onDestroy()
    }
}
