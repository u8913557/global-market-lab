package app.globalmarketlab.mobile

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.LocalDate
import java.util.Locale

/**
 * 持股頁（Compose 重寫，對照 MainActivity.holdings()）。
 *
 * 內容：我的持有總覽（每帳戶總市值／未實現損益／總成本／逐檔明細與
 * 「編輯」「目標價」）、股息合計統計、交易紀錄、記錄買進／賣出、
 * 編輯持股、設定／清除目標價對話框。
 * 資料直接讀 activity.store，重組由 AppState.tick 驅動；背景工作走
 * activity.runTask；變動後呼叫 activity.appState.refresh()。
 */
@Composable
fun HoldingsPage(activity: MainActivity) {
    val store = activity.store
    val dividendTotals = DividendSummary.summarize(store.dividends())
    val positions = store.holdings()
    val targets = store.targetPrices()
    val trades = store.recentStockTrades()

    var accountView by remember { mutableStateOf(0) }
    var showTradeDialog by remember { mutableStateOf(false) }
    var editHoldingTarget by remember { mutableStateOf<Holding?>(null) }
    var targetPriceTarget by remember { mutableStateOf<Pair<WatchSymbol, Double?>>(WatchSymbol("", "") to null) }
    var showTargetDialog by remember { mutableStateOf(false) }
    var tradesExpanded by remember { mutableStateOf(true) }

    // 記錄交易對話框的欄位狀態（開啟時重設）。
    var tradeAccountIndex by remember { mutableStateOf(0) }
    var tradeSideIndex by remember { mutableStateOf(0) }
    var tradeCode by remember { mutableStateOf("") }
    var tradeShares by remember { mutableStateOf("") }
    var tradePrice by remember { mutableStateOf("") }
    var tradeDate by remember { mutableStateOf("") }
    var funding by remember { mutableStateOf("") }
    var tradeFee by remember { mutableStateOf("") }
    var tradeCodeError by remember { mutableStateOf<String?>(null) }
    var tradeSharesError by remember { mutableStateOf<String?>(null) }
    var tradePriceError by remember { mutableStateOf<String?>(null) }
    var tradeDateError by remember { mutableStateOf<String?>(null) }
    var tradeFeeError by remember { mutableStateOf<String?>(null) }
    var tradeGeneralError by remember { mutableStateOf<String?>(null) }

    // 編輯持股對話框的欄位狀態（開啟時依該檔持股重設）。
    var editName by remember { mutableStateOf("") }
    var editShares by remember { mutableStateOf("") }
    var editCost by remember { mutableStateOf("") }
    var editSharesError by remember { mutableStateOf<String?>(null) }
    var editCostError by remember { mutableStateOf<String?>(null) }

    // 目標價對話框的欄位狀態（開啟時依現有目標價重設）。
    var targetPriceText by remember { mutableStateOf("") }
    var targetNote by remember { mutableStateOf("") }
    var targetPriceError by remember { mutableStateOf<String?>(null) }

    // 兩帳戶合計（a61，對照 Space 持股頁「我的持有總覽」總數）：
    // 常駐按鈕列上方、永不切換；數字與各帳戶卡同一口徑逐檔加總。
    val allRows = positions.map { it to store.quote(it.code) }
    val session = allRows.mapNotNull { it.second?.date }.maxOrNull()
    val pricedAll = allRows.filter { session != null && it.second?.date == session }
    val totalMarketValue = pricedAll.sumOf { (holding, quote) -> holding.shares * requireNotNull(quote).close }
    val totalGain = pricedAll.sumOf { (holding, quote) ->
        holding.shares * requireNotNull(quote).close - holding.totalCost
    }
    val totalCostAll = positions.sumOf { it.totalCost }

    Column(
        Modifier
            .fillMaxSize()
            .padding(16.dp, 12.dp, 16.dp, 0.dp),
    ) {
        SectionTitle("我的持有總覽")
        GroupBar(
            labels = listOf("明細", "走勢", "績效", "分析", "交易", "股息"),
            selected = activity.holdingsGroup,
            onSelect = {
                activity.holdingsGroup = it
                activity.appState.scrollToTop()
            },
        )
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(activity.appState.scrollState)
                .padding(0.dp, 0.dp, 0.dp, 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (positions.isNotEmpty()) {
                AppCard("兩帳戶合計 · ${positions.distinctBy { it.code }.size} 檔") {
                    MetricRow(
                        left = {
                            MetricCard(
                                "總市值",
                                if (pricedAll.size == positions.size) activity.fmt(totalMarketValue) else null,
                                "${session ?: "缺報價"} 同日行情 ${pricedAll.size}/${positions.size} 檔",
                            )
                        },
                        right = {
                            MetricCard(
                                "未實現損益",
                                if (pricedAll.size == positions.size) activity.signedWhole(totalGain) else null,
                                null,
                                trendColor(totalGain),
                            )
                        },
                    )
                    Text(
                        "總成本（含買進手續費） ${activity.fmt(totalCostAll)}",
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
                Spacer(Modifier.height(10.dp))
            }
            Text(
                "目標價為自行設定的研究紀錄，非投資建議。",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(8.dp))
            when (activity.holdingsGroup) {
                0 -> {
                    PrimaryButton(
                        "下載個股週預測日線",
                        onClick = {
                            if (!activity.busy) {
                                activity.runTask("正在下載持股日線…") {
                                    activity.downloadStockBars((store.holdings().map { it.code } + "0050").distinct())
                                }
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    if (positions.isEmpty()) {
                        AppCard("尚無持股") {
                            EmptyHint("記錄買進交易後，持股會出現在這裡。")
                        }
                    }
                    GroupBar(listOf("合併") + activity.accounts, accountView, { accountView = it })
                    for (account in activity.accounts) {
                        if (accountView != 0 && account != activity.accounts[accountView-1]) continue
                        val accountHoldings = positions.filter { it.account == account }
                        if (accountHoldings.isEmpty()) continue
                        val rows = accountHoldings.map { it to store.quote(it.code) }
                        val priced = rows.filter { session != null && it.second?.date == session }
                        val marketValue = priced.sumOf { (holding, quote) -> holding.shares * requireNotNull(quote).close }
                        val gain = priced.sumOf { (holding, quote) ->
                            holding.shares * requireNotNull(quote).close - holding.totalCost
                        }
                        val coverage = "${session ?: "缺報價"} 同日行情 ${priced.size}/${accountHoldings.size} 檔"
                        AppCard("$account · ${accountHoldings.size} 檔") {
                            MetricRow(
                                left = {
                                    MetricCard(
                                        "總市值",
                                        if (priced.size == rows.size) activity.fmt(marketValue) else null,
                                        coverage,
                                    )
                                },
                                right = {
                                    MetricCard(
                                        "未實現損益",
                                        if (priced.size == rows.size) activity.signedWhole(gain) else null,
                                        null,
                                        trendColor(gain),
                                    )
                                },
                            )
                            val totalCost = accountHoldings.sumOf { it.totalCost }
                            Text(
                                "總成本（含買進手續費） ${activity.fmt(totalCost)}",
                                fontSize = 16.sp,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            val dates = priced.mapNotNull { it.second?.date }.distinct().sorted()
                            if (dates.isNotEmpty()) {
                                val caption = if (dates.size == 1) "收盤日期 ${dates.first()}"
                                    else "跨日估值 ${dates.first()} 至 ${dates.last()}"
                                Text(caption, fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            rows.forEach { (holding, quote) ->
                                val symbol = WatchSymbol(holding.code, holding.name)
                                val position = "${activity.fmt(holding.shares)} 股 · 含費均價 ${activity.fmt(holding.totalCost / holding.shares)}"
                                val detail = if (quote == null) position + " · 缺報價" else if (quote.date != session) {
                                    position + "\n" + quote.date + " 舊報價 " + activity.fmt(quote.close) + "（不計入）"
                                } else {
                                    val stockGain = holding.shares * quote.close - holding.totalCost
                                    "$position\n${quote.date} · 損益 ${activity.signedWhole(stockGain)}"
                                }
                                val weekly = activity.weeklyCallText(holding.code)
                                val fullDetail = listOfNotNull(
                                    detail,
                                    weekly,
                                    activity.targetPriceLine(holding.code, quote?.close, targets),
                                ).joinToString("\n")
                                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                                Row(
                                    Modifier
                                        .fillMaxWidth()
                                        .clickable { if (!activity.busy) activity.openFocus(symbol) }
                                        .padding(3.dp, 10.dp, 4.dp, 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(Modifier.weight(1f)) {
                                        Text(
                                            "${symbol.code}  ${symbol.name}",
                                            fontSize = 15.sp,
                                            fontWeight = FontWeight.Bold,
                                            color = MaterialTheme.colorScheme.onSurface,
                                        )
                                        Text(
                                            fullDetail,
                                            fontSize = 12.sp,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                    Column(horizontalAlignment = Alignment.End) {
                                        Text(
                                            quote?.let { activity.fmt(it.close) } ?: "—",
                                            fontSize = 16.sp,
                                            fontWeight = FontWeight.Bold,
                                            color = MaterialTheme.colorScheme.onSurface,
                                        )
                                        quote?.changePct?.let { changePct ->
                                            Text(activity.pct(changePct), fontSize = 13.sp, color = trendColor(changePct))
                                        }
                                    }
                                }
                                Row(
                                    Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.End,
                                ) {
                                    OutlineButton(
                                        "編輯",
                                        onClick = {
                                            if (activity.busy) return@OutlineButton
                                            editName = holding.name
                                            editShares = holding.shares.toString()
                                            editCost = (holding.totalCost / holding.shares).toString()
                                            editSharesError = null
                                            editCostError = null
                                            editHoldingTarget = holding
                                        },
                                    )
                                    Spacer(Modifier.width(6.dp))
                                    OutlineButton(
                                        "目標價",
                                        onClick = {
                                            if (activity.busy) return@OutlineButton
                                            val existing = store.targetPrice(holding.code)
                                            targetPriceText = existing?.price?.toString().orEmpty()
                                            targetNote = existing?.note.orEmpty()
                                            targetPriceError = null
                                            targetPriceTarget = symbol to quote?.close
                                            showTargetDialog = true
                                        },
                                    )
                                }
                            }
                        }
                    }
                }
                1 -> {
                    PrimaryButton(
                        "下載個股週預測日線",
                        onClick = {
                            if (!activity.busy) {
                                activity.runTask("正在下載持股日線…") {
                                    activity.downloadStockBars((store.holdings().map { it.code } + "0050").distinct())
                                }
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    HoldingsValueChartCard(activity)
                }
                2 -> PortfolioPanel(activity, positions, session)
                3 -> {
                    HoldingsAnalysisSection(activity, positions, targets)
                    HoldingsHealthSection(activity, positions)
                }
                4 -> {
                    PrimaryButton(
                        "記錄買進／賣出",
                        onClick = {
                            if (activity.busy) return@PrimaryButton
                            tradeAccountIndex = 0
                            tradeSideIndex = 0
                            tradeCode = ""
                            tradeShares = ""
                            tradePrice = ""
                            tradeDate = taipeiNow().toLocalDate().toString()
                            tradeFee = ""
                            funding = ""
                            tradeCodeError = null
                            tradeSharesError = null
                            tradePriceError = null
                            tradeDateError = null
                            tradeFeeError = null
                            tradeGeneralError = null
                            showTradeDialog = true
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    if (trades.isNotEmpty()) {
                        AppCard(
                            "我的交易紀錄",
                            actions = {
                                TextBtn(if (tradesExpanded) "收合" else "展開", onClick = { tradesExpanded = !tradesExpanded })
                            },
                        ) {
                            if (tradesExpanded) {
                                trades.forEachIndexed { index, (trade, gain) ->
                                    if (index > 0) Spacer(Modifier.height(6.dp))
                                    val side = if (trade.buy) "買進" else "賣出"
                                    val paid = if (trade.buy) "應付" else "淨收入"
                                    Text(
                                        "${trade.day} · ${trade.account} · $side ${trade.code} · ${activity.fmt(trade.shares)} 股 @ ${activity.fmt(trade.price)}",
                                        fontSize = 15.sp,
                                        color = MaterialTheme.colorScheme.onSurface,
                                    )
                                    if (trade.dividendCents > 0) Text("股息再投入 " + activity.fmt(trade.dividendCents / 100.0))
                                    val realized = gain?.let { " · 已實現損益 ${activity.signed(it)}" }.orEmpty()
                                    Text(
                                        "手續費 ${activity.fmt(trade.feeCents / 100.0)} · $paid ${activity.fmt(trade.settlement)}$realized",
                                        fontSize = 14.sp,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                    }
                }
                else -> {
                    AppCard("股息合計") {
                        MetricRow(
                            left = {
                                MetricCard("已入帳實收", activity.fmt(dividendTotals.paidNet), "${dividendTotals.paidCount} 筆")
                            },
                            right = {
                                MetricCard("待入帳", activity.fmt(dividendTotals.pendingNet), "${dividendTotals.pendingCount} 筆")
                            },
                        )
                        Spacer(Modifier.height(8.dp))
                        MetricCard(
                            "已入帳分配金額合計",
                            activity.fmt(dividendTotals.paidGross),
                            "全部帳戶合併",
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    PrimaryButton(
                        "股息入帳紀錄",
                        onClick = { if (!activity.busy) activity.open(Page.DIVIDENDS) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
    }

    if (showTradeDialog) {
        AlertDialog(
            onDismissRequest = { showTradeDialog = false },
            title = { Text("記錄股票交易") },
            text = {
                Column(
                    Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    AppDropdown(
                        "帳戶",
                        activity.accounts,
                        tradeAccountIndex,
                        onSelected = { tradeAccountIndex = it },
                    )
                    AppDropdown(
                        "買進／賣出",
                        listOf("買進", "賣出"),
                        tradeSideIndex,
                        onSelected = { tradeSideIndex = it },
                    )
                    AppTextField(tradeCode, { tradeCode = it; tradeCodeError = null }, "代號")
                    tradeCodeError?.let { Text(it, fontSize = 13.sp, color = UpRed) }
                    AppTextField(
                        tradeShares,
                        { tradeShares = it; tradeSharesError = null },
                        "股數",
                        keyboardType = KeyboardType.Number,
                    )
                    tradeSharesError?.let { Text(it, fontSize = 13.sp, color = UpRed) }
                    AppTextField(
                        tradePrice,
                        { tradePrice = it; tradePriceError = null },
                        "成交價格（元）",
                        keyboardType = KeyboardType.Decimal,
                    )
                    tradePriceError?.let { Text(it, fontSize = 13.sp, color = UpRed) }
                    AppTextField(tradeDate, { tradeDate = it; tradeDateError = null }, "成交日期 YYYY-MM-DD")
                    tradeDateError?.let { Text(it, fontSize = 13.sp, color = UpRed) }
                    AppTextField(
                        tradeFee,
                        { tradeFee = it; tradeFeeError = null },
                        "手續費（元，留白為 0）",
                        keyboardType = KeyboardType.Decimal,
                    )
                    if (tradeSideIndex == 0) AppTextField(funding, { funding = it; tradeGeneralError = null }, "使用已入帳股息（元，留白為 0）", keyboardType = KeyboardType.Decimal)
                    tradeFeeError?.let { Text(it, fontSize = 13.sp, color = UpRed) }
                    tradeGeneralError?.let { Text(it, fontSize = 13.sp, color = UpRed) }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val ticker = tradeCode.trim().uppercase(Locale.ROOT)
                        val count = tradeShares.toLongOrNull()
                        val unit = tradePrice.toDoubleOrNull()
                        val day = runCatching { LocalDate.parse(tradeDate.trim()) }.getOrNull()
                        val inputFee = tradeFee.trim()
                        val cents = if (inputFee.isEmpty()) 0L else runCatching {
                            inputFee.toBigDecimal().movePointRight(2).longValueExact()
                        }.getOrNull()
                        tradeCodeError = if (!ticker.matches(Regex("[0-9][0-9A-Z]{3,9}"))) "請輸入台股代號" else null
                        tradeSharesError =
                            if (count == null || count !in 1..100_000_000) "請輸入有效股數" else null
                        tradePriceError =
                            if (unit == null || !(unit > 0 && unit <= 1_000_000)) "請輸入有效成交價" else null
                        tradeDateError = if (day == null || day > taipeiToday()) "請輸入有效日期" else null
                        tradeFeeError =
                            if (cents == null || cents !in 0..1_000_000_000_000L) "請輸入有效金額，最多兩位小數" else null
                        if (tradeCodeError != null || tradeSharesError != null || tradePriceError != null ||
                            tradeDateError != null || tradeFeeError != null
                        ) return@TextButton
                        val funded = if (tradeSideIndex != 0 || funding.isBlank()) 0L else runCatching {
                            funding.trim().toBigDecimal().movePointRight(2).longValueExact()
                        }.getOrNull()
                        if (funded == null || funded < 0) {
                            tradeGeneralError = "股息投入須為非負金額，最多兩位小數"
                            return@TextButton
                        }
                        val trade = StockTrade(
                            activity.accounts[tradeAccountIndex],
                            ticker,
                            store.quote(ticker)?.name ?: ticker,
                            tradeSideIndex == 0,
                            requireNotNull(count),
                            requireNotNull(unit),
                            requireNotNull(day),
                            requireNotNull(cents),
                            funded,
                        )
                        val result = runCatching { store.recordStockTrade(trade) }
                        if (result.isFailure) {
                            tradeGeneralError = result.exceptionOrNull()?.message ?: "交易未儲存"
                        } else {
                            showTradeDialog = false
                            activity.open(Page.HOLDINGS)
                            activity.appState.refresh()
                        }
                    },
                ) { Text("記錄") }
            },
            dismissButton = {
                TextButton(onClick = { showTradeDialog = false }) { Text("取消") }
            },
        )
    }

    editHoldingTarget?.let { existing ->
        AlertDialog(
            onDismissRequest = { editHoldingTarget = null },
            title = { Text("編輯持股") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        "${existing.account} · ${existing.code}",
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    AppTextField(editName, { editName = it }, "名稱")
                    AppTextField(
                        editShares,
                        { editShares = it; editSharesError = null },
                        "股數",
                        keyboardType = KeyboardType.Number,
                    )
                    editSharesError?.let { Text(it, fontSize = 13.sp, color = UpRed) }
                    AppTextField(
                        editCost,
                        { editCost = it; editCostError = null },
                        "含手續費平均成本",
                        keyboardType = KeyboardType.Decimal,
                    )
                    editCostError?.let { Text(it, fontSize = 13.sp, color = UpRed) }
                }
            },
            confirmButton = {
                Row {
                    TextButton(
                        onClick = {
                            editHoldingTarget = null
                            activity.confirm("刪除 ${existing.code}？", "下一次同步會將這個帳戶的該項部位歸零。") {
                                store.deleteHolding(existing)
                                activity.appState.refresh()
                            }
                        },
                    ) { Text("刪除", color = UpRed) }
                    TextButton(
                        onClick = {
                            val count = editShares.toLongOrNull()
                            val average = editCost.toDoubleOrNull()
                            editSharesError =
                                if (count == null || count !in 1L..10_000_000_000L) "請輸入有效股數" else null
                            editCostError =
                                if (average == null || average !in 0.0..1e12) "請輸入有效成本" else null
                            if (editSharesError != null || editCostError != null) return@TextButton
                            val title = editName.trim().ifEmpty { store.quote(existing.code)?.name ?: existing.code }
                            store.putHolding(
                                existing.copy(
                                    name = title.take(80),
                                    shares = requireNotNull(count),
                                    averageCost = requireNotNull(average),
                                    buyFeeCents = 0L,
                                ),
                            )
                            editHoldingTarget = null
                            activity.appState.refresh()
                        },
                    ) { Text("儲存") }
                }
            },
            dismissButton = {
                TextButton(onClick = { editHoldingTarget = null }) { Text("取消") }
            },
        )
    }

    if (showTargetDialog) {
        val (symbol, close) = targetPriceTarget
        val existing = store.targetPrice(symbol.code)
        AlertDialog(
            onDismissRequest = { showTargetDialog = false },
            title = { Text("設定目標價") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        "${symbol.code}  ${symbol.name}${close?.let { " · 現價 ${activity.fmt(it)}" }.orEmpty()}\n目標價為自行設定的研究紀錄，非投資建議。",
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    AppTextField(
                        targetPriceText,
                        { targetPriceText = it; targetPriceError = null },
                        "目標價（元）",
                        keyboardType = KeyboardType.Decimal,
                    )
                    targetPriceError?.let { Text(it, fontSize = 13.sp, color = UpRed) }
                    AppTextField(targetNote, { targetNote = it }, "備註／理由（可選）")
                    Text(
                        "設定後會即時顯示目前價位與目標的差距。",
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            },
            confirmButton = {
                Row {
                    if (existing != null) {
                        TextButton(
                            onClick = {
                                showTargetDialog = false
                                activity.confirm("清除 ${symbol.code} 的目標價？", "之後會顯示為「未設定」。") {
                                    store.clearTargetPrice(symbol.code)
                                    activity.appState.refresh()
                                }
                            },
                        ) { Text("清除") }
                    }
                    TextButton(
                        onClick = {
                            val value = targetPriceText.toDoubleOrNull()
                            targetPriceError =
                                if (value == null || value <= 0 || value > 1_000_000) "請輸入有效目標價（大於 0）" else null
                            if (targetPriceError != null) return@TextButton
                            store.saveTargetPrice(
                                MarketStore.TargetPrice(
                                    symbol.code,
                                    requireNotNull(value),
                                    targetNote.trim().take(200),
                                ),
                            )
                            showTargetDialog = false
                            activity.appState.refresh()
                        },
                    ) { Text("儲存") }
                }
            },
            dismissButton = {
                TextButton(onClick = { showTargetDialog = false }) { Text("取消") }
            },
        )
    }
}

/**
 * 持股分析組（a61）：每檔的方法六下週預測與目標價差距彙整。
 * 數字與明細列同一組（weeklyCallText／targetPriceLine），僅彙整顯示，
 * 不新增計算或建議；點檔名進深入區。
 */
@Composable
private fun HoldingsAnalysisSection(
    activity: MainActivity,
    positions: List<Holding>,
    targets: Map<String, MarketStore.TargetPrice>,
) {
    if (positions.isEmpty()) {
        AppCard("持股分析") {
            EmptyHint("尚無持股。")
        }
        return
    }
    AppCard("持股分析 · 方法六下週預測與目標價") {
        Text(
            "每檔的方法六下週預測與目標價差距，與明細列同一組數字，僅彙整顯示；不是買賣建議。",
            fontSize = 13.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        positions.forEach { holding ->
            val symbol = WatchSymbol(holding.code, holding.name)
            val quote = activity.store.quote(holding.code)
            val weekly = activity.weeklyCallText(holding.code)
            val targetLine = activity.targetPriceLine(holding.code, quote?.close, targets)
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Column(
                Modifier
                    .fillMaxWidth()
                    .clickable { if (!activity.busy) activity.openFocus(symbol) }
                    .padding(0.dp, 8.dp, 0.dp, 8.dp),
            ) {
                Text(
                    "${symbol.code}  ${symbol.name} · ${quote?.let { activity.fmt(it.close) } ?: "尚無行情"}",
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Text(
                    weekly ?: "日線不足 130 筆，算不出下週預測。",
                    fontSize = 13.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    targetLine,
                    fontSize = 13.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

/**
 * 總市值走勢卡（對照 Space 版 HoldingsValueChart，見 HoldingsValueHistory.kt）。
 * 放在持股總覽各帳戶卡片之後、交易紀錄之前（與 Space 放在持股表之後、
 * StockTradesCard 之前的位置相同）。預設合併合計，可切換單看一個帳戶；
 * 走勢圖單位為萬元（TrendChart 右側刻度），下方文字列出首末日的完整金額。
 * 指標可切「總市值／未實現損益」（a55）：損益＝當日總市值 − 當日總成本，
 * 成本與持股總覽同一口徑逐日重建，零線以上紅色、以下綠色。
 */
@Composable
private fun HoldingsValueChartCard(activity: MainActivity) {
    val store = activity.store
    val views = listOf("合併合計") + activity.accounts
    var view by remember { mutableStateOf(0) }
    // 指標切換（a55）：0 總市值、1 未實現損益（當日總市值 − 當日總成本）。
    var metric by remember { mutableStateOf(0) }
    val isPnl = metric == 1
    val metricLabel = if (isPnl) "未實現損益" else "總市值"
    val series = HoldingsValueHistory.compute(
        store,
        store.holdings(),
        store.allStockTrades(),
        activity.accounts,
    )
    val rawPoints = if (view == 0) series.combined
    else series.perAccount[views[view]] ?: emptyList()
    // 損益曲線只取成本重建得出來的日子（cost == null 的日子不列入）。
    val points = if (isPnl) rawPoints.filter { it.cost != null } else rawPoints
    val valueOf = { p: HoldingsValuePoint ->
        if (isPnl) p.total - (p.cost ?: 0.0) else p.total
    }
    val viewLabel = views.getOrElse(view) { "合併合計" }

    AppCard("總市值走勢") {
        SegmentedToggle(
            "總市值",
            "未實現損益",
            !isPnl,
            onSelect = { first -> metric = if (first) 0 else 1 },
        )
        Spacer(Modifier.height(8.dp))
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            views.forEachIndexed { index, label ->
                val modifier = Modifier.weight(1f)
                if (index == view) {
                    PrimaryButton(label, onClick = { view = index }, modifier = modifier)
                } else {
                    OutlineButton(label, onClick = { view = index }, modifier = modifier)
                }
            }
        }
        Spacer(Modifier.height(10.dp))
        if (points.isEmpty()) {
            EmptyHint(
                if (isPnl) {
                    "${viewLabel}目前還沒有完整的每日未實現損益紀錄：某日所有持股都有 " +
                        "收盤價、且當日成本能完整重建才會列入。請先點上方「下載個股週預測日線」" +
                        "下載持股日線，隨每日行情更新逐日累積。"
                } else {
                    "${viewLabel}目前還沒有完整的每日總市值紀錄：某日所有持股都有收盤價才會列入。" +
                        "請先點上方「下載個股週預測日線」下載持股日線，隨每日行情更新逐日累積。"
                },
            )
        } else if (points.size == 1) {
            val only = points[0]
            EmptyHint(
                "${viewLabel}目前只有 1 個紀錄日（${only.date}，$metricLabel ${activity.fmt(valueOf(only))} 元），" +
                    "累積到 2 個交易日後就會畫出走勢線。",
            )
        } else {
            val first = points.first()
            val last = points.last()
            val firstVal = valueOf(first)
            val lastVal = valueOf(last)
            val change = lastVal - firstVal
            // 損益不列區間變化百分比（Space 同款：百分比只對總市值有意義）。
            val changePct =
                if (!isPnl && first.total > 0) change / first.total * 100 else null
            val fmtVal = { v: Double ->
                if (isPnl) activity.signedWhole(v) else activity.fmt(v)
            }
            Text(
                "走勢圖單位：萬元",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(4.dp))
            // 月份標示（a53，對照 Space monthStarts）：YYYY-MM 變化處
            // 即每月首個紀錄點，於日期列下方渲染「N月」。
            val monthLabels = points.mapIndexedNotNull { i, p ->
                if (i == 0 || p.date.year != points[i - 1].date.year ||
                    p.date.monthValue != points[i - 1].date.monthValue
                ) i to "${p.date.monthValue}月" else null
            }
            TrendChart(
                series = listOf(
                    ChartSeries(
                        viewLabel,
                        points.map { valueOf(it) / 10000.0 },
                        MaterialTheme.colorScheme.primary,
                    ),
                ),
                // 圖高 206dp（a52，對照 Space 190→206）：底部留白加大後
                // 繪圖區仍有約 160dp 高。
                heightDp = 206,
                xStartLabel = first.date.toString(),
                xEndLabel = last.date.toString(),
                monthLabels = monthLabels,
                // 損益以零線為界（a55）：零上紅色（賺）、零下綠色（虧），
                // 跨零處分段著色；值域必含 0。
                zeroLine = isPnl,
                aboveColor = UpRed,
                belowColor = DownGreen,
            )
            Spacer(Modifier.height(6.dp))
            // 摘要分兩段直向排列（a51，對照 Space 兩段式摘要）：
            // 第一段日期區間＋紀錄日數，第二段起訖數值與區間變化
            // 以 flex-wrap 間距分開；行高 1.7（14sp 字 → 23.8sp）。
            // 數字與值來源未改。
            Column(
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    "${first.date} → ${last.date}・共 ${points.size} 個紀錄日",
                    fontSize = 14.sp,
                    lineHeight = 24.sp,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                @OptIn(ExperimentalLayoutApi::class)
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        "${first.date} $metricLabel ${fmtVal(firstVal)}",
                        fontSize = 14.sp,
                        lineHeight = 24.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Text(
                        "→ ${last.date} $metricLabel ${fmtVal(lastVal)}",
                        fontSize = 14.sp,
                        lineHeight = 24.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    UpDownText(
                        "區間變化 ${activity.signedWhole(change)}" +
                            (changePct?.let { "（${activity.pct(it)}）" } ?: ""),
                        change,
                        fontSizeSp = 14,
                    )
                }
            }
        }
        Spacer(Modifier.height(6.dp))
        Text(
            "每日收盤價 × 當日股數；收盤價來自 stock_bars（上市股證交所 " +
                "STOCK_DAY 逐月回補近 13 個月、上櫃股 Yahoo 年線補齊），曲線往前 " +
                "延伸到約一年前，延伸段是以目前部位股數回推的回推值，不是當日實際 " +
                "紀錄的市值；00662 的 1 拆 5 已按分割比例還原早期價格。某日只要有一檔 " +
                "持股缺當日報價，該日就不列入，不補值、不推估。舊月份需再點一次 " +
                "「下載個股週預測日線」才會補進。切換到未實現損益時，每個紀錄日的損益＝" +
                "當日總市值 − 當日總成本，當日成本以當日各檔股數 × 當日平均成本逐檔加總，" +
                "與持股總覽的未實現損益同一口徑；零線以上為賺、以下為虧，成本無法完整 " +
                "重建的日子同樣不列入、不補值。成本是從目前均價與交易紀錄反推的：直接 " +
                "「編輯持股」改股數不會留交易紀錄，該檔的歷史成本會失真；已全數賣出的 " +
                "部位若非全程由交易紀錄建立，成本也無法重建。Android 用收盤價且以目前 " +
                "股數反推，數值與 Space 可能略有出入。",
            fontSize = 13.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}
