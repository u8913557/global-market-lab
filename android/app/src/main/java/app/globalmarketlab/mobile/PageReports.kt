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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * 日報頁（Compose 重寫；a69：五組按鈕分類切換）。
 *
 * 對照 MainActivity.reports()（先 dailyReport()，再本機收盤摘要）與
 * DailyReport.kt 的結構化摘要。AI 日報生成本就無法移植（本機無 LLM），
 * 只呈現本機資料彙整，不寫任何 AI 生成敘述。
 *
 * 五組（對照 Space report.tsx 的 REPORT_GROUPS，預設總結）：
 * 0 總結＝當日大盤＋持股摘要＋觀察名單漲跌榜＋近期行事曆＋本機收盤摘要；
 * 1 市場國際＝今日頁共用的國際指數（本機快取的 Yahoo 指數），台指期
 *   夜盤／台積電期貨是伺服器資料，本機沒有；
 * 2 預測驗收＝次日預測彙整＋方法六下週預測；
 * 3 板塊新聞＝伺服器日報的板塊亮點與新聞情緒，本機日報沒有收錄，
 *   只留缺口說明與前往板塊頁；
 * 4 口訣紀錄＝伺服器 AI 日報的口訣每日紀錄，本機沒有逐日口訣紀錄，
 *   只留缺口說明與前往成績頁（口訣歷史驗收）。
 * 歷史日期切換（本機收盤摘要的日期下拉）常駐按鈕列正下方，切換日期
 * 保留所選分類（selectedDay 留在 ReportsPage，不跟著 group 走）。
 */
