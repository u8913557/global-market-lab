package app.globalmarketlab.mobile


/**
 * 訊號燈歷史回放驗證（Phase 1b 美股／Phase 3 台股，a42）。
*
 * Space `server/src/actions.ts` 的 `computeSignalReplay`（`runSignalLightReplay`／
 * `runTwSignalLightReplay`）的 Kotlin 移植，計分照研究報告 §3.4、
 * 四條準則照使用者 2026-12-10 確認的版本：
 * 一、樣本夠：買進、避開、抄底觀察每種至少 10 次；
 * 二、命中率贏過亂猜：買進＋避開合計 5 日與 20 日皆 > 50%，且 20 日 ≥ 55%；
 * 三、Walk-forward 樣本外沒崩：後段合計 20 日命中率不比前段低超過 10 個
 * 百分點，且仍 > 50%；
 * 四、燈號不太吵：買進燈號平均持續 ≥ 3 個交易日，且抄底觀察反彈命中率 > 50%。
*
 * 唯讀：只讀 Yahoo 日線、只算不寫；門檻絕不改動——變體門檻（%b 上限／RSI
 * 上限 12 組）只用來在選參段挑一個對照組，勝出也只寫成「提案」文字，
 * 不寫回 [SignalLightThresholds]、不建模擬帳戶。
*
 * 已知結論（Space 回放，2026-12-10）：美股合計 20 日 41.5%、台股 51.3%，
 * 皆未達 55%，四條準則未全過，故不進模擬帳戶。本版回放只是把同一套
 * 驗證搬到 Android 上重算一次，結論不預設——以實機跑出的數字為準。
*/

data class ReplayBucket(
val scored: Int,
val right: Int,
val wrong: Int,
val flat: Int,
) {
    val hitRate: Double?
    get() {
        val decided = right + wrong
        return if (decided > 0) Math.round(right * 1000.0 / decided) / 10.0 else null
    }
}

data class ReplayBuyBucket(
val scored: Int,
val right: Int,
val wrong: Int,
val flat: Int,
val avgRet: Double?,
) {
    val hitRate: Double?
    get() {
        val decided = right + wrong
        return if (decided > 0) Math.round(right * 1000.0 / decided) / 10.0 else null
    }
}

private data class MutableBucket(var scored: Int = 0, var right: Int = 0, var wrong: Int = 0, var flat: Int = 0) {
    fun toBucket() = ReplayBucket(scored, right, wrong, flat)
}

private data class MutableBuyBucket(
var scored: Int = 0,
var right: Int = 0,
var wrong: Int = 0,
var flat: Int = 0,
var retSum: Double = 0.0,
var retCount: Int = 0,
) {
    fun toBucket() = ReplayBuyBucket(
    scored, right, wrong, flat,
    if (retCount > 0) Math.round(retSum / retCount * 100) / 100.0 else null,
    )
}

data class ReplaySegment(
val days: Int,
val buy5: ReplayBuyBucket,
val buy20: ReplayBuyBucket,
val avoid5: ReplayBucket,
val avoid20: ReplayBucket,
val bottom10: ReplayBucket,
)

private class MutableSegment {
    var days: Int = 0
    val buy5 = MutableBuyBucket()
    val buy20 = MutableBuyBucket()
    val avoid5 = MutableBucket()
    val avoid20 = MutableBucket()
    val bottom10 = MutableBucket()

    fun toSegment() = ReplaySegment(days, buy5.toBucket(), buy20.toBucket(), avoid5.toBucket(), avoid20.toBucket(), bottom10.toBucket())

    fun merge(other: MutableSegment) {
        days += other.days
        mergeBuy(buy5, other.buy5)
        mergeBuy(buy20, other.buy20)
        mergeBucket(avoid5, other.avoid5)
        mergeBucket(avoid20, other.avoid20)
        mergeBucket(bottom10, other.bottom10)
    }

    private fun mergeBucket(a: MutableBucket, b: MutableBucket) {
        a.scored += b.scored; a.right += b.right; a.wrong += b.wrong; a.flat += b.flat
    }

    private fun mergeBuy(a: MutableBuyBucket, b: MutableBuyBucket) {
        a.scored += b.scored; a.right += b.right; a.wrong += b.wrong; a.flat += b.flat
        a.retSum += b.retSum; a.retCount += b.retCount
    }
}

