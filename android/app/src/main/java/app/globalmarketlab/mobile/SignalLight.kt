package app.globalmarketlab.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.concurrent.CompletableFuture
import kotlin.math.sqrt

/**
 * 訊號燈系統 Android 版（a47）。
 *
 * a47：燈號池改為動態推導（比照 a42 口訣自選股的 pickPool／universe）：
 * 美股池與台股池皆從當下觀察名單（SQLite watchlist 表）推導，見
 * [SignalLights.pool]；觀察名單該市場為空時沿用既有靜態清單備援。
 * 已移出觀察名單的股會離開燈號池、不再評估（Space 行為一致）；
 * 門檻常數與回放邏輯不動。
 *
 * Space＋自架版的燈號已上線（Phase 1 美股、Phase 3 台股），本檔是同一套
 * 規則的 Kotlin 移植，唯一依據是研究報告
 * `us-signal-lights-research.md` §3.2／§3.3／附錄 10.2 與 Space 實作
 * （`server/src/engine.ts` 的 `computeSignalLight`／
 * `SIGNAL_LIGHT_THRESHOLDS`、`server/src/actions.ts` 的
 * `getSignalLights`／`getTwSignalLights`／`updateSignalLights`／
 * `updateTwSignalLights`）。
 *
 * - 門檻集中在 [SignalLightThresholds] 一處，是 `object` 的唯讀常數，
 *   不可手調；回放的變體門檻只活在 [SignalLightReplay] 裡，絕不寫回這裡。
 * - 判定依序：抄底觀察 → 避開 → 買進 → 觀望，先符合先贏。
 *   抄底觀察只是觀察旗標，永遠不是買進訊號。
 * - 指標數列（SMA／EMA／RSI／MACD／布林帶／KD／報酬）是 Space
 *   `engine.ts` 指標工廠的逐字移植。Android 現有的 [ForecastEngine]
 *   只有「最後一值」的版本（且 KD 用收盤價充當高低價、MACD 的 DEA
 *   播種方式也不同），算不出逐日燈號與回放所需的完整數列，故這裡
 *   另外寫一份完整數列版，不重用 ForecastEngine 的最後一值函式。
 * - 資料不到 60 根日線、抓不到、或過舊，一律顯示「資料不足」，絕不
 *   用舊資料亮燈。
 * - 不建模擬帳戶、不產提案：回放未通過（美股合計 20 日 41.5%、台股
 *   51.3%，皆未達 55%），本版只做燈號顯示與歷史。
 */

// ---------------------------------------------------------------------------
// 門檻（研究報告附錄 10.2，v1 預設值；唯一定義處）
// ---------------------------------------------------------------------------

object SignalLightThresholds {
    const val MA_FAST = 20
    const val MA_SLOW = 60
    /** MA20 斜率窗口（交易日）與快速收復門檻（%）。 */
    const val MA_SLOPE_WINDOW = 5
    const val MA_SLOPE_MIN_PCT = 2.0
    const val RSI_PERIOD = 14
    const val RSI_BUY_MIN = 50.0
    const val RSI_BUY_MAX = 75.0
    const val RSI_OVERSOLD = 30.0
    const val RSI_WEAK = 45.0
    const val MACD_FAST = 12
    const val MACD_SLOW = 26
    const val MACD_SIGNAL = 9
    const val BB_PERIOD = 20
    const val BB_MULT = 2.0
    const val PCTB_BUY_MIN = 0.5
    const val PCTB_BUY_MAX = 1.05
    const val PCTB_BOTTOM_MAX = 0.15
    const val KD_PERIOD = 9
    const val KD_K_SMOOTH = 3
    const val KD_D_SMOOTH = 3
    const val K_OVERSOLD = 20.0
    const val RET_WINDOW = 20
    const val DD_WINDOW = 60
    const val DD_BOTTOM_PCT = -15.0
    const val RET_BOTTOM_PCT = -10.0
    const val MIN_BARS = 60
}

enum class SignalLightKind(val label: String) {
    BUY("買進"),
    WATCH("觀望"),
    AVOID("避開"),
    BOTTOM_WATCH("抄底觀察"),
    INSUFFICIENT("資料不足"),
}

data class SignalCondition(val key: String, val label: String, val passed: Boolean, val detail: String)

data class SignalConditionGroup(
    val light: SignalLightKind,
    val label: String,
    val rule: String,
    val matched: Boolean,
    val conditions: List<SignalCondition>,
)

data class SignalIndicators(
    val close: Double,
    val ma20: Double,
    val ma60: Double,
    val ma20Slope5: Double,
    val rsi: Double,
    val dif: Double,
    val dea: Double,
    val hist: Double,
    val pctB: Double,
    val k: Double,
    val d: Double,
    val ret20: Double,
    val dd60: Double,
    val trendUp: Boolean,
    val trendDown: Boolean,
    val macdBull: Boolean,
    val macdBear: Boolean,
)

data class SignalLightResult(
    val light: SignalLightKind,
    /** 燈號的基準日：最後一根日線的日期（交易所當地日期）。 */
    val date: LocalDate?,
    val barsUsed: Int,
    val indicators: SignalIndicators?,
    /** 每組候選燈號一組，依判定順序排列。 */
    val groups: List<SignalConditionGroup>,
)

// ---------------------------------------------------------------------------
// 指標數列（Space engine.ts 指標工廠的逐字移植；NaN 表示該日算不出）
// ---------------------------------------------------------------------------

