package app.globalmarketlab.mobile

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.URI
import java.util.Locale
import javax.net.ssl.HttpsURLConnection
import kotlin.math.roundToInt

internal object ForecastAi {
    fun credentials(context: Context) = SavedSyncLogin(context, "forecast-ai")

    fun validate(address: String, model: String, token: String): SyncLogin {
        val url = URI(address.trim())
        require(url.scheme == "https" && url.host != null && url.userInfo == null &&
            url.query == null && url.fragment == null && url.path.endsWith("/chat/completions")) {
            "請輸入完整 OpenAI 相容 HTTPS 端點（以 /chat/completions 結尾）。"
        }
        require(model.isNotBlank() && model.length <= 160) { "請輸入模型名稱。" }
        require(token.length <= 4096 && token.none { it.isISOControl() }) { "API 金鑰格式不正確。" }
        return SyncLogin(url.toASCIIString(), model.trim(), token)
    }

    fun estimate(context: Context, config: SyncLogin, bars: List<Bar>, market: ForecastInputs, windowDays: Int = 30): ForecastEstimate? {
        if (bars.size < 40) return null
        val model = validate(config.address, config.username, config.password)
        val url = URI(model.address).toURL()
        val connection = url.openConnection() as HttpsURLConnection
        try {
            SavedSyncTrust(context).socketFactory(url)?.let { connection.sslSocketFactory = it }
            connection.requestMethod = "POST"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 10_000
            connection.readTimeout = 35_000
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            if (model.password.isNotBlank()) connection.setRequestProperty("Authorization", "Bearer ${model.password}")
            val payload = JSONObject().put("model", model.username).put("messages", JSONArray()
                .put(JSONObject().put("role", "user").put("content", publicPrompt(bars, market, windowDays))))
                .toString().toByteArray(Charsets.UTF_8)
            connection.setFixedLengthStreamingMode(payload.size)
            connection.outputStream.use { it.write(payload) }
            if (connection.responseCode != 200) return null
            val data = connection.inputStream.use { input ->
                val bytes = ByteArrayOutputStream()
                val buffer = ByteArray(4096)
                while (true) {
                    val size = input.read(buffer)
                    if (size < 0) break
                    require(bytes.size() + size <= 256 * 1024)
                    bytes.write(buffer, 0, size)
                }
                JSONObject(bytes.toString(Charsets.UTF_8.name()))
            }
            val body = data.getJSONArray("choices").getJSONObject(0).getJSONObject("message")
                .getString("content").trim().removePrefix("```json").removePrefix("```").removeSuffix("```").trim()
            val result = JSONObject(body)
            val probability = result.getDouble("probability")
            val rationale = result.getString("rationale").trim()
            if (!probability.isFinite() || probability !in 0.0..100.0 || rationale.isBlank()) return null
            return ForecastEstimate((probability.coerceIn(5.0, 95.0) * 10).roundToInt() / 10.0, rationale.take(1000))
        } finally {
            connection.disconnect()
        }
    }

    internal fun publicPrompt(bars: List<Bar>, market: ForecastInputs, windowDays: Int = 30): String {
        val closes = bars.map { it.close }
        return buildString {
            appendLine("依下列加權股價指數歷史序列及公開市場資料，以序列分析估計下一個交易日上漲機率。")
            appendLine("僅輸出 JSON，欄位 probability 為 0 到 100 的數字，rationale 是一至兩句繁體中文依據。不要給投資建議。")
            appendLine("日期 收盤 漲跌% K D RSI MACD柱 MA5 MA20")
            for (index in maxOf(1, bars.size - windowDays) until bars.size) {
                val today = bars[index]
                val change = (today.close / bars[index - 1].close - 1) * 100
                val indicators = ForecastEngine.indicators(closes.subList(0, index + 1))
                appendLine("${today.date} ${fmt(today.close)} ${fmt(change)} ${fmt(indicators?.k)} " +
                    "${fmt(indicators?.d)} ${fmt(indicators?.rsi)} ${fmt(indicators?.histogram)} " +
                    "${fmt(indicators?.ma5)} ${fmt(indicators?.ma20)}")
            }
            appendLine("外資＋投信買賣超（億元）${fmt(market.foreignYi)}")
            appendLine("融資增減（張）${fmt(market.marginLots)}")
            appendLine("台指期夜盤（%）${fmt(market.night)}")
            appendLine("美股三大指數平均（%）${fmt(market.us)} · 日經（%）${fmt(market.japan)} · KOSPI（%）${fmt(market.korea)}")
        }
    }

    private fun fmt(value: Double?) = value?.let { String.format(Locale.ROOT, "%.2f", it) } ?: "未取得"
}
