package app.globalmarketlab.mobile

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import java.time.LocalDate
import kotlin.math.roundToInt

/**
 * 八法共識分析（a75，第 18 項，對照 Space consensus.tsx＋loadConsensus）。
 *
 * 只做等效功能、不發明新東西。與 Space 的差異（皆為本機資料結構使然，
 * 卡面與盤點表都明說）：
 * - 投票五法，不是六法：Android 的 forecast_locks 只有 GP／TECH／ARIMA／
 *   LSTM／HHT 五法有每日方向鎖定；方法8 布林帶在 Android 只有模擬交易
 *   與回測（SimAccounts.BBANDS），沒有每日方向鎖定，故不納入投票；
 *   「六法齊全」改為「五法齊全」。
 * - 方法2 口訣排除（盤中情境文字、沒有單一盤前鎖定方向）；方法6 週頻
 *   另列（本機即時試算，未鎖定、無驗收）。
 * - 方向由鎖定機率＋各法門檻推導（同 MarketStore.gradeForecasts 的門檻
 *   查法：該法參數的 upThreshold／downThreshold，ARIMA／LSTM 用預設
 *   55／45）；驗收由 grade 字串對映（方向對／方向錯／未明確判定）。
 * - 市況用本機加權指數日線（store.bars()）：前一交易日收盤對其 20 日
 *   均線的乖離 > +1% 記多頭、< −1% 記空頭、其餘記盤整；日線不足 20 筆
 *   記未分組。計分沿用 ±0.3% 持平帶。
 * - 全量讀 forecast_locks（forecasts() 只取 100 筆，時間軸不夠用）。
 */

enum class ConsensusDirection(val label: String) { UP("漲"), DOWN("跌"), FLAT("盤整") }

enum class ConsensusOutcome(val label: String) { RIGHT("對"), WRONG("錯"), UNCLEAR("未判") }

enum class ConsensusRegime(val label: String) { BULL("多頭"), BEAR("空頭"), RANGE("盤整") }

data class ConsensusVote(
    val method: ForecastMethod,
    val shortLabel: String,
    val direction: ConsensusDirection?,
    val probability: Double?,
    val outcome: ConsensusOutcome?,
    val actualChangePct: Double?,
)

data class ConsensusDay(
    val date: LocalDate,
    val kind: LockStage,
    val votes: List<ConsensusVote>,
    val voterCount: Int,
    val direction: ConsensusDirection?,
    val count: Int,
    val pct: Double,
    val tied: Boolean,
    val actualChangePct: Double?,
    val outcome: ConsensusOutcome?,
    val regime: ConsensusRegime?,
)

data class ConsensusGroup(
    val voters: Int,
    val bucket: String,
    val label: String,
    val samples: Int,
    val right: Int,
    val wrong: Int,
    val unclear: Int,
    val hitRate: Double?,
    val avgChangePct: Double?,
    val avgAbsChangePct: Double?,
    val insufficient: Boolean,
)

data class ConsensusMethodRegime(
    val method: ForecastMethod,
    val shortLabel: String,
    val samples: Int,
    val right: Int,
    val wrong: Int,
    val unclear: Int,
    val hitRate: Double?,
    val insufficient: Boolean,
)

data class ConsensusRegimeRow(
    val regime: ConsensusRegime,
    val days: Int,
    val insufficient: Boolean,
    val methods: List<ConsensusMethodRegime>,
)

data class ConsensusInventoryRow(
    val label: String,
    val table: String,
    val included: Boolean,
    val reason: String,
    val firstDate: LocalDate?,
    val lastDate: LocalDate?,
    val lockRows: Int?,
    val gradedFinalDays: Int?,
)

data class ConsensusWeeklyRow(
    val windowDays: Int,
    val direction: ConsensusDirection?,
    val expectedPct: Double?,
)

data class ConsensusResult(
    val latest: ConsensusDay?,
    val weeklyTargetFriday: LocalDate?,
    val weeklyRows: List<ConsensusWeeklyRow>,
    val totalDays: Int,
    val intersectionDays: Int,
    val firstDate: LocalDate?,
    val lastDate: LocalDate?,
    val groups: List<ConsensusGroup>,
    val timeline: List<ConsensusDay>,
    val regimes: List<ConsensusRegimeRow>,
    val regimeUnknownDays: Int,
    val inventory: List<ConsensusInventoryRow>,
)