internal fun smaSeries(values: List<Double>, period: Int): DoubleArray {
    val n = values.size
    val out = DoubleArray(n) { Double.NaN }
    if (period < 1 || n < period) return out
    var sum = 0.0
    for (i in 0 until n) {
        sum += values[i]
        if (i >= period) sum -= values[i - period]
        if (i >= period - 1) out[i] = sum / period
    }
    return out
}

/** EMA 數列：以 SMA 在第 period-1 日播種（與 Space emaSeries 相同）。 */
internal fun emaSeries(values: List<Double>, period: Int): DoubleArray {
    val n = values.size
    val out = DoubleArray(n) { Double.NaN }
    if (period < 1 || n < period) return out
    var seed = 0.0
    for (i in 0 until period) seed += values[i]
    seed /= period
    out[period - 1] = seed
    val k = 2.0 / (period + 1)
    var prev = seed
    for (i in period until n) {
        prev = values[i] * k + prev * (1 - k)
        out[i] = prev
    }
    return out
}

/** RSI 數列：Wilder 平滑，14 日；第一個值在第 period 日。 */
internal fun rsiSeries(values: List<Double>, period: Int): DoubleArray {
    val n = values.size
    val out = DoubleArray(n) { Double.NaN }
    if (period < 1 || n <= period) return out
    var gain = 0.0
    var loss = 0.0
    for (i in 1..period) {
        val diff = values[i] - values[i - 1]
        if (diff > 0) gain += diff else loss -= diff
    }
    var avgGain = gain / period
    var avgLoss = loss / period
    out[period] = if (avgLoss == 0.0) 100.0 else 100 - 100 / (1 + avgGain / avgLoss)
    for (i in period + 1 until n) {
        val diff = values[i] - values[i - 1]
        avgGain = (avgGain * (period - 1) + maxOf(diff, 0.0)) / period
        avgLoss = (avgLoss * (period - 1) + maxOf(-diff, 0.0)) / period
        out[i] = if (avgLoss == 0.0) 100.0 else 100 - 100 / (1 + avgGain / avgLoss)
    }
    return out
}

/** N 日報酬數列（%）；第 period 日起才有值。 */
internal fun returnsSeries(values: List<Double>, period: Int): DoubleArray {
    val n = values.size
    val out = DoubleArray(n) { Double.NaN }
    if (period < 1 || n <= period) return out
    for (i in period until n) {
        val base = values[i - period]
        val cur = values[i]
        if (base.isFinite() && cur.isFinite() && base != 0.0) out[i] = (cur / base - 1) * 100
    }
    return out
}

internal data class MacdSeries(val dif: DoubleArray, val dea: DoubleArray, val hist: DoubleArray)

/**
 * MACD 數列：DIF＝EMA12−EMA26；DEA 是 DIF 的 9 日 EMA（以前 9 個已定義
 * 的 DIF 值取 SMA 播種，與 Space macdSeries 相同）；HIST＝DIF−DEA。
 */
internal fun macdSeries(values: List<Double>, fast: Int, slow: Int, signal: Int): MacdSeries {
    val n = values.size
    val emaFast = emaSeries(values, fast)
    val emaSlow = emaSeries(values, slow)
    val dif = DoubleArray(n) { Double.NaN }
    val dea = DoubleArray(n) { Double.NaN }
    val hist = DoubleArray(n) { Double.NaN }
    for (i in 0 until n) {
        val a = emaFast[i]
        val b = emaSlow[i]
        if (a.isFinite() && b.isFinite()) dif[i] = a - b
    }
    val difIdx = mutableListOf<Int>()
    val difVals = mutableListOf<Double>()
    for (i in 0 until n) {
        val v = dif[i]
        if (v.isFinite()) {
            difIdx.add(i)
            difVals.add(v)
        }
    }
    if (signal >= 1 && difVals.size >= signal) {
        var seed = 0.0
        for (j in 0 until signal) seed += difVals[j]
        seed /= signal
        var prev = seed
        val seedIdx = difIdx[signal - 1]
        dea[seedIdx] = seed
        val k = 2.0 / (signal + 1)
        for (j in signal until difVals.size) {
            prev = difVals[j] * k + prev * (1 - k)
            dea[difIdx[j]] = prev
        }
        for (i in 0 until n) {
            val d1 = dif[i]
            val d2 = dea[i]
            if (d1.isFinite() && d2.isFinite()) hist[i] = d1 - d2
        }
    }
    return MacdSeries(dif, dea, hist)
}

internal data class BbandsSeries(
    val upper: DoubleArray,
    val mid: DoubleArray,
    val lower: DoubleArray,
    val pctB: DoubleArray,
)

/** 布林帶數列（母體標準差；%b：0＝下軌、0.5＝中軌、1＝上軌）。 */
internal fun bbandsSeries(values: List<Double>, period: Int, mult: Double): BbandsSeries {
    val n = values.size
    val mid = smaSeries(values, period)
    val upper = DoubleArray(n) { Double.NaN }
    val lower = DoubleArray(n) { Double.NaN }
    val pctB = DoubleArray(n) { Double.NaN }
    for (i in 0 until n) {
        val m = mid[i]
        if (!m.isFinite()) continue
        var varSum = 0.0
        for (j in i - period + 1..i) {
            val dev = values[j] - m
            varSum += dev * dev
        }
        val sd = sqrt(varSum / period)
        val up = m + mult * sd
        val lo = m - mult * sd
        upper[i] = up
        lower[i] = lo
        pctB[i] = if (sd > 0) (values[i] - lo) / (up - lo) else 0.5
    }
    return BbandsSeries(upper, mid, lower, pctB)
}

