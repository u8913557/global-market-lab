package app.globalmarketlab.mobile

import java.text.NumberFormat
import java.time.LocalDate
import java.util.Locale
import org.json.JSONObject

/**
 * 型態與背離掃描 Android 版（a58）。
 *
 * Space＋自架版的掃描已上線（2026-12-11），本檔是同一套規則的
 * Kotlin 移植，唯一依據是 Space 實作（`server/src/engine.ts` 的
 * `scanPatterns`／`rsiSeries`／`macdSeries`、
 * `server/src/actions.ts` 的 `getPatternScan`／`updatePatternScan`、
 * `client/src/pattern-scan.tsx` 的定義文字與頁面文案、
 * `drizzle/0029_add_pattern_signals.sql` 的歷史表）。
 *
 * 三類事實訊號（只標示事實，不給買賣建議）：
 * - pattern：K 線型態——多／空吞噬、十字、錘子／上吊、雙底、
 *   頭肩頂／底、向上／向下跳空缺口。
 * - divergence：價格與 RSI(14)、價格與 MACD DIF(12,26,9) 的
 *   底／頂背離，兩個波段點相隔 10–20 個交易日。
 * - volume：量價異常——爆量（成交量 ≥ 20 日均量 2 倍）、
 *   價漲量縮、價跌量增。
 * 時效窗口（自最後一根日線往回數，交易日）：K 線型態與缺口看
 * 最近 10 個交易日、量價異常看最近 5 個交易日、雙底第二低點／
 * 頭肩頸線突破看最近 20 個交易日內、背離第二波段點看最近 12 個
 * 交易日內；同一檔同一種只列最近一次。
 *
 * 資料誠實（與 Space 相同邏輯，不補造）：
 * - 最近 60 根日線中高低價有實質區間（high > low）不到一半的
 *   系列（上櫃債券 ETF 的 Yahoo 來源 effectively 只有收盤價），
 *   只掃收盤價能判定的項目（收盤波段的雙底／頭肩、背離、量價
 *   異常），K 線型態與缺口跳過；頁面揭露哪些檔是收盤價限定。
 * - 沒有可用成交量時跳過量價異常家族。
 * - 日線不到 30 根時不標任何項目。
 *
 * 指標數列直接重用 SignalLight.kt 既有數列（RSI 14 Wilder 平滑、
 * MACD 12/26/9，與方法3同一套），不另寫第二份。
 * 日線來源是本機 signal_bars（Yahoo 1 年 OHLCV，a58 起含 volume
 * 欄；上櫃股走 a54 建立的 loadOtcViaYahoo 路徑寫入同一張表）。
 * 開頁顯示用已存日線即算（與燈號 cachedLights 同一架構，不碰
 * 網路）；抓網路寫入由每日 14:05 背景 Job（SimCheckpointJob，
 * 與台股燈號同一時段）與「更新型態與背離」按鈕共用
 * [updateDaily]；掃描結果寫入 pattern_signals 歷史，同
 * (basis_date, symbol, kind, signal_date) 不覆寫。
 */

enum class PatternCategory(val label: String) {
    PATTERN("K 線型態"),
    DIVERGENCE("背離"),
    VOLUME("量價異常"),
}

/**
 * 17 種訊號定義：label＋定義文字，與 Space pattern-scan.tsx 的
 * KIND_INFO 逐字相同（定義文字即伺服器套用的判定規則）。
 */
