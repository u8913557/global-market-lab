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
import java.time.LocalDate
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
 *   若檢查點被觸發，run 內部會因 0050 報價非當日而整點不執行、連快照
 *   都不寫（a46），不會用舊價寫入錯誤的檢查點。
 * - 訊號燈每日寫入（a42）：同一支 Job 兼跑，不另開 Job（JobScheduler
 *   週期間隔下限 15 分鐘，另開一支 Job 也只能 15 分鐘檢查一次，且要多
 *   一個 Manifest service 與排程入口）。美股 05:45–06:45、台股
 *   14:05–15:05 台北時間各跑一次（60 分鐘寬限，與檢查點同一寫法），
 *   每天每市場最多跑一次（SharedPreferences 記最後執行日）；寫入
 *   signal_lights，INSERT OR IGNORE 保證同日不覆寫。美股週五收盤是
 *   台北週六清晨，故燈號檢查放在週末守門之前，週六 05:45 那班才跑
 *   得到；台股只在平日跑。
 * - 型態與背離掃描每日寫入（a58）：同一支 Job 兼跑，與台股燈號同一
 *   14:05–15:05 時段（執行日分開記，任一邊失敗不擋另一邊）；寫入
 *   pattern_signals，INSERT OR IGNORE 保證同日不覆寫。
 * - ETF 成分股每月更新（a74）：同一支 Job 兼跑，每月 2 日（或距上次
 *   抓取滿 30 天）抓取 14 檔投信官網／CMoney 持股明細，寫入
 *   etf_constituents；當月至少一檔成功才記執行月，否則隔日再試。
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
        val store = MarketStore.get(context)
        val messages = mutableListOf<String>()
        // 燈號每日寫入先跑：美股週五收盤落在台北週六清晨，週末守門在後面，
        // 週六 05:45 那班才不會被擋掉；台股只在平日跑。
        val lightMessage = runSignalLightsIfDue(context, store, now.toLocalTime(), today)
        if (lightMessage.isNotBlank()) messages.add(lightMessage)
        // 型態與背離掃描每日寫入（a58）：與台股燈號同一 14:05 時段、同一支
        // Job 兼跑（見 runPatternScanIfDue）；台股只在平日跑。
        val patternMessage = runPatternScanIfDue(context, store, now.toLocalTime(), today)
        if (patternMessage.isNotBlank()) messages.add(patternMessage)
        // ETF 成分股每月更新（a74；Space refreshEtfConstituents 的月排程）：
        // 每月 2 日（或距上次抓取滿 30 天）由同一支 Job 兼跑；逐檔失敗不擋
        // 其他工作，當月至少一檔成功才記執行月，否則隔日再試。
        val etfMessage = runEtfConstituentsIfDue(context, store, today)
        if (etfMessage.isNotBlank()) messages.add(etfMessage)
        if (today.dayOfWeek.value > 5) return messages.joinToString(" ").ifEmpty { "今日非交易日，不執行檢查點。" }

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
        return messages.joinToString(" ").ifEmpty { "目前不在檢查點或週記錄時段。" }
    }

    /**
     * 訊號燈每日寫入（美股 05:45、台股 14:05 台北時間，各 60 分鐘寬限）。
     * 每天每市場最多跑一次（最後執行日記在 SharedPreferences）；寫入
     * 本身也是冪等的（signal_lights 主鍵＋INSERT OR IGNORE，同日不覆寫）。
     * 抓不到 Yahoo 日線時不記執行日，下一班 15 分鐘後再試一次；寫入 0 筆
     * 可能是當日燈號已由開頁「更新燈號」寫過，仍算已執行。
     */
    private fun runSignalLightsIfDue(
        context: Context,
        store: MarketStore,
        time: LocalTime,
        today: LocalDate,
    ): String {
        val prefs = MarketSync.preferences(context)
        val messages = mutableListOf<String>()
        if (time >= LocalTime.of(5, 45) && time < LocalTime.of(6, 45)) {
            val key = "signal_light_last_us_day"
            if (prefs.getString(key, null) != today.toString()) {
                val inserted = runCatching { SignalLights.updateDaily(store, SignalLights.MARKET_US) }
                val message = inserted.fold(
                    onSuccess = {
                        prefs.edit().putString(key, today.toString()).apply()
                        "美股燈號已更新（寫入 $it 筆歷史）。"
                    },
                    onFailure = { "美股燈號更新失敗，下一班再試。" },
                )
                messages.add(message)
            }
        }
        if (today.dayOfWeek.value <= 5 && time >= LocalTime.of(14, 5) && time < LocalTime.of(15, 5)) {
            val key = "signal_light_last_tw_day"
            if (prefs.getString(key, null) != today.toString()) {
                val inserted = runCatching { SignalLights.updateDaily(store, SignalLights.MARKET_TW) }
                val message = inserted.fold(
                    onSuccess = {
                        prefs.edit().putString(key, today.toString()).apply()
                        "台股燈號已更新（寫入 $it 筆歷史）。"
                    },
                    onFailure = { "台股燈號更新失敗，下一班再試。" },
                )
                messages.add(message)
            }
        }
        return messages.joinToString(" ")
    }

    /**
     * 型態與背離掃描每日寫入（a58；Space updatePatternScan 的 Android
     * 等價物）：台股 14:05–15:05 台北時間、平日跑一次（60 分鐘寬限，
     * 與台股燈號同一寫法），每天最多跑一次（最後執行日記在
     * SharedPreferences）；寫入 pattern_signals，INSERT OR IGNORE
     * 保證同日不覆寫。與燈號分開記執行日，任一邊失敗不擋另一邊；
     * 抓不到 Yahoo 日線時不記執行日，下一班 15 分鐘後再試一次。
     * 燈號與掃描抓同一批 Yahoo 日線，YahooBarStore 10 分鐘快取會
     * 讓第二趟共用第一趟的結果，不會重抓。
     */
    private fun runPatternScanIfDue(
        context: Context,
        store: MarketStore,
        time: LocalTime,
        today: LocalDate,
    ): String {
        if (today.dayOfWeek.value > 5) return ""
        if (time < LocalTime.of(14, 5) || time >= LocalTime.of(15, 5)) return ""
        val prefs = MarketSync.preferences(context)
        val key = "pattern_scan_last_tw_day"
        if (prefs.getString(key, null) == today.toString()) return ""
        val inserted = runCatching { PatternScan.updateDaily(store) }
        return inserted.fold(
            onSuccess = {
                prefs.edit().putString(key, today.toString()).apply()
                "型態與背離掃描已更新（寫入 $it 筆歷史）。"
            },
            onFailure = { "型態與背離掃描更新失敗，下一班再試。" },
        )
    }

    /**
     * ETF 成分股每月更新（a74；Space refreshEtfConstituents 的月排程）：
     * 每月 2 日（或距上次抓取滿 30 天）由同一支 Job 兼跑，執行月記在
     * SharedPreferences；當月至少一檔成功才記執行月，否則隔日再試。
     * 抓取本身逐檔回報，失敗檔舊快照保留，不影響其他工作。
     */
    private fun runEtfConstituentsIfDue(context: Context, store: MarketStore, today: LocalDate): String {
        val prefs = MarketSync.preferences(context)
        val key = "etf_constituents_last_month"
        val lastMonth = prefs.getString(key, null)
        if (!EtfConstituents.isMonthlyDue(store, today, lastMonth)) return ""
        val result = runCatching { EtfConstituents.refreshAll(store) }
        return result.fold(
            onSuccess = {
                if (it.succeeded.isNotEmpty()) {
                    prefs.edit().putString(key, "%04d-%02d".format(today.year, today.monthValue)).apply()
                }
                "ETF 成分股每月更新：${it.message()}"
            },
            onFailure = { "ETF 成分股每月更新失敗，隔日再試。" },
        )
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