internal object ConsensusAnalysis {
    private val VOTING = listOf(
        ForecastMethod.GP to "法1",
        ForecastMethod.TECH to "法3",
        ForecastMethod.ARIMA to "法4",
        ForecastMethod.LSTM to "法5",
        ForecastMethod.HHT to "法7",
    )
    private const val FLAT_BAND = 0.3
    private val BUCKET_ORDER = listOf("unanimous", "minus-one", "sixty", "split")

    private fun round1(value: Double) = (value * 10).roundToInt() / 10.0
    private fun round2(value: Double) = (value * 100).roundToInt() / 100.0

    private fun directionOf(probability: Double, up: Double, down: Double): ConsensusDirection =
        when {
            probability >= up -> ConsensusDirection.UP
            probability <= down -> ConsensusDirection.DOWN
            else -> ConsensusDirection.FLAT
        }

    private fun outcomeOf(grade: String?): ConsensusOutcome? = when (grade) {
        "方向對" -> ConsensusOutcome.RIGHT
        "方向錯" -> ConsensusOutcome.WRONG
        "未明確判定" -> ConsensusOutcome.UNCLEAR
        else -> null
    }

    private fun gradeOutcome(call: ConsensusDirection, actualChangePct: Double): ConsensusOutcome {
        val actual = WeeklyExpectation.call(actualChangePct, FLAT_BAND)
        val actualDir = when (actual) {
            MarketCall.UP -> ConsensusDirection.UP
            MarketCall.DOWN -> ConsensusDirection.DOWN
            MarketCall.FLAT -> ConsensusDirection.FLAT
        }
        return when {
            call == actualDir -> ConsensusOutcome.RIGHT
            call == ConsensusDirection.FLAT || actualDir == ConsensusDirection.FLAT -> ConsensusOutcome.UNCLEAR
            else -> ConsensusOutcome.WRONG
        }
    }

    private fun consensusOf(votes: List<ConsensusVote>): Triple<ConsensusDirection?, Int, Boolean> {
        var up = 0
        var down = 0
        var flat = 0
        for (v in votes) when (v.direction) {
            ConsensusDirection.UP -> up++
            ConsensusDirection.DOWN -> down++
            ConsensusDirection.FLAT -> flat++
            null -> Unit
        }
        val top = maxOf(up, down, flat)
        val leaders = listOf(
            ConsensusDirection.UP to up,
            ConsensusDirection.DOWN to down,
            ConsensusDirection.FLAT to flat,
        ).filter { it.second == top }.map { it.first }
        return Triple(if (leaders.size == 1) leaders[0] else null, top, leaders.size > 1)
    }

    private fun consensusPct(count: Int, voters: Int): Double =
        if (voters > 0) round1(count * 100.0 / voters) else 0.0

    private fun bucket(voters: Int, topCount: Int, tied: Boolean): Pair<String, String> = when {
        tied || topCount * 1.0 / voters < 0.6 -> "split" to "分歧（多數未達六成或並列）"
        topCount == voters -> "unanimous" to "全體一致"
        topCount == voters - 1 -> "minus-one" to "少一票"
        else -> "sixty" to "六成以上（未達少一票）"
    }

    private fun regimeOf(bars: List<Bar>, date: LocalDate): ConsensusRegime? {
        val idx = bars.indexOfFirst { it.date >= date }
        val priorIdx = if (idx == -1) bars.lastIndex else idx - 1
        if (priorIdx < 19) return null
        val prior = bars[priorIdx]
        if (prior.date >= date) return null
        val window = bars.subList(priorIdx - 19, priorIdx + 1)
        if (window.size < 20) return null
        val ma20 = window.sumOf { it.close } / 20
        val bias = (prior.close / ma20 - 1) * 100
        return when {
            bias > 1 -> ConsensusRegime.BULL
            bias < -1 -> ConsensusRegime.BEAR
            else -> ConsensusRegime.RANGE
        }
    }

