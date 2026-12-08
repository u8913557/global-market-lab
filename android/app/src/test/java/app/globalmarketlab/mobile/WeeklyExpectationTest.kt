package app.globalmarketlab.mobile

import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class WeeklyExpectationTest {
    private val monday = LocalDate.of(2025, 1, 6)

    private fun history(weeks: Int) = List(weeks * 5) { index ->
        val week = index / 5
        val value = 100.0 * Math.pow(1.01, week.toDouble())
        val day = monday.plusWeeks(week.toLong()).plusDays((index % 5).toLong())
        Bar(day, value, value)
    }

    @Test
    fun requiresCoverageAndUsesWebDefaults() {
        assertNull(WeeklyExpectation.summarize(history(25)))
        val result = requireNotNull(WeeklyExpectation.summarize(history(30)))
        assertEquals(listOf(60, 120), result.scores.map { it.sessions })
        assertEquals(monday.plusWeeks(30).plusDays(4), result.targetFriday)
        result.scores.forEach {
            assertEquals(1.0, requireNotNull(it.expectedPct), 0.001)
            assertEquals(100.0, requireNotNull(it.correctRate), 0.001)
        }
        assertEquals(MarketCall.FLAT, WeeklyExpectation.call(0.3))
        assertEquals(MarketCall.DOWN, WeeklyExpectation.call(-0.31))
    }

    @Test
    fun partialWeekIsExcludedFromHistoricalGrading() {
        val completed = requireNotNull(WeeklyExpectation.summarize(history(30)))
        val partial = requireNotNull(WeeklyExpectation.summarize(history(31).dropLast(2)))
        assertNotNull(partial.scores[0].expectedPct)
        assertEquals(completed.scores.map { it.weeksTested }, partial.scores.map { it.weeksTested })
    }
}
