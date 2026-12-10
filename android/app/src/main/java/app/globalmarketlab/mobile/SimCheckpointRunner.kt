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
    /**
     * 依目前台北時間判斷應執行的檢查點；時段外回傳 null。
     * 每個檢查點只有起算 60 分鐘的寬限（09:05–10:05、12:10–13:10、
     * 13:20–14:20），與 [SimCheckpointJob.dueCheckpoint] 的判定一致
     *（a48：舊版無上界，23:00 手動執行仍會跑 13:20 檢查點並以該時段
     * 記帳；時段外不補跑，錯過等明日）。
     */
    fun currentCheckpoint(now: LocalDateTime): SimAccounts.SimCheckpoint? {
        val time = now.toLocalTime()
        return when {
            time >= LocalTime.of(13, 20) && time < LocalTime.of(14, 20) -> SimAccounts.SimCheckpoint.C1320
            time >= LocalTime.of(12, 10) && time < LocalTime.of(13, 10) -> SimAccounts.SimCheckpoint.C1210
            time >= LocalTime.of(9, 5) && time < LocalTime.of(10, 5) -> SimAccounts.SimCheckpoint.C0905
            else -> null
        }
    }

    /**
     * 手動執行一個檢查點：更新行情 → 組裝輸入 → 跑引擎 → 寫回 DB。
     * 同一日期＋檢查點只執行一次；0050 無報價時不執行（不標記已執行，
     * 更新行情後可再按一次）。回傳一句狀態訊息。
     *
     * 逐檔新鮮度（a46，架構檢視第 4 項；修 Android 假日檢查點用過期報價
     * 執行的 bug）：每檔只認 `quote.day == today` 的報價；缺價／舊價的
     * 檔位該檢查點不交易（價格不進 prices map，引擎本來就跳過無價檔），
     * 並列入訊息；0050 本身非當日價時整個檢查點不執行、連快照都不寫。
     * 快照估值沿用舊價的帳戶標 stale（見 saveSimCheckpoint／
     * saveMantraCheckpoint 的 stale 旗標）。
     */
    @Synchronized
    fun run(context: Context, store: MarketStore): String {
        val today = taipeiToday()
        if (today.dayOfWeek.value > 5) return "今日非交易日，不執行檢查點。"
        val now = taipeiNow()
        val checkpoint = currentCheckpoint(now)
            ?: return if (now.toLocalTime() < LocalTime.of(9, 5)) {
                "今日第一個檢查點 09:05 尚未到，請稍後再執行。"
            } else {
                "今日三個檢查點時段皆已過（09:05–10:05、12:10–13:10、13:20–14:20），不補跑，請明日再執行。"
            }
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
        // 逐檔驗報價日期：只有當日報價才進 prices；缺價／舊價的檔位跳過不交易。
        val quoteByCode = SimAccounts.TRADABLE_UNIVERSE.associateWith { store.quote(it) }
        val staleCodes = quoteByCode.filter { (_, quote) -> quote != null && quote.date != today }.keys
        val missingCodes = quoteByCode.filter { (_, quote) -> quote == null }.keys
        val prices = quoteByCode.mapNotNull { (code, quote) ->
            if (quote != null && quote.date == today) code to quote.close else null
        }.toMap()
        val indexQuote = store.quote(SimAccounts.INDEX_PROXY)
            ?: return "0050 尚無報價，請先在今日頁更新行情後再執行檢查點。"
        // t00 等價守門：0050 報價不是今天的，代表今日尚未收盤／休市，
        // 整個檢查點不執行，連當日總值快照都不寫（假日不再用舊價跑檢查點）。
        if (indexQuote.date != today) {
            return "今日尚無當日收盤行情（0050 最新報價為 ${indexQuote.date}，疑似休市），本次檢查點未執行。"
        }
        val bars = store.bars()
        val friday = SimAccounts.fridayOfWeek(today)
        val lockBars = bars.filter { it.date <= friday.minusWeeks(1) }
        val weeklySummary = WeeklyExpectation.summarize(lockBars)
        // 方法六週鎖定新鮮度：摘要基準日落後今天超過 14 天就不用，
        // 避免舊期望值鎖成下週方向（與 ForecastRuns 的 14 天閘門同口徑）。
        val weeklyLock = if (weeklySummary != null &&
            java.time.temporal.ChronoUnit.DAYS.between(weeklySummary.asOf, today) > 14
        ) {
            warnings.add("方法六週預測摘要已逾 14 天未更新，本檢查點不用週鎖定")
            null
        } else {
            SimAccounts.weeklyLockFromSummary(weeklySummary)
        }
        val hhtLock = SimAccounts.hhtLockFromForecasts(store.forecasts(), today)
        val prevClose = bars.lastOrNull { it.date < today }
        // DCA 月首判定依賴指數日線的上一筆收盤月份（與 Space 相同算法，
        // Space 每次現抓歷史、Android 用本機 index_bars）：上一筆收盤逾
        // 10 天前或完全沒有時，日線已斷、月份不可信（a48）——isFirstSessionOfMonth
        // 不猜、直接 false，evalDca 另以 indexBarsStale 報明原因；寧可跳過
        // 本月 DCA，也不拿月中誤判當月首買進。
        val indexBarsStale = prevClose == null ||
            java.time.temporal.ChronoUnit.DAYS.between(prevClose.date, today) > 10
        if (indexBarsStale) {
            warnings.add("加權指數日線逾 10 天未更新（上一筆 ${prevClose?.date ?: "無"}），DCA 月首判定暫停")
        }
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
            isFirstSessionOfMonth = !indexBarsStale && prevClose != null && prevClose.date.month != today.month,
            indexBarsStale = indexBarsStale,
            // DCA 本月已買過就不再買（SQL 查本月既有買進，見 MarketStore.hasSimTradeThisMonth）。
            dcaAlreadyBoughtThisMonth = store.hasSimTradeThisMonth(
                SimAccounts.SimAccountKey.DCA.key, SimAccounts.INDEX_PROXY,
                SimAccounts.SimSide.BUY, month,
            ),
        )
        val states = store.simAccounts().associateBy { it.key }
        val result = SimAccounts.runSimCheckpoint(input, states, store.simParams())
        // 口訣帳戶（同一檢查點；MIS 逐檔盤中行情，取不到時以 quotes 表備援）。
        // 七本帳戶仍用 21 檔。報價、日線收盤（口訣 08 用）都按口訣宇宙另外備齊。
        // 開局日之前只回傳預告，不交易、不寫入。
        // 口訣價同樣只認當日報價（a46）：舊價檔位不進 mantraPrices，連帶
        // fallbackSession 也會因無當日價而回傳 null，該檔本檢查點不交易。
        val mantraPrices = mantraUniverse.mapNotNull { code ->
            store.quote(code)?.takeIf { it.date == today }?.let { code to it.close }
        }.toMap()
        val mantraStaleCodes = mantraUniverse.filter { code ->
            val quote = store.quote(code)
            quote == null || quote.date != today
        }.toSet()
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
        // 檢查點寫入與 DCA 防重買包進同一交易（a46，架構檢視第 1／29 項）：
        // saveSimCheckpoint／saveMantraCheckpoint 各自是單一 transaction，
        // 交易 INSERT OR IGNORE（唯一索引背書）讓重跑不重複寫入。
        // 快照 stale：帳戶部位裡任一檔缺當日價，快照估值就沿用了舊價／均價。
        val staleByAccount = result.results.associate { account ->
            account.key.key to account.state.positions.keys.any { code ->
                code in staleCodes || code in missingCodes
            }
        }
        store.saveSimCheckpoint(result, prices, staleByAccount)
        if (!mantraResult.preview) {
            val mantraStale = mantraResult.result.state.positions.keys.any { it in mantraStaleCodes }
            store.saveMantraCheckpoint(
                mantraResult.result.state, mantraResult.result.trades, today, checkpoint, mantraPrices,
                stale = mantraStale,
            )
        }
        val tradeCount = result.results.sumOf { it.trades.size }
        val traded = result.results.filter { it.trades.isNotEmpty() }
            .joinToString("、") { "${it.key.label} ${it.trades.size} 筆" }
        val skipped = (staleCodes + missingCodes).sorted()
        return buildString {
            append("已執行 $today ${checkpoint.label} 檢查點")
            append("（0050 報價 ${indexQuote.close}，基準 ${indexQuote.date}）：共 $tradeCount 筆交易")
            if (traded.isNotEmpty()) append("（$traded）")
            if (mantraResult.preview) append("；口訣帳戶 2026-12-10 開局，今日為預告。")
            else if (mantraResult.result.trades.isNotEmpty()) append("；口訣策略 ${mantraResult.result.trades.size} 筆")
            if (skipped.isNotEmpty()) append("；以下 ${skipped.size} 檔無當日報價、本檢查點未交易：${skipped.joinToString("、")}。")
            if (staleByAccount.values.any { it }) append("；部分快照沿用舊價估值，已標 stale。")
            if (warnings.isNotEmpty()) append("；提醒：${warnings.joinToString("、")}。")
        }
    }

    /**
     * 口訣檢查點的逐檔盤中行情：MIS getStockInfo 逐檔（昨收 y／開盤 o／
     * 逐檔範圍為口訣宇宙（當下觀察名單推導，見 [MantraAccount.universe]），
     * 七本帳戶仍用 21 檔。最高 h／最低 l／現價 z）；MIS 取不到或非當日
     * 資料時，以 quotes 表備援——備援只認當日報價（a46），舊收盤不當
     * 現價用，缺價的檔位該檢查點不交易（昨收取最近一日收盤、現價取
     * 當日收盤價、開高低為 null）。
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
        // a46：備援價也只認當日報價。quotes 表的最新收盤若不是今天（假日
        // 或行情未更新），不得拿舊收盤當「現價」執行口訣交易，該檔跳過。
        if (store.quote(code)?.date != today) return null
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
