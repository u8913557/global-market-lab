package app.globalmarketlab.mobile

import android.graphics.Paint
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.LocalDate
import java.util.Locale

/**
 * K 線技術圖（a56，對照 Space client/src/tech-chart.tsx 的 TechChart，
 * 今日頁「大盤走勢」與專注頁「個股走勢」共用同一套元件）。
 *
 * 內容：K 線（有 OHLC 時；只有收盤價時改畫收盤線）、MA5／10／20／60
 * 均線（圖例可點選開關、顯示最新值）、成交量柱狀圖、KD／MACD／RSI
 * 副圖切換、1M／3M／6M／1Y 時間範圍切換（只切顯示區間，均線與指標
 * 由完整序列算好、不重算）。
 *
 * 指標與 Space 方法3同一套計算（SignalLight.kt 的指標數列）：
 * MA 為 SMA；KD 為收盤區間近似（RSV 取近 9 日收盤高低，頁面有標示）、
 * K／D 3 日平滑；RSI(14) Wilder 平滑；MACD DIF＝EMA12−EMA26、
 * DEA 為 DIF 的 9 日 EMA（SMA 播種）。
 * 上漲紅、下跌綠（與 Space 的 #c62828／#1e7d32 相同；App 內文漲跌色
 * UpRed／DownGreen 是較淡的版本，K 線用較深的線色才看得清楚）。
 *
 * 資料來源（Android 版的改寫，見各呼叫端）：
 * - 大盤：index_bars 的加權指數 OHLC（MI_5MINS_HIST）＋market_turnover
 *   的上市成交金額（億元）；量能柱是成交金額，不是成交股數。
 * - 個股：Yahoo 年線 OHLC（約 250 個交易日，.TW 不中再試 .TWO）；
 *   未取得時退回本機 stock_bars 收盤價、畫收盤線、不補造。
 */
data class TechBar(
    val date: LocalDate,
    val open: Double?,
    val high: Double?,
    val low: Double?,
    val close: Double,
    val changePct: Double?,
    val volume: Double?,
    val ma5: Double?,
    val ma10: Double?,
    val ma20: Double?,
    val ma60: Double?,
    val k: Double?,
    val d: Double?,
    val rsi: Double?,
    val dif: Double?,
    val dea: Double?,
    val hist: Double?,
)

/**
 * 由日線 [Bar] 算出 [TechBar]（均線與指標由完整序列計算，呼叫端切範圍
 * 時不重算）。[volumes] 是顯示單位換算好的量能（大盤：億元；個股：張），
 * 不傳則不畫量能柱。OHLC 缺值的那根以收盤價補（與 Space 相同）；
 * 整段都沒有高低值時 [ohlc] 應傳 false、畫收盤線。
 */
fun buildTechBars(bars: List<Bar>, volumes: Map<LocalDate, Double>? = null): List<TechBar> {
    if (bars.isEmpty()) return emptyList()
    val closes = bars.map { it.close }
    fun DoubleArray.toNullable(i: Int): Double? = this[i].takeIf { it.isFinite() }
    val ma5 = smaSeries(closes, 5)
    val ma10 = smaSeries(closes, 10)
    val ma20 = smaSeries(closes, 20)
    val ma60 = smaSeries(closes, 60)
    val stoch = stochSeries(closes, closes, closes, 9, 3, 3)
    val rsi = rsiSeries(closes, 14)
    val macd = macdSeries(closes, 12, 26, 9)
    return bars.mapIndexed { i, b ->
        val prev = bars.getOrNull(i - 1)?.close
        TechBar(
            date = b.date,
            open = b.open.takeIf { b.high != null || b.low != null },
            high = b.high,
            low = b.low,
            close = b.close,
            changePct = prev?.takeIf { it > 0 }?.let { (b.close - it) / it * 100 },
            volume = volumes?.get(b.date),
            ma5 = ma5.toNullable(i),
            ma10 = ma10.toNullable(i),
            ma20 = ma20.toNullable(i),
            ma60 = ma60.toNullable(i),
            k = stoch.k.toNullable(i),
            d = stoch.d.toNullable(i),
            rsi = rsi.toNullable(i),
            dif = macd.dif.toNullable(i),
            dea = macd.dea.toNullable(i),
            hist = macd.hist.toNullable(i),
        )
    }
}

