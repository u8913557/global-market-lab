package app.globalmarketlab.mobile

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

/**
 * ETF 成分股抓取與儲存（a74，第 17 項：持股健檢）。
 *
 * 對照 Space server/src/etf-constituents.ts（2026-12-12 上線）與
 * migration 0036＋0037（etf_constituents，含 source 欄）：
 * 每檔持有 ETF 的成分股清單來自其投信官網公布的持股明細；00878／
 * 00687B／00918 官網無法取得時改抓 CMoney 持股明細，逐檔標示實際來源。
 * 權重照公布原樣存（佔基金淨資產 %）；期貨、現金、保證金列不計入；
 * 成分股代號正規化（美股 ISIN→CUSIP、去交易所後綴、美債以票息＋
 * 到期日為鍵），同一證券跨投信才能對上。
 *
 * Android 與 Space 的差異（等效做法）：
 * - Space 由伺服器每月排程＋卡上按鈕抓取；Android 沒有伺服器，改為
 *   SimCheckpointJob 每月 2 日排程（見 isMonthlyDue）＋卡上「更新成分股」
 *   手動按鈕；開頁只讀庫存快照，絕不因開頁去抓投信網站。
 * - Space 14 檔並行抓取；Android 以 4 線程池並行抓取（同一條
 *   refreshAll），逐檔回報成功／失敗，失敗檔舊快照保留。
 * - 同資料日期快照整批取代、舊日期保留；抓取失敗不寫入。
 */

data class EtfConstituentRow(
    val code: String,
    val name: String,
    val weight: Double, // 佔基金淨資產 %
)

data class EtfConstituentSnapshot(
    val etfCode: String,
    val issuer: String,
    val source: String, // "<投信>官網" 或 "CMoney 持股明細"
    val dataDate: String, // YYYY-MM-DD，來源自己的資料日期
    val rows: List<EtfConstituentRow>,
    val fetchedAt: Long, // 毫秒 epoch
)

data class EtfConstituentMeta(
    val etfCode: String,
    val issuer: String,
    val source: String,
    val dataDate: String,
    val fetchedAt: Long,
    val count: Int,
)

data class ConstituentRefreshResult(
    val succeeded: List<String>,
    val failed: List<Pair<String, String>>,
) {
    fun message(): String = when {
        succeeded.isEmpty() ->
            "成分股全部更新失敗，舊快照保留（${failed.joinToString("、") { (c, m) -> "$c：$m" }}）。"
        failed.isEmpty() -> "成分股已更新：${succeeded.size} 檔全部成功。"
        else -> "成分股已更新：${succeeded.size} 檔成功，${failed.size} 檔失敗" +
            "（${failed.joinToString("、") { it.first }}），失敗檔舊快照保留。"
    }
}

object EtfConstituents {
    /** 14 檔持有 ETF（與 Space ETF_ISSUERS 相同順序）。 */
    val ETF_ISSUERS: List<Pair<String, String>> = listOf(
        "0050" to "元大投信",
        "0056" to "元大投信",
        "006208" to "富邦投信",
        "00646" to "元大投信",
        "00662" to "富邦投信",
        "00679B" to "元大投信",
        "00687B" to "國泰投信",
        "00878" to "國泰投信",
        "00891" to "中國信託投信",
        "00918" to "大華銀投信",
        "00919" to "群益投信",
        "00927" to "群益投信",
        "00937B" to "群益投信",
        "009800" to "中國信託投信",
    )
    val ETF_CODES: Set<String> = ETF_ISSUERS.map { it.first }.toSet()

    private val CAPITAL_FUND_IDS = mapOf(
        "00919" to "195",
        "00927" to "366",
        "00937B" to "378",
    )
    private val CTBC_FIDS = mapOf(
        "00891" to "E0017",
        "009800" to "E0032",
    )

    private const val UA =
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"

