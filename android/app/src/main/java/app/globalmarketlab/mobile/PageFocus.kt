package app.globalmarketlab.mobile

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale

/**
 * 專注頁（Compose 重寫，對照 MainActivity.focus()）。
 *
 * a59：本頁已併入觀察名單頁的深入區（FocusDetailContent），導覽不再
 * 列出「專注」；外部跳轉（openFocus）改到觀察名單頁展開深入區。
 * 本函式僅保留獨立頁殼（由 ComposeApp 的 Page.FOCUS 分支呼叫，
 * 例如從已儲存狀態恢復時），內容與深入區共用同一份
 * FocusDetailContent。
 *
 * 內容：目前聚焦的股票（activity.focused，為空時顯示搜尋提示）、
 * 加入／移除觀察名單、我的持股（同代號部位）、方法六下週預測、
 * K 線技術圖（Yahoo 年線 OHLC，見下方；MA5／10／20／60＋KD／MACD／RSI）、
 * 技術指標卡（KD／RSI／MACD／MA／布林帶＋五指標投票＋方法8 布林交叉狀態）。
 *
 * 指標與預測的計算直接用 FocusEnhance.prepare(store, code)
 * （純資料函式，不複製它的 View 寫法）；走勢圖用共用的 TechChart
 * （a56；Yahoo 年線 OHLC，退回本機收盤價日線時畫收盤線）。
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
        FocusDetailContent(activity, symbol)
    }
}

/**
 * 深入區內容（a59）：專注頁本體抽出為獨立 composable，觀察名單頁
 * 深入區與獨立專注頁共用。深入區只展開台股（美股只有摘要），
 * 資料在選取後才載入（LaunchedEffect 抓 Yahoo 年線），開頁不載入。
 */
@Composable
fun FocusDetailContent(activity: MainActivity, symbol: WatchSymbol) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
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
            // K 線技術圖（a56，對照 Space focus.tsx 的 TechChart，預設 3M）：
            // Yahoo 年線 OHLC 優先（約 250 個交易日，.TW 不中再試 .TWO，
            // 與燈號共用 bar-store）；未取得時退回本機 stock_bars 收盤價
            // 日線（上市股近 14 個月）、畫收盤線，不補造。
            // 櫃買三檔債券 ETF 在 Space 也只有 66 日收盤序列（無公開逐日
            // OHLC 來源）；Android 走 Yahoo .TWO，抓得到就有約一年 K 線、
            // 抓不到同樣退回收盤線，見卡片內的說明。
            var yahooBars by remember(symbol.code) { mutableStateOf<List<Bar>?>(null) }
            LaunchedEffect(symbol.code) {
                val us = StockHistory.US_WATCH.any { it.first == symbol.code }
                activity.runTask(
                    "正在下載 ${symbol.code} K 線日線…",
                    { bars -> yahooBars = bars.takeIf { it.size >= 2 } },
                    {
                        SignalLights.fetchYearBars(
                            symbol.code,
                            if (us) SignalLights.MARKET_US else SignalLights.MARKET_TW,
                        )
                    },
                )
            }
            val yahoo = yahooBars
            if (yahoo != null) {
                AppCard("K 線圖") {
                    Text(
                        "K 線來自 Yahoo 年線（約 250 個交易日）・今日盤中以即時行情接續・" +
                            "均線 MA5／10／20／60、成交量與 KD／MACD／RSI 副圖可切換" +
                            "（KD 以收盤區間近似，與下方技術指標同一套計算）",
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Spacer(Modifier.height(8.dp))
                    TechChart(
                        bars = buildTechBars(
                            yahoo,
                            yahoo.mapNotNull { b ->
                                b.volume?.let { v -> b.date to v / 1000.0 }
                            }.toMap(),
                        ),
                        ohlc = true,
                        volumeLabel = "成交量（張）",
                        defaultRange = "3M",
                    )
                }
            } else if (enhance.bars.size >= 2) {
                AppCard("收盤走勢") {
                    Text(
                        "K 線日線未取得（Yahoo 年線抓不到或背景工作中），改以本機收盤價日線" +
                            "（上市股近 14 個月）畫收盤線・均線 MA5／10／20／60 與 KD／MACD／RSI " +
                            "副圖可切換（KD 以收盤區間近似，與下方技術指標同一套計算）",
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Spacer(Modifier.height(8.dp))
                    TechChart(
                        bars = buildTechBars(enhance.bars),
                        ohlc = false,
                        volumeLabel = "成交量（張）",
                        defaultRange = "3M",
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
                    // 方法8・布林帶均值回歸（a57，對照 Space focus.tsx 的 bbCross 行：
                    // 下穿下軌・超賣偏漲／上穿上軌・超買偏跌／未穿越軌道・無訊號，
                    // 與成績頁方法8、模擬交易布林帶帳戶同規則；下穿偏漲用紅色、
                    // 上穿偏跌用綠色，與 Space 的 up／down 顏色一致）。
                    Text(
                        buildAnnotatedString {
                            append("方法8・布林帶均值回歸（20 日、2σ）：")
                            when (ind.bbCross) {
                                "down" -> withStyle(
                                    SpanStyle(color = UpRed, fontWeight = FontWeight.Bold),
                                ) { append("下穿下軌・超賣偏漲") }
                                "up" -> withStyle(
                                    SpanStyle(color = DownGreen, fontWeight = FontWeight.Bold),
                                ) { append("上穿上軌・超買偏跌") }
                                else -> append("未穿越軌道・無訊號")
                            }
                            append("（%B ${fmt2(ind.pctB)}；與成績頁方法8、模擬交易布林帶帳戶同規則）")
                        },
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.padding(0.dp, 4.dp, 0.dp, 0.dp),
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

private fun fmt1(v: Double) = String.format(Locale.TAIWAN, "%.1f", v)
private fun fmt2(v: Double) = String.format(Locale.TAIWAN, "%.2f", v)
private fun signedPct(v: Double) = String.format(Locale.TAIWAN, "%+.2f%%", v)
