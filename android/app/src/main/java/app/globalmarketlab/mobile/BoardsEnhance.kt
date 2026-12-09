package app.globalmarketlab.mobile

import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.time.temporal.TemporalAdjusters
import java.util.Locale
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * 排行／板塊／行事曆強化（Android 移植第二批）。
 *
 * 本檔只新增、不改既有檔。資料來源分三層，皆以本機可取得者為準：
 * 1. 本機資料庫（MarketStore 公開函式）：最新收盤、類股收盤、除權息預告、
 *    持股公告、加權日線、個股日線（stockBars）、上市成交值最新值。
 * 2. 公開逐日行情（與 MarketSync 現有同步機制同一批證交所／櫃買中心
 *    JSON 端點，改為開頁時按需抓取）：MI_INDEX ALLBUT0999（成交量／成交金額）、
 *    櫃買 dailyQuotes、BWIBBU_ALL（本益比／股價淨值比／殖利率）、FMTQIK（上市成交值序列）。
 * 3. 固定規則推算的循環事件：台指期結算日（每月第三個週三）、美國非農就業公布
 *    （慣例每月第一個週五）。
 *
 * UI 由 MainActivity 傳入的 [BoardsUi] 橋接器繪製（沿用既有 card／label／
 * stockRow／control 等寫法）；本檔不直接碰 MainActivity 的私有成員。
 * 凡是 Muse 版依賴伺服器端彙整、手機拿不到的資料（全市場 66 日逐檔歷史、
 * 三大法人 T86、類股成分股對照、Fed／ECB／BOJ 官方行事曆、全市場法說會），
 * 本檔一律跳過、不編造數字，缺口列在各卡片說明與回報中。
 */
internal class BoardsUi(
    val store: MarketStore,
    val card: (String, LinearLayout.() -> Unit) -> Unit,
    val label: (String, Int, Int, Boolean) -> TextView,
    val column: () -> LinearLayout,
    val row: () -> LinearLayout,
    val control: (String, Boolean, () -> Unit) -> Button,
    val action: (String, () -> Unit) -> Unit,
    val stockRow: (LinearLayout, WatchSymbol, String, String?, Int, String?, View?) -> Unit,
    val heading: (String, String?) -> Unit,
    val toggle: (String, String, Boolean, (Boolean) -> Unit) -> Unit,
    val runTask: (String, () -> String) -> Unit,
    val rerender: () -> Unit,
    val openFocus: (WatchSymbol) -> Unit,
    val downloadBars: () -> Unit,
    val addBody: (View, LinearLayout.LayoutParams?) -> Unit,
    val primaryText: Int,
    val muted: Int,
    val upColor: Int,
    val downColor: Int,
    val fmt: (Number) -> String,
    val pct: (Double) -> String,
    val trendColor: (Double?) -> Int,
    val dp: (Int) -> Int,
)

internal data class StreakRow(
    val code: String, val name: String, val marketLabel: String,
    val close: Double, val changePct: Double?,
    val streakUp: Int, val streakDown: Int, val probability: Double?,
)

internal data class VolumeRow(
    val code: String, val name: String, val market: StockMarket,
    val close: Double, val changePct: Double?, val volume: Double, val value: Double,
)

internal data class Bwibbu(val pe: Double?, val pb: Double?, val yield: Double?)

internal data class FactorRow(
    val code: String, val name: String,
    val close: Double, val changePct: Double?,
    val pe: Double?, val pb: Double?, val yield: Double?,
    val mom20: Double?, val mom60: Double?, val mom120: Double?,
    val rsi14: Double?, val vsMa20: Double?, val vsMa60: Double?,
    val maxDrawdown: Double,
    val valueScore: Double?, val momentumScore: Double?,
    val riskScore: Double?, val composite: Double?,
)

internal data class EtfRow(
    val code: String, val name: String,
    val close: Double, val changePct: Double?, val category: String,
)

internal data class EtfLongRow(
    val code: String, val name: String,
    val close: Double, val changePct: Double?, val ret60: Double, val maxDrawdown: Double,
)

internal data class RecurringEvent(
    val kind: String, val date: LocalDate, val title: String, val detail: String,
)

internal object BoardsEnhance {
    // ---- UI 狀態（由 MainActivity 經 saveState／restoreState 存取） ----
    var rankTab = 0 // 0 漲跌排行（既有）・1 連漲榜・2 連空榜・3 成交量榜・4 成交金額榜・5 因子選股・6 ETF 瀏覽器
    var volumeMarket = StockMarket.LISTED
    var factorSort = 0 // 0 複合分數・1 本益比低→高・2 殖利率高→低・3 動能 20 日
    var etfCategory = "全部"
    var etfUp = true
    var calKind = 0 // 0 全部・1 法說會・2 公告・3 國內外事件

    // ---- 按需抓取的快取（程序結束即消失，下次開頁重新下載） ----
    private var volumeRows: List<VolumeRow> = emptyList()
    private var volumeDate: LocalDate? = null
    private var volumeMarketCached: StockMarket? = null
    private var bwibbuByCode: Map<String, Bwibbu> = emptyMap()
    private var bwibbuDate: LocalDate? = null
    private var turnoverSeries: List<Pair<LocalDate, Double>> = emptyList()

