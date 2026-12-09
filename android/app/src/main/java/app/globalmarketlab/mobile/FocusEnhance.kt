package app.globalmarketlab.mobile

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Typeface
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import java.time.LocalDate
import java.util.Locale
import kotlin.math.sqrt

/** 專注頁強化：方法六下週預測、近 60 日走勢折線圖、技術指標（KD／RSI／MACD／MA／布林帶）。
 *
 *  設計：純函式＋View 組裝，不碰 MainActivity 的 private helper；顏色由呼叫端
 *  （MainActivity.focus() 內）傳入 [Colors]。資料全部來自本機日線
 *  （[MarketStore.stockBars]，只有收盤價，無開高低與成交量），所以走勢只畫收盤線，
 *  KD 以收盤區間近似（與 Space 版 focus.tsx 相同做法）。
 *
 *  指標與投票規則對照 Space 版 focus.tsx／方法三：KD 以 K−D 判方向、RSI ≥55 偏漲／
 *  ≤45 偏跌、MACD 以柱狀正負、均線以 MA5−MA20、布林通道以收盤−MA20；布林帶為
 *  20 日、2σ、母體標準差（與 SimAccounts.bollingerLast 相同算法）。
 *
 *  目標價不在此檔：Space 版目標價是使用者自行輸入、存於伺服器的研究紀錄
 *  （setFocusTarget → focus_targets），不是法人目標價；Android 本機沒有這個欄位
 *  與同步，無法呈現也不編造數字，故跳過。 */
object FocusEnhance {

    /** MainActivity 的配色（由 focus() 內傳入，數值見 MainActivity 頂部欄位）。 */
    data class Colors(val text: Int, val muted: Int, val up: Int, val down: Int, val accent: Int)

    data class IndicatorRow(val name: String, val value: String, val signal: MarketCall)

    data class Indicators(
        val asOf: LocalDate,
        val k: Double, val d: Double, val rsi: Double, val histogram: Double,
        val ma5: Double, val ma20: Double, val ma60: Double?,
        val bbUpper: Double, val bbLower: Double,
        val closeVsMa20Pct: Double,
        val rows: List<IndicatorRow>,
    )

    data class Prepared(val bars: List<Bar>, val weekly: WeeklySummary?, val indicators: Indicators?)

    /** 讀本機日線並算好三組內容；呼叫端再視結果決定要顯示哪些卡片。 */
    fun prepare(store: MarketStore, code: String): Prepared {
        val bars = store.stockBars(code)
        val weekly = if (bars.size >= 130) WeeklyExpectation.summarize(bars) else null
        return Prepared(bars, weekly, computeIndicators(bars))
    }

    // ------------------------------------------------------------------ 方法六

    /** 下週預測卡片內容；日線不足 130 筆或期望值算不出來時回傳 null。 */
    fun weeklyView(ctx: Context, prepared: Prepared, colors: Colors): View? {
        val weekly = prepared.weekly ?: return null
        val column = vertical(ctx)
        column.addView(text(ctx,
            "基準收盤 ${weekly.asOf}・目標週五 ${weekly.targetFriday}・持平帶 ±${fmt1(WeeklyExpectation.FLAT_BAND)}%",
            13, colors.muted))
        for (score in weekly.scores) {
            val expected = score.expectedPct ?: continue
            val call = WeeklyExpectation.call(expected)
            val color = when (call) {
                MarketCall.UP -> colors.up
                MarketCall.DOWN -> colors.down
                MarketCall.FLAT -> colors.text
            }
            column.addView(text(ctx, "${score.sessions} 日窗口", 14, colors.muted)
                .apply { setPadding(0, dp(ctx, 10), 0, 0) })
            column.addView(text(ctx, "${call.label} ${signedPct(expected)}", 20, color, bold = true))
            val hit = score.correctRate?.let { "三向命中 ${fmt1(it)}%" } ?: "三向命中 —"
            val dir = score.directionRate?.let { "方向命中 ${fmt1(it)}%" } ?: "方向命中 —"
            column.addView(text(ctx,
                "$hit・$dir・${score.weeksTested} 週回測・期望值取最近 ${score.observations} 筆週變動",
                13, colors.muted))
        }
        return column
    }

    // ------------------------------------------------------------------ 走勢

    /** 近 60 個交易日收盤價折線圖（收盤線＋MA5／MA20）與區間說明；日線不足 2 筆回傳 null。 */
    fun historyView(ctx: Context, prepared: Prepared, colors: Colors): View? {
        val bars = prepared.bars.takeLast(60)
        if (bars.size < 2) return null
        val column = vertical(ctx)
        column.addView(CloseLineView(ctx, bars, colors))
        val closes = bars.map { it.close }
        val first = bars.first()
        val last = bars.last()
        column.addView(text(ctx,
            "${first.date} 至 ${last.date}・區間高 ${fmt2(closes.maxOrNull() ?: last.close)}／低 ${fmt2(closes.minOrNull() ?: last.close)}・最新收盤 ${fmt2(last.close)}",
            13, colors.muted))
        column.addView(text(ctx, "橘線 MA5・藍線 MA20・僅收盤價日線，無開高低與成交量", 12, colors.muted))
        return column
    }