enum class PatternKind(
    val category: PatternCategory,
    val label: String,
    val definition: String,
) {
    BULLISH_ENGULFING(
        PatternCategory.PATTERN, "多頭吞噬",
        "前一日收黑、當日收紅，且當日陽線實體（開盤到收盤）完全包覆前日陰線實體。",
    ),
    BEARISH_ENGULFING(
        PatternCategory.PATTERN, "空頭吞噬",
        "前一日收紅、當日收黑，且當日陰線實體完全包覆前日陽線實體。",
    ),
    DOJI(
        PatternCategory.PATTERN, "十字線",
        "開盤價與收盤價幾乎相同，實體長度不超過當日高低振幅的 10%。",
    ),
    HAMMER(
        PatternCategory.PATTERN, "錘子線",
        "下影線至少為實體的 2 倍、上影線不長於實體，且此前 10 個交易日收盤走低，出現在相對低檔的長下影線。",
    ),
    HANGING_MAN(
        PatternCategory.PATTERN, "上吊線",
        "與錘子線同形（下影線至少為實體 2 倍、上影線短），但此前 10 個交易日收盤走高，出現在相對高檔。",
    ),
    DOUBLE_BOTTOM(
        PatternCategory.PATTERN, "雙底",
        "兩個相隔至少 10 個交易日的波段低點相差不超過 3%，其間反彈高點高出低點至少 5%。",
    ),
    HEAD_SHOULDERS_TOP(
        PatternCategory.PATTERN, "頭肩頂",
        "三個波段高點中間最高（頭部至少高出兩肩 2%）、左右兩肩相差不超過 5%，且其後收盤跌破兩肩之間低點連成的頸線。",
    ),
    HEAD_SHOULDERS_BOTTOM(
        PatternCategory.PATTERN, "頭肩底",
        "三個波段低點中間最低（頭部至少低於兩肩 2%）、左右兩肩相差不超過 5%，且其後收盤突破兩肩之間高點連成的頸線。",
    ),
    GAP_UP(
        PatternCategory.PATTERN, "向上跳空缺口",
        "當日最低價高於前日最高價，兩日價格區間完全不重疊，且當日未回補。",
    ),
    GAP_DOWN(
        PatternCategory.PATTERN, "向下跳空缺口",
        "當日最高價低於前日最低價，兩日價格區間完全不重疊，且當日未回補。",
    ),
    RSI_BULLISH_DIVERGENCE(
        PatternCategory.DIVERGENCE, "RSI 底背離",
        "相隔 10–20 個交易日的兩個波段低點，價格再創新低，但 RSI(14) 的低點反而墊高、未創新低。",
    ),
    RSI_BEARISH_DIVERGENCE(
        PatternCategory.DIVERGENCE, "RSI 頂背離",
        "相隔 10–20 個交易日的兩個波段高點，價格再創新高，但 RSI(14) 的高點反而降低、未創新高。",
    ),
    MACD_BULLISH_DIVERGENCE(
        PatternCategory.DIVERGENCE, "MACD 底背離",
        "相隔 10–20 個交易日的兩個波段低點，價格再創新低，但 MACD DIF 的低點反而墊高、未創新低。",
    ),
    MACD_BEARISH_DIVERGENCE(
        PatternCategory.DIVERGENCE, "MACD 頂背離",
        "相隔 10–20 個交易日的兩個波段高點，價格再創新高，但 MACD DIF 的高點反而降低、未創新高。",
    ),
    VOLUME_SURGE(
        PatternCategory.VOLUME, "爆量",
        "當日成交量達到此前 20 個交易日平均量的 2 倍以上。",
    ),
    UP_SHRINK(
        PatternCategory.VOLUME, "價漲量縮",
        "收盤價上漲，但當日成交量低於此前 20 個交易日平均量。",
    ),
    DOWN_EXPAND(
        PatternCategory.VOLUME, "價跌量增",
        "收盤價下跌，且當日成交量高於此前 20 個交易日平均量。",
    ),
}

data class PatternHit(
    val kind: PatternKind,
    val category: PatternCategory,
    /** 發生日期：該事件所屬的交易日。 */
    val date: LocalDate,
    /** 一句含判定數字的事實說明。 */
    val note: String,
    /** 判定背後的數字（存入 pattern_signals.detail 的 JSON）。 */
    val detailJson: String,
)

data class PatternScanResult(
    /** False＝該系列 effectively 只有收盤價（無逐日開高低）。 */
    val hasOhlc: Boolean,
    val hasVolume: Boolean,
    val hits: List<PatternHit>,
)

private fun patternFmtN(v: Double, digits: Int = 2): String =
    if (v.isFinite()) "%.${digits}f".format(v) else "—"

private fun patternFmtPctN(v: Double): String =
    if (v.isFinite()) "%+.1f%%".format(v) else "—"

private fun patternFmtLots(v: Double): String =
    NumberFormat.getInstance(Locale.US).format(Math.round(v / 1000))

private fun patternMd(date: LocalDate): String = "${date.monthValue}/${date.dayOfMonth}"

private fun patternDetailJson(vararg pairs: Pair<String, Any>): String {
    val root = JSONObject()
    for ((key, value) in pairs) root.put(key, value)
    return root.toString()
}