    /**
     * 每月排程到期判斷（Space refreshEtfConstituents 的月排程）：
     * 當月尚未成功更新過，且（今天是 2 日、或從未抓過、或距上次抓取
     * 已滿 30 天）時到期。lastSuccessMonth 為 "yyyy-MM"（由
     * SimCheckpointJob 以 SharedPreferences 記錄）。
     */
    fun isMonthlyDue(store: MarketStore, today: LocalDate, lastSuccessMonth: String?): Boolean {
        val thisMonth = "%04d-%02d".format(today.year, today.monthValue)
        if (lastSuccessMonth == thisMonth) return false
        val last = store.constituentLastFetched() ?: return true
        if (today.dayOfMonth == 2) return true
        val lastDate = java.time.Instant.ofEpochMilli(last).atZone(ZoneId.of("Asia/Taipei")).toLocalDate()
        return ChronoUnit.DAYS.between(lastDate, today) >= 30
    }

    /** 14 檔全部抓取一次（4 線程並行），成功者寫入快照；回傳逐檔結果。 */
    fun refreshAll(store: MarketStore): ConstituentRefreshResult {
        val pool = Executors.newFixedThreadPool(4)
        return try {
            val futures = ETF_ISSUERS.map { (code, _) ->
                pool.submit(
                    Callable<Pair<String, String?>> {
                        try {
                            val snap = fetchEtfConstituents(code)
                            store.putConstituentSnapshot(snap)
                            code to null
                        } catch (e: Exception) {
                            code to (e.message ?: "連線失敗")
                        }
                    },
                )
            }
            val results = futures.map { it.get() }
            ConstituentRefreshResult(
                succeeded = results.filter { it.second == null }.map { it.first },
                failed = results.filter { it.second != null }.map { it.first to it.second!! },
            )
        } finally {
            pool.shutdown()
        }
    }

    fun fetchEtfConstituents(etfCode: String): EtfConstituentSnapshot {
        val fetcher = FETCHERS[etfCode] ?: throw IllegalStateException("$etfCode 無對應投信來源")
        return fetcher(etfCode)
    }

    // --- HTTP（對照 Space fetchWithTimeout／fetchJsonLoose／fetchTextLoose）---

    private fun httpGet(url: String, headers: Map<String, String> = emptyMap(), timeoutMs: Int = 25000): String {
        val conn = URL(url).openConnection() as HttpURLConnection
        return try {
            conn.requestMethod = "GET"
            conn.connectTimeout = 12000
            conn.readTimeout = timeoutMs
            conn.setRequestProperty("User-Agent", UA)
            headers.forEach { (k, v) -> conn.setRequestProperty(k, v) }
            if (conn.responseCode != HttpURLConnection.HTTP_OK) {
                throw IOException("HTTP ${conn.responseCode} from ${URL(url).host}")
            }
            conn.inputStream.bufferedReader(Charsets.UTF_8).readText()
        } finally {
            conn.disconnect()
        }
    }

    private fun httpPostJson(
        url: String,
        body: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 25000,
    ): String {
        val conn = URL(url).openConnection() as HttpURLConnection
        return try {
            conn.requestMethod = "POST"
            conn.doOutput = true
            conn.connectTimeout = 12000
            conn.readTimeout = timeoutMs
            conn.setRequestProperty("User-Agent", UA)
            conn.setRequestProperty("Content-Type", "application/json")
            headers.forEach { (k, v) -> conn.setRequestProperty(k, v) }
            conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            if (conn.responseCode != HttpURLConnection.HTTP_OK) {
                throw IOException("HTTP ${conn.responseCode} from ${URL(url).host}")
            }
            conn.inputStream.bufferedReader(Charsets.UTF_8).readText()
        } finally {
            conn.disconnect()
        }
    }

    // --- JSON 小幫手（org.json 的 opt 回傳 JSONObject.NULL 而非 null，須先排除）---

    private fun jnum(v: Any?): Double? = when (v) {
        null, JSONObject.NULL -> null
        is Number -> v.toDouble().takeIf { it.isFinite() }
        is String -> v.replace(",", "").removeSuffix("%").trim().toDoubleOrNull()
        else -> null
    }

    private fun jstr(v: Any?): String = when (v) {
        null, JSONObject.NULL -> ""
        is String -> v.trim()
        else -> v.toString().trim()
    }