    /** 收盤價＋MA5／MA20 的簡單折線圖。 */
    private class CloseLineView(ctx: Context, private val bars: List<Bar>, private val colors: Colors) : View(ctx) {
        private val density = resources.displayMetrics.density
        private fun dp(v: Int) = (v * density + .5f).toInt()
        private val closes = bars.map { it.close }
        private val ma5 = movingAverage(closes, 5)
        private val ma20 = movingAverage(closes, 20)

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            setMeasuredDimension(View.MeasureSpec.getSize(widthMeasureSpec), dp(190))
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val w = width.toFloat()
            val h = height.toFloat()
            val padL = dp(8)
            val padR = dp(54)
            val padT = dp(10)
            val padB = dp(22)
            var lo = closes.minOrNull() ?: return
            var hi = closes.maxOrNull() ?: return
            for ((_, v) in ma5 + ma20) {
                if (v < lo) lo = v
                if (v > hi) hi = v
            }
            if (hi <= lo) hi = lo + 1
            val pad = (hi - lo) * 0.06
            lo -= pad
            hi += pad
            val span = (closes.size - 1).coerceAtLeast(1)
            fun x(i: Int): Float = padL + (w - padL - padR) * i / span
            fun y(v: Double): Float = (padT + (1 - (v - lo) / (hi - lo)) * (h - padT - padB)).toFloat()

