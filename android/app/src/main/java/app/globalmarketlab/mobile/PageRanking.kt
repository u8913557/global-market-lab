package app.globalmarketlab.mobile

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.LocalDate
import java.util.Locale

/**
 * 排行頁（Compose 重寫）。
 *
 * 舊版來源：MainActivity.ranking() 與 BoardsEnhance 的排行相關繪製
 * （renderRankTabs／renderRankTab／renderStreakBoard／renderVolumeBoard／
 * renderFactorScreener／renderEtfBrowser）。BoardsUi 橋接器不再使用；
 * 資料直接讀 activity.store 的公開函式與 BoardsEnhance 的公開計算函式，
 * 文案與排序規則照舊版原樣搬過來。
 *
 * 注意：BoardsEnhance.rankTab／volumeMarket／factorSort／etfCategory／
 * etfUp 是物件上的普通 var，不是 mutableStateOf；本頁用 boardsTick
 * 強制重組，改動後遞增即可。
 *
 * a72：六分類固定按鈕列（對照 Space pages-boards.tsx 的 BOARD_TABS，預設
 * 連漲榜；按鈕列固定在頁首下方、手機橫向捲動——Android 用 GroupBar 常駐
 * 在捲動區上方，深捲不消失）。連漲榜→rankTab 1、連空榜→2、事實榜→0
 * （第二層切換：漲幅／跌幅／成交量／成交金額）、因子選股→5、行情→
 * QuotesBoard（全市場報價表，依漲跌幅／收盤價排序，可搜尋；本機報價無
 * 成交量／成交金額）、ETF→6。頁尾「榜單與篩選說明」卡不隨分類切換。
 */

private fun fmt1(value: Double): String = String.format(Locale.TAIWAN, "%.1f", value)
private fun num2(value: Double?): String =
    if (value == null) "—" else String.format(Locale.TAIWAN, "%.2f", value)

private val ETF_CATEGORIES = listOf("全部", "市值型", "高股息", "債券", "海外", "主題", "槓桿反向")

@Composable
fun RankingPage(activity: MainActivity) {
    // BoardsEnhance 上的普通 var 變動時，用這個計數強制本頁重組。
    var boardsTick by remember { mutableStateOf(0) }
    val boardsVersion = boardsTick
    val bumpBoards: () -> Unit = { boardsTick++ }

    val store = activity.store
    val rankMarket = activity.rankMarket
    val rankLosers = activity.rankLosers

    // 六分類與 rankTab 的對照（a72，對照 Space pages-boards.tsx 的 BOARD_TABS，
    // 預設連漲榜）：連漲榜→1、連空榜→2、事實榜→0（另有第二層切換）、
    // 因子選股→5、行情→QuotesBoard（不使用 rankTab）、ETF→6。
    val latest = store.latestQuotes(rankMarket)
    Column(
        Modifier
            .fillMaxSize()
            .padding(16.dp, 12.dp, 16.dp, 0.dp),
    ) {
        SectionTitle("排行")
        // 市場切換（a45）：台股／美股，常駐。美股版：事實榜＋連漲／連空榜＋因子選股
        // 縮減版；成交量榜／成交金額榜／ETF 瀏覽器為台股市場榜，美股版不提供。
        SegmentedToggle("台股", "美股", !BoardsEnhance.rankMarketUs) {
            BoardsEnhance.rankMarketUs = !it
            bumpBoards()
        }
        GroupBar(
            labels = listOf("連漲榜", "連空榜", "事實榜", "因子選股", "行情", "ETF"),
            selected = activity.rankGroup,
            onSelect = { group ->
                activity.rankGroup = group
                when (group) {
                    0 -> BoardsEnhance.rankTab = 1
                    1 -> BoardsEnhance.rankTab = 2
                    2 -> if (BoardsEnhance.rankTab !in listOf(0, 3, 4)) BoardsEnhance.rankTab = 0
                    3 -> BoardsEnhance.rankTab = 5
                    5 -> BoardsEnhance.rankTab = 6
                }
                bumpBoards()
                activity.appState.scrollToTop()
            },
        )
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(activity.appState.scrollState)
                .padding(0.dp, 0.dp, 0.dp, 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            when (activity.rankGroup) {
                2 -> {
                    // 事實榜第二層切換：漲幅／跌幅／成交量／成交金額（對照 Space
                    // FACT_TABS 的前四項；其餘九項是伺服器資料，Android 本機沒有，
                    // 見頁尾說明卡）。
                    val factSubIndex = when {
                        BoardsEnhance.rankTab == 0 && !rankLosers -> 0
                        BoardsEnhance.rankTab == 0 && rankLosers -> 1
                        BoardsEnhance.rankTab == 3 -> 2
                        BoardsEnhance.rankTab == 4 -> 3
                        else -> 0
                    }
                    TabRow(
                        listOf("漲幅", "跌幅", "成交量", "成交金額"),
                        factSubIndex,
                    ) { index ->
                        when (index) {
                            0 -> {
                                BoardsEnhance.rankTab = 0
                                activity.rankLosers = false
                            }
                            1 -> {
                                BoardsEnhance.rankTab = 0
                                activity.rankLosers = true
                            }
                            2 -> BoardsEnhance.rankTab = 3
                            3 -> BoardsEnhance.rankTab = 4
                        }
                        bumpBoards()
                    }
                    RankBoardContent(activity, latest, rankMarket, rankLosers, boardsVersion, bumpBoards)
                }
                4 -> QuotesBoard(activity, latest)
                else -> RankBoardContent(activity, latest, rankMarket, rankLosers, boardsVersion, bumpBoards)
            }
            // 共用說明卡（對照 Space 榜單與篩選說明）：不隨分類切換。
            AppCard("榜單與篩選說明") {
                Note("連漲榜／連空榜：持股與觀察股連續漲跌 ≥ 2 天，依模型次日上漲機率排序；全市場版手機未接彙整來源。", 14)
                Note("事實榜：漲幅／跌幅／成交量／成交金額四種排行；連買／連賣、法人買超金額、融資增減、低本益比、高殖利率、月營收年增、創一年新高／新低是伺服器資料，Android 本機沒有。", 14)
                Note("行情：全市場報價表，依漲跌幅或收盤價排序；本機報價無成交量／成交金額。點任一列進專注頁。", 14)
            }
        }
    }
}