@Composable
fun ReportsPage(activity: MainActivity) {
    val store = activity.store
    val data = DailyReport.build(store)
    val bars = store.bars()
    var selectedDay by remember { mutableStateOf(0) }
    val lastDays = bars.indices.reversed().take(30)
    val notes = store.paper().associateBy { it.first.date }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp, 12.dp, 16.dp, 0.dp),
    ) {
        SectionTitle("日報")
        GroupBar(
            labels = listOf("總結", "市場國際", "預測驗收", "板塊新聞", "口訣紀錄"),
            selected = activity.reportGroup,
            onSelect = {
                activity.reportGroup = it
                activity.appState.scrollToTop()
            },
        )
        // 歷史日期切換常駐按鈕列正下方（對照 Space 歷史日報日期切換常駐）。
        if (bars.isNotEmpty()) {
            AppDropdown(
                label = "收盤摘要日期",
                options = lastDays.map { bars[it].date.toString() },
                selectedIndex = selectedDay,
                onSelected = { selectedDay = it },
                modifier = Modifier.fillMaxWidth(),
            )
        }
        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(activity.appState.scrollState)
                .padding(0.dp, 0.dp, 0.dp, 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            when (activity.reportGroup) {
                0 -> {
                    AppCard("結構化日報摘要") {
                        Text(
                            "產生時間 ${data.generatedAt.toLocalDate()} " +
                                "${data.generatedAt.toLocalTime().toString().take(5)} · 本機資料彙整",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }

                    val market = data.market
                    if (market == null) {
                        AppCard("當日大盤") {
                            EmptyHint("尚無加權指數日線。")
                        }
                    } else {
                        AppCard("當日大盤 · ${market.date}") {
                            MetricRow(
                                left = {
                                    MetricCard(
                                        "收盤",
                                        activity.fmt(market.close),
                                        market.changePct?.let { "較前一日 ${activity.pct(it)}" } ?: "—",
                                        trendColor(market.changePct ?: 0.0),
                                    )
                                },
                                right = {
                                    MetricCard(
                                        "成交值",
                                        market.turnoverBillions?.let { "${activity.fmt(it)} 億元" },
                                        market.turnoverDate?.let { "成交值基準日 $it" },
                                    )
                                },
                            )
                            Text(
                                "開盤 ${activity.fmt(market.open)}" +
                                    (market.high?.let { " · 最高 ${activity.fmt(it)}" } ?: "") +
                                    (market.low?.let { " · 最低 ${activity.fmt(it)}" } ?: ""),
                                fontSize = 15.sp,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            if (market.rising != null || market.falling != null) {
                                Text(
                                    "上漲 ${market.rising ?: "—"} 家 · 下跌 ${market.falling ?: "—"} 家 · " +
                                        "平盤 ${market.unchanged ?: "—"} 家" +
                                        (market.breadthDate?.let { "（$it）" } ?: ""),
                                    fontSize = 14.sp,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }

                    val holdings = data.holdings
                    if (holdings == null) {
                        AppCard("持股摘要") {
                            EmptyHint("尚無持股。")
                        }
                    } else {
                        AppCard("持股摘要") {
                            MetricRow(
                                left = {
                                    MetricCard(
                                        "市值",
                                        holdings.marketValue?.let { activity.fmt(it) },
                                        "${holdings.totalCount} 檔 · ${holdings.pricedCount} 檔有行情",
                                    )
                                },
                                right = {
                                    MetricCard(
                                        "未實現損益",
                                        holdings.unrealizedGain?.let { activity.fmt(it) },
                                        holdings.dayChange?.let { "今日變化 ${activity.fmt(it)}" },
                                        trendColor(holdings.unrealizedGain ?: 0.0),
                                    )
                                },
                            )
                        }
                    }

                    if (data.watchlistEmpty) {
                        AppCard("觀察名單漲跌榜") {
                            EmptyHint("觀察名單尚無股票。")
                        }
                    } else {
                        if (data.gainers.isNotEmpty()) {
                            AppCard("觀察名單・漲幅前三") {
                                data.gainers.forEach { mover ->
                                    Text(
                                        "${mover.code} ${mover.name} · ${activity.fmt(mover.close)} · " +
                                            activity.pct(mover.changePct),
                                        fontSize = 15.sp,
                                        color = MaterialTheme.colorScheme.onSurface,
                                    )
                                }
                            }
                        }
                        if (data.losers.isNotEmpty()) {
                            AppCard("觀察名單・跌幅前三") {
                                data.losers.forEach { mover ->
                                    Text(
                                        "${mover.code} ${mover.name} · ${activity.fmt(mover.close)} · " +
                                            activity.pct(mover.changePct),
                                        fontSize = 15.sp,
                                        color = MaterialTheme.colorScheme.onSurface,
                                    )
                                }
                            }
                        }
                    }

                    if (data.events.isNotEmpty()) {
                        AppCard("近期行事曆") {
                            data.events.forEach { event ->
                                Text(
                                    "${event.date} · ${event.code} ${event.name} · ${event.kind}" +
                                        (event.cash?.let { " · ${activity.fmt(it)} 元" } ?: ""),
                                    fontSize = 15.sp,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                            }
                        }
                    }

                    // 本機收盤摘要（舊 reports() 後段；日期下拉已移到按鈕列下方常駐）。
                    if (bars.isEmpty()) {
                        AppCard("本機收盤摘要") {
                            EmptyHint("先在今日頁下載公開行情。")
                        }
                    } else {
                        AppCard("本機收盤摘要") {
                            val index = lastDays.getOrNull(selectedDay) ?: lastDays.first()
                            val bar = bars[index]
                            val previous = bars.getOrNull(index - 1)
                            val trade = notes[bar.date]?.first?.side
                            Text(
                                listOfNotNull(
                                    "開盤 ${activity.fmt(bar.open)}　收盤 ${activity.fmt(bar.close)}",
                                    previous?.let { "較前一交易日 ${activity.pct((bar.close / it.close - 1) * 100)}" },
                                    trade?.let { "模擬交易 · ${activity.side(it)}" },
                                ).joinToString("\n"),
                                fontSize = 17.sp,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }
                }

                1 -> {
                    // 國際指數與今日頁預測組共用同一份本機快取（Yahoo Finance）。
                    TodayInternational(activity)
                    AppCard("市場國際 · 資料說明") {
                        Text(
                            "台指期夜盤與台積電期貨是伺服器資料，Android 本機沒有；加權指數收盤數字見總結組。",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }

                2 -> {
                    AppCard("次日預測彙整") {
                        Text(
                            "已鎖定者顯示鎖定方向；未鎖定者為本機試算（方法五無本機試算）。",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    data.forecasts.forEach { row ->
                        AppCard(row.method) {
                            Text(
                                "${row.call ?: "—"}" +
                                    (row.probability?.let { " · 上漲機率 ${activity.fmt(it)}%" } ?: "") +
                                    " · ${row.source}",
                                fontSize = 17.sp,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            row.target?.let {
                                Text(
                                    "目標日 $it",
                                    fontSize = 14.sp,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            row.lastGrade?.let {
                                Text(
                                    "最近驗收：$it",
                                    fontSize = 14.sp,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            row.details?.let {
                                Text(
                                    it,
                                    fontSize = 13.sp,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }

                    if (data.weekly.isNotEmpty()) {
                        AppCard("方法六・下週預測") {
                            Text(
                                "目標週五 ${data.weeklyTargetFriday ?: "—"}",
                                fontSize = 14.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            data.weekly.forEach { row ->
                                Text(
                                    "${row.window} 個交易日 · 預期 " +
                                        "${row.expectedPct?.let { activity.pct(it) } ?: "—"} · " +
                                        "${row.call ?: "—"} · ${row.observations} 筆週變動",
                                    fontSize = 15.sp,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                            }
                        }
                    }
                }

                3 -> {
                    AppCard("板塊新聞") {
                        Text(
                            "板塊輪動亮點與新聞情緒評分是伺服器日報的內容，Android 本機日報沒有收錄；板塊強弱見板塊頁。",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        OutlineButton(
                            text = "前往板塊頁",
                            onClick = { activity.open(Page.SECTORS) },
                        )
                    }
                }

                else -> {
                    AppCard("口訣紀錄") {
                        Text(
                            "口訣每日紀錄是伺服器 AI 日報的內容，Android 本機沒有逐日口訣紀錄；口訣歷史驗收見成績頁的方法二。",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        OutlineButton(
                            text = "前往成績頁",
                            onClick = { activity.open(Page.SCORES) },
                        )
                    }
                }
            }
        }
    }
}
