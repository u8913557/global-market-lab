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
    // 回補月數（a54，對照 Space getHoldingsValueHistory 的 Yahoo 一年回補）：
    // 13 個月涵蓋 2025-12 至 2026-12，總市值走勢可往前延伸約一年。
    // 舊版 7 個月只夠方法六 130 日窗口；已存的月份會跳過，
    // 舊月份下次下載時才補進，不需資料庫遷移。
    private const val MONTHS_BACK = 13

    /** 美股觀察 13 檔（與 Space US_WATCH_STOCKS 相同；2026-12-09 Phase 0
     *  已加 BIIB、FTNT）。清單的唯一來源是 [SignalLights.US_WATCH]，
     *  這裡只轉指，不另存一份，避免兩邊不同步。 */
    val US_WATCH: List<Pair<String, String>> get() = SignalLights.US_WATCH

    /** Download the last year of daily closes for a US [symbol] from Yahoo
     *  Finance (chart API, 1y range — about 250 sessions, enough for the
     *  120-session weekly window). Returns how many daily closes were
     *  stored; 0 when the fetch or the payload is unusable.
     *  抓取走 [SignalLights.fetchYearBars] 的共用 bar-store（a46）：與燈號／
     *  回放／排行共用同一份 1 年日線、同一 10 分鐘 TTL，不再另起一條
     *  Yahoo 請求；日期解析沿用 bar-store 的美東時區。 */
    fun loadUs(store: MarketStore, symbol: String): Int {
        val bars = SignalLights.fetchYearBars(symbol, SignalLights.MARKET_US)
        if (bars.isEmpty()) return 0
        return store.putStockBars(symbol, bars.map { it.date to it.close })
    }

    /** 上櫃股日線補齊（a54）：上櫃股沒有 TWSE STOCK_DAY 日線，
     *  改走 Yahoo 年線（.TW 不中再試 .TWO，與燈號共用 bar-store），
     *  只存收盤價進 stock_bars，與上市股同一張表、同一讀取路徑。
     *  抓不到（Yahoo 無此檔）回傳 0，呼叫端維持「該檔缺價的日子
     *  整日不列入」，不補造。回傳存入的收盤價筆數。 */
    fun loadOtcViaYahoo(store: MarketStore, code: String): Int {
        val bars = SignalLights.fetchYearBars(code, SignalLights.MARKET_TW)
        if (bars.isEmpty()) return 0
        return store.putStockBars(code, bars.map { it.date to it.close })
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