    fun saveState(out: Bundle) {
        out.putInt("boards_rankTab", rankTab)
        out.putString("boards_volumeMarket", volumeMarket.name)
        out.putInt("boards_factorSort", factorSort)
        out.putString("boards_etfCategory", etfCategory)
        out.putBoolean("boards_etfUp", etfUp)
        out.putInt("boards_calKind", calKind)
    }

    fun restoreState(saved: Bundle?) {
        if (saved == null) return
        rankTab = saved.getInt("boards_rankTab", 0)
        volumeMarket = StockMarket.entries.find { it.name == saved.getString("boards_volumeMarket") }
            ?: StockMarket.LISTED
        factorSort = saved.getInt("boards_factorSort", 0)
        etfCategory = saved.getString("boards_etfCategory") ?: "全部"
        etfUp = saved.getBoolean("boards_etfUp", true)
        calKind = saved.getInt("boards_calKind", 0)
    }

    private val ETF_CATEGORIES = listOf("全部", "市值型", "高股息", "債券", "海外", "主題", "槓桿反向")
    private val WEEKDAYS = listOf("日", "一", "二", "三", "四", "五", "六")

    private fun clamp(value: Double, low: Double, high: Double) = max(low, min(high, value))
    private fun fmt1(value: Double): String = String.format(Locale.TAIWAN, "%.1f", value)
    private fun num(value: Double?): String =
        if (value == null) "—" else String.format(Locale.TAIWAN, "%.2f", value)

    fun weekdayLabel(date: LocalDate): String = WEEKDAYS[date.dayOfWeek.value % 7]

    /** 加權指數近 1 日漲跌幅（本機日線最後兩根收盤價）。 */
    fun taiexChange1d(store: MarketStore): Double? {
        val bars = store.bars()
        if (bars.size < 2) return null
        val prev = bars[bars.size - 2].close
        return if (prev > 0) (bars.last().close / prev - 1) * 100 else null
    }

    // ------------------------------------------------------------------
    // 連漲／連空榜：與 Muse 版同一套模型
    // 基礎機率＝近 40 日上漲比例；5 日動能每 +1% 加 1.5 點（上限 ±6）、
    // 月線乖離每 +1% 加 1 點（上限 ±5）；機率限 5%–95%。
    // 全市場版需 66 日逐檔歷史，手機沒有；此處範圍限持股＋觀察股（含美股觀察），
    // 以本機已下載的個股日線計算。
    // ------------------------------------------------------------------
    fun streakProbability(bars: List<Bar>): Double? {
        if (bars.size < 41) return null
        val closes = bars.map { it.close }
        val base = closes.zipWithNext { a, b -> b > a }.takeLast(40).count { it } / 40.0 * 100
        val last = closes.last()
        val mom5 = (last / closes[closes.size - 6] - 1) * 100
        val ma20 = closes.takeLast(20).average()
        val dev = (last / ma20 - 1) * 100
        return clamp(base + clamp(mom5 * 1.5, -6.0, 6.0) + clamp(dev, -5.0, 5.0), 5.0, 95.0)
    }

    fun streakBoards(store: MarketStore): Pair<List<StreakRow>, List<StreakRow>> {
        val universe = linkedMapOf<String, Pair<String, String>>()
        for (holding in store.holdings()) {
            universe[holding.code] = holding.name to (store.quote(holding.code)?.market?.label ?: "上市")
        }
        for (watched in store.watchlist()) {
            universe[watched.code] = watched.name to (store.quote(watched.code)?.market?.label ?: "上市")
        }
        for ((symbol, name) in StockHistory.US_WATCH) {
            universe[symbol] = name to "美股"
        }
        val rows = universe.mapNotNull { (code, info) ->
            val (name, marketLabel) = info
            val bars = store.stockBars(code).sortedBy { it.date }
            if (bars.size < 3) return@mapNotNull null
            val closes = bars.map { it.close }
            var up = 0
            var index = closes.size - 1
            while (index > 0 && closes[index] > closes[index - 1]) {
                up++
                index--
            }
            var down = 0
            index = closes.size - 1
            while (index > 0 && closes[index] < closes[index - 1]) {
                down++
                index--
            }
            val last = closes.last()
            val prev = closes[closes.size - 2]
            val changePct = if (prev > 0) (last / prev - 1) * 100 else null
            StreakRow(code, name, marketLabel, last, changePct, up, down, streakProbability(bars))
        }
        val upRows = rows.filter { it.streakUp >= 2 }
            .sortedWith(compareByDescending<StreakRow> { it.probability ?: -1.0 }.thenByDescending { it.streakUp })
        val downRows = rows.filter { it.streakDown >= 2 }
            .sortedWith(compareBy<StreakRow> { it.probability ?: 999.0 }.thenByDescending { it.streakDown })
        return upRows to downRows
    }

    // ------------------------------------------------------------------
    // 成交量榜／成交金額榜：逐日行情表本機收盤表沒有量能欄位，
    // 向證交所 MI_INDEX（上市）與櫃買 dailyQuotes（上櫃）按需抓取，
    // 欄位以名稱對照（與 MarketSync.dailyClosingTable 同一套寫法），
    // 抓不到欄位時回傳空清單、由 UI 顯示原因，不編造數字。
    // ------------------------------------------------------------------
    fun refreshVolume(market: StockMarket, date: LocalDate): String {
        val rows = runCatching { fetchVolume(market, date) }.getOrNull()
            ?: return "成交量榜暫時無法取得，請稍後再試。"
        if (rows.isEmpty()) return "該日無收盤成交量資料，請先更新行情。"
        volumeRows = rows
        volumeDate = date
        volumeMarketCached = market
        return "已下載 ${rows.size} 檔 ${date}成交量榜。"
    }