    /** "20261211" | "2026/12/11" | "2026-12-11" -> "2026-12-11"；無法辨認時為 ""。 */
    fun toIsoDate(raw: String): String {
        val s = raw.trim()
        val compact = Regex("^(\\d{4})(\\d{2})(\\d{2})$").find(s)
        if (compact != null) {
            return "${compact.groupValues[1]}-${compact.groupValues[2]}-${compact.groupValues[3]}"
        }
        val slashed = Regex("^(\\d{4})[/-](\\d{1,2})[/-](\\d{1,2})").find(s)
        if (slashed != null) {
            return "${slashed.groupValues[1]}-${slashed.groupValues[2].padStart(2, '0')}-" +
                slashed.groupValues[3].padStart(2, '0')
        }
        return ""
    }

    private fun slashToday(): String =
        DateTimeFormatter.ofPattern("yyyy/MM/dd").format(taipeiToday())

    // --- 代號正規化（對照 Space normaliseConstituentCode／treasuryKey）---

    /** 與 Space 相同：美股 ISIN→CUSIP、去交易所後綴。 */
    fun normaliseConstituentCode(raw: String): String {
        var code = raw.trim().uppercase()
        if (Regex("^US[0-9A-Z]{9}\\d$").matches(code)) code = code.substring(2, 11)
        val spaced = Regex("^(\\S+)\\s+(UQ|UN|US|UA|KS|TT|JP|HK)$").find(code)
        if (spaced != null) code = spaced.groupValues[1]
        return code
    }

    /** 與 JS 的 String(Number) 相同寫法：5.0 寫成 "5"，4.75 寫成 "4.75"。 */
    private fun tsNum(n: Double): String {
        val s = n.toString()
        return if (s.endsWith(".0")) s.dropLast(2) else s
    }

    /** 美債以票息＋到期日為鍵（元大給 CUSIP、CMoney 給 Bloomberg id，靠名稱對上）。 */
    private fun treasuryKey(name: String): String? {
        val s = name.trim().uppercase()
        if (!s.contains("US TREASURY")) return null
        val a = Regex("(\\d+(?:\\.\\d+)?)\\s*%\\s*(\\d{1,2})/(\\d{1,2})/(\\d{4})").find(s)
        if (a != null) {
            val coupon = tsNum(a.groupValues[1].toDoubleOrNull() ?: return null)
            return "UST-$coupon-${a.groupValues[4]}-${a.groupValues[2].padStart(2, '0')}-" +
                a.groupValues[3].padStart(2, '0')
        }
        val b = Regex("(\\d+(?:\\.\\d+)?)\\s*-\\s*(\\d{4})/(\\d{1,2})/(\\d{1,2})").find(s)
        if (b != null) {
            val coupon = tsNum(b.groupValues[1].toDoubleOrNull() ?: return null)
            return "UST-$coupon-${b.groupValues[2]}-${b.groupValues[3].padStart(2, '0')}-" +
                b.groupValues[4].padStart(2, '0')
        }
        return null
    }

    private data class RawRow(val code: String, val name: String, val weight: Double?)

    private fun cleanRows(rows: List<RawRow>): List<EtfConstituentRow> {
        val byCode = linkedMapOf<String, EtfConstituentRow>()
        for (r in rows) {
            val code = treasuryKey(r.name) ?: normaliseConstituentCode(r.code)
            val w = r.weight
            if (code.isEmpty() || w == null || w <= 0) continue
            val cur = byCode[code]
            if (cur != null) {
                byCode[code] = cur.copy(
                    weight = cur.weight + w,
                    name = if (cur.name.isEmpty()) r.name.trim() else cur.name,
                )
            } else {
                byCode[code] = EtfConstituentRow(code, r.name.trim(), w)
            }
        }
        return byCode.values.sortedByDescending { it.weight }
    }

