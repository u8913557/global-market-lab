package app.globalmarketlab.mobile

import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale

/**
 * 模擬交易頁（Compose 重寫，對照 MainActivity.paper()／simComparison()／
 * simAccountDetail()／mantraAccountDetail()／simParamPanel()）。
 *
 * 內容：上方的舊雙均線模擬帳本（現金／指數單位／近 60 筆成交／均線參數），
 * 以及下方的策略比較區——七本帳戶＋口訣帳戶 era 2 的八本合併排名、
 * 展開明細、檢查點手動執行、每本帳戶參數面板、口訣預告卡。
 *
 * 資料一律在 composable 內直接讀 store；重組由 AppState.tick 與
 * MainActivity 的 mutableStateOf 狀態驅動。背景工作走 activity.runTask；
 * 單純的本機寫入後呼叫 activity.appState.refresh()（舊版 render() 的
 * 等價物）觸發重組。
 */
@Composable
fun SimPage(activity: MainActivity) {
    val store = activity.store
    val today = taipeiToday()

    // 舊版 simComparison() 開頭每次 render 都先 ensure；這裡每個 tick
    // 做一次（AppScaffold 以 key(page, tick) 重建本頁，tick 變動即重跑）。
    val tick = activity.appState.tick
    remember(tick) {
        store.ensureSimAccounts(today)
        store.ensureMantraAccount()
        Unit
    }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(activity.appState.scrollState)
            .padding(16.dp, 12.dp, 16.dp, 24.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        SimComparisonSection(activity, today)
        if (store.paperStart() != null) PaperSection(activity)
    }
}