    private fun fetchVolume(market: StockMarket, date: LocalDate): List<VolumeRow> {
        val listed = market == StockMarket.LISTED
        val url = if (listed) {
            "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${date.format(DateTimeFormatter.BASIC_ISO_DATE)}&type=ALLBUT0999&response=json"
        } else {
            "https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date=${date.toString().replace('-', '/')}&response=json"
        }
        val payload = JSONObject(MarketSync.readPublicJson(url))
        if (!payload.optString("stat").equals("ok", ignoreCase = true)) return emptyList()
        if (MarketSync.marketDate(payload.optString("date")) != date) return emptyList()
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
            val close = MarketSync.number(row.optString(closeColumn))?.takeIf { it > 0 }
                ?: return@mapNotNull null
            val volume = MarketSync.number(row.optString(volumeColumn)) ?: return@mapNotNull null
            val value = MarketSync.number(row.optString(valueColumn)) ?: return@mapNotNull null
            val change = MarketSync.number(row.optString(changeColumn).replace('−', '-'))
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

    // ------------------------------------------------------------------
    // 因子選股：價值因子取 BWIBBU_ALL（證交所公開彙總，僅含個股）；
    // 動能／技術／風險因子取本機個股日線。品質與成長因子無財報來源，
    // 新聞情緒無 AI 評分來源，股息殖利率需近一年配息歷史（本機行事曆
    // 只存未來除權息預告），皆不參與計分。
    // ------------------------------------------------------------------
    fun refreshBwibbu(): String {
        val parsed = runCatching { fetchBwibbu() }.getOrNull()
            ?: return "本益比與殖利率暫時無法取得，請稍後再試。"
        if (parsed.second.isEmpty()) return "本益比與殖利率暫時無法取得，請稍後再試。"
        bwibbuDate = parsed.first
        bwibbuByCode = parsed.second
        return "已下載本益比與殖利率${parsed.first?.let { "（$it）" }.orEmpty()}，共 ${parsed.second.size} 檔。"
    }

    private fun fetchBwibbu(): Pair<LocalDate?, Map<String, Bwibbu>> {
        val rows = JSONArray(MarketSync.readPublicJson(
            "https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL"))
        val byCode = mutableMapOf<String, Bwibbu>()
        var date: LocalDate? = null
        for (index in 0 until rows.length()) {
            val row = rows.optJSONObject(index) ?: continue
            val code = row.optString("Code").trim()
            if (code.isEmpty()) continue
            if (date == null) date = MarketSync.marketDate(row.optString("Date"))
            byCode[code] = Bwibbu(
                MarketSync.number(row.optString("PEratio")),
                MarketSync.number(row.optString("PBratio")),
                MarketSync.number(row.optString("DividendYield")),
            )
        }
        return date to byCode
    }

    /** RSI（14）：近 14 個交易日漲跌平均的簡化版（Cutler 算法）。 */
    private fun rsi14(closes: List<Double>): Double? {
        if (closes.size < 15) return null
        var gain = 0.0
        var loss = 0.0
        for (delta in closes.takeLast(15).zipWithNext { a, b -> b - a }) {
            if (delta > 0) gain += delta else loss -= delta
        }
        val avgGain = gain / 14
        val avgLoss = loss / 14
        return when {
            avgLoss == 0.0 -> if (avgGain == 0.0) 50.0 else 100.0
            else -> 100 - 100 / (1 + avgGain / avgLoss)
        }
    }

    fun factorRows(store: MarketStore): List<FactorRow> {
        val codes = (store.holdings().map { it.code } + store.watchlist().map { it.code }).distinct()
        val raws = codes.mapNotNull { code ->
            val quote = store.quote(code) ?: return@mapNotNull null
            if (quote.market != StockMarket.LISTED) return@mapNotNull null
            val bars = store.stockBars(code).sortedBy { it.date }
            if (bars.size < 21) return@mapNotNull null
            val closes = bars.map { it.close }
            val last = closes.last()
            val prev = closes[closes.size - 2]
            val changePct = if (prev > 0) (last / prev - 1) * 100 else null
            fun mom(sessions: Int) =
                if (closes.size > sessions) (last / closes[closes.size - 1 - sessions] - 1) * 100 else null
            fun ma(sessions: Int) =
                if (closes.size >= sessions) closes.takeLast(sessions).average() else null
            val ma20 = ma(20)
            val ma60 = ma(60)
            val bw = bwibbuByCode[code]
            var peak = closes.first()
            var maxDrawdown = 0.0
            for (close in closes) {
                if (close > peak) peak = close
                val drawdown = (peak - close) / peak * 100
                if (drawdown > maxDrawdown) maxDrawdown = drawdown
            }
            FactorRow(code, quote.name, last, changePct, bw?.pe, bw?.pb, bw?.yield,
                mom(20), mom(60), mom(120), rsi14(closes),
                ma20?.let { (last / it - 1) * 100 }, ma60?.let { (last / it - 1) * 100 },
                maxDrawdown, null, null, null, null)
        }
        fun score(values: List<Double?>, value: Double?, lowerBetter: Boolean): Double? {
            if (value == null) return null
            val peers = values.filterNotNull()
            if (peers.size < 2) return null
            val better = if (lowerBetter) peers.count { it > value } else peers.count { it < value }
            return better.toDouble() / (peers.size - 1) * 100
        }
        val peList = raws.map { it.pe }
        val pbList = raws.map { it.pb }
        val yieldList = raws.map { it.yield }
        val mom20List = raws.map { it.mom20 }
        val mom60List = raws.map { it.mom60 }
        val mom120List = raws.map { it.mom120 }
        val drawdownList = raws.map { it.maxDrawdown }
        return raws.map { row ->
            val valueScore = listOf(
                score(peList, row.pe, true),
                score(pbList, row.pb, true),
                score(yieldList, row.yield, false),
            ).filterNotNull().let { if (it.isEmpty()) null else it.average() }
            val momentumScore = listOf(
                score(mom20List, row.mom20, false),
                score(mom60List, row.mom60, false),
                score(mom120List, row.mom120, false),
            ).filterNotNull().let { if (it.isEmpty()) null else it.average() }
            val riskScore = score(drawdownList, row.maxDrawdown, true)
            val weighted = listOfNotNull(
                valueScore?.let { it to 40.0 },
                momentumScore?.let { it to 40.0 },
                riskScore?.let { it to 20.0 },
            )
            val composite = if (weighted.isEmpty()) null
            else weighted.sumOf { it.first * it.second } / weighted.sumOf { it.second }
            row.copy(valueScore = valueScore, momentumScore = momentumScore,
                riskScore = riskScore, composite = composite)
        }
    }

    // ------------------------------------------------------------------
    // ETF 瀏覽器：上市 ETF＝收盤行情中代號 00 開頭者（與 Muse 版同一規則）；
    // 類別依基金名稱關鍵字歸類（交易所行情來源無類別欄位，規則與 Muse 版相同）。
    // 規模需發行單位數、殖利率與折溢價無官方彙總來源，故不列。
    // ------------------------------------------------------------------
    fun etfCategory(name: String): String = when {
        listOf("債", "公債", "公司債", "投等債", "金融債", "美債").any { name.contains(it) } -> "債券"
        listOf("正2", "反1", "反向", "槓桿").any { name.contains(it) } -> "槓桿反向"
        listOf("高股息", "高息", "優利", "股息").any { name.contains(it) } -> "高股息"
        listOf("S&P", "NASDAQ", "那斯達克", "道瓊", "美國", "日本", "日經", "印度", "越南",
            "中國", "A50", "韓國", "KOSPI", "全球", "歐洲", "新興", "MSCI", "富時", "標普",
            "費城", "羅素").any { name.contains(it) } -> "海外"
        listOf("半導體", "電動車", "5G", "AI", "科技", "生技", "綠能", "ESG", "永續", "智能",
            "機器人", "資安", "雲端", "未來", "特選", "動能", "成長", "收益").any { name.contains(it) } -> "主題"
        else -> "市值型"
    }

    fun etfRows(store: MarketStore): List<EtfRow> =
        store.latestQuotes(StockMarket.LISTED).filter { it.code.startsWith("00") }.map { quote ->
            EtfRow(quote.code, quote.name, quote.close, quote.changePct, etfCategory(quote.name))
        }

    /** 持股與觀察股中的 ETF，取 60 日漲跌與歷史最大跌幅作為長期參考。 */
    fun etfLongRows(store: MarketStore): List<EtfLongRow> {
        val codes = (store.holdings().map { it.code } + store.watchlist().map { it.code }).distinct()
        return codes.mapNotNull { code ->
            val quote = store.quote(code) ?: return@mapNotNull null
            if (!quote.code.startsWith("00")) return@mapNotNull null
            val bars = store.stockBars(code).sortedBy { it.date }
            if (bars.size < 61) return@mapNotNull null
            val closes = bars.map { it.close }
            val last = closes.last()
            val ret60 = (last / closes[closes.size - 61] - 1) * 100
            var peak = closes.first()
            var maxDrawdown = 0.0
            for (close in closes) {
                if (close > peak) peak = close
                val drawdown = (peak - close) / peak * 100
                if (drawdown > maxDrawdown) maxDrawdown = drawdown
            }
            val prev = closes[closes.size - 2]
            val changePct = if (prev > 0) (last / prev - 1) * 100 else null
            EtfLongRow(code, quote.name, last, changePct, ret60, maxDrawdown)
        }.sortedByDescending { it.ret60 }
    }

    // ------------------------------------------------------------------
    // 資金流向：板塊別需三大法人 T86 報表，手機未同步；此處以證交所
    // FMTQIK 上市成交值序列呈現（與 MarketSync 現有抓取同一端點與欄位）。
    // ------------------------------------------------------------------
    fun refreshTurnover(): String {
        val series = runCatching { fetchTurnover() }.getOrNull()
            ?: return "成交值變化暫時無法取得，請稍後再試。"
        if (series.isEmpty()) return "成交值變化暫時無法取得，請稍後再試。"
        turnoverSeries = series
        return "已下載上市成交值（${series.first().first} 至 ${series.last().first}，共 ${series.size} 個交易日）。"
    }

    private fun fetchTurnover(): List<Pair<LocalDate, Double>> {
        val today = taipeiToday()
        val months = listOf(YearMonth.from(today), YearMonth.from(today).minusMonths(1))
        val values = months.flatMap { month ->
            val param = month.atDay(1).toString().replace("-", "")
            val rows = JSONObject(MarketSync.readPublicJson(
                "https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?date=$param&response=json"))
                .optJSONArray("data") ?: return@flatMap emptyList<Pair<LocalDate, Double>>()
            (0 until rows.length()).mapNotNull { index ->
                val row = rows.optJSONArray(index) ?: return@mapNotNull null
                val date = MarketSync.marketDate(row.optString(0))
                val amount = MarketSync.number(row.optString(2))
                if (date != null && date <= today && amount != null && amount >= 0) date to amount else null
            }
        }
        return values.distinctBy { it.first }.sortedBy { it.first }
    }

    // ------------------------------------------------------------------
    // 行事曆：法說會取本機持股公告（公開資訊觀測站重大訊息）中含
    // 「法說」或「法人說明會」者；國內外重要事件取固定規則推算的循環事件。
    // ------------------------------------------------------------------
    fun recurringEvents(from: LocalDate, months: Int = 3): List<RecurringEvent> {
        val out = mutableListOf<RecurringEvent>()
        var month = YearMonth.from(from)
        repeat(months) {
            val settle = month.atDay(1).with(TemporalAdjusters.dayOfWeekInMonth(3, DayOfWeek.WEDNESDAY))
            if (settle >= from) {
                out += RecurringEvent("國內市場", settle, "台指期結算日",
                    "每月第三個週三・期貨與選擇權月合約最後交易日")
            }
            val payrolls = month.atDay(1).with(TemporalAdjusters.dayOfWeekInMonth(1, DayOfWeek.FRIDAY))
            if (payrolls >= from) {
                out += RecurringEvent("國際事件", payrolls, "美國非農就業公布",
                    "慣例為每月第一個週五・台北時間 20:30・實際日期以美國勞工統計局公告為準")
            }
            month = month.plusMonths(1)
        }
        return out.sortedBy { it.date }
    }

    // ------------------------------------------------------------------
    // 繪製：排行分頁
    // ------------------------------------------------------------------
    private fun controlRow(ui: BoardsUi, labels: List<String>, selected: Int, onSelect: (Int) -> Unit) {
        val row = ui.row()
        labels.forEachIndexed { index, text ->
            row.addView(
                ui.control(text, index == selected) {
                    if (index != selected) {
                        onSelect(index)
                        ui.rerender()
                    }
                },
                LinearLayout.LayoutParams(0, -2, 1f).apply { if (index > 0) marginStart = ui.dp(8) },
            )
        }
        ui.addBody(row, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = ui.dp(10) })
    }

