package com.guide.lingshan

import android.util.Base64
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.nio.charset.StandardCharsets
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** REQ-069. Connect the bundled campus page to the specific JSON service set by the user. */
internal class CampusLanBridge {
    companion object {
        const val APP_ORIGIN = "https://appassets.androidplatform.net"
        const val APP_PAGE = "$APP_ORIGIN/campus.html"

        /** Parse an optional server origin or migrate an older WebView campus page address. */
        fun parseOrigin(input: String): URI? {
            val value = input.trim()
            if (value.isEmpty() || value.length > 255) return null
            return try {
                val uri = URI(if (value.contains("://")) value else "http://$value")
                val scheme = uri.scheme.lowercase()
                if (scheme !in setOf("http", "https") || uri.host.isNullOrBlank() || uri.userInfo != null
                    || uri.port == 0 || uri.port > 65535 || uri.rawQuery != null || uri.rawFragment != null
                    || uri.path !in setOf("", "/", "/campus.html", "/index.html")) return null
                URI(scheme, null, uri.host, uri.port, null, null, null)
            } catch (_: Exception) {
                null
            }
        }
    }

    private val pool = ThreadPoolExecutor(3, 3, 20, TimeUnit.SECONDS, ArrayBlockingQueue(8))
    private var session: CampusLanSession? = null
    private var closed = false

    fun connect(origin: URI?) { session = origin?.let(::CampusLanSession) }

    /**
     * Accept messages only from the bundled top-level page. Work and JSON parsing of remote
     * bodies run off the UI thread. Responses from a replaced server session expire.
     */
    fun install(view: WebView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.addWebMessageListener(view, "CampusLan", setOf(APP_ORIGIN)) { _, message, origin, main, proxy ->
            if (closed || !main || origin.toString().trimEnd('/') != APP_ORIGIN) return@addWebMessageListener
            val data = message.data ?: return@addWebMessageListener
            // A normal JSON request is small; only the recording path accepts a bounded larger message.
            if (data.length > 720000) return@addWebMessageListener
            val request = try { JSONObject(data) } catch (_: Exception) { return@addWebMessageListener }
            val id = request.optString("id")
            if (!id.matches(Regex("[A-Za-z0-9_-]{1,120}"))) return@addWebMessageListener
            val path = request.optString("path")
            if (data.length > 25000 && path != CampusSpeechTransport.TRANSCRIBE) {
                proxy.postMessage(reply(id, 413, "REQUEST_TOO_LARGE").toString())
                return@addWebMessageListener
            }
            val owner = session
            if (owner == null) {
                proxy.postMessage(reply(id, 503, "CAMPUS_SERVICE_UNAVAILABLE").toString())
                return@addWebMessageListener
            }
            try {
                pool.execute {
                    val answer = if (path in setOf(CampusSpeechTransport.TRANSCRIBE, CampusSpeechTransport.SYNTHESIZE))
                        owner.speech(id, path, request.optJSONObject("body"))
                    else owner.request(id, path, request.optJSONObject("body"))
                    view.post { if (!closed && session === owner) proxy.postMessage(answer.toString()) }
                }
            } catch (_: RejectedExecutionException) {
                proxy.postMessage(reply(id, 503, "CAMPUS_SERVICE_BUSY").toString())
            }
        }
    }

    fun close() {
        closed = true
        session = null
        pool.shutdownNow()
    }
}

private fun reply(id: String, status: Int, code: String? = null, data: JSONObject? = null): JSONObject =
    JSONObject().put("id", id).put("status", status).apply {
        if (code != null) put("code", code)
        if (data != null) put("data", data)
    }

internal class CampusLanSession(private val origin: URI) {
    private val narration = Regex("/api/v1/mobile/points/[a-z0-9][a-z0-9-]{0,63}/narration")
    private val reads = setOf("/healthz", "/api/v1/mobile/points")
    private val speech = CampusSpeechTransport(origin)

    fun speech(id: String, path: String, body: JSONObject?): JSONObject {
        if (body == null) return reply(id, 422, "INVALID_REQUEST")
        val response = try {
            when (path) {
                CampusSpeechTransport.TRANSCRIBE -> {
                    val data = body.optString("audio_base64")
                    if (data.length !in 1..699052) return reply(id, 413, "AUDIO_TOO_LARGE")
                    speech.transcribe(Base64.decode(data, Base64.NO_WRAP), body.optString("mime"))
                }
                CampusSpeechTransport.SYNTHESIZE -> speech.synthesize(body.optString("text"))
                else -> return reply(id, 400, "CAMPUS_ENDPOINT_UNAVAILABLE")
            }
        } catch (_: IllegalArgumentException) {
            return reply(id, 422, "INVALID_AUDIO")
        } catch (_: Exception) {
            return reply(id, 503, "SPEECH_UNAVAILABLE")
        }
        val json = response.wav?.let { JSONObject().put("wav_base64", Base64.encodeToString(it, Base64.NO_WRAP)) }
            ?: response.json
        return reply(id, response.status, json?.optString("code")?.takeIf(String::isNotBlank), json)
    }

    private val writes = setOf("/api/v1/mobile/chat", "/api/v1/mobile/geofences/match")

    /** Forward only the JSON paths in OPS-01 and MOB-01 through MOB-04 of the mobile contract. */
    fun request(id: String, path: String, body: JSONObject?): JSONObject {
        val allowed = if (body == null) path in reads || narration.matches(path) else path in writes
        if (!allowed) return reply(id, 400, "CAMPUS_ENDPOINT_UNAVAILABLE")
        return try {
            val (status, data) = read(path, body)
            reply(id, status, data?.optString("code")?.takeIf(String::isNotBlank), data)
        } catch (_: Exception) {
            reply(id, 503, "CAMPUS_SERVICE_UNAVAILABLE")
        }
    }

    private fun read(path: String, body: JSONObject?): Pair<Int, JSONObject?> {
        val uri = origin.resolve(path)
        val connection = uri.toURL().openConnection() as HttpURLConnection
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 3500
        connection.readTimeout = if (path == "/api/v1/mobile/chat") 22000 else 4500
        connection.setRequestProperty("Accept", "application/json")
        try {
            if (body != null) {
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                connection.outputStream.use { it.write(body.toString().toByteArray(StandardCharsets.UTF_8)) }
            }
            val status = connection.responseCode
            if (status in 300..399) return 503 to null
            val stream = if (status < 400) connection.inputStream else connection.errorStream
            val json = stream?.use { input ->
                val out = ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                var count = input.read(buffer)
                while (count != -1) {
                    check(out.size() + count <= 2 * 1024 * 1024)
                    out.write(buffer, 0, count)
                    count = input.read(buffer)
                }
                try { JSONObject(out.toString("UTF-8")) } catch (_: Exception) { null }
            }
            return status to json
        } finally {
            connection.disconnect()
        }
    }
}
