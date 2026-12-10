"""Local-only visitor UI, with a narrow bridge to the team's FastAPI or demo fixtures."""
from __future__ import annotations

import argparse
import json
import mimetypes
import re
import struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

ROOT = Path(__file__).resolve().parent
MOBILE = "/api/v1/mobile/"
PUBLIC = {"/": "index.html", "/app.mjs": "app.mjs", "/api.mjs": "api.mjs", "/style.css": "style.css",
          "/avatar.bundle.mjs": "avatar.bundle.mjs"}
POST = {MOBILE + x for x in ("chat", "speech/transcriptions", "speech/synthesize")}
GET = {"/healthz", MOBILE + "points"}
ID = r"[a-z0-9][a-z0-9-]{0,63}"
NARRATION = re.compile(rf"{MOBILE}points/({ID})/narration")
LIMIT = 10 * 1024 * 1024 + 16 * 1024
POINTS = {
    "pc-demo-moon-lake": ("月亮湖", "到月亮湖不妨先看对岸，再看看风吹过水面时的倒影。"),
    "pc-demo-olympic-gym": ("奥林匹克体育馆", "二零零八年北京奥运会的羽毛球和艺术体操比赛曾在这里举行。"),
}
SOURCE = {"document_id": "bjut-olympics", "title": "北京工业大学博物馆 · 双奥馆",
          "excerpt": "北京工业大学奥林匹克体育馆曾承办二零零八年北京奥运会羽毛球、艺术体操赛事。",
          "source_url": "https://www.bjut.edu.cn/bwg/info/1029/1151.htm"}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def backend_origin(value: str) -> str:
    parts = urlsplit(value)
    if (parts.scheme != "http" or parts.hostname not in ("127.0.0.1", "localhost")
            or parts.username or parts.password or parts.path not in ("", "/")
            or parts.query or parts.fragment or not parts.port):
        raise ValueError("Use an explicit localhost backend origin, e.g. http://127.0.0.1:8000")
    return value.rstrip("/")


def test_tone() -> bytes:
    """A synthetic tone used solely to verify WAV transport, not fake speech."""
    import io
    import math
    import wave

    stream = io.BytesIO()
    rate = 16000
    pcm = b"".join(struct.pack("<h", int(1800 * (1 - i / 4800) * math.sin(i * 2 * math.pi * 440 / rate)))
                   for i in range(4800))
    with wave.open(stream, "wb") as out:
        out.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        out.writeframes(pcm)
    return stream.getvalue()


