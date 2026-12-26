package app.globalmarketlab.mobile

import java.time.LocalDate
import kotlin.math.exp
import kotlin.math.expm1
import org.json.JSONObject

internal data class Income(val day: LocalDate, val cents: Long)
internal fun settled(rows: List<JSONObject>, today: LocalDate = taipeiToday()) = rows.mapNotNull { row ->
    val day = runCatching { LocalDate.parse(row.optString("payDate")) }.getOrNull()
    if (day == null || day > today || !row.optBoolean("confirmed", true)) null
    else Income(day, Math.round(row.optDouble("netAmount", 0.0) * 100))
}

internal fun availableIncome(rows: List<JSONObject>, trades: List<StockTrade>) =
    incomeBalance(settled(rows), trades)

internal fun incomeBalance(receipts: List<Income>, trades: List<StockTrade>): Long {
    var balance = 0L
    val events = receipts + trades.filter { it.dividendCents > 0 }.map { Income(it.day, -it.dividendCents) }
    for (event in events.sortedBy { it.day }) {
        balance = Math.addExact(balance, event.cents)
        if (balance < 0) return -1
    }
    return balance
}

internal data class Performance(val twr: Double, val drawdown: Double, val annual: Double?, val profit: Double)

// Same end-of-day cash convention as server/src/shared/performance.ts.
internal fun performance(points: List<HoldingsValuePoint>, cash: List<Income>): Performance? {
    if (points.size < 2 || points.first().total <= 0) return null
    val first = points.first()
    val last = points.last()
    val events = cash.filter { it.day > first.date && it.day <= last.date }.sortedBy { it.day }
    var i = 0
    var wealth = 1.0
    var peak = 1.0
    var dd = 0.0
    for ((prior, p) in points.zipWithNext()) {
        if (prior.date >= p.date || prior.total <= 0) return null
        var net = 0.0
        while (i < events.size && events[i].day <= p.date) net += events[i++].cents / 100.0
        if (p.total + net < 0) return null
        wealth *= (p.total + net) / prior.total
        peak = maxOf(peak, wealth)
        dd = minOf(dd, wealth / peak - 1)
    }
    fun pv(rate: Double): Double {
        fun discount(date: LocalDate) = exp(-rate * (date.toEpochDay() - first.date.toEpochDay()) / 365.0)
        return -first.total + last.total * discount(last.date) + events.sumOf { it.cents / 100.0 * discount(it.day) }
    }
    var low = -12.0
    var high = 12.0
    val annual = if (pv(low) > 0 && pv(high) < 0) {
        repeat(90) {
            val mid = (low + high) / 2
            if (pv(mid) > 0) low = mid else high = mid
        }
        expm1((low + high) / 2)
    } else null
    return Performance(wealth - 1, dd, annual, pv(0.0))
}

internal fun planLots(values: List<Double>, prices: List<Double>, weights: List<Double>, budget: Double): List<Long> {
    require(values.size == prices.size && prices.size == weights.size && prices.all { it.isFinite() && it > 0 })
    require(budget in 0.0..1e12 && weights.all { it in 0.0..100.0 } && kotlin.math.abs(weights.sum()-100) < 0.00001)
    val target = values.sum() + budget
    val gaps = values.indices.map { maxOf(0.0, target * weights[it] / 100 - values[it]) }
    val sum = gaps.sum()
    return gaps.indices.map { if (sum <= 0) 0L else (budget * gaps[it] / sum / prices[it]).toLong() }
}
