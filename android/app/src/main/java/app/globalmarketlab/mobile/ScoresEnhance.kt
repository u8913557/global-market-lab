package app.globalmarketlab.mobile

import java.time.DayOfWeek
import java.time.LocalDate
import java.time.temporal.TemporalAdjusters
import kotlin.math.floor

/**
 * 個股方法六成績：每檔個股的方法六週預測成績（對照 Space 版
 * pages-personal.tsx／shared.tsx 的個股週預測：各股用自己的收盤價
 * 組成週線，過去 60／120 個交易日的平均週漲幅即下週期望值，
 * 以持平帶判偏漲／偏跌／持平）。
 *
 * 純邏輯，不含 UI、不寫 DB：
 * - 回放驗收 [grade]：直接用已下載的個股日線重播每一週的預測與
 *   實際週漲跌（與 WeeklyExpectation.summarize 的大盤回放同一算法），
 *   不需要等每週鎖定累積，歷史日線一到就有成績。
 * - 鎖定驗收 [gradePrediction]／[summarizeStored]：搭配整合步驟新增的
 *   weekly_stock_predictions 表——每週五收盤後記錄一次預測
 *   （方向＋期望值），下週五收盤後以實際週漲跌驗收；兩條路徑的
 *   判定口徑（持平帶三向）相同，數字可以互相對照。
 * - 歷史不足時回傳 null，呼叫端誠實顯示「資料不足」，絕不編造數字。
 * - 參數（兩窗口、持平帶）由呼叫端傳入：預設用 MethodParams 的
 *   方法六預設值；使用者在參數面板改過之後，回放與新鎖定都用新值，
 *   已驗收的紀錄不重算。
 */
object StockWeeklyScores {

    /** 回放驗收至少需要的個股日線筆數（與 WeeklyExpectation.summarize 的 130 筆相同）。 */
    const val MIN_BARS = 130

    /** 一個窗口至少要有這麼多筆週漲幅樣本，否則該窗口顯示「資料不足」. */
    const val MIN_WEEKLY_CHANGES = 4

    /** 一筆已記錄的每週個股週預測（寫入 weekly_stock_predictions 的內容）。 */
    data class StockWeeklyPrediction(
        val code: String,
        val targetFriday: LocalDate,
        val windowDays: Int,
        val expectedPct: Double,
        val call: MarketCall,
        val observations: Int,
    )

    /** 一筆已驗收的預測（actualPct／outcome 為空表示尚未到驗收週五）。 */
    data class StockWeeklyOutcome(
        val code: String,
        val targetFriday: LocalDate,
        val windowDays: Int,
        val expectedPct: Double,
        val call: MarketCall,
        val actualPct: Double?,
        val outcome: String?,
    )

    /** 一檔個股、一個窗口的成績彙總。 */
    data class StockWeeklyGrade(
        val code: String,
        val name: String,
        val windowDays: Int,
        val weeksTested: Int,
        val correct: Int,
        val wrong: Int,
        val unclear: Int,
        /** 三向命中率（方向對／全部回放週，含持平週），樣本為 0 時為 null。 */
        val hitRate: Double?,
        /** 方向命中率（方向對／有明確方向的週，排除持平週），無明確週時為 null。 */
        val directionHitRate: Double?,
        /**
         * 目前連續紀錄：正數為連對 N 週、負數為連錯 N 週、0 為無連續
         *（上一週未明確或尚無明確週）。未明確的週會中斷連續紀錄。
         */
        val currentStreak: Int,
        val longestWinStreak: Int,
        val longestLoseStreak: Int,
    )

    private data class Week(val end: LocalDate, val lastIndex: Int, val close: Double)

    private val friday = TemporalAdjusters.nextOrSame(DayOfWeek.FRIDAY)

    /** 期望值判方向（持平帶由參數傳入，不沿用 WeeklyExpectation 的固定值）。 */
    fun call(expectedPct: Double, flatBand: Double): MarketCall = when {
        expectedPct > flatBand -> MarketCall.UP
        expectedPct < -flatBand -> MarketCall.DOWN
        else -> MarketCall.FLAT
    }

    /** 單一預測的驗收結果：方向對／方向錯／未明確判定（三向口徑）。 */
    fun gradePrediction(expectedPct: Double, actualPct: Double, flatBand: Double): String {
        val predicted = call(expectedPct, flatBand)
        val actual = call(actualPct, flatBand)
        return when {
            predicted == actual -> "方向對"
            predicted == MarketCall.FLAT || actual == MarketCall.FLAT -> "未明確判定"
            else -> "方向錯"
        }
    }

