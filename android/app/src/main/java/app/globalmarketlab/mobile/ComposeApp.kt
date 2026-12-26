package app.globalmarketlab.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp

/**
 * App 骨架（Compose 版 onCreate＋render 的等價物）。
 *
 * 結構對照舊版 View 寫法：
 * 頂欄（品牌＋搜尋＋更多）／分頁列／狀態列／內容區。
 * 內容區依分頁顯示：15 頁皆為 Compose 寫法。
 */
@Composable
fun AppScaffold(activity: MainActivity, state: AppState) {
    val page = activity.page
    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        AppHeader(activity, state)
        TabBar(activity, state, main = false)
        if (state.status.isNotBlank()) {
            Text(
                state.status,
                fontSize = 14.sp,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.padding(20.dp, 4.dp, 20.dp, 4.dp),
            )
        }
        // 大螢幕自適應：內容區限寬 840.dp 置中；手機寬度不足 840.dp 時維持滿寬。
        Box(
            Modifier
                .weight(1f)
                .fillMaxWidth(),
            contentAlignment = Alignment.TopCenter,
        ) {
            Box(
                Modifier
                    .fillMaxHeight()
                    .widthIn(max = 840.dp)
                    .fillMaxWidth(),
            ) {
                key(page, state.tick) {
                    when (page) {
                        Page.TODAY -> TodayPage(activity)
                        Page.HOLDINGS -> HoldingsPage(activity)
                        Page.WATCH -> WatchlistPage(activity)
                        Page.FOCUS -> FocusPage(activity)
                        Page.RANK -> RankingPage(activity)
                        Page.CALENDAR -> CalendarPage(activity)
                        Page.SECTORS -> SectorsPage(activity)
                        Page.SCORES -> ScoresPage(activity)
                        Page.DIVIDENDS -> DividendsPage(activity)
                        Page.REPORT -> ReportsPage(activity)
                        Page.BACKTEST -> BacktestPage(activity)
                        Page.PAPER -> SimPage(activity)
                        Page.SYNC -> SyncPage(activity)
                        Page.BACKUP -> BackupPage(activity)
                        Page.SETTINGS -> SettingsPage(activity)
                    }
                }
            }
        }
        TabBar(activity, state, main = true)
    }
    state.confirm?.let { spec ->
        AlertDialog(
            onDismissRequest = { state.dismissConfirm() },
            title = { Text(spec.title) },
            text = { Text(spec.detail) },
            confirmButton = {
                TextButton(
                    onClick = {
                        state.dismissConfirm()
                        spec.onConfirm()
                    },
                ) { Text("確定") }
            },
            dismissButton = {
                TextButton(onClick = { state.dismissConfirm() }) { Text("取消") }
            },
        )
    }
    if (state.showSearch) {
        SearchStockDialog(activity) { state.showSearch = false }
    }
}

@Composable
private fun AppHeader(activity: MainActivity, state: AppState) {
    var menuExpanded by remember { mutableStateOf(false) }
    val busy = activity.busy
    Row(
        Modifier
            .fillMaxWidth()
            .background(HeaderBackground)
            .padding(18.dp, 10.dp, 10.dp, 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                "我的台股",
                fontSize = 25.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Serif,
                color = PrimaryText,
            )
            Text(
                "TAIWAN MARKET",
                fontSize = 10.sp,
                color = MutedText,
                letterSpacing = 0.13.em,
            )
        }
        // 頂欄更新按鈕（a63／a66）：行事曆頁改名「更新資料」，按下去同時
        // 刷新行情與行事曆（MarketSync.refresh 本就包含除權息預告刷新）；
        // 其他頁仍是「更新行情」。
        if (activity.page == Page.CALENDAR) {
            OutlineButton(
                "更新資料",
                onClick = { if (!busy) activity.refreshData() },
            )
        } else {
            OutlineButton("更新行情", onClick = { if (!busy) activity.refresh() })
        }
        Spacer(Modifier.width(8.dp))
        OutlineButton("搜尋", onClick = { if (!busy) state.showSearch = true })
        Spacer(Modifier.width(8.dp))
        Box {
            OutlineButton("更多", onClick = { if (!busy) menuExpanded = true })
            DropdownMenu(
                expanded = menuExpanded,
                onDismissRequest = { menuExpanded = false },
            ) {
                DropdownMenuItem(
                    text = { Text(Page.SYNC.title) },
                    onClick = { menuExpanded = false; state.open(Page.SYNC) },
                )
                DropdownMenuItem(
                    text = { Text(Page.BACKUP.title) },
                    onClick = { menuExpanded = false; state.open(Page.BACKUP) },
                )
                DropdownMenuItem(
                    text = { Text(Page.SETTINGS.title) },
                    onClick = { menuExpanded = false; state.open(Page.SETTINGS) },
                )
            }
        }
    }
}

@Composable
private fun TabBar(activity: MainActivity, state: AppState, main: Boolean) {
    val page = when (activity.page) {
        Page.DIVIDENDS -> Page.HOLDINGS
        Page.FOCUS -> Page.WATCH
        else -> activity.page
    }
    val active = navigationGroups.values.firstOrNull { page in it }
    if (main) Row(Modifier.fillMaxWidth().background(HeaderBackground).padding(horizontal = 4.dp)) {
        navigationGroups.forEach { (label, pages) ->
            TextButton(onClick = { state.open(pages.first()) }, modifier = Modifier.weight(1f), contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)) {
                Text(label, color = if (active == pages) androidx.compose.ui.graphics.Color(0xFFFFCC66)
                    else androidx.compose.ui.graphics.Color.White, maxLines = 1)
            }
        }
    }
    if (!main && active != null && active.size > 1) {
        GroupBar(labels = active.map { it.title }, selected = active.indexOf(page),
            onSelect = { state.open(active[it]) }, modifier = Modifier.padding(horizontal = 12.dp))
    }
}
