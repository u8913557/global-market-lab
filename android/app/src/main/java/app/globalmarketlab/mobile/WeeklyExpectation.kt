package app.globalmarketlab.mobile

import java.time.DayOfWeek
import java.time.LocalDate
import java.time.temporal.TemporalAdjusters
import kotlin.math.floor

enum class MarketCall(val label: String) { UP("偏漲"), DOWN("偏跌"), FLAT("持平") }

data class WeeklyScore(
    val sessions: Int,
    val expectedPct: Double?,
    val observations: Int,
    val weeksTested: Int,
    val correctRate: Double?,
    val directionRate: Double?,
    val alwaysUpRate: Double?,
    val previousWeekRate: Double?,
)

data class WeeklySummary(val asOf: LocalDate, val targetFriday: LocalDate, val scores: List<WeeklyScore>)

object WeeklyExpectation {
    const val FLAT_BAND = 0.3
    private val friday = TemporalAdjusters.nextOrSame(DayOfWeek.FRIDAY)
    private data class Week(val end: LocalDate, val lastIndex: Int, val close: Double)
    private data class Sample(val call: MarketCall, val actual: Double, val previous: Double?)

    fun call(value: Double, flatBand: Double = FLAT_BAND): MarketCall = when {
        value > flatBand -> MarketCall.UP
        value < -flatBand -> MarketCall.DOWN
        else -> MarketCall.FLAT
    }

    fun summarize(bars: List<Bar>): WeeklySummary? = summarize(bars, 60, 120, FLAT_BAND)

    fun summarize(bars: List<Bar>, windowA: Int, windowB: Int, flatBand: Double): WeeklySummary? {
        if (bars.size < 130) return null
        val weeks = bars.withIndex().groupBy { it.value.date.with(friday) }.map { (end, sessions) ->
            val last = sessions.last()
            Week(end, last.index, last.value.close)
        }
        val asOf = bars.last().date
        val lastWeek = weeks.last()
        val scores = listOf(windowA, windowB).map { window ->
            val latest = expectation(weeks, bars.lastIndex, window)
            val replay = weeks.zipWithNext().mapIndexedNotNull { index, (week, next) ->
                if (next == lastWeek && asOf < next.end) return@mapIndexedNotNull null
                val estimate = expectation(weeks, week.lastIndex, window) ?: return@mapIndexedNotNull null
                val actual = change(week.close, next.close)
                val previous = weeks.getOrNull(index - 1)?.let { change(it.close, week.close) }
                Sample(call(estimate.first, flatBand), actual, previous)
            }
            val directional = replay.filter { it.call != MarketCall.FLAT }
            val previous = replay.filter { it.previous != null }
            WeeklyScore(
                window, latest?.first, latest?.second ?: 0, replay.size,
                rate(replay.count { it.call == call(it.actual, flatBand) }, replay.size),
                rate(directional.count {
                    (it.call == MarketCall.UP && it.actual > 0) || (it.call == MarketCall.DOWN && it.actual < 0)
                }, directional.size),
                rate(replay.count { call(it.actual, flatBand) == MarketCall.UP }, replay.size),
                rate(previous.count { call(requireNotNull(it.previous), flatBand) == call(it.actual, flatBand) }, previous.size),
            )
        }
        return WeeklySummary(asOf, lastWeek.end.plusWeeks(1), scores)
    }

    private fun expectation(weeks: List<Week>, end: Int, sessions: Int): Pair<Double, Int>? {
        val from = end - sessions + 1
        if (from < 0) return null
        val included = weeks.filter { it.lastIndex in from..end }
        if (included.size < 5) return null
        val changes = included.zipWithNext { previous, next -> (next.close / previous.close - 1) * 100 }
        return round(changes.average()) to changes.size
    }

    private fun round(value: Double) = floor(value * 100 + 0.5) / 100
    private fun change(previous: Double, next: Double) = round((next / previous - 1) * 100)
    private fun rate(hits: Int, total: Int): Double? =
        if (total == 0) null else floor(hits * 1000.0 / total + 0.5) / 10
}
