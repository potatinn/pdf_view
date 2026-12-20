package app.leitorpdf.android

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.work.WorkManager
import java.io.File
import java.io.IOException
import kotlin.concurrent.thread

/**
 * Pareamento: o endereço do servidor e o código do aparelho, digitados ou
 * recebidos pelo link leitorpdf://parear?servidor=...&token=... gerado no site.
 */
class MainActivity : Activity() {

    private lateinit var settings: Settings
    private lateinit var status: TextView
    private lateinit var serverInput: EditText
    private lateinit var tokenInput: EditText
    private lateinit var pairButton: Button
    private lateinit var openButton: Button
    private lateinit var unpairButton: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        settings = Settings(this)
        buildUi()
        refresh()
        handle(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    private fun handle(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme != "leitorpdf" || data.host != "parear") return
        serverInput.setText(data.getQueryParameter("servidor") ?: "")
        tokenInput.setText(data.getQueryParameter("token") ?: "")
        pair()
    }

    private fun buildUi() {
        val dp = resources.displayMetrics.density
        val gap = (16 * dp).toInt()
        fun text(value: String, size: Float = 15f) = TextView(this).apply { text = value; textSize = size }
        fun spaced(view: View) = view.apply {
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
                .apply { topMargin = gap }
        }

        status = text("", 16f)
        serverInput = EditText(this).apply {
            hint = getString(R.string.server_hint)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            isSingleLine = true
        }
        tokenInput = EditText(this).apply {
            hint = getString(R.string.token_hint)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            isSingleLine = true
        }
        pairButton = Button(this).apply { text = getString(R.string.pair); setOnClickListener { pair() } }
        openButton = Button(this).apply {
            text = getString(R.string.open_library)
            setOnClickListener {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(settings.server)).addCategory(Intent.CATEGORY_BROWSABLE))
            }
        }
        unpairButton = Button(this).apply {
            text = getString(R.string.unpair)
            setOnClickListener {
                settings.clear()
                refresh()
            }
        }

        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(gap * 3 / 2, gap * 2, gap * 3 / 2, gap * 2)
            addView(text(getString(R.string.app_name), 24f))
            addView(spaced(status))
            addView(spaced(text(getString(R.string.server_label))))
            addView(serverInput)
            addView(spaced(text(getString(R.string.token_label))))
            addView(tokenInput)
            addView(spaced(pairButton))
            addView(spaced(openButton))
            addView(unpairButton)
            addView(spaced(text(getString(R.string.how_to_default), 14f)))
        }
        setContentView(ScrollView(this).apply { addView(column) })
    }

    private fun refresh() {
        val paired = settings.paired
        status.text = if (paired) getString(R.string.paired_with, settings.server) else getString(R.string.not_paired)
        if (paired && serverInput.text.isEmpty()) serverInput.setText(settings.server)
        openButton.visibility = if (paired) View.VISIBLE else View.GONE
        unpairButton.visibility = if (paired) View.VISIBLE else View.GONE
    }

    private fun pair() {
        val server = Server.normalize(serverInput.text.toString())
        val token = tokenInput.text.toString().trim()
        if (serverInput.text.isBlank() || token.isEmpty()) {
            status.text = getString(R.string.fill_both)
            return
        }
        pairButton.isEnabled = false
        status.text = getString(R.string.checking)
        thread {
            val result = try {
                val reply = Server(server, token).ping()
                when {
                    reply.ok -> null
                    reply.status == 401 -> getString(R.string.token_invalid)
                    else -> reply.error()
                }
            } catch (e: IOException) {
                getString(R.string.server_unreachable, e.message ?: "")
            }
            runOnUiThread {
                pairButton.isEnabled = true
                if (result != null) {
                    status.text = result
                    return@runOnUiThread
                }
                settings.save(server, token)
                tokenInput.setText("")
                refresh()
                askNotificationPermission()
                resendPending()
            }
        }
    }

    private fun askNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }
    }

    /** PDFs que ficaram guardados (por exemplo, quando o aparelho estava revogado) voltam para a fila. */
    private fun resendPending() {
        val files = File(filesDir, "pendentes").listFiles()?.flatMap { it.listFiles()?.toList() ?: emptyList() } ?: return
        if (files.isEmpty()) return
        WorkManager.getInstance(this).enqueue(files.map { UploadWorker.request(it, it.name) })
    }
}
