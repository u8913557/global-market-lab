package app.globalmarketlab.mobile

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * 板塊頁（Compose 重寫）。
 *
 * 對照舊版 MainActivity.sectors()（約 781 行）＋
 * BoardsEnhance.renderSectorRotation()／renderMoneyFlow()：
 * 37 類股輪動總表（證交所類股收盤）與資金流向（大盤成交值變化）。
 * 板塊別資金流向需三大法人 T86 報表，手機未同步，故不編造，照舊版
 * 卡片說明文字呈現缺口。
 */
@Composable
fun SectorsPage(activity: MainActivity) {
    val store = activity.store
    val sectors = store.latestSectors()
    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(activity.appState.scrollState)
            .padding(20.dp, 10.dp, 20.dp, 20.dp),
    ) {
        SectionTitle(
            "板塊",
            sectors.firstOrNull()?.let { "${it.date} · 證交所類股收盤" },
        )
        if (sectors.isEmpty()) {
            AppCard("尚無類股行情") {
                EmptyHint("更新行情後可離線查看。")
            }
            Spacer(Modifier.height(10.dp))
            PrimaryButton(
                "更新行情",
                onClick = { activity.refresh() },
                modifier = Modifier.fillMaxWidth(),
            )
        } else {
        val indexPct = BoardsEnhance.taiexChange1d(store)
        val up = sectors.count { it.changePct > 0 }
        val down = sectors.count { it.changePct < 0 }
        val flat = sectors.size - up - down
        AppCard("輪動總覽・${sectors.firstOrNull()?.date ?: "—"}") {
            Text(
                "${sectors.size} 個類股・上漲 $up ・下跌 $down ・平盤 $flat",
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                indexPct?.let { "加權指數近 1 日 ${activity.pct(it)}・相對大盤＝類股漲跌幅 − 加權指數漲跌幅" }
                    ?: "加權指數近 1 日漲跌待更新",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                "依當日漲跌幅與 1 日相對強弱排序；5 日／20 日相對強弱與強弱分類需連續 20 日類股收盤歷史，本機僅提供最新一日，故不列。",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Spacer(Modifier.height(10.dp))
        AppCard("類股輪動總表・當日") {
            sectors.forEach { sector ->
                val relative = indexPct?.let { sector.changePct - it }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(0.dp, 9.dp, 0.dp, 9.dp),
                ) {
                    Text(
                        sector.name,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        relative?.let { "相對 ${activity.pct(it)}" } ?: "—",
                        fontSize = 13.sp,
                        color = trendColor(relative),
                        modifier = Modifier.padding(0.dp, 0.dp, 10.dp, 0.dp),
                    )
                    Text(
                        activity.fmt(sector.close),
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(0.dp, 0.dp, 10.dp, 0.dp),
                    )
                    UpDownText(
                        activity.pct(sector.changePct),
                        sector.changePct,
                        fontSizeSp = 15,
                        bold = true,
                    )
                }
            }
        }
        Spacer(Modifier.height(10.dp))
        AppCard("未列項目") {
            Text(
                "領漲／領跌股需類股成分股對照表，手機無此資料。法人買賣超需三大法人 T86 報表，手機未同步。",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Spacer(Modifier.height(10.dp))
        AppCard("資金流向・大盤成交值變化") {
            val series = runCatching { store.turnoverSeries() }.getOrNull().orEmpty()
            if (series.isEmpty()) {
                Text(
                    "板塊別資金流向需三大法人買賣超資料，手機未同步；此處以大盤成交值變化呈現。",
                    fontSize = 15.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                val (lastDate, lastValue) = series.last()
                val before = series.dropLast(1)
                val avg5 = before.takeLast(5).map { it.second }.takeIf { it.size == 5 }?.average()
                val avg20 = before.takeLast(20).map { it.second }.takeIf { it.size == 20 }?.average()
                Text(
                    "${lastDate} 上市成交值 ${activity.fmt(lastValue / 100_000_000)} 億",
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Text(
                    "前 5 日均 ${avg5?.let { "${activity.fmt(it / 100_000_000)} 億" } ?: "—"}" +
                        " · 前 20 日均 ${avg20?.let { "${activity.fmt(it / 100_000_000)} 億" } ?: "—"}",
                    fontSize = 14.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                val change = avg20?.let { (lastValue - it) / it * 100 }
                if (change != null) {
                    val verdict = when {
                        change > 10 -> "資金明顯活絡（較前 20 日均 +10% 以上）"
                        change < -10 -> "資金明顯萎縮（較前 20 日均 −10% 以下）"
                        else -> "資金平穩（較前 20 日均 ±10% 以內）"
                    }
                    UpDownText(
                        "今日較前 20 日均 ${activity.pct(change)}・$verdict",
                        change,
                        fontSizeSp = 15,
                        bold = true,
                    )
                } else {
                    Text(
                        "成交值歷史不足 20 日，待同步累積後顯示變化。",
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            Text(
                "資料：證交所 FMTQIK 上市成交值・門檻 ±10% 為本頁自訂顯示規則。",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Spacer(Modifier.height(10.dp))
        PrimaryButton(
            "下載成交值變化",
            onClick = {
                activity.runTask("正在下載上市成交值…") {
                    BoardsEnhance.refreshTurnover(store)
                }
            },
            modifier = Modifier.fillMaxWidth(),
        )
        }
    }
}
