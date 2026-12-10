package app.globalmarketlab.mobile

import org.json.JSONObject
import java.time.Instant
import java.time.YearMonth
import java.time.ZoneId

/** Per-stock daily closes for the 方法六個股週預測.
 *
 *  Only TWSE-listed stocks are supported: the per-stock monthly history comes
 *  from TWSE STOCK_DAY (one call per month, ROC dates, close at column 6).
 *  OTC (上櫃) stocks have no monthly per-stock endpoint in the public API, so
 *  [loadListed] refuses them and the UI shows 上櫃暫不支援 instead of failing.
 *  Months already stored for a code are skipped, so re-running only tops up
 *  the current month and fills any gaps. */
internal object StockHistory {
    private const val MONTHS_BACK = 7

    /** 美股觀察 13 檔（與 Space US_WATCH_STOCKS 相同；2026-12-09 Phase 0
     *  已加 BIIB、FTNT）。清單的唯一來源是 [SignalLights.US_WATCH]，
     *  這裡只轉指，不另存一份，避免兩邊不同步。 */
    val US_WATCH: List<Pair<String, String>> get() = SignalLights.US_WATCH

    /** Download the last year of daily closes for a US [symbol] from Yahoo
     *  Finance (chart API, 1y range — about 250 sessions, enough for the
     *  120-session weekly window). Returns how many daily closes were
     *  stored; 0 when the fetch or the payload is unusable. */
    fun loadUs(store: MarketStore, symbol: String): Int {
        val payload = runCatching {
            JSONObject(MarketSync.readPublicJson(
                "https://query1.finance.yahoo.com/v8/finance/chart/$symbol?range=1y&interval=1d",
                "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"))
        }.getOrNull() ?: return 0
        val result = payload.optJSONObject("chart")?.optJSONArray("result")?.optJSONObject(0) ?: return 0
        val stamps = result.optJSONArray("timestamp") ?: return 0
        val closes = result.optJSONObject("indicators")?.optJSONArray("quote")
            ?.optJSONObject(0)?.optJSONArray("close") ?: return 0
        val zone = ZoneId.of("America/New_York")
        val bars = (0 until stamps.length()).mapNotNull { index ->
            val ts = stamps.optLong(index, 0L)
            val close = closes.optDouble(index, Double.NaN)
            if (ts <= 0 || !close.isFinite() || close <= 0) return@mapNotNull null
            Instant.ofEpochSecond(ts).atZone(zone).toLocalDate() to close
        }
        return store.putStockBars(symbol, bars)
    }

    /** Download the last [MONTHS_BACK] months of closes for a listed [code].
     *  Returns how many daily closes were stored. Months that fail to download
     *  are skipped (the weekly calculation just uses whatever is stored). */
    fun loadListed(store: MarketStore, code: String): Int {
        val to = YearMonth.from(taipeiToday())
        val have = store.stockBarMonths(code)
        var stored = 0
        var month = to.minusMonths((MONTHS_BACK - 1).toLong())
        while (month <= to) {
            val key = month.year * 100 + month.monthValue
            if (key !in have) {
                stored += loadMonth(store, code, month)
            }
            month = month.plusMonths(1)
        }
        return stored
    }

    private fun loadMonth(store: MarketStore, code: String, month: YearMonth): Int {
        val param = month.atDay(1).toString().replace("-", "")
        val payload = runCatching {
            JSONObject(MarketSync.readPublicJson(
                "https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=$param&stockNo=$code&response=json"))
        }.getOrNull() ?: return 0
        if (payload.optString("stat") != "OK") return 0
        val rows = payload.optJSONArray("data") ?: return 0
        val bars = (0 until rows.length()).mapNotNull { index ->
            val row = rows.getJSONArray(index)
            val date = MarketSync.marketDate(row.optString(0)) ?: return@mapNotNull null
            val close = MarketSync.number(row.optString(6))?.takeIf { it > 0 } ?: return@mapNotNull null
            date to close
        }
        return store.putStockBars(code, bars)
    }
}