internal data class StochSeries(val k: DoubleArray, val d: DoubleArray)

/**
 * KD 數列：RSV 取 9 日高低區間，K／D 以 3 日平滑、從 50 播種
 * （與 Space stochSeries 相同；高低價用真實日線高低價，不用收盤價充當）。
 */
internal fun stochSeries(
    highs: List<Double>,
    lows: List<Double>,
    closes: List<Double>,
    period: Int,
    kSmooth: Int = 3,
    dSmooth: Int = 3,
): StochSeries {
    val n = closes.size
    val k = DoubleArray(n) { Double.NaN }
    val d = DoubleArray(n) { Double.NaN }
    var kPrev = 50.0
    var dPrev = 50.0
    for (i in 0 until n) {
        if (i < period - 1) continue
        var hh = Double.NEGATIVE_INFINITY
        var ll = Double.POSITIVE_INFINITY
        for (j in i - period + 1..i) {
            val h = highs[j]
            val l = lows[j]
            if (h.isFinite() && h > hh) hh = h
            if (l.isFinite() && l < ll) ll = l
        }
        val c = closes[i]
        val rsv = if (hh > ll) (c - ll) / (hh - ll) * 100 else 50.0
        kPrev = ((kSmooth - 1) * kPrev + rsv) / kSmooth
        dPrev = ((dSmooth - 1) * dPrev + kPrev) / dSmooth
        k[i] = kPrev
        d[i] = dPrev
    }
    return StochSeries(k, d)
}

// ---------------------------------------------------------------------------
// 燈號引擎（Space computeSignalLight 的逐字移植）
// ---------------------------------------------------------------------------

private fun fmtN(v: Double, digits: Int = 2): String =
    if (v.isFinite()) "%.${digits}f".format(v) else "—"

private fun fmtPctN(v: Double): String =
    if (v.isFinite()) "%+.1f%%".format(v) else "—"

/**
 * 燈號引擎 v1（市場通用，只吃日線 OHLCV）。
 * 判定依序：1. 抄底觀察（超賣且深跌、非上升趨勢；觀察旗標，不是買進
 * 訊號）→ 2. 避開（收盤價 < MA20 < MA60 且動能弱、20 日報酬 < 0）
 * → 3. 買進（六條全成立）→ 4. 觀望（預設）。
 * 日線不到 60 根、或任一指標算不出，一律回「資料不足」。
 */
