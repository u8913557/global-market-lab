package app.globalmarketlab.mobile

import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.util.Locale
import kotlin.math.abs
import kotlin.math.sqrt

enum class ForecastMethod(val title: String) {
    GP("方法 1・大盤預測模型"), TECH("方法 3・技術指標投票"),
    ARIMA("方法 4・ARIMAX 統計基準"), LSTM("方法 5・LSTM 序列推論"), HHT("方法 7・HHT 週期預測"),
}
enum class LockStage(val title: String, val at: LocalTime, val ends: LocalTime) {
    PREVIEW("初估", LocalTime.of(21, 30), LocalTime.MIDNIGHT),
    FINAL("定案", LocalTime.of(7, 30), LocalTime.of(9, 0)),
}
internal data class LockWindow(val target: LocalDate, val stage: LockStage)
internal data class ForecastInputs(
    val foreignYi: Double?, val marginLots: Double?, val putCall: Double?, val night: Double?,
    val us: Double?, val japan: Double?, val korea: Double?,
)
data class ForecastLock(
    val method: ForecastMethod, val target: LocalDate, val stage: LockStage, val asOf: LocalDate,
    val recordedAt: LocalDateTime, val probability: Double, val details: String,
    val actual: Double? = null, val grade: String? = null,
)
internal data class ForecastEstimate(val probability: Double, val details: String)
internal data class ForecastIndicators(val k: Double, val d: Double, val rsi: Double,
    val histogram: Double, val ma5: Double, val ma20: Double)

internal object ForecastEngine {
    fun call(probability: Double, up: Double = 55.0, down: Double = 45.0): MarketCall = when {
        probability >= up -> MarketCall.UP
        probability <= down -> MarketCall.DOWN
        else -> MarketCall.FLAT
    }

    fun grade(probability: Double, actual: Double, up: Double = 55.0, down: Double = 45.0): String {
        val call = call(probability, up, down)
        val outcome = WeeklyExpectation.call(actual)
        return when {
            call == outcome -> "方向對"
            call == MarketCall.FLAT || outcome == MarketCall.FLAT -> "未明確判定"
            else -> "方向錯"
        }
    }

    fun nextTrade(date: LocalDate, holidays: Set<LocalDate>): LocalDate =
        generateSequence(date.plusDays(1)) { it.plusDays(1) }
            .first { it.dayOfWeek.value <= 5 && it !in holidays }

    fun window(now: LocalDateTime, basis: LocalDate, holidays: Set<LocalDate>): LockWindow? {
        val day = now.toLocalDate()
        val time = now.toLocalTime()
        if (day.dayOfWeek.value > 5 || day in holidays) return null
        val target = nextTrade(basis, holidays)
        return when {
            basis == day && time >= LockStage.PREVIEW.at -> LockWindow(target, LockStage.PREVIEW)
            basis < day && target == day && time >= LockStage.FINAL.at && time < LockStage.FINAL.ends ->
                LockWindow(day, LockStage.FINAL)
            else -> null
        }
    }

    fun gp(closes: List<Double>, inputs: ForecastInputs, params: Map<String, Double> = MethodParams.defaults(MethodParams.MethodKey.GP)): ForecastEstimate? {
        val baseWindow = (params["baseWindow"] ?: 100.0).toInt()
        if (closes.size < baseWindow + 1) return null
        val base = closes.takeLast(baseWindow + 1).zipWithNext().count { (a, b) -> b > a }.toDouble()
        val last = closes.last()
        val ma20 = closes.takeLast(20).average()
        val momWeight = params["momWeight"] ?: 1.5
        val momCap = params["momCap"] ?: 6.0
        val momentum = ((last / closes[closes.size - 6] - 1) * 100 * momWeight).coerceIn(-momCap, momCap)
        val devWeight = params["devWeight"] ?: 1.0
        val devCap = params["devCap"] ?: 5.0
        val deviation = ((last / ma20 - 1) * 100 * devWeight).coerceIn(-devCap, devCap)
        var probability = (base + momentum + deviation).coerceIn(5.0, 95.0)
        val details = mutableListOf("基礎機率 ${one(base)}% · 技術面 ${signed(probability - base)} 點")
        fun apply(label: String, value: Double?, weight: Double, cap: Double) {
            if (value == null) {
                details.add("$label · 缺資料，未計入")
                return
            }
            val adjustment = (value * weight).coerceIn(-cap, cap)
            probability = (probability + adjustment).coerceIn(5.0, 95.0)
            details.add("$label · ${signed(adjustment)} 點")
        }
        apply("外資＋投信", inputs.foreignYi, .015, 5.0)
        apply("融資餘額", inputs.marginLots, -1.0 / 50_000, 3.0)
        apply("選擇權未平倉比", inputs.putCall?.let { 50 - it }, .1, 4.0)
        apply("台指期夜盤", inputs.night, 3.0, 4.0)
        apply("美股三大指數", inputs.us, 2.0, 5.0)
        val asia = listOfNotNull(inputs.japan, inputs.korea)
        apply("日韓市場", asia.takeIf { it.isNotEmpty() }?.average(), 1.5, 4.0)
        return ForecastEstimate(probability, details.joinToString("\n"))
    }