    fun renderRankTabs(ui: BoardsUi) {
        controlRow(ui, listOf("漲跌排行", "連漲榜", "連空榜", "成交量榜"), rankTab) { rankTab = it }
        controlRow(ui, listOf("成交金額榜", "因子選股", "ETF 瀏覽器"),
            if (rankTab >= 4) rankTab - 4 else -1) { rankTab = it + 4 }
    }

    fun renderRankTab(ui: BoardsUi) {
        when (rankTab) {
            1 -> renderStreakBoard(ui, up = true)
            2 -> renderStreakBoard(ui, up = false)
            3 -> renderVolumeBoard(ui, byValue = false)
            4 -> renderVolumeBoard(ui, byValue = true)
            5 -> renderFactorScreener(ui)
            6 -> renderEtfBrowser(ui)
        }
    }

    fun renderStreakBoard(ui: BoardsUi, up: Boolean) {
        val (upRows, downRows) = streakBoards(ui.store)
        val rows = if (up) upRows else downRows
        val indexPct = taiexChange1d(ui.store)
        ui.heading(
            if (up) "連漲榜" else "連空榜",
            "持股與觀察股・連續漲跌 ≥ 2 天・模型機率為估計值，不是保證",
        )
        ui.action("下載持股與觀察股日線") { ui.downloadBars() }
        ui.card(if (up) "連漲榜・依模型次日上漲機率排序" else "連空榜・依模型次日上漲機率由低到高") {
            if (rows.isEmpty()) {
                addView(ui.label(
                    "目前沒有連續${if (up) "上漲" else "下跌"} ≥ 2 天且日線足夠的持股或觀察股。",
                    15, ui.muted))
                addView(ui.label("全市場連漲／連空榜需彙整近 66 個交易日全市場逐檔行情，手機未接該彙整來源。", 13, ui.muted))
            }
            rows.take(20).forEach { row ->
                val streak = if (up) row.streakUp else row.streakDown
                val prob = row.probability?.let { "${fmt1(it)}%" } ?: "—"
                val relative = if (row.changePct != null && indexPct != null) {
                    " · 相對大盤 ${ui.pct(row.changePct - indexPct)}"
                } else {
                    ""
                }
                val detail = "連續${if (up) "上漲" else "下跌"} $streak 天 · 次日上漲機率 $prob$relative\n${row.marketLabel}"
                ui.stockRow(this, WatchSymbol(row.code, row.name), ui.fmt(row.close),
                    row.changePct?.let(ui.pct), ui.trendColor(row.changePct), detail)
            }
        }
        ui.card("模型方法") {
            addView(ui.label("基礎機率＝個股近 40 日上漲比例；5 日動能每 +1% 加 1.5 點（上限 ±6）、月線乖離每 +1% 加 1 點（上限 ±5）；機率限 5%–95%。", 13, ui.muted))
            addView(ui.label("與 Muse 版同一套公開方法；連空榜提醒持有者留意風險，不是放空建議。", 13, ui.muted))
        }
    }