private val MaDefs = listOf(
    Triple("ma5", "MA5", Color(0xFFE8B13C)),
    Triple("ma10", "MA10", Color(0xFFEF5350)),
    Triple("ma20", "MA20", Color(0xFF42A5F5)),
    Triple("ma60", "MA60", Color(0xFF26A69A)),
)
private val RangeDefs = listOf(
    "1M" to 22, "3M" to 66, "6M" to 132, "1Y" to 250,
)
private val IndicatorDefs = listOf("KD", "MACD", "RSI")

private val CandleUp = Color(0xFFC62828)
private val CandleDown = Color(0xFF1E7D32)

@Composable
fun TechChart(
    bars: List<TechBar>,
    ohlc: Boolean,
    volumeLabel: String,
    defaultRange: String = "3M",
) {
    var range by remember { mutableStateOf(defaultRange) }
    var indicator by remember { mutableStateOf("MACD") }
    var hiddenMas by remember { mutableStateOf(setOf<String>()) }

    val count = RangeDefs.firstOrNull { it.first == range }?.second ?: 66
    val shown = if (bars.size > count) bars.takeLast(count) else bars
    if (shown.isEmpty()) {
        EmptyHint("走勢資料尚未取得。")
        return
    }
    val hasVolume = shown.any { (it.volume ?: 0.0) > 0 }
    val last = shown.last()
    val first = shown.first()

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            for ((key, _) in RangeDefs) {
                val modifier = Modifier.weight(1f)
                if (key == range) {
                    PrimaryButton(key, onClick = { range = key }, modifier = modifier)
                } else {
                    OutlineButton(key, onClick = { range = key }, modifier = modifier)
                }
            }
        }
        Spacer(Modifier.height(8.dp))
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            for (key in IndicatorDefs) {
                val modifier = Modifier.weight(1f)
                if (key == indicator) {
                    PrimaryButton(key, onClick = { indicator = key }, modifier = modifier)
                } else {
                    OutlineButton(key, onClick = { indicator = key }, modifier = modifier)
                }
            }
        }
        Spacer(Modifier.height(8.dp))
        // 均線圖例：點選開關，顯示最新值。
        Row(
            horizontalArrangement = Arrangement.spacedBy(14.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            for ((key, label, color) in MaDefs) {
                val value = when (key) {
                    "ma5" -> last.ma5
                    "ma10" -> last.ma10
                    "ma20" -> last.ma20
                    else -> last.ma60
                }
                val off = hiddenMas.contains(key)
                Text(
                    "$label ${value?.let { fmtTech(it) } ?: "—"}",
                    fontSize = 13.sp,
                    color = if (off) MaterialTheme.colorScheme.onSurfaceVariant else color,
                    textDecoration = if (off) TextDecoration.LineThrough else null,
                    modifier = Modifier.clickable {
                        hiddenMas = if (off) hiddenMas - key else hiddenMas + key
                    },
                )
            }
        }
        Spacer(Modifier.height(4.dp))
        Row(
            horizontalArrangement = Arrangement.spacedBy(14.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            val indLatest = when (indicator) {
                "KD" -> "K ${last.k?.let { fmtTech1(it) } ?: "—"}／D ${last.d?.let { fmtTech1(it) } ?: "—"}"
                "RSI" -> "RSI ${last.rsi?.let { fmtTech1(it) } ?: "—"}"
                else -> "DIF ${last.dif?.let { fmtTech(it) } ?: "—"}／DEA ${last.dea?.let { fmtTech(it) } ?: "—"}／柱 " +
                    (last.hist?.let { "${if (it >= 0) "+" else "−"}${fmtTech(kotlin.math.abs(it))}" } ?: "—")
            }
            Text(
                "$indicator：$indLatest",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (hasVolume) {
                Text(
                    volumeLabel,
                    fontSize = 13.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Spacer(Modifier.height(6.dp))
        TechChartCanvas(shown, ohlc, indicator, hiddenMas)
        Spacer(Modifier.height(4.dp))
        Row(
            horizontalArrangement = Arrangement.spacedBy(14.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            val hi = shown.maxOf { if (ohlc) it.high ?: it.close else it.close }
            val lo = shown.minOf { if (ohlc) it.low ?: it.close else it.close }
            Text(
                "區間高 ${fmtTech(hi)}／低 ${fmtTech(lo)}",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                "共 ${shown.size} 個交易日",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun TechChartCanvas(
    shown: List<TechBar>,
    ohlc: Boolean,
    indicator: String,
    hiddenMas: Set<String>,
) {
    val gridColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.35f)
    val labelColor = MaterialTheme.colorScheme.onSurfaceVariant
    val accentColor = MaterialTheme.colorScheme.primary
    val priceH = 206.dp
    val volH = if (shown.any { (it.volume ?: 0.0) > 0 }) 42.dp else 0.dp
    val indH = 88.dp
    val gap = 12.dp
    val axisH = 20.dp
    val top = 6.dp
    val totalH = top + priceH + gap + volH + (if (volH > 0.dp) gap else 0.dp) + indH + axisH
    Canvas(modifier = Modifier.fillMaxWidth().height(totalH)) {
        val pad = 6.dp.toPx()
        val priceTop = top.toPx()
        val priceHPx = priceH.toPx()
        val volTop = priceTop + priceHPx + gap.toPx()
        val volHPx = volH.toPx()
        val indTop = volTop + volHPx + (if (volHPx > 0) gap.toPx() else 0f)
        val indHPx = indH.toPx()
        val n = shown.size
        val step = (size.width - pad * 2) / n
        val bodyW = maxOf(1f, minOf(9.dp.toPx(), step * 0.62f))
        fun x(i: Int): Float = pad + step * (i + 0.5f)
        // 價格區間：K 線高低＋顯示中的均線。
        var lo = Double.POSITIVE_INFINITY
        var hi = Double.NEGATIVE_INFINITY
        var maxVol = 0.0
        var macdAbs = 0.0
        for (b in shown) {
            val l = if (ohlc) b.low ?: b.close else b.close
            val h = if (ohlc) b.high ?: b.close else b.close
            if (l < lo) lo = l
            if (h > hi) hi = h
            for ((key, _, _) in MaDefs) {
                if (hiddenMas.contains(key)) continue
                val v = when (key) {
                    "ma5" -> b.ma5
                    "ma10" -> b.ma10
                    "ma20" -> b.ma20
                    else -> b.ma60
                } ?: continue
                if (v < lo) lo = v
                if (v > hi) hi = v
            }
            if ((b.volume ?: 0.0) > maxVol) maxVol = b.volume ?: 0.0
            for (v in listOf(b.dif, b.dea, b.hist)) {
                if (v != null && kotlin.math.abs(v) > macdAbs) macdAbs = kotlin.math.abs(v)
            }
        }
        if (!lo.isFinite() || !hi.isFinite()) {
            lo = 0.0
            hi = 1.0
        }
        if (hi <= lo) hi = lo + 1
        val padV = (hi - lo) * 0.06
        val pMin = lo - padV
        val pMax = hi + padV
        if (macdAbs <= 0) macdAbs = 1e-9
        fun yPrice(v: Double): Float =
            (priceTop + (1 - (v - pMin) / (pMax - pMin)) * (priceHPx - 10.dp.toPx())).toFloat()
        fun yVol(v: Double): Float =
            (volTop + volHPx - (v / (maxVol.takeIf { it > 0 } ?: 1.0)) * (volHPx - 6.dp.toPx())).toFloat()
        fun yPct(v: Double): Float = (indTop + (1 - v / 100) * indHPx).toFloat()
        fun yMacd(v: Double): Float =
            (indTop + indHPx / 2 - (v / macdAbs) * (indHPx / 2 - 4.dp.toPx())).toFloat()
        fun linePath(pick: (TechBar) -> Double?, y: (Double) -> Float): Path {
            val path = Path()
            var started = false
            for ((i, b) in shown.withIndex()) {
                val v = pick(b)
                if (v == null) {
                    started = false
                    continue
                }
                if (started) path.lineTo(x(i), y(v)) else path.moveTo(x(i), y(v))
                started = true
            }
            return path
        }
        fun upDay(b: TechBar): Boolean =
            b.changePct?.let { it >= 0 } ?: (b.close >= (b.open ?: b.close))
        val textPaint = Paint().apply {
            color = labelColor.toArgb()
            textSize = 10.sp.toPx()
            isAntiAlias = true
        }
        // 價格格線（上 5%、中間、下 5% 三檔）＋右側標籤。
        val gridVals = listOf(
            pMax - (pMax - pMin) * 0.05,
            (pMin + pMax) / 2,
            pMin + (pMax - pMin) * 0.05,
        )
        for (v in gridVals) {
            drawLine(gridColor, Offset(pad, yPrice(v)), Offset(size.width - pad, yPrice(v)), strokeWidth = 1f)
            textPaint.textAlign = Paint.Align.RIGHT
            drawContext.canvas.nativeCanvas.drawText(
                fmtTech(v), size.width - pad, yPrice(v) - 3.dp.toPx(), textPaint)
        }
        // K 線或收盤線。
        if (ohlc) {
            shown.forEachIndexed { i, b ->
                val color = if (upDay(b)) CandleUp else CandleDown
                val o = b.open ?: b.close
                val h = b.high ?: b.close
                val l = b.low ?: b.close
                val topY = yPrice(maxOf(o, b.close))
                val bottomY = yPrice(minOf(o, b.close))
                drawLine(color, Offset(x(i), yPrice(h)), Offset(x(i), yPrice(l)), strokeWidth = 1f)
                drawRect(
                    color = color,
                    topLeft = Offset(x(i) - bodyW / 2, topY),
                    size = Size(bodyW, maxOf(1f, bottomY - topY)),
                )
            }
        } else {
            drawPath(
                linePath({ it.close }, ::yPrice),
                color = accentColor,
                style = Stroke(width = 1.6.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
            )
        }
        for ((key, _, color) in MaDefs) {
            if (hiddenMas.contains(key)) continue
            val pick: (TechBar) -> Double? = when (key) {
                "ma5" -> ({ it.ma5 })
                "ma10" -> ({ it.ma10 })
                "ma20" -> ({ it.ma20 })
                else -> ({ it.ma60 })
            }
            drawPath(
                linePath(pick, ::yPrice),
                color = color,
                style = Stroke(width = 1.1.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
            )
        }
        // 量能柱。
        if (volHPx > 0) {
            shown.forEachIndexed { i, b ->
                val v = b.volume ?: return@forEachIndexed
                val color = (if (upDay(b)) CandleUp else CandleDown).copy(alpha = 0.55f)
                drawRect(
                    color = color,
                    topLeft = Offset(x(i) - bodyW / 2, yVol(v)),
                    size = Size(bodyW, maxOf(1f, volTop + volHPx - yVol(v))),
                )
            }
            textPaint.textAlign = Paint.Align.RIGHT
            drawContext.canvas.nativeCanvas.drawText(
                fmtTechInt(maxVol), size.width - pad, volTop + 9.dp.toPx(), textPaint)
        }
        // 副圖框線。
        drawLine(gridColor, Offset(pad, indTop), Offset(size.width - pad, indTop), strokeWidth = 1f)
        when (indicator) {
            "KD" -> {
                for (g in listOf(20.0, 80.0)) {
                    drawLine(gridColor, Offset(pad, yPct(g)), Offset(size.width - pad, yPct(g)), strokeWidth = 1f)
                    textPaint.textAlign = Paint.Align.RIGHT
                    drawContext.canvas.nativeCanvas.drawText(
                        g.toInt().toString(), size.width - pad, yPct(g) - 3.dp.toPx(), textPaint)
                }
                drawPath(linePath({ it.k }, ::yPct), color = Color(0xFFE8B13C),
                    style = Stroke(width = 1.2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
                drawPath(linePath({ it.d }, ::yPct), color = Color(0xFFAB47BC),
                    style = Stroke(width = 1.2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
            }
            "RSI" -> {
                for (g in listOf(30.0, 70.0)) {
                    drawLine(gridColor, Offset(pad, yPct(g)), Offset(size.width - pad, yPct(g)), strokeWidth = 1f)
                    textPaint.textAlign = Paint.Align.RIGHT
                    drawContext.canvas.nativeCanvas.drawText(
                        g.toInt().toString(), size.width - pad, yPct(g) - 3.dp.toPx(), textPaint)
                }
                drawPath(linePath({ it.rsi }, ::yPct), color = Color(0xFF7E57C2),
                    style = Stroke(width = 1.3.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
            }
            else -> {
                drawLine(gridColor, Offset(pad, yMacd(0.0)), Offset(size.width - pad, yMacd(0.0)), strokeWidth = 1f)
                shown.forEachIndexed { i, b ->
                    val hist = b.hist ?: return@forEachIndexed
                    val color = (if (hist >= 0) CandleUp else CandleDown).copy(alpha = 0.55f)
                    val topY = minOf(yMacd(hist), yMacd(0.0))
                    drawRect(
                        color = color,
                        topLeft = Offset(x(i) - bodyW / 2, topY),
                        size = Size(bodyW, maxOf(1f, kotlin.math.abs(yMacd(hist) - yMacd(0.0)))),
                    )
                }
                drawPath(linePath({ it.dif }, ::yMacd), color = Color(0xFFE8B13C),
                    style = Stroke(width = 1.2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
                drawPath(linePath({ it.dea }, ::yMacd), color = Color(0xFF42A5F5),
                    style = Stroke(width = 1.2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
                textPaint.textAlign = Paint.Align.RIGHT
                drawContext.canvas.nativeCanvas.drawText(
                    fmtTech(macdAbs), size.width - pad, indTop + 10.dp.toPx(), textPaint)
            }
        }
        // x 軸：首／中／末日期。
        val midIdx = (n - 1) / 2
        textPaint.textAlign = Paint.Align.LEFT
        drawContext.canvas.nativeCanvas.drawText(
            shown.first().date.toString(), pad, size.height - 5.dp.toPx(), textPaint)
        if (midIdx > 0 && midIdx < n - 1) {
            textPaint.textAlign = Paint.Align.CENTER
            drawContext.canvas.nativeCanvas.drawText(
                shown[midIdx].date.toString(), x(midIdx), size.height - 5.dp.toPx(), textPaint)
        }
        textPaint.textAlign = Paint.Align.RIGHT
        drawContext.canvas.nativeCanvas.drawText(
            shown.last().date.toString(), size.width - pad, size.height - 5.dp.toPx(), textPaint)
    }
}

private fun fmtTech(v: Double) = String.format(Locale.TAIWAN, "%.2f", v)
private fun fmtTech1(v: Double) = String.format(Locale.TAIWAN, "%.1f", v)
private fun fmtTechInt(v: Double) =
    String.format(Locale.TAIWAN, "%,.0f", v)
