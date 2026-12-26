package app.globalmarketlab.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale

/**
 * 持股健檢卡（a74，第 17 項，對照 Space holdings-health.tsx）。
 *
 * 三塊事實，兩帳戶合併、與持股總覽同一口徑（最新報價×股數，同代號
 * 兩帳戶相加）：集中度、六類類別分布、ETF 兩兩重疊與有效單一成分股
 * 曝險前十。只呈現事實與提醒，不給買賣建議。
 * ETF 成分股讀庫存快照（etf_constituents）；開頁不抓投信網站，
 * 每月 2 日由 SimCheckpointJob 排程更新，卡上另有「更新成分股」按鈕。
 * 放在持股頁「分析」組、持股分析卡之後。
 */

// --- 類別（使用者指定分組，與 Space CATEGORIES 相同）-----------------------

private val HEALTH_CATEGORIES: List<Pair<String, List<String>>> = listOf(
    "台灣50" to listOf("0050", "006208"),
    "高股息" to listOf("0056", "00878", "00919", "00918"),
    "半導體" to listOf("00891", "00927"),
    "美股" to listOf("00646", "00662", "009800"),
    "美債" to listOf("00679B", "00687B", "00937B"),
    "個股" to listOf("1101", "2884"),
)

private val SAME_INDEX_PAIRS: List<Triple<String, String, String>> = listOf(
    Triple("0050", "006208", "FTSE 台灣50 指數"),
    Triple("00662", "009800", "NASDAQ-100 指數"),
)

// --- 純計算 -----------------------------------------------------------------

data class HealthRow(
    val code: String,
    val name: String,
    val mv: Double,
    val quoteDate: String,
    val share: Double, // 佔合併總市值 %
)

private data class PricedRow(val code: String, val name: String, val mv: Double, val quoteDate: String)

/** 依代號合併兩帳戶市值（缺報價者不計入總數，回傳缺報價檔數）。 */
fun healthRows(positions: List<Holding>, store: MarketStore): Pair<List<HealthRow>, Int> {
    val byCode = linkedMapOf<String, MutableList<Holding>>()
    for (h in positions) byCode.getOrPut(h.code) { mutableListOf() }.add(h)
    val priced = mutableListOf<PricedRow>()
    var missing = 0
    val session = byCode.keys.mapNotNull { store.quote(it)?.date }.maxOrNull()
    for ((code, hs) in byCode) {
        val quote = store.quote(code)
        if (quote == null || quote.date != session) {
            missing++
            continue
        }
        priced.add(PricedRow(code, hs.first().name, hs.sumOf { it.shares * quote.close }, quote.date.toString()))
    }
    val total = priced.sumOf { it.mv }
    val sorted = priced
        .map { HealthRow(it.code, it.name, it.mv, it.quoteDate, if (total > 0) it.mv / total * 100 else 0.0) }
        .sortedByDescending { it.mv }
    return sorted to missing
}

data class HealthCategory(
    val label: String,
    val members: List<Pair<String, Double>>,
    val share: Double,
    val mv: Double,
)

/** 六類分布；分類表外的持股歸「其他類」，佔比合計仍為 100%。 */
fun healthCategories(rows: List<HealthRow>): List<HealthCategory> {
    val shareByCode = rows.associate { it.code to it.share }
    val mvByCode = rows.associate { it.code to it.mv }
    val claimed = mutableSetOf<String>()
    val cats = HEALTH_CATEGORIES.mapNotNull { (label, codes) ->
        val members = codes.filter { it in shareByCode }.map { it to (shareByCode[it] ?: 0.0) }
        if (members.isEmpty()) return@mapNotNull null
        claimed += members.map { it.first }
        HealthCategory(
            label = label,
            members = members,
            share = members.sumOf { it.second },
            mv = members.sumOf { mvByCode[it.first] ?: 0.0 },
        )
    }.toMutableList()
    val rest = rows.filter { it.code !in claimed }
    if (rest.isNotEmpty()) {
        cats.add(
            HealthCategory(
                label = "其他類",
                members = rest.map { it.code to it.share },
                share = rest.sumOf { it.share },
                mv = rest.sumOf { it.mv },
            ),
        )
    }
    return cats.sortedByDescending { it.share }
}

