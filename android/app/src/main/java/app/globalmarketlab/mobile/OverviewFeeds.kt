package app.globalmarketlab.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.util.concurrent.Callable
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors

internal data class IndexDefinition(
    val id: String, val name: String, val ticker: String, val zone: ZoneId, val close: LocalTime,
)

internal object OverviewFeeds {
    private const val OTC_URL = "https://www.tpex.org.tw/openapi/v1/tpex_index"
    private const val NEWS_URL = "https://openapi.twse.com.tw/v1/opendata/t187ap04_L"
    private val ny = ZoneId.of("America/New_York")
    private val usClose = LocalTime.of(16, 0)
    private val asiaClose = LocalTime.of(15, 30)
    val indices = listOf(
        IndexDefinition("spx", "S&P 500", "%5EGSPC", ny, usClose),
        IndexDefinition("ixic", "那斯達克綜合", "%5EIXIC", ny, usClose),
        IndexDefinition("dji", "道瓊工業", "%5EDJI", ny, usClose),
        IndexDefinition("sox", "費城半導體", "%5ESOX", ny, usClose),
        IndexDefinition("kospi", "韓國 KOSPI", "%5EKS11", ZoneId.of("Asia/Seoul"), asiaClose),
        IndexDefinition("nikkei", "日經 225", "%5EN225", ZoneId.of("Asia/Tokyo"), asiaClose),
    )

    fun refresh(store: MarketStore, today: LocalDate): List<String> {
        val pool = Executors.newFixedThreadPool(4)
        try {
            val cutoff = today.minusDays(14)
            val otc = pool.submit(Callable { runCatching { otc(today) }.getOrNull() })
            val news = pool.submit(Callable { runCatching { announcements(cutoff, today) }.getOrNull() })
            val abroad = indices.map { definition ->
                pool.submit(Callable { runCatching { international(definition) }.getOrNull() })
            }
            val international = abroad.mapNotNull { it.get() }
            val otcClose = otc.get()
            val headlines = news.get()
            store.putIndexReference(listOfNotNull(otcClose) + international)
            if (headlines != null) store.putAnnouncements(headlines, cutoff)
            return buildList {
                if (otcClose == null) add("櫃買指數未更新。")
                if (international.size < abroad.size) add("部分國際指數未更新。")
                if (headlines == null) add("公開公告未更新。")
            }
        } finally {
            pool.shutdownNow()
        }
    }

    private fun otc(today: LocalDate): IndexReference? {
        val rows = JSONArray(MarketSync.readPublicJson(OTC_URL))
        return (0 until rows.length()).mapNotNull { index ->
            val row = rows.optJSONObject(index) ?: return@mapNotNull null
            val date = MarketSync.marketDate(row.optString("Date")) ?: return@mapNotNull null
            val close = MarketSync.number(row.optString("Close")) ?: return@mapNotNull null
            val change = MarketSync.number(row.optString("Change")) ?: return@mapNotNull null
            val previous = close - change
            if (date > today || close <= 0 || previous <= 0) null
            else IndexReference("otc", date, close, change / previous * 100)
        }.maxByOrNull { it.date }
    }

    fun international(def: IndexDefinition): IndexReference? = internationalSeries(def, "1mo").lastOrNull()

    /**
     * 國際指數日線（a46，架構檢視第 7 項）：以 ticker＋range 為鍵、10 分鐘
     * TTL、in-flight 去重，快取檢查在抓取之前。ForecastRuns.inputs 一次
     * 會對 5 檔各抓 1 年線，開頁 refresh 又抓 1 月線；同一趟不再重複付
     * Yahoo 請求。`before` 不同時不共用快取（鎖定用的 before＝目標日
     * 與開頁用的無 before 是不同查詢）。
     */
    private const val SERIES_TTL_MS = 10L * 60 * 1000
    private val seriesCache = mutableMapOf<String, Pair<Long, List<IndexReference>>>()
    private val seriesInflight = mutableMapOf<String, CompletableFuture<List<IndexReference>>>()

    fun internationalSeries(def: IndexDefinition, range: String, before: LocalDate? = null): List<IndexReference> {
        val key = "${def.ticker}|$range|${before ?: ""}"
        synchronized(seriesCache) {
            val hit = seriesCache[key]
            if (hit != null && System.currentTimeMillis() - hit.first < SERIES_TTL_MS) return hit.second
        }
        val future: CompletableFuture<List<IndexReference>>
        var owner = false
        synchronized(seriesInflight) {
            val existing = seriesInflight[key]
            if (existing != null) {
                future = existing
            } else {
                future = CompletableFuture()
                seriesInflight[key] = future
                owner = true
            }
        }
        if (!owner) return runCatching { future.get() }.getOrDefault(emptyList())
        val result: List<IndexReference>
        try {
            result = runCatching { fetchInternationalSeries(def, range, before) }.getOrDefault(emptyList())
        } finally {
            synchronized(seriesInflight) { seriesInflight.remove(key) }
        }
        synchronized(seriesCache) { seriesCache[key] = System.currentTimeMillis() to result }
        future.complete(result)
        return result
    }

    private fun fetchInternationalSeries(def: IndexDefinition, range: String, before: LocalDate?): List<IndexReference> {
        val url = "https://query1.finance.yahoo.com/v8/finance/chart/${def.ticker}?range=$range&interval=1d"
        val payload = JSONObject(MarketSync.readPublicJson(url, "GlobalMarketLab-Android/0.2.6")).getJSONObject("chart")
            .getJSONArray("result").getJSONObject(0)
        val stamps = payload.getJSONArray("timestamp")
        val closes = payload.getJSONObject("indicators").getJSONArray("quote").getJSONObject(0)
            .getJSONArray("close")
        val now = Instant.now().atZone(def.zone)
        val lastCompleted = if (now.toLocalTime() >= def.close) now.toLocalDate() else now.toLocalDate().minusDays(1)
        val daily = sortedMapOf<LocalDate, Double>()
        for (index in 0 until minOf(stamps.length(), closes.length())) {
            val epoch = stamps.optLong(index, 0)
            val close = closes.optDouble(index, Double.NaN)
            if (epoch <= 0 || !close.isFinite() || close <= 0) continue
            val date = Instant.ofEpochSecond(epoch).atZone(def.zone).toLocalDate()
            if (date <= lastCompleted && (before == null || date < before)) daily[date] = close
        }
        return daily.entries.zipWithNext { previous, current ->
            IndexReference(def.id, current.key, current.value, (current.value / previous.value - 1) * 100)
        }
    }

    private fun announcements(from: LocalDate, today: LocalDate): List<MarketAnnouncement> {
        val rows = JSONArray(MarketSync.readPublicJson(NEWS_URL))
        return (0 until rows.length()).mapNotNull { index ->
            val row = rows.optJSONObject(index) ?: return@mapNotNull null
            val date = MarketSync.marketDate(row.optString("發言日期")) ?: return@mapNotNull null
            val code = row.optString("公司代號").trim()
            val subject = row.optString("主旨 ", row.optString("主旨")).trim()
            val time = row.optString("發言時間").trim()
            if (date !in from..today || code.isBlank() || subject.isBlank()) null
            else MarketAnnouncement(code, date, time, subject)
        }
    }
}