/** 排行榜單內容（a72：由 RankingPage 抽出，六分類共用同一份 dispatch）。 */
@Composable
private fun RankBoardContent(
    activity: MainActivity,
    latest: List<Quote>,
    rankMarket: StockMarket,
    rankLosers: Boolean,
    boardsVersion: Int,
    bumpBoards: () -> Unit,
) {
    key(boardsVersion) {
        if (BoardsEnhance.rankMarketUs) {
            when (BoardsEnhance.rankTab) {
                0 -> UsFactsBoard(activity, bumpBoards)
                1 -> UsStreakBoard(activity, up = true)
                2 -> UsStreakBoard(activity, up = false)
                3, 4 -> UsUnavailableBoard(
                    if (BoardsEnhance.rankTab == 3) "成交量榜" else "成交金額榜",
                    "本榜為台股市場榜（證交所／櫃買中心收盤彙整）；美股成交量／成交金額見「漲跌排行」美股版的事實榜。",
                )
                5 -> UsFactorBoard(activity, bumpBoards)
                else -> UsUnavailableBoard(
                    "ETF 瀏覽器",
                    "美股 ETF 瀏覽器不提供；11 檔 GICS 板塊 ETF 見板塊頁美股版。",
                )
            }
        } else {
            when (BoardsEnhance.rankTab) {
                0 -> RankChangeBoard(activity, latest, rankMarket, rankLosers)
                1 -> StreakBoard(activity, up = true)
                2 -> StreakBoard(activity, up = false)
                3 -> VolumeBoard(activity, byValue = false, bumpBoards)
                4 -> VolumeBoard(activity, byValue = true, bumpBoards)
                5 -> FactorBoard(activity, bumpBoards)
                6 -> EtfBoard(activity, bumpBoards)
            }
        }
    }
}

/** 行情（a72）：全市場報價表，依漲跌幅或收盤價排序，可搜尋，點列進專注頁。
 *  對照 Space 行情分頁；本機報價沒有成交量／成交金額，故不提供該兩種排序。
 *  美股沒有全市場報價表（見美股版事實榜）。 */
@Composable
private fun QuotesBoard(activity: MainActivity, latest: List<Quote>) {
    val store = activity.store
    var query by remember { mutableStateOf("") }
    var sortIndex by remember { mutableStateOf(0) }
    if (BoardsEnhance.rankMarketUs) {
        AppCard("行情") {
            EmptyHint("美股行情見美股版事實榜；全市場報價表只有台股。")
        }
        return
    }
    AppTextField(
        value = query,
        onValueChange = { query = it },
        label = "搜尋代號／名稱",
    )
    TabRow(listOf("漲跌幅", "收盤價"), sortIndex) { sortIndex = it }
    val q = query.trim()
    val filtered = latest.filter { q.isEmpty() || it.code.contains(q, ignoreCase = true) || it.name.contains(q) }
    val sorted = when (sortIndex) {
        0 -> filtered.sortedByDescending { it.changePct ?: Double.NEGATIVE_INFINITY }
        else -> filtered.sortedByDescending { it.close }
    }
    AppCard("行情 · ${latest.firstOrNull()?.date?.toString() ?: "尚無行情"}（前 200 名）") {
        if (sorted.isEmpty()) {
            EmptyHint("目前沒有符合條件的收盤行情。")
        }
    }
    sorted.take(200).forEach { quote ->
        RankStockRow(
            activity,
            WatchSymbol(quote.code, quote.name),
            activity.fmt(quote.close),
            quote.changePct?.let(activity::pct),
            trendColor(quote.changePct),
        )
    }
}

