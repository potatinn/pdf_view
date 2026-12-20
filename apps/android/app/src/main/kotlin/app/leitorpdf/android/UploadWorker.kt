package app.leitorpdf.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * Envia um PDF guardado na pasta do app. Sem conexão, o WorkManager espera a
 * rede voltar e tenta de novo. Se ninguém estiver olhando a tela, avisa por
 * notificação quando terminar.
 */
class UploadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

    companion object {
        const val KEY_PATH = "caminho"
        const val KEY_NAME = "nome"
        const val KEY_DOC = "documento"
        const val KEY_ERROR = "erro"
        private const val CHANNEL = "envios"

        /** Envios acompanhados pela tela de recebimento (ela mesma abre o documento). */
        val watched: MutableSet<UUID> = java.util.Collections.synchronizedSet(mutableSetOf())

        fun request(file: File, name: String) = OneTimeWorkRequestBuilder<UploadWorker>()
            .setInputData(workDataOf(KEY_PATH to file.absolutePath, KEY_NAME to name))
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
    }

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val settings = Settings(applicationContext)
        val file = File(inputData.getString(KEY_PATH) ?: return@withContext Result.failure())
        val name = inputData.getString(KEY_NAME) ?: file.name
        if (!file.exists()) return@withContext Result.failure()
        if (!settings.paired) return@withContext fail(file, name, applicationContext.getString(R.string.not_paired), keep = true)

        val server = Server(settings.server!!, settings.token!!)
        try {
            val found = server.findBySha(Server.sha256(file))
            val reply = if (found.status == 404) server.upload(file, name) else found
            when {
                reply.ok -> {
                    val id = reply.documentId()
                    discard(file)
                    if (id.isNotEmpty() && !watched.contains(this@UploadWorker.id)) notifyDone(name, id, settings)
                    Result.success(workDataOf(KEY_DOC to id))
                }
                // Aparelho revogado: o arquivo fica guardado até parear de novo.
                reply.status == 401 -> fail(file, name, applicationContext.getString(R.string.revoked), keep = true)
                reply.status >= 500 || reply.status == 429 -> Result.retry()
                else -> fail(file, name, reply.error(), keep = false)
            }
        } catch (e: IOException) {
            Result.retry()
        }
    }

    /** Apaga o arquivo e a pasta própria dele. */
    private fun discard(file: File) {
        file.delete()
        file.parentFile?.delete()
    }

    private fun fail(file: File, name: String, message: String, keep: Boolean): Result {
        if (!keep) discard(file)
        if (!watched.contains(id)) notify(name, message, null)
        return Result.failure(workDataOf(KEY_ERROR to message))
    }

    private fun notifyDone(name: String, id: String, settings: Settings) {
        val open = Intent(Intent.ACTION_VIEW, settings.documentUrl(id)).addCategory(Intent.CATEGORY_BROWSABLE)
        val pending = PendingIntent.getActivity(
            applicationContext, id.hashCode(), open,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        notify(name, applicationContext.getString(R.string.sent_tap_to_open), pending)
    }

    // A permissão é conferida logo no início.
    @SuppressLint("MissingPermission")
    private fun notify(title: String, text: String, intent: PendingIntent?) {
        val context = applicationContext
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.channel_uploads), NotificationManager.IMPORTANCE_DEFAULT),
        )
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(text)
            .setAutoCancel(true)
            .setContentIntent(intent)
            .build()
        NotificationManagerCompat.from(context).notify(title.hashCode(), notification)
    }
}