    /** 以持平帶為口徑，取四捨五入到小數 2 位的週漲跌（與 WeeklyExpectation 相同）。 */
    private fun round(value: Double) = floor(value * 100 + 0.5) / 100

    private fun change(previous: Double, next: Double) = round((next / previous - 1) * 100)

    private fun rate(hits: Int, total: Int): Double? =
        if (total == 0) null else floor(hits * 1000.0 / total + 0.5) / 10

    private fun weeksOf(bars: List<Bar>): List<Week> {
        val sorted = bars.sortedBy { it.date }
        return sorted.withIndex().groupBy { it.value.date.with(friday) }.map { (end, sessions) ->
            val last = sessions.last()
            Week(end, last.index, last.value.close)
        }
    }

    /**
     * 該檔截至目前的下週期望值（與 WeeklyExpectation.expectation 相同算法：
     * 取最近 [windowDays] 個交易日內的週收盤，平均週漲幅）。
     * 週漲幅樣本少於 [MIN_WEEKLY_CHANGES] 筆時回傳 null（資料不足）。
     */
    fun expectation(bars: List<Bar>, windowDays: Int): Pair<Double, Int>? {
        if (bars.size < MIN_BARS) return null
        val weeks = weeksOf(bars)
        return expectationAt(weeks, bars.sortedBy { it.date }.lastIndex, windowDays)
    }

    private fun expectationAt(weeks: List<Week>, end: Int, windowDays: Int): Pair<Double, Int>? {
        val from = end - windowDays + 1
        if (from < 0) return null
        val included = weeks.filter { it.lastIndex in from..end }
        if (included.size < 5) return null
        val changes = included.zipWithNext { previous, next -> (next.close / previous.close - 1) * 100 }
        if (changes.size < MIN_WEEKLY_CHANGES) return null
        return round(changes.average()) to changes.size
    }

    /**
     * 本週的個股週預測（供每週記錄用）：目標週五為最近一週的下一個週五。
     * 日線不足或任一窗口樣本不足時回傳 null，呼叫端顯示「資料不足」。
     */
    fun predict(code: String, bars: List<Bar>, windowDays: Int, flatBand: Double): StockWeeklyPrediction? {
        if (bars.size < MIN_BARS) return null
        val sorted = bars.sortedBy { it.date }
        val weeks = weeksOf(sorted)
        if (weeks.isEmpty()) return null
        val (expected, observations) = expectationAt(weeks, sorted.lastIndex, windowDays) ?: return null
        return StockWeeklyPrediction(
            code, weeks.last().end.plusWeeks(1), windowDays, expected,
            call(expected, flatBand), observations,
        )
    }

    /**
     * 一檔個股、一個窗口的回放成績：逐週重播「當週收盤後的期望值」
     * 對「下週實際週漲跌」的對錯（與 WeeklyExpectation.summarize 的
     * 大盤回放同一規則：最後一週若尚未收盤則不計入）。
     * 無可回放的週時回傳 null（資料不足）。
     */
    fun grade(code: String, name: String, bars: List<Bar>, windowDays: Int, flatBand: Double): StockWeeklyGrade? {
        if (bars.size < MIN_BARS) return null
        val sorted = bars.sortedBy { it.date }
        val weeks = weeksOf(sorted)
        if (weeks.size < 2) return null
        val asOf = sorted.last().date
        val lastWeek = weeks.last()
        var correct = 0
        var wrong = 0
        var unclear = 0
        var decisive = 0
        var decisiveCorrect = 0
        var currentStreak = 0
        var longestWin = 0
        var longestLose = 0
        var runWin = 0
        var runLose = 0
        var tested = 0
        weeks.zipWithNext().forEach { (week, next) ->
            if (next == lastWeek && asOf < next.end) return@forEach
            val (estimate) = expectationAt(weeks, week.lastIndex, windowDays) ?: return@forEach
            val actual = change(week.close, next.close)
            tested++
            when (gradePrediction(estimate, actual, flatBand)) {
                "方向對" -> {
                    correct++
                    decisive++
                    decisiveCorrect++
                    runWin++
                    runLose = 0
                    currentStreak = if (currentStreak >= 0) currentStreak + 1 else 1
                    if (runWin > longestWin) longestWin = runWin
                }
                "方向錯" -> {
                    wrong++
                    decisive++
                    runWin = 0
                    runLose++
                    currentStreak = if (currentStreak <= 0) currentStreak - 1 else -1
                    if (runLose > longestLose) longestLose = runLose
                }
                else -> {
                    unclear++
                    runWin = 0
                    runLose = 0
                    currentStreak = 0
                }
            }
        }
        if (tested == 0) return null
        return StockWeeklyGrade(
            code, name, windowDays, tested, correct, wrong, unclear,
            rate(correct, tested), rate(decisiveCorrect, decisive),
            currentStreak, longestWin, longestLose,
        )
    }

