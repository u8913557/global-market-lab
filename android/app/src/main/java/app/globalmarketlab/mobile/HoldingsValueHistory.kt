// 持股總市值走勢 — 對照 Space 版 pages-personal.tsx 的 HoldingsValueChart
//（getHoldingsValueHistory）：每個交易日取當日最後一筆報價 × 當日股數，
//預設兩帳戶合併合計，可切換單看一個帳戶；某日只要有一檔缺價，該日不列入，
//不補值、不推估。
//
// Android 的對等資料來源：
//   - 價格：stock_bars 的每日收盤價（a54 起近 13 個月：上市股 TWSE
//     STOCK_DAY 逐月回補，上櫃股 Yahoo 年線補齊，見 StockHistory）。
//     Space 用的是 quote_snapshots 當日最後一筆快照價；Android 沒有逐筆
//     快照歷史表，收盤價是最接近的等價物。當日若還沒有收盤價（盤中），
//     以 quotes 表的最新報價補當日一點；已有收盤價時以收盤價為準。
//     回補區間是「以目前紀錄的部位股數乘上當時收盤價」的回推值，
//     不是當日實際紀錄的市值（Space 圖表說明同款註明）。
//     TWSE 與 Yahoo 的原始收盤價皆未還原分割：00662 的 1 拆 5
//     在此按分割比例還原早期價格（見 SPLITS，與 Space 的
//     corporate_actions＋seam 偵測相同算法），只還原走勢讀取，
//     不寫回 stock_bars。
//   - 股數：Android 沒有 Space 那種券商截圖基準部位＋基準日起算的寫法，
//     持股表只有目前股數；改從目前股數反推：當日股數＝目前股數－該日之後
//     的買進＋該日之後的賣出（stock_trades 全量紀錄，見
//     MarketStore.allStockTrades）。直接「編輯持股」改股數不會留下交易
//     紀錄，該檔反推的歷史股數會失真——這是 Android 版的已知限制。
//   - 成本（a55，未實現損益用）：同樣從目前均價反推——買進反向扣回、
//     賣出不改均價（與 Space adjustPosition 同一口徑：股數 × 當日均價，
//     不含手續費）。反推不過去（直接改股數無紀錄可循）或部位已全數
//     賣出且非全程由交易紀錄建立時，當日成本為 null，該日不列入
//     損益曲線（總市值曲線不受影響）。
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

/** 一個紀錄日的總市值；[cost] 是當日總成本（a55，未實現損益用），
 *  為 null 表示當日成本無法完整重建，該日不列入損益曲線
 *  （總市值曲線不受影響）。 */
data class HoldingsValuePoint(
    val date: LocalDate,
    val total: Double,
    val cost: Double? = null,
)

/** 總市值走勢序列：合併合計＋每帳戶一條。 */
data class HoldingsValueSeries(
    val combined: List<HoldingsValuePoint>,
    val perAccount: Map<String, List<HoldingsValuePoint>>,
)

object HoldingsValueHistory {

    /** 公開市場分割事件（非持股資料）：代號 →（分割比例，生效日）。
     *  目前只有一筆：00662 富邦NASDAQ 2026-11-17 1 拆 5（Space
     *  corporate_actions 的使用者確認紀錄）。TWSE STOCK_DAY 與
     *  Yahoo 的原始收盤價皆未還原分割，分割前價格約為分割後的
     *  ratio 倍；持股股數是分割後的股數，不還原會把早期總市值
     *  高估 ratio 倍。 */
    private data class SplitInfo(val ratio: Double, val actionDate: LocalDate)

    private val SPLITS = mapOf(
        "00662" to SplitInfo(5.0, LocalDate.of(2026, 11, 17)),
    )

    /**
     * 將 [closes]（每檔每日收盤價）裡的分割前價格除以分割比例。
     * 邊界取序列本身的跳變縫（與 Space getHoldingsValueHistory 相同算法）：
     * 生效日前最後一個「前日收盤／次日收盤」落在 ratio×(0.6–1.5)
     * 的交易日；找不到縫就退回生效日（生效日之前的全除）。
     * 真實台股單日不可能漲跌 3 倍以上，縫偵測不會誤判。
     */
    private fun applySplits(closes: Map<String, MutableMap<LocalDate, Double>>) {
        for ((code, split) in SPLITS) {
            val byDay = closes[code] ?: continue
            val dates = byDay.keys.sorted()
            if (dates.isEmpty()) continue
            val prices = dates.map { byDay.getValue(it) }
            var seam = -1
            for (i in 0 until dates.size - 1) {
                if (dates[i] >= split.actionDate) continue
                val next = prices[i + 1]
                if (next <= 0) continue
                val jump = prices[i] / next
                if (jump > split.ratio * 0.6 && jump < split.ratio * 1.5) seam = i
            }
            for (i in dates.indices) {
                val beforeBoundary =
                    if (seam >= 0) i <= seam else dates[i] < split.actionDate
                if (beforeBoundary) byDay[dates[i]] = prices[i] / split.ratio
            }
        }
    }