fun computeSignalLight(bars: List<Bar>): SignalLightResult {
    val t = SignalLightThresholds
    val n = bars.size
    val lastDate = if (n > 0) bars[n - 1].date else null
    val insufficient = SignalLightResult(
        light = SignalLightKind.INSUFFICIENT,
        date = lastDate,
        barsUsed = n,
        indicators = null,
        groups = emptyList(),
    )
    if (n < t.MIN_BARS) return insufficient
    val closes = bars.map { it.close }
    val highs = bars.map { it.high ?: Double.NaN }
    val lows = bars.map { it.low ?: Double.NaN }
    val i = n - 1
    val close = closes[i]
    val ma20s = smaSeries(closes, t.MA_FAST)
    val ma60s = smaSeries(closes, t.MA_SLOW)
    val ma20 = ma20s[i]
    val ma60 = ma60s[i]
    val ma20Prev = ma20s[i - t.MA_SLOPE_WINDOW]
    val rsi = rsiSeries(closes, t.RSI_PERIOD)[i]
    val macd = macdSeries(closes, t.MACD_FAST, t.MACD_SLOW, t.MACD_SIGNAL)
    val dif = macd.dif[i]
    val dea = macd.dea[i]
    val hist = macd.hist[i]
    val pctB = bbandsSeries(closes, t.BB_PERIOD, t.BB_MULT).pctB[i]
    val stoch = stochSeries(highs, lows, closes, t.KD_PERIOD, t.KD_K_SMOOTH, t.KD_D_SMOOTH)
    val k = stoch.k[i]
    val d = stoch.d[i]
    val ret20 = returnsSeries(closes, t.RET_WINDOW)[i]
    val ma20Slope5 =
        if (ma20.isFinite() && ma20Prev.isFinite() && ma20Prev != 0.0) (ma20 / ma20Prev - 1) * 100
        else Double.NaN
    var high60 = Double.NaN
    for (j in maxOf(0, i - t.DD_WINDOW + 1)..i) {
        val c = closes[j]
        if (c.isFinite() && (!high60.isFinite() || c > high60)) high60 = c
    }
    val dd60 =
        if (close.isFinite() && high60.isFinite() && high60 > 0) (close / high60 - 1) * 100
        else Double.NaN
    val all = listOf(close, ma20, ma60, ma20Slope5, rsi, dif, dea, pctB, k, ret20, dd60)
    if (!all.all { it.isFinite() }) return insufficient

    val trendUp = close > ma20 && ma20 > ma60
    val trendDown = close < ma20 && ma20 < ma60
    val macdBull = dif > 0 && dif > dea
    val macdBear = dif < 0 && dif < dea
    val indicators = SignalIndicators(
        close = close,
        ma20 = ma20,
        ma60 = ma60,
        ma20Slope5 = ma20Slope5,
        rsi = rsi,
        dif = dif,
        dea = dea,
        hist = if (hist.isFinite()) hist else dif - dea,
        pctB = pctB,
        k = k,
        d = d,
        ret20 = ret20,
        dd60 = dd60,
        trendUp = trendUp,
        trendDown = trendDown,
        macdBull = macdBull,
        macdBear = macdBear,
    )

    val oversold = pctB < t.PCTB_BOTTOM_MAX || rsi < t.RSI_OVERSOLD || k < t.K_OVERSOLD
    val deepPullback = dd60 <= t.DD_BOTTOM_PCT || ret20 <= t.RET_BOTTOM_PCT
    val bottomMatched = oversold && deepPullback && !trendUp
    val avoidMatched = trendDown && (macdBear || rsi < t.RSI_WEAK) && ret20 < 0
    val buyTrendLeg = ma20 > ma60 || (ma20Slope5 >= t.MA_SLOPE_MIN_PCT && close > ma60)
    val buyConditions = listOf(
        SignalCondition(
            key = "buy_above_ma",
            label = "收盤價站上 MA20 與 MA60",
            passed = close > ma20 && close > ma60,
            detail = "收盤 ${fmtN(close)}／MA20 ${fmtN(ma20)}／MA60 ${fmtN(ma60)}",
        ),
        SignalCondition(
            key = "buy_trend_leg",
            label = "MA20 > MA60，或 MA20 5 日斜率 ≥ +2% 且收盤價 > MA60（快速收復）",
            passed = buyTrendLeg,
            detail = "MA20 ${fmtN(ma20)} vs MA60 ${fmtN(ma60)}；MA20 5 日斜率 ${fmtPctN(ma20Slope5)}",
        ),
        SignalCondition(
            key = "buy_macd",
            label = "MACD 多頭（DIF > 0 且 DIF > DEA）",
            passed = macdBull,
            detail = "DIF ${fmtN(dif)}／DEA ${fmtN(dea)}",
        ),
        SignalCondition(
            key = "buy_rsi",
            label = "RSI 在 ${t.RSI_BUY_MIN.toInt()}–${t.RSI_BUY_MAX.toInt()} 區間",
            passed = rsi >= t.RSI_BUY_MIN && rsi < t.RSI_BUY_MAX,
            detail = "RSI ${fmtN(rsi, 1)}",
        ),
        SignalCondition(
            key = "buy_pctb",
            label = "布林 %b 在 ${t.PCTB_BUY_MIN}–${t.PCTB_BUY_MAX} 區間",
            passed = pctB >= t.PCTB_BUY_MIN && pctB <= t.PCTB_BUY_MAX,
            detail = "%b ${fmtN(pctB)}",
        ),
        SignalCondition(
            key = "buy_ret20",
            label = "20 日報酬為正",
            passed = ret20 > 0,
            detail = "20 日報酬 ${fmtPctN(ret20)}",
        ),
    )
    val buyMatched = buyConditions.all { it.passed }

    val groups = listOf(
        SignalConditionGroup(
            light = SignalLightKind.BOTTOM_WATCH,
            label = "抄底觀察",
            rule = "（%b < 0.15 或 RSI < 30 或 K < 20）且（60 日高點回落 ≤ −15% 或 20 日報酬 ≤ −10%），且非上升趨勢。觀察旗標，不是買進訊號。",
            matched = bottomMatched,
            conditions = listOf(
                SignalCondition("bottom_pctb", "布林 %b < 0.15（超賣・三選一）", pctB < t.PCTB_BOTTOM_MAX, "%b ${fmtN(pctB)}"),
                SignalCondition("bottom_rsi", "RSI < 30（超賣・三選一）", rsi < t.RSI_OVERSOLD, "RSI ${fmtN(rsi, 1)}"),
                SignalCondition("bottom_k", "KD 的 K < 20（超賣・三選一）", k < t.K_OVERSOLD, "K ${fmtN(k, 1)}／D ${fmtN(d, 1)}"),
                SignalCondition("bottom_dd60", "60 日高點回落 ≤ −15%（深跌・二選一）", dd60 <= t.DD_BOTTOM_PCT, "回落 ${fmtPctN(dd60)}"),
                SignalCondition("bottom_ret20", "20 日報酬 ≤ −10%（深跌・二選一）", ret20 <= t.RET_BOTTOM_PCT, "20 日報酬 ${fmtPctN(ret20)}"),
                SignalCondition("bottom_not_up", "非上升趨勢（收盤價 > MA20 且 MA20 > MA60 不成立）", !trendUp, if (trendUp) "目前為上升趨勢" else "目前非上升趨勢"),
            ),
        ),
        SignalConditionGroup(
            light = SignalLightKind.AVOID,
            label = "避開",
            rule = "收盤價 < MA20 < MA60，且（MACD 空頭或 RSI < 45），且 20 日報酬 < 0。",
            matched = avoidMatched,
            conditions = listOf(
                SignalCondition("avoid_close_below_ma20", "收盤價 < MA20", close < ma20, "收盤 ${fmtN(close)}／MA20 ${fmtN(ma20)}"),
                SignalCondition("avoid_ma20_below_ma60", "MA20 < MA60", ma20 < ma60, "MA20 ${fmtN(ma20)}／MA60 ${fmtN(ma60)}"),
                SignalCondition("avoid_macd_bear", "MACD 空頭（DIF < 0 且 DIF < DEA・二選一）", macdBear, "DIF ${fmtN(dif)}／DEA ${fmtN(dea)}"),
                SignalCondition("avoid_rsi_weak", "RSI < 45（動能弱・二選一）", rsi < t.RSI_WEAK, "RSI ${fmtN(rsi, 1)}"),
                SignalCondition("avoid_ret20", "20 日報酬 < 0", ret20 < 0, "20 日報酬 ${fmtPctN(ret20)}"),
            ),
        ),
        SignalConditionGroup(
            light = SignalLightKind.BUY,
            label = "買進",
            rule = "六條全要成立。",
            matched = buyMatched,
            conditions = buyConditions,
        ),
        SignalConditionGroup(
            light = SignalLightKind.WATCH,
            label = "觀望",
            rule = "以上三組皆不符合時的預設燈號。",
            matched = !bottomMatched && !avoidMatched && !buyMatched,
            conditions = emptyList(),
        ),
    )

    val light = when {
        bottomMatched -> SignalLightKind.BOTTOM_WATCH
        avoidMatched -> SignalLightKind.AVOID
        buyMatched -> SignalLightKind.BUY
        else -> SignalLightKind.WATCH
    }
    return SignalLightResult(light, lastDate, n, indicators, groups)
}