data class OverlapPair(
    val a: String,
    val b: String,
    val overlap: Double, // 共同成分股權重取小者加總（%）
    val common: Int,
    val sameIndex: String?,
)

/** 兩兩重疊（重疊度高→低）。 */
fun overlapPairs(withData: List<EtfConstituentSnapshot>): List<OverlapPair> {
    val pairs = mutableListOf<OverlapPair>()
    for (i in withData.indices) {
        for (j in i + 1 until withData.size) {
            val ea = withData[i]
            val eb = withData[j]
            val wb = eb.rows.associate { it.code to it.weight }
            var overlap = 0.0
            var common = 0
            for (c in ea.rows) {
                val other = wb[c.code]
                if (other != null) {
                    overlap += minOf(c.weight, other)
                    common++
                }
            }
            val same = SAME_INDEX_PAIRS.firstOrNull {
                (it.first == ea.etfCode && it.second == eb.etfCode) ||
                    (it.first == eb.etfCode && it.second == ea.etfCode)
            }
            pairs.add(OverlapPair(ea.etfCode, eb.etfCode, overlap, common, same?.third))
        }
    }
    return pairs.sortedByDescending { it.overlap }
}

data class EffectiveRow(
    val code: String,
    val name: String,
    val effShare: Double, // 有效佔比（%）
    val via: List<String>,
)

private class EffAcc(
    val code: String,
    val names: MutableList<String>,
    var effShare: Double,
    val via: MutableList<String>,
)

/**
 * 有效單一成分股曝險（有效佔比高→低）：
 * 各 ETF 佔比×該 ETF 內成分股權重的加總；個股以直接持有計入。
 * 14 檔清單內的 ETF（即使快照待更新）不以直接持有計入；
 * 清單外的 ETF 視為一般持股、以直接持有計入（與 Space 相同）。
 */
fun effectiveExposure(
    withData: List<EtfConstituentSnapshot>,
    sorted: List<HealthRow>,
    shareByCode: Map<String, Double>,
): List<EffectiveRow> {
    val acc = linkedMapOf<String, EffAcc>()
    fun add(code: String, name: String, eff: Double, via: String) {
        val cur = acc.getOrPut(code) { EffAcc(code, mutableListOf(), 0.0, mutableListOf()) }
        cur.effShare += eff
        if (name.isNotEmpty() && name !in cur.names) cur.names.add(name)
        if (via !in cur.via) cur.via.add(via)
    }
    for (e in withData) {
        val etfShare = shareByCode[e.etfCode] ?: 0.0
        for (c in e.rows) add(c.code, c.name, etfShare * c.weight / 100, e.etfCode)
    }
    for (r in sorted) {
        if (r.code !in EtfConstituents.ETF_CODES) add(r.code, r.name, r.share, "直接持有")
    }
    fun pickName(names: List<String>, code: String): String {
        val cjk = names
            .filter { n -> n.any { ch -> ch in '\u4e00'..'\u9fff' } }
            .sortedBy { it.length }
        return cjk.firstOrNull() ?: names.firstOrNull() ?: code
    }
    return acc.values
        .map { EffectiveRow(it.code, pickName(it.names, it.code), it.effShare, it.via.toList()) }
        .sortedByDescending { it.effShare }
}

private fun pct1(v: Double): String = String.format(Locale.TAIWAN, "%.1f%%", v)

private fun dateLabel(iso: String): String = if (iso.isEmpty()) "—" else iso.replace("-", "/")

// --- UI ---------------------------------------------------------------------

