package app.leitorpdf.android

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.view.Gravity
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.IntentCompat
import androidx.lifecycle.Observer
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkRequest
import java.io.File
import java.util.UUID
import kotlin.concurrent.thread

/**
 * Recebe os PDFs ("Abrir com" ou "Compartilhar"), copia para a pasta do app e
 * põe na fila de envio. Se o envio termina logo, abre o documento no navegador;
 * sem conexão, avisa que vai enviar depois.
 */
class ReceiveActivity : Activity() {

    private lateinit var message: TextView
    private val handler = Handler(Looper.getMainLooper())
    private var watching: UUID? = null
    private var unobserve: (() -> Unit)? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val settings = Settings(this)
        if (!settings.paired) {
            Toast.makeText(this, R.string.not_paired, Toast.LENGTH_LONG).show()
            startActivity(Intent(this, MainActivity::class.java))
            finish()
            return
        }
        val uris = urisFrom(intent)
        if (uris.isEmpty()) {
            finish()
            return
        }

        val padding = (24 * resources.displayMetrics.density).toInt()
        message = TextView(this).apply { text = getString(R.string.receiving); textSize = 16f }
        setContentView(
            LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(padding, padding, padding, padding)
                addView(ProgressBar(context), LinearLayout.LayoutParams(padding * 2, padding * 2))
                addView(message, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = padding / 2 })
            },
        )

        thread {
            val requests = uris.mapNotNull { copy(it) }.map { (file, name) -> UploadWorker.request(file, name) }
            runOnUiThread { start(requests, settings) }
        }
    }

    private fun urisFrom(intent: Intent): List<Uri> = when (intent.action) {
        Intent.ACTION_VIEW -> listOfNotNull(intent.data)
        Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
        Intent.ACTION_SEND_MULTIPLE ->
            IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.filterNotNull() ?: emptyList()
        else -> emptyList()
    }

    /** Copia o conteúdo enquanto a permissão de leitura dada pelo outro app ainda vale. */
    private fun copy(uri: Uri): Pair<File, String>? = runCatching {
        var name = contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) cursor.getString(0) else null
        } ?: uri.lastPathSegment ?: "Documento.pdf"
        name = name.substringAfterLast('/').ifBlank { "Documento.pdf" }
        val dir = File(filesDir, "pendentes/${UUID.randomUUID()}").apply { mkdirs() }
        val file = File(dir, name)
        contentResolver.openInputStream(uri)!!.use { input -> file.outputStream().use { input.copyTo(it, 1 shl 16) } }
        file to name
    }.getOrNull()

    private fun start(requests: List<WorkRequest>, settings: Settings) {
        if (requests.isEmpty()) {
            Toast.makeText(this, R.string.read_failed, Toast.LENGTH_LONG).show()
            finish()
            return
        }
        val first = requests.first()
        // Só o primeiro é acompanhado por esta tela; os outros avisam por notificação.
        UploadWorker.watched.add(first.id)
        watching = first.id
        val manager = WorkManager.getInstance(this)
        manager.enqueue(requests)

        val live = manager.getWorkInfoByIdLiveData(first.id)
        val observer = Observer<WorkInfo?> { info ->
            when (info?.state) {
                WorkInfo.State.SUCCEEDED -> {
                    stopWatching()
                    val id = info.outputData.getString(UploadWorker.KEY_DOC)
                    if (id != null) {
                        startActivity(Intent(Intent.ACTION_VIEW, settings.documentUrl(id)).addCategory(Intent.CATEGORY_BROWSABLE))
                    }
                    finish()
                }
                WorkInfo.State.FAILED -> {
                    stopWatching()
                    message.text = info.outputData.getString(UploadWorker.KEY_ERROR) ?: getString(R.string.send_failed)
                    handler.postDelayed({ finish() }, 3500)
                }
                else -> Unit
            }
        }
        live.observeForever(observer)
        unobserve = { live.removeObserver(observer) }

        // Sem rede, o envio fica esperando: avisa e deixa o resto com a notificação.
        handler.postDelayed({
            val state = live.value?.state
            if (state == WorkInfo.State.ENQUEUED || state == WorkInfo.State.BLOCKED) {
                stopWatching()
                message.text = getString(R.string.queued_offline)
                handler.postDelayed({ finish() }, 3000)
            }
        }, 6000)
    }

    private fun stopWatching() {
        val id = watching ?: return
        watching = null
        UploadWorker.watched.remove(id)
        unobserve?.invoke()
        unobserve = null
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        stopWatching()
        super.onDestroy()
    }
}
