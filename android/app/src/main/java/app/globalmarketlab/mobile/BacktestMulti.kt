package app.globalmarketlab.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.YearMonth
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters
import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * 回測多策略（本地計算，對照 Space 版 strategy.tsx / strategy-single.tsx /
 * strategy-grid.tsx / strategy-walkforward.tsx / strategy-compare.tsx /
 * strategy-seasonality.tsx 與 server/src/engine.ts 的回測概念）。
 *
 * - 只新增本檔案，不動既有檔案；UI 整合由總協調在 MainActivity.backtests()
 *   接上（見回報的整合步驟）。
 * - 成本模型直接重用 [SimAccounts.SimCosts]（手續費 0.1425%×0.6 折、低消
 *   NT$20，賣出稅 ETF 0.1%／股票 0.3%，整數股、現金可買股數算法與模擬
 *   交易相同）；訊號邏輯盡量重用既有公開函式：
 *   雙均線用 [MarketEngine.signals]、方法一技術子模型用
 *   [SimAccounts.techProbability]、方法六用 [WeeklyExpectation.summarize] ＋
 *   [SimAccounts.weeklyLockFromSummary]、方法七用 [HhtForecast.estimate]、
 *   布林帶沿用與 [SimAccounts] 相同的母體標準差算法（該函式為 private，
 *   故在本檔重寫一份，數學定義相同）。
 * - 執行規則（與 MarketEngine.backtest 不同，特此說明）：訊號以收盤價計算，
 *   次一交易日開盤執行，避免前視偏差；個股日線的開盤價即收盤價
 *   （MarketStore.stockBars 只存收盤），故個股實際上是次一交易日收盤執行。
 *   買進持有則在區間第一個交易日開盤買進。
 * - 不含股息、不含滑價；報酬、基準、超額、最大回撤、勝率、獲利因子、夏普
 *   值的定義與 Space engine.ts 的 PerfStats 相同（夏普以日報酬母體標準差
 *   ×√252；勝率與獲利因子只計已平倉的賣出交易）。
 * - 資料限制（本地計算的硬上限）：
 *   個股日線來自 StockHistory.loadListed，只存近 7 個月（MONTHS_BACK = 7，
 *   既有檔案未改）；上櫃債券 ETF（00687B／00679B／00937B）無 TWSE
 *   STOCK_DAY 日線，無法回測；美股觀察 11 檔在 Space 的策略範圍外（僅報價
 *   顯示、美元計價、成本模型為台股規則），本檔不納入。
 *   方法六需 130 筆日線、方法七需 60 筆、方法一需 30 筆；個股僅約 140 筆，
 *   方法六幾乎只能測到最後兩週，建議改用加權指數並下載多年日線。
 */
object BacktestMulti {
    /** 回測初始資金（NT$），與模擬交易七本帳戶的開局相同。 */
    const val STARTING_CASH = SimAccounts.STARTING_CASH

    /** 加權指數在標的清單中的代號（顯示用，日線取自 MarketStore.bars()）。 */
    const val INDEX_CODE = "加權指數"
    const val INDEX_NAME = "加權指數"

    /** 無 TWSE STOCK_DAY 日線的上櫃代號（與 Space strategy-shared OTC_CODES 相同）。 */
    val OTC_NO_HISTORY: Set<String> = setOf("00687B", "00679B", "00937B")

    /** 觀察名單 32 檔中，不在 21 檔可交易宇宙內的 11 檔 watch-only（代號與名稱皆公開）。 */
    val WATCH_ONLY_11: List<WatchSymbol> = listOf(
        WatchSymbol("2303", "聯電"), WatchSymbol("2603", "長榮"),
        WatchSymbol("2881", "富邦金"), WatchSymbol("2412", "中華電"),
        WatchSymbol("6669", "緯穎"), WatchSymbol("3017", "奇鋐"),
        WatchSymbol("2308", "台達電"), WatchSymbol("3711", "日月光投控"),
        WatchSymbol("2408", "南亞科"), WatchSymbol("00713", "元大台灣高息低波"),
        WatchSymbol("00929", "復華台灣科技優息"),
    )

    /** 32 檔觀察名單的代號→名稱（只含代號與公開名稱，不含股數與成本）。 */
    val UNIVERSE_NAMES: Map<String, String> = mapOf(
        "0050" to "元大台灣50", "0056" to "元大高股息",
        "00878" to "國泰永續高股息", "00919" to "群益台灣精選高息",
        "2884" to "玉山金", "006208" to "富邦台50",
        "00687B" to "國泰20年美債", "00646" to "元大S&P500",
        "00662" to "富邦NASDAQ-100", "00679B" to "元大美債20年",
        "00937B" to "群益ESG投等債20+", "00918" to "大華優利高填息30",
        "00891" to "中信關鍵半導體", "00927" to "群益半導體收益",
        "009800" to "中信NASDAQ", "1101" to "台泥",
        "2330" to "台積電", "2454" to "聯發科", "2317" to "鴻海",
        "2382" to "廣達", "3231" to "緯創",
        "2303" to "聯電", "2603" to "長榮", "2881" to "富邦金",
        "2412" to "中華電", "6669" to "緯穎", "3017" to "奇鋐",
        "2308" to "台達電", "3711" to "日月光投控", "2408" to "南亞科",
        "00713" to "元大台灣高息低波", "00929" to "復華台灣科技優息",
    )

    /** 觀察名單 32 檔＝21 檔可交易宇宙＋11 檔 watch-only（順序與 Space WATCHLIST 相同）。 */
    val UNIVERSE_32: List<WatchSymbol> =
        SimAccounts.TRADABLE_UNIVERSE.map { WatchSymbol(it, UNIVERSE_NAMES[it] ?: it) } + WATCH_ONLY_11

    /** 回測標的：加權指數（日線取自 index_bars）或一檔個股（日線取自 stock_bars）。 */
    data class BtTarget(val code: String, val name: String, val isIndex: Boolean = false)

    /** 六種策略（預設參數與模擬交易／Space 預設相同）。 */
    enum class BtStrategy(val label: String) {
        DMAC("雙均線交叉"),
        BUYHOLD("買進持有"),
        BBANDS("布林帶均值回歸"),
        WEEKLY("方法六・週期望值"),
        HHT("方法七・HHT"),
        GP_MODEL("方法一・技術子模型"),
    }

    /** 策略參數（預設值與 SimAccounts.SimParams／Space DEFAULT_PARAMS 相同）。 */
    data class BtParams(
        val fast: Int = 10,
        val slow: Int = 50,
        val bbPeriod: Int = 20,
        val bbMult: Double = 2.0,
        val flatBand: Double = WeeklyExpectation.FLAT_BAND,
        val entry: Double = 55.0,
        val exit: Double = 45.0,
    )

