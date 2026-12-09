package app.globalmarketlab.mobile

import java.time.LocalDate
import java.time.LocalDateTime
import java.util.Locale

/**
 * 日報結構化摘要（本機資料版）。
 *
 * 對照 Muse 版 report.tsx 的章節，但只呈現本機已有的數字：
 * 當日大盤收盤、七法預測彙整、持股摘要、觀察名單漲跌、近期行事曆事件。
 * Muse 版的 AI 日報生成（伺服器推論寫標題、市場總結與新聞情緒評分）
 * 無法移植——手機本機沒有 LLM——本檔案不寫任何 AI 生成的敘述文字、
 * 不編造評論；某項資料沒有時以 null 表示，由呼叫端顯示「—」或「尚無資料」。
 *
 * 純資料層，不碰 Android View；MainActivity 的 reports() 負責以既有
 * card / label / metricRow / overviewRow 呈現。預測試算直接呼叫本地
 * 預測引擎（與 ForecastRuns.run 的鎖定路徑同一套計算），其中方法五
 * LSTM 沒有本機試算，只能讀已鎖定的紀錄。
 */
internal data class DailyMarket(
    val date: LocalDate,
    val open: Double,
    val close: Double,
    val high: Double?,
    val low: Double?,
    val changePoints: Double?,
    val changePct: Double?,
    val turnoverDate: LocalDate?,
    /** 成交值（億元）。 */
    val turnoverBillions: Double?,
    val breadthDate: LocalDate?,
    val rising: Int?,
    val falling: Int?,
    val unchanged: Int?,
)

internal data class DailyForecastRow(
    val method: String,
    val call: String?,
    val probability: Double?,
    /** 「已鎖定 · 定案／初估」「本機試算（未鎖定）」「尚無資料」。 */
    val source: String,
    val target: LocalDate?,
    /** 鎖定紀錄或試算的明細（多行文字），沒有時為 null。 */
    val details: String?,
    /** 最近一次有驗收結果的鎖定，如「方向對（2026-12-08，實際 +1.23%）」。 */
    val lastGrade: String?,
)

internal data class DailyWeeklyRow(
    val window: Int,
    val expectedPct: Double?,
    val call: String?,
    val observations: Int,
)

internal data class DailyHoldings(
    val totalCount: Int,
    val pricedCount: Int,
    val marketValue: Double?,
    val unrealizedGain: Double?,
    /** 當日市值變化（股數 × 各檔今日漲跌點數），取不到漲跌時為 null。 */
    val dayChange: Double?,
    val quoteDates: List<LocalDate>,
)

internal data class DailyMover(
    val code: String,
    val name: String,
    val close: Double,
    val changePct: Double,
)

internal data class DailyReportData(
    val generatedAt: LocalDateTime,
    val market: DailyMarket?,
    val forecasts: List<DailyForecastRow>,
    val weekly: List<DailyWeeklyRow>,
    val weeklyTargetFriday: LocalDate?,
    /** 持股為空時為 null（不是零：零持股與沒有資料要分開顯示）。 */
    val holdings: DailyHoldings?,
    val gainers: List<DailyMover>,
    val losers: List<DailyMover>,
    val watchlistEmpty: Boolean,
    val events: List<CalendarEvent>,
)

internal object DailyReport {
    private fun pct(value: Double) = String.format(Locale.TAIWAN, "%+.2f%%", value)

    fun build(store: MarketStore): DailyReportData {
        val today = taipeiToday()
        val bars = store.bars()
        val closes = bars.map { it.close }
        val weeklySummary = WeeklyExpectation.summarize(bars)
        val (gainers, losers) = movers(store)
        val params = store.methodParams()
        return DailyReportData(
            generatedAt = taipeiNow(),
            market = market(bars, store),
            forecasts = forecasts(store, closes, today, params),
            weekly = weekly(weeklySummary),
            weeklyTargetFriday = weeklySummary?.targetFriday,
            holdings = holdings(store),
            gainers = gainers,
            losers = losers,
            watchlistEmpty = store.watchlist().isEmpty(),
            events = store.calendarEvents().filter { it.date >= today }.take(5),
        )
    }

    private fun market(bars: List<Bar>, store: MarketStore): DailyMarket? {
        val latest = bars.lastOrNull() ?: return null
        val prior = bars.getOrNull(bars.lastIndex - 1)
        val delta = if (prior != null) latest.close - prior.close else null
        val turnover = store.latestTurnover()
        val breadth = store.breadth()
        return DailyMarket(
            date = latest.date,
            open = latest.open,
            close = latest.close,
            high = latest.high,
            low = latest.low,
            changePoints = delta,
            changePct = if (delta != null && prior != null) delta / prior.close * 100 else null,
            turnoverDate = turnover?.first,
            turnoverBillions = turnover?.second?.div(100_000_000),
            breadthDate = breadth?.date,
            rising = breadth?.rising,
            falling = breadth?.falling,
            unchanged = breadth?.unchanged,
        )
    }