data class ReplayStockResult(
val symbol: String,
val name: String,
val ok: Boolean,
val message: String,
val barsUsed: Int,
val firstDate: String?,
val lastDate: String?,
val latestLight: SignalLightKind?,
val days: Int,
val distBuy: Int,
val distWatch: Int,
val distAvoid: Int,
val distBottom: Int,
val flips: Int,
val buyWatchFlips: Int,
val pctbEdgeFlips: Int,
val pctbEdgeDays: Int,
val buyRuns: Int,
val avgBuyRunDays: Double?,
val scores: ReplaySegment,
)

data class ReplayVariant(
val pctbMax: Double,
val rsiMax: Double,
val isCurrent: Boolean,
val isSelected: Boolean,
val inHitRate: Double?,
val inScored: Int,
val outHitRate: Double?,
val outScored: Int,
)

data class ReplayCriterion(val key: String, val title: String, val pass: Boolean, val detail: String)

enum class ReplayGate(val title: String) {
    PASS("通過"),
    FAIL("未通過"),
    INSUFFICIENT("資料不足，無法判定"),
}

data class ReplayResult(
val market: String,
val ok: Boolean,
val message: String,
val asOf: String?,
val stocksOk: Int,
val stocksTotal: Int,
val days: Int,
val distBuy: Int,
val distWatch: Int,
val distAvoid: Int,
val distBottom: Int,
val flips: Int,
val buyWatchFlips: Int,
val pctbEdgeFlips: Int,
val pctbEdgeDays: Int,
val buyRuns: Int,
val avgBuyRunDays: Double?,
val scores: ReplaySegment,
val stocks: List<ReplayStockResult>,
val inSample: ReplaySegment,
val outSample: ReplaySegment,
val variants: List<ReplayVariant>,
val gate: ReplayGate,
val gateTitle: String,
val criteria: List<ReplayCriterion>,
val reasons: List<String>,
val proposals: List<String>,
) {
    /** 回放對話框顯示的摘要文字（四條準則逐條列數字）。 */
    fun formatSummary(): String {
        fun rate(v: Double?): String = if (v == null) "—" else "%.1f%%".format(v)
        val lines = mutableListOf<String>()
        lines.add(message)
        lines.add("燈號日 ${days} 天（買進 $distBuy／觀望 $distWatch／避開 $distAvoid／抄底觀察 $distBottom），轉燈 $flips 次，買進↔觀望 $buyWatchFlips 次。")
        lines.add("買進 5 日 ${rate(scores.buy5.hitRate)}（${scores.buy5.scored} 筆）／20 日 ${rate(scores.buy20.hitRate)}（${scores.buy20.scored} 筆，平均報酬 ${scores.buy20.avgRet?.let { "%+.2f%%".format(it)}?: "—"}）；避開 5 日 ${rate(scores.avoid5.hitRate)}（${scores.avoid5.scored} 筆）／20 日 ${rate(scores.avoid20.hitRate)}（${scores.avoid20.scored} 筆）；抄底觀察 10 日反彈 ${rate(scores.bottom10.hitRate)}（${scores.bottom10.scored} 筆）。")
        lines.add("門檻判定：${gateTitle}")
        for (c in criteria) lines.add("${if (c.pass) "✓" else "✗"} ${c.title}\n${c.detail}")
        for (reason in reasons) lines.add(reason)
        for (proposal in proposals) lines.add(proposal)
        return lines.joinToString("\n\n")
    }
}

private data class ReplayDay(
val idx: Int,
val date: String,
val light: SignalLightKind,
val close: Double,
val pctB: Double,
val rsi: Double,
val bottomMatched: Boolean,
val avoidMatched: Boolean,
val buyAboveMa: Boolean,
val buyTrendLeg: Boolean,
val buyMacd: Boolean,
val buyRet20: Boolean,
val pctbEdge: Boolean,
)

object SignalLightReplay {
    private const val SPLIT = 0.6

    /** 一個市場的回放設定：池子、門檻判定文案（Space US_REPLAY_CONFIG／TW_REPLAY_CONFIG）。 */
    private data class ReplayConfig(
    val market: String,
    val stocks: List<Pair<String, String>>,
    val gatePassTitle: String,
    val gateFailTitle: String,
    val gateTarget: String,
    val gateAccount: String,
    )

