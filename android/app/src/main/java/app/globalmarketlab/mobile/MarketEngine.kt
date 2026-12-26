package app.globalmarketlab.mobile

import java.time.LocalDate
import kotlin.math.max
import kotlin.math.min

data class Bar(val date: LocalDate, val open: Double, val close: Double, val high: Double? = null, val low: Double? = null, val volume: Double? = null)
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
    val buyFeeCents: Long = 0,
) {
    val totalCost get() = shares * averageCost + buyFeeCents / 100.0
}

internal data class StockTrade(
    val account: String, val code: String, val name: String, val buy: Boolean,
    val shares: Long, val price: Double, val day: LocalDate, val feeCents: Long,
    val dividendCents: Long = 0,
) {
    val gross get() = Math.round(shares * price * 100) / 100.0
    val settlement get() = gross + (if (buy) feeCents else -feeCents) / 100.0
}

internal fun applyStockTrade(existing: Holding?, trade: StockTrade): Pair<Holding, Double?> {
    require(trade.shares in 1..100_000_000L && trade.price > 0 && trade.price <= 1e6 && trade.feeCents in 0..1_000_000_000_000L)
    require(trade.dividendCents >= 0 && (trade.buy || trade.dividendCents == 0L) && trade.dividendCents <= Math.round(trade.settlement*100)) { "股息投入不可超過買進應付金額。" }
    val old = existing ?: Holding(trade.code, trade.name, 0, 0.0, trade.account)
    val shares = old.shares + if (trade.buy) trade.shares else -trade.shares
    require(shares in 0..10_000_000_000L) { "股數超出可用範圍。" }
    if (trade.buy) {
        val average = (old.shares * old.averageCost + trade.shares * trade.price) / shares
        return old.copy(shares = shares, averageCost = average, buyFeeCents = old.buyFeeCents + trade.feeCents) to null
    }
    require(old.shares > 0 && trade.settlement >= 0) { "請檢查賣出股數及手續費。" }
    val retained = Math.round(old.buyFeeCents * (shares.toDouble() / old.shares))
    val cost = trade.shares * old.averageCost + (old.buyFeeCents - retained) / 100.0
    val gain = Math.round((trade.settlement - cost) * 100) / 100.0
    return old.copy(shares = shares, averageCost = if (shares > 0) old.averageCost else 0.0, buyFeeCents = retained) to gain
}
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

    /** 雙均線參數範圍：短均線 2–60 日、長均線 5–200 日，且短均線須小於長均線。回傳錯誤訊息，無錯誤回傳 null。 */
    fun validateMaParams(fast: Int, slow: Int): String? = when {
        fast !in 2..60 -> "短均線須為 2–60 日。"
        slow !in 5..200 -> "長均線須為 5–200 日。"
        fast >= slow -> "短均線須小於長均線。"
        else -> null
    }

    // Calls come from completed closes and can only affect the following bar.
    fun signals(bars: List<Bar>, fast: Int = FAST, slow: Int = SLOW): List<String?> {
        val error = validateMaParams(fast, slow)
        require(error == null) { requireNotNull(error) }
        val totals = DoubleArray(bars.size + 1)
        bars.forEachIndexed { index, bar -> totals[index + 1] = totals[index] + bar.close }
        fun spread(end: Int) = (totals[end] - totals[end - fast]) / fast -
            (totals[end] - totals[end - slow]) / slow
        return List(bars.size) { index ->
            if (index < slow + 1) null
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
