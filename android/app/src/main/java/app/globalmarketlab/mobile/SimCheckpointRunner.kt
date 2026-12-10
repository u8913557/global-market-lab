package app.globalmarketlab.mobile

import android.content.Context
import org.json.JSONObject
import java.time.LocalDate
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
 * - 背景自動執行：SimCheckpointJobs（SimCheckpointJob.kt）以 JobScheduler
 *   每 15 分鐘檢查一次，落在檢查點時段且未執行時呼叫 run；週五 21:35 後
 *   未記錄時補記本週方法六個股週預測。需在編譯環境／手機上驗證。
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
    @Synchronized
    fun run(context: Context, store: MarketStore): String {
        val today = taipeiToday()
        if (today.dayOfWeek.value > 5) return "今日非交易日，不執行檢查點。"
        val checkpoint = currentCheckpoint(taipeiNow())
            ?: return "今日第一個檢查點 09:05 尚未到，請稍後再執行。"
        store.ensureSimAccounts(today)
        store.ensureMantraAccount()
        if (store.simCheckpointDone(today, checkpoint)) {
            return "今日 ${checkpoint.label} 檢查點已執行過，不重複執行。"
        }
        val warnings = mutableListOf<String>()
        val month = YearMonth.from(today)
        runCatching { MarketSync.loadIndex(store, month.minusMonths(6), month) }
            .onFailure { warnings.add("加權指數日線未更新") }
        runCatching { MarketSync.refreshClosingQuotes(context) }
            .onFailure { warnings.add("收盤行情未更新") }
        // 口訣宇宙由當下觀察名單動態推導（見 MantraAccount.universe），本檢查點
        // 內各處共用同一份，避免中途觀察名單異動造成不一致。
        val mantraUniverse = MantraAccount.universe(store.watchlist().map { it.code })
        downloadUniverseBars(store, mantraUniverse)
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
        // 口訣帳戶（同一檢查點；MIS 逐檔盤中行情，取不到時以 quotes 表備援）。
        // 七本帳戶仍用 21 檔。報價、日線收盤（口訣 08 用）都按口訣宇宙另外備齊。
        // 開局日之前只回傳預告，不交易、不寫入。
        val mantraPrices = mantraUniverse.mapNotNull { code ->
            store.quote(code)?.let { code to it.close }
        }.toMap()
        val mantraStockCloses = mantraUniverse.associateWith { code ->
            store.stockBars(code).filter { it.date < today }.map { it.close }
        }
        val mantraState = store.mantraAccount() ?: MantraAccount.newAccount()
        val mantraResult = MantraAccount.runMantraCheckpoint(
            MantraAccount.MantraCheckpointInput(
                date = today,
                checkpoint = checkpoint,
                sessions = mantraSessions(store, today, mantraPrices, mantraUniverse),
                stockCloses = mantraStockCloses,
            ),
            mantraState,
            mantraUniverse,
        )
        store.saveSimCheckpoint(result, prices)
        if (!mantraResult.preview) {
            store.saveMantraCheckpoint(
                mantraResult.result.state, mantraResult.result.trades, today, checkpoint, mantraPrices)
        }
        val tradeCount = result.results.sumOf { it.trades.size }
        val traded = result.results.filter { it.trades.isNotEmpty() }
            .joinToString("、") { "${it.key.label} ${it.trades.size} 筆" }
        return buildString {
            append("已執行 $today ${checkpoint.label} 檢查點")
            append("（0050 報價 ${indexQuote.close}，基準 ${indexQuote.date}）：共 $tradeCount 筆交易")
            if (traded.isNotEmpty()) append("（$traded）")
            if (mantraResult.preview) append("；口訣帳戶 2026-12-10 開局，今日為預告。")
            else if (mantraResult.result.trades.isNotEmpty()) append("；口訣策略 ${mantraResult.result.trades.size} 筆")
            if (warnings.isNotEmpty()) append("；提醒：${warnings.joinToString("、")}。")
        }
    }

    /**
     * 口訣檢查點的逐檔盤中行情：MIS getStockInfo 逐檔（昨收 y／開盤 o／
     * 逐檔範圍為口訣宇宙（當下觀察名單推導，見 [MantraAccount.universe]），
     * 七本帳戶仍用 21 檔。最高 h／最低 l／現價 z）；MIS 取不到或非當日
     * 資料時，以 quotes 表備援（昨收取最近一日收盤、現價取最新收盤價、
     * 開高低為 null）。
     */
    private fun mantraSessions(
        store: MarketStore, today: LocalDate, prices: Map<String, Double>,
        universe: List<String>,
    ): Map<String, MantraAccount.MantraSession> {
        val mis = runCatching { fetchMisSessions(today, universe) }.getOrNull().orEmpty()
        return universe.mapNotNull { code ->
            val session = mis[code] ?: fallbackSession(store, today, code, prices[code])
                ?: return@mapNotNull null
            code to session
        }.toMap()
    }

    private fun fetchMisSessions(
        today: LocalDate, universe: List<String>,
    ): Map<String, MantraAccount.MantraSession> {
        // 上櫃債券 ETF（00687B／00679B／00937B）走 otc_ 通道，其餘走 tse_ 通道。
        val channels = universe.joinToString("%7C") { code ->
            val market = if (code in setOf("00687B", "00679B", "00937B")) "otc" else "tse"
            "${market}_${code.lowercase()}.tw"
        }
        val payload = JSONObject(MarketSync.readPublicJson(
            "https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=$channels&json=1&delay=0",
            "GlobalMarketLab-Android/0.2.7"))
        val rows = payload.getJSONArray("msgArray")
        return (0 until rows.length()).mapNotNull { index ->
            val row = rows.optJSONObject(index) ?: return@mapNotNull null
            val code = row.optString("c").uppercase()
            if (code !in universe) return@mapNotNull null
            val date = MarketSync.marketDate(row.optString("d")) ?: return@mapNotNull null
            if (date != today) return@mapNotNull null
            val prevClose = MarketSync.number(row.optString("y"))?.takeIf { it > 0 } ?: return@mapNotNull null
            val price = MarketSync.number(row.optString("z"))?.takeIf { it > 0 } ?: return@mapNotNull null
            code to MantraAccount.MantraSession(
                prevClose = prevClose,
                open = MarketSync.number(row.optString("o"))?.takeIf { it > 0 },
                high = MarketSync.number(row.optString("h"))?.takeIf { it > 0 },
                low = MarketSync.number(row.optString("l"))?.takeIf { it > 0 },
                price = price,
            )
        }.toMap()
    }

    private fun fallbackSession(
        store: MarketStore, today: LocalDate, code: String, price: Double?,
    ): MantraAccount.MantraSession? {
        val prevClose = store.stockBars(code).lastOrNull { it.date < today }?.close ?: return null
        val close = price ?: return null
        return MantraAccount.MantraSession(prevClose, null, null, null, close)
    }

    /**
     * 補齊口訣宇宙的個股日線（當下觀察名單推導；七本帳戶只用其中 21 檔）
     * （上市股走 STOCK_DAY，上櫃股無此端點，由引擎自動跳過）。
     * 已存的月份會跳過，只補當月與缺口。
     */
    private fun downloadUniverseBars(store: MarketStore, universe: List<String>) {
        val pool = Executors.newFixedThreadPool(4)
        try {
            val futures = universe.map { code ->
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