    private val US_CONFIG = ReplayConfig(
    market = SignalLights.MARKET_US,
    stocks = SignalLights.US_WATCH,
    gatePassTitle = "四條全過：可進 Phase 2（模擬帳戶）",
    gateFailTitle = "未通過：不進 Phase 2",
    gateTarget = "Phase 2",
    gateAccount = "模擬帳戶",
    )

    private val TW_CONFIG = ReplayConfig(
    market = SignalLights.MARKET_TW,
    stocks = SignalLights.TW_WATCH,
    gatePassTitle = "四條全過：可進選股帳戶",
    gateFailTitle = "未通過：不進選股帳戶",
    gateTarget = "選股帳戶",
    gateAccount = "選股帳戶",
    )

    /**
    * 跑一個市場的回放：逐檔抓 Yahoo 1 年日線、逐日以前綴日線重算燈號
    * （不偷看未來）、依 §3.4 計分、60/40 walk-forward、四條準則判定。
    * 唯讀，不寫 DB、不改門檻。需在背景執行緒呼叫（約 45 檔 × 250 日
    * 的前綴重算，開頁主執行緒不可跑）。
    */
    fun runReplay(market: String): ReplayResult {
        val cfg = if (market == SignalLights.MARKET_TW) TW_CONFIG else US_CONFIG
        val t = SignalLightThresholds
        data class Work(val stock: ReplayStockResult, val days: List<ReplayDay>, val closes: List<Double>)
        val works = mutableListOf<Work>()
        for ((symbol, name) in cfg.stocks) {
            val insufficientStock = ReplayStockResult(
            symbol, name, ok = false, message = "資料不足：來源無回應或資料過舊，本檔不列入回放。",
            barsUsed = 0, firstDate = null, lastDate = null, latestLight = null, days = 0,
            distBuy = 0, distWatch = 0, distAvoid = 0, distBottom = 0, flips = 0,
            buyWatchFlips = 0, pctbEdgeFlips = 0, pctbEdgeDays = 0, buyRuns = 0,
            avgBuyRunDays = null, scores = emptySegment(),
            )
            val bars = runCatching { SignalLights.fetchYearBars(symbol, market)}.getOrDefault(emptyList())
            val (usable, stale) = SignalLights.completedBars(bars, market)
            if (stale || usable.size < t.MIN_BARS) {
                works.add(Work(insufficientStock, emptyList(), emptyList()))
                continue
            }
            val closes = usable.map { it.close}
            val days = mutableListOf<ReplayDay>()
            for (idx in t.MIN_BARS - 1 until usable.size) {
                val res = computeSignalLight(usable.subList(0, idx + 1))
                val ind = res.indicators?: continue
                if (res.light == SignalLightKind.INSUFFICIENT) continue
                val groupOf = { light: SignalLightKind -> res.groups.firstOrNull { it.light == light}}
                val buyGroup = groupOf(SignalLightKind.BUY)
                val cond = { key: String -> buyGroup?.conditions?.firstOrNull { it.key == key}?.passed?: false}
                val bottomMatched = groupOf(SignalLightKind.BOTTOM_WATCH)?.matched?: false
                val avoidMatched = groupOf(SignalLightKind.AVOID)?.matched?: false
                val buyAboveMa = cond("buy_above_ma")
                val buyTrendLeg = cond("buy_trend_leg")
                val buyMacd = cond("buy_macd")
                val buyRet20 = cond("buy_ret20")
                val pctbEdge = res.light == SignalLightKind.WATCH &&!bottomMatched &&!avoidMatched &&
                buyAboveMa && buyTrendLeg && buyMacd && buyRet20 &&
                ind.rsi >= t.RSI_BUY_MIN && ind.rsi < t.RSI_BUY_MAX &&
                ind.pctB >= t.PCTB_BUY_MIN && ind.pctB > t.PCTB_BUY_MAX
                days.add(
                ReplayDay(
                idx = idx, date = usable[idx].date.toString(), light = res.light,
                close = ind.close, pctB = ind.pctB, rsi = ind.rsi,
                bottomMatched = bottomMatched, avoidMatched = avoidMatched,
                buyAboveMa = buyAboveMa, buyTrendLeg = buyTrendLeg,
                buyMacd = buyMacd, buyRet20 = buyRet20, pctbEdge = pctbEdge,
                ),
                )
            }
            if (days.isEmpty()) {
                works.add(Work(insufficientStock, emptyList(), emptyList()))
                continue
            }
            var flips = 0
            var buyWatchFlips = 0
            var pctbEdgeFlips = 0
            var pctbEdgeDays = 0
            var buyRuns = 0
            var distBuy = 0
            var distWatch = 0
            var distAvoid = 0
            var distBottom = 0
            for (k in days.indices) {
                val day = days[k]
                when (day.light) {
                    SignalLightKind.BUY -> distBuy++
                    SignalLightKind.WATCH -> distWatch++
                    SignalLightKind.AVOID -> distAvoid++
                    SignalLightKind.BOTTOM_WATCH -> distBottom++
                    SignalLightKind.INSUFFICIENT -> Unit
                }
                if (day.pctbEdge) pctbEdgeDays++
                val prev = days.getOrNull(k - 1)
                if (day.light == SignalLightKind.BUY && prev?.light!= SignalLightKind.BUY) buyRuns++
                if (prev!= null && prev.light!= day.light) {
                    flips++
                    val pair = listOf(prev.light.name, day.light.name).sorted().joinToString("/")
                    if (pair == "BUY/WATCH") {
                        buyWatchFlips++
                        if (prev.pctbEdge || day.pctbEdge) pctbEdgeFlips++
                    }
                }
            }
            val lastDay = days.last()
            works.add(
            Work(
            ReplayStockResult(
            symbol, name, ok = true, message = "", barsUsed = usable.size,
            firstDate = days.first().date, lastDate = lastDay.date,
            latestLight = lastDay.light, days = days.size,
            distBuy = distBuy, distWatch = distWatch, distAvoid = distAvoid, distBottom = distBottom,
            flips = flips, buyWatchFlips = buyWatchFlips, pctbEdgeFlips = pctbEdgeFlips,
            pctbEdgeDays = pctbEdgeDays, buyRuns = buyRuns,
            avgBuyRunDays = if (buyRuns > 0) Math.round(distBuy * 100.0 / buyRuns) / 100.0 else null,
            scores = scoreSegment(days, closes).toSegment(),
            ),
            days, closes,
            ),
            )
        }

        val okWorks = works.filter { it.stock.ok}
        val stocksOk = okWorks.size
        val totalsAcc = MutableSegment()
        var totalsBuy = 0
        var totalsWatch = 0
        var totalsAvoid = 0
        var totalsBottom = 0
        var totalsFlips = 0
        var totalsBuyWatchFlips = 0
        var totalsPctbEdgeFlips = 0
        var totalsPctbEdgeDays = 0
        var totalsBuyRuns = 0
        var asOf: String? = null
        for (w in okWorks) {
            totalsAcc.merge(scoreSegment(w.days, w.closes))
            totalsBuy += w.stock.distBuy
            totalsWatch += w.stock.distWatch
            totalsAvoid += w.stock.distAvoid
            totalsBottom += w.stock.distBottom
            totalsFlips += w.stock.flips
            totalsBuyWatchFlips += w.stock.buyWatchFlips
            totalsPctbEdgeFlips += w.stock.pctbEdgeFlips
            totalsPctbEdgeDays += w.stock.pctbEdgeDays
            totalsBuyRuns += w.stock.buyRuns
            val lastDate = w.stock.lastDate
            if (lastDate!= null && (asOf == null || lastDate > asOf)) asOf = lastDate
        }

        // Walk-forward：每檔依燈號日 60/40 切分。
        val inAcc = MutableSegment()
        val outAcc = MutableSegment()
        var inFrom: String? = null
        var inTo: String? = null
        var outFrom: String? = null
        var outTo: String? = null
        data class VariantWork(
        val pctbMax: Double,
        val rsiMax: Double,
        val inBuy: MutableBuyBucket = MutableBuyBucket(),
        val outBuy: MutableBuyBucket = MutableBuyBucket(),
        )
        val variantGrid = mutableListOf<Pair<Double, Double>>()
        for (pctbMax in listOf(1.0, 1.05, 1.1, 1.15)) {
            for (rsiMax in listOf(70.0, 75.0, 80.0)) variantGrid.add(pctbMax to rsiMax)
        }
        val variantWorks = variantGrid.map { VariantWork(it.first, it.second)}
        for (w in okWorks) {
            val cut = (w.days.size * SPLIT).toInt()
            val inDays = w.days.subList(0, cut)
            val outDays = w.days.subList(cut, w.days.size)
            inAcc.merge(scoreSegment(inDays, w.closes))
            outAcc.merge(scoreSegment(outDays, w.closes))
            for (d in inDays) {
                if (inFrom == null || d.date < inFrom) inFrom = d.date
                if (inTo == null || d.date > inTo) inTo = d.date
            }
            for (d in outDays) {
                if (outFrom == null || d.date < outFrom) outFrom = d.date
                if (outTo == null || d.date > outTo) outTo = d.date
            }
            for (vw in variantWorks) {
                val inSeg = scoreSegment(relabel(inDays, vw.pctbMax, vw.rsiMax), w.closes)
                val outSeg = scoreSegment(relabel(outDays, vw.pctbMax, vw.rsiMax), w.closes)
                mergeBuyInto(vw.inBuy, inSeg.buy5)
                mergeBuyInto(vw.inBuy, inSeg.buy20)
                mergeBuyInto(vw.outBuy, outSeg.buy5)
                mergeBuyInto(vw.outBuy, outSeg.buy20)
            }
        }

        // 選參段挑最佳變體（買進綜合命中率最高；需 ≥ 20 個已決樣本；
        // 平手取樣本多者，再平手取現行門檻）。
        val isCurrentVariant = { v: VariantWork ->
            v.pctbMax == t.PCTB_BUY_MAX && v.rsiMax == t.RSI_BUY_MAX
        }
        var selected: VariantWork? = null
        for (vw in variantWorks) {
            val decided = vw.inBuy.right + vw.inBuy.wrong
            if (decided < 20) continue
            if (selected == null) {
                selected = vw
                continue
            }
            val selDecided = selected.inBuy.right + selected.inBuy.wrong
            val rate = hitRateOf(vw.inBuy)?: -1.0
            val selRate = hitRateOf(selected.inBuy)?: -1.0
            if (rate > selRate || (rate == selRate && decided > selDecided) ||
            (rate == selRate && decided == selDecided && isCurrentVariant(vw) &&!isCurrentVariant(selected))
            ) {
                selected = vw
            }
        }
        val currentVariant = variantWorks.firstOrNull { isCurrentVariant(it)}
        val variants = variantWorks.map { vw ->
            ReplayVariant(
            pctbMax = vw.pctbMax, rsiMax = vw.rsiMax,
            isCurrent = isCurrentVariant(vw), isSelected = selected === vw,
            inHitRate = hitRateOf(vw.inBuy), inScored = vw.inBuy.scored,
            outHitRate = hitRateOf(vw.outBuy), outScored = vw.outBuy.scored,
            )
        }

        // 四條準則（全過才能進 Phase 2／選股帳戶；每條列實際數字）。
        fun fmtRate(v: Double?): String = if (v == null) "—" else "%.1f%%".format(v)
        fun combinedBuyRate(a: MutableBuyBucket, b: MutableBuyBucket): Double? {
            val right = a.right + b.right
            val decided = right + a.wrong + b.wrong
            return if (decided > 0) Math.round(right * 1000.0 / decided) / 10.0 else null
        }
        val reasons = mutableListOf<String>()
        val proposals = mutableListOf<String>()
        val criteria = mutableListOf<ReplayCriterion>()

        val totals = totalsAcc.toSegment()
        val c1Pass = totals.buy20.scored >= 10 && totals.avoid20.scored >= 10 && totals.bottom10.scored >= 10
        criteria.add(
        ReplayCriterion(
        key = "samples",
        title = "一、樣本夠：買進、避開、抄底觀察每種燈號至少 10 次",
        pass = c1Pass,
        detail = "計分樣本：買進（20 日）${totals.buy20.scored} 筆、避開（20 日）${totals.avoid20.scored} 筆、抄底觀察（10 日）${totals.bottom10.scored} 筆；燈號出現次數：買進 $totalsBuy 日、避開 $totalsAvoid 日、抄底觀察 $totalsBottom 日。三種皆 ≥ 10 筆才算過。",
        ),
        )
        val comb5 = combinedBuyRate(totalsAcc.buy5, MutableBuyBucket(totalsAcc.avoid5.scored, totalsAcc.avoid5.right, totalsAcc.avoid5.wrong, totalsAcc.avoid5.flat))
        val comb20 = combinedBuyRate(totalsAcc.buy20, MutableBuyBucket(totalsAcc.avoid20.scored, totalsAcc.avoid20.right, totalsAcc.avoid20.wrong, totalsAcc.avoid20.flat))
        val c2Pass = comb5 != null && comb20 != null && comb5 > 50 && comb20 > 50 && comb20 >= 55
        criteria.add(
        ReplayCriterion(
        key = "combined_hit",
        title = "二、命中率贏過亂猜：買進＋避開合計，5 日和 20 日都要高於 50%，20 日合計至少 55%",
        pass = c2Pass,
        detail = "合計命中率：5 日 ${fmtRate(comb5)}、20 日 ${fmtRate(comb20)}。分項：買進 5 日 ${fmtRate(totals.buy5.hitRate)}／20 日 ${fmtRate(totals.buy20.hitRate)}；避開 5 日 ${fmtRate(totals.avoid5.hitRate)}／20 日 ${fmtRate(totals.avoid20.hitRate)}。",
        ),
        )
        val inComb20 = combinedBuyRate(inAcc.buy20, MutableBuyBucket(inAcc.avoid20.scored, inAcc.avoid20.right, inAcc.avoid20.wrong, inAcc.avoid20.flat))
        val outComb20 = combinedBuyRate(outAcc.buy20, MutableBuyBucket(outAcc.avoid20.scored, outAcc.avoid20.right, outAcc.avoid20.wrong, outAcc.avoid20.flat))
        val wfChange = if (inComb20!= null && outComb20!= null) Math.round((outComb20 - inComb20) * 10) / 10.0 else null
        val c3Pass = wfChange!= null && outComb20!= null && wfChange >= -10 && outComb20 > 50
        criteria.add(
        ReplayCriterion(
        key = "walk_forward",
        title = "三、Walk-forward 樣本外沒崩：後段合計命中率不比前段低超過 10 個百分點，而且仍高於 50%",
        pass = c3Pass,
        detail = "合計命中率（買進＋避開、20 日）：選參段 ${fmtRate(inComb20)} → 驗證段 ${fmtRate(outComb20)}（${if (wfChange == null) "無法計算" else "${if (wfChange >= 0) "高" else "低"} ${"%.1f".format(kotlin.math.abs(wfChange))} 個百分點"}）。",
        ),
        )
        val avgBuyRun = if (totalsBuyRuns > 0) Math.round(totalsBuy * 100.0 / totalsBuyRuns) / 100.0 else null
        val bottomRate = totals.bottom10.hitRate
        val c4Pass = avgBuyRun!= null && avgBuyRun >= 3 && bottomRate!= null && bottomRate > 50
        criteria.add(
        ReplayCriterion(
        key = "stability",
        title = "四、燈號不太吵：買進燈號平均持續至少 3 個交易日；抄底觀察的反彈命中率高於 50%",
        pass = c4Pass,
        detail = "買進燈號共 $totalsBuy 日、分成 $totalsBuyRuns 段，平均每段持續 ${avgBuyRun?.let { "%.2f".format(it)}?: "—"} 個交易日；抄底觀察 10 日反彈命中率 ${fmtRate(bottomRate)}（${totals.bottom10.right} 對／${totals.bottom10.wrong} 錯）。",
        ),
        )

        val gate: ReplayGate
        val gateTitle: String
        if (stocksOk == 0 || totalsAcc.days == 0) {
            gate = ReplayGate.INSUFFICIENT
            gateTitle = "資料不足，無法判定"
            reasons.add("沒有任何一檔取得足夠且夠新的日線，四條準則無從計算——這不是未通過，是沒資料可判。")
        } else if (criteria.all { it.pass}) {
            gate = ReplayGate.PASS
            gateTitle = cfg.gatePassTitle
        } else {
            gate = ReplayGate.FAIL
            gateTitle = cfg.gateFailTitle
            val shortNames = mapOf(
            "samples" to "一、樣本夠",
            "combined_hit" to "二、命中率贏過亂猜",
            "walk_forward" to "三、樣本外沒崩",
            "stability" to "四、燈號不太吵",
            )
            val failed = criteria.filter {!it.pass}.map { shortNames[it.key]?: it.key}
            reasons.add("未通過的準則：${failed.joinToString("、")}。四條準則需全過才能進 ${cfg.gateTarget}；未過代表現行門檻的證據還不夠，先累積燈號歷史與評分、檢討規則，不宜直接上${cfg.gateAccount}。")
        }
        if (selected!= null && currentVariant!= null &&!isCurrentVariant(selected)) {
            val selOutRate = hitRateOf(selected.outBuy)
            val curOutRate = hitRateOf(currentVariant.outBuy)
            if (selOutRate!= null && curOutRate!= null && selOutRate > curOutRate + 3 &&
            selected.outBuy.right + selected.outBuy.wrong >= 30
            ) {
                proposals.add(
                "提案（不自動修改）：選參段最佳組合 %b 上限 ${"%.2f".format(selected.pctbMax)}／RSI 上限 ${selected.rsiMax.toInt()} 在驗證段的買進綜合命中率 ${fmtRate(selOutRate)}，高於現行門檻（%b ${"%.2f".format(t.PCTB_BUY_MAX)}／RSI ${t.RSI_BUY_MAX.toInt()}）的 ${fmtRate(curOutRate)}。這是單次回放的證據，是否調整門檻需再累積樣本並由你決定；本次未更動門檻。",
                )
            } else {
                reasons.add(
                "選參段最佳組合（%b 上限 ${"%.2f".format(selected.pctbMax)}／RSI 上限 ${selected.rsiMax.toInt()}）在驗證段買進綜合命中率 ${fmtRate(selOutRate)}，未勝出現行門檻的 ${fmtRate(curOutRate)}——樣本內選參沒有外推效力，這是不要憑回放手調門檻的直接證據。",
                )
            }
        } else if (selected!= null && isCurrentVariant(selected)) {
            reasons.add("選參段在 12 組候選門檻中選出的最佳組合就是現行 v1 門檻本身，樣本內沒有證據顯示門檻設錯方向。")
        }

        return ReplayResult(
        market = cfg.market,
        ok = stocksOk > 0,
        message = if (stocksOk > 0) {
            "燈號歷史回放完成：$stocksOk／${cfg.stocks.size} 檔、共 ${totalsAcc.days} 個燈號日（${works.firstOrNull { it.stock.ok}?.stock?.firstDate?: ""} – ${asOf?: ""}）。"
        } else {
            "燈號回放無法進行：${cfg.stocks.size} 檔全數資料不足。"
        },
        asOf = asOf,
        stocksOk = stocksOk,
        stocksTotal = cfg.stocks.size,
        days = totalsAcc.days,
        distBuy = totalsBuy,
        distWatch = totalsWatch,
        distAvoid = totalsAvoid,
        distBottom = totalsBottom,
        flips = totalsFlips,
        buyWatchFlips = totalsBuyWatchFlips,
        pctbEdgeFlips = totalsPctbEdgeFlips,
        pctbEdgeDays = totalsPctbEdgeDays,
        buyRuns = totalsBuyRuns,
        avgBuyRunDays = avgBuyRun,
        scores = totals,
        stocks = works.map { it.stock},
        inSample = inAcc.toSegment(),
        outSample = outAcc.toSegment(),
        variants = variants,
        gate = gate,
        gateTitle = gateTitle,
        criteria = criteria,
        reasons = reasons,
        proposals = proposals,
        )
    }