def make_handler(backend: str | None):
    origin = backend_origin(backend) if backend else None
    opener = build_opener(ProxyHandler({}), NoRedirect())

    class Handler(BaseHTTPRequestHandler):
        # Do not log questions, recording content, or timestamps/IP per request.
        def log_message(self, *_):
            pass

        def send_data(self, status, data, content_type):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy", "default-src 'self'; connect-src 'self' blob: data:; media-src 'self' blob:; img-src 'self' blob: data:; object-src 'none'; frame-ancestors 'none'")
            self.end_headers()
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def json(self, status, data):
            self.send_data(status, json.dumps(data, ensure_ascii=False).encode(), "application/json; charset=utf-8")

        def error_json(self, status, code, message):
            self.json(status, {"code": code, "message": message})

        def setup(self):
            super().setup()
            self.connection.settimeout(25)

        def local_host(self):
            port = self.server.server_port
            if self.headers.get("Host") in (f"127.0.0.1:{port}", f"localhost:{port}"):
                return True
            self.error_json(403, "HOST_DENIED", "请用实际本机地址打开。")
            return False

        def do_GET(self):
            if not self.local_host():
                return
            if self.path in PUBLIC:
                f = ROOT / PUBLIC[self.path]
                if not f.is_file():
                    self.error_json(404, "NOT_BUILT", "请先构建 GLB 查看组件。")
                    return
                kind = mimetypes.guess_type(f.name)[0] or "text/plain"
                if f.suffix == ".mjs":
                    kind = "text/javascript"
                self.send_data(200, f.read_bytes(), kind + "; charset=utf-8")
            elif self.path == "/client/config":
                self.json(200, {"mode": "live" if origin else "demo"})
            elif self.path in GET or NARRATION.fullmatch(self.path):
                self.exchange()
            else:
                self.error_json(404, "NOT_FOUND", "页面或接口不存在。")

        def do_POST(self):
            if not self.local_host():
                return
            if self.path not in POST:
                self.error_json(404, "NOT_FOUND", "接口不存在。")
                return
            expected_origin = "http://" + (self.headers.get("Host") or "")
            if self.headers.get("Origin") not in (None, expected_origin):
                self.error_json(403, "ORIGIN_DENIED", "请从本机游客体验页发起请求。")
                return
            try:
                size = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                size = 0
            if not 0 < size <= LIMIT:
                self.error_json(413, "REQUEST_SIZE", "请求为空或超过上限。")
                return
            self.exchange(self.rfile.read(size))

        def exchange(self, body=None):
            kind = self.headers.get("Content-Type", "")
            if origin:
                try:
                    req = Request(origin + self.path, data=body, method=self.command,
                                  headers={"Content-Type": kind} if body else {})
                    try:
                        response = opener.open(req, timeout=18)
                    except HTTPError as error:
                        response = error
                    with response:
                        mime = response.headers.get_content_type()
                        data = response.read(LIMIT + 1)
                        if len(data) > LIMIT or mime not in ("application/json", "audio/wav", "audio/x-wav"):
                            self.error_json(502, "BAD_UPSTREAM", "服务端返回了非预期格式。")
                            return
                        self.send_data(response.code, data, mime)
                except (URLError, TimeoutError, OSError):
                    self.error_json(502, "BACKEND_OFFLINE", "连不上队友的 FastAPI，检查端口后重试。")
            else:
                self.demo(body, kind)

        def demo(self, body, kind):
            if self.path == "/healthz":
                self.json(200, {"status": "ok"})
                return
            if self.path == MOBILE + "points":
                self.json(200, {"items": [{"id": key, "name": value[0]} for key, value in POINTS.items()]})
                return
            match = NARRATION.fullmatch(self.path)
            if match:
                key = match[1]
                if key not in POINTS:
                    self.error_json(404, "POINT_NOT_FOUND", "该点位已下架。")
                    return
                name, text = POINTS[key]
                self.json(200, {"point_id": key, "title": name, "text": text, "audio_url": None, "motion": "speak"})
                return
            if self.path == MOBILE + "speech/transcriptions":
                if not kind.startswith("multipart/form-data;") or b'name="file"' not in (body or b""):
                    self.error_json(422, "INVALID_REQUEST", "请在 file 字段提交一条录音。")
                    return
                self.json(200, {"text": "这里在北京奥运会举办过什么比赛？"})
                return
            try:
                payload = json.loads(body or b"")
                if not isinstance(payload, dict):
                    raise ValueError
            except ValueError:
                self.error_json(422, "INVALID_REQUEST", "请提交 JSON 对象。")
                return
            if self.path == MOBILE + "speech/synthesize":
                if not isinstance(payload.get("text"), str) or not 0 < len(payload["text"].strip()) <= 1500:
                    self.error_json(422, "INVALID_REQUEST", "播报文本为空或太长。")
                    return
                self.send_data(200, test_tone(), "audio/wav")
                return
            message = payload.get("message")
            if not isinstance(message, str) or not 0 < len(message.strip()) <= 500:
                self.error_json(422, "INVALID_REQUEST", "问题为空或太长。")
                return
            point = payload.get("point_id")
            if point and (not isinstance(point, str) or point not in POINTS):
                self.error_json(404, "POINT_NOT_FOUND", "该点位已下架。")
            elif message == "模拟网络故障":
                self.error_json(503, "CHAT_UNAVAILABLE", "模拟问答服务暂不可用；草稿已保留。")
            elif any(word in message for word in ("股票", "外卖", "天气")):
                self.json(200, {"status": "out_of_scope", "reply": "这个问题不属于校园导览。", "sources": []})
            elif any(word in message for word in ("奥运", "羽毛球", "体操")) and point != "pc-demo-moon-lake":
                self.json(200, {"status": "answered", "reply": POINTS["pc-demo-olympic-gym"][1], "sources": [SOURCE]})
            elif "月亮湖" in message or (point == "pc-demo-moon-lake" and "这里" in message and "看看" in message):
                self.json(200, {"status": "answered", "reply": POINTS["pc-demo-moon-lake"][1], "sources": [
                    {"document_id": "bjut-campus-views", "title": "北工大招生网 · 校园地图", "excerpt": "校园风貌页列有月亮湖。"}]})
            else:
                self.json(200, {"status": "no_answer", "reply": "现有演示资料没有覆盖这个细节。", "sources": []})

    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backend", help="Omit for explicit demo mode; set a local FastAPI origin for live mode.")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    try:
        server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(args.backend))
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    print(f"http://127.0.0.1:{server.server_port} | {'FastAPI 联调' if args.backend else '独立模拟'}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