    /**
     * 合理性檢查：真正的成分股清單有若干列、權重合計接近整檔基金
     * （其餘為現金／期貨／保證金）。否則是抓錯頁或格式已變——逐檔
     * 明確失敗，不寫入。
     */
    private fun validateSnapshot(snap: EtfConstituentSnapshot): EtfConstituentSnapshot {
        val total = snap.rows.sumOf { it.weight }
        if (snap.rows.size < 5) {
            throw IllegalStateException("${snap.etfCode} 成分股列數過少（${snap.rows.size}）")
        }
        if (total < 70 || total > 105) {
            throw IllegalStateException(
                "${snap.etfCode} 成分股權重合計 ${String.format("%.1f", total)}%，不在合理範圍",
            )
        }
        if (snap.dataDate.isEmpty()) {
            throw IllegalStateException("${snap.etfCode} 來源未提供資料日期")
        }
        return snap
    }

    // --- HTML 表格解析（富邦／大華，與 Space parseHtmlHoldingsTable 相同形狀）---

    private fun stripTags(html: String): String = html
        .replace(Regex("<[^>]*>"), " ")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace(Regex("\\s+"), " ")
        .trim()

    /**
     * 股票代碼／名稱／股數／金額／權重(%) 五欄的表格；只讀期貨段落之前
     * 的列，期貨永不進入成分股清單。
     */
    private fun parseHtmlHoldingsTable(html: String): List<RawRow> {
        val headerAt = maxOf(html.indexOf("股票代碼"), html.indexOf("股票代號"))
        val fromHeader = if (headerAt > 0) html.substring(headerAt) else html
        val futuresAt = fromHeader.indexOf("期貨")
        val scope = if (futuresAt > 0) fromHeader.substring(0, futuresAt) else fromHeader
        val trRe = Regex("<tr[^>]*>([\\s\\S]*?)</tr>", RegexOption.IGNORE_CASE)
        val cellRe = Regex("<t[dh][^>]*>([\\s\\S]*?)</t[dh]>", RegexOption.IGNORE_CASE)
        val codeRe = Regex("^[0-9A-Z][0-9A-Z/.\\- ]{0,17}$", RegexOption.IGNORE_CASE)
        val rows = mutableListOf<RawRow>()
        for (m in trRe.findAll(scope)) {
            val cells = cellRe.findAll(m.groupValues[1]).map { stripTags(it.groupValues[1]) }.toList()
            if (cells.size < 5) continue
            val code = cells[0]
            val name = cells[1]
            val weightRaw = cells[4]
            if (!codeRe.matches(code)) continue
            if (code.contains("代碼") || code.contains("代號")) continue
            val weight = jnum(weightRaw) ?: continue
            rows.add(RawRow(code, name, weight))
        }
        return rows
    }

    // --- 各投信抓取（對照 Space etf-constituents.ts，端點形狀 2026-12-12 實測）---

    /** 元大投信 — etfapi bridge PCF/Daily（0050／0056／00646／00679B）。 */
    private fun fetchYuanta(etfCode: String): EtfConstituentSnapshot {
        val now = System.currentTimeMillis()
        val url =
            "https://etfapi.yuantaetfs.com/ectranslation/api/bridge" +
                "?APIType=ETFAPI&CompanyName=YUANTAFUNDS&PageName=/product/detail/$etfCode/weights" +
                "&DeviceId=null&FuncId=PCF/Daily&AppName=ETF&Device=3&Platform=ETF&ticker=$etfCode"
        val body = JSONObject(httpGet(url))
        val pcf = body.optJSONObject("PCF")
        val weights = body.optJSONObject("FundWeights")
        fun pick(key: String): List<RawRow> {
            val arr = weights?.optJSONArray(key) ?: return emptyList()
            return (0 until arr.length()).mapNotNull { i ->
                val row = arr.optJSONObject(i) ?: return@mapNotNull null
                RawRow(
                    code = jstr(row.opt("code")),
                    name = jstr(row.opt("name")).ifEmpty { jstr(row.opt("ename")) },
                    weight = jnum(row.opt("weights")),
                )
            }
        }
        return validateSnapshot(
            EtfConstituentSnapshot(
                etfCode = etfCode,
                issuer = "元大投信",
                source = "元大投信官網",
                dataDate = toIsoDate(jstr(pcf?.opt("trandate"))),
                rows = cleanRows(pick("StockWeights") + pick("BondWeights")),
                fetchedAt = now,
            ),
        )
    }