    fun compute(store: MarketStore): ConsensusResult {
        val locks = store.forecastLocksAll()
        val bars = store.bars()
        val params = store.methodParams()
        val thresholds = { method: ForecastMethod ->
            val key = MethodParams.MethodKey.entries.firstOrNull { it.name == method.name }
            val methodParams = key?.let { params[it] }
            (methodParams?.get("upThreshold") ?: 55.0) to (methodParams?.get("downThreshold") ?: 45.0)
        }
        val voteOf = { method: ForecastMethod, lock: ForecastLock? ->
            val (up, down) = thresholds(method)
            ConsensusVote(
                method = method,
                shortLabel = VOTING.first { it.first == method }.second,
                direction = lock?.let { directionOf(it.probability, up, down) },
                probability = lock?.probability,
                outcome = lock?.let { outcomeOf(it.grade) },
                actualChangePct = lock?.actual,
            )
        }
        val votesFor = { date: LocalDate, stage: LockStage ->
            VOTING.map { (method, _) ->
                voteOf(method, locks.firstOrNull { it.method == method && it.target == date && it.stage == stage })
            }
        }

        // 已驗收定案日：至少一法有已驗收的定案鎖定。
        val gradedDates = locks
            .filter { it.stage == LockStage.FINAL && it.grade != null }
            .map { it.target }.distinct().sorted()
        val gradedDays = gradedDates.map { date ->
            val votes = votesFor(date, LockStage.FINAL)
                .filter { it.outcome != null && it.direction != null }
            val (direction, count, tied) = consensusOf(votes)
            val actual = votes.firstOrNull { it.actualChangePct != null }?.actualChangePct
            ConsensusDay(
                date = date,
                kind = LockStage.FINAL,
                votes = votesFor(date, LockStage.FINAL),
                voterCount = votes.size,
                direction = direction,
                count = count,
                pct = consensusPct(count, votes.size),
                tied = tied,
                actualChangePct = actual,
                outcome = if (direction == null || actual == null) ConsensusOutcome.UNCLEAR
                    else gradeOutcome(direction, actual),
                regime = regimeOf(bars, date),
            )
        }

        val groupMap = linkedMapOf<String, MutableList<ConsensusDay>>()
        val groupMeta = mutableMapOf<String, Pair<Int, Pair<String, String>>>()
        for (day in gradedDays) {
            val (key, label) = bucket(day.voterCount, day.count, day.tied)
            val mapKey = "${day.voterCount}|$key"
            groupMap.getOrPut(mapKey) { mutableListOf() }.add(day)
            groupMeta[mapKey] = day.voterCount to (key to label)
        }
        val groups = groupMap.keys
            .sortedWith(compareByDescending<String> { groupMeta.getValue(it).first }
                .thenBy { BUCKET_ORDER.indexOf(groupMeta.getValue(it).second.first) })
            .map { key ->
                val days = groupMap.getValue(key)
                val (voters, bucketInfo) = groupMeta.getValue(key)
                val right = days.count { it.outcome == ConsensusOutcome.RIGHT }
                val wrong = days.count { it.outcome == ConsensusOutcome.WRONG }
                val actuals = days.mapNotNull { it.actualChangePct }
                ConsensusGroup(
                    voters = voters,
                    bucket = bucketInfo.first,
                    label = bucketInfo.second,
                    samples = days.size,
                    right = right,
                    wrong = wrong,
                    unclear = days.size - right - wrong,
                    hitRate = if (days.isNotEmpty()) round1(right * 100.0 / days.size) else null,
                    avgChangePct = if (actuals.isNotEmpty()) round2(actuals.average()) else null,
                    avgAbsChangePct = if (actuals.isNotEmpty()) round2(actuals.sumOf { kotlin.math.abs(it) } / actuals.size) else null,
                    insufficient = days.size < 20,
                )
            }

        // 最新鎖定日（已驗收或未驗收皆計）：定案優先於初估。
        val allDates = locks.map { it.target }.distinct().sorted()
        val latestDate = allDates.lastOrNull()
        val latest: ConsensusDay? = latestDate?.let { date ->
            val kind = if (locks.any { it.target == date && it.stage == LockStage.FINAL }) LockStage.FINAL
                else LockStage.PREVIEW
            val allVotes = votesFor(date, kind)
            val present = allVotes.filter { it.direction != null }
            val (direction, count, tied) = consensusOf(present)
            ConsensusDay(
                date = date,
                kind = kind,
                votes = allVotes,
                voterCount = present.size,
                direction = direction,
                count = count,
                pct = consensusPct(count, present.size),
                tied = tied,
                actualChangePct = null,
                outcome = null,
                regime = regimeOf(bars, date),
            )
        }

        val timeline = (gradedDays + listOfNotNull(
            latest?.takeIf { it.date !in gradedDates },
        )).sortedByDescending { it.date }.take(30)

        val regimes = ConsensusRegime.entries.map { regime ->
            val days = gradedDays.filter { it.regime == regime }
            ConsensusRegimeRow(
                regime = regime,
                days = days.size,
                insufficient = days.size < 20,
                methods = VOTING.map { (method, short) ->
                    val rows = days.flatMap { d -> d.votes.filter { it.method == method && it.outcome != null } }
                    val right = rows.count { it.outcome == ConsensusOutcome.RIGHT }
                    val wrong = rows.count { it.outcome == ConsensusOutcome.WRONG }
                    ConsensusMethodRegime(
                        method = method,
                        shortLabel = short,
                        samples = rows.size,
                        right = right,
                        wrong = wrong,
                        unclear = rows.size - right - wrong,
                        hitRate = if (rows.isNotEmpty()) round1(right * 100.0 / rows.size) else null,
                        insufficient = rows.size < 20,
                    )
                },
            )
        }

        val inventory = buildList {
            for ((method, _) in VOTING) {
                val rows = locks.filter { it.method == method }
                add(ConsensusInventoryRow(
                    label = method.title,
                    table = "forecast_locks",
                    included = true,
                    reason = "每日定案鎖定方向＋收盤計分，納入日共識投票",
                    firstDate = rows.minOfOrNull { it.target },
                    lastDate = rows.maxOfOrNull { it.target },
                    lockRows = rows.size,
                    gradedFinalDays = rows.count { it.stage == LockStage.FINAL && it.grade != null },
                ))
                if (method == ForecastMethod.GP) {
                    add(ConsensusInventoryRow(
                        label = "方法2・口訣預測",
                        table = "口訣重播（本機日線）",
                        included = false,
                        reason = "盤中情境判斷的文字紀錄，沒有單一盤前鎖定方向；納入投票會混入盤中已發生的走勢，故排除",
                        firstDate = null,
                        lastDate = null,
                        lockRows = null,
                        gradedFinalDays = null,
                    ))
                }
                if (method == ForecastMethod.LSTM) {
                    add(ConsensusInventoryRow(
                        label = "方法6・週期望值預測",
                        table = "週期望值試算（本機日線）",
                        included = false,
                        reason = "週頻率（每週五鎖定下週方向），不併入日共識，另列本週預測",
                        firstDate = null,
                        lastDate = null,
                        lockRows = null,
                        gradedFinalDays = null,
                    ))
                }
            }
            add(ConsensusInventoryRow(
                label = "方法8・布林帶均值回歸",
                table = "—（無每日鎖定）",
                included = false,
                reason = "Android 方法8 只有模擬交易與回測，沒有每日方向鎖定紀錄，故不納入本機共識投票",
                firstDate = null,
                lastDate = null,
                lockRows = null,
                gradedFinalDays = null,
            ))
        }

        val weeklyParams = params[MethodParams.MethodKey.WEEKLY]
            ?: MethodParams.defaults(MethodParams.MethodKey.WEEKLY)
        val weekly = WeeklyExpectation.summarize(
            bars,
            (weeklyParams["windowA"] ?: 60.0).toInt(),
            (weeklyParams["windowB"] ?: 120.0).toInt(),
            weeklyParams["flatBand"] ?: 0.3,
        )
        val weeklyRows = weekly?.scores?.map { score ->
            val expected = score.expectedPct
            ConsensusWeeklyRow(
                windowDays = score.sessions,
                direction = expected?.let {
                    when (WeeklyExpectation.call(it, weeklyParams["flatBand"] ?: 0.3)) {
                        MarketCall.UP -> ConsensusDirection.UP
                        MarketCall.DOWN -> ConsensusDirection.DOWN
                        MarketCall.FLAT -> ConsensusDirection.FLAT
                    }
                },
                expectedPct = expected,
            )
        }.orEmpty()

        return ConsensusResult(
            latest = latest,
            weeklyTargetFriday = weekly?.targetFriday,
            weeklyRows = weeklyRows,
            totalDays = gradedDays.size,
            intersectionDays = gradedDays.count { it.voterCount == VOTING.size },
            firstDate = gradedDates.firstOrNull(),
            lastDate = gradedDates.lastOrNull(),
            groups = groups,
            timeline = timeline,
            regimes = regimes,
            regimeUnknownDays = gradedDays.count { it.regime == null },
            inventory = inventory,
        )
    }

