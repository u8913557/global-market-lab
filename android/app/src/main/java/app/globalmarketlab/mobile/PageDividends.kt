package app.globalmarketlab.mobile

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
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
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.LocalDate
import java.util.Locale
import org.json.JSONObject

/**
 * 股息頁（Compose 重寫，對照 MainActivity.dividends()／
 * dividendSummaryCard()／addDividend() 與 DividendSummary.kt）。
 *
 * 舊版內容完整重現：股息合計（已入帳實收／已入帳分配金額合計／待入帳）、年度彙總、
 * 依股票彙總、股息紀錄明細、新增股息對話框、刪除股息（二次確認）、
 * 「返回持股」導覽。
 *
 * 與舊版唯一的結構差異：明細改為可收合的「股息紀錄明細」卡片
 * （收合只收明細，合計／年度／依股票彙總永遠顯示）；舊版明細是
 * 每筆一張卡片、沒有收合控制。
 *
 * 明細內每筆紀錄對照 Space dividends.tsx 手機版（.mkt-cards）堆疊卡片：
 * 第一行代號＋名稱、右邊粗體實收金額與明細按鈕；第二行帳戶・每單位
 * 金額 × 單位數；第三行除息日・發放日，未到期標「待入帳」；點明細在
 * 卡片下方展開與 Space 相同的完整明細（帳戶、民國日期、扣項算式、
 * 所得類別明細、單位數差異提醒、備註／來源、刪除）；清單底部另有
 * 已入帳合計列。明細內容抽在 DividendDetail，卡片共用同一份。
 */