// ------------------------------------------------------------------
// 舊雙均線模擬帳本（MainActivity.paper()）
// ------------------------------------------------------------------
@Composable
private fun PaperSection(activity: MainActivity) {
    val store = activity.store
    val busy = activity.busy
    val start = store.paperStart()
    val records = store.paper()
    val latest = records.lastOrNull()?.first

    AppCard("舊版雙均線指數帳本") {
        Text(
            if (start == null) "尚未開始" else "已啟用 · 起始日 $start",
            fontSize = 16.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            "現金 NT$ ${activity.fmt(latest?.cash ?: 1_000_000.0)}",
            fontSize = 23.sp,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Text("指數單位 ${activity.fmt(latest?.units ?: 0.0)}", fontSize = 15.sp)
        Text(
            "依前一交易日收盤訊號模擬，成交以次日開盤價計算。",
            fontSize = 15.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    if (start == null) {
        PrimaryButton(
            "開始本機模擬",
            onClick = {
                store.startPaper(taipeiToday())
                activity.appState.refresh()
            },
            modifier = Modifier.fillMaxWidth(),
            enabled = !busy,
        )
    } else {
        PrimaryButton(
            "更新行情並檢查模擬交易",
            onClick = { activity.refresh() },
            modifier = Modifier.fillMaxWidth(),
            enabled = !busy,
        )
        PaperMaPanel(activity)
    }
    records.asReversed().filter { it.first.side != null }.take(60).forEach { (entry, price) ->
        AppCard("${entry.date} · ${activity.side(entry.side)}") {
            Text(
                "成交價 ${activity.fmt(price ?: 0.0)} · 現金 ${activity.fmt(entry.cash)}",
                fontSize = 15.sp,
            )
        }
    }
}

@Composable
private fun PaperMaPanel(activity: MainActivity) {
    val store = activity.store
    val busy = activity.busy
    val (fast, slow) = store.paperMa()
    var fastText by remember { mutableStateOf(fast.toString()) }
    var slowText by remember { mutableStateOf(slow.toString()) }

    AppCard("雙均線參數") {
        Text("目前：短均線 $fast 日 · 長均線 $slow 日", fontSize = 15.sp)
        Text("短均線", fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        AppTextField(
            value = fastText,
            onValueChange = { fastText = it },
            label = "短均線天數",
            keyboardType = KeyboardType.Number,
        )
        Text("長均線", fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        AppTextField(
            value = slowText,
            onValueChange = { slowText = it },
            label = "長均線天數",
            keyboardType = KeyboardType.Number,
        )
        Text(
            "短均線 2–60 日，長均線 5–200 日，短均線須小於長均線。",
            fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            "新參數只影響之後的交易訊號，過去的交易紀錄不變。",
            fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    PrimaryButton(
        "儲存均線參數",
        onClick = {
            val newFast = fastText.trim().toIntOrNull()
            val newSlow = slowText.trim().toIntOrNull()
            val error = when {
                newFast == null || newSlow == null -> "請輸入整數天數。"
                else -> MarketEngine.validateMaParams(newFast, newSlow)
            }
            if (error != null) {
                activity.showStatus(error)
                return@PrimaryButton
            }
            if (!store.savePaperMa(requireNotNull(newFast), requireNotNull(newSlow))) {
                activity.showStatus("尚未開始模擬，請先開始本機模擬。")
                return@PrimaryButton
            }
            activity.showStatus("已儲存：短均線 $newFast 日 · 長均線 $newSlow 日，之後的訊號用新參數計算。")
            activity.appState.refresh()
        },
        modifier = Modifier.fillMaxWidth(),
        enabled = !busy,
    )
}

// ------------------------------------------------------------------
// 策略比較區（MainActivity.simComparison()）
// ------------------------------------------------------------------
@Composable
private fun SimComparisonSection(activity: MainActivity, today: java.time.LocalDate) {
    val store = activity.store
    val busy = activity.busy
    val states = store.simAccounts()
    // 比較區報價：口訣宇宙由當下觀察名單動態推導（MantraAccount.universe），
    // 七本帳戶只持有 21 檔（TRADABLE_UNIVERSE）；取兩者聯集才夠估值——
    // 即使觀察名單刪掉某檔 21 檔宇宙的股票，七本帳戶的估值也不受影響。
    val mantraUniverse = MantraAccount.universe(store.watchlist().map { it.code })
    val prices = (mantraUniverse + SimAccounts.TRADABLE_UNIVERSE).distinct().mapNotNull { code ->
        store.quote(code)?.let { code to it.close }
    }.toMap()
    val ranked = SimAccounts.rankAccounts(states, prices)
    val mantraRow = store.mantraAccount()?.let { MantraAccount.rankRow(it, prices, maxOf(today, MantraAccount.START_DATE)) }
    val merged = MantraAccount.mergeRanking(ranked, mantraRow)
    val last = store.simLastCheckpoint()

    AppCard("策略比較（八本模擬帳戶）") {
        Text(
            "各 NT$1,000,000 開局 · 同一批 09:05／12:10／13:20 檢查點 · 口訣帳戶 2026-12-10 開局、費稅 0；口訣任選最多 10 檔（自選池為觀察名單扣除 16 檔核心）、換股須先全賣；其餘七本同一套真實成本（手續費 0.1425%×0.6 折、低消 NT$20，賣出稅 ETF 0.1%／股票 0.3%）",
            fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            last?.let { "上次檢查點：${it.first} ${it.second.label} · ${it.third} 筆交易" }
                ?: "尚未執行檢查點",
            fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            "依開局報酬率排序；點一本帳戶展開明細與參數。",
            fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    if (!MantraAccount.isLive(today)) {
        AppCard("口訣策略 · 預告") {
            Text(
                MantraAccount.previewMessage(today),
                fontSize = 15.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
    val slot = SimCheckpointRunner.currentCheckpoint(taipeiNow())
    PrimaryButton(
        when {
            slot != null -> "執行檢查點（${slot.label}）"
            taipeiNow().toLocalTime() < java.time.LocalTime.of(9, 5) -> "執行檢查點（09:05 後開放）"
            else -> "執行檢查點（今日時段已過）"
        },
        onClick = {
            activity.runTask(
                "正在執行檢查點…",
                { message: String ->
                    activity.showStatus(message)
                    activity.appState.refresh()
                },
            ) {
                SimCheckpointRunner.run(activity.applicationContext, store)
            }
        },
        modifier = Modifier.fillMaxWidth(),
        enabled = !busy,
    )
    merged.forEach { row ->
        val expanded = activity.expandedSim == row.key
        OutlineButton(
            "${row.label}　總值 ${activity.fmt(row.totalValue)}　${activity.pct(row.returnPct)}${if (expanded) " ▲" else " ▼"}",
            onClick = {
                activity.expandedSim = if (expanded) null else row.key
            },
            modifier = Modifier.fillMaxWidth(),
            enabled = !busy,
        )
        if (expanded) {
            if (row.key == MantraAccount.KEY) {
                MantraAccountDetail(activity, row, prices)
            } else {
                val key = SimAccounts.SimAccountKey.entries.first { it.key == row.key }
                SimAccountDetail(activity, key, ranked.first { it.key == key }, prices)
            }
            SimAccountHistory(activity, row.key, row.label)
        }
    }
}

@Composable
private fun SimAccountHistory(activity: MainActivity, accountKey: String, label: String) {
    val store = activity.store
    val archives = store.simArchives(accountKey)
    var expanded by remember(accountKey) { mutableStateOf<Long?>(null) }
    var legacyOpen by remember(accountKey) { mutableStateOf<String?>(null) }
    val legacy = when (accountKey) {
        SimAccounts.SimAccountKey.MA_CROSS.key -> store.previousPaperTrades("MA")
        SimAccounts.SimAccountKey.BBANDS.key -> store.previousPaperTrades("BOLLINGER")
        else -> emptyList()
    }
    AppCard("重新開局與歷史交易") {
        OutlineButton("重新開局", enabled = !activity.busy, onClick = {
            activity.confirm("重新開局 $label？", "這一期的持股、交易和每日總值會封存。新帳以 NT$1,000,000 現金、零持股開始。") {
                activity.runTask("正在封存帳本…", { message: String ->
                    activity.showStatus(message)
                    activity.appState.refresh()
                }) {
                    synchronized(SimCheckpointRunner) {
                        if (store.restartSimAccount(accountKey, archives.firstOrNull()?.id, taipeiToday()))
                            "已封存舊帳並重新開局。" else "帳本已變更，請重新開啟帳戶明細。"
                    }
                }
            }
        })
        for (archive in archives) {
            OutlineButton("封存 #${archive.id} · era ${archive.era} · ${archive.start} ～ ${archive.end}", onClick = {
                expanded = if (expanded == archive.id) null else archive.id
            })
            if (expanded == archive.id) {
                Text("封存現金 NT$${activity.fmt(archive.cash)}")
                val trades = store.archivedSimTrades(archive.id)
                if (trades.isEmpty()) Text("這一期沒有交易。")
                for (trade in trades) {
                    Text("${trade.date} ${trade.checkpoint} · ${trade.side} ${trade.code} ${trade.shares} 股 @ ${activity.fmt(trade.price)}")
                    Text(trade.signal, fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        for ((title, trades) in legacy) {
            OutlineButton(title, onClick = { legacyOpen = if (legacyOpen == title) null else title })
            if (legacyOpen == title) {
                if (trades.isEmpty()) Text("這一期沒有交易。")
                trades.forEach { Text(it) }
            }
        }
    }
}

// ------------------------------------------------------------------
// 一本帳戶的展開明細（MainActivity.simAccountDetail()）
// ------------------------------------------------------------------
@Composable
private fun SimAccountDetail(
    activity: MainActivity,
    key: SimAccounts.SimAccountKey,
    entry: SimAccounts.SimRankedAccount,
    prices: Map<String, Double>,
) {
    val store = activity.store
    val state = store.simAccounts().find { it.key == key } ?: return
    AppCard("${key.label} · 明細") {
        Text(
            "總值 ${activity.fmt(entry.totalValue)} · 現金 ${activity.fmt(entry.cash)} · 部位市值 ${activity.fmt(entry.positionsValue)} · 報酬 ${activity.pct(entry.returnPct)}",
            fontSize = 15.sp,
        )
        if (state.positions.isEmpty()) {
            Text("目前無持股。", fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        state.positions.values.forEach { pos ->
            val price = prices[pos.code]
            val value = (price ?: pos.avgCost) * pos.shares
            Text(
                "${pos.code}　${pos.shares} 股 @ 均價 ${activity.fmt(pos.avgCost)}" +
                    (price?.let { " · 現價 ${activity.fmt(it)} · 市值 ${activity.fmt(value)}" } ?: " · 尚無報價"),
                fontSize = 15.sp,
            )
        }
        val trades = store.simTrades(key, 10)
        if (trades.isEmpty()) {
            Text("尚無交易紀錄。", fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        trades.forEach { trade ->
            Text(
                "${trade.date} ${trade.checkpoint.label} · ${trade.side.label} ${trade.code} ${trade.shares} 股 @ ${activity.fmt(trade.price)} · 手續費 ${activity.fmt(trade.commission)}" +
                    (if (trade.tax > 0) " · 稅 ${activity.fmt(trade.tax)}" else "") +
                    (trade.realizedPnl?.let { " · 已實現 ${activity.fmt(it)}" } ?: ""),
                fontSize = 14.sp,
            )
            Text(trade.signal, fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    SimParamPanel(activity, key, store.simParams())
}

// ------------------------------------------------------------------
// 口訣帳戶的展開明細（MainActivity.mantraAccountDetail()）
// ------------------------------------------------------------------
@Composable
private fun MantraAccountDetail(
    activity: MainActivity,
    row: MantraAccount.RankedRow,
    prices: Map<String, Double>,
) {
    val store = activity.store
    val state = store.mantraAccount() ?: return
    AppCard("${MantraAccount.LABEL} · 明細") {
        Text(
            "總值 ${activity.fmt(row.totalValue)} · 現金 ${activity.fmt(row.cash)} · 部位市值 ${activity.fmt(row.positionsValue)} · 報酬 ${activity.pct(row.returnPct)}",
            fontSize = 15.sp,
        )
        if (state.positions.isEmpty()) {
            Text("目前無持股。", fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        state.positions.values.forEach { pos ->
            val price = prices[pos.code]
            val value = (price ?: pos.avgCost) * pos.shares
            Text(
                "${pos.code}　${pos.shares} 股 @ 均價 ${activity.fmt(pos.avgCost)}" +
                    (price?.let { " · 現價 ${activity.fmt(it)} · 市值 ${activity.fmt(value)}" } ?: " · 尚無報價"),
                fontSize = 15.sp,
            )
        }
        if (state.pendingBuy.isNotEmpty()) {
            Text(
                "口訣 02 待買（次一交易日執行）：${state.pendingBuy.sorted().joinToString("、") { code ->
                    state.pendingBuyDates[code]?.let { "$code（${it.monthValue}/${it.dayOfMonth} 排入）" } ?: code
                }}",
                fontSize = 15.sp,
            )
        }
        val trades = store.mantraTrades(10)
        if (trades.isEmpty()) {
            Text("尚無交易紀錄。", fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        trades.forEach { trade ->
            Text(
                "${trade.date} ${trade.checkpoint.label} · ${trade.side.label} ${trade.code} ${trade.shares} 股 @ ${activity.fmt(trade.price)}" +
                    (trade.realizedPnl?.let { " · 已實現 ${activity.fmt(it)}" } ?: ""),
                fontSize = 14.sp,
            )
            Text(trade.signal, fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    AppCard("${MantraAccount.LABEL} · 參數") {
        Text(
            "門檻依口訣原文固定：大漲／大跌 ±1%、橫盤 ±0.3%，無可調參數。成績頁方法二面板的門檻只影響口訣歷史回測，不影響本帳戶的即時判斷。",
            fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

// ------------------------------------------------------------------
// 一本帳戶的參數面板（MainActivity.simParamPanel()／formatParam()）
// ------------------------------------------------------------------
@Composable
private fun SimParamPanel(
    activity: MainActivity,
    key: SimAccounts.SimAccountKey,
    params: SimAccounts.SimParams,
) {
    val store = activity.store
    val busy = activity.busy
    val defs = SimAccounts.paramDefs(key)
    if (defs.isEmpty()) {
        AppCard("${key.label} · 參數") {
            Text(
                "買進持有無參數：開局第一個檢查點現金全數買進 0050，之後不再交易。",
                fontSize = 14.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        return
    }
    val values = params.valuesFor(key)
    val fieldValues = remember(key) {
        defs.associate { def ->
            def.key to mutableStateOf(formatParam(values[def.key] ?: def.def, def.decimals))
        }
    }
    AppCard("${key.label} · 參數") {
        defs.forEach { def ->
            Text(
                "${def.label}（${formatParam(def.min, def.decimals)}–${formatParam(def.max, def.decimals)}）",
                fontSize = 14.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            AppTextField(
                value = fieldValues.getValue(def.key).value,
                onValueChange = { fieldValues.getValue(def.key).value = it },
                label = def.label,
                keyboardType = KeyboardType.Decimal,
            )
        }
        Text(
            "新參數只影響之後的檢查點，過去的交易紀錄不變。",
            fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    PrimaryButton(
        "儲存${key.label}參數",
        onClick = {
            val parsed = mutableMapOf<String, Double>()
            for (def in defs) {
                val raw = fieldValues.getValue(def.key).value.trim().toDoubleOrNull()
                if (raw == null) {
                    activity.showStatus("「${def.label}」請輸入數字。")
                    return@PrimaryButton
                }
                if (raw < def.min || raw > def.max) {
                    activity.showStatus("「${def.label}」須在 ${formatParam(def.min, def.decimals)}–${formatParam(def.max, def.decimals)} 之間。")
                    return@PrimaryButton
                }
                parsed[def.key] = raw
            }
            val saved = store.saveSimParams(key, parsed)
            activity.showStatus(
                "已儲存${key.label}參數：" +
                    defs.joinToString("、") { "${it.label} ${formatParam(saved.getValue(it.key), it.decimals)}" } +
                    "，之後的檢查點用新參數計算。",
            )
            activity.appState.refresh()
        },
        modifier = Modifier.fillMaxWidth(),
        enabled = !busy,
    )
}

private fun formatParam(value: Double, decimals: Int) =
    String.format(Locale.TAIWAN, "%.${decimals}f", value)
