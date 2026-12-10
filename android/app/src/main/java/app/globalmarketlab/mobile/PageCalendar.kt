package app.globalmarketlab.mobile

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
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
 * 行事曆頁（Compose 重寫，對照 MainActivity.calendar() 與
 * BoardsEnhance.renderCalendarExtra()）。
 *
 * 除權息預告（證交所與櫃買中心）＋法說會／公告／國內外重要事件。
 * 法說會與公告取本機持股公告；國內外事件取固定規則推算的循環事件
 * （台指期結算日每月第三個週三、美國非農就業公布每月第一個週五）。
 */
@Composable
fun CalendarPage(activity: MainActivity) {
    val store = activity.store
    val today = taipeiToday()
    val personal = (store.holdings().map { it.code } + store.watchlist().map { it.code }).toSet()
    val events = store.calendarEvents().filter { !activity.calendarPersonal || it.code in personal }
    // BoardsEnhance.calKind 是舊版物件內的普通 var（非 State），用本頁的
    // remember 狀態承接，變更時寫回，舊版 saveState／restoreState 仍能存取。
    var calKind by remember { mutableStateOf(BoardsEnhance.calKind) }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(activity.appState.scrollState)
            .padding(16.dp, 12.dp, 16.dp, 24.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        SectionTitle("行事曆", "除權息預告・含美股 13 檔財報日與除息事件")
        SegmentedToggle("全部", "持股與觀察", !activity.calendarPersonal) {
            activity.calendarPersonal = !it
            activity.calendarLimit = 30
        }
        if (events.isEmpty()) {
            // 舊版此處直接 return，不顯示下方的法說會／公告／事件區。
            AppCard("尚無符合的除權息預告") {
                EmptyHint("可以更新行情或切換篩選範圍。")
            }
            PrimaryButton(
                "更新行情",
                onClick = { if (!activity.busy) activity.refresh() },
                modifier = Modifier.fillMaxWidth(),
            )
        } else {
            val ordered = events.filter { it.date >= today } +
                events.filter { it.date < today }.asReversed()
            for ((day, rows) in ordered.take(activity.calendarLimit).groupBy { it.date }) {
                AppCard(day.toString()) {
                    rows.forEach { event ->
                        val cash = event.cash?.takeIf { it > 0 }
                            ?.let { " · 每股 ${activity.fmtFine(it)} 元" }.orEmpty()
                        CalendarStockRow(
                            activity = activity,
                            symbol = WatchSymbol(event.code, event.name),
                            kind = event.kind,
                            detail = event.market.label + cash,
                        )
                    }
                }
            }
            if (activity.calendarLimit < ordered.size) {
                PrimaryButton(
                    "顯示更多日期",
                    onClick = { if (!activity.busy) activity.calendarLimit += 30 },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            CalendarExtraSection(activity, calKind) {
                calKind = it
                BoardsEnhance.calKind = it
            }
        }
        // 美股事件（a45）：13 檔財報日＋除息事件，不限持股（全市場 13 檔），
        // 台股「持股與觀察」篩選不套用到本區；台股事件為空時本區仍顯示。
        UsCalendarSection(activity)
    }
}

/** 除權息事件列（舊版 calendar() 內 stockRow 的等價物：右側顯示 kind，無漲跌）。 */
@Composable
private fun CalendarStockRow(
    activity: MainActivity,
    symbol: WatchSymbol,
    kind: String,
    detail: String,
) {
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
                detail,
                fontSize = 12.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Text(
            kind,
            fontSize = 16.sp,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onSurface,
        )
    }
}

/** 法說會／公告／國內外事件區（舊版 BoardsEnhance.renderCalendarExtra 的等價物）。 */
@Composable
private fun CalendarExtraSection(
    activity: MainActivity,
    calKind: Int,
    onCalKindChange: (Int) -> Unit,
) {
    val labels = listOf("全部", "法說會", "公告", "國內外事件")
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        labels.forEachIndexed { index, text ->
            if (index == calKind) {
                PrimaryButton(
                    text,
                    onClick = { },
                    modifier = Modifier.weight(1f),
                )
            } else {
                OutlineButton(
                    text,
                    onClick = { onCalKindChange(index) },
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
    val announcements = activity.store.holdingAnnouncements()
    if (calKind == 0 || calKind == 1) {
        val conferences = announcements.filter {
            it.subject.contains("法說") || it.subject.contains("法人說明會")
        }
        AppCard("法說會・持股") {
            if (conferences.isEmpty()) {
                EmptyHint("近 14 日持股公告中沒有法說會。")
                Text(
                    "全市場法說會需公開資訊觀測站重大訊息全文彙整；本機公告查詢只提供持股範圍、最多 8 筆。",
                    fontSize = 13.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            conferences.forEach { item -> AnnouncementRow(activity, item) }
        }
    }
    if (calKind == 0 || calKind == 2) {
        AppCard("公告・持股") {
            if (announcements.isEmpty()) {
                EmptyHint("這台手機目前沒有已快取的持股公告。")
            }
            announcements.forEach { item -> AnnouncementRow(activity, item) }
        }
    }
    if (calKind == 0 || calKind == 3) {
        val events = BoardsEnhance.recurringEvents(taipeiToday(), 3)
        AppCard("國內外重要事件・固定規則推算") {
            events.forEach { event ->
                Column(Modifier.padding(0.dp, 8.dp, 0.dp, 8.dp)) {
                    Text(
                        "${event.date}（${BoardsEnhance.weekdayLabel(event.date)}）・${event.title}",
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Text(
                        event.detail,
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            Text(
                "聯準會、歐洲央行、日本銀行會議日期無固定規則，需官方行事曆；手機未接該來源，故不列出。事件如有異動，以各來源最新公告為準。",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/** 公告列（舊版 BoardsEnhance.announcementRow 的等價物）：點按開啟個股聚焦頁。 */
@Composable
private fun AnnouncementRow(activity: MainActivity, item: MarketAnnouncement) {
    val name = activity.store.quote(item.code)?.name ?: item.code
    val time = item.time.takeIf { it.length == 6 }
        ?.let { "${it.take(2)}:${it.substring(2, 4)}" } ?: item.time
    Column(
        Modifier
            .fillMaxWidth()
            .clickable { activity.openFocus(WatchSymbol(item.code, name)) }
            .padding(0.dp, 8.dp, 0.dp, 8.dp),
    ) {
        Text(
            "${item.code}  $name · ${item.date} $time",
            fontSize = 12.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            item.subject,
            fontSize = 15.sp,
            color = MaterialTheme.colorScheme.onSurface,
        )
    }
}

/**
 * 美股事件區（a45）：13 檔下一季財報日（手動 known 事件，皆為預估）＋
 * 除息事件（Yahoo Finance chart events=div 自動事件）。
 * 不限持股，全市場 13 檔；「看行情」跳觀察名單頁的美股區塊（美股不在專注頁範圍內）。
 */
@Composable
private fun UsCalendarSection(activity: MainActivity) {
    val store = activity.store
    val today = taipeiToday()
    val usEvents = BoardsEnhance.usCalendarEvents(store)
    val earnings = usEvents.count { it.kind == "company" }
    val exdivs = usEvents.count { it.kind == "exdiv" }
    AppCard("美股事件・財報 $earnings 筆＋除息 $exdivs 筆") {
        Text(
            "13 檔的財報日為財報日曆預估（手動查核寫入，標明來源與美東日期，另註台北時間對照，公司尚未正式公告者以公告為準）；除息日為 Yahoo Finance chart events 公布之已宣告股利事件（美東日期）。事件如有異動，以各來源最新公告為準。",
            fontSize = 13.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    if (usEvents.isEmpty()) {
        AppCard("尚無美股事件") {
            EmptyHint("美股事件資料尚未寫入，請稍後再試。")
        }
        return
    }
    val ordered = usEvents.filter { it.date >= today } +
        usEvents.filter { it.date < today }.asReversed()
    for ((day, rows) in ordered.groupBy { it.date }) {
        AppCard(day.toString()) {
            rows.forEach { event ->
                Column(Modifier.padding(0.dp, 8.dp, 0.dp, 8.dp)) {
                    Row(
                        Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            event.title,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            if (event.kind == "company") "財報（預估）" else "除息",
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                    if (event.timeLabel.isNotEmpty()) {
                        Text(
                            event.timeLabel,
                            fontSize = 12.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Text(
                        event.detail,
                        fontSize = 13.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        "來源：${event.source}",
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlineButton(
                        "${event.symbol} ${event.name}・看行情 →",
                        onClick = { if (!activity.busy) activity.openUsWatchlist() },
                        modifier = Modifier.padding(0.dp, 6.dp, 0.dp, 0.dp),
                    )
                }
            }
        }
    }
    PrimaryButton(
        "更新美股除息",
        onClick = {
            activity.runTask("正在更新美股除息…") {
                BoardsEnhance.refreshUsDividends(store)
            }
        },
        modifier = Modifier.fillMaxWidth(),
    )
}