@Composable
fun DividendsPage(activity: MainActivity) {
    val rows = activity.store.dividends()
    val holdings = activity.store.holdings()
    val busy = activity.busy
    var showAddDialog by remember { mutableStateOf(false) }
    var detailsExpanded by remember { mutableStateOf(true) }
    var expandedKey by remember { mutableStateOf<String?>(null) }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(activity.appState.scrollState)
            .padding(16.dp, 12.dp, 16.dp, 24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        SectionTitle("股息入帳紀錄")
        PrimaryButton(
            "返回持股",
            onClick = { activity.open(Page.HOLDINGS) },
            modifier = Modifier.fillMaxWidth(),
            enabled = !busy,
        )
        PrimaryButton(
            "新增股息",
            onClick = { showAddDialog = true },
            modifier = Modifier.fillMaxWidth(),
            enabled = !busy,
        )
        if (rows.isNotEmpty()) {
            DividendSummaryCard(activity, rows)
            val years = DividendSummary.byYear(rows)
            if (years.isNotEmpty()) {
                AppCard("年度彙總") {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        years.forEach { year ->
                            Text(
                                "${year.year} 年 · 實收 ${activity.fmt(year.paidNet)}（${year.paidCount} 筆）" +
                                    (if (year.pendingCount > 0) " · 待入帳 ${activity.fmt(year.pendingNet)}（${year.pendingCount} 筆）" else ""),
                                fontSize = 15.sp,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }
                }
            }
            val symbols = DividendSummary.bySymbol(rows)
            if (symbols.isNotEmpty()) {
                AppCard("依股票彙總") {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        symbols.forEach { symbol ->
                            Text(
                                "${symbol.symbol} ${symbol.name} · 累計實收 ${activity.fmt(symbol.paidNet)}（${symbol.paidCount} 筆）",
                                fontSize = 15.sp,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }
                }
            }
            AppCard(
                title = "股息紀錄明細",
                actions = {
                    TextBtn(
                        if (detailsExpanded) "收合" else "展開",
                        onClick = { detailsExpanded = !detailsExpanded },
                    )
                },
            ) {
                if (detailsExpanded) {
                    val totals = DividendSummary.summarize(rows)
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        rows.forEachIndexed { index, row ->
                            if (index > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                            val key = dividendKey(row)
                            DividendRecordCard(
                                activity = activity,
                                row = row,
                                holdings = holdings,
                                expanded = expandedKey == key,
                                onToggle = { expandedKey = if (expandedKey == key) null else key },
                            )
                        }
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        Row(
                            Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                "已入帳合計（${totals.paidCount} 筆）",
                                fontSize = 15.sp,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            Text(
                                activity.fmt(totals.paidNet),
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }
                } else {
                    Text(
                        "已收合 ${rows.size} 筆紀錄",
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        if (rows.isEmpty()) {
            AppCard("尚無股息紀錄") {
                EmptyHint("可手動新增，或從伺服器同步。")
            }
        }
    }

    if (showAddDialog) {
        AddDividendDialog(
            activity = activity,
            onDismiss = { showAddDialog = false },
        )
    }
}

/** 股息合計卡（舊版 dividendSummaryCard() 的等價物）。 */
@Composable
private fun DividendSummaryCard(activity: MainActivity, rows: List<JSONObject>) {
    val totals = DividendSummary.summarize(rows)
    AppCard("股息合計") {
        MetricRow(
            left = {
                MetricCard("已入帳實收", activity.fmt(totals.paidNet), "${totals.paidCount} 筆")
            },
            right = {
                MetricCard("待入帳", activity.fmt(totals.pendingNet), "${totals.pendingCount} 筆")
            },
        )
        Spacer(Modifier.height(8.dp))
        MetricCard(
            "已入帳分配金額合計",
            activity.fmt(totals.paidGross),
            "全部帳戶合併",
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** 展開狀態用的穩定鍵：本地新增列有 key，同步列以伺服器 id 為 key。 */
private fun dividendKey(row: JSONObject): String =
    row.optString("key").ifBlank { row.optString("id") }
        .ifBlank { "${row.optString("symbol")}|${row.optString("payDate")}|${row.optDouble("units")}" }

/** 民國115年11月17日 — 通知書自己的紀年寫法（對照 Space dividends.tsx fmtRocDate）。 */
private fun fmtRocDate(date: String): String {
    val parts = date.split("-").mapNotNull { it.toIntOrNull() }
    if (parts.size != 3) return date
    return "民國${parts[0] - 1911}年${parts[1]}月${parts[2]}日"
}

/**
 * 單筆股息紀錄卡片（對照 Space DividendRecordsCard 手機版 .mkt-card）。
 * 第一行代號＋名稱、右邊粗體實收金額與明細按鈕；第二行帳戶・每單位
 * 金額 × 單位數；第三行除息日・發放日，未到期標「待入帳」；點明細在
 * 卡片下方展開 DividendDetail。
 */
@Composable
private fun DividendRecordCard(
    activity: MainActivity,
    row: JSONObject,
    holdings: List<Holding>,
    expanded: Boolean,
    onToggle: () -> Unit,
) {
    val payDate = runCatching { LocalDate.parse(row.optString("payDate")) }.getOrNull()
    val pending = !row.optBoolean("confirmed", true) || payDate == null || payDate > taipeiToday()
    val account = row.optString("account")
    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                row.optString("symbol") + "  " + row.optString("name"),
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
            )
            Text(
                activity.fmt(row.optDouble("netAmount")),
                fontSize = 16.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
            )
            TextBtn(if (expanded) "收合" else "明細", onClick = onToggle)
        }
        Text(
            (if (account.isBlank()) "" else "$account・") +
                "每單位 ${activity.fmt(row.optDouble("perUnit"))} 元 × ${activity.fmt(row.optDouble("units"))} 單位",
            fontSize = 13.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                "除息日 ${row.optString("exDate")}・發放日 ${row.optString("payDate")}",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (pending) {
                Text(
                    "待入帳",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(6.dp, 0.dp, 0.dp, 0.dp),
                )
            }
        }
        if (expanded) {
            Spacer(Modifier.height(6.dp))
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Spacer(Modifier.height(6.dp))
            if (payDate != null && payDate <= taipeiToday()) {
                OutlineButton(if (pending) "確認入帳（本機）" else "改為待入帳（本機）", onClick = {
                    runCatching { activity.store.confirmIncome(row, pending) }
                        .onSuccess { activity.appState.refresh() }
                        .onFailure { activity.showStatus(it.message ?: "入帳狀態未變更") }
                })
            }
            DividendDetail(activity, row, holdings)
        }
    }
}

/**
 * 單筆股息完整明細（對照 Space dividends.tsx 的 DividendDetail，
 * 桌機／手機共用的那一份；Android 只有手機版面，直接用同一份）。
 * 扣項、給付方式、入帳帳號、所得類別明細、備註／來源只在伺服器同步
 * 紀錄才有，本地新增列沒有這些欄位時以 0／空白帶過，不顯示對應列；
 * 單位數差異對照現有持股合計，紀錄本身數字不動。
 */
@Composable
private fun DividendDetail(activity: MainActivity, row: JSONObject, holdings: List<Holding>) {
    val symbol = row.optString("symbol")
    val gross = row.optDouble("grossAmount")
    val tax = row.optDouble("taxWithheld")
    val nhi = row.optDouble("nhiPremium")
    val unclaimed = row.optDouble("unclaimed")
    val fee = row.optDouble("fee")
    val net = row.optDouble("netAmount")
    val deduction = tax + nhi + fee - unclaimed
    val paymentMethod = row.optString("paymentMethod")
    val bankAccount = row.optString("bankAccount")
    val note = row.optString("note")
    val source = row.optString("source")
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(
            "券商帳戶：${row.optString("account").ifBlank { "未註明（通知書未載券商帳戶）" }}" +
                "・除息日 ${fmtRocDate(row.optString("exDate"))}（${row.optString("exDate")}）" +
                "・發放日 ${fmtRocDate(row.optString("payDate"))}（${row.optString("payDate")}）" +
                (if (paymentMethod.isBlank()) "" else "・給付方式：$paymentMethod") +
                (if (bankAccount.isBlank()) "" else "・入帳：$bankAccount"),
            fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
            "分配金額 ${activity.fmt(gross)} 元 − 扣補繳稅額 ${activity.fmt(tax)}" +
                " − 補充保費 ${activity.fmt(nhi)} + 未領息 ${activity.fmt(unclaimed)}" +
                " − 郵／匯費 ${activity.fmt(fee)} ＝ 實付 ${activity.fmt(net)} 元" +
                (if (deduction == 0.0) "（本筆無扣項）" else ""),
            fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onSurface,
        )
        val breakdown = row.optJSONArray("breakdown")
        if (breakdown != null && breakdown.length() > 0) {
            var subtotal = 0.0
            Text(
                "所得類別明細",
                fontSize = 14.sp,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
            )
            for (i in 0 until breakdown.length()) {
                val item = breakdown.optJSONObject(i) ?: continue
                val amount = item.optDouble("amount")
                subtotal += amount
                KvRow(
                    "${item.optString("code")} ${item.optString("label")}".trim(),
                    activity.fmt(amount),
                )
            }
            KvRow("小計", activity.fmt(subtotal))
        }
        val units = row.optDouble("units")
        val account = row.optString("account")
        val ex = runCatching { LocalDate.parse(row.optString("exDate")) }.getOrNull()
        fun matches(code: String, owner: String) = code == symbol && (account.isBlank() || owner == account)
        val held = holdings.filter { matches(it.code, it.account) }
        val later = activity.store.allStockTrades().filter { matches(it.code, it.account) && ex != null && it.day >= ex }
        val heldTotal = held.sumOf { it.shares } + later.sumOf { if (it.buy) -it.shares else it.shares }
        if (ex != null && (held.isNotEmpty() || later.isNotEmpty()) && heldTotal >= 0 && heldTotal.toDouble() != units) {
            Text(
                "通知書單位 " + activity.fmt(units) + "，與依本機紀錄推估的除息前股數 " + activity.fmt(heldTotal) + " 股" +
                    "不同；本紀錄以通知書數字為準，持股紀錄未更動。",
                fontSize = 14.sp,
                color = MaterialTheme.colorScheme.onSurface,
            )
        }
        if (note.isNotBlank()) {
            Text(
                "備註：$note",
                fontSize = 14.sp,
                color = MaterialTheme.colorScheme.onSurface,
            )
        }
        if (source.isNotBlank()) {
            Text(
                "來源：$source",
                fontSize = 14.sp,
                color = MaterialTheme.colorScheme.onSurface,
            )
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlineButton(
                "刪除這筆紀錄",
                onClick = {
                    activity.confirm("刪除這筆股息？", "已同步的紀錄會在下次同步時從伺服器移除。") {
                        runCatching { activity.store.deleteDividend(row) }.onFailure { activity.showStatus(it.message ?: "刪除失敗") }
                        activity.appState.refresh()
                    }
                },
            )
        }
    }
}

/**
 * 新增股息對話框（舊版 addDividend() 的 Compose 等價物）。
 * 欄位、驗證規則與儲存內容與舊版完全相同；錯誤訊息顯示在欄位下方。
 */
@Composable
private fun AddDividendDialog(activity: MainActivity, onDismiss: () -> Unit) {
    val accountOptions = activity.accounts + "未指定帳戶"
    var accountIndex by remember { mutableStateOf(0) }
    var code by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var exDate by remember { mutableStateOf("") }
    var payDate by remember { mutableStateOf("") }
    var units by remember { mutableStateOf("") }
    var perUnit by remember { mutableStateOf("") }
    var grossAmount by remember { mutableStateOf("") }
    var netAmount by remember { mutableStateOf("") }
    var codeError by remember { mutableStateOf<String?>(null) }
    var exDateError by remember { mutableStateOf<String?>(null) }
    var payDateError by remember { mutableStateOf<String?>(null) }
    var unitsError by remember { mutableStateOf<String?>(null) }
    var perUnitError by remember { mutableStateOf<String?>(null) }
    var grossError by remember { mutableStateOf<String?>(null) }
    var netError by remember { mutableStateOf<String?>(null) }

    fun save() {
        val ticker = code.trim().uppercase(Locale.ROOT)
        if (!ticker.matches(Regex("[0-9][0-9A-Z]{3,9}"))) {
            codeError = "請輸入有效代號"
            return
        }
        codeError = null
        if (runCatching { LocalDate.parse(exDate) }.isFailure) {
            exDateError = "請輸入 YYYY-MM-DD"
            return
        }
        exDateError = null
        if (runCatching { LocalDate.parse(payDate) }.isFailure) {
            payDateError = "請輸入 YYYY-MM-DD"
            return
        }
        if (LocalDate.parse(exDate) > LocalDate.parse(payDate)) {
            payDateError = "發放日不可早於除息日"
            return
        }
        payDateError = null
        fun parseNumber(input: String): Double? {
            val value = input.toDoubleOrNull()
            return if (value == null || value !in 0.0..1e12) null else value
        }
        val parsedUnits = parseNumber(units)
        val parsedPerUnit = parseNumber(perUnit)
        val parsedGross = parseNumber(grossAmount)
        val parsedNet = parseNumber(netAmount)
        unitsError = if (parsedUnits == null || parsedUnits <= 0 || parsedUnits % 1.0 != 0.0) "請輸入有效數字" else null
        perUnitError = if (parsedPerUnit == null) "請輸入有效數字" else null
        grossError = if (parsedGross == null) "請輸入有效數字" else null
        netError = if (parsedNet == null) "請輸入有效數字" else null
        if (unitsError != null || perUnitError != null || grossError != null || netError != null) return
        val numbers = listOf(parsedUnits!!, parsedPerUnit!!, parsedGross!!, parsedNet!!)
        activity.store.addDividend(
            JSONObject()
                .put("account", activity.accounts.getOrNull(accountIndex).orEmpty())
                .put("symbol", ticker).put("name", name.trim().take(80))
                .put("exDate", exDate).put("payDate", payDate)
                .put("units", numbers[0]).put("perUnit", numbers[1])
                .put("grossAmount", numbers[2]).put("netAmount", numbers[3]),
        )
        onDismiss()
        activity.appState.refresh()
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("新增股息") },
        text = {
            Column(
                Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AppDropdown("帳戶", accountOptions, accountIndex, onSelected = { accountIndex = it })
                AppTextField(code, onValueChange = { code = it; codeError = null }, "股票代號")
                FieldError(codeError)
                AppTextField(name, onValueChange = { name = it }, "名稱（選填）")
                AppTextField(exDate, onValueChange = { exDate = it; exDateError = null }, "除息日 YYYY-MM-DD")
                FieldError(exDateError)
                AppTextField(payDate, onValueChange = { payDate = it; payDateError = null }, "發放日 YYYY-MM-DD")
                FieldError(payDateError)
                AppTextField(
                    units,
                    onValueChange = { units = it; unitsError = null },
                    "持有單位",
                    keyboardType = KeyboardType.Decimal,
                )
                FieldError(unitsError)
                AppTextField(
                    perUnit,
                    onValueChange = { perUnit = it; perUnitError = null },
                    "每單位金額",
                    keyboardType = KeyboardType.Decimal,
                )
                FieldError(perUnitError)
                AppTextField(
                    grossAmount,
                    onValueChange = { grossAmount = it; grossError = null },
                    "分配金額",
                    keyboardType = KeyboardType.Decimal,
                )
                FieldError(grossError)
                AppTextField(
                    netAmount,
                    onValueChange = { netAmount = it; netError = null },
                    "實收金額",
                    keyboardType = KeyboardType.Decimal,
                )
                FieldError(netError)
            }
        },
        confirmButton = {
            androidx.compose.material3.TextButton(onClick = { save() }) { Text("儲存") }
        },
        dismissButton = {
            androidx.compose.material3.TextButton(onClick = onDismiss) { Text("取消") }
        },
    )
}

/** 欄位下方的驗證錯誤訊息（舊版 EditText.setError 的等價物）。 */
@Composable
private fun FieldError(message: String?) {
    if (message != null) {
        Text(
            message,
            fontSize = 12.sp,
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier.padding(16.dp, 0.dp, 0.dp, 0.dp),
        )
    }
}
