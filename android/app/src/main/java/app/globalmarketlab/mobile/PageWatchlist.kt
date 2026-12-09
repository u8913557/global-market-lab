package app.globalmarketlab.mobile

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
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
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
 * 目標價）與美股觀察 11 檔（美元計價、方法六下週預測、目標價）。
 * 點檔名進專注頁；目標價用 Compose AlertDialog 設定／清除。
 * 舊版 watchlist() 本身沒有移除觀察股的操作（移除在專注頁），
 * 所以本頁也不提供移除。
 */
@Composable
fun WatchlistPage(activity: MainActivity) {
    val store = activity.store
    val watched = store.watchlist()
    val targets = store.targetPrices()
    var targetSymbol by remember { mutableStateOf<WatchSymbol?>(null) }
    var targetClose by remember { mutableStateOf<Double?>(null) }

    key(activity.appState.tick) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp, 4.dp, 16.dp, 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                SectionTitle("觀察名單")
            }
            item {
                Text(
                    "目標價為自行設定的研究紀錄，非投資建議。",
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
                if (watched.isEmpty()) {
                    AppCard("尚無觀察股") {
                        EmptyHint("下載行情後，可用上市及上櫃股票代號或名稱搜尋。")
                    }
                } else {
                    AppCard("觀察股 · ${watched.size} 檔") {
                        watched.forEach { symbol ->
                            val quote = store.quote(symbol.code)
                            val weekly = activity.weeklyCallText(symbol.code)
                            val detail = quote?.let { "${it.market.label} · ${it.date}" }
                            val lines = listOfNotNull(
                                detail,
                                weekly,
                                activity.targetPriceLine(symbol.code, quote?.close, targets),
                            )
                            WatchRow(
                                symbol = symbol,
                                value = quote?.let { activity.fmt(it.close) } ?: "—",
                                change = quote?.changePct?.let { activity.pct(it) },
                                changePct = quote?.changePct,
                                lines = lines,
                                onClick = { if (!activity.busy) activity.openFocus(symbol) },
                                onTargetPrice = {
                                    targetSymbol = symbol
                                    targetClose = quote?.close
                                },
                            )
                        }
                    }
                }
            }
            item {
                AppCard("美股觀察 · ${StockHistory.US_WATCH.size} 檔") {
                    EmptyHint("美股報價與週預測來自 Yahoo Finance（美元計價）。")
                    Spacer(Modifier.height(4.dp))
                    StockHistory.US_WATCH.forEach { (symbol, name) ->
                        val bars = store.stockBars(symbol)
                        val last = bars.lastOrNull()
                        val prev = bars.getOrNull(bars.size - 2)
                        val changePct = if (last != null && prev != null && prev.close > 0) {
                            (last.close / prev.close - 1) * 100
                        } else {
                            null
                        }
                        val weekly = activity.weeklyCallText(symbol)
                        val detail = when {
                            last == null -> "尚未下載日線，請先下載美股週預測日線"
                            weekly == null -> "${last.date} · 美元"
                            else -> "${last.date} · 美元\n$weekly"
                        }
                        val lines = "$detail\n${activity.targetPriceLine(symbol, last?.close, targets)}"
                            .split("\n")
                        WatchRow(
                            symbol = WatchSymbol(symbol, name),
                            value = last?.let { activity.fmt(it.close) } ?: "—",
                            change = changePct?.let { activity.pct(it) },
                            changePct = changePct,
                            lines = lines,
                            onClick = { if (!activity.busy) activity.openFocus(WatchSymbol(symbol, name)) },
                            onTargetPrice = {
                                targetSymbol = WatchSymbol(symbol, name)
                                targetClose = last?.close
                            },
                        )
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
}

/** 一檔觀察股（舊版 stockRow() 的等價物）：點整列進專注頁，右側「目標價」。 */
@Composable
private fun WatchRow(
    symbol: WatchSymbol,
    value: String,
    change: String?,
    changePct: Double?,
    lines: List<String>,
    onClick: () -> Unit,
    onTargetPrice: () -> Unit,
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