/** Space roundSignal 的等價物：指標四捨五入到小數 2 位（%b 到 3 位）再存檔。 */
fun roundSignal(value: SignalLightResult): SignalLightResult {
    val ind = value.indicators ?: return value
    fun r2(v: Double) = Math.round(v * 100) / 100.0
    return value.copy(
        indicators = ind.copy(
            close = r2(ind.close),
            ma20 = r2(ind.ma20),
            ma60 = r2(ind.ma60),
            ma20Slope5 = r2(ind.ma20Slope5),
            rsi = r2(ind.rsi),
            dif = r2(ind.dif),
            dea = r2(ind.dea),
            hist = r2(ind.hist),
            pctB = Math.round(ind.pctB * 1000) / 1000.0,
            k = r2(ind.k),
            d = r2(ind.d),
            ret20 = r2(ind.ret20),
            dd60 = r2(ind.dd60),
        ),
    )
}

// ---------------------------------------------------------------------------
// 燈號池子（a47：從當下觀察名單動態推導，比照 a42 MantraAccount.pickPool／
// universe；靜態清單只剩備援。Space 對照：台股池＝Space WATCHLIST_STOCKS
//（32 檔觀察名單本身）；美股池＝Space US_WATCH_STOCKS（固定 13 檔，
// Space 沒有美股觀察名單表可推導，Android 這邊以 watchlist 表的全字母
// 代號推導、無此類代號時沿用備援）。
// ---------------------------------------------------------------------------

object SignalLights {
    const val MARKET_US = "US"
    const val MARKET_TW = "TW"
    const val CACHE_MS = 10L * 60 * 1000

    /** 台股代號形狀：4–6 位數字＋可選尾字母（如 2330、00687B、009800）。 */
    private val TW_CODE_REGEX = Regex("^\\d{4,6}[A-Z]?$")
    /** 美股代號形狀：全為英文字母的 ticker（如 NVDA、BRK.B 除外——含點號的不算）。 */
    private val US_CODE_REGEX = Regex("^[A-Z]{1,5}$")

    /** 該代號是否為台股形狀（4–6 位數字＋可選尾字母）。 */
    fun isTwCode(code: String): Boolean = TW_CODE_REGEX.matches(code)

    /** 該代號是否為美股形狀（全為英文字母的 ticker）。 */
    fun isUsCode(code: String): Boolean = US_CODE_REGEX.matches(code)

    /**
     * 美股觀察 13 檔備援（Space Phase 0 已加 BIIB、FTNT；StockHistory.US_WATCH
     * 指向同一份清單；回放驗證 SignalLightReplay 也用這份清單，不動）。
     * 平時不參與推導，僅在觀察名單中沒有任何美股形狀代號時使用（見 [pool]）。
     */
    val US_WATCH: List<Pair<String, String>> = listOf(
        "NVDA" to "NVIDIA 輝達",
        "GOOGL" to "Alphabet（Google）",
        "QCOM" to "高通 Qualcomm",
        "MSFT" to "微軟 Microsoft",
        "AAPL" to "蘋果 Apple",
        "AMZN" to "亞馬遜 Amazon",
        "META" to "Meta",
        "TSLA" to "特斯拉 Tesla",
        "AMD" to "超微 AMD",
        "AVGO" to "博通 Broadcom",
        "TSM" to "台積電 ADR",
        "BIIB" to "百健 Biogen",
        "FTNT" to "飛塔 Fortinet",
    )