    /** 群益投信 — CFWeb api/etf/buyback（00919／00927／00937B）。 */
    private fun fetchCapital(etfCode: String): EtfConstituentSnapshot {
        val now = System.currentTimeMillis()
        val fundId = CAPITAL_FUND_IDS[etfCode] ?: throw IllegalStateException("$etfCode 無群益 fundId 對照")
        val body = JSONObject(
            httpPostJson(
                "https://www.capitalfund.com.tw/CFWeb/api/etf/buyback",
                JSONObject().put("fundId", fundId).toString(),
            ),
        )
        val data = body.optJSONObject("data")
        val pcf = data?.optJSONObject("pcf")
        fun rows(key: String, codeKey: String, nameKey: String): List<RawRow> {
            val arr = data?.optJSONArray(key) ?: return emptyList()
            return (0 until arr.length()).mapNotNull { i ->
                val row = arr.optJSONObject(i) ?: return@mapNotNull null
                RawRow(jstr(row.opt(codeKey)), jstr(row.opt(nameKey)), jnum(row.opt("weight")))
            }
        }
        return validateSnapshot(
            EtfConstituentSnapshot(
                etfCode = etfCode,
                issuer = "群益投信",
                source = "群益投信官網",
                // date2 是持股資料日期；date1 是次一營業日（PCF 籃子日期）。
                dataDate = toIsoDate(jstr(pcf?.opt("date2"))),
                rows = cleanRows(rows("stocks", "stocNo", "stocName") + rows("bonds", "bondNo", "bondName")),
                fetchedAt = now,
            ),
        )
    }

    /** 富邦投信 — websys Assets.aspx HTML（006208／00662）。 */
    private fun fetchFubon(etfCode: String): EtfConstituentSnapshot {
        val now = System.currentTimeMillis()
        val url =
            "https://websys.fsit.com.tw/FubonETF/Trade/Assets.aspx" +
                "?stkId=$etfCode&ddate=${slashToday()}&lan=TW"
        val html = httpGet(url)
        val dateMatch = Regex("資料日期[:：]?\\s*(\\d{4}/\\d{1,2}/\\d{1,2})").find(stripTags(html))
        return validateSnapshot(
            EtfConstituentSnapshot(
                etfCode = etfCode,
                issuer = "富邦投信",
                source = "富邦投信官網",
                dataDate = toIsoDate(dateMatch?.groupValues?.getOrNull(1).orEmpty()),
                rows = cleanRows(parseHtmlHoldingsTable(html)),
                fetchedAt = now,
            ),
        )
    }

