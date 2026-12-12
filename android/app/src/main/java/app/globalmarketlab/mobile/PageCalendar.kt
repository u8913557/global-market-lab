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
 *
 * 分類切換（a65，對照 Space 行事曆頁 CAL_KINDS）：9 個分類做成固定
 * 按鈕列（GroupBar、手機橫向捲動），預設全部；只看持股／搜尋／
 * 回到今天常駐同一工具列（更新行事曆已於 a66 併入頂欄「更新資料」）；
 * 深捲後切換分類回到列表頂部。
 * 分類與 Android 資料的對應：除權息＝證交所／櫃買中心除權息預告；
 * 法說會／公告＝本機持股公告；美股財報＝美股事件 kind=company；
 * 公司事件＝美股除息事件（本機沒有台股公司事件來源，以美股公司
 * 除息事件為最接近對應）；國際事件／國內市場＝固定規則推算的循環
 * 事件（美國非農／台指期結算）；私人行程＝本機沒有私人行程紀錄，
 * 顯示缺口說明（Space 的私人行程是使用者自建事件，Android 無此表）。
 */
private val CALENDAR_GROUP_LABELS = listOf(
    "全部", "除權息", "法說會", "美股財報", "國際事件", "國內市場", "公告", "公司事件", "私人行程",
)

@Composable
fun CalendarPage(activity: MainActivity) {
    val store = activity.store
    val today = taipeiToday()
    val personal = (store.holdings().map { it.code } + store.watchlist().map { it.code }).toSet()
    val query = activity.calendarQuery.trim()
    val events = store.calendarEvents()
        .filter { !activity.calendarPersonal || it.code in personal }
        .filter { query.isEmpty() || it.code.contains(query, ignoreCase = true) || it.name.contains(query, ignoreCase = true) }
    // BoardsEnhance.calKind 是舊版物件內的普通 var（非 State），用本頁的
    // remember 狀態承接，變更時寫回，舊版 saveState／restoreState 仍能存取。
    var calKind by remember { mutableStateOf(BoardsEnhance.calKind) }

    Column(
        Modifier
            .fillMaxSize()
            .padding(16.dp, 12.dp, 16.dp, 0.dp),
    ) {
        SectionTitle("行事曆", "除權息預告・含美股 13 檔財報日與除息事件")
        GroupBar(
            labels = CALENDAR_GROUP_LABELS,
            selected = activity.calendarGroup,
            onSelect = {
                activity.calendarGroup = it
                activity.appState.scrollToTop()
            },
        )
        CalendarToolbar(activity)
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(activity.appState.scrollState)
                .padding(0.dp, 0.dp, 0.dp, 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            when (activity.calendarGroup) {
                0 -> {
                    ExdivEventsList(activity, events, today)
                    CalendarExtraSection(activity, calKind) {
                        calKind = it
                        BoardsEnhance.calKind = it
                    }
                    // 美股事件（a45）：13 檔財報日＋除息事件，不限持股（全市場 13 檔），
                    // 台股「持股與觀察」篩選不套用到本區；台股事件為空時本區仍顯示。
                    UsCalendarSection(activity, kind = null, query = query)
                }
                1 -> ExdivEventsList(activity, events, today)
                2 -> ConferencesCard(activity, query)
                3 -> UsCalendarSection(activity, kind = "company", query = query)
                4 -> RecurringEventsCard(activity, "國際事件")
                5 -> RecurringEventsCard(activity, "國內市場")
                6 -> AnnouncementsCard(activity, query)
                7 -> UsCalendarSection(activity, kind = "exdiv", query = query)
                else -> AppCard("私人行程") {
                    EmptyHint("本機沒有私人行程紀錄。私人行程是使用者自建的事件，Android 版目前沒有建立私人行程的入口。")
                }
            }
        }
    }
}

/**
 * 行事曆工具列（a65）：只看持股／搜尋／回到今天常駐同一工具列、
 * 固定在分類列下方。更新行事曆按鈕在第 8 項（a66）併入頂欄
 * 「更新資料」，此處已移除。
 */