/** 舊版 BoardsEnhance.controlRow 的等價物：一排等寬切換按鈕。 */
@Composable
private fun TabRow(labels: List<String>, selected: Int, onSelect: (Int) -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        labels.forEachIndexed { index, text ->
            if (index == selected) {
                PrimaryButton(
                    text,
                    onClick = { if (index != selected) onSelect(index) },
                    modifier = Modifier.weight(1f),
                )
            } else {
                OutlineButton(
                    text,
                    onClick = { if (index != selected) onSelect(index) },
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

/** 舊版 MainActivity.stockRow 的等價物：分隔線＋代號名稱＋收盤價／漲跌幅，點檔名進專注頁。 */
@Composable
private fun RankStockRow(
    activity: MainActivity,
    symbol: WatchSymbol,
    value: String,
    change: String?,
    changeColor: Color,
    detail: String? = null,
) {
    val busy = activity.busy
    Column(Modifier.fillMaxWidth()) {
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant, thickness = 1.dp)
        Row(
            Modifier
                .fillMaxWidth()
                .clickable(enabled = !busy) { activity.openFocus(symbol) }
                .padding(3.dp, 10.dp, 4.dp, 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(
                    "${symbol.code}  ${symbol.name}",
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold,
                    color = PrimaryText,
                )
                if (detail != null) {
                    Text(detail, fontSize = 12.sp, color = MutedText)
                }
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(
                    value,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Bold,
                    color = PrimaryText,
                )
                if (change != null) {
                    Text(change, fontSize = 13.sp, color = changeColor)
                }
            }
        }
    }
}

/** 卡片內的說明文字（舊版 label(…, 13/14/15, muted) 的等價物）。 */
@Composable
private fun Note(text: String, fontSizeSp: Int = 13) {
    Text(text, fontSize = fontSizeSp.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** 舊版 action() 的等價物：整排主要按鈕（忙碌時不動作）。 */
@Composable
private fun RankAction(activity: MainActivity, title: String, onClick: () -> Unit) {
    PrimaryButton(
        title,
        onClick = { if (!activity.busy) onClick() },
        modifier = Modifier.fillMaxWidth(),
    )
}

/** 下載持股與觀察股日線（舊版 boardsUi.downloadBars 的內容）。 */
private fun downloadHoldingAndWatchBars(activity: MainActivity) {
    activity.runTask("正在下載個股日線…") {
        val done = activity.downloadStockBars(
            activity.store.holdings().map { it.code } + activity.store.watchlist().map { it.code },
        )
        val us = activity.downloadUsBars()
        "$done $us"
    }
}

// ------------------------------------------------------------------
// 漲跌排行（rankTab == 0）：MainActivity.ranking() 的後半段
// ------------------------------------------------------------------
@Composable
private fun RankChangeBoard(
    activity: MainActivity,
    latest: List<Quote>,
    rankMarket: StockMarket,
    rankLosers: Boolean,
) {
    val sorted = latest.mapNotNull { quote ->
        quote.changePct?.let { quote to it }
    }.filter { (_, change) -> if (rankLosers) change < 0.0 else change > 0.0 }
    val entries = if (rankLosers) sorted.sortedBy { it.second }
    else sorted.sortedByDescending { it.second }

    SegmentedToggle(
        StockMarket.LISTED.label,
        StockMarket.OTC.label,
        rankMarket == StockMarket.LISTED,
    ) {
        activity.rankMarket = if (it) StockMarket.LISTED else StockMarket.OTC
    }
    SegmentedToggle("漲幅榜", "跌幅榜", !rankLosers) {
        activity.rankLosers = !it
    }
    AppCard(if (rankLosers) "跌幅前 20" else "漲幅前 20") {
        if (entries.isEmpty()) {
            EmptyHint("目前沒有符合條件的收盤行情。")
        }
        entries.take(20).forEach { (quote, change) ->
            RankStockRow(
                activity,
                WatchSymbol(quote.code, quote.name),
                activity.fmt(quote.close),
                activity.pct(change),
                trendColor(change),
            )
        }
    }
}

// ------------------------------------------------------------------
// 連漲榜／連空榜（rankTab 1／2）：BoardsEnhance.renderStreakBoard
// ------------------------------------------------------------------
@Composable
private fun StreakBoard(activity: MainActivity, up: Boolean) {
    val store = activity.store
    // 台股模式只顯示台股（美股已另有美股版連漲／連空榜，見 UsStreakBoard）。
    val (allUpRows, allDownRows) = BoardsEnhance.streakBoards(store)
    val (upRows, downRows) = allUpRows.filter { it.marketLabel != "美股" } to
        allDownRows.filter { it.marketLabel != "美股" }
    val rows = if (up) upRows else downRows
    val indexPct = BoardsEnhance.taiexChange1d(store)

    SectionTitle(
        if (up) "連漲榜" else "連空榜",
        "持股與觀察股・連續漲跌 ≥ 2 天・模型機率為估計值，不是保證",
    )
    RankAction(activity, "下載持股與觀察股日線") { downloadHoldingAndWatchBars(activity) }
    AppCard(if (up) "連漲榜・依模型次日上漲機率排序" else "連空榜・依模型次日上漲機率由低到高") {
        if (rows.isEmpty()) {
            Note("目前沒有連續${if (up) "上漲" else "下跌"} ≥ 2 天且日線足夠的持股或觀察股。", 15)
            Note("全市場連漲／連空榜需彙整近 66 個交易日全市場逐檔行情，手機未接該彙整來源。")
        }
        rows.take(20).forEach { row ->
            val streak = if (up) row.streakUp else row.streakDown
            val prob = row.probability?.let { "${fmt1(it)}%" } ?: "—"
            val relative = if (row.changePct != null && indexPct != null) {
                " · 相對大盤 ${activity.pct(row.changePct - indexPct)}"
            } else {
                ""
            }
            val detail = "連續${if (up) "上漲" else "下跌"} $streak 天 · 次日上漲機率 $prob$relative\n${row.marketLabel}"
            RankStockRow(
                activity,
                WatchSymbol(row.code, row.name),
                activity.fmt(row.close),
                row.changePct?.let(activity::pct),
                trendColor(row.changePct),
                detail,
            )
        }
    }
    AppCard("模型方法") {
        Note("基礎機率＝個股近 40 日上漲比例；5 日動能每 +1% 加 1.5 點（上限 ±6）、月線乖離每 +1% 加 1 點（上限 ±5）；機率限 5%–95%。")
        Note("與 Muse 版同一套公開方法；連空榜提醒持有者留意風險，不是放空建議。")
    }
}

// ------------------------------------------------------------------
// 成交量榜／成交金額榜（rankTab 3／4）：BoardsEnhance.renderVolumeBoard
// ------------------------------------------------------------------
@Composable
private fun VolumeBoard(activity: MainActivity, byValue: Boolean, bumpBoards: () -> Unit) {
    val store = activity.store
    val market = BoardsEnhance.volumeMarket
    val latest = store.latestQuotes(market).firstOrNull()

    SectionTitle(
        if (byValue) "成交金額榜" else "成交量榜",
        latest?.let { "${it.date} · ${market.label}收盤" } ?: "請先更新行情",
    )
    SegmentedToggle(
        StockMarket.LISTED.label,
        StockMarket.OTC.label,
        market == StockMarket.LISTED,
    ) {
        BoardsEnhance.volumeMarket = if (it) StockMarket.LISTED else StockMarket.OTC
        bumpBoards()
    }
    // 優先讀資料庫快取（背景同步寫入）；舊版另有程序內快取備援，
    // 其變數為 BoardsEnhance 私有，本頁讀不到——refreshVolume 抓到後
    // 也會寫回資料庫，runTask 成功後重組即可讀到。
    val dbBoard = runCatching { store.volumeBoard(market) }.getOrNull()
    val dbRows = dbBoard?.second.orEmpty()
    val dbDate = dbBoard?.first
    if (dbRows.isEmpty()) {
        AppCard("尚未下載本榜") {
            Note("背景同步尚未寫入本榜（每 2 小時更新一次），可手動下載一次。", 15)
        }
        RankAction(activity, "下載${market.label}成交量榜（${latest?.date ?: "最新收盤日"}）") {
            activity.runTask("正在下載成交量榜…") {
                if (latest == null) "請先更新行情。"
                else BoardsEnhance.refreshVolume(store, market, latest.date)
            }
        }
        return
    }
    val sorted = if (byValue) dbRows.sortedByDescending { it.value }
    else dbRows.sortedByDescending { it.volume }
    AppCard("${if (byValue) "成交金額" else "成交量"}前 20 · $dbDate") {
        sorted.take(20).forEach { row ->
            val detail = "成交量 ${activity.fmt(row.volume.toLong())} 股 · 成交金額 ${activity.fmt(row.value / 100_000_000)} 億"
            RankStockRow(
                activity,
                WatchSymbol(row.code, row.name),
                activity.fmt(row.close),
                row.changePct?.let(activity::pct),
                trendColor(row.changePct),
                detail,
            )
        }
    }
    RankAction(activity, "重新下載成交量榜") {
        activity.runTask("正在下載成交量榜…") {
            if (latest == null) "請先更新行情。"
            else BoardsEnhance.refreshVolume(store, market, latest.date)
        }
    }
}

// ------------------------------------------------------------------
// 因子選股（rankTab 5）：BoardsEnhance.renderFactorScreener
// ------------------------------------------------------------------
@Composable
private fun FactorBoard(activity: MainActivity, bumpBoards: () -> Unit) {
    val store = activity.store
    SectionTitle("因子選股", "持股與觀察股（上市）・本地可算因子・不給買賣建議")
    AppCard("篩選說明") {
        Note("價值＝本益比（越低越好）、股價淨值比（越低越好）、殖利率（越高越好）；動能＝20／60／120 日報酬；風險＝歷史最大跌幅（越小越好）。")
        Note("各家族以橫斷面百分位排名（0–100），複合分數＝價值 40%、動能 40%、風險 20% 加權平均；缺失家族不計入、權重重新歸一化。品質與成長因子無財報來源，不參與計分。")
    }
    TabRow(
        listOf("複合分數", "本益比低→高", "殖利率高→低", "動能 20 日"),
        BoardsEnhance.factorSort,
    ) {
        BoardsEnhance.factorSort = it
        bumpBoards()
    }
    // 價值因子來源：讀資料庫快取（背景同步寫入）。舊版另有程序內快取
    // 備援，其變數為 BoardsEnhance 私有，本頁讀不到；refreshBwibbu
    // 抓到後也會寫回資料庫，runTask 成功後重組即可讀到。
    val bwibbuPair = runCatching { store.bwibbu() }.getOrNull()
    val bwibbu = bwibbuPair?.second.orEmpty()
    val bwibbuDate = bwibbuPair?.first
    if (bwibbu.isEmpty()) {
        AppCard("尚未下載本益比與殖利率") {
            Note("價值因子需證交所 BWIBBU 彙總（本益比、股價淨值比、殖利率）；背景同步每 2 小時更新一次，未下載時只顯示動能與風險因子。", 15)
        }
        RankAction(activity, "下載本益比與殖利率") {
            activity.runTask("正在下載本益比與殖利率…") { BoardsEnhance.refreshBwibbu(store) }
        }
    } else {
        AppCard("價值因子資料") {
            Note("BWIBBU ${bwibbuDate ?: "—"}・共 ${bwibbu.size} 檔", 14)
        }
        RankAction(activity, "重新下載本益比與殖利率") {
            activity.runTask("正在下載本益比與殖利率…") { BoardsEnhance.refreshBwibbu(store) }
        }
    }
    val rows = BoardsEnhance.factorRows(store)
    if (rows.isEmpty()) {
        AppCard("尚無可計算的個股") {
            Note("持股與觀察股（上市）需要至少 21 個交易日的本機日線才能計算因子。", 15)
        }
        RankAction(activity, "下載持股與觀察股日線") { downloadHoldingAndWatchBars(activity) }
        return
    }
    val sorted = when (BoardsEnhance.factorSort) {
        1 -> rows.sortedWith(compareBy<FactorRow> { it.pe ?: Double.MAX_VALUE })
        2 -> rows.sortedWith(compareByDescending<FactorRow> { it.yield ?: -1.0 })
        3 -> rows.sortedWith(compareByDescending<FactorRow> { it.mom20 ?: -Double.MAX_VALUE })
        else -> rows.sortedWith(compareByDescending<FactorRow> { it.composite ?: -1.0 })
    }
    AppCard("因子選股・共 ${rows.size} 檔有日線") {
        sorted.take(20).forEach { row ->
            val line1 = "複合 ${row.composite?.let(::fmt1) ?: "—"} 分 · 價值 " +
                "${row.valueScore?.let(::fmt1) ?: "—"}／動能 ${row.momentumScore?.let(::fmt1) ?: "—"}／風險 ${row.riskScore?.let(::fmt1) ?: "—"}"
            val line2 = "PE ${num2(row.pe)} · PB ${num2(row.pb)} · 殖利率 " +
                "${row.yield?.let { "${num2(it)}%" } ?: "—"} · 動能20 ${row.mom20?.let(activity::pct) ?: "—"} · RSI ${row.rsi14?.let(::fmt1) ?: "—"}"
            RankStockRow(
                activity,
                WatchSymbol(row.code, row.name),
                activity.fmt(row.close),
                row.changePct?.let(activity::pct),
                trendColor(row.changePct),
                "$line1\n$line2",
            )
        }
    }
}

// ------------------------------------------------------------------
// ETF 瀏覽器（rankTab 6）：BoardsEnhance.renderEtfBrowser
// ------------------------------------------------------------------
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EtfBoard(activity: MainActivity, bumpBoards: () -> Unit) {
    val store = activity.store
    val latest = store.latestQuotes(StockMarket.LISTED).firstOrNull()
    SectionTitle(
        "ETF 瀏覽器",
        latest?.let { "${it.date} · 上市 ETF・證交所公開收盤資料" } ?: "請先更新行情",
    )
    // 舊版 controlRow 把 7 個類別擠在同一排；Compose 用 FlowRow 自動換行，
    // 內容與順序不變。
    FlowRow(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        ETF_CATEGORIES.forEachIndexed { index, text ->
            if (index == ETF_CATEGORIES.indexOf(BoardsEnhance.etfCategory)) {
                PrimaryButton(text, onClick = {
                    if (text != BoardsEnhance.etfCategory) {
                        BoardsEnhance.etfCategory = text
                        bumpBoards()
                    }
                })
            } else {
                OutlineButton(text, onClick = {
                    if (text != BoardsEnhance.etfCategory) {
                        BoardsEnhance.etfCategory = text
                        bumpBoards()
                    }
                })
            }
        }
    }
    SegmentedToggle("漲幅", "跌幅", BoardsEnhance.etfUp) {
        BoardsEnhance.etfUp = it
        bumpBoards()
    }
    val etfs = BoardsEnhance.etfRows(store)
        .filter { BoardsEnhance.etfCategory == "全部" || it.category == BoardsEnhance.etfCategory }
    val sorted = if (BoardsEnhance.etfUp) {
        etfs.sortedByDescending { it.changePct ?: -Double.MAX_VALUE }
    } else {
        etfs.sortedBy { it.changePct ?: Double.MAX_VALUE }
    }
    AppCard("ETF・${BoardsEnhance.etfCategory}（${sorted.size} 檔）") {
        if (sorted.isEmpty()) {
            EmptyHint("此類別目前沒有符合的 ETF。")
        }
        sorted.take(30).forEach { row ->
            RankStockRow(
                activity,
                WatchSymbol(row.code, row.name),
                activity.fmt(row.close),
                row.changePct?.let(activity::pct),
                trendColor(row.changePct),
                "${row.category} · 上市",
            )
        }
    }
    AppCard("長期參考・持股與觀察 ETF") {
        val longs = BoardsEnhance.etfLongRows(store)
        if (longs.isEmpty()) {
            EmptyHint("持股與觀察股中沒有日線足夠（≥ 60 日）的 ETF。")
        }
        longs.forEach { row ->
            val detail = "60 日漲跌 ${activity.pct(row.ret60)} · 最大跌幅 ${activity.pct(-row.maxDrawdown)}"
            RankStockRow(
                activity,
                WatchSymbol(row.code, row.name),
                activity.fmt(row.close),
                row.changePct?.let(activity::pct),
                trendColor(row.changePct),
                detail,
            )
        }
    }
    AppCard("未列欄位說明") {
        Note("規模、殖利率與折溢價：證交所殖利率彙總僅含個股、不含 ETF，規模需發行單位數、折溢價需逐檔淨值，官方無彙總來源，故不列。")
        Note("類別依基金名稱關鍵字歸類（交易所行情來源無類別欄位），規則與 Muse 版相同。")
        Note("「明日偏漲 ETF」需全市場模型計算，手機未接該彙整來源，故不列。")
    }
}

// ------------------------------------------------------------------
// 美股榜單（a45）：Space getUsBoards／getUsFactorScreener 的本機版。
// ------------------------------------------------------------------

/** 成交金額（美元）簡寫：十億／百萬，否則原值。 */
private fun fmtUsd(valueUsd: Double?): String = when {
    valueUsd == null -> "—"
    valueUsd >= 1_000_000_000 -> String.format(Locale.TAIWAN, "$%.2f B", valueUsd / 1_000_000_000)
    valueUsd >= 1_000_000 -> String.format(Locale.TAIWAN, "$%.2f M", valueUsd / 1_000_000)
    else -> "$" + String.format(Locale.TAIWAN, "%,.0f", valueUsd)
}

/** 燈號欄文字：燈號＋美東基準日（與觀察名單頁同一寫法）。 */
private fun usLightText(light: SignalLightKind, date: LocalDate?): String =
    "燈號：${light.label}" + (date?.let { " · 基準 $it（美東）" } ?: "")

/** 下載美股榜單資料（OHLC 日線＋S&P 500＋板塊 ETF＋成交量；背景執行）。 */
private fun downloadUsBoardsData(activity: MainActivity) {
    activity.runTask("正在下載美股榜單資料…") {
        BoardsEnhance.refreshUsBoardsData(activity.store)
    }
}

@Composable
private fun UsFactsBoard(activity: MainActivity, bumpBoards: () -> Unit) {
    val store = activity.store
    val tradeDate = BoardsEnhance.usFactsTradeDate(store)
    SectionTitle(
        "漲跌排行・美股",
        tradeDate?.let { "$it 收盤（美東）・Yahoo Finance 日線，美元" } ?: "請先下載美股榜單資料",
    )
    RankAction(activity, "下載美股榜單資料") { downloadUsBoardsData(activity) }
    val facts = BoardsEnhance.usFacts(store)
    if (facts.isEmpty()) {
        AppCard("尚未下載美股日線") {
            Note("美股 13 檔需要本機 Yahoo 日線才能排榜；點上方按鈕下載一次。", 15)
        }
        return
    }
    val tab = BoardsEnhance.usFactTab
    TabRow(
        listOf("漲幅", "跌幅", "成交量"),
        if (tab < 3) tab else -1,
    ) {
        BoardsEnhance.usFactTab = it
        bumpBoards()
    }
    TabRow(
        listOf("成交金額", "一年新高", "一年新低"),
        if (tab >= 3) tab - 3 else -1,
    ) {
        BoardsEnhance.usFactTab = it + 3
        bumpBoards()
    }
    val rows = when (tab) {
        1 -> facts.sortedBy { it.changePct ?: Double.MAX_VALUE }
        2 -> facts.sortedByDescending { it.volume ?: -1L }
        3 -> facts.sortedByDescending { it.valueUsd ?: -1.0 }
        4 -> facts.filter { it.isYearHigh }
        5 -> facts.filter { it.isYearLow }
        else -> facts.sortedByDescending { it.changePct ?: -Double.MAX_VALUE }
    }
    val tabTitle = when (tab) {
        1 -> "跌幅榜"
        2 -> "成交量榜"
        3 -> "成交金額榜（美元）"
        4 -> "創一年新高"
        5 -> "創一年新低"
        else -> "漲幅榜"
    }
    AppCard("$tabTitle・共 ${rows.size} 檔") {
        if (rows.isEmpty()) {
            Note(
                if (tab == 4 || tab == 5) "13 檔美股中，目前沒有收盤創一年${if (tab == 4) "新高" else "新低"}的個股（這是比對結果，不是資料缺漏）。"
                else "目前沒有符合條件的美股。",
                15,
            )
        }
        rows.forEach { row ->
            val value = when (tab) {
                2 -> row.volume?.let { "${activity.fmt(it)} 股" } ?: "—"
                3 -> fmtUsd(row.valueUsd)
                else -> activity.fmt(row.close)
            }
            val line1 = "收盤 ${activity.fmt(row.close)} 美元 · 成交量 " +
                "${row.volume?.let { "${activity.fmt(it)} 股" } ?: "—"} · 成交金額 ${fmtUsd(row.valueUsd)}"
            val line2 = "一年最高 ${row.yearHigh?.let(activity::fmt) ?: "—"}／最低 ${row.yearLow?.let(activity::fmt) ?: "—"}" +
                (if (row.isYearHigh) " · 收盤創一年新高" else "") +
                (if (row.isYearLow) " · 收盤創一年新低" else "")
            val detail = listOfNotNull(
                line1, line2,
                usLightText(row.light, row.lightDate),
                activity.weeklyCallText(row.symbol)?.let { "方法6・$it" },
            ).joinToString("\n")
            RankStockRow(
                activity,
                WatchSymbol(row.symbol, row.name),
                value,
                row.changePct?.let(activity::pct),
                trendColor(row.changePct),
                detail,
            )
        }
    }
    AppCard("未列欄位說明") {
        Note("連買／連賣與融資大增：無美股法人與融資資料，不提供。")
        Note("成交金額＝成交量 × 收盤價（美元）；一年高低逐檔比對近一年每日最高／最低價，收盤不低於此前一年最高價／不高於此前一年最低價者入榜。")
        Note("燈號逐條條件見觀察名單頁；成交量為最新交易日成交量，未下載時顯示「—」。")
    }
}

@Composable
private fun UsStreakBoard(activity: MainActivity, up: Boolean) {
    val store = activity.store
    val (upRows, downRows) = BoardsEnhance.usStreakBoards(store)
    val rows = if (up) upRows else downRows
    val spxPct = BoardsEnhance.usSpxChange1d(store)
    SectionTitle(
        if (up) "連漲榜・美股" else "連空榜・美股",
        "美股 13 檔・連續漲跌 ≥ 2 天・模型機率為估計值，不是保證",
    )
    RankAction(activity, "下載美股榜單資料") { downloadUsBoardsData(activity) }
    AppCard(if (up) "連漲榜・依模型次日上漲機率排序" else "連空榜・依模型次日上漲機率由低到高") {
        if (rows.isEmpty()) {
            Note("目前 13 檔美股中沒有連續${if (up) "上漲" else "下跌"} ≥ 2 天且日線足夠的個股。", 15)
            Note("日線不足時本榜為空；點上方按鈕下載美股榜單資料。")
        }
        rows.take(20).forEach { row ->
            val streak = if (up) row.streakUp else row.streakDown
            val prob = row.probability?.let { "${fmt1(it)}%" } ?: "—"
            val relative = if (row.changePct != null && spxPct != null) {
                " · 相對 S&P 500 ${activity.pct(row.changePct - spxPct)}"
            } else {
                ""
            }
            val detail = listOfNotNull(
                "連續${if (up) "上漲" else "下跌"} $streak 天 · 次日上漲機率 $prob$relative",
                usLightText(row.light, row.lightDate),
                activity.weeklyCallText(row.code)?.let { "方法6・$it" },
            ).joinToString("\n")
            RankStockRow(
                activity,
                WatchSymbol(row.code, row.name),
                activity.fmt(row.close),
                row.changePct?.let(activity::pct),
                trendColor(row.changePct),
                detail,
            )
        }
    }
    AppCard("驗證進度・回放最近約 20 個交易日") {
        val validation = BoardsEnhance.usStreakValidation(store)
        if (validation == null) {
            Note("S&P 500 日線不足，待下載美股榜單資料後顯示驗證。", 15)
        } else {
            val samples = if (up) validation.upSamples else validation.downSamples
            val hitRate = if (up) validation.upHitRate else validation.downHitRate
            val avgExcess = if (up) validation.upAvgExcess else validation.downAvgExcess
            Note(
                "回放 ${validation.evalDays} 個交易日：每日收盤後選出當時的${if (up) "連漲榜" else "連空榜"}（13 檔美股全體），看次一交易日漲跌幅是否${if (up) "贏過" else "輸給"} S&P 500。",
                14,
            )
            Note(
                "驗證樣本 $samples 檔次 · ${if (up) "次日贏過" else "次日輸給"} S&P 500 比例 ${hitRate?.let { "$it%" } ?: "—"} · 平均次日相對 S&P 500 漲跌 ${avgExcess?.let(activity::pct) ?: "—"}",
                15,
            )
            Note("樣本為「榜上個股 × 次日」的檔次合計；相對大盤以 S&P 500（^GSPC）同日漲跌幅為基準。美股只有 13 檔，樣本數遠小於台股全市場榜，命中率波動大，只供對照。這是歷史回放驗證，不是未來保證。", 13)
        }
    }
    AppCard("模型方法") {
        Note("基礎機率＝個股近 40 日上漲比例；5 日動能每 +1% 加 1.5 點（上限 ±6）、月線乖離每 +1% 加 1 點（上限 ±5）；機率限 5%–95%。")
        Note("與台股連漲／連空榜同一套公開方法，驗證基準為 S&P 500；連空榜提醒持有者留意風險，不是放空建議。")
    }
}

@Composable
private fun UsFactorBoard(activity: MainActivity, bumpBoards: () -> Unit) {
    val store = activity.store
    SectionTitle("因子選股・美股", "美股 13 檔・本地可算因子・不給買賣建議")
    AppCard("篩選說明") {
        Note("動能＝20／60／120 日報酬；波動＝ATR-14 佔收盤價比例與年化 20 日歷史波動率（越低越好）；技術面＝RSI-14、MACD 柱狀、收盤價相對 MA20／MA60。")
        Note("各成分以橫斷面百分位排名（0–100），家族分數為成分平均，複合分數＝動能 34%、波動 33%、技術面 33% 加權平均；缺失家族不計入、權重重新歸一化。價值／品質／成長無美股財報來源，不參與計分。")
    }
    TabRow(
        listOf("複合分數", "動能 20 日", "波動低→高", "RSI 高→低"),
        BoardsEnhance.usFactorSort,
    ) {
        BoardsEnhance.usFactorSort = it
        bumpBoards()
    }
    val rows = BoardsEnhance.usFactorRows(store)
    if (rows.isEmpty()) {
        AppCard("尚無可計算的個股") {
            Note("美股 13 檔需要本機 Yahoo 日線 OHLC（燈號日線）才能計算因子。", 15)
        }
        RankAction(activity, "下載美股榜單資料") { downloadUsBoardsData(activity) }
        return
    }
    val sorted = when (BoardsEnhance.usFactorSort) {
        1 -> rows.sortedByDescending { it.mom20 ?: -Double.MAX_VALUE }
        2 -> rows.sortedBy { it.atrPct ?: Double.MAX_VALUE }
        3 -> rows.sortedByDescending { it.rsi14 ?: -1.0 }
        else -> rows
    }
    AppCard("因子選股・共 ${rows.size} 檔有日線") {
        sorted.take(20).forEach { row ->
            val line1 = "複合 ${row.composite?.let(::fmt1) ?: "—"} 分 · 動能 " +
                "${row.momentumScore?.let(::fmt1) ?: "—"}／波動 ${row.volatilityScore?.let(::fmt1) ?: "—"}／技術面 ${row.technicalScore?.let(::fmt1) ?: "—"}"
            val line2 = "動能20 ${row.mom20?.let(activity::pct) ?: "—"} · 動能60 ${row.mom60?.let(activity::pct) ?: "—"} · 動能120 ${row.mom120?.let(activity::pct) ?: "—"} · ATR ${row.atrPct?.let { "${num2(it)}%" } ?: "—"} · 歷史波動 ${row.hv20?.let { "${num2(it)}%" } ?: "—"} · RSI ${row.rsi14?.let(::fmt1) ?: "—"} · MACD柱 ${row.macdHist?.let(::num2) ?: "—"} · 相對MA20 ${row.vsMa20?.let(activity::pct) ?: "—"}"
            val detail = if (row.missing.isEmpty()) "$line1\n$line2"
            else "$line1\n$line2\n未計入：${row.missing.joinToString("；")}"
            RankStockRow(
                activity,
                WatchSymbol(row.symbol, row.name),
                activity.fmt(row.close),
                row.changePct?.let(activity::pct),
                trendColor(row.changePct),
                detail,
            )
        }
    }
}

@Composable
private fun UsUnavailableBoard(title: String, note: String) {
    SectionTitle("$title・美股", null)
    AppCard("美股不提供") {
        Note(note, 15)
    }
}
