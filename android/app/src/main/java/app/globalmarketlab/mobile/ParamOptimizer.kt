package app.globalmarketlab.mobile

import android.content.Context
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.YearMonth
import java.time.temporal.TemporalAdjusters
import java.util.Locale
import kotlin.math.floor
import org.json.JSONObject

/**
 * 七法方法參數自動優化（walk-forward），對照 Space 版 server/src/actions.ts
 * 的 runParamOptimization／search*Params。
 *
 * - 每法以歷史回放做格點搜尋：前 60% 選參、後 40% 驗證，候選必須在驗證段
 *   贏過現行參數才採用（walk-forward 驗證，防過度擬合）。
 * - 門檻：已驗收定案鎖定日未滿 20 個交易日的方法不調整（手動調整不受此限）。
 * - 大幅變動（任一參數移動 ≥ 其範圍的 25%，或正規化距離總和 ≥ 0.5）寫入
 *   待確認提案，需使用者核准才套用；小幅變動自動套用，兩者都寫入
 *   method_param_log（含前後值與 walk-forward 證據）。
 * - 方法五 LSTM 無法回放歷史，永遠略過；另設 20 個交易日鎖定快照閘門，
 *   快照未滿 20 日時在略過原因中註明（見 [LSTM_LOCK_GATE]）。
 * - 格點範圍與驗證一律沿用 [MethodParams] 面板的同一套定義（範圍／步進／
 *   預設值）；本檔不另寫範圍。
 *
 * 限制（Android 本機版與 Space 版的差異，刻意保留）：
 * - 歷史只取本機加權指數日線（最長 14 個月，約 280 個交易日）；Space 版
 *   方法二用 1999 年至今的 OHLC，本機改以同批日線回放、最低 200 日。
 * - 方法三回放不含國際票：本機沒有國際指數歷史序列，國際票以 0 計；
 *   候選與現行在同一條件下比較，相對優劣仍有效。
 * - 方法七以 probScale=1 回放取能量分數再換算（分數＝機率−50；分數落在
 *   ±1 內，不觸及 5／95 夾取，換算誤差只有 0.1 四捨五入）。
 * - 方法四 fitWindow 不在搜尋範圍（160 日滾動回放下幾乎不 binding），
 *   沿用現行值；方法一 momCap／devCap、方法三 bbThreshold 同理維持現行值。
 * - 待確認提案存於 method_param_proposals 資料表（MarketStore，DB v15）。
 * - 本機沒有口訣鎖定表與個股週預測以外的週鎖定表：方法二的 20 日門檻
 *   以可回放 OHLC 日線天數為代理值；方法六以回放週數 ×5 為代理值
 *   （Space 版以已驗收週鎖定 ×5 計）。
 *
 * 觸發：[maybeRunWeeklyOptimization] 由 ForecastJob 的每週一早上鎖定流程
 * 呼叫（休市的週一也跑）；[runAutoOptimization] 供手動觸發（UI 按鈕由
 * 總協調下一輪接線）。兩者都冪等：同一週只跑一次。
 */
internal object ParamOptimizer {
    /** 20 日門檻：已驗收定案鎖定日未滿此數的方法不調整。 */
    const val LOCKED_DAYS_GUARD = 20

    /** 方法五 LSTM 閘門：鎖定快照滿此數才「考慮」納入（仍因無法回放而略過）。 */
    const val LSTM_LOCK_GATE = 20

    private const val WF_SPLIT = 0.6
    private const val MIN_VALIDATION_SAMPLES = 10
    private const val HISTORY_MONTHS = 14L
    private const val PREFS_LAST_RUN = "param_opt_last_run"
    private const val PREFS_NOTES = "param_opt_notes"

    private val NULL_INPUTS = ForecastInputs(null, null, null, null, null, null, null)

    enum class OptimizeStatus(val label: String) {
        APPLIED("已套用"),
        PENDING("待確認"),
        NOCHANGE("無變動"),
        INSUFFICIENT("資料不足"),
        SKIPPED("略過"),
    }

    data class OptimizeResult(
        val method: MethodParams.MethodKey,
        val status: OptimizeStatus,
        val note: String,
    )

    data class PendingProposal(
        val method: MethodParams.MethodKey,
        val params: Map<String, Double>,
        val note: String,
        val at: String,
    )

    private data class ProbSample(val probability: Double, val actualChangePct: Double)
    private data class ScoreSample(val score: Double, val actualChangePct: Double)
    private data class DirSample(val direction: MarketCall, val actual: Double)
    private data class Week(val end: LocalDate, val lastIndex: Int, val close: Double)