    fun renderVolumeBoard(ui: BoardsUi, byValue: Boolean) {
        val market = volumeMarket
        val latest = ui.store.latestQuotes(market).firstOrNull()
        ui.heading(
            if (byValue) "成交金額榜" else "成交量榜",
            latest?.let { "${it.date} · ${market.label}收盤" } ?: "請先更新行情",
        )
        ui.toggle(StockMarket.LISTED.label, StockMarket.OTC.label, market == StockMarket.LISTED) {
            volumeMarket = if (it) StockMarket.LISTED else StockMarket.OTC
            ui.rerender()
        }
        val cached = volumeRows.takeIf {
            it.isNotEmpty() && volumeDate == latest?.date && volumeMarketCached == market
        }
        if (cached == null) {
            ui.card("尚未下載本榜") {
                addView(ui.label("成交量與成交金額不在本機收盤行情表內，需向證交所／櫃買中心逐日行情另外抓取。", 15, ui.muted))
            }
            ui.action("下載${market.label}成交量榜（${latest?.date ?: "最新收盤日"}）") {
                ui.runTask("正在下載成交量榜…") {
                    if (latest == null) "請先更新行情。" else refreshVolume(market, latest.date)
                }
            }
            return
        }
        val sorted = if (byValue) cached.sortedByDescending { it.value }
        else cached.sortedByDescending { it.volume }
        ui.card("${if (byValue) "成交金額" else "成交量"}前 20 · ${volumeDate}") {
            sorted.take(20).forEach { row ->
                val detail = "成交量 ${ui.fmt(row.volume.toLong())} 股 · 成交金額 ${ui.fmt(row.value / 100_000_000)} 億"
                ui.stockRow(this, WatchSymbol(row.code, row.name), ui.fmt(row.close),
                    row.changePct?.let(ui.pct), ui.trendColor(row.changePct), detail)
            }
        }
        ui.action("重新下載成交量榜") {
            ui.runTask("正在下載成交量榜…") {
                if (latest == null) "請先更新行情。" else refreshVolume(market, latest.date)
            }
        }
    }

