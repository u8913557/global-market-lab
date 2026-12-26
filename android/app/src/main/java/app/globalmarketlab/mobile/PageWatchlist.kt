package app.globalmarketlab.mobile

import kotlinx.coroutines.launch

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * 觀察名單頁（MainActivity.watchlist() 的 Compose 重寫）。
 *
 * 內容：台股觀察名單（每檔代碼、名稱、現價、漲跌幅、方法六下週預測、
 * 目標價）與美股觀察 13 檔（美元計價、方法六下週預測、目標價）。
 * 點台股列展開下方深入區（專注卡片）；美股只有摘要，不進深入區。
 * 目標價用 Compose AlertDialog 設定／清除。
 * 舊版 watchlist() 本身沒有移除觀察股的操作（移除在專注頁），
 * 所以本頁也不提供移除。
 *
 * 訊號燈（a47）：燈號池從觀察名單動態推導（台股池＝觀察名單台股形狀代號、
 * 美股池＝觀察名單全字母代號；該市場為空時備援舊靜態清單——台股 32 檔、
 * 美股 13 檔），每檔都有燈號欄（本頁卡片列），
 * 點「燈號」開對話框看逐條條件與指標快照；基準日美股標美東、台股
 * 標台灣。燈號來自本機 signal_bars 日線（Yahoo 1 年 OHLC），開頁
 * 時用已存日線即算，「更新燈號」按鈕才抓網路；每日寫入由背景
 * SimCheckpointJob（Job 580）兼跑（美股 05:45、台股 14:05）。
 * 資料不到 60 根日線或抓不到、過舊，一律顯示「資料不足」。
 *
 * 型態與背離（a58）：每天台股收盤後掃描台股池 32 檔，標出 K 線型態、
 * 背離、量價異常三類事實訊號（PatternScan.scanPatterns，與 Space
 * 同一套規則）；點任一項進專注頁看該檔 K 線圖。開頁用已存
 * signal_bars 日線即算（與燈號同一架構），「更新型態與背離」按鈕
 * 才抓網路；每日寫入由同一支背景 Job 的 14:05 時段兼跑。
 * 只標示事實，不提供買賣建議；17 種定義列在本區下方。
 *
 * 行事曆美股事件「看行情」跳轉（a45）：MainActivity.watchlistJumpToUs
 * 為 true 時，本頁切到美股摘要、捲動至美股觀察卡片（下方 US_CARD_INDEX），用後即清。
 *
 * 深入區（a59，對照 Space 觀察名單頁合併專注頁）：專注頁不再是獨立
 * 分頁，導覽只剩「觀察名單」。開頁只顯示摘要；點台股列／燈號／
 * 型態項目選取一檔後，下方展開深入區（FocusDetailContent）並自動
 * 捲到它，再點同一檔收起；「回到摘要」收起並捲回頂部。美股只有
 * 摘要，不進深入區。外部跳轉帶指定標的（搜尋／持股／排行／行事曆）
 * 時直接展開該檔深入區。
 */
// 台股摘要 LazyColumn 項目順序：說明／搜尋／下載台股日線／更新燈號／
// 更新型態與背離／回放驗證／觀察股／台股燈號／型態與背離／深入區。
private const val TW_DEEP_INDEX = 9
// 美股摘要 LazyColumn 項目順序：說明／下載美股日線／美股觀察。
private const val US_CARD_INDEX = 2

