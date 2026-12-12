package app.globalmarketlab.mobile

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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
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
 *
 * 分組切換（a64，對照 Space 板塊頁 SECTOR_GROUPS）：3 組
 * （台股板塊／資金流向／美股板塊），預設台股組；頁尾「板塊說明」
 * 維持收合（預設收合，點開才顯示）。
 */
@Composable
fun SectorsPage(activity: MainActivity) {
    val store = activity.store
    val sectors = store.latestSectors()
    var guideOpen by remember { mutableStateOf(false) }
    Column(
        Modifier
            .fillMaxSize()
            .padding(20.dp, 10.dp, 20.dp, 0.dp),
    ) {
        SectionTitle(
            "板塊",
            when (activity.sectorsGroup) {
                1 -> "資金流向・大盤成交值變化"
                2 -> "美股板塊輪動・11 檔 GICS 板塊 ETF"
                else -> sectors.firstOrNull()?.let { "${it.date} · 證交所類股收盤" },
            },
        )
        GroupBar(
            labels = listOf("台股板塊", "資金流向", "美股板塊"),
            selected = activity.sectorsGroup,
            onSelect = {
                activity.sectorsGroup = it
                BoardsEnhance.sectorMarketUs = it == 2
                activity.appState.scrollToTop()
            },
        )
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(activity.appState.scrollState)
                .padding(0.dp, 0.dp, 0.dp, 20.dp),
        ) {
            when (activity.sectorsGroup) {
                0 -> TwSectorsContent(activity, sectors)
                1 -> TwMoneyFlowContent(activity)
                else -> UsSectorsContent(activity)
            }
            Spacer(Modifier.height(10.dp))
            // 頁尾「板塊說明」（a64，對照 Space 板塊頁頁尾）：預設收合。
            AppCard(
                "板塊說明",
                actions = {
                    TextBtn(if (guideOpen) "收合" else "展開", onClick = { guideOpen = !guideOpen })
                },
            ) {
                if (guideOpen) {
                    Text(
                        "台股板塊：37 類股收盤來自證交所，依當日漲跌幅與 1 日相對強弱排序；" +
                            "相對大盤＝類股漲跌幅 − 加權指數漲跌幅。資金流向以大盤成交值變化呈現" +
                            "（證交所 FMTQIK 上市成交值），門檻 ±10% 為本頁自訂顯示規則；板塊別資金" +
                            "流向需三大法人 T86 報表，手機未同步。美股板塊：11 檔 GICS 板塊 SPDR ETF " +
                            "與 S&P 500 的 Yahoo Finance 日線；分類規則與台股同一套（相對強弱 RS＝" +
                            "板塊漲跌幅 − S&P 500 同期漲跌幅，單位為百分點）。",
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    Text(
                        "點「展開」看資料來源與分類規則。",
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

/** 台股板塊組：輪動總覽＋類股輪動總表＋未列項目（原 SectorsPage 台股分支）。 */
@Composable
private fun TwSectorsContent(activity: MainActivity, sectors: List<SectorClose>) {
    val store = activity.store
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
        return
    }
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
}

/** 資金流向組：大盤成交值變化＋下載按鈕，並說明美股不提供資金流向。 */
@Composable
private fun TwMoneyFlowContent(activity: MainActivity) {
    val store = activity.store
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
    AppCard("美股板塊・資金流向") {
        Text(
            "美股板塊不提供資金流向：本站沒有美股法人買賣超資料來源（美國市場不公布逐檔法人買賣超），無法像台股版那樣以三大法人金額估算各板塊的淨流入／流出，故本節不做、不以其他數據替代。",
            fontSize = 14.sp,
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

// ------------------------------------------------------------------
// 美股板塊輪動（a45）：Space getUsSectors 的本機版（混合方案）。
// ------------------------------------------------------------------
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun UsSectorsContent(activity: MainActivity) {
    val store = activity.store
    val result = BoardsEnhance.usSectors(store)
    val hasData = result.rows.any { it.close != null }
    if (!hasData) {
        AppCard("尚無美股板塊日線") {
            EmptyHint("點下方按鈕下載 11 檔板塊 ETF 與 S&P 500 日線（Yahoo Finance）。")
        }
        Spacer(Modifier.height(10.dp))
        PrimaryButton(
            "下載美股板塊日線",
            onClick = {
                activity.runTask("正在下載美股板塊日線…") {
                    BoardsEnhance.refreshUsBoardsData(store)
                }
            },
            modifier = Modifier.fillMaxWidth(),
        )
        return
    }
    var filter by remember { mutableStateOf(BoardsEnhance.usSectorFilter) }
    AppCard("輪動總覽・${result.tradeDate ?: "—"} 收盤（美東）") {
        Text(
            "強勢 ${result.strong} · 轉強 ${result.turningUp} · 轉弱 ${result.turningDown} · 弱勢 ${result.weak}",
            fontSize = 15.sp,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
            "S&P 500 近 1 日 ${result.benchmark1d?.let(activity::pct) ?: "—"}、近 5 日 ${result.benchmark5d?.let(activity::pct) ?: "—"}、近 20 日 ${result.benchmark20d?.let(activity::pct) ?: "—"}，各板塊 ETF 與 S&P 500 同期間比較。板塊以 GICS 分類的 SPDR ETF 為代表（每檔背後為該產業數十至上百檔股票），11 檔 ETF 僅供顯示，不進觀察名單、模擬交易與口訣。",
            fontSize = 13.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            "分類規則與台股板塊頁同一套（相對強弱 RS＝板塊漲跌幅 − S&P 500 同期漲跌幅，單位為百分點）：強勢＝近 5 日與近 20 日 RS 都 ≥ 0；轉強＝近 20 日 RS < 0、近 5 日 RS ≥ 0；轉弱＝近 20 日 RS ≥ 0、近 5 日 RS < 0；弱勢＝兩者都 < 0。",
            fontSize = 13.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    Spacer(Modifier.height(10.dp))
    AppCard("板塊輪動總表・依輪動分類與近 20 日相對強弱排序") {
        FlowRow(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            listOf("全部", "強勢", "轉強", "轉弱", "弱勢").forEach { label ->
                val count = when (label) {
                    "強勢" -> result.strong
                    "轉強" -> result.turningUp
                    "轉弱" -> result.turningDown
                    "弱勢" -> result.weak
                    else -> result.rows.size
                }
                val text = "$label $count"
                if (label == filter) {
                    PrimaryButton(text, onClick = { })
                } else {
                    OutlineButton(text, onClick = {
                        filter = label
                        BoardsEnhance.usSectorFilter = label
                    })
                }
            }
        }
        val rows = if (filter == "全部") result.rows
        else result.rows.filter { BoardsEnhance.usSectorCategoryLabel(it.category) == filter }
        if (rows.isEmpty()) {
            EmptyHint("此分類目前沒有板塊。")
        }
        rows.forEach { sector ->
            val categoryLabel = BoardsEnhance.usSectorCategoryLabel(sector.category)
            Column(Modifier.padding(0.dp, 10.dp, 0.dp, 10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "${sector.name}（${sector.etf}）",
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        categoryLabel,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                        color = trendColor(sector.rs20),
                    )
                }
                Text(
                    "近 1 日 ${sector.chg1d?.let(activity::pct) ?: "—"} · 近 5 日 ${sector.chg5d?.let(activity::pct) ?: "—"} · 近 20 日 ${sector.chg20d?.let(activity::pct) ?: "—"} · 相對 S&P 500・20 日 ${sector.rs20?.let(activity::pct) ?: "—"}",
                    fontSize = 13.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    "ETF ${sector.close?.let(activity::fmt) ?: "—"} 美元",
                    fontSize = 13.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (sector.members.isEmpty()) {
                    Text(
                        "觀察名單中沒有屬於此板塊的美股",
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                sector.members.forEach { member ->
                    val weekly = activity.weeklyCallText(member.symbol)
                    Text(
                        "${member.name}（${member.symbol}） ${member.changePct?.let(activity::pct) ?: "—"} · 燈號：${member.light.label}" +
                            (member.lightDate?.let { " · 基準 $it（美東）" } ?: "") +
                            (weekly?.let { "\n方法6・$it" } ?: ""),
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.padding(0.dp, 4.dp, 0.dp, 0.dp),
                    )
                }
            }
        }
        Text(
            "資料來源：11 檔 GICS 板塊 SPDR ETF（XLK 科技、XLV 醫療、XLF 金融、XLE 能源、XLB 原物料、XLI 工業、XLU 公用、XLP 必需消費、XLY 非必需消費、XLRE 房地產、XLC 通訊服務）與 S&P 500 的 Yahoo Finance 日線。13 檔美股的板塊歸屬：科技 XLK＝NVDA、QCOM、AMD、AVGO、TSM、MSFT、AAPL、FTNT；通訊服務 XLC＝GOOGL、META；非必需消費 XLY＝AMZN、TSLA；醫療 XLV＝BIIB；其餘板塊目前沒有觀察名單股票。燈號與台股共用同一套燈號引擎，逐條條件見觀察名單頁。本表為市場事實彙整，非投資建議。",
            fontSize = 13.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    Spacer(Modifier.height(10.dp))
    PrimaryButton(
        "下載美股板塊日線",
        onClick = {
            activity.runTask("正在下載美股板塊日線…") {
                BoardsEnhance.refreshUsBoardsData(store)
            }
        },
        modifier = Modifier.fillMaxWidth(),
    )
}