    private data class SearchResult(
        val candidate: Map<String, Double>,
        val selectRate: Double?,
        val validCandRate: Double?,
        val validCurrRate: Double?,
        val validCandTotal: Int,
        val validCurrTotal: Int,
        val detail: String,
    )

    private data class Best(val params: Map<String, Double>, val aBin: Double, val aThree: Double, val dist: Double)

    // ------------------------------------------------------------------
    // 觸發
    // ------------------------------------------------------------------

    /**
     * 每週一早上自動跑一次（由 ForecastRuns.run 在鎖定流程前呼叫）。
     * 非週一、本週已跑過，或執行中出錯時靜默略過，不影響鎖定流程。
     */
    fun maybeRunWeeklyOptimization(context: Context) {
        val today = taipeiNow().toLocalDate()
        if (today.dayOfWeek != DayOfWeek.MONDAY) return
        val prefs = MarketSync.preferences(context)
        val last = prefs.getString(PREFS_LAST_RUN, null)
            ?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
        if (last != null && !last.isBefore(today)) return
        runCatching { runAutoOptimization(context) }
    }

    /** 手動觸發一次完整優化（UI 按鈕接線用；呼叫端應在背景執行緒呼叫）。 */
    fun runAutoOptimization(context: Context): List<OptimizeResult> {
        val store = MarketStore.get(context)
        val today = taipeiNow().toLocalDate()
        val current = store.methodParams()
        runCatching {
            val month = YearMonth.from(today)
            MarketSync.loadIndex(store, month.minusMonths(HISTORY_MONTHS), month)
        }
        val bars = store.bars()
        val locked = countLockedDays(store, bars)
        val results = MethodParams.MethodKey.entries.map { method ->
            runOneMethod(store, context, method, current[method] ?: MethodParams.defaults(method),
                locked[method] ?: 0, bars)
        }
        persistRun(context, results)
        return results
    }

    /** 本次（或上次）優化的各方法最新檢查結果（面板顯示用）。 */
    fun lastRunNotes(context: Context): Map<MethodParams.MethodKey, String> {
        val raw = MarketSync.preferences(context).getString(PREFS_NOTES, "{}") ?: "{}"
        val json = runCatching { JSONObject(raw) }.getOrNull() ?: return emptyMap()
        return MethodParams.MethodKey.entries.mapNotNull { method ->
            json.optJSONObject(method.name)?.optString("note")?.takeIf { it.isNotEmpty() }
                ?.let { method to it }
        }.toMap()
    }

    /** 目前待確認的提案（方法 → 提案參數／原因／提出時間）。 */
    fun pendingProposals(context: Context): Map<MethodParams.MethodKey, PendingProposal> {
        val store = MarketStore.get(context)
        return store.methodParamProposals().associate { proposal ->
            proposal.method to PendingProposal(
                proposal.method,
                MethodParams.sanitize(proposal.method, proposal.params),
                proposal.note, proposal.createdAt,
            )
        }
    }

    /** 核准一筆待確認提案：套用為現行參數並寫入「核准提案」紀錄。 */
    fun applyPendingProposal(context: Context, method: MethodParams.MethodKey): Boolean {
        val proposal = pendingProposals(context)[method] ?: return false
        val store = MarketStore.get(context)
        store.saveMethodParams(method, proposal.params, "核准提案", "使用者核准待確認提案。${proposal.note}")
        discardPendingProposal(context, method)
        return true
    }

    /** 拒絕一筆待確認提案：保留現行參數，寫入「拒絕提案」紀錄。 */
    fun discardPendingProposal(context: Context, method: MethodParams.MethodKey): Boolean {
        val store = MarketStore.get(context)
        if (!store.clearMethodParamProposal(method)) return false
        val current = store.methodParams()[method] ?: MethodParams.defaults(method)
        store.saveMethodParams(method, current, "拒絕提案", "使用者拒絕待確認提案，保留現行參數。")
        return true
    }

    // ------------------------------------------------------------------
    // 單法流程（與 Space 版 runParamOptimization 的 handler 同形）
    // ------------------------------------------------------------------

