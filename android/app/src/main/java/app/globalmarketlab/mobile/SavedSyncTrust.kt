package app.globalmarketlab.mobile

import android.content.Context
import android.util.Base64
import java.io.ByteArrayInputStream
import java.net.URL
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.Locale
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManagerFactory

class SavedSyncTrust(context: Context) {
    private val preferences = context.getSharedPreferences("sync_trust", Context.MODE_PRIVATE)

    fun save(endpoint: URL, bytes: ByteArray) {
        val certificate = readCa(bytes)
        check(preferences.edit().putString(scope(endpoint),
            Base64.encodeToString(certificate.encoded, Base64.NO_WRAP)).commit())
    }

    fun contains(endpoint: URL) = preferences.contains(scope(endpoint))

    fun forget(endpoint: URL) {
        check(preferences.edit().remove(scope(endpoint)).commit())
    }

    fun socketFactory(endpoint: URL): SSLSocketFactory? {
        val stored = preferences.getString(scope(endpoint), null) ?: return null
        val certificate = readCa(Base64.decode(stored, Base64.NO_WRAP))
        val authorized = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null)
            setCertificateEntry("self-hosted", certificate)
        }
        val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
        trust.init(authorized)
        return SSLContext.getInstance("TLS").apply { init(null, trust.trustManagers, null) }.socketFactory
    }

    private fun scope(endpoint: URL): String {
        require(endpoint.protocol == "https")
        val port = if (endpoint.port == -1) endpoint.defaultPort else endpoint.port
        return endpoint.host.lowercase(Locale.ROOT) + ":" + port
    }

    private fun readCa(bytes: ByteArray): X509Certificate {
        require(bytes.isNotEmpty() && bytes.size <= 65_536) { "憑證檔須小於 64 KB。" }
        val certificate = CertificateFactory.getInstance("X.509")
            .generateCertificate(ByteArrayInputStream(bytes)) as X509Certificate
        require(certificate.basicConstraints >= 0) { "請選擇自架 HTTPS 的 CA 憑證檔。" }
        certificate.checkValidity()
        return certificate
    }
}