    /** 美股＋台股回放都跑一次，回傳兩份摘要（供觀察名單頁按鈕顯示）。 */
    fun runBoth(): String {
        val us = runCatching { runReplay(SignalLights.MARKET_US)}.getOrNull()
        val tw = runCatching { runReplay(SignalLights.MARKET_TW)}.getOrNull()
        val parts = mutableListOf<String>()
        parts.add("\n${us?.formatSummary()?: "美股回放執行失敗。"}")
        parts.add("\n${tw?.formatSummary()?: "台股回放執行失敗。"}")
        parts.add("注意：回放只驗證燈號規則，不建模擬帳戶、不改門檻。")
        return parts.joinToString("\n\n")
    }

    // ------------------------------------------------------------------
    // 計分（研究報告 §3.4，與 Space scoreSegment 相同）
    // ------------------------------------------------------------------

    private fun emptySegment(): ReplaySegment = ReplaySegment(
    days = 0,
    buy5 = ReplayBuyBucket(0, 0, 0, 0, null),
    buy20 = ReplayBuyBucket(0, 0, 0, 0, null),
    avoid5 = ReplayBucket(0, 0, 0, 0),
    avoid20 = ReplayBucket(0, 0, 0, 0),
    bottom10 = ReplayBucket(0, 0, 0, 0),
    )

