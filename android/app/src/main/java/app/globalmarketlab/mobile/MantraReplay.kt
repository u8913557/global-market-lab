package app.globalmarketlab.mobile

import kotlin.math.abs

internal data class MantraScore(val rule: String, val right: Int, val wrong: Int, val unclear: Int) {
    val hitRate: Double? get() = (right + wrong).takeIf { it > 0 }?.let { right * 100.0 / it }
}

internal object MantraReplay {
    private enum class Result { RIGHT, WRONG, UNCLEAR }
    private const val BIG = 1.0
    private const val FLAT = 0.3
    private val rules = listOf(
        "早上大跌就要買，早上大漲就要賣",
        "下午大漲不追，下午大跌次日買",
        "早上大跌不割，不漲不跌就睡覺",
        "不沖高不賣，不跳水不買，橫盤不交易",
        "買陰不買陽，賣陽不賣陰",
        "逆勢而動，方為英雄",
        "高低盤整，再等一等",
        "高位橫盤再沖高，抓住時機趕緊拋",
    )

    fun calculate(bars: List<Bar>): List<MantraScore> {
        val counts = Array(rules.size) { IntArray(Result.entries.size) }
        fun record(rule: Int, result: Result) { counts[rule - 1][result.ordinal]++ }
        for (i in 1..bars.lastIndex) {
            val session = bars[i]
            val high = session.high ?: continue
            val low = session.low ?: continue
            val previous = bars[i - 1].close
            val opening = pct(previous, session.open)
            val closing = pct(previous, session.close)
            val upper = pct(previous, high)
            val lower = pct(previous, low)
            val range = (high - low) / previous * 100
            val openToClose = pct(session.open, session.close)
            val next = bars.getOrNull(i + 1)?.let { pct(session.close, it.close) }

            if (opening <= -BIG) record(1, direction(true, openToClose))
            else if (opening >= BIG) record(1, direction(false, openToClose))
            if (next != null) {
                if (closing <= -BIG) record(2, direction(true, next))
                else if (closing >= BIG) record(2, direction(false, next))
                if (session.close != session.open) record(5, direction(session.close < session.open, next))
                if (closing >= BIG) record(6, direction(false, next))
                else if (closing <= -BIG) record(6, direction(true, next))
            }
            if (opening <= -BIG) {
                record(3, when {
                    openToClose > -FLAT -> Result.RIGHT
                    openToClose <= -BIG -> Result.WRONG
                    else -> Result.UNCLEAR
                })
            } else if (abs(opening) <= FLAT) record(3, flat(closing))

            when {
                upper >= BIG -> record(4, extreme(-pct(high, session.close)))
                lower <= -BIG -> record(4, extreme(pct(low, session.close)))
                range <= .6 -> record(4, flat(closing))
            }
            if (abs(opening) <= FLAT && range >= .5) record(7, flat(closing))
            if (i >= 20 && abs(opening) <= FLAT && upper >= BIG &&
                previous >= .99 * bars.subList(i - 20, i).maxOf { it.close }) {
                record(8, extreme(-pct(high, session.close)))
            }
        }
        return rules.mapIndexed { i, rule -> MantraScore(rule, counts[i][0], counts[i][1], counts[i][2]) }
    }

    private fun pct(a: Double, b: Double) = (b - a) / a * 100

    private fun direction(up: Boolean, value: Double): Result = when {
        abs(value) <= FLAT -> Result.UNCLEAR
        (value > 0) == up -> Result.RIGHT
        else -> Result.WRONG
    }

    private fun flat(value: Double) = if (abs(value) <= FLAT) Result.RIGHT else Result.WRONG

    private fun extreme(retrace: Double): Result = when {
        retrace >= FLAT -> Result.RIGHT
        retrace <= .05 -> Result.WRONG
        else -> Result.UNCLEAR
    }
}