    /** 中國信託投信 — token flow + ETFHoldingWeight（00891／009800）。 */
    private fun fetchCtbc(etfCode: String): EtfConstituentSnapshot {
        val now = System.currentTimeMillis()
        val base = "https://www.ctbcinvestments.com.tw/API"
        val tokenBody = JSONObject(
            httpPostJson(
                "$base/home/AuthToken?token=www.ctbcinvestments.com",
                JSONObject().put("token", "www.ctbcinvestments.com").toString(),
            ),
        )
        val tokenData = tokenBody.opt("Data")
        val token = when (tokenData) {
            is String -> tokenData
            is JSONObject -> jstr(tokenData.opt("token"))
            else -> jstr(tokenBody.opt("token"))
        }
        if (token.isEmpty()) throw IllegalStateException("中信投信 token 取得失敗")
        val fid = CTBC_FIDS[etfCode] ?: throw IllegalStateException("$etfCode 無中信 FID 對照")
        val body = JSONObject(
            httpPostJson(
                "$base/etf/ETFHoldingWeight?token=${URLEncoder.encode(token, "UTF-8")}",
                JSONObject().put("token", token).put("FID", fid).put("StartDate", slashToday()).toString(),
            ),
        )
        val data = body.optJSONObject("Data") ?: body.optJSONObject("data")
        val fundAssets = data?.optJSONArray("FundAssets")
        val first = fundAssets?.optJSONObject(0)
        val dataDate = toIsoDate(
            jstr(first?.opt("資料日期"))
                .ifEmpty { jstr(first?.opt("dataDate")) }
                .ifEmpty { jstr(first?.opt("DataDate")) },
        )
        val detail = data?.optJSONArray("FundAssetsDetail")
        val rows = mutableListOf<RawRow>()
        if (detail != null) {
            for (i in 0 until detail.length()) {
                val group = detail.optJSONObject(i) ?: continue
                val kind = jstr(group.opt("Code"))
                    .ifEmpty { jstr(group.opt("type")) }
                    .ifEmpty { jstr(group.opt("Type")) }
                    .ifEmpty { jstr(group.opt("kind")) }
                    .uppercase()
                // 只有 STOCK／BOND 群組計入；FUTURE／MARGIN／CASH 群組排除。
                if (kind.isNotEmpty() && kind != "STOCK" && kind != "BOND") continue
                val items = group.optJSONArray("Data") ?: group.optJSONArray("items")
                    ?: group.optJSONArray("Items") ?: group.optJSONArray("details") ?: continue
                for (j in 0 until items.length()) {
                    val row = items.optJSONObject(j) ?: continue
                    rows.add(
                        RawRow(
                            code = jstr(row.opt("code_")).ifEmpty { jstr(row.opt("code")) },
                            name = jstr(row.opt("name_")).ifEmpty { jstr(row.opt("name")) },
                            weight = jnum(row.opt("weights_")) ?: jnum(row.opt("weights"))
                                ?: jnum(row.opt("weight")),
                        ),
                    )
                }
            }
        }
        return validateSnapshot(
            EtfConstituentSnapshot(
                etfCode = etfCode,
                issuer = "中國信託投信",
                source = "中國信託投信官網",
                dataDate = dataDate,
                rows = cleanRows(rows),
                fetchedAt = now,
            ),
        )
    }

    /**
     * 國泰投信 — cwapi（00878／00687B；best-effort，Akamai 可能擋部分
     * 出口 IP，失敗時由 withCmoneyFallback 改抓 CMoney）。
     */
    private fun fetchCathay(etfCode: String): EtfConstituentSnapshot {
        val now = System.currentTimeMillis()
        val base = "https://cwapi.cathaysite.com.tw/api/ETF"
        val headers = mapOf(
            "Referer" to "https://www.cathaysite.com.tw/ETF/detail?stockCode=$etfCode",
            "Origin" to "https://www.cathaysite.com.tw",
            "Accept" to "application/json, text/plain, */*",
            "Accept-Language" to "zh-TW,zh;q=0.9",
        )
        // FundCode 是投信內部代號，先由股號解析（00878 實測時為 CN）。
        var fundCode = if (etfCode == "00878") "CN" else ""
        try {
            val list = JSONObject(httpGet("$base/GetRealTimeEstimateNavList", headers))
            val items = list.optJSONArray("result") ?: list.optJSONArray("data") ?: list.optJSONArray("Data")
            if (items != null) {
                for (i in 0 until items.length()) {
                    val row = items.optJSONObject(i) ?: continue
                    if (jstr(row.opt("stockCode")) == etfCode && jstr(row.opt("fundCode")).isNotEmpty()) {
                        fundCode = jstr(row.opt("fundCode"))
                        break
                    }
                }
            }
        } catch (_: Exception) {
            // 沿用已知代號；下方 detail 呼叫會揭露真正的失敗。
        }
        if (fundCode.isEmpty()) throw IllegalStateException("$etfCode 國泰 fundCode 無法解析")
        val assets = JSONObject(
            httpGet(
                "$base/GetETFAssets?FundCode=${URLEncoder.encode(fundCode, "UTF-8")}",
                headers,
            ),
        )
        val assetsResult = assets.optJSONObject("result") ?: assets.optJSONObject("data") ?: JSONObject()
        val searchDate = toIsoDate(jstr(assetsResult.opt("preDate"))).ifEmpty { taipeiToday().toString() }
        val isBond = etfCode.endsWith("B")
        val detail = JSONObject(
            httpGet(
                "$base/${if (isBond) "GetETFDetailBondList" else "GetETFDetailStockList"}" +
                    "?FundCode=${URLEncoder.encode(fundCode, "UTF-8")}&SearchDate=$searchDate",
                headers,
            ),
        )
        val items = detail.optJSONArray("result") ?: detail.optJSONArray("data") ?: detail.optJSONArray("Data")
        val rows = mutableListOf<RawRow>()
        if (items != null) {
            for (i in 0 until items.length()) {
                val row = items.optJSONObject(i) ?: continue
                if (isBond) {
                    rows.add(
                        RawRow(
                            code = jstr(row.opt("bondNo")),
                            name = jstr(row.opt("bondName")),
                            // 債券清單的 ntMkval 即權重 %。
                            weight = jnum(row.opt("ntMkval")) ?: jnum(row.opt("weights"))
                                ?: jnum(row.opt("weight")),
                        ),
                    )
                } else {
                    rows.add(
                        RawRow(
                            code = jstr(row.opt("stockCode")),
                            name = jstr(row.opt("stockName")),
                            weight = jnum(row.opt("weights")) ?: jnum(row.opt("weight")),
                        ),
                    )
                }
            }
        }
        return validateSnapshot(
            EtfConstituentSnapshot(
                etfCode = etfCode,
                issuer = "國泰投信",
                source = "國泰投信官網",
                dataDate = searchDate,
                rows = cleanRows(rows),
                fetchedAt = now,
            ),
        )
    }