    /**
     * 台股觀察 32 檔備援（Space WATCHLIST_STOCKS：16 檔持股＋5 檔精選＋11 檔觀察）。
     * 平時不參與推導，僅在觀察名單中沒有任何台股形狀代號時使用（見 [pool]）。
     */
    val TW_WATCH: List<Pair<String, String>> = listOf(
        "0050" to "元大台灣50",
        "0056" to "元大高股息",
        "00878" to "國泰永續高股息",
        "00919" to "群益台灣精選高息",
        "2884" to "玉山金",
        "006208" to "富邦台50",
        "00687B" to "國泰20年美債",
        "00646" to "元大S&P500",
        "00662" to "富邦NASDAQ",
        "00679B" to "元大美債20年",
        "00937B" to "群益ESG投等債20+",
        "00918" to "大華優利高填息30",
        "00891" to "中信關鍵半導體",
        "00927" to "群益半導體收益",
        "009800" to "中信NASDAQ",
        "1101" to "台泥",
        "2330" to "台積電",
        "2454" to "聯發科",
        "2317" to "鴻海",
        "2382" to "廣達",
        "3231" to "緯創",
        "2303" to "聯電",
        "2603" to "長榮",
        "2881" to "富邦金",
        "2412" to "中華電",
        "6669" to "緯穎",
        "3017" to "奇鋐",
        "2308" to "台達電",
        "3711" to "日月光投控",
        "2408" to "南亞科",
        "00713" to "元大台灣高息低波",
        "00929" to "復華台灣科技優息",
    )

    /**
     * 燈號池：從當下觀察名單動態推導（a47，比照 a42 MantraAccount.pickPool／
     * universe 從 store.watchlist() 推導；Space 台股池本來就是觀察名單本身）。
     * - 台股池：觀察名單中台股形狀的代號（4–6 位數字＋可選尾字母）。
     * - 美股池：觀察名單中美股形狀的代號（全字母 ticker）。
     * - 觀察名單增減股票時燈號池跟著變：新增一檔 → 進池、開始算燈號；
     *   移除一檔 → 離開燈號池、不再評估（與 Space 行為一致；已寫入的
     *   signal_lights 歷史紀錄不受影響，留著可查）。
     * - 順序：watchlist() 本身 ORDER BY code，推導池沿用該順序（代號排序），
     *   不再是舊靜態清單的自訂順序。
     * - 備援（a42 的 DEFAULT 做法）：該市場在觀察名單中一檔都沒有時
     *   （全新安裝尚未加入任何觀察股、或讀取失敗），沿用既有靜態清單
     *   [TW_WATCH]／[US_WATCH]，燈號仍可算；觀察名單有任何一檔該市場
     *   的股票時一律以觀察名單為準。
     * 注意：Android watchlist 表目前只收台股（搜尋新增只搜本機台股行情，
     * 美股 ticker 尚無寫入路徑），故現階段美股池實際上仍走備援 13 檔；
     * 一旦美股可加入觀察名單，美股池即自動跟著變，無需改碼。
     */
    fun pool(watchlist: List<WatchSymbol>, market: String): List<Pair<String, String>> {
        val derived = watchlist.distinctBy { it.code }
            .filter { if (market == MARKET_TW) isTwCode(it.code) else isUsCode(it.code) }
            .map { it.code to it.name }
        return if (derived.isEmpty()) poolFallback(market) else derived
    }

    /** 燈號池：從 MarketStore 的 watchlist 表讀取後推導（見 [pool]）。 */
    fun pool(store: MarketStore, market: String): List<Pair<String, String>> =
        runCatching { pool(store.watchlist(), market) }.getOrElse { poolFallback(market) }

    /** 燈號池備援：既有靜態清單（觀察名單該市場為空或讀取失敗時用）。 */
    fun poolFallback(market: String): List<Pair<String, String>> =
        if (market == MARKET_TW) TW_WATCH else US_WATCH

    /** 基準日要標的時區文字（UI 顯示用，避免台北時間誤解）。 */
    fun basisZoneLabel(market: String): String = if (market == MARKET_TW) "台灣" else "美東"

    data class LightRow(
        val symbol: String,
        val name: String,
        val market: String,
        val result: SignalLightResult,
        val stale: Boolean,
    )

    private val cache = mutableMapOf<String, Pair<Long, List<LightRow>>>()

    fun invalidate(market: String) {
        synchronized(cache) { cache.remove(market) }
    }

    fun invalidateAll() {
        synchronized(cache) { cache.clear() }
    }

    // ------------------------------------------------------------------
    // Yahoo Finance 日線（Space fetchUsYearBars／fetchTwYearBars 的等價物）
    // ------------------------------------------------------------------

    private const val USER_AGENT =
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"

    /**
     * Yahoo 日線共用 bar-store（a46，架構檢視第 6 項）：
     * 以 Yahoo 代號（含 .TW／.TWO 後綴）為鍵、10 分鐘 TTL、in-flight 去重。
     * 燈號、週期望值（經 StockHistory.loadUs）、回放、排行／板塊（經
     * fetchYearBars）全部讀同一份，不再每處各抓一次 Yahoo 1 年日線。
     * 快取只放已解析好的日線；失敗抓取也以空清單快取一個 TTL，避免
     * 短時間內對同一代號反覆重試打爆 Yahoo。
     */
    internal object YahooBarStore {
        private const val TTL_MS = 10L * 60 * 1000
        private data class Entry(val at: Long, val bars: List<Bar>)
        private val cache = mutableMapOf<String, Entry>()
        private val inflight = mutableMapOf<String, CompletableFuture<List<Bar>>>()

