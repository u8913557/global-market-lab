package app.globalmarketlab.mobile

import android.app.job.JobParameters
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
}
