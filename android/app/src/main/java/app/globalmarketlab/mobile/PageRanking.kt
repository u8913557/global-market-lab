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

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(activity.appState.scrollState)
            .padding(16.dp, 12.dp, 16.dp, 24.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        val latest = store.latestQuotes(rankMarket)
        if (BoardsEnhance.rankTab == 0) {
            SectionTitle(
                "漲跌排行",
                latest.firstOrNull()?.date?.let { "$it · ${rankMarket.label}收盤" },
            )
        }
        // 舊版 renderRankTabs：兩排分頁按鈕。
        TabRow(
            listOf("漲跌排行", "連漲榜", "連空榜", "成交量榜"),
            BoardsEnhance.rankTab,
        ) {
            BoardsEnhance.rankTab = it
            bumpBoards()
        }
        TabRow(
            listOf("成交金額榜", "因子選股", "ETF 瀏覽器"),
            if (BoardsEnhance.rankTab >= 4) BoardsEnhance.rankTab - 4 else -1,
        ) {
            BoardsEnhance.rankTab = it + 4
            bumpBoards()
        }
        key(boardsVersion) {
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
    val (upRows, downRows) = BoardsEnhance.streakBoards(store)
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