@Composable
fun WatchlistPage(activity: MainActivity) {
    val store = activity.store
    val watched = store.watchlist()
    val targets = store.targetPrices()
    var targetSymbol by remember { mutableStateOf<WatchSymbol?>(null) }
    var targetClose by remember { mutableStateOf<Double?>(null) }
    var lightDetail by remember { mutableStateOf<SignalLights.LightRow?>(null) }
    var replayText by remember { mutableStateOf<String?>(null) }
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val group = activity.watchlistGroup
    val deep = activity.deepSymbol

    // 行事曆美股事件跳轉：切到美股摘要、捲動至美股觀察卡片後清除旗標（下次進頁不再跳）。
    LaunchedEffect(activity.watchlistJumpToUs) {
        if (activity.watchlistJumpToUs) {
            activity.watchlistJumpToUs = false
            runCatching { listState.scrollToItem(US_CARD_INDEX) }
        }
    }

    // 選取台股（本頁點列／燈號／型態項目，或外部跳轉帶指定標的）後
    // 展開深入區並捲到它；重選已展開的同一檔（nonce 遞增）同樣捲到深入區。
    LaunchedEffect(deep, activity.watchlistDeepNonce, group) {
        if (deep != null && group == 0) {
            runCatching { listState.scrollToItem(TW_DEEP_INDEX) }
        }
    }

    // 燈號用已存日線即算（不碰網路），10 分鐘記憶體快取；tick 變動時重算。
    val usLights = remember(activity.appState.tick) {
        SignalLights.cachedLights(store, SignalLights.MARKET_US)
    }
    val twLights = remember(activity.appState.tick) {
        SignalLights.cachedLights(store, SignalLights.MARKET_TW)
    }
    // 燈號池（a47）：與燈號引擎同一份動態推導（觀察名單 → 池；為空時備援靜態清單）。
    val usPool = remember(activity.appState.tick) {
        SignalLights.pool(store, SignalLights.MARKET_US)
    }
    val twPool = remember(activity.appState.tick) {
        SignalLights.pool(store, SignalLights.MARKET_TW)
    }
    val usBySymbol = usLights.associateBy { it.symbol }
    val twBySymbol = twLights.associateBy { it.symbol }
    // 型態與背離（a58）：用已存 signal_bars 日線即算（不碰網路），
    // 10 分鐘記憶體快取；tick 變動時重算。
    val patternScan = remember(activity.appState.tick) {
        PatternScan.cachedScan(store)
    }

    Column(
        Modifier
            .fillMaxSize()
            .padding(16.dp, 12.dp, 16.dp, 0.dp),
    ) {
        SectionTitle("觀察名單")
        GroupBar(
            labels = listOf("台股摘要", "美股摘要"),
            selected = group,
            onSelect = { activity.watchlistGroup = it },
        )
        // 排序共用（a62，對照 Space 觀察名單頁的 holdSort）：兩組共用同一
        // 排序，常駐按鈕列下方；深入區維持選取後展開，不受排序影響。
        Row(
            Modifier
                .fillMaxWidth()
                .padding(0.dp, 0.dp, 0.dp, 6.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            listOf("預設順序", "漲跌幅 高→低", "漲跌幅 低→高").forEachIndexed { index, label ->
                val modifier = Modifier.weight(1f)
                if (index == activity.watchlistSort) {
                    PrimaryButton(label, onClick = { }, modifier = modifier)
                } else {
                    OutlineButton(label, onClick = { activity.watchlistSort = index }, modifier = modifier)
                }
            }
        }
        key(activity.appState.tick) {
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(0.dp, 4.dp, 0.dp, 16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (group == 0) {
                    item {
                        Text(
                            "目標價為自行設定的研究紀錄，非投資建議。燈號不是買賣建議；抄底觀察只是觀察旗標，不是買進訊號。",
                            fontSize = 13.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    item {
                        PrimaryButton(
                            "搜尋並新增觀察股",
                            onClick = { if (!activity.busy) activity.searchStock(addToWatch = true) },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    item {
                        PrimaryButton(
                            "下載個股週預測日線",
                            onClick = {
                                activity.runTask("正在下載觀察股日線…") {
                                    activity.downloadStockBars(store.watchlist().map { it.code })
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    item {
                        PrimaryButton(
                            "更新燈號（美股＋台股）",
                            onClick = {
                                activity.runTask("正在更新燈號…") {
                                    SignalLights.refreshBothMarkets(activity.store)
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    item {
                        PrimaryButton(
                            "更新型態與背離",
                            onClick = {
                                activity.runTask("正在更新型態與背離…") {
                                    PatternScan.refresh(activity.store)
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    item {
                        PrimaryButton(
                            "燈號回放驗證（美股＋台股）",
                            onClick = {
                                activity.runTask(
                                    "正在跑燈號回放驗證…",
                                    { text: String -> replayText = text },
                                    { SignalLightReplay.runBoth() },
                                )
                            },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    item {
                        if (watched.isEmpty()) {
                            AppCard("尚無觀察股") {
                                EmptyHint("下載行情後，可用上市及上櫃股票代號或名稱搜尋。")
                            }
                        } else {
                            AppCard("觀察股 · ${watched.size} 檔") {
                                sortedWatch(activity, watched).forEach { symbol ->
                                    val quote = store.quote(symbol.code)
                                    val weekly = activity.weeklyCallText(symbol.code)
                                    val detail = quote?.let { "${it.market.label} · ${it.date}" }
                                    val lightRow = twBySymbol[symbol.code]
                                    val lines = listOfNotNull(
                                        detail,
                                        lightRow?.let { lightLine(it) },
                                        weekly,
                                        activity.targetPriceLine(symbol.code, quote?.close, targets),
                                    )
                                    WatchRow(
                                        symbol = symbol,
                                        value = quote?.let { activity.fmt(it.close) } ?: "—",
                                        change = quote?.changePct?.let { activity.pct(it) },
                                        changePct = quote?.changePct,
                                        lines = lines,
                                        onClick = { if (!activity.busy) activity.selectDeep(symbol) },
                                        onTargetPrice = {
                                            targetSymbol = symbol
                                            targetClose = quote?.close
                                        },
                                        onLightClick = lightRow?.let { row -> { lightDetail = row } },
                                    )
                                }
                            }
                        }
                    }
                    item {
                        AppCard("台股燈號 · ${twPool.size} 檔") {
                            EmptyHint("燈號來自 Yahoo Finance 日線（台幣計價，基準日為台灣交易日）。點「燈號」看逐條條件。")
                            Spacer(Modifier.height(4.dp))
                            twPool.forEach { (symbol, name) ->
                                val row = twBySymbol[symbol]
                                val close = row?.result?.indicators?.close
                                val lines = listOfNotNull(
                                    row?.let { lightLine(it) },
                                    "台股 · ${row?.result?.date?.toString() ?: "尚未取得日線"}",
                                    activity.targetPriceLine(symbol, close, targets),
                                )
                                WatchRow(
                                    symbol = WatchSymbol(symbol, name),
                                    value = close?.let { activity.fmt(it) } ?: "—",
                                    change = null,
                                    changePct = null,
                                    lines = lines,
                                    onClick = { if (!activity.busy) activity.selectDeep(WatchSymbol(symbol, name)) },
                                    onTargetPrice = {
                                        targetSymbol = WatchSymbol(symbol, name)
                                        targetClose = close
                                    },
                                    onLightClick = row?.let { lightRow -> { lightDetail = lightRow } },
                                )
                            }
                        }
                    }
                    item {
                        AppCard("型態與背離 · ${twPool.size} 檔") {
                            PatternScanSection(activity, patternScan)
                        }
                    }
                    val deepSymbol = deep
                    if (deepSymbol != null) {
                        item {
                            DeepZone(activity, deepSymbol, listState, scope)
                        }
                    }
                } else {
                    item {
                        Text(
                            "美股報價與週預測來自 Yahoo Finance（美元計價）。燈號基準日為美東交易日。美股只有摘要，不進深入區。",
                            fontSize = 13.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    item {
                        PrimaryButton(
                            "下載美股週預測日線",
                            onClick = {
                                activity.runTask("正在下載美股日線…") {
                                    activity.downloadUsBars()
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    item {
                        AppCard("美股觀察 · ${usPool.size} 檔") {
                            EmptyHint("美股報價與週預測來自 Yahoo Finance（美元計價）。燈號基準日為美東交易日。")
                            Spacer(Modifier.height(4.dp))
                            sortedUsPool(activity, usPool).forEach { (symbol, name) ->
                                val bars = store.stockBars(symbol)
                                val last = bars.lastOrNull()
                                val changePct = usChangePct(store, symbol)
                                val weekly = activity.weeklyCallText(symbol)
                                val detail = when {
                                    last == null -> "尚未下載日線，請先下載美股週預測日線"
                                    weekly == null -> "${last.date} · 美元"
                                    else -> "${last.date} · 美元\n$weekly"
                                }
                                val lightRow = usBySymbol[symbol]
                                val lines = (listOfNotNull(lightRow?.let { lightLine(it) }) + "$detail\n${activity.targetPriceLine(symbol, last?.close, targets)}".split("\n"))
                                WatchRow(
                                    symbol = WatchSymbol(symbol, name),
                                    value = last?.let { activity.fmt(it.close) } ?: "—",
                                    change = changePct?.let { activity.pct(it) },
                                    changePct = changePct,
                                    lines = lines,
                                    // 美股只有摘要，不進深入區。
                                    onClick = { },
                                    onTargetPrice = {
                                        targetSymbol = WatchSymbol(symbol, name)
                                        targetClose = last?.close
                                    },
                                    onLightClick = lightRow?.let { row -> { lightDetail = row } },
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    targetSymbol?.let { symbol ->
        TargetPriceDialog(
            activity = activity,
            symbol = symbol,
            close = targetClose,
            onDismiss = { targetSymbol = null },
        )
    }

    lightDetail?.let { row ->
        SignalLightDetailDialog(
            activity = activity,
            row = row,
            onDismiss = { lightDetail = null },
        )
    }

    replayText?.let { text ->
        AlertDialog(
            onDismissRequest = { replayText = null },
            title = { Text("燈號回放驗證") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text(text, fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurface)
                }
            },
            confirmButton = {
                TextButton(onClick = { replayText = null }) { Text("關閉") }
            },
        )
    }
}

/**
 * 深入區（a59）：選中台股的專注卡片，置於台股摘要最下方。
 * 「收起」只收起深入區；「回到摘要」收起並捲回摘要頂部。
 */
@Composable
private fun DeepZone(
    activity: MainActivity,
    symbol: WatchSymbol,
    listState: androidx.compose.foundation.lazy.LazyListState,
    scope: kotlinx.coroutines.CoroutineScope,
) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                "深入區 · ${symbol.code}  ${symbol.name}",
                fontSize = 17.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
            )
            OutlineButton("收起", onClick = { activity.closeDeep() })
            OutlineButton(
                "回到摘要",
                onClick = {
                    activity.closeDeep()
                    scope.launch { runCatching { listState.scrollToItem(0) } }
                },
            )
        }
        FocusDetailContent(activity, symbol)
    }
}

/** 燈號欄文字：燈號＋基準日（標明時區，避免台北時間誤解）。 */
private fun lightLine(row: SignalLights.LightRow): String {
    val basis = row.result.date?.let { "基準 $it（${SignalLights.basisZoneLabel(row.market)}）" } ?: "無基準日"
    return "燈號：${row.result.light.label} · $basis"
}

/**
 * 共用排序（a62）：台股摘要與美股摘要共用同一排序；無漲跌幅者排最後。
 * 0 預設順序、1 漲跌幅高→低、2 漲跌幅低→高。
 */
private fun sortedWatch(activity: MainActivity, watched: List<WatchSymbol>): List<WatchSymbol> =
    when (activity.watchlistSort) {
        1 -> watched.sortedWith(
            compareByDescending { activity.store.quote(it.code)?.changePct ?: Double.NEGATIVE_INFINITY },
        )
        2 -> watched.sortedWith(
            compareBy { activity.store.quote(it.code)?.changePct ?: Double.POSITIVE_INFINITY },
        )
        else -> watched
    }

/** 美股單檔漲跌幅（近兩根日線收盤價，缺資料為 null）。 */
private fun usChangePct(store: MarketStore, symbol: String): Double? {
    val bars = store.stockBars(symbol)
    val last = bars.lastOrNull()
    val prev = bars.getOrNull(bars.size - 2)
    return if (last != null && prev != null && prev.close > 0) {
        (last.close / prev.close - 1) * 100
    } else {
        null
    }
}

private fun sortedUsPool(activity: MainActivity, pool: List<Pair<String, String>>): List<Pair<String, String>> =
    when (activity.watchlistSort) {
        1 -> pool.sortedWith(
            compareByDescending { usChangePct(activity.store, it.first) ?: Double.NEGATIVE_INFINITY },
        )
        2 -> pool.sortedWith(
            compareBy { usChangePct(activity.store, it.first) ?: Double.POSITIVE_INFINITY },
        )
        else -> pool
    }

/**
 * 型態與背離區（a58；Space client/src/pattern-scan.tsx 的 Android 版）：
 * 三類事實訊號分組列出，每項列股票、種類、發生日期與一句含判定數字的
 * 說明；點任一項進專注頁看該檔 K 線圖；區內附全部 17 種定義。
 * 收盤價限定的檔（日線來源無逐日開高低）與本次資料不足的檔在下方揭露。
 */
@Composable
private fun PatternScanSection(activity: MainActivity, scan: PatternScanData) {
    EmptyHint(
        "每天台股收盤後（14:05）以 Yahoo Finance 日線（開高低收與成交量）掃描觀察名單 32 檔，" +
            "標出符合公開定義的 K 線型態、價格與 RSI／MACD 的背離、量價異常；頁面開啟時也會用已存日線即時試算同一次掃描。" +
            "K 線型態與缺口看最近 10 個交易日、量價異常看最近 5 個交易日、雙底與頭肩看最近 20 個交易日內的完成點、" +
            "背離的兩個波段點相隔 10–20 個交易日；同一檔同一種只列最近一次。點任一項前往專注頁看該檔 K 線圖對照。" +
            "本區只標示事實，不提供買賣建議。",
    )
    Spacer(Modifier.height(4.dp))
    val total = scan.signals.size
    if (scan.asOf == null) {
        Text(
            "掃描資料暫時無法取得，稍後再試。",
            fontSize = 13.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    } else {
        Text(
            "基準日 ${scan.asOf}（最新完成交易日）・共標出 $total 項。只標示事實，不提供買賣建議；各項的判定定義見本區下方。",
            fontSize = 13.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    Spacer(Modifier.height(4.dp))
    for (category in PatternCategory.entries) {
        val items = scan.signals.filter { it.category == category }
        Text(
            "${category.label}　${items.size} 項",
            fontSize = 15.sp,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onSurface,
        )
        if (items.isEmpty()) {
            Text(
                "最近掃描期間內未標出符合定義的${category.label}。",
                fontSize = 12.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else {
            items.forEach { signal ->
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant, thickness = 1.dp)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { if (!activity.busy) activity.selectDeep(WatchSymbol(signal.symbol, signal.name)) }
                        .padding(3.dp, 10.dp, 4.dp, 10.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            "${signal.symbol}  ${signal.name}",
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            signal.kind.label,
                            fontSize = 12.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(
                            "  ${signal.date.monthValue}/${signal.date.dayOfMonth}",
                            fontSize = 12.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Text(
                        signal.note,
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        Spacer(Modifier.height(4.dp))
    }
    val closeOnly = scan.scopes.filter { it.basisDate != null && !it.ohlc }
    if (closeOnly.isNotEmpty()) {
        Text(
            closeOnly.joinToString("、") { "${it.symbol} ${it.name}" } +
                "的日線來源只有收盤價（無逐日開高低），只掃描收盤價能判定的項目（雙底、頭肩、背離、量價異常），不補造開高低資料。",
            fontSize = 12.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    val noData = scan.scopes.filter { it.basisDate == null }
    if (noData.isNotEmpty()) {
        Text(
            noData.joinToString("、") { "${it.symbol} ${it.name}" } + "本次掃描資料不足，未標出任何項目。",
            fontSize = 12.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    Spacer(Modifier.height(8.dp))
    Text(
        "定義說明",
        fontSize = 15.sp,
        fontWeight = FontWeight.Bold,
        color = MaterialTheme.colorScheme.onSurface,
    )
    PatternKind.entries.forEach { kind ->
        Column(Modifier.padding(0.dp, 6.dp, 0.dp, 0.dp)) {
            Text(
                kind.label,
                fontSize = 13.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                kind.definition,
                fontSize = 12.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/**
 * 燈號逐條條件對話框：指標快照＋四組條件（抄底觀察／避開／買進／觀望）
 * 各條的通過與否與數字。抄底觀察會特別標註它不是買進訊號。
 */
@Composable
private fun SignalLightDetailDialog(
    activity: MainActivity,
    row: SignalLights.LightRow,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("${row.symbol} ${row.name} · ${row.result.light.label}") },
        text = {
            Column(
                Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    "基準日 ${row.result.date?.toString() ?: "—"}（${SignalLights.basisZoneLabel(row.market)}）· 共 ${row.result.barsUsed} 根日線",
                    fontSize = 13.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (row.result.light == SignalLightKind.BOTTOM_WATCH) {
                    Text(
                        "抄底觀察只是觀察旗標，不是買進訊號。",
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
                val ind = row.result.indicators
                if (ind == null) {
                    Text(
                        "資料不足：日線不到 60 根、抓不到或過舊，無法判定燈號。",
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    Text(
                        "收盤 ${activity.fmt(ind.close)}／MA20 ${activity.fmt(ind.ma20)}／MA60 ${activity.fmt(ind.ma60)}\n" +
                            "MA20 5 日斜率 ${activity.pct(ind.ma20Slope5)}／RSI ${activity.fmt(ind.rsi)}\n" +
                            "MACD DIF ${activity.fmt(ind.dif)}／DEA ${activity.fmt(ind.dea)}／HIST ${activity.fmt(ind.hist)}\n" +
                            "布林 %b ${activity.fmt(ind.pctB)}／KD K ${activity.fmt(ind.k)}／D ${activity.fmt(ind.d)}\n" +
                            "20 日報酬 ${activity.pct(ind.ret20)}／60 日高點回落 ${activity.pct(ind.dd60)}",
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
                row.result.groups.forEach { group ->
                    Text(
                        "${if (group.matched) "●" else "○"} ${group.label}：${group.rule}",
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    group.conditions.forEach { cond ->
                        Text(
                            "${if (cond.passed) "✓" else "✗"} ${cond.label} — ${cond.detail}",
                            fontSize = 13.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                Text(
                    "燈號不是買賣建議。",
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text("關閉") }
        },
    )
}

/** 一檔觀察股（舊版 stockRow() 的等價物）：點整列進專注頁，右側「燈號」與「目標價」。 */
@Composable
private fun WatchRow(
    symbol: WatchSymbol,
    value: String,
    change: String?,
    changePct: Double?,
    lines: List<String>,
    onClick: () -> Unit,
    onTargetPrice: () -> Unit,
    onLightClick: (() -> Unit)? = null,
) {
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant, thickness = 1.dp)
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier
                .weight(1f)
                .clickable(onClick = onClick)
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
                lines.forEach { line ->
                    Text(
                        line,
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(
                    value,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                if (change != null) {
                    UpDownText(change, changePct, fontSizeSp = 13)
                }
            }
        }
        if (onLightClick != null) {
            OutlineButton("燈號", onClick = onLightClick)
        }
        OutlineButton("目標價", onClick = onTargetPrice)
    }
}

/**
 * 設定／清除一檔目標價（舊版 MainActivity.editTargetPrice() 的 Compose 重寫）。
 * 數字必填且須為正數，備註／理由可選填一句。
 */
@Composable
private fun TargetPriceDialog(
    activity: MainActivity,
    symbol: WatchSymbol,
    close: Double?,
    onDismiss: () -> Unit,
) {
    val existing = remember(symbol.code) { activity.store.targetPrice(symbol.code) }
    var price by remember(symbol.code) { mutableStateOf(existing?.price?.toString().orEmpty()) }
    var note by remember(symbol.code) { mutableStateOf(existing?.note.orEmpty()) }
    var error by remember { mutableStateOf<String?>(null) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("設定目標價") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "${symbol.code}  ${symbol.name}${close?.let { " · 現價 ${activity.fmt(it)}" }.orEmpty()}\n目標價為自行設定的研究紀錄，非投資建議。",
                    fontSize = 14.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                AppTextField(
                    value = price,
                    onValueChange = { price = it; error = null },
                    label = "目標價（元）",
                    keyboardType = KeyboardType.Decimal,
                )
                if (error != null) {
                    Text(error!!, fontSize = 13.sp, color = UpRed)
                }
                AppTextField(
                    value = note,
                    onValueChange = { note = it },
                    label = "備註／理由（可選）",
                )
                Text(
                    "設定後會即時顯示目前價位與目標的差距。",
                    fontSize = 13.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    val value = price.toDoubleOrNull()
                    if (value == null || value <= 0 || value > 1_000_000) {
                        error = "請輸入有效目標價（大於 0）"
                    } else {
                        activity.store.saveTargetPrice(
                            MarketStore.TargetPrice(symbol.code, value, note.trim().take(200)),
                        )
                        onDismiss()
                        activity.appState.refresh()
                    }
                },
            ) { Text("儲存") }
        },
        dismissButton = {
            Row {
                if (existing != null) {
                    TextButton(
                        onClick = {
                            onDismiss()
                            activity.confirm("清除 ${symbol.code} 的目標價？", "之後會顯示為「未設定」。") {
                                activity.store.clearTargetPrice(symbol.code)
                                activity.appState.refresh()
                            }
                        },
                    ) { Text("清除") }
                }
                TextButton(onClick = onDismiss) { Text("取消") }
            }
        },
    )
}
