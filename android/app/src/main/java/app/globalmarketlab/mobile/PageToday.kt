package app.globalmarketlab.mobile

import androidx.compose.foundation.clickable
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
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.DayOfWeek
import java.time.YearMonth
import java.time.temporal.TemporalAdjusters

@Composable
private fun TodayCards(activity: MainActivity) {
    val defaults = when (activity.todayGroup) {
        0 -> listOf("大盤總覽", "技術圖")
        1 -> listOf("大盤預測", "國際指數", "日報")
        2 -> listOf("類股輪動")
        3 -> listOf("行事曆", "公告")
        else -> listOf("資料來源")
    }
    val prefs = remember { activity.getSharedPreferences("todayCards", 0) }
    val id = "group-" + activity.todayGroup
    var order by remember { mutableStateOf(
        (prefs.getString(id, "").orEmpty().split("|").filter { it in defaults } + defaults).distinct()
    ) }
    var hidden by remember { mutableStateOf(prefs.getStringSet(id + "-hidden", emptySet()).orEmpty().toSet()) }
    var editing by remember { mutableStateOf(false) }
    fun save() {
        prefs.edit().putString(id, order.joinToString("|")).putStringSet(id + "-hidden", hidden).apply()
    }
    androidx.compose.material3.TextButton(onClick = { editing = !editing }) {
        Text(if (editing) "完成" else "自訂卡片")
    }
    if (editing) {
        order.forEachIndexed { index, title ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                androidx.compose.material3.Checkbox(title !in hidden, onCheckedChange = {
                    hidden = if (it) hidden - title else hidden + title
                    save()
                })
                Text(title, Modifier.weight(1f))
                if (index > 0) OutlineButton("上移", onClick = {
                    order = order.toMutableList().apply { add(index - 1, removeAt(index)) }
                    save()
                })
            }
        }
        OutlineButton("恢復預設", onClick = { order = defaults; hidden = emptySet(); save() })
    }
    for (title in order) if (title !in hidden) key(title) {
        when (title) {
            "大盤總覽" -> TodayMarketOverview(activity)
            "技術圖" -> IndexTechChartCard(activity)
            "大盤預測" -> TodayForecast(activity)
            "國際指數" -> TodayInternational(activity)
            "日報" -> TodayDailyReport(activity)
            "類股輪動" -> TodaySectors(activity)
            "行事曆" -> TodayCalendar(activity)
            "公告" -> TodayAnnouncements(activity)
            else -> TodaySourcesCard()
        }
        Spacer(Modifier.height(10.dp))
    }
}

/**
 * 「今日」頁（Compose 重寫，對照 MainActivity.today()／todayForecast()／
 * todayInternational()／todayCalendar()／todaySectors()／todayAnnouncements()／
 * overviewRow()）。
 *
 * 分組切換（a60，對照 Space 今日頁 TODAY_GROUPS）：9 個區塊分 5 組
 * （大盤／預測／排行／事件／來源），按鈕列固定在頁首下方、手機橫向
 * 捲動，預設大盤組；問一問卡與日期列常駐按鈕列上方、永不切換。
 * 分組只影響呈現，各區塊內容、數字與資料來源不變；切換分組捲回頂部。
 *   大盤：大盤總覽、大盤走勢
 *   預測：大盤預測、國際指數、收盤日報導覽
 *   排行：類股強弱
 *   事件：近期大事、持股公告
 *   來源：資料來源
 *
 * 盤中即時行情（activity.liveQuotes）由 MainActivity.refreshLive() 每 60 秒
 * 更新，讀寫 mutableStateOf 即觸發重組；其餘資料在 composable 內直接讀 store，
 * 由 AppState.tick（runTask／refresh 後遞增）驅動重組，不自行快取。
 */
@Composable
fun TodayPage(activity: MainActivity) {
    Column(
        Modifier
            .fillMaxSize()
            .padding(16.dp, 8.dp, 16.dp, 0.dp),
    ) {
        TodayHeader(activity)
        Spacer(Modifier.height(10.dp))
        AskShellCard()
        Spacer(Modifier.height(10.dp))
        GroupBar(
            labels = listOf("大盤", "預測", "排行", "事件", "來源"),
            selected = activity.todayGroup,
            onSelect = {
                activity.todayGroup = it
                activity.appState.scrollToTop()
            },
        )
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(activity.appState.scrollState)
                .padding(0.dp, 0.dp, 0.dp, 8.dp),
        ) {
            key(activity.todayGroup) { TodayCards(activity) }
        }
    }
}

