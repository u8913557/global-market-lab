package app.globalmarketlab.mobile

import java.time.LocalDate
import kotlin.math.max
import kotlin.math.min

data class Bar(val date: LocalDate, val open: Double, val close: Double, val high: Double? = null, val low: Double? = null)
enum class StockMarket(val label: String) { LISTED("上市"), OTC("上櫃") }

data class Quote(
    val code: String, val name: String, val date: LocalDate, val close: Double,
    val change: Double? = null,
    val market: StockMarket = StockMarket.LISTED,
) {
    val changePct: Double?
        get() = change?.let { pointChange ->
            (close - pointChange).takeIf { it > 0 }?.let { pointChange / it * 100 }
        }
}
data class WatchSymbol(val code: String, val name: String)
data class MarketBreadth(val date: LocalDate, val rising: Int, val falling: Int, val unchanged: Int)
data class SectorClose(val name: String, val date: LocalDate, val close: Double, val changePct: Double)
data class CalendarEvent(
    val market: StockMarket, val date: LocalDate, val code: String, val name: String,
    val kind: String, val cash: Double?,
)
data class IndexReference(val id: String, val date: LocalDate, val close: Double, val changePct: Double)
data class MarketAnnouncement(val code: String, val date: LocalDate, val time: String, val subject: String)
data class Holding(
    val code: String, val name: String, val shares: Long, val averageCost: Double,
    val account: String = "帳號一",
)
data class PaperState(val date: LocalDate, val cash: Double, val units: Double, val side: String?)
data class BacktestResult(
    val from: LocalDate,
    val to: LocalDate,
    val strategy: String,
    val equity: List<Double>,
    val endingValue: Double,
    val returnPct: Double,
    val drawdownPct: Double,
    val filledOrders: Int,
    val benchmarkPct: Double,
)

object MarketEngine {
    const val FAST = 10
    const val SLOW = 50

    // Calls come from completed closes and can only affect the following bar.
    fun signals(bars: List<Bar>): List<String?> {
        val totals = DoubleArray(bars.size + 1)
        bars.forEachIndexed { index, bar -> totals[index + 1] = totals[index] + bar.close }
        fun spread(end: Int) = (totals[end] - totals[end - FAST]) / FAST -
            (totals[end] - totals[end - SLOW]) / SLOW
        return List(bars.size) { index ->
            if (index < SLOW + 1) null
            else {
                val old = spread(index - 1)
                val current = spread(index)
                when {
                    old <= 0 && current > 0 -> "buy"
                    old >= 0 && current < 0 -> "sell"
                    else -> null
                }
            }
        }
    }

    fun applySignal(previous: PaperState, bar: Bar, signal: String?): PaperState =
        when {
            signal == "buy" && previous.cash > 0 && previous.units == 0.0 ->
                PaperState(bar.date, 0.0, previous.cash / bar.open, "buy")
            signal == "sell" && previous.units > 0 ->
                PaperState(bar.date, previous.cash + previous.units * bar.open, 0.0, "sell")
            else -> previous.copy(date = bar.date, side = null)
        }

    fun backtest(bars: List<Bar>, from: LocalDate, to: LocalDate, cash: Double, buyHold: Boolean): BacktestResult {
        require(from <= to && cash.isFinite() && cash > 0)
        val indices = bars.indices.filter { bars[it].date in from..to }
        require(indices.isNotEmpty()) { "區間內沒有交易日。" }
        val first = indices.first()
        require(buyHold || first >= SLOW + 1) { "起始日前的日線不足，無法計算雙均線。" }
        val calls = signals(bars)
        var state = PaperState(bars[first].date, cash, 0.0, null)
        var peak = cash
        var drawdown = 0.0
        var fills = 0
        val equity = indices.map { index ->
            val bar = bars[index]
            state = applySignal(state, bar, if (buyHold) "buy" else calls[index])
            if (state.side != null) fills++
            val value = state.cash + state.units * bar.close
            peak = max(peak, value)
            drawdown = min(drawdown, (value / peak - 1) * 100)
            value
        }
        val last = bars[indices.last()]
        return BacktestResult(
            bars[first].date, last.date, if (buyHold) "買入持有" else "雙均線 10／50",
            equity, equity.last(), (equity.last() / cash - 1) * 100, drawdown, fills,
            (last.close / bars[first].open - 1) * 100,
        )
    }
}
