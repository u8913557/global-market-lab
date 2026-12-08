package app.globalmarketlab.mobile

import android.content.Context
import android.util.Base64
import org.json.JSONObject
import java.net.URI
import javax.net.ssl.HttpsURLConnection

class SnapshotSync(context: Context, address: String, user: String, password: String) {
    private val store = MarketStore.get(context)
    private val trust = SavedSyncTrust(context)
    private val url = endpoint(address)
    private val auth = "Basic " + Base64.encodeToString("$user:$password".toByteArray(), Base64.NO_WRAP)
    fun synchronize(discardHoldingChanges: Boolean = false) = synchronized(MarketSync) {
        val endpoint = url.toExternalForm()
        require(store.syncServer()?.let { it == endpoint } != false) { "此資料庫已與另一台伺服器配對。" }
        require(request("GET").optBoolean("holdingFees")) { "伺服器尚未支援含手續費的持股同步，請先更新 self-hosted。" }
        val response = request("PUT", store.pendingPersonal(!discardHoldingChanges))
        store.applyPersonal(endpoint, response)
    }

    private fun request(method: String, body: JSONObject? = null): JSONObject {
        val connection = url.openConnection() as HttpsURLConnection
        try {
            trust.socketFactory(url)?.let { connection.sslSocketFactory = it }
            connection.requestMethod = method
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 10_000
            connection.readTimeout = 20_000
            connection.setRequestProperty("Authorization", auth)
            connection.setRequestProperty("Accept", "application/json")
            if (body != null) {
                val bytes = body.toString().toByteArray()
                require(bytes.size <= 1024 * 1024) { "同步請求超過伺服器的 1 MB 限制。" }
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.setFixedLengthStreamingMode(bytes.size)
                connection.outputStream.use { it.write(bytes) }
            }
            when (val status = connection.responseCode) {
                200 -> return connection.inputStream.bufferedReader().use { JSONObject(it.readText()) }
                401 -> error("帳號或密碼不正確。")
                403 -> error("請在 self-hosted 設定 APP_PASSWORD。")
                404 -> error("伺服器沒有 Android 同步端點，請更新 self-hosted。")
                409 -> error("同一筆持股在兩端有變更。手機編輯已保留。可改用伺服器持股後，再重新編輯。")
                else -> error("同步失敗（HTTP $status）。")
            }
        } finally {
            connection.disconnect()
        }
    }

    companion object {
        fun endpoint(address: String) = URI(address.trim().trimEnd('/') + "/sync/personal").also {
            require(it.scheme == "https" && it.host != null && it.userInfo == null &&
                it.query == null && it.fragment == null) { "請輸入 HTTPS 伺服器網址。" }
        }.toURL()
    }
}
