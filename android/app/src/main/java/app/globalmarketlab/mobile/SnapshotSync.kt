package app.globalmarketlab.mobile

import android.content.Context
import android.util.Base64
import org.json.JSONObject
import java.net.URI
import javax.net.ssl.HttpsURLConnection

class SnapshotSync(context: Context, address: String, user: String, password: String) {
    private val store = MarketStore.get(context)
    private val prefs = MarketSync.preferences(context)
    private val url = URI(address.trim().trimEnd('/') + "/sync/android").also {
        require(it.scheme == "https" && it.host != null && it.userInfo == null &&
            it.query == null && it.fragment == null) { "請輸入 HTTPS 伺服器網址。" }
    }.toURL()
    private val auth = "Basic " + Base64.encodeToString("$user:$password".toByteArray(), Base64.NO_WRAP)
    private val revisionKey = "sync_revision:" + url.toExternalForm()

    fun download() = synchronized(MarketSync) {
        val response = request("GET")
        require(!response.isNull("payload")) { "伺服器還沒有 Android 快照。" }
        val snapshot = response.getJSONObject("payload")
        store.restore(snapshot)
        val editor = prefs.edit().putLong(revisionKey, response.getLong("revision"))
        if (snapshot.isNull("paperSince")) editor.remove("paper_since")
        else editor.putString("paper_since", snapshot.getString("paperSince"))
        check(editor.commit()) { "無法儲存同步設定。" }
    }

    fun upload() = synchronized(MarketSync) {
        val revision = prefs.getLong(revisionKey, 0)
        val body = JSONObject().put("revision", revision)
            .put("payload", store.snapshot(prefs.getString("paper_since", null)))
        val response = request("PUT", body)
        check(prefs.edit().putLong(revisionKey, response.getLong("revision")).commit()) {
            "未能儲存同步版本，請先下載再繼續。"
        }
    }

    private fun request(method: String, body: JSONObject? = null): JSONObject {
        val connection = url.openConnection() as HttpsURLConnection
        try {
            connection.requestMethod = method
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 10_000
            connection.readTimeout = 20_000
            connection.setRequestProperty("Authorization", auth)
            connection.setRequestProperty("Accept", "application/json")
            if (body != null) {
                val bytes = body.toString().toByteArray()
                require(bytes.size <= 1024 * 1024) { "快照超過目前伺服器的 1 MB 限制。" }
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
                409 -> error("伺服器已有其他版本。請先下載，避免覆蓋資料。")
                else -> error("同步失敗（HTTP $status）。")
            }
        } finally {
            connection.disconnect()
        }
    }
}
