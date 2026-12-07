package com.guide.lingshan

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.util.UUID

/** Only the two published speech operations; no arbitrary routes, credentials, or redirects. */
internal class CampusSpeechTransport(private val origin: URI) {
    companion object {
        const val TRANSCRIBE = "/api/v1/mobile/speech/transcriptions"
        const val SYNTHESIZE = "/api/v1/mobile/speech/synthesize"
        const val MAX_RECORDING = 512 * 1024
        const val MAX_WAV = 4 * 1024 * 1024
    }

    data class Response(val status: Int, val json: JSONObject? = null, val wav: ByteArray? = null)

    fun transcribe(audio: ByteArray, mime: String): Response {
        val ext = when (mime) {
            "audio/webm" -> "webm"
            "audio/mp4" -> "m4a"
            "audio/wav" -> "wav"
            else -> return invalid()
        }
        if (audio.isEmpty() || audio.size > MAX_RECORDING) return invalid()
        val boundary = "Campus-" + UUID.randomUUID()
        val head = ("--$boundary\r\n" +
            "Content-Disposition: form-data; name=\"file\"; filename=\"recording.$ext\"\r\n" +
            "Content-Type: $mime\r\n\r\n").toByteArray(Charsets.UTF_8)
        val tail = "\r\n--$boundary--\r\n".toByteArray(Charsets.UTF_8)
        return send(TRANSCRIBE, "multipart/form-data; boundary=$boundary", head + audio + tail, false)
    }

    fun synthesize(text: String): Response {
        if (text.isBlank() || text.codePointCount(0, text.length) > 1500) return invalid()
        val payload = JSONObject().put("text", text).toString().toByteArray(Charsets.UTF_8)
        return send(SYNTHESIZE, "application/json; charset=UTF-8", payload, true)
    }

    private fun invalid() = Response(422, JSONObject().put("code", "INVALID_REQUEST"))
    private fun failure() = Response(503, JSONObject().put("code", "SPEECH_UNAVAILABLE"))

    private fun bounded(input: InputStream, limit: Int): ByteArray {
        val bytes = ByteArrayOutputStream()
        val block = ByteArray(8192)
        while (true) {
            val n = input.read(block)
            if (n < 0) return bytes.toByteArray()
            check(bytes.size() + n <= limit)
            bytes.write(block, 0, n)
        }
    }

    private fun send(path: String, type: String, body: ByteArray, wantsWav: Boolean): Response {
        val connection = origin.resolve(path).toURL().openConnection() as HttpURLConnection
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 4000
        connection.readTimeout = 20000
        connection.requestMethod = "POST"
        connection.doOutput = true
        connection.setFixedLengthStreamingMode(body.size)
        connection.setRequestProperty("Content-Type", type)
        connection.setRequestProperty("Accept", if (wantsWav) "audio/wav" else "application/json")
        try {
            connection.outputStream.use { it.write(body) }
            val status = connection.responseCode
            if (status in 300..399) return failure()
            val mime = connection.contentType?.substringBefore(';')?.trim()?.lowercase()
            if (status in 200..299 && wantsWav) {
                if (mime !in setOf("audio/wav", "audio/x-wav")) return failure()
                val raw = connection.inputStream.use { bounded(it, MAX_WAV) }
                if (raw.size <= 44 || String(raw, 0, 4, Charsets.US_ASCII) != "RIFF" ||
                    String(raw, 8, 4, Charsets.US_ASCII) != "WAVE") return failure()
                return Response(status, wav = raw)
            }
            if (mime != "application/json") return Response(status)
            val stream = if (status < 400) connection.inputStream else connection.errorStream
            val json = stream?.use { JSONObject(bounded(it, 65536).toString(Charsets.UTF_8)) }
            return Response(status, json)
        } catch (_: Exception) {
            return failure()
        } finally {
            connection.disconnect()
        }
    }
}