    /**
     * 大華銀投信 — uobam PCF 頁（00918；best-effort，見 Space 註解）。
     * 只接受明確顯示此 ETF 表格的頁面。
     */
    private fun fetchUob(etfCode: String): EtfConstituentSnapshot {
        val now = System.currentTimeMillis()
        val candidates = listOf(
            "https://www.uobam.com.tw/fund/etf/pcf?code=$etfCode",
            "https://www.uobam.com.tw/fund/etf/pcf?fundCode=$etfCode",
            "https://www.uobam.com.tw/fund/etf/pcf?etfCode=$etfCode",
            "https://www.uobam.com.tw/fund/etf/pcf/$etfCode",
            "https://www.uobam.com.tw/fund/etf/pcf",
        )
        var lastError = ""
        for (url in candidates) {
            try {
                val html = httpGet(url, timeoutMs = 12000)
                val text = stripTags(html)
                if (!text.contains(etfCode)) {
                    lastError = "頁面未顯示此 ETF"
                    continue
                }
                val dateMatch = Regex("資料日期[:：]?\\s*(\\d{4}[/-]\\d{1,2}[/-]\\d{1,2})").find(text)
                return validateSnapshot(
                    EtfConstituentSnapshot(
                        etfCode = etfCode,
                        issuer = "大華銀投信",
                        source = "大華銀投信官網",
                        dataDate = toIsoDate(dateMatch?.groupValues?.getOrNull(1).orEmpty()),
                        rows = cleanRows(parseHtmlHoldingsTable(html)),
                        fetchedAt = now,
                    ),
                )
            } catch (e: Exception) {
                val raw = e.message ?: ""
                lastError = if (Regex("ECONNRESET|ECONNREFUSED|ETIMEDOUT|fetch failed", RegexOption.IGNORE_CASE)
                        .containsMatchIn(raw)
                ) {
                    "官網連線中斷"
                } else {
                    raw.take(80)
                }
            }
        }
        throw IllegalStateException("大華銀投信官網無法取得 $etfCode 成分股（$lastError）")
    }

