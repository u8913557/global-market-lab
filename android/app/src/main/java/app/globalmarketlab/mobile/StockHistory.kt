package app.globalmarketlab.mobile

import org.json.JSONObject
import java.time.YearMonth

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
