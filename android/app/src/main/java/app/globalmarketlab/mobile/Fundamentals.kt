package app.globalmarketlab.mobile

import org.json.JSONArray

/**
 * 基本面資料（a73，第 16 項：基本面三圖）。
 *
 * 對照 Space server/src/actions.ts 的 syncFundamentals／loadFocusFundamentals
 * 與 migration 0035（fund_income_quarterly）＋ twse_revenue_monthly：
 * - 月營收：證交所 t187ap05_L（上市）／櫃買中心 mopsfin_t187ap05_O（上櫃），
 *   官方只給最新一月，歷史逐月累積進庫；圖上只畫已存期間，不補造。
 * - 綜合損益表：t187ap06_L_*／mopsfin_t187ap06_O_*，六種業別（ci／basi／
 *   bd／fh／ins／mim），官方只給最新一季；金額為年初至該季底累計（千元），
 *   單季數值由讀取端推導（本季累計減上季累計；Q1 累計即單季；上季未存
 *   時該季單季為 null，累計數絕不冒充單季）。
 *
 * Android 與 Space 的差異（等效做法，非功能缺口以外的取捨）：
 * - Space 由伺服器背景排程每 15 分鐘累積全市場；Android 沒有伺服器，改為
 *   深入區開啟時按需同步（月營收 6 小時、綜合損益表 12 小時節流，卡上
 *   另有手動更新按鈕可強制同步），一次同步寫入全市場當期列，之後各檔共用。
 * - 月營收圖：Space 是三年疊線（1–12 月 × 近三年）；Android 的共用折線圖
 *   TrendChart 不支援缺值斷線，故改畫單一時間序列（已存月份依序），另以
 *   文字列出最新月份三年同月比較（與 Space compare 同義）。
 * - EPS 圖：Space 以長條＋折線呈現；Android 以折線呈現（同一組單季 EPS）。
 */

// --- 資料列（與 MarketStore 的 fund_* 表一一對應）---------------------------

data class FundRevenueRow(
    val yearMonth: String, // YYYY-MM
    val code: String,
    val market: String, // listed | otc
    val name: String,
    val industry: String,
    val revenueThousand: Double?, // 當月營收（千元）
    val momPct: Double?,
    val yoyPct: Double?,
    val cumRevenueThousand: Double?,
    val cumYoyPct: Double?,
    val reportDate: String, // YYYY-MM-DD，出表日期
    val fetchedAt: Long, // 毫秒 epoch
)

data class FundIncomeRow(
    val year: Int, // 西元年
    val quarter: Int, // 1–4
    val code: String,
    val name: String,
    val market: String, // listed | otc
    val industryType: String, // ci | basi | bd | fh | ins | mim
    val revenueThousand: Double?, // 累計營業收入（千元）
    val grossProfitThousand: Double?, // 累計營業毛利（毛損）淨額（千元，僅 ci 有）
    val epsCum: Double?, // 累計基本每股盈餘（元）
    val reportDate: String,
    val fetchedAt: Long,
)

/** 推導後的單季數據（對照 Space loadFocusFundamentals 的 quarters）。 */
data class FundQuarter(
    val year: Int,
    val quarter: Int,
    val label: String, // 如 26Q3
    val grossMarginPct: Double?,
    val epsSingle: Double?,
    val epsCum: Double?,
)

data class FundRevenuePoint(
    val year: Int,
    val month: Int,
    val revenueYi: Double?, // 億元
    val yoyPct: Double?,
)

object Fundamentals {
    private const val TWSE_REVENUE_URL = "https://openapi.twse.com.tw/v1/opendata/t187ap05_L"
    private const val TPEX_REVENUE_URL = "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O"
    private val INCOME_VARIANTS = listOf("ci", "basi", "bd", "fh", "ins", "mim")
    val INCOME_VARIANT_LABEL = mapOf(
        "ci" to "一般業",
        "basi" to "銀行業",
        "bd" to "證券期貨業",
        "fh" to "金控業",
        "ins" to "保險業",
        "mim" to "異業",
    )
    private const val REVENUE_THROTTLE_MS = 6 * 60 * 60 * 1000L
    private const val INCOME_THROTTLE_MS = 12 * 60 * 60 * 1000L

    fun isEtf(code: String): Boolean = code.startsWith("00")

    fun round2(v: Double): Double = Math.round(v * 100) / 100.0

    /** 千元轉億元（與 Space revenueYi 相同：千元 ÷ 100000，四捨五入 2 位）。 */
    fun revenueYi(thousand: Double?): Double? = thousand?.let { round2(it / 100000) }