        fun get(
            yahooSymbol: String,
            zone: ZoneId,
            fetch: (String, ZoneId) -> List<Bar>,
        ): List<Bar> {
            synchronized(cache) {
                val hit = cache[yahooSymbol]
                if (hit != null && System.currentTimeMillis() - hit.at < TTL_MS) return hit.bars
            }
            val future: CompletableFuture<List<Bar>>
            var owner = false
            synchronized(inflight) {
                val existing = inflight[yahooSymbol]
                if (existing != null) {
                    future = existing
                } else {
                    future = CompletableFuture()
                    inflight[yahooSymbol] = future
                    owner = true
                }
            }
            if (!owner) return runCatching { future.get() }.getOrDefault(emptyList())
            val bars: List<Bar>
            try {
                bars = runCatching { fetch(yahooSymbol, zone) }.getOrDefault(emptyList())
            } finally {
                synchronized(inflight) { inflight.remove(yahooSymbol) }
            }
            synchronized(cache) { cache[yahooSymbol] = Entry(System.currentTimeMillis(), bars) }
            future.complete(bars)
            return bars
        }

        fun invalidate() {
            synchronized(cache) { cache.clear() }
        }
    }

    /**
     * 一檔過去 1 年的日線 OHLCV（`range=1y&interval=1d`，約 250 根）。
     * 美股：代號不加後綴，日期是美東；台股：先試 `.TW`、再試 `.TWO`
     * （上櫃債券 ETF），日期是台灣。任一 OHLC 缺值的那根日線整根跳過，
     * 與 Space 相同。抓不到回傳空清單，呼叫端顯示資料不足。
     * 抓取走 [YahooBarStore]：同一代號 10 分鐘內只抓一次，併發呼叫
     * 共用同一趟 in-flight 請求（a46）。
     */
    fun fetchYearBars(symbol: String, market: String): List<Bar> {
        if (market == MARKET_TW) {
            for (suffix in listOf(".TW", ".TWO")) {
                val bars = YahooBarStore.get("$symbol$suffix", ZoneId.of("Asia/Taipei"), ::fetchYahooBars)
                if (bars.isNotEmpty()) return bars
            }
            return emptyList()
        }
        return YahooBarStore.get(symbol, ZoneId.of("America/New_York"), ::fetchYahooBars)
    }

    private fun fetchYahooBars(yahooSymbol: String, zone: ZoneId): List<Bar> {
        val payload = runCatching {
            JSONObject(
                MarketSync.readPublicJson(
                    "https://query1.finance.yahoo.com/v8/finance/chart/$yahooSymbol?range=1y&interval=1d",
                    USER_AGENT,
                ),
            )
        }.getOrNull() ?: return emptyList()
        val result = payload.optJSONObject("chart")?.optJSONArray("result")?.optJSONObject(0)
            ?: return emptyList()
        val stamps = result.optJSONArray("timestamp") ?: return emptyList()
        val quote = result.optJSONObject("indicators")?.optJSONArray("quote")?.optJSONObject(0)
            ?: return emptyList()
        val opens = quote.optJSONArray("open")
        val highs = quote.optJSONArray("high")
        val lows = quote.optJSONArray("low")
        val closes = quote.optJSONArray("close")
        val volumes = quote.optJSONArray("volume")
        val byDate = linkedMapOf<LocalDate, Bar>()
        for (index in 0 until stamps.length()) {
            val ts = stamps.optLong(index, 0L)
            val open = opens?.optDouble(index, Double.NaN) ?: Double.NaN
            val high = highs?.optDouble(index, Double.NaN) ?: Double.NaN
            val low = lows?.optDouble(index, Double.NaN) ?: Double.NaN
            val close = closes?.optDouble(index, Double.NaN) ?: Double.NaN
            if (ts <= 0 || !open.isFinite() || !high.isFinite() || !low.isFinite() || !close.isFinite()) continue
            val date = Instant.ofEpochSecond(ts).atZone(zone).toLocalDate()
            val volume = volumes?.optDouble(index, Double.NaN)?.takeIf { it.isFinite() && it > 0 }
            byDate[date] = Bar(date, open, close, high, low, volume)
        }
        return byDate.values.sortedBy { it.date }
    }

    // ------------------------------------------------------------------
    // 已完成交易日裁剪與新鮮度守門（Space completedUsBars／completedTwBars）
    // ------------------------------------------------------------------

    /**
     * 裁掉盤中那根日線（美股：美東當日 16:00 收盤前；台股：台北當日
     * 13:30 收盤前），再判斷新鮮度：最新已完成日線落後當地日期超過
     * 上限（美股 6 天、台股 14 天，後者是為農曆春節長假留的）就視為
     * 過舊，回傳 stale＝true，呼叫端顯示資料不足、絕不亮燈。
     */
    fun completedBars(bars: List<Bar>, market: String): Pair<List<Bar>, Boolean> {
        val zone = if (market == MARKET_TW) ZoneId.of("Asia/Taipei") else ZoneId.of("America/New_York")
        val closeTime = if (market == MARKET_TW) LocalTime.of(13, 30) else LocalTime.of(16, 0)
        val maxStaleDays = if (market == MARKET_TW) 14L else 6L
        val now = LocalDateTime.now(zone)
        val today = now.toLocalDate()
        var usable = bars
        val last = bars.lastOrNull()
        if (last != null && last.date == today && now.toLocalTime() < closeTime) {
            usable = bars.dropLast(1)
        }
        val lastUsable = usable.lastOrNull() ?: return usable to true
        val ageDays = ChronoUnit.DAYS.between(lastUsable.date, today)
        return usable to (ageDays > maxStaleDays)
    }

    // ------------------------------------------------------------------
    // 計算與歷史寫入
    // ------------------------------------------------------------------

