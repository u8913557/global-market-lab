package app.globalmarketlab.mobile

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Handler
import android.os.Looper
import java.time.DayOfWeek
import java.time.LocalTime
import java.util.concurrent.Executors
import java.util.concurrent.Future

/**
 * 模擬交易檢查點的背景自動執行（JobScheduler）。
 *
 * - 檢查點時段 09:05／12:10／13:20（台北時間，僅交易日）與預測鎖定
 *   時段（21:30／07:30）不同，故另排一支 JobService，不共用 ForecastJob。
 * - JobScheduler 週期間隔下限為 15 分鐘：每 15 分鐘檢查一次，落在檢查點
 *   時段（檢查點起算 60 分鐘寬限內）且該檢查點尚未執行時，才呼叫
 *   [SimCheckpointRunner.run]；冪等由既有的 [MarketStore.simCheckpointDone]
 *   保證（run 內部也會再檢查一次）。
 * - 週五 21:35 後：若本週方法六個股週預測尚未記錄，呼叫既有的每週記錄
 *   函數（[StockWeeklyScores.predictBothWindows] +
 *   [MarketStore.recordStockWeeklyPredictions]，與 Scores 頁手動
 *   「記錄本週個股週預測並驗收」同一條呼叫鏈）執行一次；寫入邏輯本身
 *   是 INSERT OR IGNORE，本週已記過不會重複寫入。
 * - 假日：App 內沒有可共用的假日表（ForecastRuns 的休市表是 private，
 *   且任務規定不動 ForecastRuns.kt），故這裡只判斷週六日；國定假日當天
 *   若檢查點被觸發，run 內部會因無新收盤行情而自然不交易（0050 無報價
 *   時不執行、不標記已執行），不會寫入錯誤的檢查點。
 */
internal object SimCheckpointJobs {
    private const val JOB = 580
    private const val PERIOD_MILLIS = 15L * 60 * 1000
    /** 檢查點時段寬限：Job 每 15 分鐘才檢查一次，超過此寬限視為錯過，不補跑。 */
    private const val GRACE_MINUTES = 60L

    fun schedule(context: Context, replace: Boolean = false) {
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (!MarketSync.preferences(context).getBoolean("background", true)) {
            scheduler.cancel(JOB)
            return
        }
        if (!replace && scheduler.getPendingJob(JOB) != null) return
        scheduler.schedule(JobInfo.Builder(JOB, ComponentName(context, SimCheckpointJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPeriodic(PERIOD_MILLIS)
            .setPersisted(true)
            .build())
    }

    /**
     * 本次檢查：到期的檢查點跑一次；週五 21:35 後本週方法六個股週預測
     * 未記錄時記錄一次。回傳一句狀態訊息（供除錯／日誌用）。
     */
    fun run(context: Context): String {
        val now = taipeiNow()
        val today = now.toLocalDate()
        if (today.dayOfWeek.value > 5) return "今日非交易日，不執行檢查點。"
        val store = MarketStore.get(context)
        val messages = mutableListOf<String>()
        val due = dueCheckpoint(now.toLocalTime())
        if (due != null) {
            if (store.simCheckpointDone(today, due)) {
                messages.add("今日 ${due.label} 檢查點已執行過，不重複執行。")
            } else {
                messages.add(SimCheckpointRunner.run(context, store))
            }
        }
        if (today.dayOfWeek == DayOfWeek.FRIDAY && now.toLocalTime() >= LocalTime.of(21, 35)) {
            messages.add(recordWeeklyPredictions(store))
        }
        return messages.ifEmpty { "目前不在檢查點或週記錄時段。" }.joinToString(" ")
    }

    /**
     * 落在檢查點時段內（起算 60 分鐘寬限）的檢查點；時段外回傳 null。
     * 寬限窗互不重疊（09:05–10:05、12:10–13:10、13:20–14:20），且與
     * [SimCheckpointRunner.currentCheckpoint] 的判定一致，run 內部
     * 重算的檢查點一定等於這裡回傳的 due。
     */
    private fun dueCheckpoint(time: LocalTime): SimAccounts.SimCheckpoint? {
        val start = when {
            time >= LocalTime.of(13, 20) -> SimAccounts.SimCheckpoint.C1320
            time >= LocalTime.of(12, 10) -> SimAccounts.SimCheckpoint.C1210
            time >= LocalTime.of(9, 5) -> SimAccounts.SimCheckpoint.C0905
            else -> null
        } ?: return null
        val slotStart = when (start) {
            SimAccounts.SimCheckpoint.C0905 -> LocalTime.of(9, 5)
            SimAccounts.SimCheckpoint.C1210 -> LocalTime.of(12, 10)
            SimAccounts.SimCheckpoint.C1320 -> LocalTime.of(13, 20)
        }
        return if (time < slotStart.plusMinutes(GRACE_MINUTES)) start else null
    }

    /**
     * 方法六個股週預測每週記錄：與 Scores 頁手動入口同一條呼叫鏈
     *（持股＋觀察名單＋美股觀察；兩個窗口；記錄後驗收上週）。
     * 冪等：目標週五晚於今日的紀錄已存在時，表示本週已記過，不再重記；
     * 即使重複呼叫，recordStockWeeklyPredictions 的 INSERT OR IGNORE
     *（主鍵 code／target_friday／window_days）也不會重複寫入。
     */
    private fun recordWeeklyPredictions(store: MarketStore): String {
        val today = taipeiToday()
        val alreadyRecorded = store.stockWeeklyOutcomes()
            .any { it.targetFriday > today }
        if (alreadyRecorded) return "本週個股週預測已記錄過，不重複記錄。"
        val weeklyParams = store.methodParams()[MethodParams.MethodKey.WEEKLY]
            ?: MethodParams.defaults(MethodParams.MethodKey.WEEKLY)
        val codes = buildSet {
            store.holdings().forEach { add(it.code) }
            store.watchlist().forEach { add(it.code) }
            StockHistory.US_WATCH.forEach { (symbol, _) -> add(symbol) }
        }.sorted()
        var recorded = 0
        val barsByCode = mutableMapOf<String, List<Bar>>()
        for (code in codes) {
            val bars = store.stockBars(code)
            barsByCode[code] = bars
            recorded += store.recordStockWeeklyPredictions(
                StockWeeklyScores.predictBothWindows(code, bars, weeklyParams))
        }
        val graded = store.gradeStockWeeklyPredictions(barsByCode, weeklyParams["flatBand"] ?: 0.3)
        return "已記錄 $recorded 筆本週個股週預測，驗收 $graded 筆上週預測。"
    }
}

class SimCheckpointJob : JobService() {
    private val worker = Executors.newSingleThreadExecutor()
    private var active: JobParameters? = null
    private var task: Future<*>? = null

    override fun onStartJob(params: JobParameters): Boolean {
        active = params
        task = worker.submit {
            runCatching { SimCheckpointJobs.run(applicationContext) }
            Handler(Looper.getMainLooper()).post {
                if (active === params) {
                    active = null
                    jobFinished(params, false)
                }
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        JobDiagnostics.logStopped("SimCheckpointJob", params)
        active = null
        task?.cancel(true)
        return true
    }

    override fun onDestroy() {
        worker.shutdownNow()
        super.onDestroy()
    }
}