    private fun scoreSegment(days: List<ReplayDay>, closes: List<Double>): MutableSegment {
        val acc = MutableSegment()
        acc.days = days.size
        fun fwdRet(idx: Int, horizon: Int): Double? {
            val base = closes.getOrNull(idx)?: return null
            val fwd = closes.getOrNull(idx + horizon)?: return null
            if (base <= 0) return null
            return (fwd / base - 1) * 100
        }
        for (day in days) {
            if (day.light == SignalLightKind.BUY || day.light == SignalLightKind.AVOID) {
                for (horizon in listOf(5, 20)) {
                    val ret = fwdRet(day.idx, horizon)?: continue
                    val isBuy = day.light == SignalLightKind.BUY
                    if (isBuy) {
                        // 買進：往後漲算對、跌算錯；平盤另計，不進命中率。
                        val bucket = if (horizon == 5) acc.buy5 else acc.buy20
                        bucket.scored += 1
                        if (ret == 0.0) bucket.flat += 1
                        else if (ret > 0) bucket.right += 1
                        else bucket.wrong += 1
                        bucket.retSum += ret
                        bucket.retCount += 1
                    } else {
                        // 避開：往後跌算對、漲算錯。
                        val bucket = if (horizon == 5) acc.avoid5 else acc.avoid20
                        bucket.scored += 1
                        if (ret == 0.0) bucket.flat += 1
                        else if (ret < 0) bucket.right += 1
                        else bucket.wrong += 1
                    }
                }
            } else if (day.light == SignalLightKind.BOTTOM_WATCH) {
                val c0 = closes.getOrNull(day.idx)?: continue
                if (c0 <= 0) continue
                var outcome: String? = null
                var windowFull = true
                for (j in 1..10) {
                    val c = closes.getOrNull(day.idx + j)
                    if (c == null) {
                        windowFull = false
                        break
                    }
                    if (c <= c0 * 0.95) {
                        outcome = "wrong"
                        break
                    }
                    if (c >= c0 * 1.05) {
                        outcome = "right"
                        break
                    }
                }
                if (outcome == null && windowFull) outcome = "wrong"
                if (outcome == "right") {
                    acc.bottom10.scored += 1
                    acc.bottom10.right += 1
                } else if (outcome == "wrong") {
                    acc.bottom10.scored += 1
                    acc.bottom10.wrong += 1
                }
            }
        }
        return acc
    }