/**
 * 問一問卡位置／殼（a60）：卡本身的內容是第 19 項（自然語言問答），
 * 本項先留位置與殼，第 19 項再補輸入框、建議問題與問答紀錄。
 */
@Composable
private fun AskShellCard() {
    AppCard("問一問") {
        Text(
            "自然語言問答即將推出：在這裡輸入問題，查本機行情、預測與日報資料回答。",
            fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/** 資料來源（a60，對照 Space 今日頁 來源組：各區塊的資料來源彙整）。 */
@Composable
private fun TodaySourcesCard() {
    AppCard("資料來源") {
        Text(
            "大盤與個股行情：證交所 MIS 即時行情、FMTQIK 收盤、Yahoo Finance 日線；" +
                "類股強弱：證交所類股收盤；國際指數：Yahoo Finance；近期大事：證交所／" +
                "櫃買中心除權息預告、公開資訊觀測站公告；預測、燈號與型態為本機計算。",
            fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/** 今日頁首（標題＋更新行情）：常駐按鈕列上方，永不切換。 */
@Composable
private fun TodayHeader(activity: MainActivity) {
    val store = activity.store
    val bars = store.bars()
    val latest = bars.lastOrNull()
    val now = taipeiNow()
    val liveTaiex = LiveQuotes.sameDaySnapshot(activity.liveQuotes["t00"], now)
    SectionTitle(
        "今日",
        liveTaiex?.let { "${it.at.toLocalDate()} · ${LiveQuotes.label(it)} · 證交所" }
            ?: latest?.let { "${it.date} · 證交所收盤" }
            ?: "下載後可離線查看",
    )
    PrimaryButton(
        "更新行情",
        onClick = { if (!activity.busy) activity.refresh() },
        modifier = Modifier.fillMaxWidth(),
    )
}

/** 大盤總覽（舊版 today() 的前半段：標題、更新行情、大盤總覽卡）。 */
@Composable
private fun TodayMarketOverview(activity: MainActivity) {
    val store = activity.store
    val bars = store.bars()
    val latest = bars.lastOrNull()
    val prior = bars.getOrNull(bars.lastIndex - 1)
    val delta = if (latest != null && prior != null) latest.close - prior.close else null
    val week = latest?.let { last ->
        val monday = last.date.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
        bars.lastOrNull { it.date < monday }?.let { previous ->
            (last.close - previous.close) / previous.close * 100
        }
    }
    val turnover = store.latestTurnover()
    val breadth = store.breadth()
    val references = store.indexReferences().associateBy { it.id }
    val otc = references["otc"]
    val now = taipeiNow()
    val liveTaiex = LiveQuotes.sameDaySnapshot(activity.liveQuotes["t00"], now)
    val liveOtc = LiveQuotes.sameDaySnapshot(activity.liveQuotes["o00"], now)
    val points = listOfNotNull(
        (liveTaiex?.open ?: latest?.open)?.let { "開 ${activity.fmt(it)}" },
        (if (liveTaiex != null) liveTaiex.high else latest?.high)?.let { "高 ${activity.fmt(it)}" },
        (if (liveTaiex != null) liveTaiex.low else latest?.low)?.let { "低 ${activity.fmt(it)}" },
    ).joinToString(" · ").ifBlank { null }
    val visibleDelta = liveTaiex?.change ?: delta
    val changePct = liveTaiex?.changePct
        ?: if (delta != null && prior != null) delta / prior.close * 100 else null

    AppCard("大盤總覽") {
        MetricRow(
            left = {
                MetricCard(
                    "加權指數",
                    (liveTaiex?.last ?: latest?.close)?.let(activity::fmt),
                    points,
                )
            },
            right = {
                MetricCard(
                    "漲跌",
                    visibleDelta?.let(activity::signed),
                    changePct?.let(activity::pct),
                    color = trendColor(visibleDelta),
                )
            },
        )
        Spacer(Modifier.height(8.dp))
        MetricRow(
            left = {
                MetricCard(
                    "成交值",
                    turnover?.let { "${activity.fmt(it.second / 100_000_000)} 億" },
                    turnover?.first?.toString(),
                )
            },
            right = {
                MetricCard(
                    "櫃買指數",
                    (liveOtc?.last ?: otc?.close)?.let(activity::fmt),
                    liveOtc?.let { "${LiveQuotes.label(it)}\n${activity.pct(it.changePct)}" }
                        ?: otc?.let { "${it.date} · ${activity.pct(it.changePct)}" },
                    color = trendColor(liveOtc?.changePct ?: otc?.changePct),
                )
            },
        )
        Spacer(Modifier.height(8.dp))
        val breadthText = breadth?.let { "▲ ${it.rising}  ▼ ${it.falling}" }
        MetricRow(
            left = {
                MetricCard(
                    "上市漲跌家數",
                    breadthText,
                    breadth?.let { "${it.date} · 平 ${it.unchanged} 家" },
                )
            },
            right = {
                MetricCard(
                    "週線表現",
                    week?.let(activity::pct),
                    if (week == null) null else "較上週最後收盤",
                    color = trendColor(week),
                )
            },
        )
    }
}

/**
 * 大盤走勢（a56，對照 Space 今日頁 getIndexChart＋TechChart，預設 6M）。
 * 加權指數日 K 線：index_bars 的 OHLC（MI_5MINS_HIST）＋market_turnover
 * 的上市成交金額（億元）。均線與 KD／RSI／MACD 由完整序列算好，
 * 切換範圍只切顯示區間、不重算。今日盤中以即時行情接續一根
 * （量能尚未結算故無量能柱）。
 * 資料缺口：背景同步只保留最近約 4–5 個月的指數日線與最近 2 個月的
 * 成交值；量能柱與 1Y 區間要先點卡片內的下載按鈕一次補齊 16 個月，
 * 之後每日背景同步會接續累積，不用重複下載。
 */
@Composable
private fun IndexTechChartCard(activity: MainActivity) {
    val store = activity.store
    val bars = store.bars()
    val turnover = store.turnoverSeries().associate { it.first to it.second / 100_000_000 }
    val now = taipeiNow()
    val live = LiveQuotes.sameDaySnapshot(activity.liveQuotes["t00"], now)
    val allBars = if (live != null && (bars.lastOrNull()?.date?.isBefore(live.at.toLocalDate()) == true)) {
        bars + Bar(live.at.toLocalDate(), live.open ?: live.last, live.last, live.high, live.low)
    } else {
        bars
    }
    AppCard("大盤走勢") {
        Text(
            "加權指數日 K 線：開高低收來自證交所 MI_5MINS_HIST，收盤與成交金額取自 " +
                "FMTQIK；今日盤中以即時行情接續一根。均線 MA5／10／20／60 與 KD／RSI／MACD " +
                "由完整序列計算（與成績頁方法3、專注頁同一套指標），切換 1M／3M／6M／1Y 只切顯示 " +
                "區間、不重算。KD 的 RSV 以近 9 日收盤區間近似，如實標示。量能柱為上市成交金額 " +
                "（億元），不是成交股數。",
            fontSize = 13.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(8.dp))
        if (allBars.size < 60) {
            EmptyHint("大盤日線不足（目前 ${allBars.size} 根，均線與指標至少需要 60 根）。")
            Spacer(Modifier.height(8.dp))
            PrimaryButton(
                "下載大盤日線（近 16 個月）",
                onClick = {
                    if (!activity.busy) activity.runTask("正在下載大盤日線…") {
                        val month = YearMonth.from(taipeiToday())
                        MarketSync.loadIndex(store, month.minusMonths(16), month, requireExtremes = true)
                        val series = MarketSync.fetchTurnoverSeries(taipeiToday(), 17)
                        if (series.isNotEmpty()) store.putTurnover(series)
                        "已下載大盤日線（近 16 個月）與上市成交值。"
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )
        } else {
            TechChart(
                bars = buildTechBars(allBars, turnover),
                ohlc = true,
                volumeLabel = "成交金額（億元）",
                defaultRange = "6M",
            )
        }
    }
}

/**
 * 大盤預測（舊版 todayForecast()）。
 * 方法一、三、四、五、七是次日預測，方向門檻依各方法參數面板
 * （預設 >=55% / <=45%）。方法二・口訣是當日情境對照、方法六・
 * 週期望值是週頻率，故不列入切換。HHT 鎖定紀錄由本機排程寫入 forecast_locks。
 */
@Composable
private fun TodayForecast(activity: MainActivity) {
    val methods = listOf(
        ForecastMethod.GP, ForecastMethod.TECH, ForecastMethod.ARIMA,
        ForecastMethod.LSTM, ForecastMethod.HHT,
    )
    val selected = methods[activity.todayMethod]
    val latest = activity.store.forecasts().asSequence()
        .filter { it.method == selected && it.target >= taipeiToday() }
        .sortedWith(compareBy<ForecastLock> { it.target }.thenByDescending { it.stage.ordinal })
        .firstOrNull()
    val selectedThresholds = when (selected) {
        ForecastMethod.GP -> MethodParams.MethodKey.GP
        ForecastMethod.TECH -> MethodParams.MethodKey.TECH
        ForecastMethod.HHT -> MethodParams.MethodKey.HHT
        else -> null
    }?.let { activity.store.methodParams()[it] }
    val todayUp = selectedThresholds?.get("upThreshold") ?: 55.0
    val todayDown = selectedThresholds?.get("downThreshold") ?: 45.0

    AppCard("大盤預測 · 下一個交易日") {
        AppDropdown(
            label = "",
            options = methods.map { it.title },
            selectedIndex = activity.todayMethod,
            onSelected = { position ->
                if (!activity.busy && position != activity.todayMethod) {
                    activity.todayMethod = position
                }
            },
        )
        Spacer(Modifier.height(8.dp))
        if (latest != null) {
            val call = ForecastEngine.call(latest.probability, todayUp, todayDown)
            Text(
                "${call.label} · 上漲機率 ${activity.fmt(latest.probability)}%",
                fontSize = 24.sp,
                fontWeight = FontWeight.Bold,
                color = trendColor(if (call == MarketCall.FLAT) 0.0 else latest.probability - 50),
            )
            Text(
                "${latest.stage.title}鎖定 · 目標日 ${latest.target}",
                fontSize = 14.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                "基準收盤 ${latest.asOf} · ${latest.recordedAt.toLocalTime().toString().take(5)} 寫入",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else {
            EmptyHint("${selected.title}目前沒有已鎖定的次日預測。")
        }
        Spacer(Modifier.height(8.dp))
        // 成績頁的選單索引：0 方法一、1 方法二、2 方法三、3 方法四、4 方法五、
        // 5 方法六、6 方法七。
        val scoreIndex = when (selected) {
            ForecastMethod.GP -> 0
            ForecastMethod.TECH -> 2
            ForecastMethod.ARIMA -> 3
            ForecastMethod.LSTM -> 4
            ForecastMethod.HHT -> 6
        }
        OutlineButton(
            "查看成績",
            onClick = {
                activity.scoreMethod = scoreIndex
                activity.open(Page.SCORES)
            },
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** 國際指數（舊版 todayInternational()；日報市場國際組共用同一份本機快取）。 */
@Composable
internal fun TodayInternational(activity: MainActivity) {
    val references = activity.store.indexReferences().associateBy { it.id }
    AppCard("國際指數") {
        for ((group, indices) in listOf(
            "美股隔夜" to OverviewFeeds.indices.take(4),
            "日韓市場" to OverviewFeeds.indices.drop(4),
        )) {
            Text(
                group,
                fontSize = 14.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(0.dp, 8.dp, 0.dp, 3.dp),
            )
            for (index in indices) {
                val quote = references[index.id]
                OverviewRow(
                    title = index.name,
                    detail = quote?.let { "${it.date} 收盤" },
                    value = quote?.let { activity.fmt(it.close) },
                    trend = quote?.changePct?.let(activity::pct),
                    color = trendColor(quote?.changePct),
                )
            }
        }
    }
}

/** 近期大事（舊版 todayCalendar()）。 */
@Composable
private fun TodayCalendar(activity: MainActivity) {
    val events = activity.store.calendarEvents().filter { it.date >= taipeiToday() }.take(4)
    AppCard("近期大事") {
        if (events.isEmpty()) {
            EmptyHint("目前沒有已快取的近期除權息預告。")
        }
        for (event in events) {
            val cash = event.cash?.takeIf { it > 0 }?.let { "每股 ${activity.fmtFine(it)} 元" }
            OverviewRow(
                title = "${event.code}  ${event.name}",
                detail = "${event.date} · ${event.market.label}",
                value = event.kind,
                trend = cash,
                color = MutedText,
            )
        }
        Spacer(Modifier.height(8.dp))
        OutlineButton(
            "查看行事曆",
            onClick = { activity.open(Page.CALENDAR) },
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** 類股強弱（舊版 todaySectors()）。 */
@Composable
private fun TodaySectors(activity: MainActivity) {
    val sectors = activity.store.latestSectors()
    AppCard("類股強弱") {
        if (sectors.isEmpty()) {
            EmptyHint("待更新")
        } else {
            Text(
                "${sectors.first().date} 類股收盤",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            for (sector in sectors.filter { it.changePct > 0 }.take(2) +
                sectors.asReversed().filter { it.changePct < 0 }.take(2)) {
                OverviewRow(
                    title = sector.name,
                    detail = null,
                    value = activity.fmt(sector.close),
                    trend = activity.pct(sector.changePct),
                    color = trendColor(sector.changePct),
                )
            }
        }
        Spacer(Modifier.height(8.dp))
        OutlineButton(
            "查看板塊",
            onClick = { activity.open(Page.SECTORS) },
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** 持股公告（舊版 todayAnnouncements()）。 */
@Composable
private fun TodayAnnouncements(activity: MainActivity) {
    val items = activity.store.holdingAnnouncements().take(4)
    AppCard("持股公告") {
        if (items.isEmpty()) {
            EmptyHint("這台手機目前沒有已快取的持股公告。")
        }
        for (item in items) {
            val quote = activity.store.quote(item.code)
            val symbol = WatchSymbol(
                item.code,
                quote?.name ?: activity.store.holdings()
                    .firstOrNull { it.code == item.code }?.name.orEmpty(),
            )
            val time = item.time.takeIf { it.length == 6 }
                ?.let { "${it.take(2)}:${it.substring(2, 4)}" }
                ?: item.time
            Column(
                Modifier
                    .fillMaxWidth()
                    .clickable { if (!activity.busy) activity.openFocus(symbol) }
                    .padding(0.dp, 8.dp, 0.dp, 8.dp),
            ) {
                Text(
                    "${item.code}  ${symbol.name} · ${item.date} $time",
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
    }
}

/** 收盤日報導覽（舊版 today() 尾段）。 */
@Composable
private fun TodayDailyReport(activity: MainActivity) {
    val bars = activity.store.bars()
    val latest = bars.lastOrNull() ?: return
    val prior = bars.getOrNull(bars.lastIndex - 1)
    val delta = if (prior != null) latest.close - prior.close else null
    AppCard("收盤日報") {
        val change = if (prior == null || delta == null) "" else " · ${activity.pct(delta / prior.close * 100)}"
        Text(
            "${latest.date} 收盤 ${activity.fmt(latest.close)}$change",
            fontSize = 16.sp,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Spacer(Modifier.height(8.dp))
        OutlineButton(
            "查看日報",
            onClick = { activity.open(Page.REPORT) },
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** 左右一行的總覽列（舊版 overviewRow() 的等價物）。 */
@Composable
private fun OverviewRow(
    title: String,
    detail: String?,
    value: String?,
    trend: String?,
    color: Color,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(0.dp, 7.dp, 0.dp, 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                title,
                fontSize = 15.sp,
                color = MaterialTheme.colorScheme.onSurface,
            )
            if (detail != null) {
                Text(
                    detail,
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Column(horizontalAlignment = Alignment.End) {
            Text(
                value ?: "待更新",
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
                color = if (value == null) MaterialTheme.colorScheme.onSurfaceVariant
                else MaterialTheme.colorScheme.onSurface,
            )
            if (trend != null) {
                Text(trend, fontSize = 13.sp, color = color)
            }
        }
    }
}