    private fun runOneMethod(
        store: MarketStore,
        context: Context,
        method: MethodParams.MethodKey,
        current: Map<String, Double>,
        lockedDays: Int,
        bars: List<Bar>,
    ): OptimizeResult {
        val label = method.label
        var status: OptimizeStatus
        var note: String
        when {
            method == MethodParams.MethodKey.LSTM -> {
                status = OptimizeStatus.SKIPPED
                note = if (lockedDays < LSTM_LOCK_GATE) {
                    "鎖定快照 $lockedDays/$LSTM_LOCK_GATE 個交易日，未達 20 個交易日門檻；" +
                        "且 AI 序列預測無法回放歷史，自動優化不適用，參數僅支援手動調整。"
                } else {
                    "鎖定快照已滿 $LSTM_LOCK_GATE 個交易日，但 AI 序列預測無法回放歷史，" +
                        "自動優化仍不適用，參數僅支援手動調整。"
                }
            }
            lockedDays < LOCKED_DAYS_GUARD -> {
                status = OptimizeStatus.INSUFFICIENT
                note = "鎖定資料 $lockedDays/$LOCKED_DAYS_GUARD 個交易日，未達門檻，" +
                    "本次不調整參數（手動調整不受此限）。"
            }
            else -> {
                val search = runCatching { searchMethod(method, bars, current) }.getOrNull()
                if (search == null) {
                    status = OptimizeStatus.NOCHANGE
                    note = "歷史資料不足或來源暫時無回應，本次未搜尋參數。"
                } else {
                    val validCand = search.validCandRate
                    val validCurr = search.validCurrRate
                    if (validCand == null || validCurr == null ||
                        search.validCandTotal < MIN_VALIDATION_SAMPLES
                    ) {
                        status = OptimizeStatus.NOCHANGE
                        note = "walk-forward 驗證段的方向樣本不足（候補 ${search.validCandTotal} 筆），本次不調整。"
                    } else if (validCand <= validCurr) {
                        status = OptimizeStatus.NOCHANGE
                        note = "walk-forward 驗證未通過：候補參數在驗證段二元命中率 " +
                            "${fmtRate(validCand)}（${search.validCandTotal} 筆）未優於現行 " +
                            "${fmtRate(validCurr)}（${search.validCurrTotal} 筆），維持現行參數" +
                            "（選參段候補 ${fmtRate(search.selectRate)}；${search.detail}）。"
                    } else {
                        val candidate = MethodParams.sanitize(method, search.candidate)
                        val evidence = "walk-forward 驗證通過：選參段候補二元命中率 " +
                            "${fmtRate(search.selectRate)}；驗證段候補 " +
                            "${fmtRate(validCand)}（${search.validCandTotal} 筆）優於現行 " +
                            "${fmtRate(validCurr)}（${search.validCurrTotal} 筆）；${search.detail}。"
                        val move = MethodParams.paramMoveSize(method, current, candidate)
                        if (candidate == current) {
                            status = OptimizeStatus.NOCHANGE
                            note = "現行參數已是回測最佳組合，無需調整（$evidence）"
                        } else if (move.large) {
                            status = OptimizeStatus.PENDING
                            note = "${evidence}變動幅度較大（正規化距離 ${fmt2(move.total)}），" +
                                "已列為待確認提案，未自動套用。"
                            savePendingProposal(context, method, candidate, note)
                            // 待確認提案寫入變更紀錄（不改現行參數；此筆 before 為現行、
                            // after 為提案值，提案本身存於 method_param_proposals 表）。
                            val proposalText = MethodParams.diffLines(method, current, candidate)
                                .joinToString("；")
                            runCatching {
                                store.logMethodParamChange(method, current, candidate, "待確認提案",
                                    "待確認提案（未套用）：$proposalText。$note")
                            }
                        } else {
                            status = OptimizeStatus.APPLIED
                            note = "${evidence}變動幅度小，已自動套用並留紀錄。"
                            runCatching {
                                store.saveMethodParams(method, candidate, "自動優化", note)
                            }
                        }
                    }
                }
            }
        }
        return OptimizeResult(method, status, "$label：$note")
    }

    private fun savePendingProposal(
        context: Context,
        method: MethodParams.MethodKey,
        candidate: Map<String, Double>,
        note: String,
    ) {
        MarketStore.get(context).saveMethodParamProposal(method, candidate, note)
    }

    private fun persistRun(context: Context, results: List<OptimizeResult>) {
        val prefs = MarketSync.preferences(context)
        val notes = runCatching { JSONObject(prefs.getString(PREFS_NOTES, "{}") ?: "{}") }
            .getOrNull() ?: JSONObject()
        val now = taipeiNow().toString()
        for (result in results) {
            notes.put(result.method.name, JSONObject().apply {
                put("status", result.status.name)
                put("note", result.note)
                put("at", now)
            })
        }
        prefs.edit()
            .putString(PREFS_NOTES, notes.toString())
            .putString(PREFS_LAST_RUN, taipeiNow().toLocalDate().toString())
            .apply()
    }

