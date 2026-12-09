package app.globalmarketlab.mobile

import androidx.compose.foundation.ScrollState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch

/** 簡單確認對話框的規格（由 AppState 持有，ComposeApp 負責顯示）。 */
data class ConfirmSpec(
    val title: String,
    val detail: String,
    val onConfirm: () -> Unit,
)

/**
 * Compose 層的共用狀態橋接。
 *
 * MainActivity 的各頁狀態（page、focused、scoreMethod…）仍留在 MainActivity，
 * 已改為 `by mutableStateOf`，Compose 讀到就會自動重組。
 * 這裡只放導覽／重整／狀態列／確認框這種殼層狀態，以及捲動控制。
 */
class AppState(val activity: MainActivity) {
    /** 資料重整計數；舊版 render() 的等價物，legacy 頁靠它重建。 */
    var tick by mutableStateOf(0)
        private set

    /** 狀態列文字（舊版 status TextView 的等價物）。 */
    var status by mutableStateOf("")
        private set

    /** 待顯示的確認對話框；null 表示沒有。 */
    var confirm by mutableStateOf<ConfirmSpec?>(null)
        private set

    /** 是否顯示股票搜尋對話框（頂欄「搜尋」按鈕）。 */
    var showSearch by mutableStateOf(false)

    /** 內容區捲動狀態。 */
    val scrollState = ScrollState(0)

    private val scope = MainScope()

    /** 切換分頁（舊版 open() 的等價物）。 */
    internal fun open(section: Page) = activity.open(section)

    /** 資料已變，觸發重組／legacy 頁重建。 */
    fun refresh() {
        tick++
    }

    fun showStatus(message: String) {
        status = message
    }

    fun confirm(title: String, detail: String, onConfirm: () -> Unit) {
        confirm = ConfirmSpec(title, detail, onConfirm)
    }

    fun dismissConfirm() {
        confirm = null
    }

    /** 切換分頁時回到頂部。 */
    fun scrollToTop() {
        scope.launch { scrollState.scrollTo(0) }
    }
}
