package com.guide.lingshan

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicReference

class CampusLanSessionTest {
    @Test fun parsesTheServerSettingAsAnOrigin() {
        assertEquals("http://10.0.2.2:8000", CampusLanBridge.parseOrigin("10.0.2.2:8000")?.toString())
        assertEquals("https://campus.local", CampusLanBridge.parseOrigin("https://campus.local/campus.html")?.toString())
        assertNull(CampusLanBridge.parseOrigin("example.test/login"))
        assertNull(CampusLanBridge.parseOrigin("file:///campus.html"))
        assertNull(CampusLanBridge.parseOrigin("http://example.test:70000/"))
    }

    @Test fun sendsTheV1QuestionToTheConfiguredLanService() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val captured = AtomicReference<String>()
        server.createContext("/healthz") { it.reply(200, """{"status":"ok"}""") }
        server.createContext("/api/v1/mobile/chat") {
            captured.set(it.requestBody.bufferedReader(StandardCharsets.UTF_8).use { reader -> reader.readText() })
            if (it.requestMethod == "POST") it.reply(200, """{"status":"no_answer","reply":"资料待补","sources":[]}""")
            else it.reply(422, """{"code":"INVALID_REQUEST"}""")
        }
        server.createContext("/api/v1/mobile/points/demo-pavilion/narration") {
            it.reply(404, """{"code":"POINT_NOT_FOUND"}""")
        }
        server.start()
        try {
            val session = CampusLanSession(CampusLanBridge.parseOrigin("127.0.0.1:${server.address.port}")!!)
            assertEquals(200, session.request("status", "/healthz", null).getInt("status"))
            val question = JSONObject().put("message", "课前去四教").put("point_id", "demo-pavilion")
            val turn = session.request("chat", "/api/v1/mobile/chat", question)
            assertEquals(200, turn.getInt("status"))
            assertEquals("资料待补", turn.getJSONObject("data").getString("reply"))
            assertEquals("demo-pavilion", JSONObject(captured.get()).getString("point_id"))
            val missing = session.request("missing", "/api/v1/mobile/points/demo-pavilion/narration", null)
            assertEquals(404, missing.getInt("status"))
            assertEquals("POINT_NOT_FOUND", missing.getString("code"))
            assertEquals(400, session.request("unsupported", "/api/v1/admin/points", null).getInt("status"))
            assertEquals(400, session.request("wrong-method", "/api/v1/mobile/chat", null).getInt("status"))
        } finally {
            server.stop(0)
        }
    }

    private fun HttpExchange.reply(status: Int, body: String) {
        val bytes = body.toByteArray(StandardCharsets.UTF_8)
        responseHeaders.add("Content-Type", "application/json")
        sendResponseHeaders(status, bytes.size.toLong())
        responseBody.use { it.write(bytes) }
        close()
    }
}