    // ------------------------------------------------------------------
    // 20 日門檻的證據天數
    // ------------------------------------------------------------------

    /**
     * 各方法已驗收的定案鎖定天數（forecast_locks：stage=FINAL 且 grade
     * 非空的相異 target 日數；直接讀表，不經 LIMIT 100 的 forecasts()）。
     * 方法二／六本機沒有對應鎖定表，以回放證據為代理值（見檔頭說明）。
     */
    private fun countLockedDays(store: MarketStore, bars: List<Bar>): Map<MethodParams.MethodKey, Int> {
        val counts = mutableMapOf<MethodParams.MethodKey, Int>()
        runCatching {
            store.readableDatabase.rawQuery(
                "SELECT method, COUNT(DISTINCT target) FROM forecast_locks " +
                    "WHERE stage='FINAL' AND grade IS NOT NULL GROUP BY method",
                null,
            ).use { cursor ->
                while (cursor.moveToNext()) {
                    val key = MethodParams.MethodKey.entries
                        .firstOrNull { it.name == cursor.getString(0) } ?: continue
                    counts[key] = cursor.getInt(1)
                }
            }
        }
        counts[MethodParams.MethodKey.MANTRA] =
            bars.count { it.high != null && it.low != null }
        val weeklyParams = store.methodParams()[MethodParams.MethodKey.WEEKLY]
            ?: MethodParams.defaults(MethodParams.MethodKey.WEEKLY)
        val weekly = runCatching {
            WeeklyExpectation.summarize(bars,
                (weeklyParams["windowA"] ?: 60.0).toInt(),
                (weeklyParams["windowB"] ?: 120.0).toInt(),
                weeklyParams["flatBand"] ?: 0.3)
        }.getOrNull()
        counts[MethodParams.MethodKey.WEEKLY] =
            (weekly?.scores?.minOfOrNull { it.weeksTested } ?: 0) * 5
        return MethodParams.MethodKey.entries.associateWith { counts[it] ?: 0 }
    }

    // ------------------------------------------------------------------
    // 共用評分（與 Space 版 scoreProbSamples／splitSamples 同形）
    // ------------------------------------------------------------------

    private fun <T> splitSamples(samples: List<T>): Pair<List<T>, List<T>> {
        val cut = maxOf(1, (samples.size * WF_SPLIT).toInt())
        return samples.subList(0, cut) to samples.subList(cut, samples.size)
    }

    /** 二元命中率（方向樣本）／方向樣本數／三向命中率（全部樣本）。 */
    private fun scoreProbSamples(
        samples: List<ProbSample>,
        up: Double,
        down: Double,
    ): Triple<Double?, Int, Double?> {
        var binHits = 0
        var binTotal = 0
        var threeHits = 0
        for (sample in samples) {
            val call = ForecastEngine.call(sample.probability, up, down)
            if (ForecastEngine.grade(sample.probability, sample.actualChangePct, up, down) == "方向對") {
                threeHits++
            }
            if (call != MarketCall.FLAT) {
                binTotal++
                if ((call == MarketCall.UP && sample.actualChangePct > 0) ||
                    (call == MarketCall.DOWN && sample.actualChangePct < 0)
                ) {
                    binHits++
                }
            }
        }
        val rate = { hits: Int, total: Int ->
            if (total > 0) Math.round(hits * 1000.0 / total) / 10.0 else null
        }
        return Triple(rate(binHits, binTotal), binTotal, rate(threeHits, samples.size))
    }

    /** 門檻組合：現行值、55/45、58/42、52/48（去重）。 */
    private fun thresholdPairs(current: Map<String, Double>): List<Pair<Double, Double>> {
        val seen = mutableSetOf<String>()
        return listOf(
            (current["upThreshold"] ?: 55.0) to (current["downThreshold"] ?: 45.0),
            55.0 to 45.0,
            58.0 to 42.0,
            52.0 to 48.0,
        ).filter { (up, down) -> seen.add("$up/$down") }
    }

    private fun isBetter(aBin: Double, aThree: Double, dist: Double, best: Best?): Boolean =
        best == null || aBin > best.aBin ||
            (aBin == best.aBin && aThree > best.aThree) ||
            (aBin == best.aBin && aThree == best.aThree && dist < best.dist)

    private fun fmtRate(value: Double?): String = value?.let { "$it%" } ?: "—"
    private fun fmt1(value: Double): String = String.format(Locale.TAIWAN, "%.1f", value)
    private fun fmt2(value: Double): String = String.format(Locale.TAIWAN, "%.2f", value)