    data class BtTrade(
        val date: LocalDate, val side: SimAccounts.SimSide, val shares: Long,
        val price: Double, val amount: Double, val commission: Double,
        val tax: Double, val realizedPnl: Double?,
    )

    data class BtResult(
        val code: String, val name: String, val strategy: BtStrategy,
        val paramsLabel: String, val from: LocalDate, val to: LocalDate,
        val barsUsed: Int, val startingCash: Double, val endingValue: Double,
        val returnPct: Double, val benchmarkPct: Double, val excessPct: Double,
        val maxDrawdownPct: Double, val maxDrawdownDays: Int,
        val trades: List<BtTrade>, val winRatePct: Double?,
        val profitFactor: Double?, val sharpe: Double?,
        val equity: List<Double>, val note: String,
    )

    /** 單次回測的結果：result 為 null 時以 skippedReason 說明原因。 */
    data class BtOutcome(val result: BtResult?, val skippedReason: String?)

    data class GridRow(val label: String, val params: BtParams, val result: BtResult)

    data class GridResult(
        val strategy: BtStrategy, val code: String, val name: String,
        val rows: List<GridRow>, val skipped: Int,
        val bestReturn: GridRow?, val bestSharpe: GridRow?, val note: String,
    )

    data class WalkForwardResult(
        val strategy: BtStrategy, val code: String, val name: String,
        val splitDate: LocalDate, val bestLabel: String,
        val inSampleBestReturn: Double, val oosBestReturn: Double,
        val oosDefaultReturn: Double, val bestBeatsDefault: Boolean,
        val note: String,
    )

    data class MonthStat(
        val month: Int, val years: Int, val avgPct: Double, val medianPct: Double,
        val winRatePct: Double, val bestPct: Double, val worstPct: Double,
    )

    data class SeasonCombo(val months: List<Int>, val totalReturnPct: Double, val segments: Int)

    data class SeasonalityResult(
        val code: String, val name: String, val completeYears: List<Int>,
        val months: List<MonthStat>, val bestCombos: List<SeasonCombo>, val note: String,
    )

    // ------------------------------------------------------------------
    // 標的清單與資料載入
    // ------------------------------------------------------------------
    /**
     * 回測標的清單：加權指數＋觀察名單 32 檔＋本機持股與自選觀察中
     * 不在 32 檔內的代號（去重）。上櫃債券 ETF 仍列出，但回測時會以
     * 無日線為由跳過（見 [runForTarget]）。
     */
    fun targetsFor(store: MarketStore): List<BtTarget> {
        val seen = mutableSetOf<String>()
        val out = mutableListOf<BtTarget>()
        fun add(code: String, name: String, isIndex: Boolean = false) {
            if (seen.add(code)) out.add(BtTarget(code, name, isIndex))
        }
        add(INDEX_CODE, INDEX_NAME, true)
        UNIVERSE_32.forEach { add(it.code, it.name) }
        store.holdings().forEach { add(it.code, it.name) }
        store.watchlist().forEach { add(it.code, it.name) }
        return out
    }

    /** 該標的本機已存的日線（加權指數取 index_bars，個股取 stock_bars）。 */
    fun barsFor(store: MarketStore, target: BtTarget): List<Bar> =
        if (target.isIndex) store.bars() else store.stockBars(target.code)

    /**
     * 下載該標的日線：加權指數下載所選區間往前 4 個月到迄日的月份
     *（與既有 backtests() 的下載範圍相同）；個股下載近 7 個月
     *（StockHistory.loadListed 的上限）。回傳一句狀態訊息；
     * 上櫃債券 ETF 無日線可下載。
     */
    fun downloadTarget(store: MarketStore, target: BtTarget, from: LocalDate, to: LocalDate): String {
        if (target.isIndex) {
            MarketSync.loadIndex(store, YearMonth.from(from.minusMonths(4)), YearMonth.from(to))
            return "加權指數日線已下載，可以離線回測。"
        }
        if (target.code in OTC_NO_HISTORY) {
            return "${target.code} ${target.name} 為上櫃債券 ETF，無 TWSE STOCK_DAY 日線，無法下載。"
        }
        val stored = StockHistory.loadListed(store, target.code)
        return if (stored > 0) "${target.code} 已下載 $stored 筆日線（近 7 個月）。"
        else "${target.code} 日線下載失敗，請稍後再試。"
    }

    // ------------------------------------------------------------------
    // 單一策略回測
    // ------------------------------------------------------------------
    /** 對一個標的跑一次單一策略（含上櫃無日線與本機無日線的跳過說明）。 */
    fun runForTarget(
        store: MarketStore, target: BtTarget, strategy: BtStrategy,
        from: LocalDate, to: LocalDate,
        params: BtParams = BtParams(), cash: Double = STARTING_CASH,
    ): BtOutcome {
        if (!target.isIndex && target.code in OTC_NO_HISTORY) {
            return BtOutcome(null, "${target.code} ${target.name} 為上櫃債券 ETF，無 TWSE STOCK_DAY 日線，無法回測。")
        }
        val bars = barsFor(store, target)
        if (bars.isEmpty()) {
            return BtOutcome(null, if (target.isIndex) "本機尚無加權指數日線，請先下載所選區間行情。"
            else "本機尚無 ${target.code} 日線，請先下載個股日線（近 7 個月）。")
        }
        return run(bars, target.code, target.name, strategy, from, to, params, cash)
    }

