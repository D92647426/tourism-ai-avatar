package com.guide.lingshan

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.TimeUnit

class CampusLanSessionTest {
    @Test fun parsesTheServerSettingAsAnOrigin() {
        assertEquals("http://10.0.2.2:8000", CampusLanBridge.parseOrigin("10.0.2.2:8000")?.toString())
        assertEquals("https://campus.local", CampusLanBridge.parseOrigin("https://campus.local/campus.html")?.toString())
        assertNull(CampusLanBridge.parseOrigin("example.test/login"))
        assertNull(CampusLanBridge.parseOrigin("file:///campus.html"))
        assertNull(CampusLanBridge.parseOrigin("http://example.test:70000/"))
    }

    @Test fun sendsTheV1QuestionToTheConfiguredLanService() {
        MockWebServer().use { server ->
            server.enqueue(response(200, """{"status":"ok"}"""))
            server.enqueue(response(200, """{"status":"no_answer","reply":"资料待补","sources":[]}"""))
            server.enqueue(response(404, """{"code":"POINT_NOT_FOUND"}"""))
            server.start()
            val session = CampusLanSession(CampusLanBridge.parseOrigin(server.url("/").toString())!!)
            assertEquals(200, session.request("status", "/healthz", null).getInt("status"))
            val question = JSONObject().put("message", "课前去四教").put("point_id", "demo-pavilion")
            val turn = session.request("chat", "/api/v1/mobile/chat", question)
            assertEquals(200, turn.getInt("status"))
            assertEquals("资料待补", turn.getJSONObject("data").getString("reply"))
            val missing = session.request("missing", "/api/v1/mobile/points/demo-pavilion/narration", null)
            assertEquals(404, missing.getInt("status"))
            assertEquals("POINT_NOT_FOUND", missing.getString("code"))
            assertEquals(400, session.request("unsupported", "/api/v1/admin/points", null).getInt("status"))
            assertEquals(400, session.request("wrong-method", "/api/v1/mobile/chat", null).getInt("status"))
            assertEquals("/healthz", server.takeRequest(1, TimeUnit.SECONDS)?.path)
            val request = server.takeRequest(1, TimeUnit.SECONDS)!!
            assertEquals("POST", request.method)
            assertEquals("/api/v1/mobile/chat", request.path)
            assertEquals("demo-pavilion", JSONObject(request.body.readUtf8()).getString("point_id"))
            assertEquals("/api/v1/mobile/points/demo-pavilion/narration", server.takeRequest(1, TimeUnit.SECONDS)?.path)
            assertEquals(3, server.requestCount)
        }
    }

    @Test fun servesOnlyBoundedPointWavFromTheConfiguredOrigin() {
        MockWebServer().use { server ->
            val path = "/api/v1/mobile/points/demo-pavilion/narration/audio"
            val wav = "RIFF1234WAVE" + "x".repeat(36)
            server.enqueue(MockResponse().addHeader("Content-Type", "audio/wav").setBody(wav))
            server.enqueue(MockResponse().addHeader("Content-Type", "application/json").setBody(wav))
            server.enqueue(MockResponse().setResponseCode(302).addHeader("Location", "/must-not-follow"))
            server.start()
            val session = CampusLanSession(server.url("/").toUri()) { java.util.Base64.getEncoder().encodeToString(it) }
            val ok = session.request("wav", path, null)
            assertEquals(200, ok.getInt("status"))
            assertArrayEquals(wav.toByteArray(), java.util.Base64.getDecoder().decode(ok.getJSONObject("data").getString("wav")))
            assertEquals("INVALID_NARRATION_AUDIO", session.request("suffix", path, null).getString("code"))
            assertEquals(502, session.request("redirect", path, null).getInt("status"))
            assertEquals(400, session.request("untrusted", "https://other.example" + path, null).getInt("status"))
            assertEquals(400, session.request("write", path, JSONObject()).getInt("status"))
            val request = server.takeRequest(1, TimeUnit.SECONDS)!!
            assertEquals("GET", request.method)
            assertEquals(path, request.path)
            assertEquals("audio/wav", request.getHeader("Accept"))
            assertEquals(3, server.requestCount)
        }
    }

    private fun response(status: Int, body: String): MockResponse =
        MockResponse().setResponseCode(status).addHeader("Content-Type", "application/json").setBody(body)
}