    /** 一檔個股兩個窗口的回放成績（窗口與持平帶取自方法六參數組合）。 */
    fun gradeBothWindows(
        code: String,
        name: String,
        bars: List<Bar>,
        weeklyParams: Map<String, Double>,
    ): List<StockWeeklyGrade> {
        val flatBand = weeklyParams["flatBand"] ?: MethodParams.defaults(MethodParams.MethodKey.WEEKLY).getValue("flatBand")
        val windows = listOf(
            (weeklyParams["windowA"] ?: 60.0).toInt(),
            (weeklyParams["windowB"] ?: 120.0).toInt(),
        ).distinct()
        return windows.mapNotNull { window -> grade(code, name, bars, window, flatBand) }
    }

    /** 本週兩個窗口的預測（供每週記錄用；樣本不足的窗口不列入）。 */
    fun predictBothWindows(
        code: String,
        bars: List<Bar>,
        weeklyParams: Map<String, Double>,
    ): List<StockWeeklyPrediction> {
        val flatBand = weeklyParams["flatBand"] ?: MethodParams.defaults(MethodParams.MethodKey.WEEKLY).getValue("flatBand")
        val windows = listOf(
            (weeklyParams["windowA"] ?: 60.0).toInt(),
            (weeklyParams["windowB"] ?: 120.0).toInt(),
        ).distinct()
        return windows.mapNotNull { window -> predict(code, bars, window, flatBand) }
    }

    /**
     * 指定目標週五的實際週漲跌（驗收已記錄預測用）：
     * 目標週五收盤 vs 前一週五收盤；任一週五收盤缺失時回傳 null。
     */
    fun actualForTarget(bars: List<Bar>, targetFriday: LocalDate): Double? {
        val closes = weeksOf(bars).associate { it.end to it.close }
        val current = closes[targetFriday] ?: return null
        val previous = closes[targetFriday.minusWeeks(1)] ?: return null
        if (previous <= 0) return null
        return change(previous, current)
    }

    /** 連續紀錄的顯示文字（正數連對、負數連錯、0 無連續）。 */
    fun streakText(streak: Int): String = when {
        streak > 0 -> "連對 $streak 週"
        streak < 0 -> "連錯 ${-streak} 週"
        else -> "無連續"
    }

    /**
     * 已記錄預測的驗收彙總（供 weekly_stock_predictions 的已驗收紀錄用）：
     * 同一檔、同一窗口的已驗收筆數彙總成一份成績；尚未驗收的筆數不計入。
     */
    fun summarizeStored(outcomes: List<StockWeeklyOutcome>, name: String): List<StockWeeklyGrade> =
        outcomes.filter { it.outcome != null }.groupBy { it.windowDays }.mapNotNull { (window, rows) ->
            val correct = rows.count { it.outcome == "方向對" }
            val wrong = rows.count { it.outcome == "方向錯" }
            val unclear = rows.count { it.outcome == "未明確判定" }
            val tested = rows.size
            if (tested == 0) return@mapNotNull null
            val decisive = correct + wrong
            var currentStreak = 0
            var longestWin = 0
            var longestLose = 0
            var runWin = 0
            var runLose = 0
            rows.sortedBy { it.targetFriday }.forEach { row ->
                when (row.outcome) {
                    "方向對" -> {
                        runWin++
                        runLose = 0
                        currentStreak = if (currentStreak >= 0) currentStreak + 1 else 1
                        if (runWin > longestWin) longestWin = runWin
                    }
                    "方向錯" -> {
                        runWin = 0
                        runLose++
                        currentStreak = if (currentStreak <= 0) currentStreak - 1 else -1
                        if (runLose > longestLose) longestLose = runLose
                    }
                    else -> {
                        runWin = 0
                        runLose = 0
                        currentStreak = 0
                    }
                }
            }
            StockWeeklyGrade(
                rows.first().code, name, window, tested, correct, wrong, unclear,
                rate(correct, tested), rate(correct, decisive),
                currentStreak, longestWin, longestLose,
            )
        }.sortedBy { it.windowDays }
}
