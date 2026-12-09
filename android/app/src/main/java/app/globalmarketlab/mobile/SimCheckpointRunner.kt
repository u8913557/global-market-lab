package app.globalmarketlab.mobile

import android.content.Context
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.YearMonth
import java.util.concurrent.Callable
import java.util.concurrent.Executors

/**
 * 七本模擬帳戶檢查點的整合層（MarketStore ↔ SimAccounts 引擎）。
 *
 * - 價格：0050 與 21 檔宇宙用 quotes 表的最新收盤價（執行前先更新收盤
 *   行情）；上櫃債券 ETF（00687B／00679B／00937B）有收盤價但無 STOCK_DAY
 *   日線，DMAC 會自動跳過該檔，不用特別處理。
 * - 日線：加權指數用 index_bars；個股用 stock_bars（STOCK_DAY，上市股
 *   近 7 個月；DMAC 慢均線較長時資料不足的代號自動跳過）。
 * - 方法六週鎖定：檢查點當下由指數日線即時算出（鎖定以本週五為目標，
 *   取截至上週五的日線組成，與 Space 週五 21:35 鎖定同一批資料）。
 * - 方法七 HHT 鎖定：取 forecast_locks 今日的鎖定（07:30 定案優先，
 *   無定案用前晚 21:30 初估）。
 * - 目前只有手動執行：背景自動執行尚未接上 JobScheduler（檢查點時段
 *   09:05／12:10／13:20 與 ForecastRuns 的鎖定時段不同，需另排一支
 *   JobService，待編譯環境驗證後再接）。
 */
internal object SimCheckpointRunner {
    /** 依目前台北時間判斷應執行的檢查點；09:05 前回傳 null。 */
    fun currentCheckpoint(now: LocalDateTime): SimAccounts.SimCheckpoint? {
        val time = now.toLocalTime()
        return when {
            time >= LocalTime.of(13, 20) -> SimAccounts.SimCheckpoint.C1320
            time >= LocalTime.of(12, 10) -> SimAccounts.SimCheckpoint.C1210
            time >= LocalTime.of(9, 5) -> SimAccounts.SimCheckpoint.C0905
            else -> null
        }
    }

    /**
     * 手動執行一個檢查點：更新行情 → 組裝輸入 → 跑引擎 → 寫回 DB。
     * 同一日期＋檢查點只執行一次；0050 無報價時不執行（不標記已執行，
     * 更新行情後可再按一次）。回傳一句狀態訊息。
     */
    fun run(context: Context, store: MarketStore): String {
        val today = taipeiToday()
        if (today.dayOfWeek.value > 5) return "今日非交易日，不執行檢查點。"
        val checkpoint = currentCheckpoint(taipeiNow())
            ?: return "今日第一個檢查點 09:05 尚未到，請稍後再執行。"
        store.ensureSimAccounts(today)
        if (store.simCheckpointDone(today, checkpoint)) {
            return "今日 ${checkpoint.label} 檢查點已執行過，不重複執行。"
        }
        val warnings = mutableListOf<String>()
        val month = YearMonth.from(today)
        runCatching { MarketSync.loadIndex(store, month.minusMonths(6), month) }
            .onFailure { warnings.add("加權指數日線未更新") }
        runCatching { MarketSync.refreshClosingQuotes(context) }
            .onFailure { warnings.add("收盤行情未更新") }
        downloadUniverseBars(store)
        val prices = SimAccounts.TRADABLE_UNIVERSE.mapNotNull { code ->
            store.quote(code)?.let { code to it.close }
        }.toMap()
        val indexQuote = store.quote(SimAccounts.INDEX_PROXY)
            ?: return "0050 尚無報價，請先在今日頁更新行情後再執行檢查點。"
        val bars = store.bars()
        val friday = SimAccounts.fridayOfWeek(today)
        val lockBars = bars.filter { it.date <= friday.minusWeeks(1) }
        val weeklyLock = SimAccounts.weeklyLockFromSummary(WeeklyExpectation.summarize(lockBars))
        val hhtLock = SimAccounts.hhtLockFromForecasts(store.forecasts(), today)
        val prevClose = bars.lastOrNull { it.date < today }
        val input = SimAccounts.SimCheckpointInput(
            date = today,
            checkpoint = checkpoint,
            prices = prices,
            indexCloses = bars.map { it.close },
            stockCloses = SimAccounts.TRADABLE_UNIVERSE.associateWith { code ->
                store.stockBars(code).filter { it.date < today }.map { it.close }
            },
            weeklyLock = weeklyLock,
            hhtLock = hhtLock,
            isFirstSessionOfMonth = prevClose != null && prevClose.date.month != today.month,
        )
        val states = store.simAccounts().associateBy { it.key }
        val result = SimAccounts.runSimCheckpoint(input, states, store.simParams())
        store.saveSimCheckpoint(result, prices)
        val tradeCount = result.results.sumOf { it.trades.size }
        val traded = result.results.filter { it.trades.isNotEmpty() }
            .joinToString("、") { "${it.key.label} ${it.trades.size} 筆" }
        return buildString {
            append("已執行 $today ${checkpoint.label} 檢查點")
            append("（0050 報價 ${indexQuote.close}，基準 ${indexQuote.date}）：共 $tradeCount 筆交易")
            if (traded.isNotEmpty()) append("（$traded）")
            if (warnings.isNotEmpty()) append("；提醒：${warnings.joinToString("、")}。")
        }
    }

    /**
     * 補齊 21 檔宇宙的個股日線（上市股走 STOCK_DAY，上櫃股無此端點，
     * 由引擎自動跳過）。已存的月份會跳過，只補當月與缺口。
     */
    private fun downloadUniverseBars(store: MarketStore) {
        val pool = Executors.newFixedThreadPool(4)
        try {
            val futures = SimAccounts.TRADABLE_UNIVERSE.map { code ->
                pool.submit(Callable {
                    val market = store.quote(code)?.market ?: StockMarket.LISTED
                    if (market == StockMarket.LISTED) StockHistory.loadListed(store, code)
                })
            }
            futures.forEach { runCatching { it.get() } }
        } finally {
            pool.shutdownNow()
        }
    }
}
