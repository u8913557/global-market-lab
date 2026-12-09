package app.globalmarketlab.mobile

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.YearMonth

/**
 * 成績頁（對照 MainActivity.scores()／mantraScores()／lockedScores()／
 * autoOptimizationSection()／methodParamsPanel()／stockWeeklyScoresSection()，
 * 以及 ScoresEnhance.kt 的個股方法六成績）。
 *
 * 注意：舊版 autoOptimizationSection() 讀的是 `proposal.createdAt`，
 * 但 ParamOptimizer.PendingProposal 並沒有這個欄位（只有 `at`，
 * 由 MarketStore.MethodParamProposal.createdAt 轉來）；這裡改用
 * `proposal.at`，顯示的「提出時間」內容不變。
 */
@Composable
fun ScoresPage(activity: MainActivity) {
    val store = activity.store
    val busy = activity.busy
    val scoreMethod = activity.scoreMethod
    val primary = MaterialTheme.colorScheme.onSurface
    val muted = MaterialTheme.colorScheme.onSurfaceVariant

    val choices = listOf(
        ForecastMethod.GP.title, "方法 2・口訣歷史驗收",
        ForecastMethod.TECH.title, ForecastMethod.ARIMA.title, ForecastMethod.LSTM.title,
        "方法 6・週期望值", ForecastMethod.HHT.title, SimAccounts.SimAccountKey.BBANDS.label,
    )
    val lockedMethod: ForecastMethod? = when (scoreMethod) {
        0 -> ForecastMethod.GP
        2 -> ForecastMethod.TECH
        3 -> ForecastMethod.ARIMA
        4 -> ForecastMethod.LSTM
        6 -> ForecastMethod.HHT
        else -> null
    }
    val panelMethod: MethodParams.MethodKey? = when (scoreMethod) {
        0 -> MethodParams.MethodKey.GP
        1 -> MethodParams.MethodKey.MANTRA
        2 -> MethodParams.MethodKey.TECH
        3 -> MethodParams.MethodKey.ARIMA
        4 -> MethodParams.MethodKey.LSTM
        5 -> MethodParams.MethodKey.WEEKLY
        6 -> MethodParams.MethodKey.HHT
        else -> null
    }
    val panelDefs = panelMethod?.let { MethodParams.defs(it) } ?: emptyList()
    val panelCurrent = panelMethod?.let { store.methodParams()[it] ?: MethodParams.defaults(it) }
        ?: emptyMap()
    var paramTexts by remember(panelMethod) {
        mutableStateOf(
            panelDefs.associate { def ->
                def.key to MethodParams.formatParam(panelCurrent[def.key] ?: def.def, def.decimals)
            },
        )
    }
    var expandedDetails by remember { mutableStateOf(setOf<String>()) }

    // 方法五 AI 端點對話框（舊版 editForecastAi() 的 Compose 版）。
    val aiConfigured: SyncLogin? =
        if (lockedMethod == ForecastMethod.LSTM) {
            runCatching { ForecastAi.credentials(activity).read() }.getOrNull()
        } else {
            null
        }
    var aiDialog by remember { mutableStateOf(false) }
    var aiAddress by remember { mutableStateOf("") }
    var aiModel by remember { mutableStateOf("") }
    var aiToken by remember { mutableStateOf("") }
    var aiError by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(activity.appState.scrollState)
            .padding(16.dp, 12.dp, 16.dp, 24.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        SectionTitle("成績")
        AppDropdown(
            label = "",
            options = choices,
            selectedIndex = scoreMethod,
            onSelected = { if (!busy && it != scoreMethod) activity.scoreMethod = it },
            modifier = Modifier.fillMaxWidth(),
        )

        // 參數自動優化區（舊版 autoOptimizationSection()）。
        val optNotes = ParamOptimizer.lastRunNotes(activity)
        val proposals = ParamOptimizer.pendingProposals(activity)
        AppCard("參數自動優化") {
            Text(
                "每週一早上自動跑一次 walk-forward；鎖定資料未滿 20 個交易日的方法不調整，大幅變動列待確認提案、小幅自動套用。方法五 LSTM 無法回放歷史，自動優化不適用。",
                fontSize = 14.sp,
                color = muted,
            )
            optNotes.forEach { (_, note) ->
                Text(note, fontSize = 14.sp, color = primary)
            }
            if (proposals.isEmpty()) {
                Text("目前沒有待確認提案。", fontSize = 14.sp, color = muted)
            }
        }
        PrimaryButton(
            text = "手動執行參數自動優化",
            onClick = {
                if (!busy) {
                    activity.runTask("正在執行參數自動優化（walk-forward）…") {
                        val results = ParamOptimizer.runAutoOptimization(activity.applicationContext)
                        val applied = results.count { it.status == ParamOptimizer.OptimizeStatus.APPLIED }
                        val pending = results.count { it.status == ParamOptimizer.OptimizeStatus.PENDING }
                        val changed = results.filter { it.status != ParamOptimizer.OptimizeStatus.NOCHANGE }
                        "自動優化完成：${applied} 法已套用、${pending} 法待確認。" +
                            if (changed.isNotEmpty()) changed.joinToString("；") { it.note } else "各方法皆無變動。"
                    }
                }
            },
            modifier = Modifier.fillMaxWidth(),
        )
        proposals.forEach { (method, proposal) ->
            val current = store.methodParams()[method] ?: MethodParams.defaults(method)
            val diffs = MethodParams.diffLines(method, current, proposal.params)
            AppCard("${method.label} · 待確認提案") {
                Text("提出時間 ${proposal.at.take(10)}", fontSize = 14.sp, color = muted)
                if (diffs.isNotEmpty()) {
                    Text(diffs.joinToString("；"), fontSize = 15.sp, color = primary)
                }
                if (proposal.note.isNotEmpty()) {
                    Text(proposal.note, fontSize = 14.sp, color = primary)
                }
            }
            PrimaryButton(
                text = "核准${method.label}提案",
                onClick = {
                    if (!busy) {
                        activity.confirm(
                            "核准提案？",
                            "將套用${method.label}的新參數" +
                                (if (diffs.isNotEmpty()) "：" + diffs.joinToString("；") else "") +
                                "，並寫入調整紀錄。",
                        ) {
                            activity.runTask("正在套用提案…") {
                                if (ParamOptimizer.applyPendingProposal(activity.applicationContext, method)) {
                                    "已核准並套用${method.label}提案。"
                                } else {
                                    "提案已不存在。"
                                }
                            }
                        }
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )
            PrimaryButton(
                text = "拒絕${method.label}提案",
                onClick = {
                    if (!busy) {
                        activity.confirm(
                            "拒絕提案？",
                            "保留${method.label}現行參數，不套用提案，拒絕會寫入調整紀錄。",
                        ) {
                            activity.runTask("正在拒絕提案…") {
                                if (ParamOptimizer.discardPendingProposal(activity.applicationContext, method)) {
                                    "已拒絕${method.label}提案，保留現行參數。"
                                } else {
                                    "提案已不存在。"
                                }
                            }
                        }
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )
        }

        when (scoreMethod) {
            1 -> {
                // 口訣歷史評分（舊版 mantraScores()）。
                val bars = store.bars()
                val complete = bars.count { it.high != null && it.low != null }
                AppCard("方法二・口訣歷史驗收") {
                    Text("用日線開高低收重播 8 則口訣 · 完整日線 $complete 筆", fontSize = 14.sp, color = muted)
                    Text("以開盤和當日高低近似盤中觀察，持平帶 ±0.3%。", fontSize = 13.sp, color = muted)
                }
                PrimaryButton(
                    text = "下載口訣回測日線",
                    onClick = {
                        if (!busy) {
                            activity.runTask("正在下載加權指數日線…") {
                                val month = YearMonth.from(taipeiToday())
                                MarketSync.loadIndex(store, month.minusMonths(13), month, requireExtremes = true)
                                "口訣回測日線已更新。"
                            }
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
                val mantraParams = store.methodParams()[MethodParams.MethodKey.MANTRA]
                    ?: MethodParams.defaults(MethodParams.MethodKey.MANTRA)
                MantraReplay.calculate(
                    bars,
                    mantraParams["bigMove"] ?: 1.0,
                    mantraParams["flatBand"] ?: 0.3,
                ).forEachIndexed { index, entry ->
                    AppCard("${(index + 1).toString().padStart(2, '0')} · ${entry.rule}") {
                        val hitRate = entry.hitRate?.let { "${activity.fmt(it)}%" } ?: "—"
                        Text(
                            "命中率 $hitRate · 對 ${entry.right} · 錯 ${entry.wrong} · 未明確 ${entry.unclear}",
                            fontSize = 15.sp,
                            color = primary,
                        )
                    }
                }
            }
            0, 2, 3, 4, 6 -> {
                // 大盤各方法鎖定成績（舊版 lockedScores()）。
                val method = requireNotNull(lockedMethod)
                val records = store.forecasts().filter { it.method == method }
                AppCard(method.title) {
                    Text("台北時間 21:30 初估 · 07:30 定案", fontSize = 15.sp, color = muted)
                    Text("Android 排程可能延後。若超過鎖定時段，該次保持空白。", fontSize = 13.sp, color = muted)
                    val graded = records.filter { it.grade != null }
                    if (graded.isNotEmpty()) {
                        Text(
                            "已驗收 ${graded.size} 筆 · 方向對 ${graded.count { it.grade == "方向對" }} 筆",
                            fontSize = 15.sp,
                            color = primary,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
                if (method == ForecastMethod.LSTM) {
                    AppCard("自訂 AI 推論端點") {
                        Text(
                            if (aiConfigured == null) "設定後才會執行方法五。" else "已設定模型 ${aiConfigured.username}",
                            fontSize = 15.sp,
                            color = muted,
                        )
                        Text("只送出公開指數與籌碼資料。", fontSize = 13.sp, color = muted)
                        OutlineButton(
                            text = "設定 AI 端點",
                            onClick = {
                                aiAddress = aiConfigured?.address.orEmpty()
                                aiModel = aiConfigured?.username.orEmpty()
                                aiToken = ""
                                aiError = null
                                aiDialog = true
                            },
                        )
                        if (aiConfigured != null) {
                            OutlineButton(
                                text = "移除 AI 設定",
                                onClick = {
                                    activity.confirm("移除 AI 端點？", "方法五將停止發送新推論請求。") {
                                        activity.runTask("正在移除…") {
                                            ForecastAi.credentials(activity.applicationContext).forget()
                                            "已移除手機上的 AI 端點與金鑰。"
                                        }
                                    }
                                },
                            )
                        }
                    }
                }
                val methodKey = when (method) {
                    ForecastMethod.GP -> MethodParams.MethodKey.GP
                    ForecastMethod.TECH -> MethodParams.MethodKey.TECH
                    ForecastMethod.ARIMA -> MethodParams.MethodKey.ARIMA
                    ForecastMethod.LSTM -> MethodParams.MethodKey.LSTM
                    ForecastMethod.HHT -> MethodParams.MethodKey.HHT
                }
                // 七法方法參數面板（舊版 methodParamsPanel()；與下方口訣／方法六共用同一份 paramTexts 狀態）。
                if (panelMethod != null) {
                    AppCard("${panelMethod.label} · 參數") {
                        Text(panelMethod.note, fontSize = 14.sp, color = muted)
                        panelDefs.forEach { def ->
                            Text(
                                "${def.label}（${MethodParams.formatParam(def.min, def.decimals)}–${MethodParams.formatParam(def.max, def.decimals)}）",
                                fontSize = 14.sp,
                                color = muted,
                            )
                            AppTextField(
                                value = paramTexts[def.key].orEmpty(),
                                onValueChange = { paramTexts = paramTexts + (def.key to it) },
                                label = def.label,
                                keyboardType = KeyboardType.Decimal,
                            )
                        }
                        Text("新參數只影響之後的預測、試算與鎖定，已鎖定的成績紀錄不重算。", fontSize = 14.sp, color = muted)
                    }
                    PrimaryButton(
                        text = "儲存${panelMethod.label}參數",
                        onClick = {
                            if (!busy) {
                                val texts = panelDefs.associate { it.key to paramTexts[it.key].orEmpty() }
                                val (parsed, error) = MethodParams.tryParse(panelMethod, texts)
                                if (error != null) {
                                    activity.showStatus(error)
                                } else {
                                    val input = panelDefs.associate {
                                        it.key to (texts.getValue(it.key).trim().toDoubleOrNull() ?: it.def)
                                    }
                                    val saved = store.saveMethodParams(panelMethod, requireNotNull(parsed))
                                    val diffs = MethodParams.diffLines(panelMethod, panelCurrent, saved)
                                    val clamped = MethodParams.clampedNotes(panelMethod, input, saved)
                                    activity.showStatus(
                                        "已儲存${panelMethod.label}參數" +
                                            (if (diffs.isNotEmpty()) "：" + diffs.joinToString("；") else "（無變動）") +
                                            (if (clamped.isNotEmpty()) "；" + clamped.joinToString("；") else "") +
                                            "，之後的預測用新參數計算。",
                                    )
                                    activity.appState.refresh()
                                }
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    PrimaryButton(
                        text = "恢復${panelMethod.label}預設參數",
                        onClick = {
                            if (!busy) {
                                store.saveMethodParams(panelMethod, MethodParams.defaults(panelMethod), note = "恢復預設")
                                activity.showStatus("已恢復${panelMethod.label}預設參數。")
                                activity.appState.refresh()
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    val log = store.methodParamLog(panelMethod, 5)
                    if (log.isNotEmpty()) {
                        AppCard("${panelMethod.label} · 調整紀錄") {
                            log.forEach { entry ->
                                val diffs = MethodParams.diffLines(panelMethod, entry.before, entry.after)
                                Text(
                                    "${entry.changedAt.take(10)} · ${entry.source}" +
                                        (if (diffs.isNotEmpty()) "：" + diffs.joinToString("；") else "：無變動") +
                                        (if (entry.note.isNotEmpty()) "（${entry.note}）" else ""),
                                    fontSize = 14.sp,
                                    color = primary,
                                )
                            }
                        }
                    }
                }
                PrimaryButton(
                    text = "檢查本機鎖定",
                    onClick = {
                        if (!busy) {
                            activity.runTask("正在檢查交易日和公開訊號…") {
                                ForecastRuns.run(activity.applicationContext)
                            }
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
                records.take(20).forEach { record ->
                    val thresholds = store.methodParams()[methodKey]
                    val call = ForecastEngine.call(
                        record.probability,
                        thresholds?.get("upThreshold") ?: 55.0,
                        thresholds?.get("downThreshold") ?: 45.0,
                    )
                    val recordKey = "${record.target}|${record.stage}"
                    val detailsExpanded = recordKey in expandedDetails
                    AppCard("${record.target} · ${record.stage.title}") {
                        Text(
                            "${call.label} · 上漲機率 ${activity.fmt(record.probability)}%",
                            fontSize = 19.sp,
                            fontWeight = FontWeight.Bold,
                            color = trendColor(if (call == MarketCall.FLAT) 0.0 else record.probability - 50),
                        )
                        Text(
                            "基準日 ${record.asOf} · ${record.recordedAt.toLocalTime().toString().take(5)} 寫入",
                            fontSize = 13.sp,
                            color = muted,
                        )
                        if (record.actual != null) {
                            Text(
                                "實際 ${activity.pct(record.actual)} · ${record.grade}",
                                fontSize = 14.sp,
                                color = muted,
                            )
                        }
                        OutlineButton(
                            text = "訊號明細",
                            onClick = {
                                expandedDetails = if (detailsExpanded) {
                                    expandedDetails - recordKey
                                } else {
                                    expandedDetails + recordKey
                                }
                            },
                        )
                        if (detailsExpanded) {
                            Text(record.details, fontSize = 13.sp, color = muted)
                        }
                    }
                }
            }

            7 -> {
                val key = SimAccounts.SimAccountKey.BBANDS
                val report = store.backtestMultiRuns().firstOrNull { it.code == "0050" &&
                    it.strategy == BacktestMulti.BtStrategy.BBANDS.label }
                val state = store.simAccounts().firstOrNull { it.key == key }
                val price = store.quote("0050")?.close
                AppCard(key.label) {
                    Text("0050 布林帶策略與買進持有基準比較")
                    if (report == null) Text("尚無 0050 布林帶回測紀錄。")
                    else {
                        Text("${report.fromDay} ～ ${report.toDay} · ${report.trades} 筆交易")
                        Text("策略 ${report.returnPct?.let(activity::pct) ?: "—"} · 買進持有 ${report.benchmarkPct?.let(activity::pct) ?: "—"}")
                    }
                    if (state != null) {
                        val prices = price?.let { mapOf("0050" to it) }.orEmpty()
                        Text("本期模擬報酬 ${activity.pct(state.returnPct(prices))} · ${state.tradeCount} 筆交易")
                    }
                    OutlineButton("前往回測", onClick = { activity.open(Page.BACKTEST) })
                    OutlineButton("前往模擬交易", onClick = { activity.open(Page.PAPER) })
                }
            }

            else -> {
                // 方法六・週期望值（舊版 scores() 的 scoreMethod == 5 分支）。
                val weeklyParams = store.methodParams()[MethodParams.MethodKey.WEEKLY]
                    ?: MethodParams.defaults(MethodParams.MethodKey.WEEKLY)
                val summary = WeeklyExpectation.summarize(
                    store.bars(),
                    (weeklyParams["windowA"] ?: 60.0).toInt(),
                    (weeklyParams["windowB"] ?: 120.0).toInt(),
                    weeklyParams["flatBand"] ?: 0.3,
                )
                PrimaryButton(
                    text = "下載成績所需日線",
                    onClick = {
                        if (!busy) {
                            activity.runTask("正在下載 14 個月的加權指數日線…") {
                                val month = YearMonth.from(taipeiToday())
                                MarketSync.loadIndex(store, month.minusMonths(13), month)
                                "加權指數日線已更新。"
                            }
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
                AppCard("方法六・週期望值預測") {
                    Text("本機試算與歷史回測 · 持平帶 ±0.3%", fontSize = 14.sp, color = muted)
                    if (summary == null) {
                        Text("至少需要 130 個交易日的本機日線。", fontSize = 15.sp, color = primary)
                    } else {
                        Text("基準收盤 ${summary.asOf} · 目標週 ${summary.targetFriday}", fontSize = 14.sp, color = muted)
                    }
                }
                summary?.scores?.forEach { score ->
                    val expected = score.expectedPct
                    AppCard("${score.sessions} 個交易日") {
                        fun rate(value: Double?) = value?.let { "${activity.fmt(it)}%" } ?: "—"
                        MetricRow(
                            left = {
                                MetricCard(
                                    title = "預期週漲跌",
                                    value = expected?.let { activity.pct(it) },
                                    detail = expected?.let { WeeklyExpectation.call(it).label },
                                    color = trendColor(expected),
                                )
                            },
                            right = {
                                MetricCard(
                                    title = "三向命中率",
                                    value = score.correctRate?.let { "${activity.fmt(it)}%" },
                                    detail = "${score.weeksTested} 週回測",
                                )
                            },
                        )
                        if (score.observations > 0) {
                            Text("期望值取最近 ${score.observations} 筆週變動", fontSize = 13.sp, color = muted)
                        }
                        Text(
                            "方向命中 ${rate(score.directionRate)} · 固定看漲 ${rate(score.alwaysUpRate)} · 沿用前週 ${rate(score.previousWeekRate)}",
                            fontSize = 13.sp,
                            color = muted,
                        )
                    }
                }

                // 個股方法六成績（舊版 stockWeeklyScoresSection()）。
                val names = mutableMapOf<String, String>()
                store.holdings().forEach { names[it.code] = it.name }
                store.watchlist().forEach { names[it.code] = it.name }
                StockHistory.US_WATCH.forEach { (symbol, name) -> names[symbol] = name }
                val codes = names.keys.sorted()
                PrimaryButton(
                    text = "記錄本週個股週預測並驗收",
                    onClick = {
                        if (!busy) {
                            activity.runTask("正在記錄本週預測並驗收上週…") {
                                var recorded = 0
                                val barsByCode = mutableMapOf<String, List<Bar>>()
                                for (code in codes) {
                                    val bars = store.stockBars(code)
                                    barsByCode[code] = bars
                                    recorded += store.recordStockWeeklyPredictions(
                                        StockWeeklyScores.predictBothWindows(code, bars, weeklyParams),
                                    )
                                }
                                val graded = store.gradeStockWeeklyPredictions(
                                    barsByCode,
                                    weeklyParams["flatBand"] ?: 0.3,
                                )
                                "已記錄 $recorded 筆本週個股週預測，驗收 $graded 筆上週預測。"
                            }
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
                if (codes.isEmpty()) {
                    AppCard("個股方法六成績") {
                        Text("尚無持股與觀察股。", fontSize = 15.sp, color = muted)
                    }
                } else {
                    var shown = 0
                    var lacking = 0
                    codes.forEach { code ->
                        val bars = store.stockBars(code)
                        val grades = StockWeeklyScores.gradeBothWindows(code, names.getValue(code), bars, weeklyParams)
                        if (grades.isEmpty()) {
                            lacking++
                            return@forEach
                        }
                        shown++
                        grades.forEach { grade ->
                            AppCard("${grade.code} ${grade.name} · ${grade.windowDays} 日窗口") {
                                MetricRow(
                                    left = {
                                        MetricCard(
                                            title = "三向命中率",
                                            value = grade.hitRate?.let { "${activity.fmt(it)}%" },
                                            detail = "已驗收 ${grade.weeksTested} 週 · 對 ${grade.correct} · 錯 ${grade.wrong} · 未明確 ${grade.unclear}",
                                        )
                                    },
                                    right = {
                                        MetricCard(
                                            title = "方向命中率",
                                            value = grade.directionHitRate?.let { "${activity.fmt(it)}%" },
                                            detail = StockWeeklyScores.streakText(grade.currentStreak),
                                        )
                                    },
                                )
                                Text(
                                    "最長連對 ${grade.longestWinStreak} 週 · 最長連錯 ${grade.longestLoseStreak} 週",
                                    fontSize = 13.sp,
                                    color = muted,
                                )
                            }
                        }
                    }
                    if (lacking > 0) {
                        AppCard("個股方法六成績 · 資料不足") {
                            Text(
                                "$lacking 檔日線不足 130 筆或可回放週數為 0，暫不計分。請先到「觀察名單」下載個股週預測日線（持股在「持股」頁下載）。",
                                fontSize = 14.sp,
                                color = muted,
                            )
                        }
                    }
                    if (shown == 0) {
                        AppCard("個股方法六成績") {
                            Text("尚無可計分的個股：日線不足或可回放週數為 0。", fontSize = 15.sp, color = muted)
                        }
                    }
                }
            }
        }

        // 方法參數面板（舊版 methodParamsPanel()）：口訣與方法六放在分支尾端，
        // 鎖定成績頁放在「檢查本機鎖定」之前（見上方分支內同一份面板）。
        if ((scoreMethod == 1 || scoreMethod == 5) && panelMethod != null) {
            AppCard("${panelMethod.label} · 參數") {
                Text(panelMethod.note, fontSize = 14.sp, color = muted)
                panelDefs.forEach { def ->
                    Text(
                        "${def.label}（${MethodParams.formatParam(def.min, def.decimals)}–${MethodParams.formatParam(def.max, def.decimals)}）",
                        fontSize = 14.sp,
                        color = muted,
                    )
                    AppTextField(
                        value = paramTexts[def.key].orEmpty(),
                        onValueChange = { paramTexts = paramTexts + (def.key to it) },
                        label = def.label,
                        keyboardType = KeyboardType.Decimal,
                    )
                }
                Text("新參數只影響之後的預測、試算與鎖定，已鎖定的成績紀錄不重算。", fontSize = 14.sp, color = muted)
            }
            PrimaryButton(
                text = "儲存${panelMethod.label}參數",
                onClick = {
                    if (!busy) {
                        val texts = panelDefs.associate { it.key to paramTexts[it.key].orEmpty() }
                        val (parsed, error) = MethodParams.tryParse(panelMethod, texts)
                        if (error != null) {
                            activity.showStatus(error)
                        } else {
                            val input = panelDefs.associate {
                                it.key to (texts.getValue(it.key).trim().toDoubleOrNull() ?: it.def)
                            }
                            val saved = store.saveMethodParams(panelMethod, requireNotNull(parsed))
                            val diffs = MethodParams.diffLines(panelMethod, panelCurrent, saved)
                            val clamped = MethodParams.clampedNotes(panelMethod, input, saved)
                            activity.showStatus(
                                "已儲存${panelMethod.label}參數" +
                                    (if (diffs.isNotEmpty()) "：" + diffs.joinToString("；") else "（無變動）") +
                                    (if (clamped.isNotEmpty()) "；" + clamped.joinToString("；") else "") +
                                    "，之後的預測用新參數計算。",
                            )
                            activity.appState.refresh()
                        }
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )
            PrimaryButton(
                text = "恢復${panelMethod.label}預設參數",
                onClick = {
                    if (!busy) {
                        store.saveMethodParams(panelMethod, MethodParams.defaults(panelMethod), note = "恢復預設")
                        activity.showStatus("已恢復${panelMethod.label}預設參數。")
                        activity.appState.refresh()
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )
            val log = store.methodParamLog(panelMethod, 5)
            if (log.isNotEmpty()) {
                AppCard("${panelMethod.label} · 調整紀錄") {
                    log.forEach { entry ->
                        val diffs = MethodParams.diffLines(panelMethod, entry.before, entry.after)
                        Text(
                            "${entry.changedAt.take(10)} · ${entry.source}" +
                                (if (diffs.isNotEmpty()) "：" + diffs.joinToString("；") else "：無變動") +
                                (if (entry.note.isNotEmpty()) "（${entry.note}）" else ""),
                            fontSize = 14.sp,
                            color = primary,
                        )
                    }
                }
            }
        }
    }

    if (aiDialog) {
        AlertDialog(
            onDismissRequest = { aiDialog = false },
            title = { Text("方法五 AI 端點") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    AppTextField(
                        value = aiAddress,
                        onValueChange = { aiAddress = it },
                        label = "https://伺服器/v1/chat/completions",
                        keyboardType = KeyboardType.Uri,
                    )
                    AppTextField(
                        value = aiModel,
                        onValueChange = { aiModel = it },
                        label = "模型名稱",
                    )
                    OutlinedTextField(
                        value = aiToken,
                        onValueChange = { aiToken = it },
                        label = { Text("API 金鑰（選填）") },
                        modifier = Modifier.fillMaxWidth(),
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                        singleLine = true,
                    )
                    Text("儲存後，方法五會在本機鎖定時段向此端點傳送公開市場資料。", fontSize = 14.sp, color = muted)
                    aiError?.let { Text(it, fontSize = 14.sp, color = UpRed) }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val entered = aiAddress.trim()
                        val secret = aiToken.ifEmpty {
                            aiConfigured?.takeIf { it.address == entered }?.password.orEmpty()
                        }
                        val result = runCatching { ForecastAi.validate(entered, aiModel, secret) }
                        val config = result.getOrNull()
                        if (config == null) {
                            aiError = result.exceptionOrNull()?.message ?: "格式不正確"
                        } else {
                            aiDialog = false
                            activity.runTask("正在儲存…") {
                                ForecastAi.credentials(activity.applicationContext).save(config)
                                "已在手機加密儲存方法五設定。"
                            }
                        }
                    },
                ) { Text("儲存並啟用") }
            },
            dismissButton = {
                TextButton(onClick = { aiDialog = false }) { Text("取消") }
            },
        )
    }
}
