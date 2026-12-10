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
import java.time.Duration
import java.time.LocalDate
import java.time.YearMonth
import java.time.temporal.ChronoUnit
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.Future

internal object ForecastRuns {
    private const val JOB = 570
    private val calendarCache = mutableMapOf<Int, Set<LocalDate>>()
    private data class Signals(val current: ForecastInputs, val abroad: Map<String, List<IndexReference>>) {
        fun exogenous(date: LocalDate): Exogenous? {
            fun average(ids: List<String>): Double? {
                val rows = ids.mapNotNull { id ->
                    abroad[id]?.lastOrNull { it.date < date && it.date >= date.minusDays(7) }
                }
                return rows.takeIf { it.isNotEmpty() }?.map { it.changePct }?.average()
            }
            val us = average(listOf("spx", "ixic", "dji")) ?: return null
            val asia = average(listOf("nikkei", "kospi")) ?: return null
            return Exogenous(kotlin.math.round(us * 100) / 100, kotlin.math.round(asia * 100) / 100)
        }
    }

    fun schedule(context: Context, replace: Boolean = false) {
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (!MarketSync.preferences(context).getBoolean("background", true)) {
            scheduler.cancel(JOB)
            return
        }
        if (!replace && scheduler.getPendingJob(JOB) != null) return
        val now = taipeiNow()
        val day = now.toLocalDate()
        val next = generateSequence(day) { it.plusDays(1) }
            .filter { it.dayOfWeek.value <= 5 }
            .flatMap { sequenceOf(it.atTime(LockStage.FINAL.at), it.atTime(LockStage.PREVIEW.at)) }
            .first { it > now }
        scheduler.schedule(JobInfo.Builder(JOB, ComponentName(context, ForecastJob::class.java))
            .setMinimumLatency(Duration.between(now, next).toMillis())
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPersisted(true)
            .build())
    }