    fun revenueSourceNote(marketKey: String): String =
        if (marketKey == "otc") "資料來源：櫃買中心 mopsfin_t187ap05_O 月營收（每月 10 日前公告）"
        else "資料來源：證交所 t187ap05_L 月營收（每月 10 日前公告）"

    fun incomeSourceNote(marketKey: String, industryType: String): String {
        val label = INCOME_VARIANT_LABEL[industryType].orEmpty()
        return if (industryType.isEmpty()) {
            if (marketKey == "otc") "資料來源：櫃買中心 mopsfin_t187ap06_O 綜合損益表"
            else "資料來源：證交所 t187ap06_L 綜合損益表"
        } else if (marketKey == "otc") "資料來源：櫃買中心 mopsfin_t187ap06_O_$industryType 綜合損益表（$label）"
        else "資料來源：證交所 t187ap06_L_${industryType} 綜合損益表（$label）"
    }

    /**
     * 同步某一市場的基本面當期資料（月營收 1 個請求＋綜合損益表 6 個業別
     * 請求，業別間隔 300ms，與 Space syncFundamentals 相同節流）。
     * 節流內且非強制時不發請求；失敗時沿用庫存資料（不清空、不補造）。
     * 回傳一句中文狀態（供 runTask 顯示）。
     */
    fun sync(store: MarketStore, market: StockMarket, force: Boolean): String {
        val marketKey = if (market == StockMarket.OTC) "otc" else "listed"
        val now = System.currentTimeMillis()
        val notes = mutableListOf<String>()
        val revLast = store.fundLastFetched("fund_revenue_monthly", marketKey)
        if (force || revLast == null || now - revLast >= REVENUE_THROTTLE_MS) {
            try {
                val rows = fetchRevenue(marketKey)
                val n = store.putRevenueRowsIfMissing(rows)
                val ym = rows.firstOrNull()?.yearMonth
                if (ym != null && n > 0) notes.add("月營收已同步 $ym（新增 $n 檔）")
            } catch (e: Exception) {
                notes.add("月營收同步失敗，沿用庫存資料（${e.message ?: "連線失敗"}）")
            }
        }
        val incLast = store.fundLastFetched("fund_income_quarterly", marketKey)
        if (force || incLast == null || now - incLast >= INCOME_THROTTLE_MS) {
            var inserted = 0
            var period = ""
            val failures = mutableListOf<String>()
            for (variant in INCOME_VARIANTS) {
                try {
                    val rows = fetchIncome(marketKey, variant)
                    if (rows.isNotEmpty()) period = "${rows[0].year}Q${rows[0].quarter}"
                    inserted += store.putIncomeRowsIfMissing(rows)
                } catch (e: Exception) {
                    failures.add(INCOME_VARIANT_LABEL[variant] ?: variant)
                }
                Thread.sleep(300)
            }
            if (inserted > 0) notes.add("綜合損益表已同步 $period（新增 $inserted 檔）")
            if (failures.isNotEmpty()) notes.add("綜合損益表部分同步失敗，沿用庫存資料：${failures.joinToString("、")}")
        }
        return if (notes.isEmpty()) "基本面資料已是最新。" else notes.joinToString("；") + "。"
    }

    private fun num(value: String): Double? = MarketSync.number(value)

    private fun fetchRevenue(marketKey: String): List<FundRevenueRow> {
        val url = if (marketKey == "otc") TPEX_REVENUE_URL else TWSE_REVENUE_URL
        val arr = JSONArray(MarketSync.readPublicJson(url))
        val now = System.currentTimeMillis()
        return buildList {
            for (i in 0 until arr.length()) {
                val r = arr.optJSONObject(i) ?: continue
                val code = r.optString("公司代號").trim()
                val ymRaw = r.optString("資料年月").trim()
                if (code.isEmpty() || ymRaw.length != 5) continue
                val rocYear = ymRaw.substring(0, 3).toIntOrNull() ?: continue
                add(
                    FundRevenueRow(
                        yearMonth = "${rocYear + 1911}-${ymRaw.substring(3, 5)}",
                        code = code,
                        market = marketKey,
                        name = r.optString("公司名稱").trim(),
                        industry = r.optString("產業別").trim(),
                        revenueThousand = num(r.optString("營業收入-當月營收")),
                        momPct = num(r.optString("營業收入-上月比較增減(%)")),
                        yoyPct = num(r.optString("營業收入-去年同月增減(%)")),
                        cumRevenueThousand = num(r.optString("累計營業收入-當月累計營收")),
                        cumYoyPct = num(r.optString("累計營業收入-前期比較增減(%)")),
                        reportDate = MarketSync.marketDate(r.optString("出表日期"))?.toString().orEmpty(),
                        fetchedAt = now,
                    ),
                )
            }
        }
    }

