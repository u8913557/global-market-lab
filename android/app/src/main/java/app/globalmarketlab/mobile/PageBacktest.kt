package app.globalmarketlab.mobile

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.LocalDate
import java.time.YearMonth

/**
 * 回測頁（Compose 重寫，對照 MainActivity.backtests()）。
 *
 * 內容：多策略回測（標的選擇、共用起迄日、六策略比較、單一策略、
 * 網格搜尋、Walk-Forward、季節性分析）、歷史回測紀錄（點選展開、
 * 清除全部）、加權指數回測（本機資料回測、下載區間行情、歷次結果）。
 * 回測計算一律走 activity.runTask 在背景執行；起日／迄日與各下拉選單
 * 為本頁 remember 狀態，資料重整（tick 遞增）時隨組合重建而回到預設值，
 * 與舊版每次 render() 重建欄位一致。
 *
 * a70：五組按鈕分類切換（對照 Space strategy.tsx 的 GROUPS，預設回測工具）。
 * 0 回測工具＝多策略回測卡（標的選擇、共用起迄日）＋五個執行按鈕＋結果卡
 *   ＋加權指數回測；組內四工具（單一／網格／WF／策略比較）就是四個執行
 *   按鈕，結果區跟著最後一次執行的工具走（每次執行只保留當次結果）。
 * 1 訂單部位＝歷史回測紀錄（點選展開、清除全部）；Android 沒有獨立的
 *   訂單簿／回測部位切換。
 * 2 季節性＝季節性分析按鈕＋結果卡。
 * 3 燈號回放＝缺口：pattern_signals 只有寫入、無歷史查詢頁面，燈號回放
 *   需伺服器資料。
 * 4 說明規則＝本頁現有說明文字彙整的靜態卡。
 * 回測結果（multiCompare／multiGrid／multiWf／multiSeason）與歷史紀錄是
 * MainActivity 層級狀態，切換分組不遺失已跑結果。
 */