    private fun dayChangePct(bars: List<Bar>, i: Int): Double =
        (bars[i].close / bars[i - 1].close - 1) * 100

    // ------------------------------------------------------------------
    // 各法搜尋
    // ------------------------------------------------------------------

    private fun searchMethod(
        method: MethodParams.MethodKey,
        bars: List<Bar>,
        current: Map<String, Double>,
    ): SearchResult? = when (method) {
        MethodParams.MethodKey.GP -> searchGp(bars, current)
        MethodParams.MethodKey.MANTRA -> searchMantra(bars, current)
        MethodParams.MethodKey.TECH -> searchTech(bars, current)
        MethodParams.MethodKey.ARIMA -> searchArima(bars, current)
        MethodParams.MethodKey.WEEKLY -> searchWeekly(bars, current)
        MethodParams.MethodKey.HHT -> searchHht(bars, current)
        MethodParams.MethodKey.LSTM -> null
    }

    /** 方法一：格點 baseWindow × momWeight × devWeight；門檻第二階段調。 */
    private fun searchGp(bars: List<Bar>, current: Map<String, Double>): SearchResult? {
        if (bars.size < 180) return null
        val closes = bars.map { it.close }
        fun probsFor(p: Map<String, Double>): List<ProbSample> = buildList {
            for (i in 130 until bars.size) {
                val probability = ForecastEngine.gp(closes.subList(0, i), NULL_INPUTS, p)
                    ?.probability ?: continue
                add(ProbSample(probability, dayChangePct(bars, i)))
            }
        }
        var best: Best? = null
        for (baseWindow in listOf(60.0, 100.0, 140.0)) {
            for (momWeight in listOf(1.0, 1.5, 2.0)) {
                for (devWeight in listOf(0.5, 1.0, 1.5)) {
                    val combo = current + mapOf(
                        "baseWindow" to baseWindow,
                        "momWeight" to momWeight,
                        "devWeight" to devWeight,
                    )
                    val (a, _) = splitSamples(probsFor(combo))
                    for ((up, down) in thresholdPairs(current)) {
                        val (bin, _, three) = scoreProbSamples(a, up, down)
                        if (bin == null) continue
                        val full = combo + mapOf("upThreshold" to up, "downThreshold" to down)
                        val dist = MethodParams.paramMoveSize(
                            MethodParams.MethodKey.GP, current, full).total
                        if (isBetter(bin, three ?: 0.0, dist, best)) {
                            best = Best(full, bin, three ?: 0.0, dist)
                        }
                    }
                }
            }
        }
        val chosen = best ?: return null
        val candB = scoreProbSamples(
            splitSamples(probsFor(chosen.params)).second,
            chosen.params["upThreshold"] ?: 55.0, chosen.params["downThreshold"] ?: 45.0)
        val currB = scoreProbSamples(
            splitSamples(probsFor(current)).second,
            current["upThreshold"] ?: 55.0, current["downThreshold"] ?: 45.0)
        return SearchResult(chosen.params, chosen.aBin, candB.first, currB.first,
            candB.second, currB.second, "選參段三向命中率 ${fmt1(chosen.aThree)}%")
    }

    /** 方法三：格點 ppPerVote × RSI 組合 × intlBand；布林門檻維持現行值。 */
    private fun searchTech(bars: List<Bar>, current: Map<String, Double>): SearchResult? {
        if (bars.size < 110) return null
        val closes = bars.map { it.close }
        fun probsFor(p: Map<String, Double>): List<ProbSample> = buildList {
            for (i in 45 until bars.size) {
                val probability = ForecastEngine.tech(closes.subList(0, i), NULL_INPUTS, p)
                    ?.probability ?: continue
                add(ProbSample(probability, dayChangePct(bars, i)))
            }
        }
        var best: Best? = null
        for (ppPerVote in listOf(3.0, 5.0, 7.0)) {
            for ((rsiUp, rsiDown) in listOf(55.0 to 45.0, 60.0 to 40.0, 52.0 to 48.0)) {
                for (intlBand in listOf(0.2, 0.3, 0.5)) {
                    val combo = current + mapOf(
                        "ppPerVote" to ppPerVote,
                        "rsiUp" to rsiUp,
                        "rsiDown" to rsiDown,
                        "intlBand" to intlBand,
                    )
                    val (a, _) = splitSamples(probsFor(combo))
                    for ((up, down) in thresholdPairs(current)) {
                        val (bin, _, three) = scoreProbSamples(a, up, down)
                        if (bin == null) continue
                        val full = combo + mapOf("upThreshold" to up, "downThreshold" to down)
                        val dist = MethodParams.paramMoveSize(
                            MethodParams.MethodKey.TECH, current, full).total
                        if (isBetter(bin, three ?: 0.0, dist, best)) {
                            best = Best(full, bin, three ?: 0.0, dist)
                        }
                    }
                }
            }
        }
        val chosen = best ?: return null
        val candB = scoreProbSamples(
            splitSamples(probsFor(chosen.params)).second,
            chosen.params["upThreshold"] ?: 55.0, chosen.params["downThreshold"] ?: 45.0)
        val currB = scoreProbSamples(
            splitSamples(probsFor(current)).second,
            current["upThreshold"] ?: 55.0, current["downThreshold"] ?: 45.0)
        return SearchResult(chosen.params, chosen.aBin, candB.first, currB.first,
            candB.second, currB.second, "選參段三向命中率 ${fmt1(chosen.aThree)}%")
    }