    /**
     * 單一策略回測（純計算，不碰 DB、不下載）。
     * bars 為該標的全部本機日線（需按日期排序，函式內會再排一次）；
     * 區間外的日線只作訊號暖機，不交易。
     */
    fun run(
        bars: List<Bar>, code: String, name: String, strategy: BtStrategy,
        from: LocalDate, to: LocalDate,
        params: BtParams = BtParams(), cash: Double = STARTING_CASH,
    ): BtOutcome {
        require(from <= to) { "起日須早於或等於迄日。" }
        require(cash > 0 && cash.isFinite()) { "初始資金須為正數。" }
        val sorted = bars.sortedBy { it.date }
        val inRange = sorted.indices.filter { sorted[it].date in from..to }
        if (inRange.isEmpty()) {
            return BtOutcome(null, "所選區間（${from}～${to}）內沒有交易日。")
        }
        val minBars = when (strategy) {
            BtStrategy.DMAC -> params.slow + 2
            BtStrategy.BBANDS -> params.bbPeriod + 2
            BtStrategy.GP_MODEL -> 30
            BtStrategy.WEEKLY -> 130
            BtStrategy.HHT -> 60
            BtStrategy.BUYHOLD -> 1
        }
        if (sorted.size < minBars) {
            val hint = if (strategy == BtStrategy.WEEKLY)
                "個股日線僅近 7 個月，方法六建議改用加權指數並下載多年日線。" else ""
            return BtOutcome(null, "${strategy.label}至少需要 $minBars 筆日線（目前 ${sorted.size} 筆）。$hint")
        }
        val closes = sorted.map { it.close }
        val signals: List<SimAccounts.SimSide?> = when (strategy) {
            BtStrategy.DMAC -> MarketEngine.signals(sorted, params.fast, params.slow).map {
                when (it) {
                    "buy" -> SimAccounts.SimSide.BUY
                    "sell" -> SimAccounts.SimSide.SELL
                    else -> null
                }
            }
            BtStrategy.BBANDS -> bbandsSignals(closes, params.bbPeriod, params.bbMult)
            BtStrategy.GP_MODEL -> gpSignals(closes, params.entry, params.exit)
            BtStrategy.WEEKLY -> weeklySignals(sorted, params.flatBand)
            BtStrategy.HHT -> hhtSignals(closes, params.entry, params.exit)
            BtStrategy.BUYHOLD -> List<SimAccounts.SimSide?>(sorted.size) { null }
        }
        val book = Book(code, cash)
        val firstIdx = inRange.first()
        val lastIdx = inRange.last()
        val equity = mutableListOf<Double>()
        var peak = cash
        var drawdown = 0.0
        var drawdownDays = 0
        var currentDrawdownDays = 0
        for (j in inRange) {
            val bar = sorted[j]
            if (strategy == BtStrategy.BUYHOLD) {
                if (j == firstIdx) book.buy(bar.date, bar.open)
            } else {
                when (signals.getOrNull(j - 1)) {
                    SimAccounts.SimSide.BUY -> book.buy(bar.date, bar.open)
                    SimAccounts.SimSide.SELL -> book.sell(bar.date, bar.open)
                    else -> {}
                }
            }
            val value = book.value(bar.close)
            equity.add(value)
            if (value >= peak) {
                peak = value
                currentDrawdownDays = 0
            } else {
                currentDrawdownDays++
                if (currentDrawdownDays > drawdownDays) drawdownDays = currentDrawdownDays
            }
            val dd = (value / peak - 1) * 100
            if (dd < drawdown) drawdown = dd
        }
        val ending = equity.last()
        val returnPct = (ending / cash - 1) * 100
        val firstOpen = sorted[firstIdx].open
        val lastClose = sorted[lastIdx].close
        val benchmarkPct = if (firstOpen > 0) (lastClose / firstOpen - 1) * 100 else 0.0
        val sells = book.trades.filter { it.side == SimAccounts.SimSide.SELL && it.realizedPnl != null }
        val winRatePct = if (sells.isEmpty()) null
        else sells.count { (it.realizedPnl ?: 0.0) > 0 }.toDouble() / sells.size * 100
        val grossWin = sells.filter { (it.realizedPnl ?: 0.0) > 0 }.sumOf { it.realizedPnl ?: 0.0 }
        val grossLoss = sells.filter { (it.realizedPnl ?: 0.0) < 0 }.sumOf { -(it.realizedPnl ?: 0.0) }
        val profitFactor = if (sells.isEmpty() || grossLoss <= 0) null else grossWin / grossLoss
        val sharpe = sharpeOf(equity)
        return BtOutcome(
            BtResult(
                code = code, name = name, strategy = strategy,
                paramsLabel = paramsLabel(strategy, params),
                from = sorted[firstIdx].date, to = sorted[lastIdx].date,
                barsUsed = inRange.size, startingCash = cash, endingValue = ending,
                returnPct = returnPct, benchmarkPct = benchmarkPct,
                excessPct = returnPct - benchmarkPct,
                maxDrawdownPct = drawdown, maxDrawdownDays = drawdownDays,
                trades = book.trades.toList(), winRatePct = winRatePct,
                profitFactor = profitFactor, sharpe = sharpe,
                equity = equity.toList(), note = strategyNote(strategy),
            ),
            null,
        )
    }

    /** 策略比較：同一標的、同一區間，六種策略各跑一次（預設參數），依報酬率由高到低排序，跳過的策略排在最後。 */
    fun compareForTarget(
        store: MarketStore, target: BtTarget,
        from: LocalDate, to: LocalDate, cash: Double = STARTING_CASH,
    ): List<BtOutcome> {
        if (!target.isIndex && target.code in OTC_NO_HISTORY) {
            return listOf(BtOutcome(null, "${target.code} ${target.name} 為上櫃債券 ETF，無 TWSE STOCK_DAY 日線，無法回測。"))
        }
        val bars = barsFor(store, target)
        if (bars.isEmpty()) {
            return listOf(BtOutcome(null, if (target.isIndex) "本機尚無加權指數日線，請先下載所選區間行情。"
            else "本機尚無 ${target.code} 日線，請先下載個股日線（近 7 個月）。"))
        }
        return BtStrategy.entries
            .map { run(bars, target.code, target.name, it, from, to, BtParams(), cash) }
            .sortedByDescending { it.result?.returnPct ?: Double.NEGATIVE_INFINITY }
    }

    // ------------------------------------------------------------------
    // 網格搜尋（參數範圍與 Space GRID_DEFAULT_SPECS 相同）
    // ------------------------------------------------------------------
    /** 雙均線網格：短 5–30 日（步進 5）、長 20–120 日（步進 10）。 */
    fun gridDmac(
        bars: List<Bar>, code: String, name: String,
        from: LocalDate, to: LocalDate, cash: Double = STARTING_CASH,
    ): GridResult {
        val warmup = bars.count { it.date < from }
        val rows = mutableListOf<GridRow>()
        var skipped = 0
        for (fast in listOf(5, 10, 15, 20, 25, 30)) {
            for (slow in listOf(20, 30, 40, 50, 60, 80, 100, 120)) {
                // 短須小於長；且區間起日前須有 slow+1 筆暖機日線，
                // 否則各組合的有效起始日不同，報酬無法直接比較。
                if (fast >= slow || warmup < slow + 1) {
                    skipped++
                    continue
                }
                val params = BtParams(fast = fast, slow = slow)
                val result = run(bars, code, name, BtStrategy.DMAC, from, to, params, cash).result
                if (result == null) skipped++
                else rows.add(GridRow("短 $fast 日／長 $slow 日", params, result))
            }
        }
        return finishGrid(BtStrategy.DMAC, code, name, rows, skipped,
            "網格範圍與 Space 預設相同（短 5–30 日、長 20–120 日）；暖機日線不足的組合已跳過——若要測長均線，請把起日往後移或先下載更多日線。最佳參數為樣本內最佳，不代表未來表現。")
    }