@Composable
fun BacktestPage(activity: MainActivity) {
    val store = activity.store
    val busy = activity.busy
    val last = store.bars().lastOrNull()?.date ?: taipeiToday()
    var fromText by remember { mutableStateOf(last.minusMonths(3).toString()) }
    var toText by remember { mutableStateOf(last.toString()) }
    var gridStrategyIndex by remember { mutableStateOf(0) }
    var singleStrategyIndex by remember { mutableStateOf(0) }
    var indexStrategyIndex by remember { mutableStateOf(0) }

    fun multiRange(): Pair<LocalDate, LocalDate>? {
        val begin = runCatching { LocalDate.parse(fromText) }.getOrNull()
        val end = runCatching { LocalDate.parse(toText) }.getOrNull()
        return if (begin == null || end == null || begin > end) null else begin to end
    }

    val multiTargets = BacktestMulti.targetsFor(store)
    val multiTarget = multiTargets.firstOrNull { it.code == activity.multiTargetCode }
        ?: multiTargets.firstOrNull()
    val multiCompare = activity.multiCompare
    val multiGrid = activity.multiGrid
    val multiWf = activity.multiWf
    val multiSeason = activity.multiSeason
    val history = store.backtestMultiRuns()

    Column(
        Modifier
            .fillMaxSize()
            .padding(16.dp, 12.dp, 16.dp, 0.dp),
    ) {
        SectionTitle("回測")
        // 範本選擇的對等做法是回測標的下拉（在回測工具組的多策略卡內）；
        // Android 沒有 Space 的策略範本選擇器。
        GroupBar(
            labels = listOf("回測工具", "訂單部位", "季節性", "燈號回放", "說明規則"),
            selected = activity.backtestGroup,
            onSelect = {
                activity.backtestGroup = it
                activity.appState.scrollToTop()
            },
        )
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(activity.appState.scrollState)
                .padding(0.dp, 0.dp, 0.dp, 24.dp),
            verticalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp),
        ) {
            when (activity.backtestGroup) {
                0 -> {
                    AppCard("回測工具 · 說明") {
                        Text(
                            "單一策略、六策略比較、網格搜尋與 Walk-Forward 是四個執行按鈕，共用起日／迄日與回測標的；每次執行只保留當次結果。",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    AppCard("多策略回測") {
                        if (multiTarget != null) {
                            AppDropdown(
                                label = "回測標的",
                                options = multiTargets.map { "${it.code} ${it.name}" },
                                selectedIndex = multiTargets.indexOf(multiTarget),
                                onSelected = { position ->
                                    if (!busy && position != multiTargets.indexOf(multiTarget)) {
                                        activity.multiTargetCode = multiTargets[position].code
                                        activity.multiCompare = emptyList()
                                        activity.multiCompareLabel = null
                                        activity.multiCompareHeading = "六策略比較"
                                        activity.multiGrid = null
                                        activity.multiWf = null
                                        activity.multiSeason = null
                                        activity.multiExpanded = null
                                    }
                                },
                            )
                        }
                        Text(
                            "單一策略、六策略比較、網格搜尋與 walk-forward 共用起日／迄日；訊號以收盤價計算、次日開盤執行。",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(
                            "上櫃債券 ETF 無 TWSE 日線，無法回測；個股日線僅近 7 個月，方法六建議改用加權指數。",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(
                            "網格／Walk-Forward 策略",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        AppDropdown(
                            label = "網格／Walk-Forward 策略",
                            options = listOf("雙均線", "布林帶"),
                            selectedIndex = gridStrategyIndex,
                            onSelected = { gridStrategyIndex = it },
                        )
                        Text(
                            "單一策略",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        AppDropdown(
                            label = "單一策略",
                            options = BacktestMulti.BtStrategy.entries.map { it.label },
                            selectedIndex = singleStrategyIndex,
                            onSelected = { singleStrategyIndex = it },
                        )
                    }
                    PrimaryButton(
                        "下載此標的日線",
                        onClick = {
                            val target = multiTarget
                            if (target == null) {
                                activity.showStatus("沒有可回測的標的。")
                                return@PrimaryButton
                            }
                            val range = multiRange()
                            if (range == null) {
                                activity.showStatus("請輸入有效的起日與迄日。")
                                return@PrimaryButton
                            }
                            activity.runTask("正在下載 ${target.code} 日線…") {
                                BacktestMulti.downloadTarget(store, target, range.first, range.second)
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !busy,
                    )
                    PrimaryButton(
                        "六策略比較",
                        onClick = {
                            val target = multiTarget
                            val range = multiRange()
                            if (target == null || range == null) {
                                activity.showStatus("請輸入有效的起日與迄日。")
                                return@PrimaryButton
                            }
                            activity.runTask("正在比較六種策略…") {
                                val outcomes = BacktestMulti.compareForTarget(store, target, range.first, range.second)
                                activity.multiCompare = outcomes
                                activity.multiCompareHeading = "六策略比較"
                                activity.multiCompareLabel = "${target.code} ${target.name} · ${range.first}～${range.second}"
                                activity.multiGrid = null
                                activity.multiWf = null
                                activity.multiSeason = null
                                activity.multiExpanded = null
                                val ok = outcomes.count { it.result != null }
                                if (ok > 0) {
                                    runCatching {
                                        store.saveBacktestMultiRun(
                                            BacktestMulti.recordForCompare(target.code, target.name, range.first, range.second, outcomes),
                                        )
                                    }
                                    "已比較六種策略（${target.code}，$ok 種有結果），已存入歷史紀錄。"
                                } else {
                                    "已比較六種策略（${target.code}，$ok 種有結果）。"
                                }
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !busy,
                    )
                    PrimaryButton(
                        "執行單一策略回測",
                        onClick = {
                            val target = multiTarget
                            val range = multiRange()
                            if (target == null || range == null) {
                                activity.showStatus("請輸入有效的起日與迄日。")
                                return@PrimaryButton
                            }
                            val strategy = BacktestMulti.BtStrategy.entries[singleStrategyIndex]
                            activity.runTask("正在回測 ${strategy.label}…") {
                                val outcome = BacktestMulti.runForTarget(store, target, strategy, range.first, range.second)
                                activity.multiCompare = listOf(outcome)
                                activity.multiCompareHeading = "單一策略回測"
                                activity.multiCompareLabel = "${target.code} ${target.name} · ${range.first}～${range.second}"
                                activity.multiGrid = null
                                activity.multiWf = null
                                activity.multiSeason = null
                                activity.multiExpanded = null
                                val result = outcome.result
                                if (result != null) {
                                    runCatching { store.saveBacktestMultiRun(BacktestMulti.recordForSingle(result)) }
                                    "已回測 ${strategy.label}（${target.code}），報酬 ${activity.pct(result.returnPct)}，已存入歷史紀錄。"
                                } else {
                                    outcome.skippedReason ?: "此策略無結果。"
                                }
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !busy,
                    )
                    PrimaryButton(
                        "網格搜尋",
                        onClick = {
                            val target = multiTarget
                            val range = multiRange()
                            if (target == null || range == null) {
                                activity.showStatus("請輸入有效的起日與迄日。")
                                return@PrimaryButton
                            }
                            val strategy = if (gridStrategyIndex == 1)
                                BacktestMulti.BtStrategy.BBANDS else BacktestMulti.BtStrategy.DMAC
                            activity.runTask("正在網格搜尋 ${strategy.label}…") {
                                activity.multiGrid = BacktestMulti.gridForTarget(store, target, strategy, range.first, range.second)
                                activity.multiWf = null
                                activity.multiSeason = null
                                val saved = activity.multiGrid?.let { grid ->
                                    runCatching {
                                        store.saveBacktestMultiRun(BacktestMulti.recordForGrid(grid, range.first, range.second))
                                    }.isSuccess
                                } ?: false
                                if (saved) "網格搜尋完成，已存入歷史紀錄。" else "網格搜尋完成。"
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !busy,
                    )
                    PrimaryButton(
                        "Walk-Forward 驗證",
                        onClick = {
                            val target = multiTarget
                            val range = multiRange()
                            if (target == null || range == null) {
                                activity.showStatus("請輸入有效的起日與迄日。")
                                return@PrimaryButton
                            }
                            val strategy = if (gridStrategyIndex == 1)
                                BacktestMulti.BtStrategy.BBANDS else BacktestMulti.BtStrategy.DMAC
                            activity.runTask("正在執行 Walk-Forward…") {
                                activity.multiWf = BacktestMulti.walkForwardForTarget(store, target, strategy, range.first, range.second)
                                activity.multiGrid = null
                                activity.multiSeason = null
                                val wf = activity.multiWf
                                if (wf == null) "Walk-Forward 無法執行：區間太短、前段網格無有效組合或後段回測無結果。"
                                else {
                                    val saved = runCatching {
                                        store.saveBacktestMultiRun(
                                            BacktestMulti.recordForWalkForward(wf, range.first, range.second),
                                        )
                                    }.isSuccess
                                    if (saved) "Walk-Forward 完成，已存入歷史紀錄。" else "Walk-Forward 完成。"
                                }
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !busy,
                    )
                    if (multiCompare.isNotEmpty()) {
                        AppCard("${activity.multiCompareHeading} · ${activity.multiCompareLabel ?: ""}") {
                            Text(
                                if (activity.multiCompareHeading == "六策略比較") "依報酬由高到低排序；基準為同區間買進持有大盤／標的本身。" else "基準為同區間買進持有大盤／標的本身。",
                                fontSize = 14.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        multiCompare.forEach { outcome ->
                            val result = outcome.result
                            if (result == null) {
                                AppCard(outcome.skippedReason ?: "無結果") {
                                    Text(
                                        "此策略無結果。",
                                        fontSize = 14.sp,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            } else {
                                val key = result.strategy.label
                                AppCard("${result.strategy.label} · ${result.paramsLabel}") {
                                    MetricRow(
                                        left = {
                                            MetricCard(
                                                title = "報酬",
                                                value = activity.pct(result.returnPct),
                                                detail = "基準 ${activity.pct(result.benchmarkPct)} · 超額 ${activity.pct(result.excessPct)}",
                                                color = trendColor(result.returnPct),
                                            )
                                        },
                                        right = {
                                            MetricCard(
                                                title = "最大回撤",
                                                value = activity.pct(result.maxDrawdownPct),
                                                detail = "最長 ${result.maxDrawdownDays} 日 · ${result.barsUsed} 筆日線",
                                            )
                                        },
                                    )
                                    Text(
                                        "期末 ${activity.fmt(result.endingValue)} · 成交 ${result.trades.size} 筆 · " +
                                            "勝率 ${result.winRatePct?.let { "${activity.fmt(it)}%" } ?: "—"} · " +
                                            "獲利因子 ${result.profitFactor?.let { activity.fmt(it) } ?: "—"} · " +
                                            "夏普 ${result.sharpe?.let { activity.fmt(it) } ?: "—"}",
                                        fontSize = 14.sp,
                                        color = MaterialTheme.colorScheme.onSurface,
                                    )
                                    if (result.note.isNotEmpty()) {
                                        Text(
                                            result.note,
                                            fontSize = 13.sp,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                    if (activity.multiExpanded == key) {
                                        result.trades.take(10).forEach { trade ->
                                            Text(
                                                "${trade.date} ${trade.side.label} ${activity.fmt(trade.shares)} 股 @ ${activity.fmt(trade.price)}",
                                                fontSize = 13.sp,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                        if (result.trades.size > 10) {
                                            Text(
                                                "…共 ${result.trades.size} 筆，僅列前 10 筆。",
                                                fontSize = 13.sp,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                    }
                                }
                                PrimaryButton(
                                    if (activity.multiExpanded == key) "收起 ${result.strategy.label} 明細" else "查看 ${result.strategy.label} 明細",
                                    onClick = {
                                        activity.multiExpanded = if (activity.multiExpanded == key) null else key
                                    },
                                    modifier = Modifier.fillMaxWidth(),
                                    enabled = !busy,
                                )
                            }
                        }
                    }
                    multiGrid?.let { grid ->
                        AppCard("網格搜尋 · ${grid.strategy.label}（${grid.code} ${grid.name}）") {
                            Text(
                                grid.note,
                                fontSize = 14.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            if (grid.rows.isEmpty()) {
                                Text(
                                    "無有效組合（跳過 ${grid.skipped} 組）。",
                                    fontSize = 15.sp,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                            }
                            grid.bestReturn?.let { best ->
                                Text(
                                    "報酬最佳：${best.label} · 報酬 ${activity.pct(best.result.returnPct)} · 夏普 ${best.result.sharpe?.let { activity.fmt(it) } ?: "—"}",
                                    fontSize = 15.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                            }
                            grid.bestSharpe?.let { best ->
                                if (best.label != grid.bestReturn?.label) {
                                    Text(
                                        "夏普最佳：${best.label} · 報酬 ${activity.pct(best.result.returnPct)} · 夏普 ${best.result.sharpe?.let { activity.fmt(it) } ?: "—"}",
                                        fontSize = 15.sp,
                                        color = MaterialTheme.colorScheme.onSurface,
                                    )
                                }
                            }
                            grid.rows.sortedByDescending { it.result.returnPct }.take(5).forEach { row ->
                                Text(
                                    "${row.label} · 報酬 ${activity.pct(row.result.returnPct)} · 回撤 ${activity.pct(row.result.maxDrawdownPct)} · 夏普 ${row.result.sharpe?.let { activity.fmt(it) } ?: "—"}",
                                    fontSize = 14.sp,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                            }
                        }
                    }
                    multiWf?.let { wf ->
                        AppCard("Walk-Forward · ${wf.strategy.label}（${wf.code} ${wf.name}）") {
                            Text(
                                "切分日 ${wf.splitDate} · 前段最佳：${wf.bestLabel}",
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            MetricRow(
                                left = {
                                    MetricCard(
                                        title = "後段・最佳參數",
                                        value = activity.pct(wf.oosBestReturn),
                                        detail = "前段最佳報酬 ${activity.pct(wf.inSampleBestReturn)}",
                                        color = trendColor(wf.oosBestReturn),
                                    )
                                },
                                right = {
                                    MetricCard(
                                        title = "後段・現行預設",
                                        value = activity.pct(wf.oosDefaultReturn),
                                        detail = if (wf.bestBeatsDefault) "最佳參數勝出" else "預設參數較佳",
                                        color = trendColor(wf.oosDefaultReturn),
                                    )
                                },
                            )
                            Text(
                                wf.note,
                                fontSize = 14.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    AppCard("加權指數回測") {
                        AppDropdown(
                            label = "策略",
                            options = listOf("雙均線 10／50", "買入持有"),
                            selectedIndex = indexStrategyIndex,
                            onSelected = { indexStrategyIndex = it },
                        )
                        Text(
                            "起日",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        AppTextField(
                            value = fromText,
                            onValueChange = { fromText = it },
                            label = "起日 YYYY-MM-DD",
                        )
                        Text(
                            "迄日",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        AppTextField(
                            value = toText,
                            onValueChange = { toText = it },
                            label = "迄日 YYYY-MM-DD",
                        )
                        Text(
                            "初始資金 NT$1,000,000 · 以指數單位模擬",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    PrimaryButton(
                        "使用本機資料回測",
                        onClick = {
                            val begin = runCatching { LocalDate.parse(fromText) }.getOrNull()
                            val end = runCatching { LocalDate.parse(toText) }.getOrNull()
                            if (begin == null || end == null || begin > end) {
                                activity.showStatus("請輸入有效的起日與迄日。")
                                return@PrimaryButton
                            }
                            val buyHold = indexStrategyIndex == 1
                            activity.runTask("正在回測…") {
                                val bars = store.bars()
                                require(bars.firstOrNull()?.date?.let { it <= begin.plusDays(7) } == true &&
                                    bars.last().date >= end.minusDays(7)) { "本機行情未涵蓋所選區間。" }
                                store.saveBacktest(MarketEngine.backtest(bars, begin, end, 1_000_000.0, buyHold))
                                "已儲存回測。"
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !busy,
                    )
                    PrimaryButton(
                        "下載所選區間行情",
                        onClick = {
                            val begin = runCatching { LocalDate.parse(fromText) }.getOrNull()
                            val end = runCatching { LocalDate.parse(toText) }.getOrNull()
                            if (begin == null || end == null || begin > end || end > taipeiToday() || begin < end.minusYears(5)) {
                                activity.showStatus("請輸入有效日期，區間最長五年，迄日須為今天或之前。")
                                return@PrimaryButton
                            }
                            activity.runTask("正在下載日線…") {
                                MarketSync.loadIndex(store, YearMonth.from(begin.minusMonths(4)), YearMonth.from(end))
                                "日線已下載，可以離線回測。"
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !busy,
                    )
                    store.backtests().forEach { result ->
                        AppCard(result.getString("strategy")) {
                            Text(
                                "${result.getString("from")} ～ ${result.getString("to")}",
                                fontSize = 14.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Text(
                                "報酬 ${activity.pct(result.getDouble("return"))} · 最大回撤 ${activity.pct(result.getDouble("drawdown"))}",
                                fontSize = 17.sp,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            Text(
                                "期末 ${activity.fmt(result.getDouble("ending"))} · 成交 ${result.getInt("orders")} 筆",
                                fontSize = 15.sp,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }
                }
                1 -> {
                    AppCard("訂單部位 · 說明") {
                        Text(
                            "Android 沒有獨立的訂單簿／回測部位切換：歷史紀錄展開後同時顯示報酬摘要與明細行；當次交易的訂單明細在回測工具組的結果卡展開查看。",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    AppCard("歷史回測紀錄") {
                        Text(
                            "每次執行單一策略、六策略比較、網格搜尋、Walk-Forward 或季節性分析後自動儲存一筆；點一筆展開看當次完整結果。",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (history.isEmpty()) {
                        AppCard("尚無歷史回測紀錄") {
                            Text(
                                "執行一次多策略回測後會出現在這裡。",
                                fontSize = 14.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    } else {
                        history.forEach { run ->
                            val expanded = activity.multiHistoryExpanded == run.id
                            OutlineButton(
                                "${run.runAt.take(10)} ${run.runAt.substring(11, 16)} · ${run.code} ${run.name} · ${run.strategy}　${run.returnPct?.let { activity.pct(it) } ?: "—"}${if (expanded) " ▲" else " ▼"}",
                                onClick = {
                                    activity.multiHistoryExpanded = if (expanded) null else run.id
                                },
                                modifier = Modifier.fillMaxWidth(),
                                enabled = !busy,
                            )
                            if (expanded) {
                                val kindLabel = BacktestMulti.runKindLabel(run.kind)
                                val title = if (kindLabel == run.strategy) "$kindLabel · ${run.code} ${run.name}"
                                else "$kindLabel · ${run.strategy} · ${run.code} ${run.name}"
                                AppCard(title) {
                                    Text(
                                        "執行時間 ${run.runAt.take(16).replace('T', ' ')} · 區間 ${run.fromDay}～${run.toDay}",
                                        fontSize = 14.sp,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    if (run.paramsLabel.isNotEmpty()) {
                                        Text(
                                            "參數：${run.paramsLabel}",
                                            fontSize = 14.sp,
                                            color = MaterialTheme.colorScheme.onSurface,
                                        )
                                    }
                                    if (run.returnPct != null) {
                                        MetricRow(
                                            left = {
                                                MetricCard(
                                                    title = "報酬",
                                                    value = activity.pct(run.returnPct),
                                                    detail = "基準 ${run.benchmarkPct?.let { activity.pct(it) } ?: "—"} · 超額 ${run.excessPct?.let { activity.pct(it) } ?: "—"}",
                                                    color = trendColor(run.returnPct),
                                                )
                                            },
                                            right = {
                                                MetricCard(
                                                    title = "最大回撤",
                                                    value = run.maxDrawdownPct?.let { activity.pct(it) } ?: "—",
                                                    detail = "最長 ${run.maxDrawdownDays?.let { "$it 日" } ?: "—"} · 成交 ${run.trades} 筆",
                                                )
                                            },
                                        )
                                        Text(
                                            "勝率 ${run.winRatePct?.let { "${activity.fmt(it)}%" } ?: "—"} · " +
                                                "獲利因子 ${run.profitFactor?.let { activity.fmt(it) } ?: "—"} · " +
                                                "夏普 ${run.sharpe?.let { activity.fmt(it) } ?: "—"}",
                                            fontSize = 14.sp,
                                            color = MaterialTheme.colorScheme.onSurface,
                                        )
                                    } else {
                                        Text(
                                            "成交 ${run.trades} 筆",
                                            fontSize = 14.sp,
                                            color = MaterialTheme.colorScheme.onSurface,
                                        )
                                    }
                                    if (run.note.isNotEmpty()) {
                                        Text(
                                            run.note,
                                            fontSize = 13.sp,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                    BacktestMulti.detailLines(run).forEach { line ->
                                        Text(
                                            line,
                                            fontSize = 14.sp,
                                            color = MaterialTheme.colorScheme.onSurface,
                                        )
                                    }
                                }
                            }
                        }
                        PrimaryButton(
                            "清除全部歷史回測紀錄",
                            onClick = {
                                activity.confirm(
                                    "清除全部歷史回測紀錄？",
                                    "將刪除 ${history.size} 筆多策略回測紀錄，無法復原；舊的加權指數回測紀錄不受影響。",
                                ) {
                                    activity.runTask("正在清除…") {
                                        val removed = store.clearBacktestMultiRuns()
                                        activity.multiHistoryExpanded = null
                                        "已清除 $removed 筆歷史回測紀錄。"
                                    }
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                            enabled = !busy,
                        )
                    }
                }
                2 -> {
                    PrimaryButton(
                        "季節性分析",
                        onClick = {
                            val target = multiTarget
                            if (target == null) {
                                activity.showStatus("沒有可分析的標的。")
                                return@PrimaryButton
                            }
                            activity.runTask("正在分析季節性…") {
                                activity.multiSeason = BacktestMulti.seasonalityForTarget(store, target)
                                activity.multiGrid = null
                                activity.multiWf = null
                                val season = activity.multiSeason
                                if (season == null) "季節性分析需要至少 2 個完整年度的日線（個股僅近 7 個月，不足）。"
                                else {
                                    val saved = runCatching {
                                        store.saveBacktestMultiRun(BacktestMulti.recordForSeasonality(season))
                                    }.isSuccess
                                    if (saved) "季節性分析完成，已存入歷史紀錄。" else "季節性分析完成。"
                                }
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !busy,
                    )
                    multiSeason?.let { season ->
                        AppCard("季節性分析 · ${season.code} ${season.name}") {
                            Text(
                                "完整年度：${season.completeYears.joinToString("、")} 年",
                                fontSize = 14.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            season.months.forEach { month ->
                                Text(
                                    "${month.month} 月 · 平均 ${activity.pct(month.avgPct)} · 中位數 ${activity.pct(month.medianPct)} · " +
                                        "勝率 ${activity.fmt(month.winRatePct)}% · 最佳 ${activity.pct(month.bestPct)} · 最差 ${activity.pct(month.worstPct)}（${month.years} 年）",
                                    fontSize = 14.sp,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                            }
                            season.bestCombos.take(5).forEachIndexed { index, combo ->
                                Text(
                                    "第 ${index + 1} 名：每年持有 ${combo.months.joinToString("、")} 月 · 總報酬 ${activity.pct(combo.totalReturnPct)}（${combo.segments} 段）",
                                    fontSize = 14.sp,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                            }
                            if (season.note.isNotEmpty()) {
                                Text(
                                    season.note,
                                    fontSize = 13.sp,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
                3 -> {
                    AppCard("燈號回放") {
                        Text(
                            "燈號回放沒有本機歷史頁：pattern_signals 只有寫入、沒有歷史查詢頁面；訊號燈回放需伺服器資料。最新燈號見觀察名單。",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        OutlineButton(
                            text = "前往觀察名單",
                            onClick = { activity.open(Page.WATCH) },
                        )
                    }
                }
                else -> {
                    AppCard("說明規則") {
                        Text(
                            "單一策略、六策略比較、網格搜尋與 walk-forward 共用起日／迄日；訊號以收盤價計算、次日開盤執行。",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(
                            "上櫃債券 ETF 無 TWSE 日線，無法回測；個股日線僅近 7 個月，方法六建議改用加權指數。",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(
                            "每次執行單一策略、六策略比較、網格搜尋、Walk-Forward 或季節性分析後自動儲存一筆歷史紀錄；點一筆展開看當次完整結果。",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(
                            "加權指數回測：初始資金 NT$1,000,000 · 以指數單位模擬；下載區間最長五年，迄日須為今天或之前。",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(
                            "季節性分析需要至少 2 個完整年度的日線（個股僅近 7 個月，不足）。",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}