    fun tech(closes: List<Double>, inputs: ForecastInputs, params: Map<String, Double> = MethodParams.defaults(MethodParams.MethodKey.TECH)): ForecastEstimate? {
        val values = indicators(closes) ?: return null
        val rsiUp = params["rsiUp"] ?: 55.0
        val rsiDown = params["rsiDown"] ?: 45.0
        val bbThreshold = params["bbThreshold"] ?: 0.5
        val ppPerVote = params["ppPerVote"] ?: 5.0
        val intlBand = params["intlBand"] ?: 0.3
        // 布林 %B：以近 20 日均線 ±2σ 為上下軌；預設門檻 0.5 時等同於收盤與均線比較。
        val window = closes.takeLast(20)
        val mean = window.average()
        val sd = sqrt(window.sumOf { (it - mean) * (it - mean) } / window.size)
        val upper = mean + 2 * sd
        val lower = mean - 2 * sd
        val pctB = if (upper == lower) 0.5 else (closes.last() - lower) / (upper - lower)
        val bbVote = when {
            pctB > bbThreshold -> 1
            pctB < 1 - bbThreshold -> -1
            else -> 0
        }
        val votes = linkedMapOf(
            "KD" to sign(values.k - values.d),
            "RSI" to if (values.rsi >= rsiUp) 1 else if (values.rsi <= rsiDown) -1 else 0,
            "MACD" to sign(values.histogram),
            "均線" to sign(values.ma5 - values.ma20),
            "布林通道" to bbVote,
        )
        val marketVotes = linkedMapOf("美股" to inputs.us, "日經" to inputs.japan, "KOSPI" to inputs.korea)
        fun vote(value: Double?) = if (value == null || abs(value) <= intlBand) 0 else sign(value)
        val probability = (50 + ppPerVote * (votes.values.sum() + marketVotes.values.sumOf(::vote))).toDouble().coerceIn(5.0, 95.0)
        val details = votes.map { (name, value) -> "$name · ${voteLabel(value)}" } +
            marketVotes.map { (name, value) -> "$name · ${if (value == null) "缺資料" else voteLabel(vote(value))}" }
        return ForecastEstimate(probability, details.joinToString("\n"))
    }

    fun indicators(closes: List<Double>): ForecastIndicators? {
        if (closes.size < 34) return null
        val window = closes.takeLast(20)
        val average = window.average()
        val rsv = closes.windowed(9).map { samples ->
            val low = samples.min()
            val high = samples.max()
            if (high == low) 50.0 else (samples.last() - low) / (high - low) * 100
        }
        var k = 50.0
        var d = 50.0
        for (value in rsv) {
            k = (2 * k + value) / 3
            d = (2 * d + k) / 3
        }
        val fast = ema(closes, 12).takeLast(closes.size - 25)
        val slow = ema(closes, 26)
        val dif = fast.zip(slow) { a, b -> a - b }
        val hist = dif.last() - ema(dif, 9).last()
        return ForecastIndicators(k, d, rsi(closes), hist, closes.takeLast(5).average(), average)
    }

    private fun ema(values: List<Double>, period: Int): List<Double> {
        val weight = 2.0 / (period + 1)
        var current = values.take(period).average()
        return buildList {
            add(current)
            for (value in values.drop(period)) {
                current += (value - current) * weight
                add(current)
            }
        }
    }

    private fun rsi(values: List<Double>): Double {
        val changes = values.zipWithNext { old, new -> new - old }
        var gain = changes.take(14).map { it.coerceAtLeast(0.0) }.average()
        var loss = changes.take(14).map { (-it).coerceAtLeast(0.0) }.average()
        for (delta in changes.drop(14)) {
            gain = (13 * gain + delta.coerceAtLeast(0.0)) / 14
            loss = (13 * loss + (-delta).coerceAtLeast(0.0)) / 14
        }
        return if (loss > 0) 100 - 100 / (1 + gain / loss) else 100.0
    }

    private fun sign(value: Double) = value.compareTo(0.0)
    private fun voteLabel(value: Int) = when {
        value > 0 -> "偏漲"
        value < 0 -> "偏跌"
        else -> "中性"
    }
    private fun one(value: Double) = String.format(Locale.TAIWAN, "%.1f", value)
    private fun signed(value: Double) = String.format(Locale.TAIWAN, "%+.1f", value)
}