    /** 方法四：格點 (maxP, maxQ) 階數上限；最後 44 個交易日、160 日滾動配適。 */
    private fun searchArima(bars: List<Bar>, current: Map<String, Double>): SearchResult? {
        if (bars.size < 130) return null
        val closes = bars.map { it.close }
        val fitWindow = (current["fitWindow"] ?: 250.0).toInt()
        fun probsFor(maxP: Int, maxQ: Int): List<ProbSample> = buildList {
            for (i in (bars.size - 44) until bars.size) {
                val start = maxOf(0, i - 160)
                val params = mapOf(
                    "maxP" to maxP.toDouble(),
                    "maxQ" to maxQ.toDouble(),
                    "fitWindow" to fitWindow.toDouble(),
                )
                val probability = ArimaxForecast.estimate(
                    closes.subList(start, i), emptyList(), null, params)?.probability ?: continue
                add(ProbSample(probability, dayChangePct(bars, i)))
            }
        }
        var best: Best? = null
        for ((maxP, maxQ) in listOf(2 to 2, 3 to 2, 2 to 3, 3 to 3, 1 to 1, 4 to 2)) {
            val (a, _) = splitSamples(probsFor(maxP, maxQ))
            val (bin, _, three) = scoreProbSamples(a, 55.0, 45.0)
            if (bin == null) continue
            val full = current + mapOf("maxP" to maxP.toDouble(), "maxQ" to maxQ.toDouble())
            val dist = MethodParams.paramMoveSize(
                MethodParams.MethodKey.ARIMA, current, full).total
            if (isBetter(bin, three ?: 0.0, dist, best)) {
                best = Best(full, bin, three ?: 0.0, dist)
            }
        }
        val chosen = best ?: return null
        val candB = scoreProbSamples(
            splitSamples(probsFor(
                (chosen.params["maxP"] ?: 2.0).toInt(),
                (chosen.params["maxQ"] ?: 2.0).toInt())).second, 55.0, 45.0)
        val currB = scoreProbSamples(
            splitSamples(probsFor(
                (current["maxP"] ?: 2.0).toInt(),
                (current["maxQ"] ?: 2.0).toInt())).second, 55.0, 45.0)
        return SearchResult(chosen.params, chosen.aBin, candB.first, currB.first,
            candB.second, currB.second, "選參段三向命中率 ${fmt1(chosen.aThree)}%")
    }

    /** 方法二：格點 bigMove × flatBand；八條口訣合計命中率（單條判定未滿 30 次不計）。 */
    private fun searchMantra(bars: List<Bar>, current: Map<String, Double>): SearchResult? {
        if (bars.size < 200) return null
        val cut = (bars.size * WF_SPLIT).toInt()
        val segA = bars.subList(0, cut)
        // 驗證段保留 25 個交易日 lead-in，規則 08 的 20 日前視窗判定方式不變。
        val segB = bars.subList(maxOf(0, cut - 25), bars.size)
        fun aggregate(scores: List<MantraScore>): Pair<Double?, Int> {
            var right = 0
            var wrong = 0
            for (score in scores) {
                if (score.right + score.wrong < 30) continue
                right += score.right
                wrong += score.wrong
            }
            val total = right + wrong
            return (if (total > 0) Math.round(right * 1000.0 / total) / 10.0 else null) to total
        }
        var bestParams: Map<String, Double>? = null
        var bestRate = 0.0
        var bestDist = 0.0
        for (bigMove in listOf(0.8, 1.0, 1.25)) {
            for (flatBand in listOf(0.2, 0.3, 0.4)) {
                val combo = current + mapOf("bigMove" to bigMove, "flatBand" to flatBand)
                val (rate, _) = aggregate(MantraReplay.calculate(segA, bigMove, flatBand))
                if (rate == null) continue
                val dist = MethodParams.paramMoveSize(
                    MethodParams.MethodKey.MANTRA, current, combo).total
                if (bestParams == null || rate > bestRate ||
                    (rate == bestRate && dist < bestDist)
                ) {
                    bestParams = combo
                    bestRate = rate
                    bestDist = dist
                }
            }
        }
        val chosen = bestParams ?: return null
        val candB = aggregate(MantraReplay.calculate(segB,
            chosen["bigMove"] ?: 1.0, chosen["flatBand"] ?: 0.3))
        val currB = aggregate(MantraReplay.calculate(segB,
            current["bigMove"] ?: 1.0, current["flatBand"] ?: 0.3))
        return SearchResult(chosen, bestRate, candB.first, currB.first,
            candB.second, currB.second,
            "口訣以八條合計命中率（對／（對＋錯），單條判定未滿 30 次不計）比較")
    }