/** 波段極值索引：bar i 是左右各 `window` 根日線內的嚴格極值（可等值）。 */
private fun pivotIndices(series: List<Double>, window: Int, kind: String): List<Int> {
    val out = mutableListOf<Int>()
    val n = series.size
    for (i in window until n - window) {
        val v = series[i]
        if (!v.isFinite()) continue
        var ok = true
        for (j in i - window..i + window) {
            if (j == i) continue
            val u = series[j]
            if (!u.isFinite() || (if (kind == "low") u < v else u > v)) {
                ok = false
                break
            }
        }
        if (ok) out.add(i)
    }
    return out
}

/**
 * 型態／背離／量價掃描（Space engine.ts scanPatterns 的逐字移植）。
 * 只吃已完成交易日的日線；[bars] 須依日期排序。RSI／MACD 數列
 * 重用 SignalLight.kt（與方法3同一套）。
 */
fun scanPatterns(bars: List<Bar>): PatternScanResult {
    val n = bars.size
    val dates = bars.map { it.date }
    val open = bars.map { it.open }
    val high = bars.map { it.high ?: Double.NaN }
    val low = bars.map { it.low ?: Double.NaN }
    val close = bars.map { it.close }
    val volume = bars.map { it.volume ?: Double.NaN }

    // --- 資料能力 ------------------------------------------------------
    var rangeBars = 0
    val rangeWindow = minOf(60, n)
    for (i in n - rangeWindow until n) {
        if ((high[i]) > (low[i])) rangeBars += 1
    }
    val hasOhlc = rangeWindow > 0 && rangeBars * 2 >= rangeWindow
    var volBars = 0
    val volWindow = minOf(20, n)
    for (i in n - volWindow until n) {
        val v = volume[i]
        if (v.isFinite() && v > 0) volBars += 1
    }
    val hasVolume = volWindow > 0 && volBars * 2 >= volWindow

    val hits = LinkedHashMap<PatternKind, PatternHit>()
    fun keep(hit: PatternHit) {
        val prev = hits[hit.kind]
        if (prev == null || !hit.date.isBefore(prev.date)) hits[hit.kind] = hit
    }
    if (n < 30) return PatternScanResult(hasOhlc, hasVolume, emptyList())
    val last = n - 1

    // --- K 線型態（需要真實 OHLC）--------------------------------------
    if (hasOhlc) {
        for (i in maxOf(11, n - 10)..last) {
            val o = open[i]
            val h = high[i]
            val l = low[i]
            val c = close[i]
            val po = open[i - 1]
            val pc = close[i - 1]
            val ph = high[i - 1]
            val pl = low[i - 1]
            if (!listOf(o, h, l, c, po, pc, ph, pl).all { it.isFinite() }) continue
            val date = dates[i]
            val range = h - l
            val body = Math.abs(c - o)

            // 跳空缺口：整根日線跳出前一日區間。
            if (l > ph) {
                keep(
                    PatternHit(
                        kind = PatternKind.GAP_UP,
                        category = PatternCategory.PATTERN,
                        date = date,
                        note = "當日最低 ${patternFmtN(l)} 高於前日最高 ${patternFmtN(ph)}，" +
                            "留下 ${patternFmtPctN((l / ph - 1) * 100)} 的向上跳空缺口，當日未回補",
                        detailJson = patternDetailJson("low" to l, "prevHigh" to ph),
                    ),
                )
            } else if (h < pl) {
                keep(
                    PatternHit(
                        kind = PatternKind.GAP_DOWN,
                        category = PatternCategory.PATTERN,
                        date = date,
                        note = "當日最高 ${patternFmtN(h)} 低於前日最低 ${patternFmtN(pl)}，" +
                            "留下 ${patternFmtPctN((h / pl - 1) * 100)} 的向下跳空缺口，當日未回補",
                        detailJson = patternDetailJson("high" to h, "prevLow" to pl),
                    ),
                )
            }

            // 吞噬：當日實體完全包覆前日實體、顏色相反、至少一邊嚴格。
            if (pc < po && c > o && o <= pc && c >= po && (o < pc || c > po)) {
                keep(
                    PatternHit(
                        kind = PatternKind.BULLISH_ENGULFING,
                        category = PatternCategory.PATTERN,
                        date = date,
                        note = "當日陽線實體（開 ${patternFmtN(o)}、收 ${patternFmtN(c)}）" +
                            "完全包覆前日陰線實體（開 ${patternFmtN(po)}、收 ${patternFmtN(pc)}）",
                        detailJson = patternDetailJson(
                            "open" to o, "close" to c, "prevOpen" to po, "prevClose" to pc,
                        ),
                    ),
                )
            } else if (pc > po && c < o && o >= pc && c <= po && (o > pc || c < po)) {
                keep(
                    PatternHit(
                        kind = PatternKind.BEARISH_ENGULFING,
                        category = PatternCategory.PATTERN,
                        date = date,
                        note = "當日陰線實體（開 ${patternFmtN(o)}、收 ${patternFmtN(c)}）" +
                            "完全包覆前日陽線實體（開 ${patternFmtN(po)}、收 ${patternFmtN(pc)}）",
                        detailJson = patternDetailJson(
                            "open" to o, "close" to c, "prevOpen" to po, "prevClose" to pc,
                        ),
                    ),
                )
            }

            // 十字：實體在當日振幅 10% 以內。
            val isDoji = range > 0 && body <= range * 0.1
            if (isDoji) {
                keep(
                    PatternHit(
                        kind = PatternKind.DOJI,
                        category = PatternCategory.PATTERN,
                        date = date,
                        note = "開 ${patternFmtN(o)}、收 ${patternFmtN(c)}，" +
                            "實體僅占當日振幅 ${patternFmtN((body / range) * 100, 1)}%（≤10%），呈十字線",
                        detailJson = patternDetailJson(
                            "open" to o, "close" to c, "bodyPct" to (body / range) * 100,
                        ),
                    ),
                )
            } else if (body > 0 && range > 0) {
                // 錘子／上吊：下影線 ≥ 實體 2 倍、上影線 ≤ 實體；
                // 此前 10 個交易日的收盤走向決定同形取哪個名字。
                val lowerShadow = minOf(o, c) - l
                val upperShadow = h - maxOf(o, c)
                if (lowerShadow >= 2 * body && upperShadow <= body) {
                    val base = close[i - 11]
                    val prevClose = close[i - 1]
                    if (base.isFinite() && prevClose.isFinite() && base > 0) {
                        val drift = (prevClose / base - 1) * 100
                        val shape = "下影線 ${patternFmtN(lowerShadow)} 為實體 ${patternFmtN(body)} 的 " +
                            "${patternFmtN(lowerShadow / body, 1)} 倍，上影線 ${patternFmtN(upperShadow)} 短"
                        if (drift < 0) {
                            keep(
                                PatternHit(
                                    kind = PatternKind.HAMMER,
                                    category = PatternCategory.PATTERN,
                                    date = date,
                                    note = "$shape；此前 10 個交易日收盤由 ${patternFmtN(base)} " +
                                        "降至 ${patternFmtN(prevClose)}（${patternFmtPctN(drift)}）",
                                    detailJson = patternDetailJson(
                                        "lowerShadow" to lowerShadow, "body" to body, "drift" to drift,
                                    ),
                                ),
                            )
                        } else if (drift > 0) {
                            keep(
                                PatternHit(
                                    kind = PatternKind.HANGING_MAN,
                                    category = PatternCategory.PATTERN,
                                    date = date,
                                    note = "$shape；此前 10 個交易日收盤由 ${patternFmtN(base)} " +
                                        "升至 ${patternFmtN(prevClose)}（${patternFmtPctN(drift)}）",
                                    detailJson = patternDetailJson(
                                        "lowerShadow" to lowerShadow, "body" to body, "drift" to drift,
                                    ),
                                ),
                            )
                        }
                    }
                }
            }
        }
    }

    // --- 量價異常（需要成交量）------------------------------------------
    if (hasVolume) {
        for (i in maxOf(20, n - 5)..last) {
            var sum = 0.0
            var ok = true
            for (j in i - 20 until i) {
                val v = volume[j]
                if (!v.isFinite() || v <= 0) {
                    ok = false
                    break
                }
                sum += v
            }
            val vol = volume[i]
            val prevClose = close[i - 1]
            val c = close[i]
            if (!ok || !vol.isFinite() || vol <= 0) continue
            if (!prevClose.isFinite() || !c.isFinite() || prevClose <= 0) continue
            val avg = sum / 20
            if (avg <= 0) continue
            val date = dates[i]
            val chg = (c / prevClose - 1) * 100
            if (vol >= 2 * avg) {
                keep(
                    PatternHit(
                        kind = PatternKind.VOLUME_SURGE,
                        category = PatternCategory.VOLUME,
                        date = date,
                        note = "成交量 ${patternFmtLots(vol)} 張，為 20 日均量 ${patternFmtLots(avg)} 張的 " +
                            "${patternFmtN(vol / avg, 1)} 倍（≥2 倍）",
                        detailJson = patternDetailJson(
                            "volume" to vol, "avgVolume" to avg, "ratio" to vol / avg,
                        ),
                    ),
                )
            } else if (c > prevClose && vol < avg) {
                keep(
                    PatternHit(
                        kind = PatternKind.UP_SHRINK,
                        category = PatternCategory.VOLUME,
                        date = date,
                        note = "收盤上漲 ${patternFmtPctN(chg)}（${patternFmtN(prevClose)} → ${patternFmtN(c)}），" +
                            "成交量 ${patternFmtLots(vol)} 張，低於 20 日均量 ${patternFmtLots(avg)} 張",
                        detailJson = patternDetailJson(
                            "volume" to vol, "avgVolume" to avg, "changePct" to chg,
                        ),
                    ),
                )
            } else if (c < prevClose && vol > avg) {
                keep(
                    PatternHit(
                        kind = PatternKind.DOWN_EXPAND,
                        category = PatternCategory.VOLUME,
                        date = date,
                        note = "收盤下跌 ${patternFmtPctN(chg)}（${patternFmtN(prevClose)} → ${patternFmtN(c)}），" +
                            "成交量 ${patternFmtLots(vol)} 張，高於 20 日均量 ${patternFmtLots(avg)} 張",
                        detailJson = patternDetailJson(
                            "volume" to vol, "avgVolume" to avg, "changePct" to chg,
                        ),
                    ),
                )
            }
        }
    }

    // --- 結構型態（收盤波段即可；有真實 OHLC 時用高低波段）------------
    val lowSeries = if (hasOhlc) low else close
    val highSeries = if (hasOhlc) high else close
    val pivotLows = pivotIndices(lowSeries, 5, "low")
    val pivotHighs = pivotIndices(highSeries, 5, "high")

    // 雙底：兩個波段低點相差 ≤3%、相隔 ≥10 個交易日，其間反彈高點
    // 高出低點 ≥5%；第二低點須在最近 20 個交易日內。
    run {
        for (k in pivotLows.size - 1 downTo 1) {
            val p2 = pivotLows[k]
            val p1 = pivotLows[k - 1]
            if (p2 < last - 20) break
            if (p2 - p1 < 10) continue
            val v1 = lowSeries[p1]
            val v2 = lowSeries[p2]
            if (!v1.isFinite() || !v2.isFinite() || v1 <= 0) continue
            if (Math.abs(v2 - v1) / v1 > 0.03) continue
            var peak = Double.NEGATIVE_INFINITY
            for (j in p1..p2) peak = maxOf(peak, highSeries[j])
            if (!peak.isFinite() || peak < maxOf(v1, v2) * 1.05) continue
            val d1 = dates[p1]
            val d2 = dates[p2]
            keep(
                PatternHit(
                    kind = PatternKind.DOUBLE_BOTTOM,
                    category = PatternCategory.PATTERN,
                    date = d2,
                    note = "${patternMd(d1)} 低點 ${patternFmtN(v1)} 與 ${patternMd(d2)} 低點 ${patternFmtN(v2)} " +
                        "相差 ${patternFmtN((Math.abs(v2 - v1) / v1) * 100, 1)}%（≤3%），" +
                        "其間最高反彈至 ${patternFmtN(peak)}（高出低點 ${patternFmtPctN((peak / maxOf(v1, v2) - 1) * 100)}）",
                    detailJson = patternDetailJson(
                        "low1" to v1, "low2" to v2, "peak" to peak, "date1" to d1.toString(),
                    ),
                ),
            )
            break
        }
    }

    // 頭肩頂／底：三個連續波段，中間最極端（≥2%）、兩肩相差 ≤5%；
    // 只有收盤價穿越頸線（兩肩之間反向波段的極值）後才成立，且突破
    // 須在最近 20 個交易日內。
    val hsLookback = maxOf(0, n - 130)
    run {
        for (k in pivotHighs.size - 1 downTo 2) {
            val h1 = pivotHighs[k - 2]
            val h2 = pivotHighs[k - 1]
            val h3 = pivotHighs[k]
            if (h1 < hsLookback) break
            val v1 = highSeries[h1]
            val v2 = highSeries[h2]
            val v3 = highSeries[h3]
            if (!listOf(v1, v2, v3).all { it.isFinite() } || v2 <= 0) continue
            if (!(v2 > v1 && v2 > v3)) continue
            if (v2 < maxOf(v1, v3) * 1.02) continue
            if (Math.abs(v1 - v3) / v2 > 0.05) continue
            var neck = Double.POSITIVE_INFINITY
            for (j in h1..h2) neck = minOf(neck, lowSeries[j])
            for (j in h2..h3) neck = minOf(neck, lowSeries[j])
            if (!neck.isFinite()) continue
            var done = -1
            for (j in h3 + 1..minOf(last, h3 + 20)) {
                if (close[j] < neck) {
                    done = j
                    break
                }
            }
            if (done < 0 || done < last - 20) continue
            val dc = dates[done]
            keep(
                PatternHit(
                    kind = PatternKind.HEAD_SHOULDERS_TOP,
                    category = PatternCategory.PATTERN,
                    date = dc,
                    note = "左肩 ${patternFmtN(v1)}（${patternMd(dates[h1])}）、頭部 ${patternFmtN(v2)}（${patternMd(dates[h2])}）、" +
                        "右肩 ${patternFmtN(v3)}（${patternMd(dates[h3])}），${patternMd(dc)} 收盤 ${patternFmtN(close[done])} 跌破頸線 ${patternFmtN(neck)}",
                    detailJson = patternDetailJson(
                        "shoulder1" to v1, "head" to v2, "shoulder2" to v3, "neckline" to neck,
                    ),
                ),
            )
            break
        }
    }
    run {
        for (k in pivotLows.size - 1 downTo 2) {
            val b1 = pivotLows[k - 2]
            val b2 = pivotLows[k - 1]
            val b3 = pivotLows[k]
            if (b1 < hsLookback) break
            val v1 = lowSeries[b1]
            val v2 = lowSeries[b2]
            val v3 = lowSeries[b3]
            if (!listOf(v1, v2, v3).all { it.isFinite() } || v2 <= 0) continue
            if (!(v2 < v1 && v2 < v3)) continue
            if (v2 > minOf(v1, v3) * 0.98) continue
            if (Math.abs(v1 - v3) / v2 > 0.05) continue
            var neck = Double.NEGATIVE_INFINITY
            for (j in b1..b2) neck = maxOf(neck, highSeries[j])
            for (j in b2..b3) neck = maxOf(neck, highSeries[j])
            if (!neck.isFinite()) continue
            var done = -1
            for (j in b3 + 1..minOf(last, b3 + 20)) {
                if (close[j] > neck) {
                    done = j
                    break
                }
            }
            if (done < 0 || done < last - 20) continue
            val dc = dates[done]
            keep(
                PatternHit(
                    kind = PatternKind.HEAD_SHOULDERS_BOTTOM,
                    category = PatternCategory.PATTERN,
                    date = dc,
                    note = "左肩 ${patternFmtN(v1)}（${patternMd(dates[b1])}）、頭部 ${patternFmtN(v2)}（${patternMd(dates[b2])}）、" +
                        "右肩 ${patternFmtN(v3)}（${patternMd(dates[b3])}），${patternMd(dc)} 收盤 ${patternFmtN(close[done])} 突破頸線 ${patternFmtN(neck)}",
                    detailJson = patternDetailJson(
                        "shoulder1" to v1, "head" to v2, "shoulder2" to v3, "neckline" to neck,
                    ),
                ),
            )
            break
        }
    }

    // --- 背離（兩波段點的收盤價＋指標值）-------------------------------
    val rsi = rsiSeries(close, 14)
    val macd = macdSeries(close, 12, 26, 9)
    fun checkDivergence(pivots: List<Int>, priceSeries: List<Double>, side: String) {
        for (k in pivots.size - 1 downTo 1) {
            val p2 = pivots[k]
            val p1 = pivots[k - 1]
            if (p2 < last - 12) break
            val gapSessions = p2 - p1
            if (gapSessions < 10 || gapSessions > 20) continue
            val pv1 = priceSeries[p1]
            val pv2 = priceSeries[p2]
            if (!pv1.isFinite() || !pv2.isFinite()) continue
            val priceExtreme = if (side == "low") pv2 < pv1 else pv2 > pv1
            if (!priceExtreme) continue
            val d1 = dates[p1]
            val d2 = dates[p2]
            val r1 = rsi[p1]
            val r2 = rsi[p2]
            if (r1.isFinite() && r2.isFinite()) {
                val indExtreme = if (side == "low") r2 > r1 else r2 < r1
                if (indExtreme) {
                    keep(
                        PatternHit(
                            kind = if (side == "low") PatternKind.RSI_BULLISH_DIVERGENCE
                            else PatternKind.RSI_BEARISH_DIVERGENCE,
                            category = PatternCategory.DIVERGENCE,
                            date = d2,
                            note = if (side == "low") {
                                "價格低點由 ${patternFmtN(pv1)}（${patternMd(d1)}）降至 ${patternFmtN(pv2)}（${patternMd(d2)}）" +
                                    "再創新低，RSI(14) 卻由 ${patternFmtN(r1, 1)} 升至 ${patternFmtN(r2, 1)}，未跟著創新低"
                            } else {
                                "價格高點由 ${patternFmtN(pv1)}（${patternMd(d1)}）升至 ${patternFmtN(pv2)}（${patternMd(d2)}）" +
                                    "再創新高，RSI(14) 卻由 ${patternFmtN(r1, 1)} 降至 ${patternFmtN(r2, 1)}，未跟著創新高"
                            },
                            detailJson = patternDetailJson(
                                "price1" to pv1, "price2" to pv2, "rsi1" to r1, "rsi2" to r2,
                                "date1" to d1.toString(),
                            ),
                        ),
                    )
                }
            }
            val m1 = macd.dif[p1]
            val m2 = macd.dif[p2]
            if (m1.isFinite() && m2.isFinite()) {
                val indExtreme = if (side == "low") m2 > m1 else m2 < m1
                if (indExtreme) {
                    keep(
                        PatternHit(
                            kind = if (side == "low") PatternKind.MACD_BULLISH_DIVERGENCE
                            else PatternKind.MACD_BEARISH_DIVERGENCE,
                            category = PatternCategory.DIVERGENCE,
                            date = d2,
                            note = if (side == "low") {
                                "價格低點由 ${patternFmtN(pv1)}（${patternMd(d1)}）降至 ${patternFmtN(pv2)}（${patternMd(d2)}）" +
                                    "再創新低，MACD DIF 卻由 ${patternFmtN(m1)} 升至 ${patternFmtN(m2)}，未跟著創新低"
                            } else {
                                "價格高點由 ${patternFmtN(pv1)}（${patternMd(d1)}）升至 ${patternFmtN(pv2)}（${patternMd(d2)}）" +
                                    "再創新高，MACD DIF 卻由 ${patternFmtN(m1)} 降至 ${patternFmtN(m2)}，未跟著創新高"
                            },
                            detailJson = patternDetailJson(
                                "price1" to pv1, "price2" to pv2, "dif1" to m1, "dif2" to m2,
                                "date1" to d1.toString(),
                            ),
                        ),
                    )
                }
            }
            // 每邊只評估最近一組符合間距與價格極值的波段對；更舊的
            // 波段對是歷史，不是本次掃描的新命中。
            break
        }
    }
    checkDivergence(pivotLows, lowSeries, "low")
    checkDivergence(pivotHighs, highSeries, "high")

    return PatternScanResult(
        hasOhlc = hasOhlc,
        hasVolume = hasVolume,
        hits = hits.values.sortedByDescending { it.date },
    )
}

