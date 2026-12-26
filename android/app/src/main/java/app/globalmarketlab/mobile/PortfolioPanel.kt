package app.globalmarketlab.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import java.time.LocalDate
import java.util.Locale

@Composable
internal fun PortfolioPanel(activity: MainActivity, holdings: List<Holding>, session: LocalDate?) {
    val store = activity.store
    val today = taipeiToday()
    val prefs = remember { activity.getSharedPreferences("incomeGoals", 0) }
    var goal by remember { mutableStateOf(prefs.getString("goal", "").orEmpty()) }
    val trades = remember { store.allStockTrades() }
    val income = remember(today) { settled(store.dividends()) }
    val balance = incomeBalance(income, trades)
    val received = income.filter { it.day.year == today.year }.sumOf { it.cents } / 100.0
    fun pct(r: Double?) = r?.let { String.format(Locale.TAIWAN, "%.2f%%", it * 100) } ?: "—"
    AppCard("股息與再投入") {
        KvRow("${today.year} 年已入帳", activity.fmt(received))
        KvRow("累計再投入", activity.fmt(trades.sumOf { it.dividendCents } / 100.0))
        KvRow("可用股息", if (balance < 0) "請檢查紀錄" else activity.fmt(balance / 100.0))
        AppTextField(goal, { goal = it }, "年度目標（元）", keyboardType = KeyboardType.Decimal)
        val target = goal.toDoubleOrNull()
        if (target != null && target > 0 && target.isFinite()) {
            KvRow("達成率", pct(received / target))
            OutlineButton("儲存目標", onClick = {
                prefs.edit().putString("goal", goal).apply()
                activity.showStatus("已在手機儲存年度目標")
            })
        }
    }
    AppCard("含息績效") {
        val points = remember(holdings, trades, session) {
            HoldingsValueHistory.compute(store, holdings, trades, activity.accounts).combined
        }
        val flows = income + trades.map { Income(it.day, Math.round(it.settlement * 100) * if (it.buy) -1 else 1) }
        val historyComplete = holdings.isNotEmpty() && trades.all { trade ->
            holdings.any { it.code == trade.code && it.account == trade.account } ||
                trades.filter { it.code == trade.code && it.account == trade.account }.sumOf { if (it.buy) it.shares else -it.shares } == 0L
        } && holdings.all { h ->
            trades.filter { it.account == h.account && it.code == h.code }.sumOf { if (it.buy) it.shares else -it.shares } == h.shares
        }
        val result = if (historyComplete) performance(points, flows) else null
        if (result == null) EmptyHint("需要完整買賣紀錄及至少兩個同日報價齊全的估值日。僅同步持股餘額時不推算歷史報酬。")
        else {
            val start = points.first().date
            val end = points.last().date
            Text("$start ～ $end")
            KvRow("含息損益", activity.signedWhole(result.profit))
            KvRow("時間加權報酬", pct(result.twr))
            KvRow("年化報酬 XIRR", pct(result.annual))
            KvRow("最大回撤", pct(result.drawdown))
            val benchmark = remember { store.stockBars("0050").associate { it.date to it.close } }
            val base = benchmark[start]
            KvRow("0050 同期價格報酬", pct(if (base != null && base > 0) benchmark[end]?.let { it / base - 1 } else null))
        }
    }
    val grouped = holdings.groupBy { it.code }.toSortedMap()
    val prices = grouped.keys.mapNotNull { store.quote(it)?.takeIf { q -> q.date == session && q.close > 0 }?.close }
    AppCard("再平衡試算") {
        if (grouped.isEmpty() || prices.size != grouped.size) {
            EmptyHint("需要所有持股同一交易日的報價。")
            return@AppCard
        }
        val codes = grouped.keys.toList()
        val values = grouped.values.mapIndexed { i, items -> prices[i] * items.sumOf { it.shares } }
        var source by remember { mutableStateOf(0) }
        var amount by remember { mutableStateOf("") }
        var targets by remember(codes) { mutableStateOf(codes.map { (100.0 / codes.size).toString() }) }
        GroupBar(listOf("新增資金", "僅用股息"), source, { source = it })
        if (source == 0) AppTextField(amount, { amount = it }, "可投入金額", keyboardType = KeyboardType.Decimal)
        val budget = if (source == 0) amount.toDoubleOrNull() else balance / 100.0
        val lots = budget?.let { runCatching { planLots(values, prices, targets.map(String::toDouble), it) }.getOrNull() }
        codes.forEachIndexed { i, code ->
            AppTextField(targets[i], { v -> targets = targets.toMutableList().apply { set(i, v) } },
                "$code 目標 % ・目前 " + pct(values[i] / values.sum()), keyboardType = KeyboardType.Decimal)
            if (lots != null) Text("試算買進 ${lots[i]} 股")
            Spacer(Modifier.height(6.dp))
        }
        if (lots == null || budget == null) EmptyHint("請填入有效金額，目標合計須為 100%。")
        else KvRow("剩餘資金", activity.fmt(budget - prices.indices.sumOf { prices[it] * lots[it] }))
        EmptyHint("僅試算買進，不計手續費，不會下單或異動帳本。")
    }
}
