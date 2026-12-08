package app.globalmarketlab.mobile

import org.json.JSONObject
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.format.DateTimeFormatter

internal data class LiveIndex(
    val key: String,
    val at: LocalDateTime,
    val last: Double,
    val previous: Double,
    val open: Double?,
    val high: Double?,
    val low: Double?,
) {
    val change: Double get() = last - previous
    val changePct: Double get() = change / previous * 100
}

internal object LiveQuotes {
    private const val URL =
        "https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=tse_t00.tw%7Cotc_o00.tw&json=1&delay=0"
    private val start = LocalTime.of(9, 0)
    val close: LocalTime = LocalTime.of(13, 30)

    fun sessionIsOpen(now: LocalDateTime): Boolean =
        now.dayOfWeek.value <= 5 && now.toLocalTime() >= start && now.toLocalTime() < close

    fun fetch(now: LocalDateTime): Map<String, LiveIndex> {
        val payload = JSONObject(MarketSync.readPublicJson(URL, "GlobalMarketLab-Android/0.2.7"))
        val rows = payload.getJSONArray("msgArray")
        return (0 until rows.length()).mapNotNull { index ->
            val row = rows.optJSONObject(index) ?: return@mapNotNull null
            val id = row.optString("c")
            if (id != "t00" && id != "o00") return@mapNotNull null
            val date = MarketSync.marketDate(row.optString("d")) ?: return@mapNotNull null
            val time = runCatching { LocalTime.parse(row.optString("t")) }.getOrNull() ?: return@mapNotNull null
            val at = date.atTime(time)
            if (date != now.toLocalDate() || at > now.plusMinutes(2)) return@mapNotNull null
            fun number(field: String) = MarketSync.number(row.optString(field))?.takeIf { it > 0 }
            val last = number("z") ?: return@mapNotNull null
            val previous = number("y") ?: return@mapNotNull null
            id to LiveIndex(id, at, last, previous, number("o"), number("h"), number("l"))
        }.toMap()
    }

    fun sameDaySnapshot(quote: LiveIndex?, now: LocalDateTime): LiveIndex? =
        quote?.takeIf {
            it.at.toLocalDate() == now.toLocalDate() && (
                it.at.toLocalTime() >= close ||
                    sessionIsOpen(now) && it.at >= now.minusMinutes(5)
                )
        }

    fun label(quote: LiveIndex): String =
        if (quote.at.toLocalTime() >= close) "收盤 · ${quote.at.toLocalTime().format(DateTimeFormatter.ISO_LOCAL_TIME)}"
        else "盤中 · ${quote.at.toLocalTime().format(DateTimeFormatter.ISO_LOCAL_TIME)}"
}

internal fun taipeiNow(): LocalDateTime = LocalDateTime.now(java.time.ZoneId.of("Asia/Taipei"))