    /** 布林帶網格：均線 10–30 日（步進 5）、標準差 1.5–2.5σ（步進 0.5）。 */
    fun gridBbands(
        bars: List<Bar>, code: String, name: String,
        from: LocalDate, to: LocalDate, cash: Double = STARTING_CASH,
    ): GridResult {
        val warmup = bars.count { it.date < from }
        val rows = mutableListOf<GridRow>()
        var skipped = 0
        for (period in listOf(10, 15, 20, 25, 30)) {
            for (mult in listOf(1.5, 2.0, 2.5)) {
                if (warmup < period + 1) {
                    skipped++
                    continue
                }
                val params = BtParams(bbPeriod = period, bbMult = mult)
                val result = run(bars, code, name, BtStrategy.BBANDS, from, to, params, cash).result
                if (result == null) skipped++
                else rows.add(GridRow("${period} 日・${fmt1(mult)}σ", params, result))
            }
        }
        return finishGrid(BtStrategy.BBANDS, code, name, rows, skipped,
            "網格範圍與 Space 預設相同（均線 10–30 日、標準差 1.5–2.5σ）；暖機日線不足的組合已跳過。最佳參數為樣本內最佳，不代表未來表現。")
    }

    private fun finishGrid(
        strategy: BtStrategy, code: String, name: String,
        rows: List<GridRow>, skipped: Int, note: String,
    ): GridResult {
        val bestReturn = rows.maxByOrNull { it.result.returnPct }
        val bestSharpe = rows.filter { it.result.sharpe != null }
            .maxByOrNull { it.result.sharpe ?: Double.NEGATIVE_INFINITY }
        return GridResult(strategy, code, name, rows, skipped, bestReturn, bestSharpe, note)
    }

    /** 對一個標的跑網格搜尋；只支援雙均線與布林帶，其他策略回傳 null。 */
    fun gridForTarget(
        store: MarketStore, target: BtTarget, strategy: BtStrategy,
        from: LocalDate, to: LocalDate, cash: Double = STARTING_CASH,
    ): GridResult? {
        if (strategy != BtStrategy.DMAC && strategy != BtStrategy.BBANDS) return null
        if (!target.isIndex && target.code in OTC_NO_HISTORY) {
            return GridResult(strategy, target.code, target.name, emptyList(), 0, null, null,
                "${target.code} ${target.name} 為上櫃債券 ETF，無 TWSE STOCK_DAY 日線，無法回測。")
        }
        val bars = barsFor(store, target)
        if (bars.isEmpty()) {
            return GridResult(strategy, target.code, target.name, emptyList(), 0, null, null,
                if (target.isIndex) "本機尚無加權指數日線，請先下載所選區間行情。"
                else "本機尚無 ${target.code} 日線，請先下載個股日線（近 7 個月）。")
        }
        return if (strategy == BtStrategy.DMAC) gridDmac(bars, target.code, target.name, from, to, cash)
        else gridBbands(bars, target.code, target.name, from, to, cash)
    }

    // ------------------------------------------------------------------
    // Walk-Forward：前段網格選參、後段驗證是否贏過現行預設參數
    // ------------------------------------------------------------------
    /**
     * Walk-Forward（只支援雙均線與布林帶）：
     * 以區間內交易日數對半切分，前段跑網格選出報酬最佳參數，後段分別以
     * 最佳參數與現行預設參數（雙均線 10／50、布林帶 20 日・2.0σ）回測，
     * 比較後段報酬。任一段少於 30 個交易日、前段網格無有效組合、
     * 或後段任一回測無結果時回傳 null。
     */
    fun walkForwardForTarget(
        store: MarketStore, target: BtTarget, strategy: BtStrategy,
        from: LocalDate, to: LocalDate, cash: Double = STARTING_CASH,
    ): WalkForwardResult? {
        if (strategy != BtStrategy.DMAC && strategy != BtStrategy.BBANDS) return null
        if (!target.isIndex && target.code in OTC_NO_HISTORY) return null
        val bars = barsFor(store, target).sortedBy { it.date }
        if (bars.isEmpty()) return null
        val inRange = bars.indices.filter { bars[it].date in from..to }
        if (inRange.size < 60) return null
        val splitIdx = inRange[inRange.size / 2]
        val splitDate = bars[splitIdx].date
        val grid = if (strategy == BtStrategy.DMAC)
            gridDmac(bars, target.code, target.name, from, splitDate, cash)
        else gridBbands(bars, target.code, target.name, from, splitDate, cash)
        val best = grid.bestReturn ?: return null
        val oosFrom = splitDate.plusDays(1)
        val oosBest = run(bars, target.code, target.name, strategy, oosFrom, to, best.params, cash).result
            ?: return null
        val oosDefault = run(bars, target.code, target.name, strategy, oosFrom, to, BtParams(), cash).result
            ?: return null
        return WalkForwardResult(
            strategy = strategy, code = target.code, name = target.name,
            splitDate = splitDate, bestLabel = best.label,
            inSampleBestReturn = best.result.returnPct,
            oosBestReturn = oosBest.returnPct, oosDefaultReturn = oosDefault.returnPct,
            bestBeatsDefault = oosBest.returnPct > oosDefault.returnPct,
            note = "前段（${from}～${splitDate}）網格選出 ${best.label}（報酬 ${fmtPct(best.result.returnPct)}）；" +
                "後段（${oosFrom}～${to}）最佳參數報酬 ${fmtPct(oosBest.returnPct)}，" +
                "現行預設參數報酬 ${fmtPct(oosDefault.returnPct)}。",
        )
    }

    // ------------------------------------------------------------------
    // 季節性分析（與 Space strategy-seasonality.tsx 同概念）
    // ------------------------------------------------------------------
    /**
     * 季節性分析：以月收盤價算每月報酬，統計各曆月在完整年度的平均／中位數／
     * 勝率，並窮舉 4095 種「每年只持有某幾個月」組合的總報酬（其餘月份空手、
     * 報酬以 0% 計，不含交易成本與股息），取前 5 名。
     * 需至少 2 個完整年度（每年 12 個月皆有月收盤價，且 1 月需前一年 12 月
     * 收盤價才能算報酬）；不足時回傳 null。個股日線僅近 7 個月，
     * 一律不足；加權指數需先下載涵蓋 2 個完整年度的日線。
     */
    fun seasonalityForTarget(store: MarketStore, target: BtTarget): SeasonalityResult? {
        val bars = barsFor(store, target)
        return seasonality(bars, target.code, target.name)
    }

