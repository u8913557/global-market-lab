// 股息合計統計與年度／依股票彙總 — 純計算模組，不含任何 Android View。
//
// 對照 Space 版 dividends.tsx（DividendRecordsCard）的合計行為：
//   - 發放日 payDate <= 今天（台北日期）為「已入帳」，計入已入帳實收合計；
//     payDate > 今天為「待入帳」，不計入已入帳合計，另列待入帳合計。
//   - 各帳戶小計只算已入帳紀錄；帳戶欄位空白者歸為「未指定帳戶」（與
//     MainActivity.dividends() 顯示空白帳戶時用的文字一致）。
//   - 只用 MarketStore.dividends() 讀回的本地股息紀錄表計算，不新增任何
//     外部資料來源，也不從持股或行事曆預估股息。
//   - 無法解析的 payDate（空白或格式錯誤）一律視為待入帳：不進已入帳
//     合計，年度彙總則跳過該筆（年度取自 payDate，取不到就無法歸屬）。
//   - 沒有紀錄時各合計皆為 0、清單為空；呼叫端顯示「尚無紀錄」。
//
// 本檔不依賴 MainActivity 的任何 private helper（card / metric / fmt 等），
// 顯示層由 MainActivity 的整合程式碼用既有 helper 呈現。

package app.globalmarketlab.mobile

import org.json.JSONObject
import java.text.NumberFormat
import java.time.LocalDate
import java.util.Locale

/** 已入帳合計與各帳戶小計（只算已入帳紀錄）。 */
data class AccountDividendSubtotal(
    val account: String,
    val paidNet: Double,
    val paidCount: Int,
)

/** 股息合計統計：已入帳實收合計、入帳筆數、待入帳合計、各帳戶小計。 */
data class DividendTotals(
    val paidNet: Double,
    val paidCount: Int,
    val pendingNet: Double,
    val pendingCount: Int,
    val byAccount: List<AccountDividendSubtotal>,
) {
    val totalCount: Int get() = paidCount + pendingCount
}

/** 單一年度的股息彙總：該年實收總額、筆數，以及該年待入帳。 */
data class YearDividendSummary(
    val year: Int,
    val paidNet: Double,
    val paidCount: Int,
    val pendingNet: Double,
    val pendingCount: Int,
)

/** 單一股票的累計股息：該檔已入帳實收累計總額與筆數。 */
data class SymbolDividendSummary(
    val symbol: String,
    val name: String,
    val paidNet: Double,
    val paidCount: Int,
)

object DividendSummary {

    private const val UNSPECIFIED_ACCOUNT = "未指定帳戶"

    /** 與 MainActivity 的 fmt 相同格式：台灣千分位，最多兩位小數。 */
    fun formatMoney(value: Double): String =
        NumberFormat.getNumberInstance(Locale.TAIWAN).apply {
            maximumFractionDigits = 2
        }.format(value)

    /** 解析紀錄的發放日；空白或格式錯誤回傳 null（呼叫端視為待入帳）。 */
    private fun payDateOf(row: JSONObject): LocalDate? =
        runCatching { LocalDate.parse(row.optString("payDate")) }.getOrNull()

    /** 已入帳：發放日 <= 今天；發放日不明者視為待入帳。 */
    private fun isPaid(row: JSONObject, today: LocalDate): Boolean =
        payDateOf(row)?.let { !it.isAfter(today) } ?: false

    private fun netOf(row: JSONObject): Double = row.optDouble("netAmount", 0.0)

    /**
     * 股息合計統計。rows 為 MarketStore.dividends() 的回傳值。
     * 各帳戶小計依帳戶名稱排序，「未指定帳戶」排在最後。
     */
    fun summarize(
        rows: List<JSONObject>,
        today: LocalDate = taipeiToday(),
    ): DividendTotals {
        var paidNet = 0.0
        var paidCount = 0
        var pendingNet = 0.0
        var pendingCount = 0
        val byAccount = linkedMapOf<String, AccountDividendSubtotal>()
        for (row in rows) {
            val net = netOf(row)
            if (isPaid(row, today)) {
                paidNet += net
                paidCount += 1
                val account = row.optString("account").ifBlank { UNSPECIFIED_ACCOUNT }
                val prev = byAccount[account]
                byAccount[account] = if (prev == null) {
                    AccountDividendSubtotal(account, net, 1)
                } else {
                    prev.copy(paidNet = prev.paidNet + net, paidCount = prev.paidCount + 1)
                }
            } else {
                pendingNet += net
                pendingCount += 1
            }
        }
        val ordered = byAccount.values.sortedWith(
            compareBy<AccountDividendSubtotal> { it.account == UNSPECIFIED_ACCOUNT }
                .thenBy { it.account },
        )
        return DividendTotals(paidNet, paidCount, pendingNet, pendingCount, ordered)
    }

    /**
     * 依年度彙總股息（年度取自發放日 payDate 的年份）。
     * 每年列出實收總額與筆數，以及該年待入帳合計與筆數；年份由新到舊。
     */
    fun byYear(
        rows: List<JSONObject>,
        today: LocalDate = taipeiToday(),
    ): List<YearDividendSummary> {
        val grouped = linkedMapOf<Int, YearDividendSummary>()
        for (row in rows) {
            val year = payDateOf(row)?.year ?: continue
            val net = netOf(row)
            val prev = grouped[year]
            grouped[year] = if (prev == null) {
                if (isPaid(row, today)) YearDividendSummary(year, net, 1, 0.0, 0)
                else YearDividendSummary(year, 0.0, 0, net, 1)
            } else if (isPaid(row, today)) {
                prev.copy(paidNet = prev.paidNet + net, paidCount = prev.paidCount + 1)
            } else {
                prev.copy(pendingNet = prev.pendingNet + net, pendingCount = prev.pendingCount + 1)
            }
        }
        return grouped.values.sortedByDescending { it.year }
    }

    /**
     * 依股票代號彙總股息：每檔已入帳實收累計總額與筆數。
     * 待入帳紀錄不計入累計（與 Space 版「累計實收」的口徑一致）。
     * 依累計實收由大到小，同額時依代號排序；名稱取該檔第一筆非空白名稱。
     */
    fun bySymbol(
        rows: List<JSONObject>,
        today: LocalDate = taipeiToday(),
    ): List<SymbolDividendSummary> {
        val grouped = linkedMapOf<String, SymbolDividendSummary>()
        for (row in rows) {
            if (!isPaid(row, today)) continue
            val symbol = row.optString("symbol")
            if (symbol.isBlank()) continue
            val net = netOf(row)
            val prev = grouped[symbol]
            grouped[symbol] = if (prev == null) {
                SymbolDividendSummary(symbol, row.optString("name"), net, 1)
            } else {
                prev.copy(
                    name = prev.name.ifBlank { row.optString("name") },
                    paidNet = prev.paidNet + net,
                    paidCount = prev.paidCount + 1,
                )
            }
        }
        return grouped.values.sortedWith(
            compareByDescending<SymbolDividendSummary> { it.paidNet }.thenBy { it.symbol },
        )
    }
}