// ---------------------------------------------------------------------------
// 掃描結果組裝、快取與歷史寫入（Space getPatternScan／
// updatePatternScan 的 Android 等價物）
// ---------------------------------------------------------------------------

data class PatternSignal(
    val symbol: String,
    val name: String,
    val category: PatternCategory,
    val kind: PatternKind,
    /** 發生日期。 */
    val date: LocalDate,
    val note: String,
)

data class PatternScope(
    val symbol: String,
    val name: String,
    /** 該檔自己的基準交易日（最新已完成日線）；資料不足時為 null。 */
    val basisDate: LocalDate?,
    /** False＝該檔日線 effectively 只有收盤價，只掃收盤價能判定的項目。 */
    val ohlc: Boolean,
    val volume: Boolean,
)

data class PatternScanData(
    /** 32 檔中最新的基準日。 */
    val asOf: LocalDate?,
    val signals: List<PatternSignal>,
    val scopes: List<PatternScope>,
)

private data class PatternStockScan(
    val symbol: String,
    val name: String,
    val stale: Boolean,
    val basisDate: LocalDate?,
    val result: PatternScanResult?,
)

object PatternScan {
    const val CACHE_MS = 10L * 60 * 1000

    private var cache: Pair<Long, PatternScanData>? = null

    fun invalidate() {
        synchronized(this) { cache = null }
    }

