package app.globalmarketlab.mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class SyncLogin(val address: String, val username: String, val password: String)

class SavedSyncLogin(context: Context, profile: String = "sync") {
    private val preferences = context.getSharedPreferences("${profile}_login", Context.MODE_PRIVATE)
    private val keyName = "global-market-lab.$profile-login.v1"

    @Synchronized
    fun read(): SyncLogin? {
        val encrypted = preferences.getString("encrypted", null) ?: return null
        val parts = encrypted.split('.', limit = 2)
        val key = keyStore().getKey(keyName, null) as? SecretKey ?: return null
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)))
        val json = JSONObject(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)).toString(Charsets.UTF_8))
        return SyncLogin(json.getString("address"), json.getString("username"), json.getString("password"))
    }

    @Synchronized
    fun save(login: SyncLogin) {
        val key = keyStore().getKey(keyName, null) as? SecretKey
            ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
                init(KeyGenParameterSpec.Builder(keyName, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build())
                generateKey()
            }
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val json = JSONObject().put("address", login.address).put("username", login.username).put("password", login.password)
        val iv = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
        val value = Base64.encodeToString(cipher.doFinal(json.toString().toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
        check(preferences.edit().putString("encrypted", "$iv.$value").commit())
    }

    @Synchronized
    fun forget() {
        check(preferences.edit().remove("encrypted").commit())
        keyStore().deleteEntry(keyName)
    }

    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private companion object {
        const val TRANSFORMATION = "AES/GCM/NoPadding"
    }
}
