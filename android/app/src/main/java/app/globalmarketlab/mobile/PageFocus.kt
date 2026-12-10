package app.globalmarketlab.mobile

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale

/**
 * 專注頁（Compose 重寫，對照 MainActivity.focus()）。
 *
 * 內容：目前聚焦的股票（activity.focused，為空時顯示搜尋提示）、
 * 加入／移除觀察名單、我的持股（同代號部位）、方法六下週預測、
 * 近 60 日收盤走勢折線（收盤線＋MA5／MA20）、技術指標卡
 * （KD／RSI／MACD／MA／布林帶＋五指標投票）。
 *
 * 指標與預測的計算直接用 FocusEnhance.prepare(store, code)
 * （純資料函式，不複製它的 View 寫法）；走勢圖用共用的 TrendChart。
 * 目標價欄位不在此頁（在持股／觀察名單）。
 */
@Composable
fun FocusPage(activity: MainActivity) {
    val symbol = activity.focused
    Column(
        Modifier
            .fillMaxWidth()
            .verticalScroll(activity.appState.scrollState)
            .padding(16.dp, 12.dp, 16.dp, 24.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        SectionTitle("個股專注")
        if (symbol == null) {
            PrimaryButton(
                "搜尋股票",
                onClick = { if (!activity.busy) activity.searchStock() },
                modifier = Modifier.fillMaxWidth(),
            )
            return@Column
        }
        val store = activity.store
        val quote = store.quote(symbol.code)
        AppCard("${symbol.code}  ${symbol.name}") {
            Text(
                quote?.let { activity.fmt(it.close) } ?: "尚無行情",
                fontSize = 32.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
            )
            if (quote != null) {
                Text(
                    "${quote.market.label} · ${quote.date} 收盤",
                    fontSize = 14.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                quote.changePct?.let {
                    UpDownText(activity.pct(it), it, fontSizeSp = 19, bold = true)
                }
            }
        }
        val watching = store.watchlist().any { it.code == symbol.code }
        PrimaryButton(
            if (watching) "從觀察名單移除" else "加入觀察名單",
            onClick = {
                if (activity.busy) return@PrimaryButton
                if (watching) store.removeWatch(symbol.code) else store.addWatch(symbol)
                activity.appState.refresh()
            },
            modifier = Modifier.fillMaxWidth(),
        )
        val positions = store.holdings().filter { it.code == symbol.code }
        if (positions.isNotEmpty()) {
            AppCard("我的持股") {
                positions.forEach {
                    Text(
                        "${it.account} · ${activity.fmt(it.shares)} 股 · 均價 ${activity.fmt(it.averageCost)}",
                        fontSize = 15.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
        }
        val enhance = FocusEnhance.prepare(store, symbol.code)
        if (enhance.bars.isEmpty()) {
            AppCard("專注頁強化・日線") {
                EmptyHint("尚未下載此檔日線，週預測、走勢與技術指標需要日線才能計算。")
            }
            PrimaryButton(
                "下載此檔日線",
                onClick = { if (!activity.busy) activity.runTask("正在下載 ${symbol.code} 日線…") { downloadFocusBars(activity, symbol.code) } },
                modifier = Modifier.fillMaxWidth(),
            )
        } else {
            val weekly = enhance.weekly
            if (weekly != null) {
                AppCard("方法六・下週預測") {
                    Text(
                        "基準收盤 ${weekly.asOf}・目標週五 ${weekly.targetFriday}・持平帶 ±${fmt1(WeeklyExpectation.FLAT_BAND)}%",
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    for (score in weekly.scores) {
                        val expected = score.expectedPct ?: continue
                        val call = WeeklyExpectation.call(expected)
                        val color = when (call) {
                            MarketCall.UP -> UpRed
                            MarketCall.DOWN -> DownGreen
                            MarketCall.FLAT -> PrimaryText
                        }
                        Text(
                            "${score.sessions} 日窗口",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(0.dp, 10.dp, 0.dp, 0.dp),
                        )
                        Text(
                            "${call.label} ${signedPct(expected)}",
                            fontSize = 20.sp,
                            fontWeight = FontWeight.Bold,
                            color = color,
                        )
                        val hit = score.correctRate?.let { "三向命中 ${fmt1(it)}%" } ?: "三向命中 —"
                        val dir = score.directionRate?.let { "方向命中 ${fmt1(it)}%" } ?: "方向命中 —"
                        Text(
                            "$hit・$dir・${score.weeksTested} 週回測・期望值取最近 ${score.observations} 筆週變動",
                            fontSize = 13.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            } else {
                AppCard("方法六・下週預測") {
                    EmptyHint("日線僅 ${enhance.bars.size} 筆，至少需要 130 個交易日才能算下週預測。")
                }
            }
            val bars60 = enhance.bars.takeLast(60)
            if (bars60.size >= 2) {
                AppCard("近 60 日走勢") {
                    val closes = bars60.map { it.close }
                    TrendChart(
                        series = listOf(
                            ChartSeries("收盤", closes, AccentGold),
                            ChartSeries("MA5", alignedMovingAverage(closes, 5), Ma5Orange),
                            ChartSeries("MA20", alignedMovingAverage(closes, 20), Ma20Blue),
                        ),
                        heightDp = 190,
                        xStartLabel = bars60.first().date.toString(),
                        xEndLabel = bars60.last().date.toString(),
                    )
                    val first = bars60.first()
                    val last = bars60.last()
                    Text(
                        "${first.date} 至 ${last.date}・區間高 ${fmt2(closes.maxOrNull() ?: last.close)}／低 ${fmt2(closes.minOrNull() ?: last.close)}・最新收盤 ${fmt2(last.close)}",
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        "橘線 MA5・藍線 MA20・僅收盤價日線，無開高低與成交量",
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            val ind = enhance.indicators
            if (ind != null) {
                AppCard("技術指標") {
                    Text(
                        "最新數值（${ind.asOf} 收盤）・與方法三相同的指標與投票規則",
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    for (row in ind.rows) {
                        val color = when (row.signal) {
                            MarketCall.UP -> UpRed
                            MarketCall.DOWN -> DownGreen
                            MarketCall.FLAT -> PrimaryText
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(0.dp, 5.dp, 0.dp, 5.dp),
                        ) {
                            Text(
                                row.name,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier.weight(1f),
                            )
                            Text(
                                row.value,
                                fontSize = 14.sp,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            Text(
                                row.signal.label,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Bold,
                                color = color,
                                modifier = Modifier.padding(12.dp, 0.dp, 0.dp, 0.dp),
                            )
                        }
                    }
                    KvRow("MA60", ind.ma60?.let(::fmt2) ?: "—")
                    KvRow("布林上軌", fmt2(ind.bbUpper))
                    KvRow("布林中軌（MA20）", fmt2(ind.ma20))
                    KvRow("布林下軌", fmt2(ind.bbLower))
                    KvRow("股價 vs MA20", signedPct(ind.closeVsMa20Pct))
                    val up = ind.rows.count { it.signal == MarketCall.UP }
                    val down = ind.rows.count { it.signal == MarketCall.DOWN }
                    val flat = ind.rows.size - up - down
                    Text(
                        "五指標投票：偏漲 $up 票・偏跌 $down 票・中性 $flat 票",
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.padding(0.dp, 8.dp, 0.dp, 0.dp),
                    )
                }
            }
            if (enhance.bars.size < 130) {
                PrimaryButton(
                    "下載更多日線（補滿 130 個交易日）",
                    onClick = { if (!activity.busy) activity.runTask("正在下載 ${symbol.code} 日線…") { downloadFocusBars(activity, symbol.code) } },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

/** 與舊版 focus() 內下載按鈕相同的邏輯：美股走 loadUs，台股走 downloadStockBars。 */
private fun downloadFocusBars(activity: MainActivity, code: String): String {
    val us = StockHistory.US_WATCH.any { it.first == code }
    return if (us) {
        val stored = StockHistory.loadUs(activity.store, code)
        if (stored > 0) "已下載 $code 日線 $stored 筆。" else "下載失敗，請稍後再試。"
    } else {
        activity.downloadStockBars(listOf(code))
    }
}

/**
 * 均線序列（舊版 FocusEnhance.movingAverage 的算法，a48 已隨 View 版
 * 一併刪除、此處為唯一實作），但補齊到與收盤序列等長：前 period−1 點
 * 以第一個均線值平補，讓 TrendChart 的 x 位置對齊
 * （舊版 CloseLineView 的 MA 點從第 period 個交易日才開始畫）。
 */
private fun alignedMovingAverage(values: List<Double>, period: Int): List<Double> {
    if (values.size < period) return emptyList()
    val ma = (period - 1 until values.size).map { i ->
        values.subList(i - period + 1, i + 1).average()
    }
    return List(period - 1) { ma.first() } + ma
}

private val Ma5Orange = Color(0xFFE8B13C)
private val Ma20Blue = Color(0xFF1565C0)

private fun fmt1(v: Double) = String.format(Locale.TAIWAN, "%.1f", v)
private fun fmt2(v: Double) = String.format(Locale.TAIWAN, "%.2f", v)
private fun signedPct(v: Double) = String.format(Locale.TAIWAN, "%+.2f%%", v)