    /** 用本機已存的日線（signal_bars）算一整個市場的燈號，不碰網路。燈號池由當下觀察名單動態推導（a47）。 */
    fun computeFromStoredBars(store: MarketStore, market: String): List<LightRow> {
        return pool(store, market).map { (symbol, name) ->
            val bars = store.signalBars(symbol)
            val (usable, stale) = completedBars(bars, market)
            if (stale || usable.isEmpty()) {
                LightRow(
                    symbol = symbol,
                    name = name,
                    market = market,
                    result = SignalLightResult(
                        light = SignalLightKind.INSUFFICIENT,
                        date = usable.lastOrNull()?.date,
                        barsUsed = usable.size,
                        indicators = null,
                        groups = emptyList(),
                    ),
                    stale = true,
                )
            } else {
                LightRow(symbol, name, market, roundSignal(computeSignalLight(usable)), stale = false)
            }
        }
    }

    /** 10 分鐘記憶體快取（與 Space INTL_CACHE_MS 相同）；開頁顯示用。 */
    fun cachedLights(store: MarketStore, market: String): List<LightRow> {
        synchronized(cache) {
            val hit = cache[market]
            if (hit != null && System.currentTimeMillis() - hit.first < CACHE_MS) return hit.second
        }
        val value = computeFromStoredBars(store, market)
        synchronized(cache) { cache[market] = System.currentTimeMillis() to value }
        return value
    }

    /**
     * 抓 Yahoo 日線、寫入 signal_bars、算燈號、寫入 signal_lights
     * 歷史（同日不覆寫）。回傳寫入的歷史筆數。背景 Job 與「更新燈號」
     * 按鈕共用；失敗的檔只影響該檔，不中斷其他檔。
     */
    fun updateDaily(store: MarketStore, market: String): Int {
        var inserted = 0
        for ((symbol, _) in pool(store, market)) {
            runCatching {
                val bars = fetchYearBars(symbol, market)
                if (bars.isNotEmpty()) store.putSignalBars(symbol, bars)
                val (usable, stale) = completedBars(bars, market)
                if (stale || usable.isEmpty()) return@runCatching
                val rounded = roundSignal(computeSignalLight(usable))
                if (rounded.date != null && rounded.light != SignalLightKind.INSUFFICIENT) {
                    if (storeSignalLightIfMissing(store, market, symbol, rounded)) inserted++
                }
            }
        }
        invalidate(market)
        return inserted
    }

    /** 開頁「更新燈號」按鈕：美股＋台股都跑一次，回傳一句狀態訊息。 */
    fun refreshBothMarkets(store: MarketStore): String {
        val us = runCatching { updateDaily(store, MARKET_US) }.getOrElse { return "美股燈號更新失敗，請稍後再試。" }
        val tw = runCatching { updateDaily(store, MARKET_TW) }.getOrElse { return "美股燈號已更新（寫入 $us 筆），台股燈號更新失敗，請稍後再試。" }
        return "燈號已更新：美股寫入 $us 筆、台股寫入 $tw 筆歷史（同日不重複寫入）。"
    }

    /** 寫入一筆燈號歷史（同 (date, market, symbol) 已存在就不寫）。 */
    fun storeSignalLightIfMissing(
        store: MarketStore,
        market: String,
        symbol: String,
        result: SignalLightResult,
    ): Boolean {
        val date = result.date ?: return false
        if (result.light == SignalLightKind.INSUFFICIENT) return false
        return store.putSignalLightIfMissing(date, market, symbol, result.light.name, snapshotJson(result))
    }

    /** 指標快照＋逐條條件的 JSON（Space signal_lights.snapshot 相同結構）。 */
    fun snapshotJson(result: SignalLightResult): String {
        val ind = result.indicators
        val root = JSONObject()
        val indJson = JSONObject()
        if (ind != null) {
            indJson.put("close", ind.close)
            indJson.put("ma20", ind.ma20)
            indJson.put("ma60", ind.ma60)
            indJson.put("ma20Slope5", ind.ma20Slope5)
            indJson.put("rsi", ind.rsi)
            indJson.put("dif", ind.dif)
            indJson.put("dea", ind.dea)
            indJson.put("hist", ind.hist)
            indJson.put("pctB", ind.pctB)
            indJson.put("k", ind.k)
            indJson.put("d", ind.d)
            indJson.put("ret20", ind.ret20)
            indJson.put("dd60", ind.dd60)
            indJson.put("trendUp", ind.trendUp)
            indJson.put("trendDown", ind.trendDown)
            indJson.put("macdBull", ind.macdBull)
            indJson.put("macdBear", ind.macdBear)
        }
        root.put("indicators", indJson)
        val groupsJson = JSONArray()
        for (group in result.groups) {
            val groupJson = JSONObject()
            groupJson.put("light", group.light.name)
            groupJson.put("label", group.label)
            groupJson.put("rule", group.rule)
            groupJson.put("matched", group.matched)
            val condsJson = JSONArray()
            for (cond in group.conditions) {
                val condJson = JSONObject()
                condJson.put("key", cond.key)
                condJson.put("label", cond.label)
                condJson.put("passed", cond.passed)
                condJson.put("detail", cond.detail)
                condsJson.put(condJson)
            }
            groupJson.put("conditions", condsJson)
            groupsJson.put(groupJson)
        }
        root.put("groups", groupsJson)
        root.put("barsUsed", result.barsUsed)
        return root.toString()
    }
}
