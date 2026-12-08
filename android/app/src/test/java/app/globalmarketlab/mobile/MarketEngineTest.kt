package app.globalmarketlab.mobile

import java.time.LocalDate
import java.time.LocalDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MarketEngineTest {
    @Test
    fun closingQuotesUseASessionThatCouldHaveFinished() {
        val friday = LocalDate.of(2026, 12, 4)
        val monday = friday.plusDays(3)
        assertEquals(friday, MarketSync.lastPossibleClose(LocalDateTime.of(2026, 12, 6, 20, 0)))
        assertEquals(friday, MarketSync.lastPossibleClose(monday.atTime(13, 29)))
        assertEquals(monday, MarketSync.lastPossibleClose(monday.atTime(13, 30)))
    }

    @Test
    fun quotePercentUsesPreviousCloseAndKeepsMissingChangesUnknown() {
        val day = LocalDate.of(2026, 12, 7)
        assertEquals(10.0, Quote("0050", "Test", day, 110.0, 10.0).changePct!!, 0.0001)
        assertEquals(-10.0, Quote("0050", "Test", day, 90.0, -10.0).changePct!!, 0.0001)
        assertNull(Quote("0050", "Test", day, 90.0).changePct)
        assertNull(Quote("0050", "Test", day, 90.0, 90.0).changePct)
    }

    private val day = LocalDate.of(2025, 1, 1)

    @Test
    fun brokerageFeesFollowTheRemainingShares() {
        val opening = Holding("1234", "Test", 100, 10.0, buyFeeCents = 1_000)
        val buy = StockTrade(opening.account, opening.code, opening.name, true, 100, 20.0,
            day, brokerageFeeCents(2_000.0))
        val (bought, buyGain) = applyStockTrade(opening, buy)
        assertNull(buyGain)
        assertEquals(15.0, bought.averageCost, 0.0001)
        assertEquals(3030.0, bought.totalCost, 0.0001)
        val sell = buy.copy(buy = false, shares = 50, price = 30.0)
        val (remaining, gain) = applyStockTrade(bought, sell)
        assertEquals(1480.0, sell.settlement, 0.0001)
        assertEquals(722.5, gain!!, 0.0001)
        assertEquals(2272.5, remaining.totalCost, 0.0001)
        val (closed, _) = applyStockTrade(remaining, sell.copy(shares = 150))
        assertEquals(0L, closed.buyFeeCents)
        assertEquals(0.0, closed.totalCost, 0.0001)
    }

    @Test
    fun crossoverTradesAtTheFollowingOpen() {
        val bars = List(52) { index ->
            Bar(day.plusDays(index.toLong()), if (index == 51) 105.0 else 100.0,
                if (index == 50) 110.0 else 100.0)
        }
        val calls = MarketEngine.signals(bars)
        assertNull(calls[50])
        assertEquals("buy", calls[51])
        val result = MarketEngine.backtest(bars, bars[51].date, bars[51].date, 1050.0, false)
        assertEquals(1, result.filledOrders)
        assertEquals(1000.0, result.endingValue, 0.0001)
    }

    @Test
    fun buyHoldMarksEquityAtEachClose() {
        val bars = listOf(Bar(day, 100.0, 110.0), Bar(day.plusDays(1), 110.0, 99.0))
        val result = MarketEngine.backtest(bars, bars.first().date, bars.last().date, 1000.0, true)
        assertEquals(listOf(1100.0, 990.0), result.equity)
        assertEquals(-10.0, result.drawdownPct, 0.0001)
    }
}
