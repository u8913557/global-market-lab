package app.globalmarketlab.mobile

import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters
import java.util.Locale
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt
import org.json.JSONObject

/**
 * 排行／板塊／行事曆強化（Android 移植第二批）。
 *
 * 本檔只新增、不改既有檔。資料來源分三層，皆以本機可取得者為準：
 * 1. 本機資料庫（MarketStore 公開函式）：最新收盤、類股收盤、除權息預告、
 *    持股公告、加權日線、個股日線（stockBars）、上市成交值最新值。
 * 2. 背景同步進本機資料庫的序列（MarketSync.refresh，每 2 小時）：
 *    MI_INDEX ALLBUT0999（成交量／成交金額）、櫃買 dailyQuotes、
 *    BWIBBU_ALL（本益比／股價淨值比／殖利率）、FMTQIK（上市成交值序列）。
 *    UI 優先讀資料庫快取；快取為空或未同步時，開頁按需抓取仍保留為備援
 *    （refreshVolume／refreshBwibbu／refreshTurnover，抓到後亦寫回資料庫）。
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
    private val makeLabel: (String, Int, Int, Boolean) -> TextView,
    val column: () -> LinearLayout,
    val row: () -> LinearLayout,
    val control: (String, Boolean, () -> Unit) -> Button,
    val action: (String, () -> Unit) -> Unit,
    private val makeStockRow: (LinearLayout, WatchSymbol, String, String?, Int, String?, View?) -> Unit,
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
) {
    fun label(text: String, size: Int, color: Int, bold: Boolean = false) = makeLabel(text, size, color, bold)

    fun stockRow(parent: LinearLayout, symbol: WatchSymbol, price: String, change: String?, color: Int,
        detail: String?, trailing: View? = null) = makeStockRow(parent, symbol, price, change, color, detail, trailing)
}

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

// ------------------------------------------------------------------
// 美股排行／板塊／行事曆（a45）：Space getUsBoards／getUsSectors／
// getUsFactorScreener 的本機等價物。報價與計算都在本機：日線取已存的
// signal_bars（Yahoo 1 年 OHLC，燈號更新時寫入）與 stock_bars（收盤
// 價，方法六用），S&P 500 與板塊 ETF 日線同樣走 Yahoo、存 signal_bars。
// ------------------------------------------------------------------
internal data class UsFactRow(
    val symbol: String, val name: String, val date: LocalDate?,
    val close: Double, val changePct: Double?,
    val volume: Long?, val valueUsd: Double?,
    val yearHigh: Double?, val yearLow: Double?,
    val isYearHigh: Boolean, val isYearLow: Boolean, val sessions: Int,
    val light: SignalLightKind, val lightDate: LocalDate?,
)

internal data class UsStreakRow(
    val code: String, val name: String,
    val close: Double, val changePct: Double?,
    val streakUp: Int, val streakDown: Int, val probability: Double?,
    val light: SignalLightKind, val lightDate: LocalDate?,
)

internal data class UsValidation(
    val evalDays: Int,
    val upSamples: Int, val upHitRate: Double?, val upAvgExcess: Double?,
    val downSamples: Int, val downHitRate: Double?, val downAvgExcess: Double?,
)

internal data class UsSectorMember(
    val symbol: String, val name: String, val changePct: Double?,
    val light: SignalLightKind, val lightDate: LocalDate?,
)

internal data class UsSectorRow(
    val etf: String, val name: String, val close: Double?,
    val chg1d: Double?, val chg5d: Double?, val chg20d: Double?,
    val rs5: Double?, val rs20: Double?,
    val category: String, val members: List<UsSectorMember>,
)

internal data class UsSectorsResult(
    val tradeDate: LocalDate?,
    val benchmark1d: Double?, val benchmark5d: Double?, val benchmark20d: Double?,
    val strong: Int, val turningUp: Int, val turningDown: Int, val weak: Int,
    val rows: List<UsSectorRow>,
)

internal data class UsFactorRow(
    val symbol: String, val name: String,
    val close: Double, val changePct: Double?,
    val mom20: Double?, val mom60: Double?, val mom120: Double?,
    val atrPct: Double?, val hv20: Double?,
    val rsi14: Double?, val macdHist: Double?,
    val vsMa20: Double?, val vsMa60: Double?,
    val momentumScore: Double?, val volatilityScore: Double?, val technicalScore: Double?,
    val composite: Double?, val missing: List<String>,
)

/** 美股因子選股的中間列（複合分數計分前）。 */
internal data class UsFactorRaw(
    val symbol: String, val name: String, val close: Double, val changePct: Double?,
    val mom20: Double?, val mom60: Double?, val mom120: Double?,
    val atrPct: Double?, val hv20: Double?,
    val rsi14: Double?, val macdHist: Double?,
    val vsMa20: Double?, val vsMa60: Double?, val sessions: Int,
)

/** 美股行事曆事件（財報 known／除息 auto；與 MarketStore.us_calendar_events 對應）。 */
internal data class UsCalendarEvent(
    val date: LocalDate, val symbol: String, val name: String, val kind: String,
    val title: String, val detail: String, val source: String,
    val timeLabel: String, val origin: String,
)

internal object BoardsEnhance {
    // ---- UI 狀態（由 MainActivity 經 saveState／restoreState 存取） ----
    var rankTab = 0 // 0 漲跌排行（既有）・1 連漲榜・2 連空榜・3 成交量榜・4 成交金額榜・5 因子選股・6 ETF 瀏覽器
    var volumeMarket = StockMarket.LISTED
    var factorSort = 0 // 0 複合分數・1 本益比低→高・2 殖利率高→低・3 動能 20 日
    var etfCategory = "全部"
    var etfUp = true
    var calKind = 0 // 0 全部・1 法說會・2 公告・3 國內外事件
    // ---- 美股切換狀態（a45） ----
    var rankMarketUs = false // 排行頁：false 台股・true 美股
    var usFactTab = 0 // 美股事實榜：0 漲幅・1 跌幅・2 成交量・3 成交金額・4 一年新高・5 一年新低
    var usFactorSort = 0 // 美股因子選股：0 複合分數・1 動能 20 日・2 波動低→高・3 RSI 高→低
    var sectorMarketUs = false // 板塊頁：false 台股・true 美股
    var usSectorFilter = "全部" // 美股板塊分類篩選：全部／強勢／轉強／轉弱／弱勢