@Composable
fun HoldingsHealthSection(activity: MainActivity, positions: List<Holding>) {
    val store = activity.store
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    var showOthers by remember { mutableStateOf(false) }
    var constTick by remember { mutableStateOf(0) }
    var refreshMsg by remember { mutableStateOf<String?>(null) }

    val (sorted, missingCount) = healthRows(positions, store)
    // 快照只在手動更新後重讀（開頁不抓投信網站）。
    val snapshots = remember(constTick) {
        EtfConstituents.ETF_ISSUERS.mapNotNull { (code, _) -> store.latestConstituents(code) }
    }
    val metaByCode = remember(constTick) {
        store.constituentMetaAll().associateBy { it.etfCode }
    }

    if (missingCount > 0) {
        AppCard("持股健檢") { EmptyHint("有 ${missingCount} 檔缺同日行情，暫不計算組合占比。") }
        return
    }
    if (sorted.isEmpty()) {
        AppCard("持股健檢") {
            Text(
                "目前沒有可計算的持股市值，報價取得後會自動顯示。",
                fontSize = 14.sp,
                color = muted,
            )
        }
        return
    }

    val total = sorted.sumOf { it.mv }
    val shareByCode = sorted.associate { it.code to it.share }
    val priceDate = sorted.map { it.quoteDate }.filter { it.isNotEmpty() }.maxOrNull().orEmpty()
    val priceDates = sorted.map { it.quoteDate }.filter { it.isNotEmpty() }.distinct().sorted()
    val top5 = sorted.take(5)
    val top5Share = top5.sumOf { it.share }
    val over10 = sorted.filter { it.share > 10 }
    val mainRows = sorted.filter { it.share >= 1 }
    val otherRows = sorted.filter { it.share < 1 }
    val otherShare = otherRows.sumOf { it.share }
    val otherMv = otherRows.sumOf { it.mv }
    val categories = healthCategories(sorted)
    val maxCatShare = categories.maxOfOrNull { it.share } ?: 1.0
    val highDiv = categories.find { it.label == "高股息" }

    val heldEtfCodes = sorted.map { it.code }.filter { it in EtfConstituents.ETF_CODES }
    val withData = snapshots.filter { it.etfCode in heldEtfCodes }
    val missingEtfs = heldEtfCodes.filter { code -> withData.none { it.etfCode == code } }
    val coveredShare = withData.sumOf { shareByCode[it.etfCode] ?: 0.0 }
    val constDates = withData.map { it.dataDate }.distinct().sorted()
    val pairs = overlapPairs(withData)
    val pinnedPairs = pairs.filter { it.sameIndex != null }
    val shownPairs = pinnedPairs + pairs.filter { it.sameIndex == null && it.overlap >= 5 }.take(6)
    val effective = effectiveExposure(withData, sorted, shareByCode)
    val industries = remember(constTick) { store.latestIndustries() }
    val previous = remember(withData) {
        withData.associate { it.etfCode to store.latestConstituents(it.etfCode, it.dataDate) }
    }
    AppCard("產業曝險與成分變化") {
        EmptyHint("依本機月營收產業分類與最新 ETF 權重估算，未涵蓋部分不重新分攤。")
        val exposure = effective.groupBy { industries[it.code] ?: "未分類" }
            .mapValues { (_, rows) -> rows.sumOf { it.effShare } }
        exposure.entries.sortedByDescending { it.value }.forEach { KvRow(it.key, pct1(it.value)) }
        KvRow("已涵蓋", pct1(exposure.values.sum()))
        for (current in withData) {
            val prior = previous[current.etfCode]
            if (prior == null) {
                EmptyHint(current.etfCode + " 尚無前期快照")
                continue
            }
            Text(current.etfCode + "・" + prior.dataDate + " → " + current.dataDate)
            val old = prior.rows.associate { it.code to it.weight }
            val latest = current.rows.associate { it.code to it.weight }
            (old.keys + latest.keys).map { it to ((latest[it] ?: 0.0) - (old[it] ?: 0.0)) }
                .sortedByDescending { kotlin.math.abs(it.second) }.take(5).forEach { (code, delta) ->
                    KvRow(code, String.format(Locale.TAIWAN, "%+.2f 個百分點", delta))
                }
        }
    }
    val topEffective = effective.take(10)
    val tsmc = effective.find { it.code == "2330" }

    val perAccountMv = activity.accounts.map { account ->
        positions.filter { it.account == account }.sumOf { h ->
            store.quote(h.code)?.let { h.shares * it.close } ?: 0.0
        }
    }
    fun fmtInt(v: Double) = activity.fmt(Math.round(v))

    AppCard("持股健檢") {
        Text(
            "兩帳戶合併計算，市值與持股總覽同一口徑（最新報價×股數，同代號兩帳戶相加）。" +
                "集中度與類別分布即時計算；ETF 成分股讀庫存的持股明細（各投信官網公布為主；" +
                "00878、00687B、00918 官網無法取得時以 CMoney 持股明細補齊，逐檔標示來源），" +
                "每月排程更新一次，也可按「更新成分股」手動抓取。重疊度＝兩檔 ETF 共同成分股權重取小者加總；" +
                "有效曝險＝各 ETF 佔比×該 ETF 內成分股權重的加總，個股以直接持有計入。本卡只呈現事實與提醒。",
            fontSize = 13.sp,
            color = muted,
        )
        Spacer(Modifier.height(8.dp))
        Text(
            "兩帳戶合併・總市值 NT$ ${fmtInt(total)}" +
                "（${activity.accounts.zip(perAccountMv).joinToString("＋") { (a, mv) -> "$a ${fmtInt(mv)}" }}）" +
                "・價格日期 ${dateLabel(priceDate)}" +
                (if (priceDates.size > 1) "（部分標的為 ${dateLabel(priceDates.first())} 報價）" else "") +
                (if (missingCount > 0) "・${missingCount} 檔缺報價未計入" else ""),
            fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onSurface,
        )

        // 事實提醒
        Spacer(Modifier.height(8.dp))
        Box(
            Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(8.dp))
                .padding(10.dp),
        ) {
            Column {
                Text(
                    "前五大合計 ${pct1(top5Share)}（${top5.joinToString("、") { "${it.code} ${pct1(it.share)}" }}）",
                    fontSize = 14.sp,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                if (over10.isNotEmpty()) {
                    Text(
                        "單一標的超過 10%：${over10.joinToString("、") { "${it.code} ${pct1(it.share)}" }}",
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
                if (highDiv != null) {
                    Text(
                        "高股息 ${highDiv.members.size} 檔合計 ${pct1(highDiv.share)}" +
                            "（${highDiv.members.joinToString("、") { it.first }}）",
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
                if (tsmc != null) {
                    Text(
                        "台積電有效曝險 ${pct1(tsmc.effShare)}" +
                            "（約 NT$ ${fmtInt(total * tsmc.effShare / 100)}，經 ${tsmc.via.joinToString("、")}）",
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
        }

        // 第一塊：集中度
        Spacer(Modifier.height(12.dp))
        Text(
            "集中度",
            fontSize = 16.sp,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Spacer(Modifier.height(4.dp))
        Row(Modifier.fillMaxWidth()) {
            Text("標的", fontSize = 13.sp, color = muted, modifier = Modifier.weight(1f))
            Text("市值（NT$）", fontSize = 13.sp, color = muted, modifier = Modifier.width(108.dp))
            Text("佔比", fontSize = 13.sp, color = muted, modifier = Modifier.width(52.dp))
        }
        mainRows.forEach { r ->
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Row(
                Modifier
                    .fillMaxWidth()
                    .clickable { if (!activity.busy) activity.openFocus(WatchSymbol(r.code, r.name)) }
                    .padding(0.dp, 8.dp, 0.dp, 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        "${r.code}  ${r.name}" + if (r.share > 10) "  超過 10%" else "",
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
                Text(
                    fmtInt(r.mv),
                    fontSize = 14.sp,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.width(108.dp),
                )
                Text(
                    pct1(r.share),
                    fontSize = 14.sp,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.width(52.dp),
                )
            }
        }
        if (otherRows.isNotEmpty()) {
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Row(
                Modifier
                    .fillMaxWidth()
                    .clickable { showOthers = !showOthers }
                    .padding(0.dp, 8.dp, 0.dp, 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "其他（${otherRows.size} 檔，單檔低於 1%） ${if (showOthers) "收合" else "展開"}",
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    fmtInt(otherMv),
                    fontSize = 14.sp,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.width(108.dp),
                )
                Text(
                    pct1(otherShare),
                    fontSize = 14.sp,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.width(52.dp),
                )
            }
            if (showOthers) {
                otherRows.forEach { r ->
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clickable { if (!activity.busy) activity.openFocus(WatchSymbol(r.code, r.name)) }
                            .padding(12.dp, 8.dp, 0.dp, 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            "${r.code}  ${r.name}",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            fmtInt(r.mv),
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.width(108.dp),
                        )
                        Text(
                            pct1(r.share),
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.width(52.dp),
                        )
                    }
                }
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Row(
            Modifier
                .fillMaxWidth()
                .padding(0.dp, 8.dp, 0.dp, 0.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                "前五大合計（${top5.joinToString("、") { it.code }}）",
                fontSize = 14.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
            )
            Text(
                fmtInt(top5.sumOf { it.mv }),
                fontSize = 14.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.width(108.dp),
            )
            Text(
                pct1(top5Share),
                fontSize = 14.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.width(52.dp),
            )
        }
        Text(
            "價格日期 ${dateLabel(priceDate)}，佔比以合併總市值計。",
            fontSize = 12.sp,
            color = muted,
        )

        // 第二塊：類別分布
        Spacer(Modifier.height(12.dp))
        Text(
            "類別分布",
            fontSize = 16.sp,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Spacer(Modifier.height(4.dp))
        categories.forEach { c ->
            Column(Modifier.fillMaxWidth().padding(0.dp, 6.dp, 0.dp, 6.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        c.label,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.width(64.dp),
                    )
                    Text(
                        c.members.joinToString("・") { "${it.first} ${pct1(it.second)}" },
                        fontSize = 12.sp,
                        color = muted,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        "${pct1(c.share)}  NT$ ${fmtInt(c.mv)}",
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
                Spacer(Modifier.height(4.dp))
                Box(
                    Modifier
                        .fillMaxWidth()
                        .height(8.dp)
                        .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(4.dp)),
                ) {
                    Box(
                        Modifier
                            .fillMaxWidth(maxOf(c.share / maxCatShare, 0.015).toFloat())
                            .height(8.dp)
                            .background(MaterialTheme.colorScheme.primary, RoundedCornerShape(4.dp)),
                    )
                }
            }
        }
        Text(
            "依追蹤指數／資產分類，價格日期 ${dateLabel(priceDate)}；橫條以最大類別為滿格。",
            fontSize = 12.sp,
            color = muted,
        )

        // 第三塊：ETF 重疊與有效曝險
        Spacer(Modifier.height(12.dp))
        Text(
            "ETF 重疊與有效曝險",
            fontSize = 16.sp,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Spacer(Modifier.height(6.dp))
        OutlineButton(
            "更新成分股",
            onClick = {
                if (!activity.busy) {
                    refreshMsg = null
                    activity.runTask(
                        "正在更新 ETF 成分股…",
                        { result: ConstituentRefreshResult ->
                            refreshMsg = result.message()
                            constTick++
                        },
                        { EtfConstituents.refreshAll(store) },
                    )
                }
            },
            modifier = Modifier.fillMaxWidth(),
        )
        refreshMsg?.let {
            Spacer(Modifier.height(4.dp))
            Text(it, fontSize = 13.sp, color = muted)
        }
        if (withData.isEmpty()) {
            Spacer(Modifier.height(4.dp))
            Text(
                "成分股資料尚未建立，按「更新成分股」抓取後顯示。",
                fontSize = 14.sp,
                color = muted,
            )
        } else {
            Spacer(Modifier.height(4.dp))
            Text(
                "成分股涵蓋 ${withData.size} 檔 ETF（佔總市值 ${pct1(coveredShare)}），資料日期 " +
                    if (constDates.size > 1) {
                        "${dateLabel(constDates.first())}–${dateLabel(constDates.last())}"
                    } else {
                        dateLabel(constDates.firstOrNull().orEmpty())
                    } +
                    if (missingEtfs.isNotEmpty()) {
                        "；${missingEtfs.joinToString("、")} 成分股待更新，未計入重疊與有效曝險"
                    } else {
                        ""
                    } + "。",
                fontSize = 13.sp,
                color = muted,
            )
            Spacer(Modifier.height(8.dp))
            Text(
                "兩兩重疊（共同成分股權重取小加總）",
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
            )
            if (shownPairs.isEmpty()) {
                Text(
                    "目前涵蓋的 ETF 之間重疊低於 5%。",
                    fontSize = 14.sp,
                    color = muted,
                )
            } else {
                shownPairs.forEach { p ->
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .padding(0.dp, 8.dp, 0.dp, 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(
                                "${p.a} × ${p.b}" +
                                    (p.sameIndex?.let { "  同追蹤 $it" } ?: ""),
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            Text(
                                "共同 ${p.common} 檔",
                                fontSize = 12.sp,
                                color = muted,
                            )
                        }
                        Text(
                            "重疊 ${pct1(p.overlap)}",
                            fontSize = 14.sp,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
            Text(
                "有效單一成分股曝險（前十大）",
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Spacer(Modifier.height(4.dp))
            Row(Modifier.fillMaxWidth()) {
                Text("成分股", fontSize = 13.sp, color = muted, modifier = Modifier.weight(1f))
                Text("有效金額（NT$）", fontSize = 13.sp, color = muted, modifier = Modifier.width(108.dp))
                Text("有效佔比", fontSize = 13.sp, color = muted, modifier = Modifier.width(52.dp))
            }
            topEffective.forEach { x ->
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(0.dp, 8.dp, 0.dp, 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(
                            "${x.code}  ${x.name}",
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            "經 ${x.via.joinToString("、")}",
                            fontSize = 12.sp,
                            color = muted,
                        )
                    }
                    Text(
                        fmtInt(total * x.effShare / 100),
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.width(108.dp),
                    )
                    Text(
                        pct1(x.effShare),
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.width(52.dp),
                    )
                }
            }
            Text(
                "有效佔比＝各 ETF 佔比×該 ETF 內成分股權重加總，個股以直接持有計入；" +
                    "ETF 內現金、期貨與未涵蓋 ETF 不在此列，合計小於 100%。",
                fontSize = 12.sp,
                color = muted,
            )
        }

        // 成分股資料新鮮度
        if (heldEtfCodes.isNotEmpty()) {
            Spacer(Modifier.height(12.dp))
            Text(
                "成分股資料日期",
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
            )
            heldEtfCodes.forEach { code ->
                val meta = metaByCode[code]
                val name = sorted.find { it.code == code }?.name.orEmpty()
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(0.dp, 8.dp, 0.dp, 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        "$code  $name",
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        if (meta != null) {
                            val src = meta.source.ifEmpty { "${meta.issuer}官網" }
                            "$src・${dateLabel(meta.dataDate)}・${meta.count} 檔成分"
                        } else {
                            "待更新"
                        },
                        fontSize = 12.sp,
                        color = muted,
                    )
                }
            }
            Text(
                "來源：各投信官網公布的持股明細為主；官網無法取得時以 CMoney 持股明細補齊，逐檔標示於上。每月排程更新一次。",
                fontSize = 12.sp,
                color = muted,
            )
        }
    }
}
