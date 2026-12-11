// 持股總市值走勢 — 對照 Space 版 pages-personal.tsx 的 HoldingsValueChart
//（getHoldingsValueHistory）：每個交易日取當日最後一筆報價 × 當日股數，
//預設兩帳戶合併合計，可切換單看一個帳戶；某日只要有一檔缺價，該日不列入，
//不補值、不推估。
//
// Android 的對等資料來源：
//   - 價格：stock_bars 的每日收盤價（TWSE STOCK_DAY，見 StockHistory）。
//     Space 用的是 quote_snapshots 當日最後一筆快照價；Android 沒有逐筆
//     快照歷史表，收盤價是最接近的等價物。當日若還沒有收盤價（盤中），
//     以 quotes 表的最新報價補當日一點；已有收盤價時以收盤價為準。
//   - 股數：Android 沒有 Space 那種券商截圖基準部位＋基準日起算的寫法，
//     持股表只有目前股數；改從目前股數反推：當日股數＝目前股數－該日之後
//     的買進＋該日之後的賣出（stock_trades 全量紀錄，見
//     MarketStore.allStockTrades）。直接「編輯持股」改股數不會留下交易
//     紀錄，該檔反推的歷史股數會失真——這是 Android 版的已知限制。
//   - 合併合計只計兩帳戶同日都有完整紀錄的日子（與 Space 相同），所以
//     合併曲線的起點會比單一帳戶晚。
//   - 上櫃股沒有 TWSE STOCK_DAY 日線（loadListed 會跳過），該檔缺價的
//     日子整日不列入；先點持股頁上方「下載個股週預測日線」把日線補齊，
//     走勢才會逐日累積。
//
// 純計算模組，不含任何 Android View；顯示層在 PageHoldings.kt，
// 用既有的 TrendChart 畫線。

package app.globalmarketlab.mobile

import java.time.LocalDate

/** 一個紀錄日的總市值。 */
data class HoldingsValuePoint(
    val date: LocalDate,
    val total: Double,
)

/** 總市值走勢序列：合併合計＋每帳戶一條。 */
data class HoldingsValueSeries(
    val combined: List<HoldingsValuePoint>,
    val perAccount: Map<String, List<HoldingsValuePoint>>,
)

object HoldingsValueHistory {

    /**
     * 從 [positions]（目前持股）、[trades]（全量手動買賣）與 store 裡的
     * stock_bars／quotes 算出總市值走勢。[accounts] 是要分開看的帳戶清單
     *（預設 MainActivity.accounts，即帳號一／帳號二）。
     */
    fun compute(
        store: MarketStore,
        positions: List<Holding>,
        trades: List<StockTrade>,
        accounts: List<String>,
        today: LocalDate = taipeiToday(),
    ): HoldingsValueSeries {
        val codes = (positions.map { it.code } + trades.map { it.code }).distinct()
        if (codes.isEmpty() || accounts.isEmpty()) {
            return HoldingsValueSeries(emptyList(), accounts.associateWith { emptyList() })
        }
        // 每檔每日收盤價；當日尚無收盤價時以最新報價補一點。
        val closes = mutableMapOf<String, MutableMap<LocalDate, Double>>()
        for (code in codes) {
            val byDay = closes.getOrPut(code) { mutableMapOf() }
            for (bar in store.stockBars(code)) byDay[bar.date] = bar.close
            val quote = store.quote(code)
            if (quote != null && quote.date == today && !byDay.containsKey(today)) {
                byDay[today] = quote.close
            }
        }
        val dates = closes.values.flatMap { it.keys }.distinct().sorted()
        val current = positions.associate { (it.account to it.code) to it.shares }

        // 某帳戶某檔在某日的持有股數：目前股數－該日之後的買進＋該日之後的賣出。
        fun sharesOn(account: String, code: String, date: LocalDate): Long {
            var shares = current[account to code] ?: 0L
            for (t in trades) {
                if (t.account != account || t.code != code || !t.day.isAfter(date)) continue
                shares += if (t.buy) -t.shares else t.shares
            }
            return shares
        }

        // 某帳戶某日的總市值；任一持有檔缺當日價就整日不列入。
        fun totalOn(account: String, date: LocalDate): Double? {
            var total = 0.0
            var held = false
            for (code in codes) {
                val shares = sharesOn(account, code, date)
                if (shares <= 0) continue
                held = true
                val price = closes[code]?.get(date) ?: return null
                total += shares * price
            }
            return if (held) total else null
        }

        val perAccount = mutableMapOf<String, MutableList<HoldingsValuePoint>>()
        for (account in accounts) perAccount[account] = mutableListOf()
        val combined = mutableListOf<HoldingsValuePoint>()
        for (date in dates) {
            val totals = accounts.associateWith { totalOn(it, date) }
            for ((account, total) in totals) {
                if (total != null) perAccount.getValue(account).add(HoldingsValuePoint(date, total))
            }
            // 合併合計只計所有帳戶同日都有完整紀錄的日子。
            val all = totals.values.toList()
            if (all.all { it != null }) {
                combined.add(HoldingsValuePoint(date, all.sumOf { it!! }))
            }
        }
        return HoldingsValueSeries(combined, perAccount.mapValues { it.value.toList() })
    }
}
