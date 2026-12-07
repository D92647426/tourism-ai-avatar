import importlib.util
import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

FILE = Path(__file__).resolve().parents[1] / "clients" / "pc-guide" / "serve.py"
spec = importlib.util.spec_from_file_location("pc_guide_serve", FILE)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
BASE = module.MOBILE


class ClientTests(unittest.TestCase):
    def app(self, handler):
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        worker = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": .02}, daemon=True)
        worker.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_port}"

    def request(self, url, payload=None, headers=None):
        headers = headers or {}
        if isinstance(payload, dict):
            payload = json.dumps(payload).encode()
            headers["Content-Type"] = "application/json"
        request = Request(url, data=payload, headers=headers)
        try:
            reply = urlopen(request, timeout=3)
        except HTTPError as error:
            reply = error
        with reply:
            data = reply.read()
            if reply.headers.get_content_type() == "application/json":
                data = json.loads(data)
            return reply.status, data

    def test_demo_uses_contract_shape_and_wav(self):
        origin = self.app(module.make_handler(None))
        self.assertEqual(self.request(origin + "/client/config"), (200, {"mode": "demo"}))
        self.assertEqual(len(self.request(origin + BASE + "points")[1]["items"]), 2)
        answer = self.request(origin + BASE + "chat", {"message": "奥运", "point_id": "pc-demo-olympic-gym"})[1]
        self.assertEqual(answer["status"], "answered")
        self.assertTrue(answer["sources"][0]["excerpt"])
        self.assertEqual(self.request(origin + BASE + "chat", {"message": "奥运", "point_id": "pc-demo-moon-lake"})[1]["status"], "no_answer")
        status, wave = self.request(origin + BASE + "speech/synthesize", {"text": answer["reply"]})
        self.assertEqual(status, 200)
        self.assertTrue(wave.startswith(b"RIFF") and wave[8:12] == b"WAVE")

    def test_demo_transcription_uses_form_field(self):
        origin = self.app(module.make_handler(None))
        url = origin + BASE + "speech/transcriptions"
        self.assertEqual(self.request(url, {"file": "x"})[0], 422)
        body = b'--abc\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\n\r\nWAV\r\n--abc--\r\n'
        headers = {"Content-Type": "multipart/form-data; boundary=abc"}
        self.assertTrue(self.request(url, body, headers)[1]["text"])

    def test_bridge_keeps_body_only_on_public_routes(self):
        received = []

        class Upstream(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_POST(self):
                received.append((self.path, json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.end_headers()
                self.wfile.write(module.test_tone())

        backend = self.app(Upstream)
        bridge = self.app(module.make_handler(backend))
        result = self.request(bridge + BASE + "speech/synthesize", {"text": "实际内容"})
        self.assertEqual(result[0], 200)
        self.assertTrue(result[1].startswith(b"RIFF"))
        self.assertEqual(received, [(BASE + "speech/synthesize", {"text": "实际内容"})])
        self.assertEqual(self.request(bridge + "/api/v1/admin/users", {})[0], 404)
        self.assertEqual(self.request(bridge + BASE + "chat", {"message": "x"}, {"Origin": "https://example.com"})[0], 403)
        self.assertEqual(self.request(bridge + "/", headers={"Host":"example.com"})[0], 403)
        self.assertEqual(len(received), 1)

    def test_backend_must_be_local_without_credentials(self):
        for address in ("https://example.com:8000","http://localhost:8000/admin",
                        "http://user:passwd@127.0.0.1:8000","http://127.0.0.1"):
            with self.assertRaises(ValueError):
                module.backend_origin(address)
