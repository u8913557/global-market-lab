package app.globalmarketlab.mobile

import java.time.LocalDate
import org.junit.Assert.*
import org.junit.Test

class PortfolioMetricsTest {
    private val start = LocalDate.of(2025, 1, 1)
    private val buy = StockTrade("A","1234","Test",true,10,10.0,start,0,500)
    @Test fun fundingRequiresEarlierOrSameDayReceipt() {
        assertEquals(-1L, incomeBalance(listOf(Income(start.plusDays(1),1000)),listOf(buy)))
        assertEquals(500L, incomeBalance(listOf(Income(start,1000)),listOf(buy)))
        assertTrue(runCatching { applyStockTrade(null, buy.copy(dividendCents = 10001)) }.isFailure)
        assertTrue(runCatching { applyStockTrade(null, buy.copy(buy = false)) }.isFailure)
        assertEquals(100.0, applyStockTrade(null,buy).first.totalCost, 0.001)
    }
    @Test fun datedNetCash() {
        val end = start.plusYears(1)
        val points = listOf(HoldingsValuePoint(start,100.0), HoldingsValuePoint(end,110.0))
        val result = performance(points,listOf(Income(end,500),Income(end,-500)))!!
        assertEquals(0.1,result.twr,0.00001)
        assertEquals(0.1,result.annual!!,0.00001)
        assertEquals(10.0,result.profit,0.00001)
        assertNull(performance(points.take(1),emptyList()))
        assertEquals(-0.1,performance(points + HoldingsValuePoint(end.plusDays(1),99.0),emptyList())!!.drawdown,0.00001)
    }
    @Test fun contributionOnly() {
        assertEquals(listOf(0L,3L),planLots(listOf(900.0,100.0),listOf(10.0,30.0),listOf(50.0,50.0),100.0))
    }
}