    private fun fetchIncome(marketKey: String, variant: String): List<FundIncomeRow> {
        val url = if (marketKey == "otc") {
            "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap06_O_$variant"
        } else {
            "https://openapi.twse.com.tw/v1/opendata/t187ap06_L_$variant"
        }
        val arr = JSONArray(MarketSync.readPublicJson(url))
        val now = System.currentTimeMillis()
        return buildList {
            for (i in 0 until arr.length()) {
                val r = arr.optJSONObject(i) ?: continue
                val code = r.optString("公司代號").ifEmpty { r.optString("SecuritiesCompanyCode") }.trim()
                val rocYear = num(r.optString("年度").ifEmpty { r.optString("Year") })?.toInt()
                val q = num(r.optString("季別").ifEmpty { r.optString("Season") })?.toInt()
                if (code.isEmpty() || rocYear == null || q == null || q !in 1..4) continue
                val reportRaw = r.optString("出表日期").ifEmpty { r.optString("Date") }.trim()
                add(
                    FundIncomeRow(
                        year = rocYear + 1911,
                        quarter = q,
                        code = code,
                        name = r.optString("公司名稱").ifEmpty { r.optString("CompanyName") }.trim(),
                        market = marketKey,
                        industryType = variant,
                        revenueThousand = num(r.optString("營業收入")),
                        grossProfitThousand = num(r.optString("營業毛利（毛損）淨額")),
                        epsCum = num(r.optString("基本每股盈餘（元）")),
                        reportDate = if (reportRaw.isEmpty()) "" else MarketSync.marketDate(reportRaw)?.toString().orEmpty(),
                        fetchedAt = now,
                    ),
                )
            }
        }
    }

    /**
     * 月營收點位（對照 Space loadFocusFundamentals 的 revenue 段）：
     * 近三年（以最新已存月份的年份為末年），回傳（年份、點位、最新月份）。
     * 點位只含已存月份，不補造。
     */
    fun revenuePoints(rows: List<FundRevenueRow>): Triple<List<Int>, List<FundRevenuePoint>, Int?> {
        val latest = rows.lastOrNull()
        val latestYear = latest?.yearMonth?.take(4)?.toIntOrNull() ?: taipeiToday().year
        val years = listOf(latestYear - 2, latestYear - 1, latestYear)
        val points = rows
            .filter { it.yearMonth.take(4).toIntOrNull() in years }
            .map {
                FundRevenuePoint(
                    year = it.yearMonth.take(4).toInt(),
                    month = it.yearMonth.drop(5).toInt(),
                    revenueYi = revenueYi(it.revenueThousand),
                    yoyPct = it.yoyPct?.let(::round2),
                )
            }
        val compareMonth = latest?.yearMonth?.drop(5)?.toIntOrNull()
        return Triple(years, points, compareMonth)
    }

    /**
     * 由累計數推導單季數（對照 Space loadFocusFundamentals 的 singleOf）：
     * Q1 累計即單季；Q2–Q4 為本季累計減上季累計；上季未存時該季單季為 null。
     * 只保留最後 12 季。
     */
    fun deriveQuarters(rows: List<FundIncomeRow>): List<FundQuarter> {
        val byYQ = rows.associateBy { "${it.year}Q${it.quarter}" }
        fun singleOf(row: FundIncomeRow, pick: (FundIncomeRow) -> Double?): Double? {
            val cum = pick(row) ?: return null
            if (row.quarter == 1) return cum
            val prev = byYQ["${row.year}Q${row.quarter - 1}"] ?: return null
            val prevCum = pick(prev) ?: return null
            return cum - prevCum
        }
        return rows.map { r ->
            val revSingle = singleOf(r) { it.revenueThousand }
            val grossSingle = singleOf(r) { it.grossProfitThousand }
            val epsSingleRaw = singleOf(r) { it.epsCum }
            FundQuarter(
                year = r.year,
                quarter = r.quarter,
                label = "${r.year % 100}Q${r.quarter}",
                grossMarginPct = if (revSingle != null && grossSingle != null && revSingle != 0.0) {
                    round2(grossSingle / revSingle * 100)
                } else {
                    null
                },
                epsSingle = epsSingleRaw?.let(::round2),
                epsCum = r.epsCum?.let(::round2),
            )
        }.takeLast(12)
    }

    /** 最新一季累計毛利率（年初至該季底，僅供對照、不是單季毛利率）。 */
    fun latestCumGrossMarginPct(latest: FundIncomeRow?): Double? {
        val rev = latest?.revenueThousand
        val gross = latest?.grossProfitThousand
        return if (rev != null && gross != null && rev != 0.0) round2(gross / rev * 100) else null
    }
}