    /** 用本機已存的日線（signal_bars）掃一整個台股池，不碰網路。 */
    private fun computeFromStoredBars(store: MarketStore): List<PatternStockScan> {
        return SignalLights.pool(store, SignalLights.MARKET_TW).map { (symbol, name) ->
            val bars = store.signalBars(symbol)
            val (usable, stale) = SignalLights.completedBars(bars, SignalLights.MARKET_TW)
            if (stale || usable.isEmpty()) {
                PatternStockScan(symbol, name, true, usable.lastOrNull()?.date, null)
            } else {
                PatternStockScan(symbol, name, false, usable.last().date, scanPatterns(usable))
            }
        }
    }

    /** 10 分鐘記憶體快取（與 Space INTL_CACHE_MS、燈號快取相同）；開頁顯示用。 */
    fun cachedScan(store: MarketStore): PatternScanData {
        synchronized(this) {
            val hit = cache
            if (hit != null && System.currentTimeMillis() - hit.first < CACHE_MS) return hit.second
        }
        val value = buildScan(store)
        synchronized(this) { cache = System.currentTimeMillis() to value }
        return value
    }

    /**
     * 由已存日線組裝一次掃描（Space buildPatternScan）：基準日、訊號
     * （發生日倒序、代號、種類排序）與每檔的資料範圍；讀取路徑順手把
     * 當次基準日的命中寫入 pattern_signals 歷史（同鍵已存在就不寫，
     * 寫入失敗不影響顯示——14:05 背景 Job 才是正式寫入者）。
     */
    fun buildScan(store: MarketStore): PatternScanData {
        val computed = computeFromStoredBars(store)
        val signals = mutableListOf<PatternSignal>()
        val scopes = mutableListOf<PatternScope>()
        var asOf: LocalDate? = null
        for (entry in computed) {
            scopes.add(
                PatternScope(
                    symbol = entry.symbol,
                    name = entry.name,
                    basisDate = if (entry.stale) null else entry.basisDate,
                    ohlc = entry.result?.hasOhlc ?: false,
                    volume = entry.result?.hasVolume ?: false,
                ),
            )
            if (entry.stale || entry.result == null || entry.basisDate == null) continue
            if (asOf == null || entry.basisDate > asOf) asOf = entry.basisDate
            for (hit in entry.result.hits) {
                signals.add(
                    PatternSignal(entry.symbol, entry.name, hit.category, hit.kind, hit.date, hit.note),
                )
                runCatching { store.putPatternSignalIfMissing(entry.basisDate, entry.symbol, hit) }
            }
        }
        signals.sortWith(
            compareByDescending<PatternSignal> { it.date }
                .thenBy { it.symbol }
                .thenBy { it.kind.name },
        )
        return PatternScanData(asOf, signals, scopes)
    }