    fun seasonality(bars: List<Bar>, code: String, name: String): SeasonalityResult? {
        val sorted = bars.sortedBy { it.date }
        if (sorted.isEmpty()) return null
        val monthEnd = sorted.groupBy { YearMonth.from(it.date) }
            .mapValues { (_, monthBars) -> monthBars.maxBy { it.date }.close }
        val startYm = YearMonth.from(sorted.first().date)
        val endYm = YearMonth.from(sorted.last().date)
        val years = (startYm.year..endYm.year).filter { year ->
            (1..12).all { month -> YearMonth.of(year, month) in monthEnd } &&
                YearMonth.of(year - 1, 12) in monthEnd
        }
        if (years.size < 2) return null
        fun monthReturn(year: Int, month: Int): Double {
            val ym = YearMonth.of(year, month)
            return (monthEnd.getValue(ym) / monthEnd.getValue(ym.minusMonths(1)) - 1) * 100
        }
        val months = (1..12).map { month ->
            val values = years.map { monthReturn(it, month) }.sorted()
            val median = if (values.size % 2 == 1) values[values.size / 2]
            else (values[values.size / 2 - 1] + values[values.size / 2]) / 2
            MonthStat(
                month = month, years = years.size, avgPct = values.average(),
                medianPct = median,
                winRatePct = values.count { it > 0 }.toDouble() / values.size * 100,
                bestPct = values.last(), worstPct = values.first(),
            )
        }
        val bestCombos = (1 until (1 shl 12)).map { mask ->
            val set = (1..12).filter { month -> mask and (1 shl (month - 1)) != 0 }
            var total = 1.0
            for (year in years) {
                var yearly = 1.0
                for (month in set) yearly *= 1 + monthReturn(year, month) / 100
                total *= yearly
            }
            var segments = 0
            var prevIn = false
            for (year in years) {
                for (month in 1..12) {
                    val inSet = month in set
                    if (inSet && !prevIn) segments++
                    prevIn = inSet
                }
            }
            SeasonCombo(set, (total - 1) * 100, segments)
        }.sortedByDescending { it.totalReturnPct }.take(5)
        return SeasonalityResult(
            code = code, name = name, completeYears = years, months = months,
            bestCombos = bestCombos,
            note = "以月收盤價計算，不含交易成本與股息；最佳組合為樣本內窮舉結果，僅供參考，不代表未來表現。",
        )
    }

    /** 歷史回測的種類（寫入 backtest_multi_runs 的 kind 欄）。 */
    enum class BtRunKind(val label: String) {
        SINGLE("單一策略回測"),
        COMPARE("六策略比較"),
        GRID("網格搜尋"),
        WALK_FORWARD("Walk-Forward"),
        SEASONALITY("季節性分析"),
    }

    /** kind 字串轉顯示名稱；未知 kind 原樣顯示。 */
    fun runKindLabel(kind: String): String =
        BtRunKind.entries.firstOrNull { it.name == kind }?.label ?: kind

    // ------------------------------------------------------------------
    // 歷史紀錄：把一次回測結果編成 MarketStore.BacktestMultiRun
    //（關鍵指標放欄位、完整結果放 detail JSON），由整合層在每次執行後
    // 呼叫 store.saveBacktestMultiRun() 寫入。舊 backtests 表不動。
    // ------------------------------------------------------------------
    private fun nowText(): String = LocalDateTime.now(ZoneId.of("Asia/Taipei")).toString()

    /** 單一策略回測（個股回測／加權指數皆同）：完整 BtResult 存入 detail。 */
    fun recordForSingle(result: BtResult): MarketStore.BacktestMultiRun =
        MarketStore.BacktestMultiRun(
            runAt = nowText(), kind = BtRunKind.SINGLE.name,
            code = result.code, name = result.name, strategy = result.strategy.label,
            paramsLabel = result.paramsLabel,
            fromDay = result.from.toString(), toDay = result.to.toString(),
            returnPct = result.returnPct, benchmarkPct = result.benchmarkPct,
            excessPct = result.excessPct, maxDrawdownPct = result.maxDrawdownPct,
            maxDrawdownDays = result.maxDrawdownDays, winRatePct = result.winRatePct,
            profitFactor = result.profitFactor, sharpe = result.sharpe,
            trades = result.trades.size, note = result.note,
            detail = btResultJson(result).toString(),
        )

    /** 六策略比較：欄位取報酬最佳策略的指標；detail 存六種策略各自的結果。 */
    fun recordForCompare(
        code: String, name: String, from: LocalDate, to: LocalDate,
        outcomes: List<BtOutcome>,
    ): MarketStore.BacktestMultiRun {
        val best = outcomes.mapNotNull { it.result }.maxByOrNull { it.returnPct }
        val detail = JSONObject()
            .put("from", from.toString()).put("to", to.toString())
            .put("strategies", JSONArray().apply {
                outcomes.forEach { outcome ->
                    val result = outcome.result
                    put(if (result == null) JSONObject()
                        .put("skippedReason", outcome.skippedReason ?: "無結果")
                    else btResultJson(result))
                }
            })
        return MarketStore.BacktestMultiRun(
            runAt = nowText(), kind = BtRunKind.COMPARE.name,
            code = code, name = name, strategy = BtRunKind.COMPARE.label,
            paramsLabel = best?.let { "最佳：${it.strategy.label}（${it.paramsLabel}）" } ?: "無有效結果",
            fromDay = from.toString(), toDay = to.toString(),
            returnPct = best?.returnPct, benchmarkPct = best?.benchmarkPct,
            excessPct = best?.excessPct, maxDrawdownPct = best?.maxDrawdownPct,
            maxDrawdownDays = best?.maxDrawdownDays, winRatePct = best?.winRatePct,
            profitFactor = best?.profitFactor, sharpe = best?.sharpe,
            trades = outcomes.mapNotNull { it.result }.sumOf { it.trades.size },
            note = "六種策略各跑一次（預設參數），依報酬由高到低排序。",
            detail = detail.toString(),
        )
    }

    /** 網格搜尋：欄位取報酬最佳組合的指標；detail 存全部組合摘要（依報酬排序）。 */
    fun recordForGrid(
        grid: GridResult, from: LocalDate, to: LocalDate,
    ): MarketStore.BacktestMultiRun {
        val best = grid.bestReturn
        val detail = JSONObject()
            .put("strategy", grid.strategy.name).put("skipped", grid.skipped)
            .put("note", grid.note)
            .put("bestReturnLabel", best?.label ?: JSONObject.NULL)
            .put("bestSharpeLabel", grid.bestSharpe?.label ?: JSONObject.NULL)
            .put("rows", JSONArray().apply {
                grid.rows.sortedByDescending { it.result.returnPct }.forEach { row ->
                    put(JSONObject().put("label", row.label)
                        .put("returnPct", row.result.returnPct)
                        .put("maxDrawdownPct", row.result.maxDrawdownPct)
                        .put("sharpe", row.result.sharpe ?: JSONObject.NULL)
                        .put("trades", row.result.trades.size))
                }
            })
        return MarketStore.BacktestMultiRun(
            runAt = nowText(), kind = BtRunKind.GRID.name,
            code = grid.code, name = grid.name, strategy = grid.strategy.label,
            paramsLabel = best?.label ?: "無有效組合",
            fromDay = from.toString(), toDay = to.toString(),
            returnPct = best?.result?.returnPct, benchmarkPct = best?.result?.benchmarkPct,
            excessPct = best?.result?.excessPct, maxDrawdownPct = best?.result?.maxDrawdownPct,
            maxDrawdownDays = best?.result?.maxDrawdownDays,
            winRatePct = best?.result?.winRatePct, profitFactor = best?.result?.profitFactor,
            sharpe = best?.result?.sharpe,
            trades = grid.rows.sumOf { it.result.trades.size },
            note = grid.note, detail = detail.toString(),
        )
    }

