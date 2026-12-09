package app.globalmarketlab.mobile

import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.content.Context
import android.os.Build
import android.util.Log

/**
 * Android 16 背景工作診斷（JobScheduler）。
 *
 * Android 16 起背景工作的執行配額按待機桶（standby bucket）、前景狀態與前景服務
 * 併行數收緊；官方建議以 JobParameters.getStopReason()（API 31+）記錄工作被系統
 * 停止的原因，便於日後判斷是配額、待機或裝置狀態造成。新增的停止原因
 * STOP_REASON_TIMEOUT_ABANDONED（API 36）表示 JobParameters 被回收、
 * 工作未呼叫 jobFinished 即被放棄——這是 Android 16 的新行為。
 * （本檔案只寫 Logcat，不影響任何商業邏輯。）
 */
internal object JobDiagnostics {
    /** 把停止原因代碼翻成可讀文字；API 31 以下系統不提供原因，顯示未知。 */
    fun stopReasonName(params: JobParameters): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return "未知（API 31 以下不提供）"
        return when (params.stopReason) {
            JobParameters.STOP_REASON_CANCELLED_BY_APP -> "CANCELLED_BY_APP"
            JobParameters.STOP_REASON_PREEMPT -> "PREEMPT"
            JobParameters.STOP_REASON_TIMEOUT -> "TIMEOUT"
            JobParameters.STOP_REASON_TIMEOUT_ABANDONED -> "TIMEOUT_ABANDONED"
            JobParameters.STOP_REASON_DEVICE_STATE -> "DEVICE_STATE"
            JobParameters.STOP_REASON_CONSTRAINTS_NOT_SATISFIED -> "CONSTRAINTS_NOT_SATISFIED"
            JobParameters.STOP_REASON_QUOTA -> "QUOTA"
            JobParameters.STOP_REASON_BACKGROUND_RESTRICTION -> "BACKGROUND_RESTRICTION"
            JobParameters.STOP_REASON_APP_STANDBY -> "APP_STANDBY"
            JobParameters.STOP_REASON_USER -> "USER"
            JobParameters.STOP_REASON_SYSTEM -> "SYSTEM"
            JobParameters.STOP_REASON_DEVICE_IDLE -> "DEVICE_IDLE"
            else -> "未知（${params.stopReason}）"
        }
    }

    /** 在 onStopJob 時記一筆 Logcat，方便日後查背景工作為何被停。 */
    fun logStopped(tag: String, params: JobParameters) {
        Log.w(tag, "背景工作被系統停止：${stopReasonName(params)}")
    }

    /**
     * Android 16 新增 API：查詢背景工作待執行的原因歷史。
     * getPendingJobReasonsHistory(jobId)（API 36）回傳最近數筆待執行原因，
     * 每筆含時間戳與 PENDING_JOB_REASON_* 原因陣列；只取最新一筆的原因顯示。
     * API 36 以下回傳空字串（呼叫端不顯示）。無待執行紀錄時亦回傳空字串。
     */
    fun pendingSummary(context: Context): String {
        if (Build.VERSION.SDK_INT < 36) return ""
        val scheduler = context.getSystemService(JobScheduler::class.java) ?: return ""
        // 工作 ID 與各排程檔的私有常數一致：MarketSync.JOB_ID=500、ForecastRuns.JOB=570、
        // SimCheckpointJob.JOB=580（改 ID 時須同步更新此處）。
        val jobs = listOf("行情同步" to 500, "預測鎖定" to 570, "模擬檢查點" to 580)
        val lines = mutableListOf<String>()
        for ((label, id) in jobs) {
            val history = runCatching { scheduler.getPendingJobReasonsHistory(id) }.getOrNull().orEmpty()
            val latest = history.lastOrNull() ?: continue
            val reasons = latest.pendingJobReasons
                .map { pendingReasonName(it) }
                .distinct()
                .joinToString("、")
            if (reasons.isNotEmpty()) lines.add("$label：$reasons")
        }
        return lines.joinToString("\n")
    }

    /** 把待執行原因代碼翻成簡短中文；未列出的以代碼顯示。 */
    private fun pendingReasonName(code: Int): String = when (code) {
        JobScheduler.PENDING_JOB_REASON_UNDEFINED -> "就緒"
        JobScheduler.PENDING_JOB_REASON_APP -> "App 限制"
        JobScheduler.PENDING_JOB_REASON_APP_STANDBY -> "待機桶"
        JobScheduler.PENDING_JOB_REASON_BACKGROUND_RESTRICTION -> "背景限制"
        JobScheduler.PENDING_JOB_REASON_CONSTRAINT_BATTERY_NOT_LOW -> "需電量不低"
        JobScheduler.PENDING_JOB_REASON_CONSTRAINT_CHARGING -> "需充電中"
        JobScheduler.PENDING_JOB_REASON_CONSTRAINT_CONNECTIVITY -> "需連網"
        JobScheduler.PENDING_JOB_REASON_CONSTRAINT_CONTENT_TRIGGER -> "內容觸發"
        JobScheduler.PENDING_JOB_REASON_CONSTRAINT_DEADLINE -> "截止期限"
        JobScheduler.PENDING_JOB_REASON_CONSTRAINT_DEVICE_IDLE -> "需裝置閒置"
        JobScheduler.PENDING_JOB_REASON_CONSTRAINT_MINIMUM_LATENCY -> "最短延遲"
        JobScheduler.PENDING_JOB_REASON_CONSTRAINT_PREFETCH -> "預取"
        JobScheduler.PENDING_JOB_REASON_CONSTRAINT_STORAGE_NOT_LOW -> "需儲存空間充足"
        JobScheduler.PENDING_JOB_REASON_DEVICE_STATE -> "裝置狀態"
        JobScheduler.PENDING_JOB_REASON_EXECUTING -> "執行中"
        JobScheduler.PENDING_JOB_REASON_INVALID_JOB_ID -> "無效工作 ID"
        JobScheduler.PENDING_JOB_REASON_JOB_SCHEDULER_OPTIMIZATION -> "系統排程優化"
        JobScheduler.PENDING_JOB_REASON_QUOTA -> "配額"
        JobScheduler.PENDING_JOB_REASON_USER -> "使用者暫停"
        else -> "未知（$code）"
    }
}