    @Synchronized
    fun run(context: Context): String {
        val started = taipeiNow()
        val time = started.toLocalTime()
        if (!(time >= LockStage.PREVIEW.at || time >= LockStage.FINAL.at && time < LockStage.FINAL.ends)) {
            return "目前不在初估或定案時段。"
        }
        if (started.dayOfWeek.value > 5) return "週末沒有鎖定排程。"
        // 每週一早上：方法參數自動優化（walk-forward；與鎖定無關，休市的週一也跑；
        // 非週一或本週已跑過時為空操作，見 ParamOptimizer）。
        ParamOptimizer.maybeRunWeeklyOptimization(context)
        val day = started.toLocalDate()
        val holidays = runCatching {
            setOf(day.minusDays(10).year, day.year, day.plusDays(10).year)
                .flatMap { calendarCache.getOrPut(it) { holidays(it) } }.toSet()
        }.getOrElse { return "交易日曆未取得，本次未鎖定。" }
        if (day in holidays) return "休市日不執行鎖定。"
        val store = MarketStore.get(context)
        val methodParams = store.methodParams()
        val month = YearMonth.from(day)
        if (runCatching { MarketSync.loadIndex(store, month.minusMonths(6), month) }.isFailure) {
            return "加權指數日線未更新，本次未鎖定。"
        }
        val bars = store.bars().filter { bar ->
            bar.date < day || bar.date == day && time >= LockStage.PREVIEW.at
        }
        store.gradeForecasts(bars, methodParams)
        val basis = bars.lastOrNull()?.date ?: return "尚無本機加權指數日線。"
        // 鎖定新鮮度閘門（a46，架構檢視第 3 項；方法 1 等價路徑）：
        // 基準日落後今天超過 14 天就拒絕，不拿舊基準鎖今日定案／初估。
        // Android 五法共用同一趟鎖定，閘門一次擋全部方法。
        if (ChronoUnit.DAYS.between(basis, day) > 14) {
            return "加權指數日線基準日 $basis 已逾 14 天未更新，本次未鎖定。"
        }
        val window = ForecastEngine.window(started, basis, holidays)
            ?: return "最近收盤日期與鎖定目標尚未對齊。"
        // 目標日已是過去就拒絕（a46，同第 3 項反向缺口）：歷史截斷在數
        // 日前時 target 仍可能算出已過去的日期，鎖了會一直停在未驗收。
        if (window.target < day) {
            return "鎖定目標日 ${window.target} 已是過去，本次未鎖定。"
        }
        val existing = store.forecasts().filter { it.target == window.target && it.stage == window.stage }.map { it.method }
        val ai = runCatching { ForecastAi.credentials(context).read() }.getOrNull()
        val methods = ForecastMethod.entries.filter { it !in existing && (it != ForecastMethod.LSTM || ai != null) }
        if (methods.isEmpty()) return "${window.target} 的${window.stage.title}已鎖定。"
        val inputs = inputs(basis, window)
        // asOf 交叉檢查（a46，同第 3 項）：取外部資料期間若本機日線被
        // 別的 Job 更新、基準日已變，舊基準算出的預測不得鎖成今日定案。
        val basisNow = store.bars().lastOrNull()?.date
        if (basisNow != basis) {
            return "鎖定作業期間加權指數日線已更新（基準日 $basis → $basisNow），本次未鎖定，請重跑。"
        }
        if (Thread.currentThread().isInterrupted) return "鎖定作業已中止。"
        val now = taipeiNow()
        if (ForecastEngine.window(now, basis, holidays) != window) return "資料取得時已超過鎖定時段，本次未鎖定。"
        val closes = bars.map { it.close }
        val records = methods.filter { it != ForecastMethod.LSTM }.mapNotNull { method ->
            val estimate = when (method) {
                ForecastMethod.GP -> ForecastEngine.gp(closes, inputs.current,
                    methodParams[MethodParams.MethodKey.GP] ?: MethodParams.defaults(MethodParams.MethodKey.GP))
                ForecastMethod.TECH -> ForecastEngine.tech(closes, inputs.current,
                    methodParams[MethodParams.MethodKey.TECH] ?: MethodParams.defaults(MethodParams.MethodKey.TECH))
                ForecastMethod.ARIMA -> ArimaxForecast.estimate(closes, bars.map { inputs.exogenous(it.date) },
                    inputs.exogenous(window.target),
                    methodParams[MethodParams.MethodKey.ARIMA] ?: MethodParams.defaults(MethodParams.MethodKey.ARIMA))
                ForecastMethod.LSTM -> null
                ForecastMethod.HHT -> HhtForecast.estimate(closes,
                    methodParams[MethodParams.MethodKey.HHT] ?: MethodParams.defaults(MethodParams.MethodKey.HHT))
            } ?: return@mapNotNull null
            ForecastLock(method, window.target, window.stage, basis, now, estimate.probability, estimate.details)
        }
        if (Thread.currentThread().isInterrupted || ForecastEngine.window(taipeiNow(), basis, holidays) != window) {
            return "作業已停止或超過鎖定時段，本次未鎖定。"
        }
        store.saveForecasts(records)
        var count = records.size
        val requestAi = ForecastMethod.LSTM in methods && ai != null
        if (requestAi && ai != null) {
            val estimate = runCatching {
                ForecastAi.estimate(context, ai, bars, inputs.current,
                    (methodParams[MethodParams.MethodKey.LSTM]?.get("windowDays") ?: 30.0).toInt())
            }.getOrNull()
            val recordedAt = taipeiNow()
            if (estimate != null && !Thread.currentThread().isInterrupted &&
                ForecastEngine.window(recordedAt, basis, holidays) == window) {
                store.saveForecasts(listOf(ForecastLock(ForecastMethod.LSTM, window.target, window.stage,
                    basis, recordedAt, estimate.probability, estimate.details)))
                count++
            }
        }
        if (count == 0) return "資料不足或 AI 端點未回應，本次未鎖定。"
        return "已鎖定 ${window.target} 的${window.stage.title} · $count 種方法。" +
            if (requestAi && count == records.size) " 方法五未鎖定。" else ""
    }

    private fun holidays(year: Int): Set<LocalDate> {
        val payload = response("https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?response=json&date=${year}0101")
        val rows = payload.getJSONArray("data")
        require(rows.length() > 0)
        val fetchedYear = MarketSync.marketDate(payload.optString("date"))?.year
        require(fetchedYear == year) { "年度休市表未提供。" }
        return (0 until rows.length()).mapNotNull { index ->
            val row = rows.getJSONArray(index)
            val description = row.optString(2)
            if (description.contains("放假") || description.contains("休市") ||
                description.contains("僅辦理結算") || description.contains("不交易")) {
                MarketSync.marketDate(row.optString(0))?.takeIf { it.year == year }
            } else null
        }.toSet()
    }