@Composable
private fun CalendarToolbar(activity: MainActivity) {
    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.padding(0.dp, 0.dp, 0.dp, 6.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (activity.calendarPersonal) {
                PrimaryButton(
                    "只看持股",
                    onClick = {
                        activity.calendarPersonal = false
                        activity.calendarLimit = 30
                    },
                    modifier = Modifier.weight(1f),
                )
            } else {
                OutlineButton(
                    "只看持股",
                    onClick = {
                        activity.calendarPersonal = true
                        activity.calendarLimit = 30
                    },
                    modifier = Modifier.weight(1f),
                )
            }
            AppTextField(
                value = activity.calendarQuery,
                onValueChange = { activity.calendarQuery = it },
                label = "搜尋代號／名稱",
                modifier = Modifier.weight(2f),
            )
        }
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OutlineButton(
                "回到今天",
                onClick = { activity.appState.scrollToTop() },
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

/** 除權息預告清單（原 CalendarPage 的事件列表段落；第 9 項再改過期事件處理）。 */
@Composable
private fun ExdivEventsList(activity: MainActivity, events: List<CalendarEvent>, today: java.time.LocalDate) {
    if (events.isEmpty()) {
        AppCard("尚無符合的除權息預告") {
            EmptyHint("可以更新行情或切換篩選範圍。")
        }
        PrimaryButton(
            "更新行情",
            onClick = { if (!activity.busy) activity.refresh() },
            modifier = Modifier.fillMaxWidth(),
        )
        return
    }
    // a67：過期事件清理規則（對照 Space 行事曆頁）：刷新時刪除過期
    // 超過 7 天的事件，7 天內過期的留在「已過事件（近 7 天）」收合區。
    val upcoming = events.filter { it.date >= today }
    val past = events.filter { it.date < today && it.date >= today.minusDays(7) }
    var pastOpen by remember { mutableStateOf(false) }
    for ((day, rows) in upcoming.take(activity.calendarLimit).groupBy { it.date }) {
        ExdivDayCard(activity, day, rows)
    }
    if (activity.calendarLimit < upcoming.size) {
        PrimaryButton(
            "顯示更多日期",
            onClick = { if (!activity.busy) activity.calendarLimit += 30 },
            modifier = Modifier.fillMaxWidth(),
        )
    }
    Text(
        "過期事件保留 7 天供回看，超過 7 天於刷新時刪除（全部類別適用）。",
        fontSize = 13.sp,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    if (past.isNotEmpty()) {
        AppCard(
            "已過事件（近 7 天，${past.size} 筆）",
            actions = {
                TextBtn(if (pastOpen) "收合" else "展開", onClick = { pastOpen = !pastOpen })
            },
        ) {
            if (pastOpen) {
                for ((day, rows) in past.groupBy { it.date }) {
                    ExdivDayCard(activity, day, rows)
                }
            }
        }
    }
}

/** 單日除權息事件卡（a67：由 ExdivEventsList 抽出，未過期與已過區共用）。 */
@Composable
private fun ExdivDayCard(activity: MainActivity, day: java.time.LocalDate, rows: List<CalendarEvent>) {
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
    if (calKind == 0 || calKind == 1) ConferencesCard(activity, "")
    if (calKind == 0 || calKind == 2) AnnouncementsCard(activity, "")
    if (calKind == 0 || calKind == 3) RecurringEventsCard(activity, null)
}

/** 法說會卡（a65：由 CalendarExtraSection 抽出，供法說會分類單獨顯示）。 */
@Composable
private fun ConferencesCard(activity: MainActivity, query: String) {
    val announcements = activity.store.holdingAnnouncements().filter {
        query.isEmpty() || it.code.contains(query, ignoreCase = true) ||
            it.subject.contains(query, ignoreCase = true)
    }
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

/** 公告卡（a65：由 CalendarExtraSection 抽出，供公告分類單獨顯示）。 */
@Composable
private fun AnnouncementsCard(activity: MainActivity, query: String) {
    val announcements = activity.store.holdingAnnouncements().filter {
        query.isEmpty() || it.code.contains(query, ignoreCase = true) ||
            it.subject.contains(query, ignoreCase = true)
    }
    AppCard("公告・持股") {
        if (announcements.isEmpty()) {
            EmptyHint("這台手機目前沒有已快取的持股公告。")
        }
        announcements.forEach { item -> AnnouncementRow(activity, item) }
    }
}

/** 國內外重要事件卡（a65：由 CalendarExtraSection 抽出；category 為 null 時全列，否則只列該類）。 */
@Composable
private fun RecurringEventsCard(activity: MainActivity, category: String?) {
    val events = BoardsEnhance.recurringEvents(taipeiToday(), 3)
        .filter { category == null || it.kind == category }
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
private fun UsCalendarSection(activity: MainActivity, kind: String? = null, query: String = "") {
    val store = activity.store
    val today = taipeiToday()
    val usEvents = BoardsEnhance.usCalendarEvents(store)
        .filter { (kind == null || it.kind == kind) &&
            (query.isEmpty() || it.symbol.contains(query, ignoreCase = true) ||
                it.name.contains(query, ignoreCase = true) || it.title.contains(query, ignoreCase = true)) }
    val earnings = usEvents.count { it.kind == "company" }
    val exdivs = usEvents.count { it.kind == "exdiv" }
    val title = when (kind) {
        "company" -> "美股事件・財報 $earnings 筆"
        // 公司事件分類：本機沒有台股公司事件來源，以美股除息事件為最接近對應。
        "exdiv" -> "美股事件・除息 $exdivs 筆（公司事件）"
        else -> "美股事件・財報 $earnings 筆＋除息 $exdivs 筆"
    }
    AppCard(title) {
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
    // a67：過期事件清理規則與除權息清單一致：7 天內過期的留在
    // 「已過事件（近 7 天）」收合區，超過 7 天於刷新時刪除。
    val upcoming = usEvents.filter { it.date >= today }
    val past = usEvents.filter { it.date < today && it.date >= today.minusDays(7) }
    var pastOpen by remember { mutableStateOf(false) }
    for ((day, rows) in upcoming.groupBy { it.date }) {
        UsDayCard(activity, day, rows)
    }
    if (past.isNotEmpty()) {
        AppCard(
            "已過事件（近 7 天，${past.size} 筆）",
            actions = {
                TextBtn(if (pastOpen) "收合" else "展開", onClick = { pastOpen = !pastOpen })
            },
        ) {
            if (pastOpen) {
                for ((day, rows) in past.groupBy { it.date }) {
                    UsDayCard(activity, day, rows)
                }
            }
        }
    }
    if (kind == null) {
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
}

/** 單日美股事件卡（a67：由 UsCalendarSection 抽出，未過期與已過區共用）。 */
@Composable
private fun UsDayCard(activity: MainActivity, day: java.time.LocalDate, rows: List<UsCalendarEvent>) {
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