    /** 方法六：格點 windowA × windowB × flatBand；兩窗口二元命中率平均計分。 */
    private fun searchWeekly(bars: List<Bar>, current: Map<String, Double>): SearchResult? {
        if (bars.size < 220) return null
        val weeks = weeksOf(bars)
        if (weeks.size < 12) return null
        val asOf = bars.last().date
        val lastWeek = weeks.last()
        fun expectation(end: Int, sessions: Int): Double? {
            val from = end - sessions + 1
            if (from < 0) return null
            val included = weeks.filter { it.lastIndex in from..end }
            if (included.size < 5) return null
            val changes = included.zipWithNext { previous, next ->
                (next.close / previous.close - 1) * 100
            }
            return floor(changes.average() * 100 + 0.5) / 100
        }
        fun samplesFor(windowDays: Int, band: Double): List<DirSample> = buildList {
            for (k in 0 until weeks.size - 1) {
                val week = weeks[k]
                val next = weeks[k + 1]
                if (next == lastWeek && asOf < next.end) continue
                val expected = expectation(week.lastIndex, windowDays) ?: continue
                val actual = floor((next.close / week.close - 1) * 100 * 100 + 0.5) / 100
                add(DirSample(WeeklyExpectation.call(expected, band), actual))
            }
        }
        fun scoreDir(samples: List<DirSample>, band: Double): Triple<Double?, Int, Double?> {
            var binHits = 0
            var binTotal = 0
            var threeHits = 0
            for (sample in samples) {
                if (sample.direction == WeeklyExpectation.call(sample.actual, band)) threeHits++
                if (sample.direction != MarketCall.FLAT) {
                    binTotal++
                    if ((sample.direction == MarketCall.UP && sample.actual > 0) ||
                        (sample.direction == MarketCall.DOWN && sample.actual < 0)
                    ) {
                        binHits++
                    }
                }
            }
            val rate = { hits: Int, total: Int ->
                if (total > 0) Math.round(hits * 1000.0 / total) / 10.0 else null
            }
            return Triple(rate(binHits, binTotal), binTotal, rate(threeHits, samples.size))
        }
        // 單一組合在一段內的分數：兩窗口二元／三向命中率的平均；任一窗口無方向樣本即無效。
        fun comboScore(p: Map<String, Double>, segment: Int): Triple<Double, Double, Int>? {
            val band = p["flatBand"] ?: 0.3
            var binSum = 0.0
            var threeSum = 0.0
            var total = 0
            for (window in listOf(p["windowA"] ?: 60.0, p["windowB"] ?: 120.0)) {
                val split = splitSamples(samplesFor(window.toInt(), band))
                val segSamples = if (segment == 0) split.first else split.second
                val (bin, binTotal, three) = scoreDir(segSamples, band)
                if (bin == null || three == null) return null
                binSum += bin
                threeSum += three
                total += binTotal
            }
            return Triple(
                Math.round(binSum / 2 * 10) / 10.0,
                Math.round(threeSum / 2 * 10) / 10.0,
                total,
            )
        }
        var best: Best? = null
        for (windowA in listOf(40.0, 60.0, 90.0)) {
            for (windowB in listOf(90.0, 120.0, 180.0)) {
                if (windowA >= windowB) continue
                for (flatBand in listOf(0.2, 0.3, 0.45)) {
                    val combo = current + mapOf(
                        "windowA" to windowA,
                        "windowB" to windowB,
                        "flatBand" to flatBand,
                    )
                    val score = comboScore(combo, 0) ?: continue
                    val dist = MethodParams.paramMoveSize(
                        MethodParams.MethodKey.WEEKLY, current, combo).total
                    if (isBetter(score.first, score.second, dist, best)) {
                        best = Best(combo, score.first, score.second, dist)
                    }
                }
            }
        }
        val chosen = best ?: return null
        val candB = comboScore(chosen.params, 1) ?: return null
        val currB = comboScore(current, 1) ?: return null
        return SearchResult(chosen.params, chosen.aBin, candB.first, currB.first,
            candB.third, currB.third, "選參段三向命中率（兩窗口平均）${fmt1(chosen.aThree)}%")
    }