    private fun inputs(basis: LocalDate, window: LockWindow): Signals {
        val pool = Executors.newFixedThreadPool(4)
        try {
            val chips = pool.submit(Callable { runCatching { foreign(basis) }.getOrNull() })
            val margin = pool.submit(Callable { runCatching { margin(basis) }.getOrNull() })
            val options = pool.submit(Callable { runCatching { options(basis) }.getOrNull() })
            val futures = pool.submit(Callable {
                if (window.stage == LockStage.FINAL) runCatching { futures(basis, window.target) }.getOrNull()
                else null
            })
            val history = OverviewFeeds.indices.filterNot { it.id == "sox" }.associate { def ->
                def.id to pool.submit(Callable {
                    runCatching { OverviewFeeds.internationalSeries(def, "1y", window.target) }
                        .getOrDefault(emptyList())
                })
            }.mapValues { it.value.get() }
            val intl = history.values.mapNotNull { it.lastOrNull() }.filter { it.date >= basis.minusDays(6) }
            val us = intl.filter { it.id in setOf("spx", "ixic", "dji") }
            return Signals(ForecastInputs(chips.get(), margin.get(), options.get(), futures.get(),
                us.takeIf { it.isNotEmpty() }?.map { it.changePct }?.average(),
                intl.firstOrNull { it.id == "nikkei" }?.changePct,
                intl.firstOrNull { it.id == "kospi" }?.changePct), history)
        } finally {
            pool.shutdownNow()
        }
    }

    private fun dateParam(date: LocalDate) = date.toString().replace("-", "")
    private fun response(url: String) = JSONObject(MarketSync.readPublicJson(url))
    private fun number(text: String) = MarketSync.number(text)

    private fun foreign(basis: LocalDate): Double? {
        val query = response("https://www.twse.com.tw/rwd/zh/fund/BFI82U?date=${dateParam(basis)}&response=json")
        if (MarketSync.marketDate(query.optString("date", query.optString("Date"))) != basis) return null
        val rows = query.getJSONArray("data")
        val values = (0 until rows.length()).mapNotNull { i ->
            val row = rows.getJSONArray(i)
            val name = row.optString(0)
            if (name.contains("外資") || name.contains("投信")) number(row.optString(3)) else null
        }
        return values.takeIf { it.isNotEmpty() }?.sum()?.div(100_000_000)
    }

    private fun margin(basis: LocalDate): Double? {
        val query = response("https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?date=${dateParam(basis)}&selectType=MS&response=json")
        if (MarketSync.marketDate(query.optString("date")) != basis) return null
        val tables = query.getJSONArray("tables")
        for (i in 0 until tables.length()) {
            val rows = tables.getJSONObject(i).optJSONArray("data") ?: continue
            for (j in 0 until rows.length()) {
                val row = rows.getJSONArray(j)
                if (!row.optString(0).startsWith("融資")) continue
                val previous = number(row.optString(4)) ?: continue
                val current = number(row.optString(5)) ?: continue
                return current - previous
            }
        }
        return null
    }

    private fun options(basis: LocalDate): Double? =
        rows("https://openapi.taifex.com.tw/v1/PutCallRatio")
            .firstOrNull { MarketSync.marketDate(it.optString("Date")) == basis }
            ?.optString("PutCallOIRatio%")?.let(::number)

    private fun futures(basis: LocalDate, target: LocalDate): Double? {
        val tx = rows("https://openapi.taifex.com.tw/v1/DailyMarketReportFut").filter { it.optString("Contract") == "TX" }
        val front = tx.filter {
            MarketSync.marketDate(it.optString("Date")) == basis && it.optString("TradingSession") == "一般"
        }.maxByOrNull { number(it.optString("Volume")) ?: 0.0 } ?: return null
        val night = tx.firstOrNull {
            MarketSync.marketDate(it.optString("Date")) == target && it.optString("TradingSession") == "盤後" &&
                it.optString("ContractMonth(Week)") == front.optString("ContractMonth(Week)")
        } ?: return null
        val settle = number(front.optString("SettlementPrice")) ?: return null
        val last = number(night.optString("Last")) ?: return null
        return if (settle > 0 && last > 0) (last / settle - 1) * 100 else null
    }

    private fun rows(url: String): List<JSONObject> {
        val array = JSONArray(MarketSync.readPublicJson(url))
        return (0 until array.length()).mapNotNull { array.optJSONObject(it) }
    }
}

class ForecastJob : JobService() {
    private val worker = Executors.newSingleThreadExecutor()
    private var active: JobParameters? = null
    private var task: Future<*>? = null

    override fun onStartJob(params: JobParameters): Boolean {
        active = params
        task = worker.submit {
            runCatching { ForecastRuns.run(applicationContext) }
            Handler(Looper.getMainLooper()).post {
                if (active === params) {
                    active = null
                    jobFinished(params, false)
                    ForecastRuns.schedule(applicationContext, replace = true)
                }
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        JobDiagnostics.logStopped("ForecastJob", params)
        active = null
        task?.cancel(true)
        return true
    }

    override fun onDestroy() {
        worker.shutdownNow()
        super.onDestroy()
    }
}