    /**
     * 從 [positions]（目前持股）、[trades]（全量手動買賣）與 store 裡的
     * stock_bars／quotes 算出總市值走勢。[accounts] 是要分開看的帳戶清單
     *（預設 MainActivity.accounts，即帳號一／帳號二）。
     */
    internal fun compute(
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
        // 分割還原（a54）：還原後的早期價格才可與分割後的股數相乘。
        applySplits(closes)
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

        // 某帳戶某檔在某日的平均成本（a55）：從目前均價反推——
        // 買進反向是把該筆買進的股數與金額扣回（均價＝剩餘成本／剩餘股數），
        // 賣出不改變均價、只把股數加回來。與 Space 的 adjustPosition
        // 同一口徑（股數 × 當日均價，不含手續費；手續費另計在
        // Holding.buyFeeCents，不進成本）。
        // 反推不過去（例如直接「編輯持股」改股數、沒有留下交易紀錄，
        // 反向扣回會讓股數變負）回傳 null，該日不列入損益曲線——
        // 這是 Android 版的已知限制（見檔頭）。
        // 目前已無持股的代號（全數賣出）：改從零股數正向重建——
        // 依日期順序套用截至該日的交易紀錄（applyStockTrade）；
        // 若最早的交易是賣出（部位來自未留紀錄的初始持股）或
        // 過程中股數異常，同樣回傳 null。
        fun avgCostOn(account: String, code: String, date: LocalDate): Double? {
            val holding = positions.find { it.account == account && it.code == code }
            if (holding != null) {
                var shares = holding.shares
                var avg = holding.totalCost / shares
                val later = trades
                    .filter { it.account == account && it.code == code && it.day.isAfter(date) }
                    .sortedBy { it.day }.asReversed()
                for (t in later) {
                    if (t.buy) {
                        val before = shares - t.shares
                        if (before < 0) return null
                        avg = if (before > 0) (shares * avg - t.shares * t.price - t.feeCents / 100.0) / before else 0.0
                        shares = before
                    } else {
                        shares += t.shares
                    }
                }
                return avg
            }
            var state: Holding? = null
            val upto = trades
                .filter { it.account == account && it.code == code && !it.day.isAfter(date) }
                .sortedBy { it.day }
            for (t in upto) {
                state = runCatching { applyStockTrade(state, t).first }.getOrNull() ?: return null
            }
            return state?.let { if (it.shares > 0) it.totalCost / it.shares else null }
        }

        // 某帳戶某日的總市值與總成本；任一持有檔缺當日價就整日不列入。
        // 成本為 null 表示當日有持有檔的成本重建不出來（總市值仍有效）。
        fun totalOn(account: String, date: LocalDate): Pair<Double, Double?>? {
            var total = 0.0
            var cost: Double? = 0.0
            var held = false
            for (code in codes) {
                val shares = sharesOn(account, code, date)
                if (shares <= 0) continue
                held = true
                val price = closes[code]?.get(date) ?: return null
                total += shares * price
                val avg = avgCostOn(account, code, date)
                if (avg == null) cost = null else if (cost != null) cost += shares * avg
            }
            return if (held) total to cost else null
        }

        val perAccount = mutableMapOf<String, MutableList<HoldingsValuePoint>>()
        for (account in accounts) perAccount[account] = mutableListOf()
        val combined = mutableListOf<HoldingsValuePoint>()
        for (date in dates) {
            val totals = accounts.associateWith { totalOn(it, date) }
            for ((account, total) in totals) {
                if (total != null) {
                    perAccount.getValue(account).add(
                        HoldingsValuePoint(date, total.first, total.second),
                    )
                }
            }
            // 合併合計只計所有帳戶同日都有完整紀錄的日子；損益合計
            // 另要求兩帳戶當日成本都重建得出來，否則該日不列入損益曲線。
            val all = totals.filterKeys { account -> codes.any { sharesOn(account, it, date) > 0 } }.values
            if (all.isNotEmpty() && all.all { it != null }) {
                val costs = all.map { it!!.second }
                combined.add(
                    HoldingsValuePoint(
                        date,
                        all.sumOf { it!!.first },
                        if (costs.all { it != null }) costs.sumOf { it!! } else null,
                    ),
                )
            }
        }
        return HoldingsValueSeries(combined, perAccount.mapValues { it.value.toList() })
    }
}