    /** Walk-Forward：欄位取後段最佳參數報酬；超額＝後段最佳參數勝過預設的幅度。 */
    fun recordForWalkForward(
        wf: WalkForwardResult, from: LocalDate, to: LocalDate,
    ): MarketStore.BacktestMultiRun {
        val detail = JSONObject()
            .put("splitDate", wf.splitDate.toString())
            .put("bestLabel", wf.bestLabel)
            .put("inSampleBestReturn", wf.inSampleBestReturn)
            .put("oosBestReturn", wf.oosBestReturn)
            .put("oosDefaultReturn", wf.oosDefaultReturn)
            .put("bestBeatsDefault", wf.bestBeatsDefault)
            .put("note", wf.note)
        return MarketStore.BacktestMultiRun(
            runAt = nowText(), kind = BtRunKind.WALK_FORWARD.name,
            code = wf.code, name = wf.name, strategy = wf.strategy.label,
            paramsLabel = wf.bestLabel,
            fromDay = from.toString(), toDay = to.toString(),
            returnPct = wf.oosBestReturn, benchmarkPct = null,
            excessPct = wf.oosBestReturn - wf.oosDefaultReturn,
            maxDrawdownPct = null, maxDrawdownDays = null,
            winRatePct = null, profitFactor = null, sharpe = null,
            trades = 0, note = wf.note, detail = detail.toString(),
        )
    }

    /** 季節性分析：無單一報酬指標，欄位留空；區間取完整年度的首尾。 */
    fun recordForSeasonality(season: SeasonalityResult): MarketStore.BacktestMultiRun {
        val years = season.completeYears
        val detail = JSONObject()
            .put("completeYears", JSONArray(years))
            .put("months", JSONArray().apply {
                season.months.forEach { month ->
                    put(JSONObject().put("month", month.month).put("years", month.years)
                        .put("avgPct", month.avgPct).put("medianPct", month.medianPct)
                        .put("winRatePct", month.winRatePct)
                        .put("bestPct", month.bestPct).put("worstPct", month.worstPct))
                }
            })
            .put("bestCombos", JSONArray().apply {
                season.bestCombos.forEach { combo ->
                    put(JSONObject().put("months", JSONArray(combo.months))
                        .put("totalReturnPct", combo.totalReturnPct)
                        .put("segments", combo.segments))
                }
            })
            .put("note", season.note)
        return MarketStore.BacktestMultiRun(
            runAt = nowText(), kind = BtRunKind.SEASONALITY.name,
            code = season.code, name = season.name, strategy = BtRunKind.SEASONALITY.label,
            paramsLabel = "",
            fromDay = if (years.isEmpty()) "" else "${years.first()}-01-01",
            toDay = if (years.isEmpty()) "" else "${years.last()}-12-31",
            returnPct = null, benchmarkPct = null, excessPct = null,
            maxDrawdownPct = null, maxDrawdownDays = null,
            winRatePct = null, profitFactor = null, sharpe = null,
            trades = 0, note = season.note, detail = detail.toString(),
        )
    }

    /** 歷史紀錄展開時顯示的完整結果文字行（由儲存的 detail JSON 還原）。 */
    fun detailLines(run: MarketStore.BacktestMultiRun): List<String> {
        val detail = runCatching { JSONObject(run.detail) }.getOrNull()
            ?: return listOf("此筆紀錄的完整結果無法解析。")
        return when (run.kind) {
            BtRunKind.SINGLE.name -> singleDetailLines(detail)
            BtRunKind.COMPARE.name -> compareDetailLines(detail)
            BtRunKind.GRID.name -> gridDetailLines(detail)
            BtRunKind.WALK_FORWARD.name -> walkForwardDetailLines(detail)
            BtRunKind.SEASONALITY.name -> seasonalityDetailLines(detail)
            else -> listOf(run.note)
        }
    }

    private fun singleDetailLines(detail: JSONObject): List<String> {
        val lines = mutableListOf(
            "期末 ${money(detail.optDouble("endingValue"))}（初始 ${money(detail.optDouble("startingCash"))}）· 使用 ${detail.optInt("barsUsed")} 筆日線",
        )
        val trades = detail.optJSONArray("trades")
        if (trades != null) {
            for (i in 0 until minOf(trades.length(), 10)) {
                val trade = trades.optJSONObject(i) ?: continue
                lines += "${trade.optString("date")} ${trade.optString("side")} ${trade.optLong("shares")} 股 @ ${money(trade.optDouble("price"))}"
            }
            if (trades.length() > 10) lines += "…共 ${trades.length()} 筆，僅列前 10 筆。"
        }
        return lines
    }

    private fun compareDetailLines(detail: JSONObject): List<String> {
        val lines = mutableListOf<String>()
        val strategies = detail.optJSONArray("strategies") ?: return lines
        for (i in 0 until strategies.length()) {
            val item = strategies.optJSONObject(i) ?: continue
            val skipped = item.optString("skippedReason", "")
            if (skipped.isNotEmpty()) {
                lines += "跳過：$skipped"
            } else {
                lines += "${item.optString("strategyLabel")} · ${item.optString("paramsLabel")}：報酬 ${pctOrDash(item.numOrNull("returnPct"))} · 回撤 ${pctOrDash(item.numOrNull("maxDrawdownPct"))} · 勝率 ${item.numOrNull("winRatePct")?.let { "${fmt1(it)}%" } ?: "—"} · 夏普 ${item.numOrNull("sharpe")?.let { fmt2(it) } ?: "—"}"
            }
        }
        return lines
    }

    private fun gridDetailLines(detail: JSONObject): List<String> {
        val lines = mutableListOf("跳過 ${detail.optInt("skipped")} 組（暖機日線不足或參數無效）。")
        val bestReturn = detail.optString("bestReturnLabel", "")
        if (bestReturn.isNotEmpty()) lines += "報酬最佳：$bestReturn"
        val bestSharpe = detail.optString("bestSharpeLabel", "")
        if (bestSharpe.isNotEmpty() && bestSharpe != bestReturn) lines += "夏普最佳：$bestSharpe"
        val rows = detail.optJSONArray("rows")
        if (rows != null) {
            for (i in 0 until minOf(rows.length(), 5)) {
                val row = rows.optJSONObject(i) ?: continue
                lines += "${row.optString("label")} · 報酬 ${pctOrDash(row.numOrNull("returnPct"))} · 回撤 ${pctOrDash(row.numOrNull("maxDrawdownPct"))} · 夏普 ${row.numOrNull("sharpe")?.let { fmt2(it) } ?: "—"}"
            }
            if (rows.length() > 5) lines += "…共 ${rows.length()} 組，僅列前 5 組。"
        }
        return lines
    }