    /**
     * CMoney ETF 持股明細 — 僅 00878／00687B／00918 的備援（官網抓不到時）。
     * 持股明細頁內嵌訪客權杖，再以 dtno JsonCsv 取 日期／標的代號／
     * 標的名稱／權重(%) 欄位。現金、保證金、應付款列無權重；台股期貨列排除。
     */
    private fun fetchCmoney(etfCode: String): EtfConstituentSnapshot {
        val now = System.currentTimeMillis()
        val pageUrl = "https://www.cmoney.tw/etf/tw/$etfCode/fundholding"
        val html = httpGet(pageUrl)
        val token = Regex("tokens:\\{at:\"([^\"]+)\"").find(html)?.groupValues?.getOrNull(1)
            ?: throw IllegalStateException("CMoney 持股明細頁未提供訪客權杖")
        val body = JSONObject(
            httpPostJson(
                "https://dtno.cmoney.tw/app/v2/dtno/JsonCsv",
                JSONObject()
                    .put("Dtno", 59449513)
                    .put(
                        "Params",
                        "AssignID=$etfCode;MTPeriod=0;DTMode=0;DTRange=1;DTOrder=1;MajorTable=M722;",
                    )
                    .put("FilterNo", "0")
                    .toString(),
                mapOf("Authorization" to "Bearer $token", "Referer" to pageUrl),
            ),
        )
        val columnsObj = body.optJSONObject("columns")
            ?: throw IllegalStateException("CMoney 持股明細欄位格式已變更")
        val columns = columnsObj.keys().asSequence().toList()
        val dateAt = columns.indexOf("日期")
        val codeAt = columns.indexOf("標的代號")
        val nameAt = columns.indexOf("標的名稱")
        val weightAt = columns.indexOf("權重(%)")
        if (dateAt < 0 || codeAt < 0 || nameAt < 0 || weightAt < 0) {
            throw IllegalStateException("CMoney 持股明細欄位格式已變更")
        }
        val rows = mutableListOf<RawRow>()
        var dataDate = ""
        val rawRows = body.optJSONArray("rows") ?: JSONArray()
        for (i in 0 until rawRows.length()) {
            val cells = rawRows.optJSONArray(i) ?: continue
            val code = jstr(cells.opt(codeAt))
            val name = jstr(cells.opt(nameAt))
            val weight = jnum(cells.opt(weightAt))
            val rowDate = toIsoDate(jstr(cells.opt(dateAt)))
            if (rowDate > dataDate) dataDate = rowDate
            if (weight == null) continue
            if (name.contains("期貨") || Regex("^\\d{6}TX$").matches(code)) continue
            if (Regex("^(C_|M_|PFUR_|B_)").containsMatchIn(code)) continue
            rows.add(RawRow(code, name, weight))
        }
        val issuer = ETF_ISSUERS.firstOrNull { it.first == etfCode }?.second.orEmpty()
        return validateSnapshot(
            EtfConstituentSnapshot(
                etfCode = etfCode,
                issuer = issuer,
                source = "CMoney 持股明細",
                dataDate = dataDate,
                rows = cleanRows(rows),
                fetchedAt = now,
            ),
        )
    }

    /** 官網優先；官網失敗時改抓 CMoney（僅 00878／00687B／00918）。 */
    private fun withCmoneyFallback(
        official: (String) -> EtfConstituentSnapshot,
    ): (String) -> EtfConstituentSnapshot = { etfCode ->
        try {
            official(etfCode)
        } catch (officialError: Exception) {
            try {
                fetchCmoney(etfCode)
            } catch (fallbackError: Exception) {
                val officialMsg = officialError.message ?: "連線失敗"
                val fallbackMsg = fallbackError.message ?: "連線失敗"
                throw IllegalStateException(
                    "$etfCode 官網與 CMoney 持股明細皆無法取得" +
                        "（官網：${officialMsg.take(60)}；CMoney：${fallbackMsg.take(60)}）",
                )
            }
        }
    }

    private val FETCHERS: Map<String, (String) -> EtfConstituentSnapshot> = mapOf(
        "0050" to ::fetchYuanta,
        "0056" to ::fetchYuanta,
        "00646" to ::fetchYuanta,
        "00679B" to ::fetchYuanta,
        "006208" to ::fetchFubon,
        "00662" to ::fetchFubon,
        "00878" to withCmoneyFallback(::fetchCathay),
        "00687B" to withCmoneyFallback(::fetchCathay),
        "00919" to ::fetchCapital,
        "00927" to ::fetchCapital,
        "00937B" to ::fetchCapital,
        "00918" to withCmoneyFallback(::fetchUob),
        "00891" to ::fetchCtbc,
        "009800" to ::fetchCtbc,
    )
}
