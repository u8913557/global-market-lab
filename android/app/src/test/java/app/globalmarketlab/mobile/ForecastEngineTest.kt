package app.globalmarketlab.mobile

import java.time.LocalDate
import java.time.LocalDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.sin

class ForecastEngineTest {
    private val empty = ForecastInputs(null, null, null, null, null, null, null)

    @Test
    fun locksSkipWeekendsAndHolidaysAndNeverAcceptAPastTarget() {
        val thursday = LocalDate.of(2026, 12, 24)
        val holiday = LocalDate.of(2026, 12, 25)
        val monday = LocalDate.of(2026, 12, 28)
        val holidays = setOf(holiday)
        assertEquals(LockWindow(monday, LockStage.PREVIEW),
            ForecastEngine.window(thursday.atTime(21, 30), thursday, holidays))
        assertNull(ForecastEngine.window(holiday.atTime(7, 30), thursday, holidays))
        assertEquals(LockWindow(monday, LockStage.FINAL),
            ForecastEngine.window(monday.atTime(7, 30), thursday, holidays))
        assertNull(ForecastEngine.window(monday.atTime(9, 0), thursday, holidays))
        assertNull(ForecastEngine.window(monday.plusDays(1).atTime(7, 30), thursday, holidays))
    }

    @Test
    fun forecastsRespectDefaultThresholdsAndReportMissingSignals() {
        assertNull(ForecastEngine.gp(List(100) { 100.0 }, empty))
        val estimate = requireNotNull(ForecastEngine.gp(List(101) { 100.0 }, empty))
        assertEquals(5.0, estimate.probability, 0.0001)
        assertEquals(true, estimate.details.contains("缺資料"))
        assertEquals(MarketCall.UP, ForecastEngine.call(55.0))
        assertEquals(MarketCall.DOWN, ForecastEngine.call(45.0))
        assertEquals("未明確判定", ForecastEngine.grade(55.0, 0.1))
        assertEquals("方向錯", ForecastEngine.grade(45.0, 0.31))
    }

    @Test
    fun staleIntradayResponseDoesNotMasqueradeAsLiveQuote() {
        val quote = LiveIndex("t00", LocalDateTime.of(2026, 12, 8, 10, 0), 102.0, 100.0, null, null, null)
        assertEquals(quote, LiveQuotes.sameDaySnapshot(quote, quote.at.plusMinutes(2)))
        assertNull(LiveQuotes.sameDaySnapshot(quote, quote.at.plusMinutes(8)))
        assertNull(LiveQuotes.sameDaySnapshot(quote, quote.at.plusDays(1)))
    }

    @Test
    fun arimaAndHhtProduceBoundedEstimatesOnVariableHistory() {
        val closes = List(168) { index -> 1000 + index * .1 + 12 * sin(index * .34) + 3 * sin(index * 1.1) }
        val arima = requireNotNull(ArimaxForecast.estimate(closes, emptyList(), null))
        val hht = requireNotNull(HhtForecast.estimate(closes))
        assertTrue(arima.probability in 5.0..95.0 && arima.details.contains("AIC"))
        assertTrue(hht.probability in 5.0..95.0 && hht.details.contains("IMF"))
    }

    @Test
    fun mantraReplayUsesOpenAndCloseWithoutCreatingPreopenLock() {
        val day = LocalDate.of(2026, 12, 7)
        val scores = MantraReplay.calculate(listOf(
            Bar(day, 100.0, 100.0, 101.0, 99.0),
            Bar(day.plusDays(1), 98.0, 100.0, 100.5, 97.0),
        ))
        assertEquals(1, scores[0].right)
        assertEquals(0, scores[1].right + scores[1].wrong + scores[1].unclear)
    }

    @Test
    fun aiPromptUsesPublicSeriesAndEndpointRequiresHttps() {
        val day = LocalDate.of(2026, 12, 7)
        val prompt = ForecastAi.publicPrompt((0 until 45).map {
            Bar(day.plusDays(it.toLong()), 100.0 + it, 100.0 + it)
        }, empty)
        assertTrue(prompt.contains("MACD") && prompt.contains("外資＋投信"))
        assertEquals(30, prompt.lineSequence().count { it.startsWith("2026-") || it.startsWith("2027-") })
        assertTrue(runCatching { ForecastAi.validate("http://example.com/v1/chat/completions", "m", "") }.isFailure)
        assertEquals("m", ForecastAi.validate("https://example.com/v1/chat/completions", "m", "").username)
    }
}