    private fun walkForwardDetailLines(detail: JSONObject): List<String> = listOf(
        "切分日 ${detail.optString("splitDate")} · 前段最佳：${detail.optString("bestLabel")}",
        "前段最佳報酬 ${pctOrDash(detail.numOrNull("inSampleBestReturn"))}",
        "後段・最佳參數報酬 ${pctOrDash(detail.numOrNull("oosBestReturn"))}；後段・現行預設報酬 ${pctOrDash(detail.numOrNull("oosDefaultReturn"))}",
        if (detail.optBoolean("bestBeatsDefault")) "結論：最佳參數勝出。" else "結論：預設參數較佳。",
    )

    private fun seasonalityDetailLines(detail: JSONObject): List<String> {
        val lines = mutableListOf<String>()
        val years = detail.optJSONArray("completeYears")
        if (years != null && years.length() > 0) {
            lines += "完整年度：${(0 until years.length()).joinToString("、") { years.optInt(it).toString() }} 年"
        }
        val months = detail.optJSONArray("months")
        if (months != null) {
            for (i in 0 until months.length()) {
                val month = months.optJSONObject(i) ?: continue
                lines += "${month.optInt("month")} 月 · 平均 ${pctOrDash(month.numOrNull("avgPct"))} · 中位數 ${pctOrDash(month.numOrNull("medianPct"))} · 勝率 ${month.numOrNull("winRatePct")?.let { "${fmt1(it)}%" } ?: "—"} · 最佳 ${pctOrDash(month.numOrNull("bestPct"))} · 最差 ${pctOrDash(month.numOrNull("worstPct"))}（${month.optInt("years")} 年）"
            }
        }
        val combos = detail.optJSONArray("bestCombos")
        if (combos != null) {
            for (i in 0 until combos.length()) {
                val combo = combos.optJSONObject(i) ?: continue
                val comboMonths = combo.optJSONArray("months")
                val monthsText = if (comboMonths == null) ""
                else (0 until comboMonths.length()).joinToString("、") { comboMonths.optInt(it).toString() }
                lines += "第 ${i + 1} 名：每年持有 $monthsText 月 · 總報酬 ${pctOrDash(combo.numOrNull("totalReturnPct"))}（${combo.optInt("segments")} 段）"
            }
        }
        return lines
    }

    /** 單一 BtResult 的完整 JSON（含交易明細與淨值序列；供歷史紀錄展開顯示）。 */
    private fun btResultJson(result: BtResult): JSONObject = JSONObject()
        .put("code", result.code).put("name", result.name)
        .put("strategy", result.strategy.name).put("strategyLabel", result.strategy.label)
        .put("paramsLabel", result.paramsLabel)
        .put("from", result.from.toString()).put("to", result.to.toString())
        .put("barsUsed", result.barsUsed).put("startingCash", result.startingCash)
        .put("endingValue", result.endingValue)
        .put("returnPct", result.returnPct).put("benchmarkPct", result.benchmarkPct)
        .put("excessPct", result.excessPct)
        .put("maxDrawdownPct", result.maxDrawdownPct).put("maxDrawdownDays", result.maxDrawdownDays)
        .put("winRatePct", result.winRatePct ?: JSONObject.NULL)
        .put("profitFactor", result.profitFactor ?: JSONObject.NULL)
        .put("sharpe", result.sharpe ?: JSONObject.NULL)
        .put("note", result.note)
        .put("trades", JSONArray().apply {
            result.trades.forEach { trade ->
                put(JSONObject()
                    .put("date", trade.date.toString()).put("side", trade.side.label)
                    .put("shares", trade.shares).put("price", trade.price)
                    .put("amount", trade.amount).put("commission", trade.commission)
                    .put("tax", trade.tax)
                    .put("realizedPnl", trade.realizedPnl ?: JSONObject.NULL))
            }
        })
        .put("equity", JSONArray(result.equity))

    private fun JSONObject.numOrNull(key: String): Double? =
        if (isNull(key)) null else optDouble(key).takeIf { it.isFinite() }

    private fun pctOrDash(value: Double?): String = value?.let { fmtPct(it) } ?: "—"

    private fun money(value: Double) = String.format(Locale.TAIWAN, "%,.2f", value)

    // ------------------------------------------------------------------
    // 訊號（private：各策略的逐日訊號，與 SimAccounts 的檢查點規則對齊）
    // ------------------------------------------------------------------
    /** 布林帶訊號：沿用 SimAccounts.evalBbands 的穿越定義（母體標準差）。 */
    private fun bbandsSignals(closes: List<Double>, period: Int, mult: Double): List<SimAccounts.SimSide?> {
        return closes.indices.map { i ->
            if (i < period + 1) null
            else {
                val prior = closes.subList(0, i)
                val prev = bollingerLast(prior, period, mult) ?: return@map null
                val now = bollingerLast(prior + closes[i], period, mult) ?: return@map null
                val lastClose = closes[i - 1]
                when {
                    lastClose >= prev.lower && closes[i] < now.lower -> SimAccounts.SimSide.BUY
                    lastClose <= prev.upper && closes[i] > now.upper -> SimAccounts.SimSide.SELL
                    else -> null
                }
            }
        }
    }

    /** 方法一技術子模型訊號：以該標的自己的收盤序列逐日重算上漲機率（需 30 筆）。 */
    private fun gpSignals(closes: List<Double>, entry: Double, exit: Double): List<SimAccounts.SimSide?> {
        return closes.indices.map { i ->
            if (i + 1 < 30) null
            else {
                val prob = SimAccounts.techProbability(closes.subList(0, i + 1))
                when {
                    prob >= entry -> SimAccounts.SimSide.BUY
                    prob <= exit -> SimAccounts.SimSide.SELL
                    else -> null
                }
            }
        }
    }