            val gridPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = colors.muted
                alpha = 70
                strokeWidth = 1f
            }
            val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = colors.muted
                textSize = dp(10).toFloat()
                textAlign = Paint.Align.RIGHT
            }
            val datePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = colors.muted
                textSize = dp(10).toFloat()
            }
            for (v in listOf(hi, (lo + hi) / 2, lo)) {
                canvas.drawLine(padL.toFloat(), y(v), w - padR, y(v), gridPaint)
                canvas.drawText(fmt2(v), w - dp(4), y(v) - dp(2), labelPaint)
            }
            drawSeries(canvas, closes.mapIndexed { i, v -> i to v }, colors.accent, 2f, ::x, ::y)
            drawSeries(canvas, ma5, Color.rgb(232, 177, 60), 1.2f, ::x, ::y)
            drawSeries(canvas, ma20, Color.rgb(21, 101, 192), 1.2f, ::x, ::y)
            datePaint.textAlign = Paint.Align.LEFT
            canvas.drawText(bars.first().date.toString(), padL.toFloat(), h - dp(6), datePaint)
            datePaint.textAlign = Paint.Align.RIGHT
            canvas.drawText(bars.last().date.toString(), w - padR, h - dp(6), datePaint)
        }

        private fun drawSeries(canvas: Canvas, points: List<Pair<Int, Double>>, color: Int,
            stroke: Float, x: (Int) -> Float, y: (Double) -> Float) {
            if (points.size < 2) return
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                this.color = color
                strokeWidth = stroke * density
                style = Paint.Style.STROKE
            }
            val path = Path()
            points.forEachIndexed { index, (i, v) ->
                if (index == 0) path.moveTo(x(i), y(v)) else path.lineTo(x(i), y(v))
            }
            canvas.drawPath(path, paint)
        }
    }

    private fun movingAverage(values: List<Double>, period: Int): List<Pair<Int, Double>> {
        if (values.size < period) return emptyList()
        return (period - 1 until values.size).map { i ->
            i to values.subList(i - period + 1, i + 1).average()
        }
    }

    // ------------------------------------------------------------------ 技術指標

    /** 技術指標卡片內容；日線不足 34 筆（ForecastEngine.indicators 的門檻）回傳 null。 */
    fun indicatorsView(ctx: Context, prepared: Prepared, colors: Colors): View? {
        val ind = prepared.indicators ?: return null
        val column = vertical(ctx)
        column.addView(text(ctx, "最新數值（${ind.asOf} 收盤）・與方法三相同的指標與投票規則", 13, colors.muted))
        for (row in ind.rows) {
            val color = when (row.signal) {
                MarketCall.UP -> colors.up
                MarketCall.DOWN -> colors.down
                MarketCall.FLAT -> colors.text
            }
            val line = LinearLayout(ctx).apply {
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(ctx, 5), 0, dp(ctx, 5))
            }
            line.addView(text(ctx, row.name, 15, colors.text, bold = true),
                LinearLayout.LayoutParams(0, -2, 1f))
            line.addView(text(ctx, row.value, 14, colors.text))
            line.addView(text(ctx, row.signal.label, 15, color, bold = true)
                .apply { setPadding(dp(ctx, 12), 0, 0, 0) })
            column.addView(line)
        }
        column.addView(kvRow(ctx, "MA60", ind.ma60?.let(::fmt2) ?: "—", colors))
        column.addView(kvRow(ctx, "布林上軌", fmt2(ind.bbUpper), colors))
        column.addView(kvRow(ctx, "布林中軌（MA20）", fmt2(ind.ma20), colors))
        column.addView(kvRow(ctx, "布林下軌", fmt2(ind.bbLower), colors))
        column.addView(kvRow(ctx, "股價 vs MA20", signedPct(ind.closeVsMa20Pct), colors))
        val up = ind.rows.count { it.signal == MarketCall.UP }
        val down = ind.rows.count { it.signal == MarketCall.DOWN }
        val flat = ind.rows.size - up - down
        column.addView(text(ctx, "五指標投票：偏漲 $up 票・偏跌 $down 票・中性 $flat 票", 14, colors.text, bold = true)
            .apply { setPadding(0, dp(ctx, 8), 0, 0) })
        return column
    }

    private fun computeIndicators(bars: List<Bar>): Indicators? {
        if (bars.size < 34) return null
        val closes = bars.map { it.close }
        val base = ForecastEngine.indicators(closes) ?: return null
        val bb = bollinger(closes, 20, 2.0) ?: return null
        val last = closes.last()
        val rows = listOf(
            IndicatorRow("KD", "K ${fmt2(base.k)}／D ${fmt2(base.d)}", signCall(base.k - base.d)),
            IndicatorRow("RSI", fmt2(base.rsi), when {
                base.rsi >= 55 -> MarketCall.UP
                base.rsi <= 45 -> MarketCall.DOWN
                else -> MarketCall.FLAT
            }),
            IndicatorRow("MACD 柱", signed3(base.histogram), signCall(base.histogram)),
            IndicatorRow("均線", "MA5 ${fmt2(base.ma5)}／MA20 ${fmt2(base.ma20)}", signCall(base.ma5 - base.ma20)),
            IndicatorRow("布林通道", "收盤 ${fmt2(last)}／中軌 ${fmt2(base.ma20)}", signCall(last - base.ma20)),
        )
        return Indicators(
            asOf = bars.last().date,
            k = base.k, d = base.d, rsi = base.rsi, histogram = base.histogram,
            ma5 = base.ma5, ma20 = base.ma20,
            ma60 = closes.takeIf { it.size >= 60 }?.takeLast(60)?.average(),
            bbUpper = bb.upper, bbLower = bb.lower,
            closeVsMa20Pct = (last / base.ma20 - 1) * 100,
            rows = rows,
        )
    }

    /** 布林帶：20 日均線 ±2σ，母體標準差（變異數除以 period，與 SimAccounts.bollingerLast 相同）。 */
    private data class Band(val mid: Double, val upper: Double, val lower: Double)

    private fun bollinger(values: List<Double>, period: Int, mult: Double): Band? {
        if (values.size < period) return null
        val window = values.takeLast(period)
        val mid = window.average()
        val variance = window.sumOf { (it - mid) * (it - mid) } / period
        val sd = sqrt(variance)
        return Band(mid, mid + mult * sd, mid - mult * sd)
    }

    private fun signCall(value: Double) = when {
        value > 0 -> MarketCall.UP
        value < 0 -> MarketCall.DOWN
        else -> MarketCall.FLAT
    }

    // ------------------------------------------------------------------ 小工具

    private fun vertical(ctx: Context) = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }

    private fun dp(ctx: Context, v: Int) = (v * ctx.resources.displayMetrics.density + .5f).toInt()

    private fun text(ctx: Context, value: String, size: Int, color: Int, bold: Boolean = false) =
        TextView(ctx).apply {
            text = value
            textSize = size.toFloat()
            setTextColor(color)
            if (bold) setTypeface(typeface, Typeface.BOLD)
        }

    private fun kvRow(ctx: Context, name: String, value: String, colors: Colors): View {
        val line = LinearLayout(ctx).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(ctx, 5), 0, dp(ctx, 5))
        }
        line.addView(text(ctx, name, 15, colors.muted), LinearLayout.LayoutParams(0, -2, 1f))
        line.addView(text(ctx, value, 15, colors.text, bold = true))
        return line
    }

    private fun fmt1(v: Double) = String.format(Locale.TAIWAN, "%.1f", v)
    private fun fmt2(v: Double) = String.format(Locale.TAIWAN, "%.2f", v)
    private fun signedPct(v: Double) = String.format(Locale.TAIWAN, "%+.2f%%", v)
    private fun signed3(v: Double) = String.format(Locale.TAIWAN, "%+.3f", v)
}
