package com.guide.lingshan

import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.CookieManager
import java.net.CookiePolicy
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
            if (data.length > 25000) return@addWebMessageListener
            val request = try { JSONObject(data) } catch (_: Exception) { return@addWebMessageListener }
            val id = request.optString("id")
            if (!id.matches(Regex("[A-Za-z0-9_-]{1,120}"))) return@addWebMessageListener
            val owner = session
            if (owner == null) {
                proxy.postMessage(reply(id, 503, "CAMPUS_SERVICE_UNAVAILABLE").toString())
                return@addWebMessageListener
            }
            try {
                pool.execute {
                    val answer = owner.request(id, request.optString("path"), request.optJSONObject("body"))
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
    private val cookies = CookieManager(null, CookiePolicy.ACCEPT_ORIGINAL_SERVER)
    private val reads = setOf("/api/campus/catalog", "/api/campus/context", "/api/campus/weather", "/api/digital-human-config")
    private val writes = setOf("/api/campus/chat", "/api/campus/new", "/api/campus/cancel")
    private val csrfLock = Any()
    private var csrf: Pair<String, String>? = null

    /** Execute an allowlisted read or change from REQ-069 and return the assistant API JSON response. */
    fun request(id: String, path: String, body: JSONObject?): JSONObject {
        return try {
            val resource = URI(path)
            val endpoint = resource.path
            val isRead = body == null && endpoint in reads
            val isWrite = body != null && endpoint in writes
            val validQuery = resource.rawQuery == null || (endpoint == "/api/campus/weather"
                && resource.rawQuery.matches(Regex("latitude=-?[0-9.]+&longitude=-?[0-9.]+")))
            if ((!isRead && !isWrite) || resource.isAbsolute || resource.rawAuthority != null
                || resource.rawPath != endpoint || resource.rawFragment != null || !validQuery) {
                return reply(id, 400, "CAMPUS_ENDPOINT_UNAVAILABLE")
            }
            var result = if (body == null) read(resource) else read(resource, body, csrfHeader())
            if (body != null && result.first == 403) {
                synchronized(csrfLock) { csrf = null }
                result = read(resource, body, csrfHeader())
            }
            reply(id, result.first, result.second?.optString("code")?.takeIf(String::isNotBlank), result.second)
        } catch (_: Exception) {
            reply(id, 503, "CAMPUS_SERVICE_UNAVAILABLE")
        }
    }

    private fun csrfHeader(): Pair<String, String> = synchronized(csrfLock) {
        csrf?.let { return@synchronized it }
        val (status, value) = read(URI("/api/auth/csrf"))
        val name = value?.optString("headerName").orEmpty()
        val token = value?.optString("token").orEmpty()
        check(status == 200 && name.matches(Regex("X-[A-Za-z0-9-]{1,40}"))
            && token.matches(Regex("[A-Za-z0-9._-]{8,256}")))
        (name to token).also { csrf = it }
    }

    private fun read(resource: URI, body: JSONObject? = null, header: Pair<String, String>? = null): Pair<Int, JSONObject?> {
        val uri = origin.resolve(resource)
        val connection = uri.toURL().openConnection() as HttpURLConnection
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 3500
        connection.readTimeout = 22000
        connection.setRequestProperty("Accept", "application/json")
        cookies.get(uri, emptyMap()).forEach { (name, values) ->
            connection.setRequestProperty(name, values.joinToString("; "))
        }
        try {
            if (body != null) {
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                header?.let { connection.setRequestProperty(it.first, it.second) }
                connection.outputStream.use { it.write(body.toString().toByteArray(StandardCharsets.UTF_8)) }
            }
            val status = connection.responseCode
            cookies.put(uri, connection.headerFields)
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
