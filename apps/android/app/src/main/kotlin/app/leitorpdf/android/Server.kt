package app.leitorpdf.android

import android.content.Context
import android.net.Uri
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest

/** Endereço do servidor e código do aparelho, guardados só neste app. */
class Settings(context: Context) {
    private val prefs = context.getSharedPreferences("pareamento", Context.MODE_PRIVATE)

    val server: String? get() = prefs.getString("servidor", null)
    val token: String? get() = prefs.getString("token", null)
    val paired: Boolean get() = server != null && token != null

    fun save(server: String, token: String) {
        prefs.edit().putString("servidor", server).putString("token", token).apply()
    }

    fun clear() {
        prefs.edit().clear().apply()
    }

    fun documentUrl(id: String): Uri = Uri.parse("$server/doc/$id")
}

/** Resposta do servidor: código HTTP e corpo. */
class Reply(val status: Int, val body: String) {
    val ok get() = status in 200..299
    fun documentId(): String = JSONObject(body).getJSONObject("document").getString("id")
    fun error(): String = runCatching { JSONObject(body).getString("error") }.getOrDefault("Erro $status")
}

/** Chamadas às rotas do aparelho (/api/device/...), autenticadas pelo token. */
class Server(private val base: String, private val token: String) {

    companion object {
        /** Normaliza o endereço digitado: sem barra no fim, com https:// se faltar o protocolo. */
        fun normalize(input: String): String {
            val trimmed = input.trim().trimEnd('/')
            return if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) trimmed else "https://$trimmed"
        }

        fun sha256(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buffer = ByteArray(1 shl 16)
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    digest.update(buffer, 0, read)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(it) }
        }
    }

    private fun open(path: String, method: String): HttpURLConnection {
        val connection = URL(base + path).openConnection() as HttpURLConnection
        connection.requestMethod = method
        connection.connectTimeout = 15_000
        connection.readTimeout = 120_000
        connection.setRequestProperty("Authorization", "Bearer $token")
        connection.setRequestProperty("Accept", "application/json")
        return connection
    }

    private fun read(connection: HttpURLConnection): Reply {
        try {
            val status = connection.responseCode
            val stream = if (status >= 400) connection.errorStream else connection.inputStream
            val body = stream?.bufferedReader()?.use { it.readText() } ?: ""
            return Reply(status, body)
        } finally {
            connection.disconnect()
        }
    }

    @Throws(IOException::class)
    fun ping(): Reply = read(open("/api/device/ping", "GET"))

    @Throws(IOException::class)
    fun findBySha(sha256: String): Reply = read(open("/api/device/documents/by-sha256/$sha256", "GET"))

    @Throws(IOException::class)
    fun upload(file: File, name: String): Reply {
        val connection = open("/api/device/documents?name=" + URLEncoder.encode(name, "UTF-8"), "POST")
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/pdf")
        connection.setFixedLengthStreamingMode(file.length())
        connection.outputStream.use { output -> file.inputStream().use { it.copyTo(output, 1 shl 16) } }
        return read(connection)
    }
}