    /**
     * 方法六週期望值訊號：每週五收盤後以截至當週的日線重算週鎖定
     *（與 SimAccounts.weeklyLockFromSummary 相同的兩窗口平均期望值），
     * 偏漲買進、偏跌賣出、持平不動作；訊號落在週五，次週第一個交易日
     * 開盤執行。需 130 筆日線才有第一個鎖定。
     */
    private fun weeklySignals(bars: List<Bar>, flatBand: Double): List<SimAccounts.SimSide?> {
        val signals = MutableList<SimAccounts.SimSide?>(bars.size) { null }
        val friday = TemporalAdjusters.nextOrSame(DayOfWeek.FRIDAY)
        val weeks = bars.withIndex().groupBy { it.value.date.with(friday) }
        for (weekFriday in weeks.keys.sorted()) {
            val weekBars = weeks.getValue(weekFriday)
            val lastIdx = weekBars.maxOf { it.index }
            val summary = WeeklyExpectation.summarize(bars.subList(0, lastIdx + 1)) ?: continue
            val lock = SimAccounts.weeklyLockFromSummary(summary) ?: continue
            val side = when {
                lock.meanExpectedPct > flatBand -> SimAccounts.SimSide.BUY
                lock.meanExpectedPct < -flatBand -> SimAccounts.SimSide.SELL
                else -> null
            }
            if (side != null) signals[lastIdx] = side
        }
        return signals
    }

    /**
     * 方法七 HHT 訊號：以該標的自己的收盤序列逐日重算 HHT 上漲機率
     *（需 60 筆日線），機率 ≥ 買進門檻買進、≤ 賣出門檻賣出。
     * 注意：逐日重算在 5 年日線（約 1250 筆）上約需數秒至十餘秒，
     * 整合層務必在背景執行緒呼叫（runTask 已是背景執行緒）。
     */
    private fun hhtSignals(closes: List<Double>, entry: Double, exit: Double): List<SimAccounts.SimSide?> {
        return closes.indices.map { i ->
            if (i + 1 < 60) null
            else {
                val prob = HhtForecast.estimate(closes.subList(0, i + 1))?.probability ?: return@map null
                when {
                    prob >= entry -> SimAccounts.SimSide.BUY
                    prob <= exit -> SimAccounts.SimSide.SELL
                    else -> null
                }
            }
        }
    }

    // ------------------------------------------------------------------
    // 帳本與小工具（private）
    // ------------------------------------------------------------------
    /** 單一標的的全進全出帳本（成本算法與 SimAccounts.AccountBook 相同）。 */
    private class Book(val code: String, var cash: Double) {
        var shares = 0L
        var avgCost = 0.0
        val trades = mutableListOf<BtTrade>()

        /** 現金全數買進（整數股，手續費併入均價）；無可買股數回傳 false。 */
        fun buy(date: LocalDate, price: Double): Boolean {
            val wanted = SimAccounts.SimCosts.maxAffordableShares(cash, price)
            if (wanted <= 0) return false
            val amount = SimAccounts.round2(wanted * price)
            val commission = SimAccounts.SimCosts.commission(amount)
            val total = SimAccounts.round2(amount + commission)
            val newShares = shares + wanted
            avgCost = if (shares == 0L) SimAccounts.round4(total / wanted)
            else SimAccounts.round4((avgCost * shares + total) / newShares)
            shares = newShares
            cash = SimAccounts.round2(cash - total)
            trades.add(BtTrade(date, SimAccounts.SimSide.BUY, wanted, price, amount, commission, 0.0, null))
            return true
        }

        /** 全數賣出；無部位回傳 false。 */
        fun sell(date: LocalDate, price: Double): Boolean {
            if (shares <= 0) return false
            val amount = SimAccounts.round2(shares * price)
            val commission = SimAccounts.SimCosts.commission(amount)
            val tax = SimAccounts.SimCosts.tax(amount, code)
            val proceeds = SimAccounts.round2(amount - commission - tax)
            val realized = SimAccounts.round2(proceeds - avgCost * shares)
            cash = SimAccounts.round2(cash + proceeds)
            trades.add(BtTrade(date, SimAccounts.SimSide.SELL, shares, price, amount, commission, tax, realized))
            shares = 0
            avgCost = 0.0
            return true
        }

        fun value(price: Double): Double = SimAccounts.round2(cash + shares * price)
    }

    /** 最後一根的布林帶（母體標準差，與 Space bbandsSeries 相同）。 */
    private data class Bollinger(val mid: Double, val upper: Double, val lower: Double)

    private fun bollingerLast(values: List<Double>, period: Int, mult: Double): Bollinger? {
        if (values.size < period) return null
        val window = values.takeLast(period)
        val mid = window.average()
        val variance = window.sumOf { (it - mid) * (it - mid) } / period
        val sd = sqrt(variance)
        return Bollinger(mid, mid + mult * sd, mid - mult * sd)
    }

    /** 夏普值：日報酬平均／母體標準差 ×√252；報酬不足 2 筆或標準差為 0 時回傳 null。 */
    private fun sharpeOf(equity: List<Double>): Double? {
        if (equity.size < 2) return null
        val returns = equity.zipWithNext { a, b -> b / a - 1 }
        val mean = returns.average()
        val variance = returns.sumOf { (it - mean) * (it - mean) } / returns.size
        val sd = sqrt(variance)
        if (sd <= 0) return null
        return mean / sd * sqrt(252.0)
    }

    private fun paramsLabel(strategy: BtStrategy, params: BtParams): String = when (strategy) {
        BtStrategy.DMAC -> "短 ${params.fast} 日／長 ${params.slow} 日"
        BtStrategy.BBANDS -> "${params.bbPeriod} 日・${fmt1(params.bbMult)}σ"
        BtStrategy.WEEKLY -> "持平帶 ±${fmt2(params.flatBand)}%"
        BtStrategy.HHT -> "買進 ≥${fmt1(params.entry)}%／賣出 ≤${fmt1(params.exit)}%"
        BtStrategy.GP_MODEL -> "買進 ≥${fmt1(params.entry)}%／賣出 ≤${fmt1(params.exit)}%"
        BtStrategy.BUYHOLD -> "期初買進持有到期末"
    }

    private fun strategyNote(strategy: BtStrategy): String = when (strategy) {
        BtStrategy.WEEKLY -> "方法六以該標的自己的日線逐週重算期望值（需 130 筆日線才有第一個週鎖定）；鎖定以週五收盤計算，次週第一個交易日開盤執行。不含股息。"
        BtStrategy.HHT -> "方法七以該標的自己的日線逐日重算 HHT 上漲機率（需 60 筆日線）；機率以收盤計算，次一交易日開盤執行。不含股息。"
        BtStrategy.GP_MODEL -> "方法一技術子模型以該標的自己的日線逐日重算（需 30 筆日線）；不含籌碼／融資／選擇權／夜盤／國際訊號，與 Space 回測同一界線。不含股息。"
        else -> "訊號以收盤價計算、次一交易日開盤執行；不含股息。"
    }

    private fun fmt1(value: Double) = String.format(Locale.TAIWAN, "%.1f", value)
    private fun fmt2(value: Double) = String.format(Locale.TAIWAN, "%.2f", value)
    private fun fmtPct(value: Double) = String.format(Locale.TAIWAN, "%+.2f%%", value)
}