    private fun forecasts(
        store: MarketStore, closes: List<Double>, today: LocalDate,
        params: Map<MethodParams.MethodKey, Map<String, Double>>,
    ): List<DailyForecastRow> {
        // 方法二・口訣是當日情境對照、方法六・週期望值是週頻率，都不列入
        // 次日預測彙整（與今日頁 todayForecast 的切換範圍一致）。
        val methods = listOf(
            ForecastMethod.GP, ForecastMethod.TECH, ForecastMethod.ARIMA,
            ForecastMethod.LSTM, ForecastMethod.HHT,
        )
        val locks = store.forecasts()
        return methods.map { method ->
            // 方向門檻用該方法目前的參數（方法一／三／七可調；方法四／五用預設）。
            val methodKey = when (method) {
                ForecastMethod.GP -> MethodParams.MethodKey.GP
                ForecastMethod.TECH -> MethodParams.MethodKey.TECH
                ForecastMethod.HHT -> MethodParams.MethodKey.HHT
                else -> null
            }
            val methodParams = methodKey?.let { params[it] }
            val up = methodParams?.get("upThreshold") ?: 55.0
            val down = methodParams?.get("downThreshold") ?: 45.0
            val locked = locks.asSequence()
                .filter { it.method == method && it.target >= today }
                .sortedWith(compareBy<ForecastLock> { it.target }.thenByDescending { it.stage.ordinal })
                .firstOrNull()
            val graded = locks.filter { it.method == method && it.grade != null }
                .maxByOrNull { it.target }
            val lastGrade = graded?.let {
                "${it.grade}（${it.target}，實際 ${it.actual?.let(::pct) ?: "—"}）"
            }
            if (locked != null) {
                val call = ForecastEngine.call(locked.probability, up, down)
                DailyForecastRow(method.title, call.label, locked.probability,
                    "已鎖定 · ${locked.stage.title}", locked.target, locked.details, lastGrade)
            } else {
                val estimate = trial(method, closes, params)
                if (estimate != null) {
                    val call = ForecastEngine.call(estimate.probability, up, down)
                    DailyForecastRow(method.title, call.label, estimate.probability,
                        "本機試算（未鎖定）", null, estimate.details, lastGrade)
                } else {
                    val note = if (method == ForecastMethod.LSTM) "方法五需連線 AI 推論，本機無法試算。"
                    else "本機日線不足，無法試算。"
                    DailyForecastRow(method.title, null, null, "尚無資料", null, note, lastGrade)
                }
            }
        }
    }

    /** 以本機收盤價試算一次（不寫入 forecast_locks）。外資、融資、選擇權、
     *  夜盤與國際指數等即時輸入沒有快取時以缺資料計入，與鎖定路徑的
     *  ForecastInputs 欄位為 null 時行為一致。 */
    private fun trial(
        method: ForecastMethod, closes: List<Double>,
        params: Map<MethodParams.MethodKey, Map<String, Double>>,
    ): ForecastEstimate? {
        val inputs = ForecastInputs(null, null, null, null, null, null, null)
        return when (method) {
            ForecastMethod.GP -> ForecastEngine.gp(closes, inputs,
                params[MethodParams.MethodKey.GP] ?: MethodParams.defaults(MethodParams.MethodKey.GP))
            ForecastMethod.TECH -> ForecastEngine.tech(closes, inputs,
                params[MethodParams.MethodKey.TECH] ?: MethodParams.defaults(MethodParams.MethodKey.TECH))
            // 傳空的歷史外生變數與 null 的次日外生變數，走純 ARIMA（不含外生變數）。
            ForecastMethod.ARIMA -> ArimaxForecast.estimate(closes, emptyList(), null,
                params[MethodParams.MethodKey.ARIMA] ?: MethodParams.defaults(MethodParams.MethodKey.ARIMA))
            ForecastMethod.LSTM -> null
            ForecastMethod.HHT -> HhtForecast.estimate(closes,
                params[MethodParams.MethodKey.HHT] ?: MethodParams.defaults(MethodParams.MethodKey.HHT))
        }
    }

    private fun weekly(summary: WeeklySummary?): List<DailyWeeklyRow> {
        if (summary == null) return emptyList()
        return summary.scores.map { score ->
            val expected = score.expectedPct
            DailyWeeklyRow(score.sessions, expected,
                expected?.let { WeeklyExpectation.call(it).label }, score.observations)
        }
    }

    private fun holdings(store: MarketStore): DailyHoldings? {
        val positions = store.holdings()
        if (positions.isEmpty()) return null
        val rows = positions.map { it to store.quote(it.code) }
        val priced = rows.filter { it.second != null }
        val marketValue = priced.sumOf { (holding, quote) -> holding.shares * requireNotNull(quote).close }
        val gain = priced.sumOf { (holding, quote) ->
            holding.shares * requireNotNull(quote).close - holding.totalCost
        }
        val dayChange = priced.mapNotNull { (holding, quote) ->
            quote?.change?.let { holding.shares * it }
        }.takeIf { priced.isNotEmpty() && it.size == priced.size }?.sum()
        return DailyHoldings(
            totalCount = positions.size,
            pricedCount = priced.size,
            marketValue = marketValue.takeIf { priced.isNotEmpty() },
            unrealizedGain = gain.takeIf { priced.isNotEmpty() },
            dayChange = dayChange,
            quoteDates = priced.mapNotNull { it.second?.date }.distinct().sorted(),
        )
    }

    /** 觀察名單當日漲跌幅最大／最小各 3 名（只看有今日漲跌幅的股票）。 */
    private fun movers(store: MarketStore): Pair<List<DailyMover>, List<DailyMover>> {
        val ranked = store.watchlist().mapNotNull { symbol ->
            val quote = store.quote(symbol.code)
            quote?.changePct?.let { DailyMover(quote.code, quote.name, quote.close, it) }
        }.sortedByDescending { it.changePct }
        // 跌幅榜排除漲幅榜已列的股票；名單不足 3 檔時兩榜不重複。
        return ranked.take(3) to ranked.drop(3).takeLast(3).reversed()
    }
}
