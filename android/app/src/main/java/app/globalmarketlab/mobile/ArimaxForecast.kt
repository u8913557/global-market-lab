package app.globalmarketlab.mobile

import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.roundToInt
import kotlin.math.sqrt
import java.util.Locale

internal data class Exogenous(val us: Double, val asia: Double)

internal object ArimaxForecast {
    private data class Fit(val beta: DoubleArray, val residuals: DoubleArray, val sigma: Double)
    private data class Candidate(val p: Int, val q: Int, val fit: Fit, val aic: Double)

    fun estimate(closes: List<Double>, history: List<Exogenous?>, next: Exogenous?, params: Map<String, Double> = MethodParams.defaults(MethodParams.MethodKey.ARIMA)): ForecastEstimate? {
        if (closes.size < 40 || closes.last() <= 0) return null
        val maxP = (params["maxP"] ?: 2.0).toInt()
        val maxQ = (params["maxQ"] ?: 2.0).toInt()
        val fitWindow = (params["fitWindow"] ?: 250.0).toInt()
        val withExogenous = next != null && history.size == closes.size &&
            history.drop(1).takeLastWhile { it != null }.size >= 26
        val window = if (withExogenous) minOf(fitWindow, history.drop(1).takeLastWhile { it != null }.size) else fitWindow
        val differences = closes.zipWithNext { previous, current -> current - previous }.takeLast(window)
        val aligned = if (withExogenous) history.takeLast(differences.size).map { requireNotNull(it) } else null
        val extra = if (aligned == null) 0 else 2
        var best: Candidate? = null
        for (p in 0..maxP) for (q in 0..maxQ) {
            val fit = fit(differences, aligned, p, q) ?: continue
            if (fit.sigma <= 0 || !fit.sigma.isFinite()) continue
            val aic = (differences.size - maxOf(p, q)) * ln(fit.sigma * fit.sigma) + 2 * (1 + p + q + extra)
            if (best == null || aic < best.aic) best = Candidate(p, q, fit, aic)
        }
        val candidate = best ?: return null
        val fit = candidate.fit
        var delta = fit.beta[0]
        if (aligned != null && next != null) delta += fit.beta[1] * next.us + fit.beta[2] * next.asia
        val n = differences.size
        for (i in 1..candidate.p) delta += fit.beta[extra + i] * differences[n - i]
        for (i in 1..candidate.q) delta += fit.beta[extra + candidate.p + i] * fit.residuals[n - i]
        if (!delta.isFinite()) return null
        val probability = (cdf(delta / fit.sigma) * 1000).roundToInt() / 10.0
        val name = if (aligned == null) "ARIMA" else "ARIMAX"
        val detail = "$name(${candidate.p},1,${candidate.q}) · AIC 選階" +
            "\n預測收盤 ${fmt(closes.last() + delta)} · 漲跌 ${fmt(delta / closes.last() * 100)}%" +
            "\n殘差 σ ${fmt(fit.sigma / closes.last() * 100)}%" +
            if (aligned != null && next != null) {
                "\n美股 ${fmt(next.us)}%（係數 ${fmt(fit.beta[1])}） · 日韓 ${fmt(next.asia)}%（係數 ${fmt(fit.beta[2])}）"
            } else "\n國際歷史資料不足，使用純 ARIMA。"
        return ForecastEstimate(probability.coerceIn(5.0, 95.0), detail)
    }

    private fun fit(diffs: List<Double>, exog: List<Exogenous>?, p: Int, q: Int): Fit? {
        val start = maxOf(p, q)
        if (diffs.size - start < 20) return null
        var residuals = DoubleArray(diffs.size)
        var result: Fit? = null
        repeat(4) {
            val x = (start until diffs.size).map { i ->
                buildList {
                    add(1.0)
                    exog?.get(i)?.let { add(it.us); add(it.asia) }
                    for (j in 1..p) add(diffs[i - j])
                    for (j in 1..q) add(residuals[i - j])
                }.toDoubleArray()
            }
            val k = x.first().size
            val normal = Array(k) { DoubleArray(k + 1) }
            x.forEachIndexed { index, row ->
                for (i in 0 until k) {
                    for (j in 0 until k) normal[i][j] += row[i] * row[j]
                    normal[i][k] += row[i] * diffs[index + start]
                }
            }
            val beta = solve(normal) ?: return null
            var squared = 0.0
            residuals = DoubleArray(diffs.size)
            x.forEachIndexed { index, row ->
                val error = diffs[index + start] - row.indices.sumOf { row[it] * beta[it] }
                residuals[index + start] = error
                squared += error * error
            }
            result = Fit(beta, residuals, sqrt(squared / maxOf(1, x.size - k)))
        }
        return result
    }

    private fun solve(matrix: Array<DoubleArray>): DoubleArray? {
        val n = matrix.size
        for (col in 0 until n) {
            val pivot = (col until n).maxBy { abs(matrix[it][col]) }
            if (abs(matrix[pivot][col]) < 1e-12) return null
            val row = matrix[col]
            matrix[col] = matrix[pivot]
            matrix[pivot] = row
            for (i in 0 until n) {
                if (i == col) continue
                val factor = matrix[i][col] / matrix[col][col]
                for (j in col..n) matrix[i][j] -= factor * matrix[col][j]
            }
        }
        return DoubleArray(n) { matrix[it][n] / matrix[it][it] }
    }

    private fun cdf(value: Double): Double {
        val x = abs(value) / sqrt(2.0)
        val t = 1 / (1 + 0.3275911 * x)
        val erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t -
            0.284496736) * t + 0.254829592) * t * exp(-x * x)
        return 0.5 * (1 + if (value < 0) -erf else erf)
    }

    private fun fmt(value: Double) = String.format(Locale.TAIWAN, "%.2f", value)
}
