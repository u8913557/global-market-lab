package app.globalmarketlab.mobile

import java.util.Locale
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.roundToInt
import kotlin.math.sin

internal object HhtForecast {
    private data class Part(val name: String, val variance: Double, val contribution: Double, val period: Double?)

    fun estimate(closes: List<Double>, params: Map<String, Double> = MethodParams.defaults(MethodParams.MethodKey.HHT)): ForecastEstimate? {
        val windowDays = (params["windowDays"] ?: 160.0).toInt()
        val maxImfs = (params["maxImfs"] ?: 6.0).toInt()
        val probScale = params["probScale"] ?: 30.0
        var residue = closes.takeLast(windowDays).toDoubleArray()
        if (residue.size < 60) return null
        val parts = mutableListOf<Part>()
        for (component in 1..maxImfs) {
            val imf = extract(residue) ?: break
            parts.add(analyze(imf, "IMF$component"))
            residue = DoubleArray(residue.size) { residue[it] - imf[it] }
            val extrema = (1 until residue.lastIndex).count { i ->
                val value = residue[i]
                (value > residue[i - 1] && value >= residue[i + 1]) ||
                    (value < residue[i - 1] && value <= residue[i + 1])
            }
            if (extrema < 3) break
        }
        if (parts.isEmpty()) return null
        val last = residue.last()
        val trend = if (last == 0.0) 0.0 else
            ((last - residue[residue.lastIndex - 10]) / abs(last) * (100.0 / 1.5)).coerceIn(-1.0, 1.0)
        parts.add(Part("長期趨勢", variance(residue), trend, null))
        val energy = parts.sumOf { it.variance }
        if (energy <= 0 || !energy.isFinite()) return null
        val score = parts.sumOf { it.variance / energy * it.contribution }
        val probability = ((50 + score * probScale) * 10).roundToInt() / 10.0
        val details = parts.joinToString("\n") { part ->
            val period = part.period?.let { " · 週期 ${fmt(it)} 日" }.orEmpty()
            "${part.name} · 能量 ${fmt(part.variance / energy * 100)}%$period · 貢獻 ${fmt(part.contribution)}"
        }
        return ForecastEstimate(probability.coerceIn(5.0, 95.0), details)
    }

    private fun extract(values: DoubleArray): DoubleArray? {
        var signal = values.copyOf()
        repeat(12) {
            val peaks = mutableListOf(0)
            val troughs = mutableListOf(0)
            for (i in 1 until signal.lastIndex) {
                val value = signal[i]
                if (value > signal[i - 1] && value >= signal[i + 1]) peaks.add(i)
                else if (value < signal[i - 1] && value <= signal[i + 1]) troughs.add(i)
            }
            if (peaks.size < 3 || troughs.size < 3) return null
            peaks.add(signal.lastIndex)
            troughs.add(signal.lastIndex)
            val upper = envelope(signal, peaks)
            val lower = envelope(signal, troughs)
            var squaredMean = 0.0
            var squaredSignal = 0.0
            signal = DoubleArray(signal.size) { i ->
                val mean = (upper[i] + lower[i]) / 2
                val value = signal[i]
                squaredMean += mean * mean
                squaredSignal += value * value
                value - mean
            }
            if (squaredSignal == 0.0 || squaredMean / squaredSignal < 0.25) return signal
        }
        return signal
    }

    private fun envelope(signal: DoubleArray, knots: List<Int>): DoubleArray {
        val values = knots.map { signal[it] }
        val second = DoubleArray(knots.size)
        val u = DoubleArray(knots.size)
        for (i in 1 until knots.lastIndex) {
            val before = knots[i] - knots[i - 1]
            val after = knots[i + 1] - knots[i]
            val ratio = before.toDouble() / (before + after)
            val pivot = ratio * second[i - 1] + 2
            second[i] = (ratio - 1) / pivot
            val slopeChange = (values[i + 1] - values[i]) / after - (values[i] - values[i - 1]) / before
            u[i] = (6 * slopeChange / (before + after) - ratio * u[i - 1]) / pivot
        }
        for (i in knots.lastIndex - 1 downTo 0) second[i] = second[i] * second[i + 1] + u[i]
        var left = 0
        return DoubleArray(signal.size) { x ->
            while (left + 1 < knots.lastIndex && knots[left + 1] <= x) left++
            val right = left + 1
            val width = (knots[right] - knots[left]).toDouble()
            val a = (knots[right] - x) / width
            val b = (x - knots[left]) / width
            a * values[left] + b * values[right] +
                ((a * a * a - a) * second[left] + (b * b * b - b) * second[right]) * width * width / 6
        }
    }

    private fun analyze(imf: DoubleArray, name: String): Part {
        var size = 1
        while (size < imf.size) size *= 2
        val re = imf.copyOf(size)
        val im = DoubleArray(size)
        fft(re, im, false)
        for (i in 1 until size / 2) {
            re[i] *= 2.0
            im[i] *= 2.0
        }
        for (i in size / 2 + 1 until size) { re[i] = 0.0; im[i] = 0.0 }
        fft(re, im, true)
        var sum = 0.0
        var count = 0
        for (i in maxOf(1, imf.size - 20) until imf.size) {
            var phase = atan2(im[i], re[i]) - atan2(im[i - 1], re[i - 1])
            if (phase > PI) phase -= 2 * PI
            if (phase < -PI) phase += 2 * PI
            if (phase > 0.01) { sum += phase; count++ }
        }
        val omega = if (count == 0) 0.0 else sum / count
        val last = imf.lastIndex
        val maximumSlope = hypot(re[last], im[last]) * maxOf(omega, 0.05)
        val slope = (imf[last] - imf[last - 3]) / 3
        val contribution = if (maximumSlope > 1e-9) (slope / maximumSlope).coerceIn(-1.0, 1.0) else 0.0
        return Part(name, variance(imf), contribution, if (omega > 0.01) 2 * PI / omega else null)
    }

    private fun fft(re: DoubleArray, im: DoubleArray, inverse: Boolean) {
        val size = re.size
        var j = 0
        for (i in 1 until size) {
            var bit = size / 2
            while ((j and bit) != 0) { j = j xor bit; bit /= 2 }
            j = j xor bit
            if (i < j) {
                val r = re[i]; re[i] = re[j]; re[j] = r
                val m = im[i]; im[i] = im[j]; im[j] = m
            }
        }
        var width = 2
        while (width <= size) {
            val angle = (if (inverse) 2 else -2) * PI / width
            val stepR = cos(angle)
            val stepI = sin(angle)
            for (offset in 0 until size step width) {
                var wr = 1.0
                var wi = 0.0
                for (k in 0 until width / 2) {
                    val left = offset + k
                    val right = left + width / 2
                    val r = re[right] * wr - im[right] * wi
                    val m = re[right] * wi + im[right] * wr
                    re[right] = re[left] - r; im[right] = im[left] - m
                    re[left] += r; im[left] += m
                    val next = wr * stepR - wi * stepI
                    wi = wr * stepI + wi * stepR
                    wr = next
                }
            }
            width *= 2
        }
        if (inverse) for (i in re.indices) {
            re[i] = re[i] / size
            im[i] = im[i] / size
        }
    }

    private fun variance(values: DoubleArray): Double {
        val mean = values.average()
        return values.map { (it - mean) * (it - mean) }.average()
    }

    private fun fmt(value: Double) = String.format(Locale.TAIWAN, "%.1f", value)
}
