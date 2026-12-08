package app.globalmarketlab.mobile

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.view.WindowInsets
import android.widget.*
import java.text.NumberFormat
import java.time.LocalDate
import java.time.YearMonth
import java.util.Locale
import java.util.concurrent.Executors

class MainActivity : Activity() {
    private val baseColor = Color.rgb(13, 24, 38)
    private val surface = Color.rgb(22, 39, 58)
    private val primaryText = Color.rgb(235, 243, 252)
    private val muted = Color.rgb(168, 190, 213)
    private val accent = Color.rgb(245, 187, 70)
    private val number = NumberFormat.getNumberInstance(Locale.TAIWAN).apply { maximumFractionDigits = 2 }
    private val worker = Executors.newSingleThreadExecutor()
    private val store by lazy { MarketStore.get(this) }
    private val prefs by lazy { MarketSync.preferences(this) }
    private lateinit var root: LinearLayout
    private lateinit var body: LinearLayout
    private lateinit var tabs: LinearLayout
    private lateinit var status: TextView
    private var page = 0
    private var busy = false
    private val sections = listOf("今日", "持股", "日報", "回測", "模擬交易", "同步")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        page = savedInstanceState?.getInt("page") ?: 0
        root = column().apply { setBackgroundColor(baseColor) }
        setContentView(root)
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            root.setOnApplyWindowInsetsListener { view, insets ->
                val safe = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
                insets
            }
            root.requestApplyInsets()
        }
        val header = column().apply { setPadding(dp(20), dp(18), dp(20), dp(6)) }
        header.addView(label("Global Market Lab", 26, accent, true))
        header.addView(label("台股 · 手機本機資料", 14, muted))
        root.addView(header)
        tabs = LinearLayout(this).apply { setPadding(dp(12), 0, dp(12), 0) }
        root.addView(HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(tabs) })
        status = label("", 14, accent).apply { setPadding(dp(20), dp(4), dp(20), dp(4)); visibility = View.GONE }
        root.addView(status)
        body = column().apply { setPadding(dp(16), dp(12), dp(16), dp(24)) }
        root.addView(ScrollView(this).apply { isFillViewport = true; addView(body) },
            LinearLayout.LayoutParams(-1, 0, 1f))
        render()
        if (!MarketSync.schedule(this)) showStatus("Android 暫時無法登記背景更新。")
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putInt("page", page)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        worker.shutdown()
        super.onDestroy()
    }

    private fun render() {
        tabs.removeAllViews()
        sections.forEachIndexed { index, name ->
            tabs.addView(Button(this).apply {
                text = name
                isAllCaps = false
                setTextColor(if (page == index) accent else primaryText)
                setOnClickListener { if (!busy) { page = index; showStatus(""); render() } }
            })
        }
        body.removeAllViews()
        when (page) {
            0 -> today()
            1 -> holdings()
            2 -> reports()
            3 -> backtests()
            4 -> paper()
            5 -> sync()
        }
    }

    private fun today() {
        val bars = store.bars()
        val latest = bars.lastOrNull()
        card("加權指數") {
            addView(label(latest?.let { fmt(it.close) } ?: "尚無行情", 32, primaryText, true))
            if (latest != null) {
                val prior = bars.getOrNull(bars.lastIndex - 1)
                addView(label("${latest.date} 收盤" + (prior?.let {
                    " · ${pct((latest.close / it.close - 1) * 100)}"
                } ?: ""), 15, muted))
            }
        }
        action("更新公開行情") { refresh() }
        card("背景更新") {
            addView(label("手機約每兩小時檢查一次。實際時間依 Android 電量和網路狀態安排。", 15, muted))
            addView(Switch(this@MainActivity).apply {
                text = "允許背景更新"
                setTextColor(primaryText)
                isChecked = prefs.getBoolean("background", true)
                setOnCheckedChangeListener { _, checked ->
                    prefs.edit().putBoolean("background", checked).apply()
                    if (!MarketSync.schedule(this@MainActivity)) showStatus("無法登記背景更新。")
                }
            })
        }
    }

    private fun holdings() {
        action("新增持股") { editHolding(null) }
        val holdings = store.holdings()
        if (holdings.isEmpty()) card("尚無持股") { addView(label("新增持股後，已下載的收盤行情可離線查看。", 15, muted)) }
        for (holding in holdings) {
            val quote = store.quote(holding.code)
            card("${holding.code}  ${holding.name}") {
                addView(label("${fmt(holding.shares)} 股 · 均價 ${fmt(holding.averageCost)}", 16))
                if (quote != null) {
                    val value = quote.close * holding.shares
                    addView(label("收盤 ${fmt(quote.close)} · 市值 ${fmt(value)}", 15))
                    addView(label("${quote.date} · 未實現損益 ${fmt(value - holding.averageCost * holding.shares)}", 14, muted))
                }
                addView(Button(this@MainActivity).apply { text = "編輯"; setOnClickListener { editHolding(holding) } })
            }
        }
    }

    private fun editHolding(existing: Holding?) {
        val fields = column().apply { setPadding(dp(20), 0, dp(20), 0) }
        val code = field("代號", existing?.code.orEmpty()).apply { isEnabled = existing == null }
        val name = field("名稱", existing?.name.orEmpty())
        val shares = field("股數", existing?.shares?.toString().orEmpty(), InputType.TYPE_CLASS_NUMBER)
        val cost = field("平均成本", existing?.averageCost?.toString().orEmpty(), InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL)
        listOf(code, name, shares, cost).forEach { fields.addView(it) }
        val builder = AlertDialog.Builder(this).setTitle(if (existing == null) "新增持股" else "編輯持股")
            .setView(fields).setNegativeButton("取消", null).setPositiveButton("儲存", null)
        if (existing != null) builder.setNeutralButton("刪除") { _, _ ->
            confirm("刪除 ${existing.code}？", "這筆手機本機持股會被移除。") { store.deleteHolding(existing.code); render() }
        }
        val dialog = builder.show()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val ticker = code.text.toString().trim().uppercase(Locale.ROOT)
            val count = shares.text.toString().toLongOrNull()
            val average = cost.text.toString().toDoubleOrNull()
            when {
                !ticker.matches(Regex("[0-9][0-9A-Z]{3,9}")) -> code.error = "請輸入台股代號"
                existing == null && store.holdings().any { it.code == ticker } -> code.error = "這個代號已存在"
                count == null || count <= 0 -> shares.error = "請輸入正整數"
                average == null || !average.isFinite() || average < 0 -> cost.error = "請輸入有效成本"
                else -> {
                    val title = name.text.toString().trim().ifEmpty { store.quote(ticker)?.name ?: ticker }
                    store.putHolding(Holding(ticker, title, count, average))
                    dialog.dismiss()
                    render()
                }
            }
        }
    }

    private fun reports() {
        val bars = store.bars()
        if (bars.isEmpty()) {
            card("本機收盤摘要") { addView(label("先在今日頁下載公開行情。", 15, muted)) }
            return
        }
        val lastDays = bars.indices.reversed().take(30)
        val notes = store.paper().associateBy { it.first.date }
        card("本機收盤摘要") {
            val date = chooser(lastDays.map { bars[it].date.toString() })
            val summary = label("", 17)
            addView(date)
            addView(summary)
            date.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
                override fun onNothingSelected(parent: AdapterView<*>?) = Unit
                override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                    val index = lastDays[position]
                    val bar = bars[index]
                    val previous = bars.getOrNull(index - 1)
                    val trade = notes[bar.date]?.first?.side
                    summary.text = listOfNotNull(
                        "開盤 ${fmt(bar.open)}　收盤 ${fmt(bar.close)}",
                        previous?.let { "較前一交易日 ${pct((bar.close / it.close - 1) * 100)}" },
                        trade?.let { "模擬交易 · ${side(it)}" },
                    ).joinToString("\n")
                }
            }
        }
    }

    private fun backtests() {
        val last = store.bars().lastOrNull()?.date ?: taipeiToday()
        val from = field("起日 YYYY-MM-DD", last.minusMonths(3).toString())
        val to = field("迄日 YYYY-MM-DD", last.toString())
        val strategy = chooser(listOf("雙均線 10／50", "買入持有"))
        card("加權指數回測") {
            addView(strategy)
            addView(label("起日", 14, muted)); addView(from)
            addView(label("迄日", 14, muted)); addView(to)
            addView(label("初始資金 NT$1,000,000 · 以指數單位模擬", 14, muted))
        }
        action("使用本機資料回測") {
            val begin = runCatching { LocalDate.parse(from.text.toString()) }.getOrNull()
            val end = runCatching { LocalDate.parse(to.text.toString()) }.getOrNull()
            if (begin == null || end == null || begin > end) {
                showStatus("請輸入有效的起日與迄日。")
                return@action
            }
            val buyHold = strategy.selectedItemPosition == 1
            runTask("正在回測…") {
                val bars = store.bars()
                require(bars.firstOrNull()?.date?.let { it <= begin.plusDays(7) } == true &&
                    bars.last().date >= end.minusDays(7)) { "本機行情未涵蓋所選區間。" }
                store.saveBacktest(MarketEngine.backtest(bars, begin, end, 1_000_000.0, buyHold))
                "已儲存回測。"
            }
        }
        action("下載所選區間行情") {
            val begin = runCatching { LocalDate.parse(from.text.toString()) }.getOrNull()
            val end = runCatching { LocalDate.parse(to.text.toString()) }.getOrNull()
            if (begin == null || end == null || begin > end || end > taipeiToday() || begin < end.minusYears(5)) {
                showStatus("請輸入有效日期，區間最長五年，迄日須為今天或之前。")
                return@action
            }
            runTask("正在下載日線…") {
                MarketSync.loadIndex(store, YearMonth.from(begin.minusMonths(4)), YearMonth.from(end))
                "日線已下載，可以離線回測。"
            }
        }
        store.backtests().forEach { result ->
            card(result.getString("strategy")) {
                addView(label("${result.getString("from")} ～ ${result.getString("to")}", 14, muted))
                addView(label("報酬 ${pct(result.getDouble("return"))} · 最大回撤 ${pct(result.getDouble("drawdown"))}", 17))
                addView(label("期末 ${fmt(result.getDouble("ending"))} · 成交 ${result.getInt("orders")} 筆", 15))
            }
        }
    }

    private fun paper() {
        val start = prefs.getString("paper_since", null)
        val records = store.paper()
        val latest = records.lastOrNull()?.first
        card("雙均線模擬帳本") {
            addView(label(if (start == null) "尚未開始" else "已啟用 · 起始日 $start", 16, muted))
            addView(label("現金 NT$ ${fmt(latest?.cash ?: 1_000_000.0)}", 23, primaryText, true))
            addView(label("指數單位 ${fmt(latest?.units ?: 0.0)}", 15))
            addView(label("依前一交易日收盤訊號模擬，成交以次日開盤價計算。", 15, muted))
        }
        if (start == null) action("開始本機模擬") {
            prefs.edit().putString("paper_since", taipeiToday().toString()).apply()
            render()
        }
        else action("更新行情並檢查模擬交易") { refresh() }
        records.asReversed().filter { it.first.side != null }.take(60).forEach { (entry, price) ->
            card("${entry.date} · ${side(entry.side)}") {
                addView(label("成交價 ${fmt(price ?: 0.0)} · 現金 ${fmt(entry.cash)}", 15))
            }
        }
    }

    private fun sync() {
        val address = field("https://你的伺服器", prefs.getString("sync_address", "").orEmpty(), InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI)
        val user = field("登入帳號", "admin")
        val password = field("APP_PASSWORD", "", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
        card("與 self-hosted 同步") {
            addView(label("手動上傳或下載 Android 資料庫快照。手機和網站各自提供介面及排程。", 15, muted))
            listOf(address, user, password).forEach { addView(it) }
        }
        for (upload in listOf(true, false)) {
            action(if (upload) "上傳手機快照" else "下載並還原快照") {
                val url = address.text.toString().trim()
                val username = user.text.toString().trim()
                val secret = password.text.toString()
                if (url.isBlank() || username.isBlank() || secret.isBlank()) {
                    showStatus("請填寫 HTTPS 網址、帳號和密碼。")
                    return@action
                }
                confirm(
                    if (upload) "上傳到你的伺服器？" else "以遠端快照替換本機資料？",
                    if (upload) "會傳送持股、行情、回測與模擬帳本。" else "目前手機上的持股、行情、回測與模擬帳本將被替換。",
                ) {
                    runTask("同步中…") {
                        val sync = SnapshotSync(applicationContext, url, username, secret)
                        if (upload) sync.upload() else sync.download()
                        prefs.edit().putString("sync_address", url).apply()
                        if (upload) "快照已上傳。" else "已還原遠端快照。"
                    }
                }
            }
        }
    }

    private fun refresh() = runTask("正在更新公開行情…") {
        val errors = MarketSync.refresh(applicationContext)
        if (errors.isEmpty()) "行情已更新。" else errors.joinToString(" ") + " 可繼續使用本機資料。"
    }

    private fun runTask(working: String, task: () -> String) {
        if (busy) return
        busy = true
        showStatus(working)
        worker.execute {
            val message = runCatching(task).getOrElse { it.localizedMessage ?: "操作失敗。" }
            runOnUiThread {
                if (!isDestroyed) {
                    busy = false
                    showStatus(message)
                    if (page != 3 || !message.contains("日線已下載")) render()
                }
            }
        }
    }

    private fun confirm(title: String, detail: String, proceed: () -> Unit) {
        AlertDialog.Builder(this).setTitle(title).setMessage(detail)
            .setNegativeButton("取消", null).setPositiveButton("確定") { _, _ -> proceed() }.show()
    }

    private fun showStatus(message: String) {
        status.text = message
        status.visibility = if (message.isBlank()) View.GONE else View.VISIBLE
    }

    private fun action(title: String, onClick: () -> Unit) {
        body.addView(Button(this).apply { text = title; setOnClickListener { if (!busy) onClick() } },
            LinearLayout.LayoutParams(-1, -2))
    }

    private fun card(title: String, contents: LinearLayout.() -> Unit) {
        val panel = column().apply {
            setPadding(dp(16), dp(13), dp(16), dp(13))
            background = GradientDrawable().apply { setColor(surface); cornerRadius = dp(12).toFloat() }
            addView(label(title, 19, primaryText, true).apply { setPadding(0, 0, 0, dp(8)) })
            contents()
        }
        body.addView(panel, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(10) })
    }

    private fun column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    private fun label(value: String, size: Int, color: Int = primaryText, bold: Boolean = false) =
        TextView(this).apply {
            text = value; textSize = size.toFloat(); setTextColor(color)
            if (bold) setTypeface(typeface, Typeface.BOLD)
        }

    private fun field(hint: String, value: String, kind: Int = InputType.TYPE_CLASS_TEXT) = EditText(this).apply {
        this.hint = hint; inputType = kind; setSingleLine(true); setText(value)
    }

    private fun chooser(values: List<String>) = Spinner(this).apply {
        adapter = ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item, values)
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density + .5f).toInt()
    private fun fmt(value: Number) = number.format(value)
    private fun pct(value: Double) = String.format(Locale.TAIWAN, "%+.2f%%", value)
    private fun side(value: String?) = if (value == "buy") "買進" else "賣出"
}