    // ---- 程序內快取（背景同步寫入資料庫為主；此為按需抓取的備援，程序結束即消失） ----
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
        out.putBoolean("boards_rankMarketUs", rankMarketUs)
        out.putInt("boards_usFactTab", usFactTab)
        out.putInt("boards_usFactorSort", usFactorSort)
        out.putBoolean("boards_sectorMarketUs", sectorMarketUs)
        out.putString("boards_usSectorFilter", usSectorFilter)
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
        rankMarketUs = saved.getBoolean("boards_rankMarketUs", false)
        usFactTab = saved.getInt("boards_usFactTab", 0)
        usFactorSort = saved.getInt("boards_usFactorSort", 0)
        sectorMarketUs = saved.getBoolean("boards_sectorMarketUs", false)
        usSectorFilter = saved.getString("boards_usSectorFilter") ?: "全部"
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
    fun streakProbability(bars: List<Bar>): Double? =
        streakProbabilityCloses(bars.map { it.close })

    /** 連漲／連空模型機率（收盤價版；與 Muse 版同一套公開方法）。 */
    private fun streakProbabilityCloses(closes: List<Double>): Double? {
        if (closes.size < 41) return null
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
    // 成交量榜／成交金額榜：背景同步（MarketSync.refresh）寫入資料庫，
    // UI 優先讀庫；此處 refreshVolume 只在快取為空時按需抓取（備援）。
    // ------------------------------------------------------------------
    // 按需抓取備援：背景同步尚未寫入快取時由 UI 手動下載，抓到後亦寫回資料庫。
    fun refreshVolume(store: MarketStore, market: StockMarket, date: LocalDate): String {
        val rows = runCatching { MarketSync.fetchVolume(market, date) }.getOrNull()
            ?: return "成交量榜暫時無法取得，請稍後再試。"
        if (rows.isEmpty()) return "該日無收盤成交量資料，請先更新行情。"
        volumeRows = rows
        volumeDate = date
        volumeMarketCached = market
        runCatching { store.putVolumeRows(market, date, rows) }
        return "已下載 ${rows.size} 檔 ${date}成交量榜。"
    }

    // ------------------------------------------------------------------
    // 因子選股：價值因子取 BWIBBU_ALL（證交所公開彙總，僅含個股）；
    // 動能／技術／風險因子取本機個股日線。品質與成長因子無財報來源，
    // 新聞情緒無 AI 評分來源，股息殖利率需近一年配息歷史（本機行事曆
    // 只存未來除權息預告），皆不參與計分。
    // ------------------------------------------------------------------
    // 按需抓取備援：背景同步尚未寫入快取時由 UI 手動下載，抓到後亦寫回資料庫。
    fun refreshBwibbu(store: MarketStore): String {
        val parsed = runCatching { MarketSync.fetchBwibbu() }.getOrNull()
            ?: return "本益比與殖利率暫時無法取得，請稍後再試。"
        if (parsed.second.isEmpty()) return "本益比與殖利率暫時無法取得，請稍後再試。"
        bwibbuDate = parsed.first
        bwibbuByCode = parsed.second
        runCatching { store.putBwibbu(parsed.first, parsed.second) }
        return "已下載本益比與殖利率${parsed.first?.let { "（$it）" }.orEmpty()}，共 ${parsed.second.size} 檔。"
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

    /** 價值因子來源：優先讀資料庫快取（背景同步寫入），未同步時用程序內快取。 */
    private fun bwibbuFor(store: MarketStore): Map<String, Bwibbu> {
        val cached = runCatching { store.bwibbu() }.getOrNull()
        return when {
            cached != null && cached.second.isNotEmpty() -> cached.second
            bwibbuByCode.isNotEmpty() -> bwibbuByCode
            else -> emptyMap()
        }
    }

    private fun bwibbuDateFor(store: MarketStore): LocalDate? {
        val cached = runCatching { store.bwibbu() }.getOrNull()
        return cached?.first ?: bwibbuDate
    }

    fun factorRows(store: MarketStore): List<FactorRow> {
        val codes = (store.holdings().map { it.code } + store.watchlist().map { it.code }).distinct()
        val bwibbu = bwibbuFor(store)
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
            val bw = bwibbu[code]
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
    // FMTQIK 上市成交值序列呈現（背景同步寫入 market_turnover，UI 優先讀庫）。
    // ------------------------------------------------------------------
    // 按需抓取備援：背景同步尚未寫入快取時由 UI 手動下載，抓到後亦寫回資料庫。
    fun refreshTurnover(store: MarketStore): String {
        val series = runCatching { MarketSync.fetchTurnoverSeries(taipeiToday()) }.getOrNull()
            ?: return "成交值變化暫時無法取得，請稍後再試。"
        if (series.isEmpty()) return "成交值變化暫時無法取得，請稍後再試。"
        turnoverSeries = series
        runCatching { store.putTurnover(series) }
        return "已下載上市成交值（${series.first().first} 至 ${series.last().first}，共 ${series.size} 個交易日）。"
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
        // 優先讀資料庫快取（背景同步寫入）；未同步時用程序內快取；都沒有才顯示下載入口。
        // 資料庫快取若非最新收盤日，仍照其日期顯示（背景同步每 2 小時會補上）。
        val dbBoard = runCatching { ui.store.volumeBoard(market) }.getOrNull()
        val dbRows = dbBoard?.second.orEmpty()
        val dbDate = dbBoard?.first
        val memRows = volumeRows.takeIf {
            it.isNotEmpty() && volumeDate == latest?.date && volumeMarketCached == market
        }
        val cached = when {
            dbRows.isNotEmpty() -> dbRows to dbDate
            memRows != null -> memRows to volumeDate
            else -> null
        }
        if (cached == null) {
            ui.card("尚未下載本榜") {
                addView(ui.label("背景同步尚未寫入本榜（每 2 小時更新一次），可手動下載一次。", 15, ui.muted))
            }
            ui.action("下載${market.label}成交量榜（${latest?.date ?: "最新收盤日"}）") {
                ui.runTask("正在下載成交量榜…") {
                    if (latest == null) "請先更新行情。" else refreshVolume(ui.store, market, latest.date)
                }
            }
            return
        }
        val (rows, boardDate) = cached
        val sorted = if (byValue) rows.sortedByDescending { it.value }
        else rows.sortedByDescending { it.volume }
        ui.card("${if (byValue) "成交金額" else "成交量"}前 20 · ${boardDate ?: volumeDate}") {
            sorted.take(20).forEach { row ->
                val detail = "成交量 ${ui.fmt(row.volume.toLong())} 股 · 成交金額 ${ui.fmt(row.value / 100_000_000)} 億"
                ui.stockRow(this, WatchSymbol(row.code, row.name), ui.fmt(row.close),
                    row.changePct?.let(ui.pct), ui.trendColor(row.changePct), detail)
            }
        }
        ui.action("重新下載成交量榜") {
            ui.runTask("正在下載成交量榜…") {
                if (latest == null) "請先更新行情。" else refreshVolume(ui.store, market, latest.date)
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
        val bwibbu = bwibbuFor(ui.store)
        if (bwibbu.isEmpty()) {
            ui.card("尚未下載本益比與殖利率") {
                addView(ui.label("價值因子需證交所 BWIBBU 彙總（本益比、股價淨值比、殖利率）；背景同步每 2 小時更新一次，未下載時只顯示動能與風險因子。", 15, ui.muted))
            }
            ui.action("下載本益比與殖利率") {
                ui.runTask("正在下載本益比與殖利率…") { refreshBwibbu(ui.store) }
            }
        } else {
            ui.card("價值因子資料") {
                addView(ui.label(
                    "BWIBBU ${bwibbuDateFor(ui.store) ?: "—"}・共 ${bwibbu.size} 檔", 14, ui.muted))
            }
            ui.action("重新下載本益比與殖利率") {
                ui.runTask("正在下載本益比與殖利率…") { refreshBwibbu(ui.store) }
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
            // 優先讀資料庫快取（背景同步寫入 market_turnover），未同步時用程序內快取。
            val dbSeries = runCatching { ui.store.turnoverSeries() }.getOrNull().orEmpty()
            val series = if (dbSeries.isNotEmpty()) dbSeries else turnoverSeries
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
            ui.runTask("正在下載上市成交值…") { refreshTurnover(ui.store) }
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

    // ==================================================================
    // 美股排行／板塊／行事曆（a45）：Space getUsBoards／getUsSectors／
    // getUsFactorScreener 的本機等價物（同一套模型、同一套分類規則，
    // 驗證基準改 S&P 500）。資料來源：signal_bars（Yahoo 1 年 OHLC，
    // 燈號更新時寫入）＋ stock_bars（收盤價，方法六用）；S&P 500 與
    // 11 檔板塊 ETF 日線同樣走 Yahoo、存 signal_bars（代號 ^GSPC 與
    // ETF 代號，不在燈號池內，不影響燈號計算）。
    // ==================================================================

    private const val US_YAHOO_UA =
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
    private const val US_SPX_CODE = "^GSPC"
    private const val US_SPX_YAHOO = "%5EGSPC"

    /** 11 檔 GICS 板塊 SPDR ETF（Space US_SECTOR_DEFS 原樣）與對照進去的觀察股。 */
    val US_SECTOR_DEFS: List<Triple<String, String, List<String>>> = listOf(
        Triple("XLK", "科技", listOf("NVDA", "QCOM", "AMD", "AVGO", "TSM", "MSFT", "AAPL", "FTNT")),
        Triple("XLC", "通訊服務", listOf("GOOGL", "META")),
        Triple("XLY", "非必需消費", listOf("AMZN", "TSLA")),
        Triple("XLV", "醫療", listOf("BIIB")),
        Triple("XLF", "金融", emptyList()),
        Triple("XLE", "能源", emptyList()),
        Triple("XLB", "原物料", emptyList()),
        Triple("XLI", "工業", emptyList()),
        Triple("XLU", "公用", emptyList()),
        Triple("XLP", "必需消費", emptyList()),
        Triple("XLRE", "房地產", emptyList()),
    )

    fun usSectorCategoryLabel(category: String): String = when (category) {
        "strong" -> "強勢"
        "turningUp" -> "轉強"
        "turningDown" -> "轉弱"
        "weak" -> "弱勢"
        else -> "待確認"
    }

    // ---- 程序內快取（a45；S&P 500／ETF／成交量皆為按需抓取，程序結束即消失；
    //      S&P 500 與 ETF 的 OHLC 另存 signal_bars，下次開頁不用重抓） ----
    private var usSpxBarsCache: List<Bar> = emptyList()
    private var usSectorEtfCache: Map<String, List<Bar>> = emptyMap()
    private var usVolumeCache: Map<String, Long> = emptyMap()
    private var usVolumeDateCache: LocalDate? = null
    private var usCalendarSeeded = false

    /** 一檔美股的日線 OHLC：優先 signal_bars，未存時退回 stock_bars 收盤價。 */
    private fun usBars(store: MarketStore, symbol: String): List<Bar> {
        val signal = store.signalBars(symbol)
        if (signal.isNotEmpty()) return signal
        return store.stockBars(symbol)
    }

    /** 美股 13 檔的燈號（本機已存日線即算，10 分鐘記憶體快取；與觀察名單頁同一份）。 */
    fun usLights(store: MarketStore): Map<String, SignalLights.LightRow> =
        SignalLights.cachedLights(store, SignalLights.MARKET_US).associateBy { it.symbol }

    /** S&P 500 日線：程序內快取 → 已存 signal_bars → 空（呼叫端顯示資料不足）。 */
    private fun usSpxBars(store: MarketStore): List<Bar> {
        if (usSpxBarsCache.isNotEmpty()) return usSpxBarsCache
        val stored = store.signalBars(US_SPX_CODE)
        if (stored.isNotEmpty()) usSpxBarsCache = stored
        return usSpxBarsCache
    }

    /** 一檔板塊 ETF 日線：程序內快取 → 已存 signal_bars → 空。 */
    private fun usEtfBars(store: MarketStore, etf: String): List<Bar> {
        usSectorEtfCache[etf]?.takeIf { it.isNotEmpty() }?.let { return it }
        val stored = store.signalBars(etf)
        if (stored.isNotEmpty()) usSectorEtfCache += etf to stored
        return stored
    }

    private fun pctBack(closes: List<Double>, back: Int): Double? {
        if (closes.size <= back) return null
        val base = closes[closes.size - 1 - back]
        val last = closes.last()
        return if (base > 0) (last / base - 1) * 100 else null
    }

    private fun round1(value: Double): Double = Math.round(value * 10) / 10.0
    private fun round2(value: Double): Double = Math.round(value * 100) / 100.0

    private fun streakAt(closes: List<Double>, t: Int): Pair<Int, Int> {
        var up = 0
        var i = t
        while (i > 0 && closes[i] > closes[i - 1]) {
            up++
            i--
        }
        var down = 0
        i = t
        while (i > 0 && closes[i] < closes[i - 1]) {
            down++
            i--
        }
        return up to down
    }

    // ------------------------------------------------------------------
    // 美股事實榜（Space getUsBoards.facts）：漲幅／跌幅／成交量／成交金額
    // （美元）／一年新高新低；每行附訊號燈（方法六下週預測由頁面另取）。
    // 連買／連賣／融資無美股法人與融資資料，不提供（頁面明示）。
    // ------------------------------------------------------------------
    fun usFacts(store: MarketStore): List<UsFactRow> {
        val lights = usLights(store)
        return StockHistory.US_WATCH.mapNotNull { (symbol, name) ->
            val bars = usBars(store, symbol)
            if (bars.isEmpty()) return@mapNotNull null
            val closes = bars.map { it.close }
            val last = bars.last()
            val prev = bars.getOrNull(bars.size - 2)
            val changePct =
                if (prev != null && prev.close > 0) (last.close / prev.close - 1) * 100 else null
            val prior = bars.dropLast(1)
            val yearHigh = prior.mapNotNull { it.high }.maxOrNull()
            val yearLow = prior.mapNotNull { it.low }.minOrNull()
            val volume = usVolumeCache[symbol]
            val light = lights[symbol]
            UsFactRow(
                symbol = symbol, name = name, date = last.date,
                close = last.close, changePct = changePct,
                volume = volume,
                valueUsd = volume?.let { it * last.close },
                yearHigh = yearHigh, yearLow = yearLow,
                isYearHigh = yearHigh != null && last.close >= yearHigh,
                isYearLow = yearLow != null && last.close <= yearLow,
                sessions = bars.size,
                light = light?.result?.light ?: SignalLightKind.INSUFFICIENT,
                lightDate = light?.result?.date,
            )
        }
    }

    /** 美股事實榜的最新交易日（美東）。 */
    fun usFactsTradeDate(store: MarketStore): LocalDate? =
        StockHistory.US_WATCH.mapNotNull { (symbol, _) -> usBars(store, symbol).lastOrNull()?.date }.maxOrNull()

    // ------------------------------------------------------------------
    // 美股連漲／連空榜（Space getUsBoards.up／down）：與台股同一套模型，
    // 基準改 S&P 500；台股版 streakBoards 另見上方（排行頁台股模式會
    // 濾掉美股，避免兩邊重複）。
    // ------------------------------------------------------------------
    fun usStreakBoards(store: MarketStore): Pair<List<UsStreakRow>, List<UsStreakRow>> {
        val lights = usLights(store)
        val rows = StockHistory.US_WATCH.mapNotNull { (symbol, name) ->
            val bars = usBars(store, symbol)
            if (bars.size < 3) return@mapNotNull null
            val closes = bars.map { it.close }
            val (up, down) = streakAt(closes, closes.size - 1)
            val last = closes.last()
            val prev = closes[closes.size - 2]
            val changePct = if (prev > 0) (last / prev - 1) * 100 else null
            val light = lights[symbol]
            UsStreakRow(
                code = symbol, name = name, close = last, changePct = changePct,
                streakUp = up, streakDown = down,
                probability = streakProbabilityCloses(closes),
                light = light?.result?.light ?: SignalLightKind.INSUFFICIENT,
                lightDate = light?.result?.date,
            )
        }
        val upRows = rows.filter { it.streakUp >= 2 }
            .sortedWith(compareByDescending<UsStreakRow> { it.probability ?: -1.0 }.thenByDescending { it.streakUp })
        val downRows = rows.filter { it.streakDown >= 2 }
            .sortedWith(compareBy<UsStreakRow> { it.probability ?: 999.0 }.thenByDescending { it.streakDown })
        return upRows to downRows
    }

    /** S&P 500 近 1 日漲跌幅（美股連漲／連空榜的相對大盤基準）。 */
    fun usSpxChange1d(store: MarketStore): Double? {
        val closes = usSpxBars(store).map { it.close }
        return pctBack(closes, 1)
    }

    /**
     * 美股連漲／連空榜驗證（Space computeUsBoards.validation 的本機版）：
     * 同一套規則回放最近約 20 個交易日，每日收盤後選出當時的榜（取前 20 名），
     * 看次一交易日漲跌幅是否贏過（連漲榜）／輸給（連空榜）S&P 500。
     * 美股只有 13 檔，樣本數遠小於台股全市場榜，命中率波動大，只供對照。
     */
    fun usStreakValidation(store: MarketStore): UsValidation? {
        val spx = usSpxBars(store)
        if (spx.size < 46) return null
        val spxDates = spx.map { it.date }
        val spxChange = spx.mapIndexed { i, bar ->
            bar.date to if (i > 0 && spx[i - 1].close > 0) (bar.close / spx[i - 1].close - 1) * 100 else 0.0
        }.toMap()
        val series = StockHistory.US_WATCH.mapNotNull { (symbol, _) ->
            val bars = usBars(store, symbol)
            if (bars.isEmpty()) null
            else symbol to (bars.map { it.date } to bars.map { it.close })
        }.toMap()
        val dateIdxBySymbol = series.mapValues { (_, pair) ->
            pair.first.mapIndexed { i, date -> date to i }.toMap()
        }
        val firstEval = maxOf(25, spxDates.size - 21)
        var evalDays = 0
        var upSamples = 0
        var upHits = 0
        var upExcess = 0.0
        var downSamples = 0
        var downHits = 0
        var downExcess = 0.0
        for (t in firstEval until spxDates.size - 1) {
            val evalDate = spxDates[t]
            evalDays++
            val candidates = series.mapNotNull { (symbol, pair) ->
                val closes = pair.second
                val idx = dateIdxBySymbol[symbol]?.get(evalDate) ?: return@mapNotNull null
                if (idx < 20 || idx + 1 >= closes.size) return@mapNotNull null
                val (up, down) = streakAt(closes, idx)
                val prob = streakProbabilityCloses(closes.subList(0, idx + 1))
                Triple(symbol, idx, UsStreakRow(symbol, symbol, closes[idx], null, up, down, prob,
                    SignalLightKind.INSUFFICIENT, null))
            }
            val upPicks = candidates.filter { it.third.streakUp >= 2 }
                .sortedWith(compareByDescending<Triple<String, Int, UsStreakRow>> { it.third.probability ?: -1.0 }
                    .thenByDescending { it.third.streakUp }).take(20)
            val downPicks = candidates.filter { it.third.streakDown >= 2 }
                .sortedWith(compareBy<Triple<String, Int, UsStreakRow>> { it.third.probability ?: 999.0 }
                    .thenByDescending { it.third.streakDown }).take(20)
            for ((symbol, idx, _) in upPicks) {
                val (_, closes) = series.getValue(symbol)
                val dates = series.getValue(symbol).first
                val nextDate = dates.getOrNull(idx + 1) ?: continue
                val bench = spxChange[nextDate] ?: continue
                val nextChange = (closes[idx + 1] / closes[idx] - 1) * 100
                val excess = nextChange - bench
                upSamples++
                upExcess += excess
                if (excess > 0) upHits++
            }
            for ((symbol, idx, _) in downPicks) {
                val (_, closes) = series.getValue(symbol)
                val dates = series.getValue(symbol).first
                val nextDate = dates.getOrNull(idx + 1) ?: continue
                val bench = spxChange[nextDate] ?: continue
                val nextChange = (closes[idx + 1] / closes[idx] - 1) * 100
                val excess = nextChange - bench
                downSamples++
                downExcess += excess
                if (excess < 0) downHits++
            }
        }
        if (evalDays == 0) return null
        return UsValidation(
            evalDays = evalDays,
            upSamples = upSamples,
            upHitRate = if (upSamples > 0) round1(upHits * 100.0 / upSamples) else null,
            upAvgExcess = if (upSamples > 0) round2(upExcess / upSamples) else null,
            downSamples = downSamples,
            downHitRate = if (downSamples > 0) round1(downHits * 100.0 / downSamples) else null,
            downAvgExcess = if (downSamples > 0) round2(downExcess / downSamples) else null,
        )
    }

    // ------------------------------------------------------------------
    // 美股板塊輪動（Space getUsSectors，混合方案）：11 檔 GICS 板塊 ETF
    // 算 1／5／20 日漲跌與相對 S&P 500 強弱、同一套輪動分類（強勢／轉強／
    // 轉弱／弱勢）；每個板塊下列出對照進去的觀察股（漲跌幅、燈號，方法六
    // 下週預測由頁面另取）。11 檔 ETF 只做顯示用，不進觀察名單、不進
    // 模擬交易與口訣。資金流向無美股法人資料，不提供（頁面明示）。
    // ------------------------------------------------------------------
    fun usSectors(store: MarketStore): UsSectorsResult {
        val lights = usLights(store)
        val spxCloses = usSpxBars(store).map { it.close }
        val bench1d = pctBack(spxCloses, 1)
        val bench5d = pctBack(spxCloses, 5)
        val bench20d = pctBack(spxCloses, 20)
        var tradeDate: LocalDate? = null
        val rows = US_SECTOR_DEFS.map { (etf, name, members) ->
            val bars = usEtfBars(store, etf)
            val closes = bars.map { it.close }
            val lastBar = bars.lastOrNull()
            if (lastBar != null && (tradeDate == null || lastBar.date > tradeDate)) tradeDate = lastBar.date
            val chg1d = pctBack(closes, 1)
            val chg5d = pctBack(closes, 5)
            val chg20d = pctBack(closes, 20)
            val rs5 = if (chg5d != null && bench5d != null) round2(chg5d - bench5d) else null
            val rs20 = if (chg20d != null && bench20d != null) round2(chg20d - bench20d) else null
            val category = if (rs5 == null || rs20 == null) "unknown"
            else if (rs20 >= 0 && rs5 >= 0) "strong"
            else if (rs20 < 0 && rs5 >= 0) "turningUp"
            else if (rs20 >= 0 && rs5 < 0) "turningDown"
            else "weak"
            val memberRows = members.map { symbol ->
                val memberName = StockHistory.US_WATCH.firstOrNull { it.first == symbol }?.second ?: symbol
                val memberBars = usBars(store, symbol)
                val lastClose = memberBars.lastOrNull()?.close
                val prevClose = memberBars.getOrNull(memberBars.size - 2)?.close
                val changePct = if (lastClose != null && prevClose != null && prevClose > 0) {
                    (lastClose / prevClose - 1) * 100
                } else {
                    null
                }
                val light = lights[symbol]
                UsSectorMember(
                    symbol = symbol, name = memberName, changePct = changePct,
                    light = light?.result?.light ?: SignalLightKind.INSUFFICIENT,
                    lightDate = light?.result?.date,
                )
            }
            UsSectorRow(
                etf = etf, name = name,
                close = lastBar?.let { round2(it.close) },
                chg1d = chg1d?.let(::round2), chg5d = chg5d?.let(::round2), chg20d = chg20d?.let(::round2),
                rs5 = rs5, rs20 = rs20, category = category, members = memberRows,
            )
        }
        val catRank = mapOf("strong" to 0, "turningUp" to 1, "turningDown" to 2, "weak" to 3, "unknown" to 4)
        val sorted = rows.sortedWith(
            compareBy<UsSectorRow> { catRank[it.category] ?: 4 }
                .thenByDescending { it.rs20 ?: Double.NEGATIVE_INFINITY },
        )
        return UsSectorsResult(
            tradeDate = tradeDate,
            benchmark1d = bench1d?.let(::round2),
            benchmark5d = bench5d?.let(::round2),
            benchmark20d = bench20d?.let(::round2),
            strong = sorted.count { it.category == "strong" },
            turningUp = sorted.count { it.category == "turningUp" },
            turningDown = sorted.count { it.category == "turningDown" },
            weak = sorted.count { it.category == "weak" },
            rows = sorted,
        )
    }

    // ------------------------------------------------------------------
    // 美股因子選股縮減版（Space getUsFactorScreener）：只做日線能誠實
    // 餵的三家族——動能（20／60／120 日報酬）、波動（ATR-14 佔收盤價
    // 比例與年化 20 日歷史波動率，越低分越高）、技術面（RSI-14 與
    // MACD 柱狀、收盤價相對 MA20／MA60）。價值／品質／成長無美股財報
    // 來源，不參與計分。計分規則與台股因子選股同一套：各成分橫斷面
    // 百分位排名（0–100），家族分數為成分平均，複合＝動能 34%、波動
    // 33%、技術面 33% 加權平均（缺失家族不計入、權重重新歸一化）。
    // ------------------------------------------------------------------
    private fun atr14Of(bars: List<Bar>): Double? {
        val trs = mutableListOf<Double>()
        for (i in 1 until bars.size) {
            val b = bars[i]
            val prev = bars[i - 1]
            val high = b.high ?: continue
            val low = b.low ?: continue
            trs += maxOf(high - low, abs(high - prev.close), abs(low - prev.close))
        }
        if (trs.size < 14) return null
        var atr = trs.take(14).sum() / 14
        for (i in 14 until trs.size) atr = (atr * 13 + trs[i]) / 14
        return atr
    }

    /** 年化 20 日歷史波動率（%）：近 20 個對數報酬的母體標準差 × √252。 */
    private fun hv20Of(closes: List<Double>): Double? {
        if (closes.size < 21) return null
        val rets = mutableListOf<Double>()
        for (i in closes.size - 20 until closes.size) {
            val cur = closes[i]
            val prev = closes[i - 1]
            if (cur > 0 && prev > 0) rets += ln(cur / prev)
        }
        if (rets.size < 20) return null
        val mean = rets.average()
        val variance = rets.sumOf { (it - mean) * (it - mean) } / rets.size
        return sqrt(variance) * sqrt(252.0) * 100
    }

    /** 橫斷面百分位排名（Space percentileScores 原樣：中位秩，invert 時反向）。 */
    private fun percentileScores(entries: List<Pair<String, Double?>>, invert: Boolean): Map<String, Double> {
        val present = entries.filter { it.second != null }.map { it.first to it.second!! }
        val out = mutableMapOf<String, Double>()
        val n = present.size
        if (n == 0) return out
        if (n == 1) {
            out[present[0].first] = 50.0
            return out
        }
        for ((symbol, value) in present) {
            var less = 0
            var equal = 0
            for ((_, other) in present) {
                if (other < value) less++
                else if (other == value) equal++
            }
            val rank = less + (equal + 1) / 2.0
            var pct = (rank - 1) / (n - 1) * 100
            if (invert) pct = 100 - pct
            out[symbol] = round1(pct)
        }
        return out
    }

    private fun meanOf(values: List<Double?>): Double? {
        val present = values.filterNotNull()
        if (present.isEmpty()) return null
        return round1(present.average())
    }

    fun usFactorRows(store: MarketStore): List<UsFactorRow> {
        val raws = StockHistory.US_WATCH.mapNotNull { (symbol, name) ->
            val bars = store.signalBars(symbol)
            if (bars.isEmpty()) return@mapNotNull null
            val closes = bars.map { it.close }
            val n = closes.size
            val last = closes.last()
            val prev = closes.getOrNull(n - 2)
            val changePct = if (prev != null && prev > 0) (last / prev - 1) * 100 else null
            fun ret(k: Int): Double? {
                if (n - 1 - k < 0) return null
                val base = closes[n - 1 - k]
                return if (base > 0) round2((last / base - 1) * 100) else null
            }
            val atr = atr14Of(bars)
            val hv = hv20Of(closes)?.let(::round2)
            val ma20Arr = smaSeries(closes, 20)
            val ma60Arr = smaSeries(closes, 60)
            val ma20 = ma20Arr.getOrNull(n - 1)?.takeIf { it.isFinite() }
            val ma60 = ma60Arr.getOrNull(n - 1)?.takeIf { it.isFinite() }
            val (usable, stale) = SignalLights.completedBars(bars, SignalLights.MARKET_US)
            val indicators = if (!stale && usable.isNotEmpty()) {
                runCatching { computeSignalLight(usable).indicators }.getOrNull()
            } else {
                null
            }
            UsFactorRaw(
                symbol = symbol, name = name, close = last, changePct = changePct,
                mom20 = ret(20), mom60 = ret(60), mom120 = ret(120),
                atrPct = if (atr != null && last > 0) round2(atr / last * 100) else null,
                hv20 = hv,
                rsi14 = indicators?.rsi?.takeIf { it.isFinite() }?.let(::round2),
                macdHist = indicators?.hist?.takeIf { it.isFinite() }?.let { Math.round(it * 1000) / 1000.0 },
                vsMa20 = ma20?.let { round2((last / it - 1) * 100) },
                vsMa60 = ma60?.let { round2((last / it - 1) * 100) },
                sessions = n,
            )
        }
        if (raws.isEmpty()) return emptyList()
        fun familyOf(pick: (UsFactorRaw) -> List<Pair<Double?, Boolean>>): Map<String, Double?> {
            val template = pick(raws[0])
            val componentMaps = template.indices.map { c ->
                percentileScores(raws.map { it.symbol to pick(it)[c].first }, template[c].second)
            }
            return raws.associate { row ->
                row.symbol to meanOf(componentMaps.map { it[row.symbol] })
            }
        }
        val momentumMap = familyOf { listOf(it.mom20 to false, it.mom60 to false, it.mom120 to false) }
        val volatilityMap = familyOf { listOf(it.atrPct to true, it.hv20 to true) }
        val technicalMap = familyOf {
            listOf(it.rsi14 to false, it.macdHist to false, it.vsMa20 to false, it.vsMa60 to false)
        }
        return raws.map { row ->
            val momentum = momentumMap[row.symbol]
            val volatility = volatilityMap[row.symbol]
            val technical = technicalMap[row.symbol]
            val weighted = listOfNotNull(
                momentum?.let { it to 34.0 },
                volatility?.let { it to 33.0 },
                technical?.let { it to 33.0 },
            )
            val composite = if (weighted.isEmpty()) null
            else round1(weighted.sumOf { it.first * it.second } / weighted.sumOf { it.second })
            val missing = buildList {
                if (row.mom120 == null) add("120 日動能（歷史僅 ${row.sessions} 個交易日）")
                if (row.atrPct == null) add("ATR（資料不足）")
                if (row.hv20 == null) add("歷史波動率（資料不足）")
                if (row.rsi14 == null) add("技術指標（資料不足）")
            }
            UsFactorRow(
                symbol = row.symbol, name = row.name, close = row.close, changePct = row.changePct,
                mom20 = row.mom20, mom60 = row.mom60, mom120 = row.mom120,
                atrPct = row.atrPct, hv20 = row.hv20,
                rsi14 = row.rsi14, macdHist = row.macdHist,
                vsMa20 = row.vsMa20, vsMa60 = row.vsMa60,
                momentumScore = momentum, volatilityScore = volatility, technicalScore = technical,
                composite = composite, missing = missing,
            )
        }.sortedByDescending { it.composite ?: -1.0 }
    }

    // ------------------------------------------------------------------
    // 美股行事曆事件（a45）：13 檔下一季財報日＝Space KNOWN_EVENTS 原樣
    // 移植（皆為預估，標明來源、美東日期與台北時間對照，不要自行改寫）；
    // 除息日＝Yahoo Finance chart events=div 自動事件（見 refreshUsDividends）。
    // 種子除息 4 筆（MSFT／NVDA／QCOM／GOOGL）以公開股利日曆交叉核實
    // （本機無法直連 Yahoo 查核，金額取多來源一致者；裝置端第一次更新
    // 行事曆時會以 Yahoo 實際回傳為準補齊／更正，TSM／META／AVGO 亦同）。
    // ------------------------------------------------------------------
    private val US_EARNINGS_SEED: List<UsCalendarEvent> = listOf(
        UsCalendarEvent(LocalDate.parse("2027-01-21"), "TSM", "台積電 ADR", "company",
            "台積電 ADR（TSM）・2026 年第四季財報（預估）",
            "台積電 2026 年第四季法說會，預估於台北時間 14:00 舉行（美東 01:00）。日期為財報日曆預估（Zacks／MarketBeat），公司尚未正式公告；部分日曆列 1 月中旬，以台積電正式公告為準。",
            "財報日曆預估（Zacks／MarketBeat，2026-12-10 查核）", "14:00 台北／01:00 美東", "known"),
        UsCalendarEvent(LocalDate.parse("2027-01-27"), "MSFT", "微軟 Microsoft", "company",
            "微軟 Microsoft（MSFT）・財報日（預估）",
            "微軟公布 2027 會計年度第二季財報（美東盤後，電話會議約 17:30 美東／隔日 06:30 台北）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
            "MarketBeat 財報日曆（預估，2026-12-10 查核）", "盤後（美東）／隔日清晨（台北）", "known"),
        UsCalendarEvent(LocalDate.parse("2027-01-27"), "META", "Meta", "company",
            "Meta（META）・財報日（預估）",
            "Meta 公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
            "MarketBeat 財報日曆（預估，2026-12-10 查核）", "盤後（美東）／隔日清晨（台北）", "known"),
        UsCalendarEvent(LocalDate.parse("2027-01-27"), "TSLA", "特斯拉 Tesla", "company",
            "特斯拉 Tesla（TSLA）・財報日（預估）",
            "特斯拉公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
            "MarketBeat 財報日曆（預估，2026-12-10 查核）", "盤後（美東）／隔日清晨（台北）", "known"),
        UsCalendarEvent(LocalDate.parse("2027-02-02"), "AMD", "超微 AMD", "company",
            "超微 AMD（AMD）・財報日（預估）",
            "超微公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
            "MarketBeat 財報日曆（預估，2026-12-10 查核）", "盤後（美東）／隔日清晨（台北）", "known"),
        UsCalendarEvent(LocalDate.parse("2027-02-03"), "GOOGL", "Alphabet（Google）", "company",
            "Alphabet（GOOGL）・財報日（預估）",
            "Alphabet 公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
            "MarketBeat 財報日曆（預估，2026-12-10 查核）", "盤後（美東）／隔日清晨（台北）", "known"),
        UsCalendarEvent(LocalDate.parse("2027-02-03"), "QCOM", "高通 Qualcomm", "company",
            "高通 Qualcomm（QCOM）・財報日（預估）",
            "高通公布 2027 會計年度第一季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
            "MarketBeat 財報日曆（預估，2026-12-10 查核）", "盤後（美東）／隔日清晨（台北）", "known"),
        UsCalendarEvent(LocalDate.parse("2027-02-04"), "AAPL", "蘋果 Apple", "company",
            "蘋果 Apple（AAPL）・財報日（預估）",
            "蘋果公布 2027 會計年度第一季財報（美東盤後，約 16:30 美東／隔日 05:30 台北）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
            "MarketBeat 財報日曆（預估，2026-12-10 查核）", "盤後（美東）／隔日清晨（台北）", "known"),
        UsCalendarEvent(LocalDate.parse("2027-02-04"), "AMZN", "亞馬遜 Amazon", "company",
            "亞馬遜 Amazon（AMZN）・財報日（預估）",
            "亞馬遜公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
            "MarketBeat 財報日曆（預估，2026-12-10 查核）", "盤後（美東）／隔日清晨（台北）", "known"),
        UsCalendarEvent(LocalDate.parse("2027-02-04"), "FTNT", "飛塔 Fortinet", "company",
            "飛塔 Fortinet（FTNT）・財報日（預估）",
            "飛塔公布 2026 年第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告；各日曆估計介於 2 月 3–9 日），以美東日期為準；實際時間以公司公告為準。",
            "MarketBeat 財報日曆（預估，2026-12-10 查核）", "盤後（美東）／隔日清晨（台北）", "known"),
        UsCalendarEvent(LocalDate.parse("2027-02-05"), "BIIB", "百健 Biogen", "company",
            "百健 Biogen（BIIB）・財報日（預估）",
            "百健公布 2026 年第四季財報（美東盤前）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告；各日曆估計介於 2 月 4–5 日），以美東日期為準；實際時間以公司公告為準。",
            "MarketBeat 財報日曆（預估，2026-12-10 查核）", "盤前（美東）／同日晚間（台北）", "known"),
        UsCalendarEvent(LocalDate.parse("2027-02-24"), "NVDA", "NVIDIA 輝達", "company",
            "NVIDIA 輝達（NVDA）・財報日（預估）",
            "輝達公布 2027 會計年度第四季財報（美東盤後）。日期為 MarketBeat 財報日曆的預估（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
            "MarketBeat 財報日曆（預估，2026-12-10 查核）", "盤後（美東）／隔日清晨（台北）", "known"),
        UsCalendarEvent(LocalDate.parse("2027-03-03"), "AVGO", "博通 Broadcom", "company",
            "博通 Broadcom（AVGO）・財報日（預估）",
            "博通公布 2027 會計年度第一季財報（美東盤後，電話會議 17:00 美東／隔日 06:00 台北）。上一季已於 2026-12-09 公布；本日為下一季的預估日期（公司尚未正式公告），以美東日期為準；實際時間以公司公告為準。",
            "財報日曆預估（howmanytradingdays，2026-12-10 查核）", "盤後（美東）／隔日清晨（台北）", "known"),
    )

    private val US_DIVIDEND_SEED: List<UsCalendarEvent> = listOf(
        UsCalendarEvent(LocalDate.parse("2026-11-19"), "MSFT", "微軟 Microsoft", "exdiv",
            "微軟 Microsoft（MSFT）除息",
            "每股現金股利 US\$0.98 元（除息日為美東日期；Yahoo Finance chart events 公布之已宣告股利事件）。",
            "Yahoo Finance 股利事件（chart API events=div）", "", "auto"),
        UsCalendarEvent(LocalDate.parse("2026-12-02"), "NVDA", "NVIDIA 輝達", "exdiv",
            "NVIDIA 輝達（NVDA）除息",
            "每股現金股利 US\$0.25 元（除息日為美東日期；Yahoo Finance chart events 公布之已宣告股利事件）。",
            "Yahoo Finance 股利事件（chart API events=div）", "", "auto"),
        UsCalendarEvent(LocalDate.parse("2026-12-03"), "QCOM", "高通 Qualcomm", "exdiv",
            "高通 Qualcomm（QCOM）除息",
            "每股現金股利 US\$0.92 元（除息日為美東日期；Yahoo Finance chart events 公布之已宣告股利事件）。",
            "Yahoo Finance 股利事件（chart API events=div）", "", "auto"),
        UsCalendarEvent(LocalDate.parse("2026-12-07"), "GOOGL", "Alphabet（Google）", "exdiv",
            "Alphabet（GOOGL）除息",
            "每股現金股利 US\$0.22 元（除息日為美東日期；Yahoo Finance chart events 公布之已宣告股利事件）。",
            "Yahoo Finance 股利事件（chart API events=div）", "", "auto"),
    )

    /** 美股行事曆事件（首次呼叫時把 13 筆財報＋4 筆除息種子寫入資料庫，同鍵不覆寫）。 */
    fun usCalendarEvents(store: MarketStore): List<UsCalendarEvent> {
        if (!usCalendarSeeded) {
            runCatching {
                store.putUsCalendarEventsIfMissing(US_EARNINGS_SEED + US_DIVIDEND_SEED)
            }
            usCalendarSeeded = true
        }
        return runCatching { store.usCalendarEvents() }.getOrDefault(emptyList())
    }

    /**
     * 美股除息自動更新（Space doRefreshCalendar 的美股段本機版）：
     * 對 13 檔逐一抓 Yahoo Finance chart events=div,split（前 150 天至
     * 後 200 天），已宣告的股利事件寫入資料庫（同日＋代號＋種類不覆寫）；
     * 未宣告的未來股利不存在於來源，絕不編造。單一檔失敗不影響其他檔。
     */
    fun refreshUsDividends(store: MarketStore): String {
        val nowSec = Instant.now().epochSecond
        val period1 = nowSec - 150 * 86_400
        val period2 = nowSec + 200 * 86_400
        val showFrom = LocalDate.parse("2026-11-17")
        val zone = ZoneId.of("America/New_York")
        var inserted = 0
        var failed = 0
        for ((symbol, name) in StockHistory.US_WATCH) {
            try {
                val payload = JSONObject(
                    MarketSync.readPublicJson(
                        "https://query1.finance.yahoo.com/v8/finance/chart/$symbol" +
                            "?period1=$period1&period2=$period2&interval=1d&events=div,split",
                        US_YAHOO_UA,
                    ),
                )
                val dividends = payload.optJSONObject("chart")?.optJSONArray("result")
                    ?.optJSONObject(0)?.optJSONObject("events")?.optJSONObject("dividends")
                    ?: continue
                val fresh = mutableListOf<UsCalendarEvent>()
                val keys = dividends.keys()
                while (keys.hasNext()) {
                    val ev = dividends.optJSONObject(keys.next()) ?: continue
                    if (ev.isNull("date") || ev.isNull("amount")) continue
                    val date = Instant.ofEpochSecond(ev.getLong("date")).atZone(zone).toLocalDate()
                    if (date < showFrom) continue
                    val amount = ev.getDouble("amount")
                    val amountText = if (amount == amount.toLong().toDouble()) {
                        amount.toLong().toString()
                    } else {
                        amount.toString()
                    }
                    fresh += UsCalendarEvent(
                        date = date, symbol = symbol, name = name, kind = "exdiv",
                        title = "$name（$symbol）除息",
                        detail = "每股現金股利 US\$$amountText 元（除息日為美東日期；Yahoo Finance chart events 公布之已宣告股利事件）。",
                        source = "Yahoo Finance 股利事件（chart API events=div）",
                        timeLabel = "", origin = "auto",
                    )
                }
                if (fresh.isNotEmpty()) inserted += store.putUsCalendarEventsIfMissing(fresh)
            } catch (_: Exception) {
                failed++
            }
        }
        val total = runCatching { store.usCalendarEvents().size }.getOrDefault(0)
        return "美股除息已更新：本次新增 $inserted 筆，美股事件共 $total 筆" +
            if (failed > 0) "（$failed 檔來源暫時無回應）" else "。"
    }

    // ------------------------------------------------------------------
    // 美股資料下載（排行／板塊頁的「下載美股榜單資料」共用）：
    // 美股 OHLC 日線＋燈號歷史、收盤價日線（方法六用）、S&P 500、11 檔
    // 板塊 ETF、最新成交量。抓到後寫回資料庫／程序內快取，頁面重組即讀到。
    // ------------------------------------------------------------------
    fun refreshUsBoardsData(store: MarketStore): String {
        val pool = Executors.newFixedThreadPool(4)
        try {
            val futures = mutableListOf<java.util.concurrent.Future<*>>()
            futures += pool.submit(Callable {
                runCatching { SignalLights.updateDaily(store, SignalLights.MARKET_US) }
            })
            for ((symbol, _) in StockHistory.US_WATCH) {
                futures += pool.submit(Callable {
                    runCatching { StockHistory.loadUs(store, symbol) }
                })
            }
            futures += pool.submit(Callable {
                runCatching {
                    val bars = SignalLights.fetchYearBars(US_SPX_YAHOO, SignalLights.MARKET_US)
                    if (bars.isNotEmpty()) {
                        store.putSignalBars(US_SPX_CODE, bars)
                        synchronized(this) { usSpxBarsCache = bars }
                    }
                    bars.size
                }
            })
            for ((etf, _, _) in US_SECTOR_DEFS) {
                futures += pool.submit(Callable {
                    runCatching {
                        val bars = SignalLights.fetchYearBars(etf, SignalLights.MARKET_US)
                        if (bars.isNotEmpty()) {
                            store.putSignalBars(etf, bars)
                            synchronized(this) { usSectorEtfCache += etf to bars }
                        }
                        bars.size
                    }
                })
            }
            futures += pool.submit(Callable { runCatching { fetchUsVolumes() } })
            futures.forEach { runCatching { it.get() } }
        } finally {
            pool.shutdownNow()
        }
        val tradeDate = usFactsTradeDate(store)
        val facts = runCatching { usFacts(store) }.getOrDefault(emptyList())
        val withVolume = facts.count { it.volume != null }
        return "美股榜單資料已下載" +
            (tradeDate?.let { "（$it 美東）" } ?: "") +
            "：事實榜 ${facts.size} 檔，其中 $withVolume 檔有成交量；" +
            "板塊 ETF 與 S&P 500 日線已同步，行事曆除息請另點「更新美股除息」。"
    }

    /** 最新成交量（Yahoo chart range=5d，取最後一根非空成交量；寫入程序內快取）。 */
    private fun fetchUsVolumes() {
        val volumes = mutableMapOf<String, Long>()
        var latestDate: LocalDate? = null
        val zone = ZoneId.of("America/New_York")
        for ((symbol, _) in StockHistory.US_WATCH) {
            try {
                val payload = JSONObject(
                    MarketSync.readPublicJson(
                        "https://query1.finance.yahoo.com/v8/finance/chart/$symbol?range=5d&interval=1d",
                        US_YAHOO_UA,
                    ),
                )
                val result = payload.optJSONObject("chart")?.optJSONArray("result")?.optJSONObject(0)
                    ?: continue
                val stamps = result.optJSONArray("timestamp") ?: continue
                val vols = result.optJSONObject("indicators")?.optJSONArray("quote")
                    ?.optJSONObject(0)?.optJSONArray("volume") ?: continue
                for (i in stamps.length() - 1 downTo 0) {
                    if (vols.isNull(i)) continue
                    val volume = vols.optLong(i, 0L)
                    if (volume <= 0) continue
                    volumes[symbol] = volume
                    val date = Instant.ofEpochSecond(stamps.optLong(i, 0L)).atZone(zone).toLocalDate()
                    if (latestDate == null || date > latestDate) latestDate = date
                    break
                }
            } catch (_: Exception) {
                continue
            }
        }
        if (volumes.isNotEmpty()) {
            usVolumeCache = volumes
            usVolumeDateCache = latestDate
        }
    }

    /** 最新成交量的日期（美東；未下載時為 null）。 */
    fun usVolumeDate(): LocalDate? = usVolumeDateCache
}
