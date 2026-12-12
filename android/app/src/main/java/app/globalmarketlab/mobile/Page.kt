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

/** 上方分頁列顯示的分頁（股息掛在持股下、同步／備份／設定走「更多」選單）。
 * 專注頁已併入觀察名單頁的深入區（a59），導覽只剩「觀察名單」。 */
internal val pageSections: List<Page> = Page.entries
    .takeWhile { it != Page.DIVIDENDS }
    .filter { it != Page.FOCUS }
