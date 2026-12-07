package com.guide.lingshan

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.util.concurrent.CopyOnWriteArrayList

class CampusLanSessionTest {
    @Test fun parsesTheServerSettingAsAnOrigin() {
        assertEquals("http://10.0.2.2:8080", CampusLanBridge.parseOrigin("10.0.2.2:8080")?.toString())
        assertEquals("https://campus.local", CampusLanBridge.parseOrigin("https://campus.local/campus.html")?.toString())
        assertNull(CampusLanBridge.parseOrigin("example.test/login"))
        assertNull(CampusLanBridge.parseOrigin("file:///campus.html"))
        assertNull(CampusLanBridge.parseOrigin("http://example.test:70000/"))
    }

    @Test fun carriesTheLanSessionAndCsrfToTheNormalCampusEndpoint() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val chats = CopyOnWriteArrayList<String>()
        server.createContext("/api/campus/context") {
            it.responseHeaders.add("Set-Cookie", "JSESSIONID=campus-test; Path=/; HttpOnly")
            it.reply(200, """{"conversationId":"phone","contextRevision":0}""")
        }
        server.createContext("/api/auth/csrf") {
            val cookie = it.requestHeaders.getFirst("Cookie").orEmpty()
            if (cookie.contains("JSESSIONID=campus-test")) {
                it.reply(200, """{"headerName":"X-XSRF-TOKEN","token":"test-csrf-token"}""")
            } else {
                it.reply(403, """{"code":"NO_SESSION"}""")
            }
        }
        server.createContext("/api/campus/chat") {
            if (it.requestMethod == "POST" && it.requestHeaders.getFirst("X-XSRF-TOKEN") == "test-csrf-token"
                && it.requestHeaders.getFirst("Cookie").orEmpty().contains("JSESSIONID=campus-test")) {
                chats.add(it.requestBody.bufferedReader(StandardCharsets.UTF_8).use { reader -> reader.readText() })
                it.reply(200, """{"reply":"校园资料","contextRevision":1}""")
            } else {
                it.reply(403, """{"code":"CSRF"}""")
            }
        }
        server.start()
        try {
            val session = CampusLanSession(CampusLanBridge.parseOrigin("127.0.0.1:${server.address.port}")!!)
            assertEquals(200, session.request("context", "/api/campus/context", null).getInt("status"))
            val turn = session.request("chat", "/api/campus/chat", JSONObject().put("message", "课前去四教"))
            assertEquals(200, turn.getInt("status"))
            assertEquals("校园资料", turn.getJSONObject("data").getString("reply"))
            assertEquals("课前去四教", JSONObject(chats.single()).getString("message"))
            assertEquals(400, session.request("unsupported", "/api/spots", null).getInt("status"))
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
