package app.globalmarketlab.mobile

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.util.concurrent.Executors
import java.util.concurrent.Future

private val TAIPEI = ZoneId.of("Asia/Taipei")
fun taipeiToday(): LocalDate = LocalDate.now(TAIPEI)

object MarketSync {
    private const val JOB_ID = 500
    private const val TWO_HOURS = 2L * 60 * 60 * 1000
    private const val INDEX_URL = "https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST"
    private const val QUOTES_URL = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL"
    private const val TURNOVER_URL = "https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK"

    fun preferences(context: Context) = context.getSharedPreferences("market_settings", Context.MODE_PRIVATE)

    fun schedule(context: Context): Boolean {
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (!preferences(context).getBoolean("background", true)) {
            scheduler.cancel(JOB_ID)
            return true
        }
        if (scheduler.getPendingJob(JOB_ID) != null) return true
        return scheduler.schedule(JobInfo.Builder(JOB_ID, ComponentName(context, MarketSyncJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPeriodic(TWO_HOURS)
            .setPersisted(true)
            .build()) == JobScheduler.RESULT_SUCCESS
    }

    @Synchronized
    fun refresh(context: Context): List<String> {
        val store = MarketStore.get(context)
        val today = taipeiToday()
        val paperStart = store.paperStart()
        val lastPaper = store.paper().lastOrNull()?.first?.date ?: paperStart
        val month = YearMonth.from(today)
        val errors = mutableListOf<String>()
        try {
            val oldest = lastPaper?.minusMonths(4)?.let(YearMonth::from) ?: month.minusMonths(4)
            loadIndex(store, oldest, month)
            if (paperStart != null) store.advancePaper(paperStart, store.bars())
        } catch (error: Exception) {
            errors.add("加權指數未更新。")
        }
        try {
            val raw = JSONArray(readPublicJson(QUOTES_URL))
            val quotes = (0 until raw.length()).mapNotNull { index ->
                val row = raw.getJSONObject(index)
                val code = row.optString("Code").trim()
                val close = number(row.optString("ClosingPrice"))
                val date = marketDate(row.optString("Date"))
                if (code.isBlank() || close == null || close <= 0 || date == null || date > today) null
                else Quote(code, row.optString("Name"), date, close, number(row.optString("Change")))
            }
            require(quotes.isNotEmpty())
            store.putQuotes(quotes)
        } catch (error: Exception) {
            errors.add("上市收盤行情未更新。")
        }
        try {
            val monthStart = month.atDay(1).toString().replace("-", "")
            val rows = JSONObject(readPublicJson("$TURNOVER_URL?date=$monthStart&response=json"))
                .getJSONArray("data")
            val values = (0 until rows.length()).mapNotNull { index ->
                val row = rows.getJSONArray(index)
                val date = marketDate(row.optString(0))
                val amount = number(row.optString(2))
                if (date != null && date <= today && amount != null && amount >= 0) date to amount else null
            }
            require(values.isNotEmpty())
            store.putTurnover(values)
        } catch (error: Exception) {
            errors.add("上市成交值未更新。")
        }
        return errors
    }

    @Synchronized
    fun loadIndex(store: MarketStore, from: YearMonth, to: YearMonth) {
        val current = YearMonth.from(taipeiToday())
        require(from <= to && to <= current)
        var month = from
        while (month <= to) {
            if (Thread.currentThread().isInterrupted) throw InterruptedException()
            if (!store.hasBars(month) || month >= current.minusMonths(1)) {
                val param = month.atDay(1).toString().replace("-", "")
                val json = JSONObject(readPublicJson("$INDEX_URL?date=$param&response=json"))
                val rows = json.optJSONArray("data") ?: throw IllegalStateException("指數日線暫未取得。")
                val bars = (0 until rows.length()).mapNotNull { index ->
                    val row = rows.getJSONArray(index)
                    val date = marketDate(row.optString(0))
                    val open = number(row.optString(1))
                    val close = number(row.optString(4))
                    if (date == null || YearMonth.from(date) != month || date > taipeiToday() ||
                        open == null || open <= 0 || close == null || close <= 0) null
                    else Bar(date, open, close)
                }
                store.putBars(bars)
            }
            month = month.plusMonths(1)
        }
    }

    private fun readPublicJson(url: String): String {
        val conn = URL(url).openConnection() as HttpURLConnection
        return try {
            conn.connectTimeout = 12_000
            conn.readTimeout = 20_000
            conn.instanceFollowRedirects = false
            conn.setRequestProperty("Accept", "application/json")
            require(conn.responseCode == 200)
            conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } finally {
            conn.disconnect()
        }
    }

    private fun number(value: String): Double? =
        value.replace(",", "").trim().toDoubleOrNull()?.takeIf { it.isFinite() }

    private fun marketDate(value: String): LocalDate? = runCatching {
        val text = value.trim()
        val segments = text.split("/", "-")
        if (segments.size == 3) {
            val year = segments[0].toInt()
            LocalDate.of(if (year < 1911) year + 1911 else year, segments[1].toInt(), segments[2].toInt())
        } else {
            require(text.matches(Regex("\\d{7,8}")))
            val year = text.dropLast(4).toInt()
            LocalDate.of(if (year < 1911) year + 1911 else year, text.takeLast(4).take(2).toInt(), text.takeLast(2).toInt())
        }
    }.getOrNull()
}

class MarketSyncJob : JobService() {
    private val worker = Executors.newSingleThreadExecutor()
    private var task: Future<*>? = null
    private var active: JobParameters? = null

    override fun onStartJob(params: JobParameters): Boolean {
        active = params
        task = worker.submit {
            val retry = runCatching { MarketSync.refresh(applicationContext).size == 3 }.getOrDefault(true)
            Handler(Looper.getMainLooper()).post {
                if (active === params) {
                    active = null
                    jobFinished(params, retry)
                }
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        active = null
        task?.cancel(true)
        return true
    }

    override fun onDestroy() {
        worker.shutdownNow()
        super.onDestroy()
    }
}
