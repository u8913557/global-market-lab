package app.globalmarketlab.mobile

/**
 * App 分頁。原先是 MainActivity 的私有列舉，Compose 重寫時移為頂層，
 * 讓各頁 Compose 檔與導覽共用。
 */
internal enum class Page(val title: String) {
    TODAY("今日"),
    HOLDINGS("持股"),
    WATCH("觀察名單"),
    FOCUS("專注"),
    RANK("排行"),
    SECTORS("板塊"),
    CALENDAR("行事曆"),
    SCORES("成績"),
    REPORT("日報"),
    BACKTEST("回測"),
    PAPER("模擬交易"),
    DIVIDENDS("股息"),
    SYNC("同步"),
    BACKUP("備份"),
    SETTINGS("設定"),
}

internal val navigationGroups = linkedMapOf(
    "今日" to listOf(Page.TODAY, Page.CALENDAR, Page.REPORT),
    "資產" to listOf(Page.HOLDINGS, Page.WATCH),
    "市場" to listOf(Page.RANK, Page.SECTORS),
    "研究" to listOf(Page.SCORES),
    "策略" to listOf(Page.PAPER, Page.BACKTEST),
)
