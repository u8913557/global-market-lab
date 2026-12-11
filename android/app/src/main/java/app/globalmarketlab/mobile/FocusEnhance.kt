package app.globalmarketlab.mobile

import java.time.LocalDate
import java.util.Locale
import kotlin.math.sqrt

/** 專注頁強化：方法六下週預測、近 60 日走勢、技術指標（KD／RSI／MACD／MA／布林帶）。
 *
 *  設計：純資料函式，不碰 MainActivity 的 private helper。a48 刪掉舊版
 *  View 組裝（weeklyView／historyView／CloseLineView／indicatorsView
 *  與 [Colors]）：走勢圖改由共用的 Compose [TrendChart] 繪製，卡片由
 *  PageFocus 以 Compose 直接排版。a56 起專注頁走勢改用 [TechChart]
 *  （K 線技術圖），TrendChart 只剩持股頁總市值走勢卡使用。資料全部來自本機日線
 *  （[MarketStore.stockBars]，只有收盤價，無開高低與成交量），所以走勢只畫收盤線，
 *  KD 以收盤區間近似（與 Space 版 focus.tsx 相同做法）。
 *
 *  指標與投票規則對照 Space 版 focus.tsx／方法三：KD 以 K−D 判方向、RSI ≥55 偏漲／
 *  ≤45 偏跌、MACD 以柱狀正負、均線以 MA5−MA20、布林通道以收盤−MA20；布林帶為
 *  20 日、2σ、母體標準差（與 SimAccounts.bollingerLast 相同算法）。
 *  a57 起 Indicators 增加 bbCross（方法 8 布林交叉狀態）與 pctB，
 *  對照 Space getFocusDetail 的 indicators.bbCross：以前一日／當日
 *  兩組布林帶判定（下穿下軌買進、上穿上軌賣出），布林帶取
 *  SignalLight.kt 的 bbandsSeries，與 Space 指標工廠同一套。
 *
 *  目標價不在此檔：Space 版目標價是使用者自行輸入、存於伺服器的研究紀錄
 *  （setFocusTarget → focus_targets），不是法人目標價；Android 本機沒有這個欄位
 *  與同步，無法呈現也不編造數字，故跳過。 */
object FocusEnhance {

    data class IndicatorRow(val name: String, val value: String, val signal: MarketCall)

    data class Indicators(
        val asOf: LocalDate,
        val k: Double, val d: Double, val rsi: Double, val histogram: Double,
        val ma5: Double, val ma20: Double, val ma60: Double?,
        val bbUpper: Double, val bbLower: Double,
        val pctB: Double,
        /** 方法 8 布林交叉狀態（Space indicators.bbCross 同值）：
         *  "down" = 下穿下軌（超賣偏漲）、"up" = 上穿上軌（超買偏跌）、
         *  "none" = 未穿越軌道、無訊號。20 日／2σ，與 bbands 模擬帳戶同規則。 */
        val bbCross: String,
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

    private fun computeIndicators(bars: List<Bar>): Indicators? {
        if (bars.size < 34) return null
        val closes = bars.map { it.close }
        val base = ForecastEngine.indicators(closes) ?: return null
        val bb = bollinger(closes, 20, 2.0) ?: return null
        val (bbCross, pctB) = bollingerCross(closes)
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
            pctB = pctB, bbCross = bbCross,
            closeVsMa20Pct = (last / base.ma20 - 1) * 100,
            rows = rows,
        )
    }

    /** 布林帶：20 日均線 ±2σ，母體標準差（變異數除以 period，與 SimAccounts.bollingerLast 相同）。 */
    private data class Band(val mid: Double, val upper: Double, val lower: Double)

    /**
     * 方法 8 布林交叉狀態（a57，對照 Space getFocusDetail 的 bbCross）。
     * 取最新一根有效指標日 i，前收 closes[i-1] 與前一日布林帶（pUp／pLo）、
     * 當日布林帶（cUp／cLo）比較：前收在前下軌之上、當收跌破當日下軌 →
     * "down"（下穿下軌・超賣偏漲）；前收在前上軌之下、當收突破當日上軌 →
     * "up"（上穿上軌・超買偏跌）；其餘 "none"。布林帶取 SignalLight.kt
     * 的 bbandsSeries（20 日／2σ、母體標準差），與 Space 指標工廠同一套
     * 算法；由最新一根往回找第一組上下軌皆有效的日，與 Space 由最新一根
     * 往回找第一組有效 IndicatorSet 相同。回傳值同時帶 %B（供專注頁顯示）。
     */
    private fun bollingerCross(closes: List<Double>): Pair<String, Double> {
        val series = bbandsSeries(closes, 20, 2.0)
        for (i in closes.size - 1 downTo 1) {
            val cUp = series.upper[i]; val cLo = series.lower[i]
            val pUp = series.upper[i - 1]; val pLo = series.lower[i - 1]
            if (!cUp.isFinite() || !cLo.isFinite() || !pUp.isFinite() || !pLo.isFinite()) continue
            val prevClose = closes[i - 1]; val close = closes[i]
            val cross = when {
                prevClose >= pLo && close < cLo -> "down"
                prevClose <= pUp && close > cUp -> "up"
                else -> "none"
            }
            return cross to series.pctB[i]
        }
        return "none" to 0.5
    }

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

    private fun fmt2(v: Double) = String.format(Locale.TAIWAN, "%.2f", v)
    private fun signed3(v: Double) = String.format(Locale.TAIWAN, "%+.3f", v)
}