    fun renderFactorScreener(ui: BoardsUi) {
        ui.heading("因子選股", "持股與觀察股（上市）・本地可算因子・不給買賣建議")
        ui.card("篩選說明") {
            addView(ui.label("價值＝本益比（越低越好）、股價淨值比（越低越好）、殖利率（越高越好）；動能＝20／60／120 日報酬；風險＝歷史最大跌幅（越小越好）。", 13, ui.muted))
            addView(ui.label("各家族以橫斷面百分位排名（0–100），複合分數＝價值 40%、動能 40%、風險 20% 加權平均；缺失家族不計入、權重重新歸一化。品質與成長因子無財報來源，不參與計分。", 13, ui.muted))
        }
        controlRow(ui, listOf("複合分數", "本益比低→高", "殖利率高→低", "動能 20 日"), factorSort) {
            factorSort = it
        }
        if (bwibbuByCode.isEmpty()) {
            ui.card("尚未下載本益比與殖利率") {
                addView(ui.label("價值因子需證交所 BWIBBU 彙總（本益比、股價淨值比、殖利率）；未下載時只顯示動能與風險因子。", 15, ui.muted))
            }
            ui.action("下載本益比與殖利率") {
                ui.runTask("正在下載本益比與殖利率…") { refreshBwibbu() }
            }
        } else {
            ui.card("價值因子資料") {
                addView(ui.label(
                    "BWIBBU ${bwibbuDate ?: "—"}・共 ${bwibbuByCode.size} 檔", 14, ui.muted))
            }
            ui.action("重新下載本益比與殖利率") {
                ui.runTask("正在下載本益比與殖利率…") { refreshBwibbu() }
            }
        }
        val rows = factorRows(ui.store)
        if (rows.isEmpty()) {
            ui.card("尚無可計算的個股") {
                addView(ui.label("持股與觀察股（上市）需要至少 21 個交易日的本機日線才能計算因子。", 15, ui.muted))
            }
            ui.action("下載持股與觀察股日線") { ui.downloadBars() }
            return
        }
        val sorted = when (factorSort) {
            1 -> rows.sortedWith(compareBy<FactorRow> { it.pe ?: Double.MAX_VALUE })
            2 -> rows.sortedWith(compareByDescending<FactorRow> { it.yield ?: -1.0 })
            3 -> rows.sortedWith(compareByDescending<FactorRow> { it.mom20 ?: -Double.MAX_VALUE })
            else -> rows.sortedWith(compareByDescending<FactorRow> { it.composite ?: -1.0 })
        }
        ui.card("因子選股・共 ${rows.size} 檔有日線") {
            sorted.take(20).forEach { row ->
                val line1 = "複合 ${row.composite?.let(::fmt1) ?: "—"} 分 · 價值 " +
                    "${row.valueScore?.let(::fmt1) ?: "—"}／動能 ${row.momentumScore?.let(::fmt1) ?: "—"}／風險 ${row.riskScore?.let(::fmt1) ?: "—"}"
                val line2 = "PE ${num(row.pe)} · PB ${num(row.pb)} · 殖利率 " +
                    "${row.yield?.let { "${num(it)}%" } ?: "—"} · 動能20 ${row.mom20?.let(ui.pct) ?: "—"} · RSI ${row.rsi14?.let(::fmt1) ?: "—"}"
                ui.stockRow(this, WatchSymbol(row.code, row.name), ui.fmt(row.close),
                    row.changePct?.let(ui.pct), ui.trendColor(row.changePct), "$line1\n$line2")
            }
        }
    }

