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
 * 舊版內容完整重現：股息合計（已入帳／待入帳／各帳戶小計）、年度彙總、
 * 依股票彙總、股息紀錄明細、新增股息對話框、刪除股息（二次確認）、
 * 「返回持股」導覽。
 *
 * 與舊版唯一的結構差異：明細改為可收合的「股息紀錄明細」卡片
 * （收合只收明細，合計／年度／依股票彙總永遠顯示）；舊版明細是
 * 每筆一張卡片、沒有收合控制。
 */
@Composable
fun DividendsPage(activity: MainActivity) {
    val rows = activity.store.dividends()
    val busy = activity.busy
    var showAddDialog by remember { mutableStateOf(false) }
    var detailsExpanded by remember { mutableStateOf(true) }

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
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        rows.forEachIndexed { index, row ->
                            if (index > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                            DividendRow(activity, row)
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
        if (totals.byAccount.isNotEmpty()) {
            Spacer(Modifier.height(8.dp))
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                totals.byAccount.forEach { subtotal ->
                    Text(
                        "${subtotal.account} · 實收 ${activity.fmt(subtotal.paidNet)}（${subtotal.paidCount} 筆）",
                        fontSize = 14.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
        }
    }
}

/** 單筆股息紀錄（舊版 dividends() 內每筆 card 的內容）。 */
@Composable
private fun DividendRow(activity: MainActivity, row: JSONObject) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(
            row.optString("symbol") + "  " + row.optString("name"),
            fontSize = 17.sp,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
            "${row.optString("account").ifBlank { "未指定帳戶" }} · 發放 ${row.optString("payDate")}",
            fontSize = 15.sp,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
            "分配 ${activity.fmt(row.optDouble("grossAmount"))} · 實收 ${activity.fmt(row.optDouble("netAmount"))}",
            fontSize = 16.sp,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
            "除息 ${row.optString("exDate")} · ${activity.fmt(row.optDouble("units"))} 單位",
            fontSize = 14.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlineButton(
                "刪除",
                onClick = {
                    activity.confirm("刪除這筆股息？", "已同步的紀錄會在下次同步時從伺服器移除。") {
                        activity.store.deleteDividend(row)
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
        payDateError = null
        fun parseNumber(input: String): Double? {
            val value = input.toDoubleOrNull()
            return if (value == null || value !in 0.0..1e12) null else value
        }
        val parsedUnits = parseNumber(units)
        val parsedPerUnit = parseNumber(perUnit)
        val parsedGross = parseNumber(grossAmount)
        val parsedNet = parseNumber(netAmount)
        unitsError = if (parsedUnits == null) "請輸入有效數字" else null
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