    /**
    * 變體門檻下的燈號：%b 上限／RSI 上限只影響買進組，抄底觀察與避開
    * 原樣沿用（與 Space variantLight 相同）。
    */
    private fun variantLight(day: ReplayDay, pctbMax: Double, rsiMax: Double): SignalLightKind {
        val t = SignalLightThresholds
        if (day.bottomMatched) return SignalLightKind.BOTTOM_WATCH
        if (day.avoidMatched) return SignalLightKind.AVOID
        val buy = day.buyAboveMa && day.buyTrendLeg && day.buyMacd && day.buyRet20 &&
        day.rsi >= t.RSI_BUY_MIN && day.rsi < rsiMax &&
        day.pctB >= t.PCTB_BUY_MIN && day.pctB <= pctbMax
        return if (buy) SignalLightKind.BUY else SignalLightKind.WATCH
    }

    private fun relabel(days: List<ReplayDay>, pctbMax: Double, rsiMax: Double): List<ReplayDay> =
    days.map { it.copy(light = variantLight(it, pctbMax, rsiMax))}

    private fun hitRateOf(b: MutableBuyBucket): Double? {
        val decided = b.right + b.wrong
        return if (decided > 0) Math.round(b.right * 1000.0 / decided) / 10.0 else null
    }

    private fun mergeBuyInto(target: MutableBuyBucket, source: MutableBuyBucket) {
        target.scored += source.scored
        target.right += source.right
        target.wrong += source.wrong
        target.flat += source.flat
        target.retSum += source.retSum
        target.retCount += source.retCount
    }
}