    fun renderEtfBrowser(ui: BoardsUi) {
        val latest = ui.store.latestQuotes(StockMarket.LISTED).firstOrNull()
        ui.heading("ETF 瀏覽器", latest?.let { "${it.date} · 上市 ETF・證交所公開收盤資料" } ?: "請先更新行情")
        controlRow(ui, ETF_CATEGORIES, ETF_CATEGORIES.indexOf(etfCategory)) {
            etfCategory = ETF_CATEGORIES[it]
        }
        ui.toggle("漲幅", "跌幅", etfUp) {
            etfUp = it
            ui.rerender()
        }
        val etfs = etfRows(ui.store).filter { etfCategory == "全部" || it.category == etfCategory }
        val sorted = if (etfUp) {
            etfs.sortedByDescending { it.changePct ?: -Double.MAX_VALUE }
        } else {
            etfs.sortedBy { it.changePct ?: Double.MAX_VALUE }
        }
        ui.card("ETF・$etfCategory（${sorted.size} 檔）") {
            if (sorted.isEmpty()) addView(ui.label("此類別目前沒有符合的 ETF。", 15, ui.muted))
            sorted.take(30).forEach { row ->
                ui.stockRow(this, WatchSymbol(row.code, row.name), ui.fmt(row.close),
                    row.changePct?.let(ui.pct), ui.trendColor(row.changePct), "${row.category} · 上市")
            }
        }
        ui.card("長期參考・持股與觀察 ETF") {
            val longs = etfLongRows(ui.store)
            if (longs.isEmpty()) {
                addView(ui.label("持股與觀察股中沒有日線足夠（≥ 60 日）的 ETF。", 15, ui.muted))
            }
            longs.forEach { row ->
                val detail = "60 日漲跌 ${ui.pct(row.ret60)} · 最大跌幅 ${ui.pct(-row.maxDrawdown)}"
                ui.stockRow(this, WatchSymbol(row.code, row.name), ui.fmt(row.close),
                    row.changePct?.let(ui.pct), ui.trendColor(row.changePct), detail)
            }
        }
        ui.card("未列欄位說明") {
            addView(ui.label("規模、殖利率與折溢價：證交所殖利率彙總僅含個股、不含 ETF，規模需發行單位數、折溢價需逐檔淨值，官方無彙總來源，故不列。", 13, ui.muted))
            addView(ui.label("類別依基金名稱關鍵字歸類（交易所行情來源無類別欄位），規則與 Muse 版相同。", 13, ui.muted))
            addView(ui.label("「明日偏漲 ETF」需全市場模型計算，手機未接該彙整來源，故不列。", 13, ui.muted))
        }
    }

    // ------------------------------------------------------------------
    // 繪製：板塊
    // ------------------------------------------------------------------
    fun renderSectorRotation(ui: BoardsUi) {
        val sectors = ui.store.latestSectors()
        val indexPct = taiexChange1d(ui.store)
        val up = sectors.count { it.changePct > 0 }
        val down = sectors.count { it.changePct < 0 }
        val flat = sectors.size - up - down
        ui.card("輪動總覽・${sectors.firstOrNull()?.date ?: "—"}") {
            addView(ui.label("${sectors.size} 個類股・上漲 $up ・下跌 $down ・平盤 $flat",
                15, ui.primaryText, true))
            addView(ui.label(
                indexPct?.let { "加權指數近 1 日 ${ui.pct(it)}・相對大盤＝類股漲跌幅 − 加權指數漲跌幅" }
                    ?: "加權指數近 1 日漲跌待更新",
                13, ui.muted))
            addView(ui.label("依當日漲跌幅與 1 日相對強弱排序；5 日／20 日相對強弱與強弱分類需連續 20 日類股收盤歷史，本機僅提供最新一日，故不列。", 13, ui.muted))
        }
        ui.card("類股輪動總表・當日") {
            sectors.forEach { sector ->
                val relative = indexPct?.let { sector.changePct - it }
                val entry = ui.row().apply {
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(0, ui.dp(9), 0, ui.dp(9))
                }
                entry.addView(ui.label(sector.name, 15, ui.primaryText, true),
                    LinearLayout.LayoutParams(0, -2, 1f))
                entry.addView(ui.label(relative?.let { "相對 ${ui.pct(it)}" } ?: "—", 13,
                    ui.trendColor(relative)).apply { setPadding(0, 0, ui.dp(10), 0) })
                entry.addView(ui.label(ui.fmt(sector.close), 14, ui.muted).apply {
                    setPadding(0, 0, ui.dp(10), 0)
                })
                entry.addView(ui.label(ui.pct(sector.changePct), 15,
                    ui.trendColor(sector.changePct), true))
                addView(entry)
            }
        }
        ui.card("未列項目") {
            addView(ui.label("領漲／領跌股需類股成分股對照表，手機無此資料。法人買賣超需三大法人 T86 報表，手機未同步。", 13, ui.muted))
        }
    }