    /** 方法七：EMD 分數先按 (windowDays × maxImfs) 快取，再調 probScale 與門檻。 */
    private fun searchHht(bars: List<Bar>, current: Map<String, Double>): SearchResult? {
        if (bars.size < 200) return null
        val closes = bars.map { it.close }
        val cache = mutableMapOf<String, List<ScoreSample>>()
        fun scoresFor(windowDays: Int, maxImfs: Int): List<ScoreSample> {
            val key = "$windowDays|$maxImfs"
            cache[key]?.let { return it }
            val out = buildList {
                for (i in (bars.size - 90) until bars.size) {
                    val params = mapOf(
                        "windowDays" to windowDays.toDouble(),
                        "maxImfs" to maxImfs.toDouble(),
                        "probScale" to 1.0,
                    )
                    val estimate = HhtForecast.estimate(closes.subList(0, i), params)
                        ?: continue
                    // probScale=1 時機率＝50＋分數（分數落在 ±1 內，不觸及夾取）。
                    add(ScoreSample(estimate.probability - 50.0, dayChangePct(bars, i)))
                }
            }
            cache[key] = out
            return out
        }
        fun toSamples(scores: List<ScoreSample>, scale: Double): List<ProbSample> =
            scores.map { ProbSample((50 + it.score * scale).coerceIn(5.0, 95.0), it.actualChangePct) }
        val configs = listOf(
            140 to 5, 140 to 6, 160 to 5, 160 to 6, 200 to 6,
            (current["windowDays"] ?: 160.0).toInt() to (current["maxImfs"] ?: 6.0).toInt(),
        )
        var best: Best? = null
        for ((windowDays, maxImfs) in configs) {
            val scores = scoresFor(windowDays, maxImfs)
            if (scores.size < 40) continue
            for (scale in listOf(20.0, 30.0, 40.0)) {
                val (a, _) = splitSamples(toSamples(scores, scale))
                for ((up, down) in thresholdPairs(current)) {
                    val (bin, _, three) = scoreProbSamples(a, up, down)
                    if (bin == null) continue
                    val full = current + mapOf(
                        "windowDays" to windowDays.toDouble(),
                        "maxImfs" to maxImfs.toDouble(),
                        "probScale" to scale,
                        "upThreshold" to up,
                        "downThreshold" to down,
                    )
                    val dist = MethodParams.paramMoveSize(
                        MethodParams.MethodKey.HHT, current, full).total
                    if (isBetter(bin, three ?: 0.0, dist, best)) {
                        best = Best(full, bin, three ?: 0.0, dist)
                    }
                }
            }
        }
        val chosen = best ?: return null
        val candScores = scoresFor(
            (chosen.params["windowDays"] ?: 160.0).toInt(),
            (chosen.params["maxImfs"] ?: 6.0).toInt())
        val currScores = scoresFor(
            (current["windowDays"] ?: 160.0).toInt(),
            (current["maxImfs"] ?: 6.0).toInt())
        val candB = scoreProbSamples(
            splitSamples(toSamples(candScores, chosen.params["probScale"] ?: 30.0)).second,
            chosen.params["upThreshold"] ?: 55.0, chosen.params["downThreshold"] ?: 45.0)
        val currB = scoreProbSamples(
            splitSamples(toSamples(currScores, current["probScale"] ?: 30.0)).second,
            current["upThreshold"] ?: 55.0, current["downThreshold"] ?: 45.0)
        return SearchResult(chosen.params, chosen.aBin, candB.first, currB.first,
            candB.second, currB.second, "選參段三向命中率 ${fmt1(chosen.aThree)}%")
    }

    /** 與 WeeklyExpectation.summarize 相同的週五分組（收盤＝該週最後一根日線）。 */
    private fun weeksOf(bars: List<Bar>): List<Week> {
        val friday = TemporalAdjusters.nextOrSame(DayOfWeek.FRIDAY)
        return bars.withIndex().groupBy { it.value.date.with(friday) }.map { (end, sessions) ->
            val last = sessions.last()
            Week(end, last.index, last.value.close)
        }
    }
}