    fun consensusText(day: ConsensusDay): String {
        if (day.voterCount == 0) return "尚無投票"
        if (day.tied || day.direction == null) return "並列（最高 ${day.count}／${day.voterCount} 票）"
        return "${day.count}／${day.voterCount} 票${day.direction.label}（${day.pct}%）"
    }
}

// --- 呈現 ---------------------------------------------------------------------

private fun voteLine(votes: List<ConsensusVote>, activity: MainActivity): String =
    votes.joinToString(" · ") { v ->
        val dir = v.direction?.label ?: "—"
        val prob = v.probability?.let { " ${activity.fmt(it)}%" }.orEmpty()
        "${v.shortLabel} $dir$prob"
    }

private fun pctText(value: Double?, activity: MainActivity): String =
    value?.let { activity.pct(it) } ?: "—"

@Composable
fun ConsensusSection(activity: MainActivity) {
    val store = activity.store
    val result = ConsensusAnalysis.compute(store)
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val primary = MaterialTheme.colorScheme.onSurface

    AppCard("八法共識") {
        Text(
            "日共識由五種日頻方法投票（方法1／3／4／5／7 的定案鎖定）；方法2 口訣是盤中情境文字、" +
                "沒有單一盤前鎖定方向，方法6 是週頻，兩者不併入日共識（盤點見下方）。方法8 布林帶在 " +
                "Android 沒有每日方向鎖定，不納入本機投票。計分沿用既有規則：實際漲跌 ±0.3% 內記盤整，" +
                "任一邊盤整記未明確判定。",
            fontSize = 14.sp,
            color = muted,
        )
    }
    if (result.latest == null) {
        AppCard("尚無鎖定紀錄") {
            Text("本機尚無任何方法的方向鎖定，統計待累積。", fontSize = 15.sp, color = muted)
        }
        return
    }
    val groups = result.groups
    val ranked = groups.filter { it.hitRate != null }
    val strongest = ranked.maxByOrNull { it.hitRate ?: 0.0 }
    val weakest = ranked.minByOrNull { it.hitRate ?: 100.0 }
    if (result.totalDays > 0 && strongest != null && weakest != null) {
        AppCard("共識摘要") {
            Text(
                "目前已驗證共識日共 ${result.totalDays} 日" +
                    "（${result.firstDate}～${result.lastDate}，五法齊全 ${result.intersectionDays} 日）。" +
                    "命中率最高的是「${strongest.voters} 法・${strongest.label}」" +
                    "${strongest.hitRate}%（${strongest.samples} 日），最低的是「${weakest.voters} 法・${weakest.label}」" +
                    "${weakest.hitRate}%（${weakest.samples} 日）" +
                    if (groups.all { it.insufficient }) "；每一組都還在樣本不足（<20 日）階段，數字只能當累積觀察，不能下結論。" else "。",
                fontSize = 14.sp,
                color = primary,
            )
        }
    }
    result.latest.let { latest ->
        AppCard("最新鎖定共識（目標日 ${latest.date}・${if (latest.kind == LockStage.FINAL) "定案 07:30 版" else "初估 21:30 版"}）") {
            Text(
                "共識：${ConsensusAnalysis.consensusText(latest)}",
                fontSize = 15.sp,
                color = primary,
                fontWeight = FontWeight.Bold,
            )
            Text(voteLine(latest.votes, activity), fontSize = 14.sp, color = muted)
            Text("票面數字為各法鎖定的上漲機率；尚未驗收，收盤後計分。", fontSize = 13.sp, color = muted)
        }
    }
    if (result.weeklyTargetFriday != null) {
        AppCard("方法6・週期望值（週頻，另列）") {
            Text(
                "目標週至 ${result.weeklyTargetFriday}，" +
                    result.weeklyRows.joinToString("、") { row ->
                        val dir = row.direction?.label ?: "—"
                        val exp = row.expectedPct?.let { activity.pct(it) } ?: "資料不足"
                        "${row.windowDays} 日窗$dir（期望 $exp）"
                    } + "。其他方法沒有週方向紀錄，不湊週共識。本週預測為本機即時試算，未鎖定、尚無驗收。",
                fontSize = 14.sp,
                color = muted,
            )
        }
    }
    AppCard("共識統計（已驗證定案日）") {
        if (groups.isEmpty()) {
            Text("尚無已驗證的定案鎖定日，統計待累積。", fontSize = 15.sp, color = muted)
        } else {
            groups.forEach { g ->
                Text(
                    "${g.voters} 法・${g.label}${if (g.insufficient) "（樣本不足）" else ""}：樣本 ${g.samples} 日，" +
                        "對／錯／未判 ${g.right}／${g.wrong}／${g.unclear}，" +
                        "命中率 ${g.hitRate?.let { "$it%" } ?: "—"}，" +
                        "實際平均漲跌 ${pctText(g.avgChangePct, activity)}，" +
                        "平均絕對漲跌 ${pctText(g.avgAbsChangePct, activity)}",
                    fontSize = 14.sp,
                    color = primary,
                )
            }
            Text(
                "命中率＝共識方向對÷全部樣本日（三向口徑，未判不剔除）；方法7 較晚加入，早期日期投票法數較少，" +
                    "故按法數分開分組。總樣本 ${result.totalDays} 日＝各法已驗證定案日的聯集，其中五法齊全（交集）${result.intersectionDays} 日。",
                fontSize = 13.sp,
                color = muted,
            )
        }
    }
    AppCard("每日共識時間軸（最近 ${result.timeline.size} 個鎖定日）") {
        if (result.timeline.isEmpty()) {
            Text("尚無鎖定日。", fontSize = 15.sp, color = muted)
        } else {
            result.timeline.forEach { day ->
                val regime = day.regime?.let { "・${it.label}市況" }.orEmpty()
                val outcome = day.outcome?.let {
                    " · 實際 ${pctText(day.actualChangePct, activity)} · ${it.label}"
                } ?: " · 未判"
                Text(
                    "${day.date}（${if (day.kind == LockStage.FINAL) "定案" else "初估"}$regime）：${ConsensusAnalysis.consensusText(day)}$outcome",
                    fontSize = 14.sp,
                    color = primary,
                    fontWeight = FontWeight.Bold,
                )
                Text(voteLine(day.votes, activity), fontSize = 13.sp, color = muted)
            }
            Text(
                "「—」表示該法當日尚無鎖定；鎖定紀錄自 2026-11-30 起累積，" +
                    "未滿 30 日就列實際有的日數。",
                fontSize = 13.sp,
                color = muted,
            )
        }
    }
    AppCard("市況適配（各法命中率）") {
        Text(
            "市況定義（只用目標日前一交易日收盤時已知的資料）：前一交易日收盤對其 20 日均線的乖離 > +1% 記多頭、" +
                "< −1% 記空頭、其餘記盤整。命中率為三向口徑（對÷全部樣本），樣本 < 20 標示樣本不足。" +
                if (result.regimeUnknownDays > 0) "另有 ${result.regimeUnknownDays} 日因指數歷史不足未分組。" else "",
            fontSize = 13.sp,
            color = muted,
        )
        result.regimes.forEach { row ->
            Text(
                "${row.regime.label}（${row.days} 日）${if (row.insufficient) "・樣本不足" else ""}：" +
                    row.methods.joinToString(" · ") { m ->
                        if (m.samples == 0) "${m.shortLabel} —"
                        else "${m.shortLabel} ${m.hitRate?.let { "$it%" } ?: "—"}（${m.right}／${m.samples}${if (m.insufficient) "・樣本不足" else ""}）"
                    },
                fontSize = 14.sp,
                color = primary,
            )
        }
        Text("欄位為方法1／3／4／5／7；格內小字為對／樣本日數。", fontSize = 13.sp, color = muted)
    }
    AppCard("資料盤點（八法鎖定與計分紀錄）") {
        result.inventory.forEach { row ->
            Text(
                "${row.label}：${row.table} · ${row.firstDate?.let { "$it～${row.lastDate}" } ?: "—"} · " +
                    "鎖定 ${row.lockRows?.toString() ?: "—"} 列 · 已驗證 ${row.gradedFinalDays?.toString() ?: "—"} · " +
                    "${if (row.included) "納入" else "排除"}（${row.reason}）",
                fontSize = 14.sp,
                color = primary,
            )
        }
        Text(
            "鎖定列數含初估與定案；「已驗證」對日頻方法為已計分的定案日數；方法2／方法6／方法8 在本機沒有鎖定表，計數記「—」。",
            fontSize = 13.sp,
            color = muted,
        )
    }
}