    fun renderMoneyFlow(ui: BoardsUi) {
        ui.card("資金流向・大盤成交值變化") {
            val series = turnoverSeries
            if (series.isEmpty()) {
                addView(ui.label("板塊別資金流向需三大法人買賣超資料，手機未同步；此處以大盤成交值變化呈現。", 15, ui.muted))
            } else {
                val (lastDate, lastValue) = series.last()
                val before = series.dropLast(1)
                val avg5 = before.takeLast(5).map { it.second }.takeIf { it.size == 5 }?.average()
                val avg20 = before.takeLast(20).map { it.second }.takeIf { it.size == 20 }?.average()
                addView(ui.label("${lastDate} 上市成交值 ${ui.fmt(lastValue / 100_000_000)} 億",
                    16, ui.primaryText, true))
                addView(ui.label(
                    "前 5 日均 ${avg5?.let { "${ui.fmt(it / 100_000_000)} 億" } ?: "—"}" +
                        " · 前 20 日均 ${avg20?.let { "${ui.fmt(it / 100_000_000)} 億" } ?: "—"}",
                    14, ui.muted))
                val change = avg20?.let { (lastValue - it) / it * 100 }
                if (change != null) {
                    val verdict = when {
                        change > 10 -> "資金明顯活絡（較前 20 日均 +10% 以上）"
                        change < -10 -> "資金明顯萎縮（較前 20 日均 −10% 以下）"
                        else -> "資金平穩（較前 20 日均 ±10% 以內）"
                    }
                    addView(ui.label("今日較前 20 日均 ${ui.pct(change)}・$verdict",
                        15, ui.trendColor(change), true))
                } else {
                    addView(ui.label("成交值歷史不足 20 日，待同步累積後顯示變化。", 14, ui.muted))
                }
            }
            addView(ui.label("資料：證交所 FMTQIK 上市成交值・門檻 ±10% 為本頁自訂顯示規則。", 13, ui.muted))
        }
        ui.action("下載成交值變化") {
            ui.runTask("正在下載上市成交值…") { refreshTurnover() }
        }
    }

    // ------------------------------------------------------------------
    // 繪製：行事曆（接在既有除權息清單之後）
    // ------------------------------------------------------------------
    private fun announcementRow(ui: BoardsUi, parent: LinearLayout, item: MarketAnnouncement) {
        val name = ui.store.quote(item.code)?.name ?: item.code
        val time = item.time.takeIf { it.length == 6 }
            ?.let { "${it.take(2)}:${it.substring(2, 4)}" } ?: item.time
        val row = ui.column().apply {
            setPadding(0, ui.dp(8), 0, ui.dp(8))
            addView(ui.label("${item.code}  $name · ${item.date} $time", 12, ui.muted))
            addView(ui.label(item.subject, 15, ui.primaryText))
            setOnClickListener { ui.openFocus(WatchSymbol(item.code, name)) }
        }
        parent.addView(row)
    }

    fun renderCalendarExtra(ui: BoardsUi) {
        controlRow(ui, listOf("全部", "法說會", "公告", "國內外事件"), calKind) { calKind = it }
        val announcements = ui.store.holdingAnnouncements()
        if (calKind == 0 || calKind == 1) {
            val conferences = announcements.filter {
                it.subject.contains("法說") || it.subject.contains("法人說明會")
            }
            ui.card("法說會・持股") {
                if (conferences.isEmpty()) {
                    addView(ui.label("近 14 日持股公告中沒有法說會。", 15, ui.muted))
                    addView(ui.label("全市場法說會需公開資訊觀測站重大訊息全文彙整；本機公告查詢只提供持股範圍、最多 8 筆。", 13, ui.muted))
                }
                conferences.forEach { item -> announcementRow(ui, this, item) }
            }
        }
        if (calKind == 0 || calKind == 2) {
            ui.card("公告・持股") {
                if (announcements.isEmpty()) {
                    addView(ui.label("這台手機目前沒有已快取的持股公告。", 15, ui.muted))
                }
                announcements.forEach { item -> announcementRow(ui, this, item) }
            }
        }
        if (calKind == 0 || calKind == 3) {
            val events = recurringEvents(taipeiToday(), 3)
            ui.card("國內外重要事件・固定規則推算") {
                events.forEach { event ->
                    val row = ui.column().apply { setPadding(0, ui.dp(8), 0, ui.dp(8)) }
                    row.addView(ui.label(
                        "${event.date}（${weekdayLabel(event.date)}）・${event.title}",
                        15, ui.primaryText, true))
                    row.addView(ui.label(event.detail, 13, ui.muted))
                    addView(row)
                }
                addView(ui.label("聯準會、歐洲央行、日本銀行會議日期無固定規則，需官方行事曆；手機未接該來源，故不列出。事件如有異動，以各來源最新公告為準。", 13, ui.muted))
            }
        }
    }
}
