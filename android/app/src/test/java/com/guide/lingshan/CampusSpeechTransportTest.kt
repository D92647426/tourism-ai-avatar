package com.guide.lingshan

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CampusSpeechTransportTest {
    @Test fun mapsRecordingAndReplyToTheSharedFastApiContract() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setHeader("Content-Type", "application/json").setBody("""{"text":"月亮湖在哪里？"}"""))
            val wav = ByteArray(48).apply {
                "RIFF".toByteArray().copyInto(this)
                "WAVE".toByteArray().copyInto(this, 8)
            }
            server.enqueue(MockResponse().setHeader("Content-Type", "audio/wav").setBody(Buffer().write(wav)))
            val voice = CampusSpeechTransport(server.url("/").toUri())
            assertEquals("月亮湖在哪里？", voice.transcribe(byteArrayOf(1,2,3), "audio/webm").json?.getString("text"))
            assertArrayEquals(wav, voice.synthesize("带来源的回复。").wav)
            val transcribe = server.takeRequest()
            assertEquals("POST", transcribe.method)
            assertEquals("/api/v1/mobile/speech/transcriptions", transcribe.path)
            assertTrue(transcribe.getHeader("Content-Type")!!.startsWith("multipart/form-data; boundary=Campus-"))
            val wire = transcribe.body.readUtf8()
            assertTrue(wire.contains("name=\"file\"; filename=\"recording.webm\""))
            assertTrue(wire.contains("Content-Type: audio/webm"))
            val synthesize = server.takeRequest()
            assertEquals("/api/v1/mobile/speech/synthesize", synthesize.path)
            assertEquals("带来源的回复。", JSONObject(synthesize.body.readUtf8()).getString("text"))
        }
    }

    @Test fun rejectsUnrecognizedInputAndDoesNotFollowRedirectOrPlayJson() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", "/outside"))
            server.enqueue(MockResponse().setHeader("Content-Type","application/json").setBody("{}"))
            val voice = CampusSpeechTransport(server.url("/").toUri())
            assertEquals(422, voice.transcribe(byteArrayOf(1), "video/mp4").status)
            assertEquals(422, voice.transcribe(ByteArray(CampusSpeechTransport.MAX_RECORDING+1), "audio/webm").status)
            assertEquals(422, voice.synthesize(" ").status)
            assertEquals(503, voice.synthesize("测试").status)
            assertNull(voice.synthesize("测试").wav)
            assertEquals(2, server.requestCount)
        }
    }
}