    /**
     * 抓 Yahoo 日線、寫入 signal_bars、掃描、寫入 pattern_signals
     * 歷史（同日不覆寫）。回傳寫入的歷史筆數。背景 Job（14:05）與
     * 「更新型態與背離」按鈕共用；失敗的檔只影響該檔，不中斷其他檔。
     */
    fun updateDaily(store: MarketStore): Int {
        var inserted = 0
        for ((symbol, _) in SignalLights.pool(store, SignalLights.MARKET_TW)) {
            runCatching {
                val bars = SignalLights.fetchYearBars(symbol, SignalLights.MARKET_TW)
                if (bars.isNotEmpty()) store.putSignalBars(symbol, bars)
                val (usable, stale) = SignalLights.completedBars(bars, SignalLights.MARKET_TW)
                if (stale || usable.isEmpty()) return@runCatching
                val basisDate = usable.last().date
                val result = scanPatterns(usable)
                for (hit in result.hits) {
                    if (store.putPatternSignalIfMissing(basisDate, symbol, hit)) inserted++
                }
            }
        }
        invalidate()
        return inserted
    }

    /** 開頁「更新型態與背離」按鈕：台股池跑一次，回傳一句狀態訊息。 */
    fun refresh(store: MarketStore): String {
        val inserted = runCatching { updateDaily(store) }
            .getOrElse { return "型態與背離更新失敗，請稍後再試。" }
        return "型態與背離已更新：寫入 $inserted 筆歷史（同日不重複寫入）。"
    }
}
